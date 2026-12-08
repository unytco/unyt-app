import { decodeHashFromBase64, encodeHashToBase64 } from "@holochain/client";
import { connectionService } from "./client/connection-service";
import { globalDefinitionService } from "./components/global-definition-service";
import { sessionManager } from "./client/session-manager";
import { formatNumberExact, getUnitPrecision, unitByIndex } from "../utils/formatters";
import type { UnitDetail } from "../types/lane";
import { getCopy } from "../copy/copy";

/**
 * Wraps the transactor migration "close" externs, per network, and drives the
 * close-time M-of-N ceremony: prepare a closing summary, have the GD-configured
 * threshold of notaries approve it (the policy engine), commit the close. The
 * notaries sign only after the close, when the new app fetches its package.
 * A migration spans multiple networks (each a separate installed app); the
 * externs only target the ACTIVE app, so the wizard switches to each network
 * before previewing/closing.
 */

const ALLIANCE = { cap_secret: null, role_name: "alliance", zome_name: "transactor" } as const;

export interface NetworkClosePreview {
  summary: any;
  units: UnitDetail[];
}

/** Make the given network's app the active conductor connection. Required before
 * the migration externs, which route to the active app only.
 *
 * `sessionManager.switchTo` SILENTLY no-ops while the lifecycle is busy
 * (switching/connecting/booting). If that happened here the active app would be
 * unchanged and the caller's irreversible close would run against the WRONG
 * network — so we first wait for the lifecycle to settle, then VERIFY the switch
 * actually landed and throw if it didn't. */
export async function switchToNetwork(installedAppId: string): Promise<void> {
  const started = Date.now();
  const isBusy = (): boolean => {
    const l = sessionManager.lifecycle.get();
    return l === "switching" || l === "connecting" || l === "booting";
  };
  while (isBusy() && Date.now() - started < 30_000) {
    await new Promise<void>(resolve => setTimeout(resolve, 150));
  }

  await sessionManager.switchTo(installedAppId);

  if (sessionManager.currentAppId.get() !== installedAppId) {
    throw new Error(getCopy("migration-error-switch-busy"));
  }
}

/** Read-only preview of what closing the chain would record (balances, carry-forward
 * units, tx summary). Throws; the caller maps the "Fees are still owed" message. */
export async function previewState(): Promise<any> {
  return connectionService.enqueueZomeCall({
    ...ALLIANCE,
    fn_name: "preview_migration_state",
    payload: null,
  });
}

/** Preview the ACTIVE network's closing summary and its unit definitions. Call after
 * switchToNetwork. Never `unytStore.globalUnits`: it holds the units it last read rather than
 * emptying on a failure, so mid-close it can still be answering for the network being left. */
export async function previewActiveNetwork(): Promise<NetworkClosePreview> {
  const summary = await previewState();
  return { summary, units: await activeNetworkUnits() };
}

/** The ACTIVE network's units, or `[]`: symbols are a nicety and must never block a close. */
async function activeNetworkUnits(): Promise<UnitDetail[]> {
  try {
    return (await globalDefinitionService.getGlobalUnitsDetails()) ?? [];
  } catch {
    return [];
  }
}

/** The closing summary of an ALREADY-closed network, off the committed package: a closed
 * chain has no preview left to run, so nothing else can supply a resumed network's balance. */
export async function closedNetworkPreview(pkg: ClosePackage): Promise<NetworkClosePreview> {
  return { summary: pkg.payload?.closing_state ?? null, units: await activeNetworkUnits() };
}

// ---------------------------------------------------------------------------
// Prepare
// ---------------------------------------------------------------------------

/** One closing notary, kept in both forms: raw bytes for the zome calls, b64
 * for display (rows, short keys). */
export interface NotaryRef {
  raw: Uint8Array;
  b64: string;
}

/** What `prepare_closing_summary` hands back: the payload the notaries check,
 * and the GD's closing pair so the ceremony knows whom to ask (N) and how many
 * approvals it needs (M). The payload is opaque to the UI: it round-trips
 * verbatim into the check requests and the close. */
export interface PrepareResult {
  payload: any;
  notaries: NotaryRef[];
  threshold: number;
}

