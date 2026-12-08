// Persisted keys + lineage scoping for the migration-mode lock's signals.
//
// The lock is PER-LINEAGE. Per version-migration `unyt-ui.md` § Migration mode it lives only on the
// closing (current-lineage) side — "a fresh install or join on the new version is never locked", and it is
// "derived, not stored ... chain state is authoritative". But a migration release upgrades a lineage
// IN PLACE (same app identifier → same webview storage; `carry_forward_identity` brings the lair across),
// so if these signals were stored unscoped, a closed predecessor's lock would carry onto a fresh successor
// and block the very join that performs the migration open. Scoping the keys by lineage keeps each
// version's lock to itself: a new lineage starts with no keys → unlocked, exactly as the spec requires.
//
// Storage is passed in (not read from `localStorage` directly) so the read logic is pure and unit-testable.

/** Raw (pre-lineage-scoping) keys. Still read for the one-time legacy migration of an app that was
 * already locked by an older, unscoped build. */
export const STARTED_KEY = "unyt_migration_started";
export const CLOSED_KEY = "unyt_migration_closed_networks";

/** Minimal storage surface — what the readers need from `localStorage` (or a test double). */
export type LockStorageReader = Pick<Storage, "getItem">;

/** The running lineage — `major.minor` of the build version (`__APP_VERSION__`, injected from
 * `src-tauri/tauri.conf.json`; the release-patterns lineage). INVARIANT: this must equal the `major.minor`
 * that Rust `get_version()` (`src-tauri/Cargo.toml`) uses to build installedAppIds, since
 * [`readClosedForLineage`] matches closes on the app_id's version tag — the release process bumps both
 * files together, so they do not drift at major.minor. */
export function currentLineage(): string {
  const v = (typeof __APP_VERSION__ === "string" && __APP_VERSION__) || "0.0.0";
  const [major = "0", minor = "0"] = v.split(".");
  return `${major}.${minor}`;
}

/** A lineage-scoped storage key, e.g. `unyt_migration_started:0.94`. */
export function lineageKey(base: string, lineage: string = currentLineage()): string {
  return `${base}:${lineage}`;
}

/** The `major.minor` lineage tag at the END of an app_id (`{prefix}-{slug}-{major.minor}`, with an optional
 * `-{n}` collision-dedup suffix), or `null` when the id carries NO version tag at all — e.g. the mock
 * network id `unyt-app-mock`, which is lineage-agnostic. Anchored at the end so a slug that itself
 * contains a version segment can't false-match. */
export function appIdLineage(appId: string): string | null {
  return appId.match(/-(\d+\.\d+)(?:-\d+)?$/)?.[1] ?? null;
}

/** Whether an installedAppId's version tag is exactly `lineage` (false for an untagged id — use
 * [`appIdLineage`] when "untagged" must be told apart from "a different lineage"). `0.9` won't match
 * `...-0.93`; a `-{n}` collision suffix is tolerated. */
export function appIdInLineage(appId: string, lineage: string): boolean {
  return appIdLineage(appId) === lineage;
}

function parseStringArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** The closed-network app_ids in effect for `lineage`: the lineage-scoped key when present, else the
 * legacy unscoped key — either way FILTERED to this lineage, so a prior lineage's closes can never lock a
 * fresh successor. (The filter is also the one-time migration path from a pre-scoping build.) */
export function readClosedForLineage(storage: LockStorageReader, lineage: string): string[] {
  const scoped = storage.getItem(lineageKey(CLOSED_KEY, lineage));
  const ids = parseStringArray(scoped ?? storage.getItem(CLOSED_KEY));
  // Keep an app_id unless it is tagged with a DIFFERENT lineage: a prior lineage's close (`...-0.93` on
  // lineage 0.94) is dropped so it can't lock a fresh successor, but an UNTAGGED id, such as the mock
  // network's `unyt-app-mock`, is lineage-agnostic and always kept (else the mock build's lock vanishes on
  // reload). This filter is also the one-time migration of a legacy unscoped key.
  return ids.filter(id => {
    const tag = appIdLineage(id);
    return tag === null || tag === lineage;
  });
}

/** Whether the begin-flag is set for `lineage`. The begin-flag is a TRANSIENT, same-lineage signal for the
 * "begun but nothing closed yet" window — the chain-derived closes are the authoritative persistent lock
 * ([`readClosedForLineage`]) — so it is only ever read lineage-scoped and is never inherited across a build
 * or lineage transition. A migration successor (new lineage) and a minor same-lineage UI update both read
 * their own (absent) scoped flag → not started: a minor release does not migrate or close, so it simply
 * runs unlocked ("nothing happened"), and a successor is never locked by the predecessor's ceremony. */
export function readStartedForLineage(storage: LockStorageReader, lineage: string): boolean {
  return storage.getItem(lineageKey(STARTED_KEY, lineage)) === "1";
}
