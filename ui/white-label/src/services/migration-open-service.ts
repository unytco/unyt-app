import { connectionService } from "./client/connection-service";
import { getMigrationServiceUrl, stripTrailingSlash } from "./migration-update-service";
import { errorMessage, isDHTPropagationError } from "./dht-retry";
import { isTimeoutError, isNoGlobalDefinitionError } from "../utils/formatters";

/**
 * Open/restore side of DNA migration. BEFORE a network is installed, the join
 * flow asks the router for the predecessor lineage and fetches the committed
 * closing-summary package `{ payload, notary_signatures, close_action }`. The
 * package then rides the install as the alliance role's `init_properties`, so the
 * DNA's `init` opens the ledger on the new DNA at genesis — no post-install zome
 * call. "Already migrated?" is a purely local cache (`markMigrated`/
 * `isMigratedCached`) keyed by DNA hash.
 */

export interface Predecessor {
  from_dna_hash: string;
  from_version: string;
}

interface MigrationOptionsResponse {
  to_dna_hash: string;
  options: Predecessor[];
}

/** The closing-summary package, exactly as the router forwards it from the old
 * DHT. Opaque to the UI — it rides the install as the alliance role's
 * `init_properties` verbatim (see `network-manager.installApp`). */
export interface MigrationPackage {
  payload: any;
  notary_signatures: any[];
  close_action: any;
}

/** Typed outcome of POST /v1/migrate — the UI branches on `kind`. `transient`
 * is NOT "no migration": the join flow shows a retry notice for it and only the
 * definitive `no_close_found` opens the new-vs-migrating fork. */
export type MigrateResult =
  | { kind: "package"; package: MigrationPackage }
  | { kind: "no_close_found" } // definitive: no close on the old DNA (yet)
  | { kind: "warranted"; details?: unknown }
  | { kind: "transient"; code: string } // retryable (router/notary unavailable)
  | { kind: "error"; code: string; message: string };

/** Typed outcome of GET /v1/migration-options. The failure/absence split is a
 * safety boundary: `transient` (router unreachable, non-2xx, or an unparseable
 * body) is retryable and must NEVER be read as "no predecessor" — only the
 * definitive `none` (a healthy HTTP 200 whose `options` is empty: chain root or
 * detection unconfigured) may proceed as a fresh install. Collapsing the two lets
 * a carried-forward user silently fresh-install past a down router, losing the W8
 * restore. */
export type MigrationOptionsResult =
  | { kind: "predecessor"; predecessor: Predecessor }
  | { kind: "none" } // definitive: healthy 200 with no predecessor (chain root / unconfigured)
  | { kind: "transient"; code: string }; // retryable (router unreachable / non-2xx / bad body)

// ----- router clients (pure, injectable fetch) -----

/** GET /v1/migration-options — the immediate predecessor of the new DNA. Returns a
 * discriminated result so the join flow can tell a definitive "no predecessor"
 * (proceed fresh) apart from router trouble (retry), which must not fail open. */
export async function fetchMigrationOptions(
  baseUrl: string,
  toDnaHashB64: string,
  fetchImpl: typeof fetch = fetch
): Promise<MigrationOptionsResult> {
  let resp: Response;
  try {
    const url = `${stripTrailingSlash(baseUrl)}/v1/migration-options?to_dna_hash=${encodeURIComponent(toDnaHashB64)}`;
    resp = await fetchImpl(url);
  } catch (error) {
    // Transport failure (router down / offline / DNS) — retryable, NEVER "no predecessor".
    console.warn("migration-options transport failure:", error);
    return { kind: "transient", code: "all_orgs_unhealthy" };
  }
  // A non-2xx is router/notary trouble, not a definitive answer — retryable.
  if (!resp.ok) return { kind: "transient", code: "unable_to_verify" };
  // A 200 whose body doesn't parse into an `options` array is as broken as no
  // response (mirrors fetchMigrate's partial-package guard) — transient, never a
  // silent fresh-install past a malformed answer.
  const body = (await resp.json().catch(() => null)) as MigrationOptionsResponse | null;
  if (!body || !Array.isArray(body.options)) return { kind: "transient", code: "unable_to_verify" };
  // ONLY a genuinely empty array is the definitive "no predecessor" (proceed fresh).
  // A non-empty array whose first entry isn't a well-formed predecessor (e.g.
  // `[null]`) is a malformed answer, not an empty one — transient, never `none`, so a
  // broken body can't silently fresh-install past it.
  if (body.options.length === 0) return { kind: "none" };
  const predecessor = body.options[0];
  if (!predecessor || typeof predecessor.from_dna_hash !== "string") {
    return { kind: "transient", code: "unable_to_verify" };
  }
  return { kind: "predecessor", predecessor };
}