/** Drop outstanding fees, then build the closing summary pinned to the current
 * chain top, BOUND to `targetDnaHashB64` (the detected furthest upgrade target:
 * single-landing). Fees FIRST: any chain activity after preparing voids the
 * summary, so the fee drop must precede it, never follow it. */
export async function prepareClose(targetDnaHashB64: string): Promise<PrepareResult> {
  await connectionService.enqueueZomeCall({ ...ALLIANCE, fn_name: "drop_off_fees", payload: null });
  const resp: any = await connectionService.enqueueZomeCall({
    ...ALLIANCE,
    fn_name: "prepare_closing_summary",
    // The single successor this close binds to — the extern's `target_dna_hash:
    // DnaHash`, decoded from the detected target's b64.
    payload: decodeHashFromBase64(targetDnaHashB64),
  });
  const list: Uint8Array[] = resp?.closing_notaries ?? [];
  const threshold: number = resp?.closing_threshold ?? 0;
  if (threshold === 0 || list.length === 0) {
    throw new Error(getCopy("migration-error-no-notaries"));
  }
  return {
    payload: resp.payload,
    notaries: list.map(raw => ({ raw, b64: encodeHashToBase64(raw) })),
    threshold,
  };
}

// ---------------------------------------------------------------------------
// Notary checks: the policy engine
// ---------------------------------------------------------------------------

/** A notary's decoded verdict on a check request. `CloseCheckResponse` arrives
 * msgpack-decoded with serde's external tagging: unit variants are bare
 * strings, the `Warranted` tuple variant is a single-key object. */
export type CheckVerdict =
  | { kind: "approved" }
  | { kind: "warranted" }
  | { kind: "mismatch" }
  | { kind: "unable" };

export function decodeCheckResponse(raw: any): CheckVerdict {
  if (raw === "Approved") return { kind: "approved" };
  // A target the notary does not approve yet is a definition it has not synced:
  // lag, like a chain top it has not seen.
  if (raw === "StateMismatch" || raw === "TargetNotApproved") return { kind: "mismatch" };
  if (raw && typeof raw === "object" && "Warranted" in raw) return { kind: "warranted" };
  // `UnableToVerify`, a node that is no longer a closing notary, or an unknown
  // shape: substitute rather than wedge.
  return { kind: "unable" };
}

/** One zome call asking `notary` to check `payload` (the agent's own conductor
 * relays it via call_remote). Exposed for the engine's injectable deps.
 *
 * Direct `callZome`, NOT the enqueue path: the queue runs ONE call at a time,
 * which would serialize the ceremony's concurrent slots — a single slow notary
 * would block every other request (and the substitutes, and the eventual
 * close) behind it until the queue's stall timeout. These are remote-bound,
 * independent requests; the engine owns their timing. */
export async function requestCheck(notary: Uint8Array, payload: any): Promise<CheckVerdict> {
  const raw = await connectionService.callZome({
    ...ALLIANCE,
    fn_name: "request_close_check",
    payload: { notary, payload },
  });
  return decodeCheckResponse(raw);
}

/** Ceremony events, one per W4 row change. The generator ends after the M-th
 * `approved` or a terminal `failed`. */
export type CheckEvent =
  | { kind: "contacted"; notary: string }
  | { kind: "approved"; notary: string }
  | { kind: "replaced"; notary: string; substitute: string }
  | { kind: "retrying"; notary: string; attempt: number }
  | { kind: "failed"; reason: "warranted" | "exhausted" };

/** Slowness is expected, not failure: a notary recomputes the agent's whole
 * state before approving, over remote calls. The per-request timeout is
 * generous, `StateMismatch` retries back off (the notary's DHT view is catching
 * up), and there is deliberately NO overall deadline: the step runs until M
 * approvals land or the notary list is exhausted. */
export interface PolicyOpts {
  /** Per check request. Default 120s. */
  perRequestTimeoutMs?: number;
  /** Delay between `StateMismatch` retries of the same notary. Default 5s. */
  mismatchBackoffMs?: number;
  /** `StateMismatch` retries of the SAME notary before substituting. Default 3. */
  maxMismatchRetries?: number;
}

