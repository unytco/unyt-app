import { encodeHashToBase64 } from "@holochain/client";
import { Signal } from "@tnesh-stack/signals";
import { networkManager } from "./client/network-manager";
import { launchValues } from "./launch-values";
import { isMigratedCached } from "./migration-open-service";

/**
 * Detects, for each of the user's networks, TWO orthogonal update reasons from ONE poll of the
 * migration-service router (the ONLY source of truth), GET /v1/update-check:
 *   - migration axis (`has_upgrade`): this network's DNA is superseded → the mandatory banner.
 *   - build axis (`latest_build`): a newer app binary exists on the running lineage → a dismissible
 *     notice. It rides the same response — the app sends its own version; every per-network response
 *     carries the same build answer, so the app takes the newest.
 * One Tauri app hosts many networks (each a separate installed app); detection checks every enabled
 * network's current DNA hash — no conductor switching (it's an HTTP read).
 */

export interface UpdateTarget {
  to_dna_hash: string;
  to_version: string;
  release_url?: string;
}

/** A newer app build on a lineage — the build axis of the update check. */
export interface BuildInfo {
  version: string;
  release_url?: string;
}

export interface UpdateCheckResult {
  current_dna_hash: string;
  has_upgrade: boolean;
  /** The FURTHEST proven target (a direct multi-version skip), computed by the router. */
  target?: UpdateTarget;
  /** The newest published build on the CALLER's own lineage, present only when the app sent its
   * version and the router resolved one. Absent is NOT "up to date". */
  latest_build?: BuildInfo;
}

/** One of the user's networks that has a newer DNA available to migrate to. */
export interface PendingNetwork {
  installedAppId: string;
  displayName: string;
  currentDnaHashB64: string;
  target: UpdateTarget;
}

/** A network the app is installed into (the input to detection). */
export interface NetworkSummary {
  installedAppId: string;
  displayName: string;
  currentDnaHashB64: string;
}

interface UpdateState {
  pending: PendingNetwork[];
  /** All-or-nothing gate for the migration banner: true only when EVERY enabled network has a
   * pending migration. The banner is undismissable, so this is its sole switch. */
  show: boolean;
  /** Every network's probe answered this pass (none failed). Only then is `pending` an authoritative
   * census: a network absent from it truly has no migration, rather than having failed its probe. */
  everyResponded: boolean;
  /** Build axis: the highest latest_build across networks that is strictly NEWER than the running app
   * version, or null. `buildNotice()` applies the dismissal + no-migration gate on top of this. */
  newerBuild: BuildInfo | null;
}

/** What a manual "Check for updates" learned — the dashboard renders exactly one of these. */
export type UpdateCheckOutcome =
  | "found" // a migration is pending → the mandatory banner (the build notice is suppressed)
  | "update-available" // no migration, a newer build on this lineage → the dismissible notice
  | "up-to-date" // no migration, a build answer present and NOT newer than the running version
  | "none" // no migration and no build answer — the router said nothing about builds (NOT "up to date")
  | "unreachable"; // the router could not be reached

const POLL_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes

/** The router base URL, empty in a build that names an empty one, which turns detection off. */
export function getMigrationServiceUrl(): string {
  return launchValues().VITE_MIGRATION_SERVICE_URL;
}

/** The running app's own version (build-time constant), sent to the router as `app_version` and
 * compared against `latest_build`. "0.0.0" in a dev/test build with no version baked in. */
export function getOwnAppVersion(): string {
  return __APP_VERSION__ || "0.0.0";
}

/** Strip trailing slashes so `${base}/v1/…` never doubles up. */
export function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/** True iff semver `a` (major.minor.patch) is strictly newer than `b`. Missing or non-numeric
 * components read as 0, so a malformed version never spuriously wins. */