/** POST /v1/migrate — the notary read+sign. Maps the response/errors to a MigrateResult. */
export async function fetchMigrate(
  baseUrl: string,
  body: { to_dna_hash: string; agent_pubkey: string },
  fetchImpl: typeof fetch = fetch
): Promise<MigrateResult> {
  let resp: Response;
  try {
    resp = await fetchImpl(`${stripTrailingSlash(baseUrl)}/v1/migrate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return { kind: "transient", code: "all_orgs_unhealthy" };
  }
  const json: any = await resp.json().catch(() => ({}));
  if (resp.ok) {
    // A 200 missing a package field is as broken as no response — transient, not a partial package.
    if (json?.payload == null || json?.notary_signatures == null || json?.close_action == null) {
      return { kind: "transient", code: "unable_to_verify" };
    }
    return {
      kind: "package",
      package: {
        payload: json.payload,
        notary_signatures: json.notary_signatures,
        close_action: json.close_action,
      },
    };
  }
  const code: string = json?.error?.code ?? "internal";
  const message: string = json?.error?.message ?? `migrate failed (${resp.status})`;
  switch (code) {
    case "no_close_found":
      return { kind: "no_close_found" };
    case "warranted":
      return { kind: "warranted", details: json?.error?.details };
    case "all_orgs_unhealthy":
    case "unable_to_verify":
    case "rate_limited":
    // `internal` / `auth_failed` are our-side faults, not a definitive "no close exists":
    // transient (retry once fixed), never a terminal fork that loses the migrated ledger.
    case "internal":
    case "auth_failed":
      return { kind: "transient", code };
    default:
      return { kind: "error", code, message };
  }
}

// ----- convenience wrappers using the configured router + active app -----

export async function migrationOptions(toDnaHashB64: string): Promise<MigrationOptionsResult> {
  const baseUrl = getMigrationServiceUrl();
  // A build that names an empty router has migration off: nothing to migrate, so a fresh join
  // proceeds. Unlike a named router failing mid-call (transient above), a retry could never
  // succeed, so it must not dead-end the join.
  if (!baseUrl) return { kind: "none" };
  return fetchMigrationOptions(baseUrl, toDnaHashB64);
}

export async function requestMigration(
  toDnaB64: string,
  agentPubkeyB64: string
): Promise<MigrateResult> {
  const baseUrl = getMigrationServiceUrl();
  if (!baseUrl) return { kind: "transient", code: "all_orgs_unhealthy" };
  // `from` is omitted — the router discovers the source DNA that closed toward `to`.
  return fetchMigrate(baseUrl, { to_dna_hash: toDnaB64, agent_pubkey: agentPubkeyB64 }, fetch);
}

// ----- restore open (drive `init` on the freshly-installed cell) -----

/** Retry timing for a too-early install — matches sync-state's
 * INTERVAL_SYNCING_MS (poll cadence) and waitForSync's give-up (the successor
 * GlobalDefinition can take minutes to come into effect after a fresh publish). */
const RESTORE_INIT_RETRY_MS = 3_000;
const RESTORE_INIT_TIMEOUT_MS = 10 * 60 * 1000;

const ALLIANCE_PROBE = {
  cap_secret: null,
  role_name: "alliance",
  zome_name: "transactor",
  fn_name: "verify_if_migrated",
  payload: null,
} as const;

/** How the restore's `init` drive ended. */
export type RestoreInitOutcome =
  | "migrated" // init opened the migrated chain (verify_if_migrated === true)
  | "timed-out" // still too-early after the deadline — genuinely slow, safe to keep waiting
  | "failed"; // a permanent failure, or a success reporting the chain NOT migrated

/** The successor GlobalDefinition is not yet in effect — a *too-early* install,
 * which is timing, not a permanent fault; the DNA's `init` (open.rs) attaches the
 * "too-early install retries once one is in effect" hint. The exact DNA wording
 * lives in one place — `formatters.isNoGlobalDefinitionError`. NB: open.rs wraps
 * *every* successor-GD resolution failure with that hint, so a genuinely broken GD
 * is retried too — the DNA itself can't distinguish, the balance stays safe on the
 * old network, and the bounded wait + actionable "timed-out" notice is the fallback. */
function isSuccessorGdNotInEffect(err: unknown): boolean {
  return isNoGlobalDefinitionError(errorMessage(err).toLowerCase());
}

/** A transient hiccup driving `init` right after connect — DHT propagation or a
 * zome-call timeout/queue-stall (the app's canonical `isTimeoutError` matches
 * "zome call timeout"/"zome call stalled") — retryable within the deadline. */
function isTransientOpenError(err: unknown): boolean {
  return isDHTPropagationError(err) || isTimeoutError(err);
}

/** Drive the freshly-installed cell's `init` — which reads the install-time
 * `init_properties` and opens the migrated chain — and classify the result. The
 * probe is `verify_if_migrated`: read-only (so it dedups and jumps the boot queue
 * via the wizard-bypass list, exactly where the retired `migration_init` ran),
 * and its `true` return confirms the chain actually opened migrated (a `false`
 * means `init` ran without applying the package — not migrated).
 *
 *  - success + migrated -> "migrated";
 *  - too-early (successor GD not yet in effect) or a transient hiccup -> retry
 *    until `init` succeeds or the deadline passes ("timed-out"); `onWaiting` fires
 *    once, when the wait starts, so the shell can show the finishing-setup state;
 *  - any permanent failure, or a success reporting NOT migrated -> "failed".
 *
 * `now`/`sleep` are injectable so the retry policy is unit-testable without real time. */
export async function driveRestoreInit(
  opts: {
    onWaiting?: () => void;
    retryMs?: number;
    timeoutMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  } = {}
): Promise<RestoreInitOutcome> {
  const retryMs = opts.retryMs ?? RESTORE_INIT_RETRY_MS;
  const timeoutMs = opts.timeoutMs ?? RESTORE_INIT_TIMEOUT_MS;
  // performance.now() is monotonic, so a wall-clock step (NTP/OS time change)
  // during the up-to-10-minute wait can't skew the deadline.
  const now =
    opts.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const deadline = now() + timeoutMs;
  let waiting = false;

  for (;;) {
    try {
      const migrated = await connectionService.enqueueZomeCall<boolean>({ ...ALLIANCE_PROBE });
      if (!migrated) {
        // init ran but did not apply the package (no OpeningStateSummary) — the
        // most alarming failure mode, so log it (the old path logged every failure).
        console.error("[migration] restore init ran but the chain is not migrated");
        return "failed";
      }
      return "migrated";
    } catch (err) {
      const retryable = isSuccessorGdNotInEffect(err) || isTransientOpenError(err);
      if (retryable && now() < deadline) {
        if (!waiting) {
          waiting = true;
          opts.onWaiting?.();
        }
        await sleep(retryMs);
        continue;
      }
      if (retryable) return "timed-out"; // deadline passed while still too-early/transient
      console.error("[migration] restore init failed permanently:", err);
      return "failed";
    }
  }
}

// ----- already-migrated cache (keyed by app version + DNA hash) -----

const MIGRATED_CACHE_KEY = "unyt_migrated_networks";

function cacheEntry(dnaHashB64: string): string {
  // Keyed by DNA hash only: a migrated chain stays migrated regardless of app
  // version, and a DNA hash is unique to its version — so the prior
  // app-version prefix only invalidated the cache every release for no benefit.
  return dnaHashB64;
}

function loadMigratedSet(): Set<string> {
  try {
    const raw = localStorage.getItem(MIGRATED_CACHE_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

/** Record that this DNA has been migrated under the current app version. */
export function markMigrated(dnaHashB64: string): void {
  try {
    const set = loadMigratedSet();
    set.add(cacheEntry(dnaHashB64));
    localStorage.setItem(MIGRATED_CACHE_KEY, JSON.stringify([...set]));
  } catch {
    // ignore storage failures
  }
}

export function isMigratedCached(dnaHashB64: string): boolean {
  return loadMigratedSet().has(cacheEntry(dnaHashB64));
}