/** Injectable seams so the policy is unit-testable with deterministic timing
 * and no conductor. Defaults are the real implementations. */
export interface CollectDeps {
  requestCheck: (notary: Uint8Array, payload: any) => Promise<CheckVerdict>;
  rand: () => number;
  sleep: (ms: number) => Promise<void>;
}

const defaultCollectDeps: CollectDeps = {
  requestCheck,
  rand: Math.random,
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
};

/** Fisher–Yates on a copy — random M selection + a randomly-ordered substitute
 * queue in one shuffle. */
function shuffled<T>(xs: readonly T[], rand: () => number): T[] {
  const out = xs.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const TIMEOUT = Symbol("timeout");

/**
 * Collect `threshold` approvals of `prep.payload`: the driver-side policy as a
 * pure, injectable engine. M random notaries are contacted concurrently; a
 * timeout / `UnableToVerify` / transport error substitutes a random
 * not-yet-tried notary; `StateMismatch` retries the SAME notary with backoff
 * (DHT lag) before substituting; `Warranted` aborts the ceremony; running out
 * of substitutes below M fails as `exhausted`. The engine stops at M,
 * abandoning in-flight requests (late responses are ignored; approvals are
 * re-collected on any retry anyway).
 */
export async function* collectApprovals(
  prep: PrepareResult,
  opts: PolicyOpts = {},
  deps: CollectDeps = defaultCollectDeps
): AsyncGenerator<CheckEvent, void, void> {
  const perRequestTimeoutMs = opts.perRequestTimeoutMs ?? 120_000;
  const mismatchBackoffMs = opts.mismatchBackoffMs ?? 5_000;
  const maxMismatchRetries = opts.maxMismatchRetries ?? 3;

  const order = shuffled(prep.notaries, deps.rand);
  const queue = order.slice(prep.threshold); // randomly-ordered substitutes
  let approvedCount = 0;
  let activeSlots = 0;
  let done = false;
  let failure: "warranted" | "exhausted" | null = null;

  // Slots push events; the generator drains. A tiny hand-rolled channel keeps
  // the engine dependency-free.
  const events: CheckEvent[] = [];
  let wake: (() => void) | null = null;
  const push = (e: CheckEvent): void => {
    events.push(e);
    wake?.();
    wake = null;
  };

  const fail = (reason: "warranted" | "exhausted"): void => {
    if (done) return;
    done = true;
    failure = reason;
    push({ kind: "failed", reason });
  };

  const runSlot = async (initial: NotaryRef): Promise<void> => {
    activeSlots++;
    let current = initial;
    let mismatches = 0;
    push({ kind: "contacted", notary: current.b64 });
    try {
      while (!done) {
        let verdict: CheckVerdict | typeof TIMEOUT;
        try {
          verdict = await Promise.race<CheckVerdict | typeof TIMEOUT>([
            deps.requestCheck(current.raw, prep.payload),
            deps.sleep(perRequestTimeoutMs).then((): typeof TIMEOUT => TIMEOUT),
          ]);
        } catch {
          // Transport/zome error — same class as a timeout: substitute.
          verdict = TIMEOUT;
        }
        if (done) return; // completed/failed while in flight — abandon

        if (verdict === TIMEOUT || verdict.kind === "unable") {
          const substitute = queue.shift();
          if (!substitute) return; // slot exhausted — completion check below
          push({ kind: "replaced", notary: current.b64, substitute: substitute.b64 });
          current = substitute;
          mismatches = 0;
          continue;
        }
        if (verdict.kind === "mismatch") {
          mismatches++;
          if (mismatches <= maxMismatchRetries) {
            push({ kind: "retrying", notary: current.b64, attempt: mismatches });
            await deps.sleep(mismatchBackoffMs);
            continue;
          }
          // Repeated mismatch — its view isn't catching up; substitute.
          const substitute = queue.shift();
          if (!substitute) return;
          push({ kind: "replaced", notary: current.b64, substitute: substitute.b64 });
          current = substitute;
          mismatches = 0;
          continue;
        }
        if (verdict.kind === "warranted") {
          fail("warranted");
          return;
        }
        approvedCount++;
        push({ kind: "approved", notary: current.b64 });
        if (approvedCount >= prep.threshold) done = true;
        return;
      }
    } finally {
      activeSlots--;
      // A dead slot with no substitutes can make the threshold unreachable even
      // while other slots are still in flight: remaining possible = approved + active.
      if (!done && approvedCount + activeSlots < prep.threshold) fail("exhausted");
      wake?.(); // let the drain loop re-check completion
      wake = null;
    }
  };

  for (const notary of order.slice(0, prep.threshold)) void runSlot(notary);

  // Drain until terminal. Success ends the ceremony the moment the M-th
  // `approved` event is delivered: in-flight requests are abandoned, not
  // awaited (their late results are ignored by the `done` guard).
  for (;;) {
    while (events.length > 0) yield events.shift()!;
    if (done || failure !== null) return;
    await new Promise<void>(resolve => {
      wake = resolve;
    });
  }
}

// ---------------------------------------------------------------------------
// Close + resume probe
// ---------------------------------------------------------------------------

/** The committed close as read back from the chain. */
export interface ClosePackage {
  payload: any;
  close_action: any;
}

/** Read back the committed close, or null if the chain has not been closed
 * (the extern errors "No closing state summary found" when no ClosingStateSummary
 * exists). Any error is swallowed to null — callers treat a present package as
 * proof the chain is closed and absence as "not closed yet". Chain state is the
 * source of truth, so this doubles as the wizard's resume probe. */
export async function isClosed(): Promise<ClosePackage | null> {
  try {
    return await connectionService.enqueueZomeCall({
      ...ALLIANCE,
      fn_name: "get_migration_close_state",
      payload: null,
    });
  } catch {
    return null;
  }
}

/** Close the ACTIVE network's chain once M notaries approved it, then read back
 * the committed close package. Returns the package (or null if only the
 * read-back failed). Throws with a user-facing message if the close fails. */
export async function closeChain(payload: any): Promise<ClosePackage | null> {
  try {
    await connectionService.enqueueZomeCall({
      ...ALLIANCE,
      fn_name: "close_agent_chain",
      payload,
    });
  } catch (err) {
    // A "Retry" after a lost response re-runs close_agent_chain against a chain
    // the first attempt already closed; the host then rejects (can't write to a
    // closed chain), which would strand the user on a permanent error. The chain
    // is already closed exactly as intended — so if a close package now exists,
    // treat this as success and return it. Only rethrow if nothing was closed.
    const existing = await isClosed();
    if (existing) return existing;
    throw err;
  }
  // The chain is now closed (irreversible). The read-back is best-effort: a failure
  // here must NOT make the caller retry the destructive steps above — that retry
  // would re-run on an already-closed chain and fail forever. The new app re-reads
  // the close via the migration service, so a missing package here is non-fatal.
  return isClosed();
}

/** Format a balance with its unit's symbol, e.g. "1,250.75 Ⓤ". An unresolved unit renders
 * the bare amount, never the key. */
export function formatBalance(
  amount: string | number,
  unitIndex: string,
  units: UnitDetail[]
): string {
  const unit = unitByIndex(unitIndex, units);
  const amt = formatNumberExact(String(amount), getUnitPrecision(unit));
  const symbol = unit?.unit_symbol || unit?.unit_name;
  return symbol ? `${amt} ${symbol}` : amt;
}

// ---------------------------------------------------------------------------
// Close-summary persistence
// ---------------------------------------------------------------------------

const SUMMARY_TEXT_KEY = "unyt_migration_summary";

/** Persist the human-readable per-network close summary the wizard rendered on
 * its done screen, so the permanent W6b banner can keep offering "Copy summary"
 * across restarts (this install stays browse-only forever after the close). */
export function saveCloseSummaryText(text: string): void {
  try {
    localStorage.setItem(SUMMARY_TEXT_KEY, text);
  } catch {
    /* storage unavailable — the copy affordance just won't be offered */
  }
}

export function loadCloseSummaryText(): string | null {
  try {
    return localStorage.getItem(SUMMARY_TEXT_KEY);
  } catch {
    return null;
  }
}