export function isNewerVersion(a: string, b: string): boolean {
  const pa = a.split(".").map(n => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map(n => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

/** Hosts and path prefixes a router-sourced release URL may open in the browser. Never
 * router-supplied.
 *
 * `github.com` is multi-tenant, so it stays bounded to the releases of `repo`, the build's
 * `UNYT_RELEASE_REPO`. `unyt.co` and `unyt.dev` are our own domains, bounded to their `/releases/`
 * path so no other page we host there can be passed off as a release. */
function releaseUrlAllowlist(
  repo: string | null
): ReadonlyArray<{ host: string; pathPrefix: string }> {
  const github = repo
    ? ["github.com", "www.github.com"].map(host => ({ host, pathPrefix: `/${repo}/releases/` }))
    : [];
  return [
    ...github,
    { host: "unyt.co", pathPrefix: "/releases/" },
    { host: "unyt.dev", pathPrefix: "/releases/" },
  ];
}

/** Validate a router-supplied release URL before handing it to `openExternal` (→ shell.open()).
 * Requires `https:` and a host/path on the allowlist; false for any non-string, unparseable,
 * non-https, or off-allowlist URL. */
export function isAllowedReleaseUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length === 0) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return releaseUrlAllowlist(__RELEASE_REPO__).some(
    entry => host === entry.host && parsed.pathname.startsWith(entry.pathPrefix)
  );
}

/** The app version a release URL points at: ".../releases/tag/v0.100.0" -> "0.100.0". Stable
 * tags only, matching the router's `vX.Y.Z` gate (`migration-router/src/builds.ts` TAG_RE), so a
 * prerelease tag names no version and its button reads plain "Download". */
export function versionFromReleaseUrl(url?: string): string | undefined {
  return isAllowedReleaseUrl(url)
    ? /\/releases\/tag\/v(\d+\.\d+\.\d+)\/?$/.exec(url)?.[1]
    : undefined;
}

/** Cap on one /v1/update-check call. A router that ACCEPTS the socket but never answers — a captive
 * portal, a packet-dropping firewall, a hung proxy — would otherwise leave the fetch pending forever,
 * hanging whichever surface awaits it (the migration banner / update-notice poll, the manual "Check for
 * updates" click). The abort surfaces as a rejection → caught → `null`, which every caller already treats
 * as "unreachable". 10s matches the router's own per-daemon budget (`notary.ts` FETCH_CLOSE_TIMEOUT_MS)
 * and is far above a live answer (~30ms). */
const UPDATE_CHECK_TIMEOUT_MS = 10_000;

/** Pure fetch against the router's /v1/update-check for one DNA hash. When `appVersion` is set it is
 * sent so the router can answer the build axis (`latest_build`); omitted → migration answer only.
 * Returns the parsed result, or null on any failure (detection is best-effort, never crashes) —
 * including a {@link UPDATE_CHECK_TIMEOUT_MS} timeout, so an unreachable router can never hang a caller. */
export async function fetchUpdateCheck(
  baseUrl: string,
  currentDnaHashB64: string,
  appVersion: string | null = null,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = UPDATE_CHECK_TIMEOUT_MS
): Promise<UpdateCheckResult | null> {
  try {
    let url = `${stripTrailingSlash(baseUrl)}/v1/update-check?current_dna_hash=${encodeURIComponent(currentDnaHashB64)}`;
    if (appVersion) url += `&app_version=${encodeURIComponent(appVersion)}`;
    const response = await fetchImpl(url, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      console.warn(`migration update-check returned ${response.status}`);
      return null;
    }
    return (await response.json()) as UpdateCheckResult;
  } catch (error) {
    console.warn("migration update-check failed:", error);
    return null;
  }
}

/** Injectable seams so the poll/re-arm logic is unit-testable without a live conductor or a
 * build-time env var. Defaults are the real implementations. */
export interface MigrationUpdateDeps {
  getUrl: () => string;
  /** The running app's version (build axis). Optional — defaults to the build-time constant. */
  getOwnVersion?: () => string;
  listNetworks: () => Promise<NetworkSummary[]>;
  fetchCheck: (
    baseUrl: string,
    currentDnaHashB64: string,
    appVersion: string
  ) => Promise<UpdateCheckResult | null>;
}

const defaultDeps: MigrationUpdateDeps = {
  getUrl: getMigrationServiceUrl,
  getOwnVersion: getOwnAppVersion,
  listNetworks: async () => {
    const networks = await networkManager.refreshNetworks();
    return networks
      .filter(n => n.enabled)
      .map(n => ({
        installedAppId: n.installedAppId,
        displayName: n.displayName,
        currentDnaHashB64: encodeHashToBase64(n.originalDnaHash),
      }));
  },
  fetchCheck: (baseUrl, hash, appVersion) => fetchUpdateCheck(baseUrl, hash, appVersion),
};

export class MigrationUpdateService {
  readonly state = new Signal.State<UpdateState>({
    pending: [],
    show: false,
    everyResponded: false,
    newerBuild: null,
  });

  /** The build version the user last dismissed from the notice. Per-version: a newer build supersedes
   * it and re-shows. In-memory — the poll re-derives `newerBuild` each pass. */
  readonly dismissedBuildVersion = new Signal.State<string | null>(null);

  private started = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private deps: MigrationUpdateDeps = defaultDeps) {}

  /** Begin launch-check + periodic polling. Idempotent and safe to call on every app-switch. */
  start(): void {
    if (this.started) {
      void this.runCheck();
      return;
    }
    this.started = true;
    void this.runCheck();
    this.timer = setInterval(() => void this.runCheck(), POLL_INTERVAL_MS);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.started = false;
  }

  /** Dismiss the build-update notice for a specific version (per-version — a later build re-shows). */
  dismissBuildNotice(version: string): void {
    this.dismissedBuildVersion.set(version);
  }

  /** The build-update notice to show, or null. Shown when there's a newer build, it isn't the
   * dismissed one, and NO migration is pending (a pending migration suppresses the notice). */
  buildNotice(): BuildInfo | null {
    const st = this.state.get();
    // ANY pending migration suppresses the notice — not just the all-or-nothing banner gate (`show`).
    // A partial rollout (some networks superseded, not all) leaves `show` false but `pending`
    // non-empty; the optional build notice must still yield to the pending migration.
    if (st.pending.length > 0) return null;
    const nb = st.newerBuild;
    if (!nb) return null;
    if (nb.version === this.dismissedBuildVersion.get()) return null;
    return nb;
  }

  /** One detection pass: enumerate networks, ask the router about each (sending the app's version so
   * the build axis is answered), update state. Public — the dashboard's "Check for updates" calls it
   * directly and shows a notice from the returned outcome. */
  async runCheck(): Promise<UpdateCheckOutcome> {
    const baseUrl = this.deps.getUrl();
    if (!baseUrl) return "unreachable";

    const networks = await this.deps.listNetworks();
    if (!networks.length) return "none";

    const ownVersion = (this.deps.getOwnVersion ?? getOwnAppVersion)();

    // Check every network concurrently (independent best-effort reads); Promise.all preserves order.
    const checked = await Promise.all(
      networks.map(async net => ({
        net,
        result: await this.deps.fetchCheck(baseUrl, net.currentDnaHashB64, ownVersion),
      }))
    );

    const pending: PendingNetwork[] = [];
    let everyResponded = true;
    let anyResponse = false;
    // Build axis: every per-network response carries the same build answer, but take the highest
    // defensively.
    let highestBuild: BuildInfo | null = null;
    for (const { net, result } of checked) {
      if (result === null) {
        everyResponded = false;
        continue;
      }
      anyResponse = true;
      if (result.has_upgrade && result.target) {
        pending.push({
          installedAppId: net.installedAppId,
          displayName: net.displayName,
          currentDnaHashB64: net.currentDnaHashB64,
          target: result.target,
        });
      }
      const lb = result.latest_build;
      if (lb?.version && (!highestBuild || isNewerVersion(lb.version, highestBuild.version))) {
        highestBuild = lb;
      }
    }
    // Every check failed (router unreachable) → keep prior state, don't wipe.
    if (!anyResponse) return "unreachable";

    // Drop networks whose successor DNA we've already migrated to (the old app lingers with its
    // pre-migration DNA hash, so the router keeps reporting an upgrade for it).
    const stillPending = pending.filter(p => !isMigratedCached(p.target.to_dna_hash));

    // All-or-nothing: the migration prompt surfaces only once EVERY enabled network has a detected
    // migration (and every check answered). A partial rollout stays invisible.
    const show = everyResponded && stillPending.length === networks.length;

    // A build is "newer" only against the running version; `buildNotice()` suppresses it while a
    // migration is pending (the banner takes precedence).
    const newerBuild =
      highestBuild && isNewerVersion(highestBuild.version, ownVersion) ? highestBuild : null;

    this.state.set({ pending: stillPending, show, everyResponded, newerBuild });

    // Manual-check outcome. The migration axis wins: `show` (every network) surfaces the banner, and a
    // PARTIAL rollout (some networks pending) suppresses the build axis too — the notice yields to any
    // pending migration, so the check reports neither "update-available" nor "up to date".
    if (show) return "found";
    if (stillPending.length > 0) return "none";
    if (newerBuild) return "update-available";
    if (highestBuild) return "up-to-date"; // a build answer present, but not newer
    return "none"; // no migration and no build answer — never claim "up to date"
  }
}

export const migrationUpdateService = new MigrationUpdateService();

/** True while ANY of this install's networks has a pending major migration: one global answer, no
 * per-network logic.
 *
 * The signal the external-service surfaces (the HOT↔HF swap and the bridge transfers) pause on.
 * Deliberately the raw pending list and NOT the banner's `show` gate: `show` needs EVERY enabled
 * network to be pending, so a superseded network that isn't the active one leaves it false while
 * the services are already down. Distinct from `migrationModeService.isLocked()`, the stronger
 * browse-only lock once the ceremony has begun; this is the beat before it. */
export function isMigrationRequired(): boolean {
  return migrationUpdateService.state.get().pending.length > 0;
}
