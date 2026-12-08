import {
  AgentInfoResponse,
  AppWebsocket,
  DumpNetworkMetricsResponse,
  encodeHashToBase64,
  PeerMetaInfoResponse,
  TransportStats,
} from "@holochain/client";
import { isWeaveContext, WeaveClient } from "@theweave/api";
import { Signal } from "@tnesh-stack/signals";
import { nanoid } from "nanoid";
import { BridgingAgreementUiProperties } from "../../types/bridging";
import type { GlobalDefinition } from "../../types/global";
import { INIT_MESSAGES, isTauriContext } from "../../utils/conts";
import { isTooEarlyInstallError } from "../../utils/formatters";
import { CONNECTION_LOST_MESSAGE, errorMessage, isConnectionError } from "../dht-retry";
import { fireAndForget } from "../../utils/fire-and-forget";
import { appletServices } from "../../we";
import { laneService } from "../components/admin/lane-service";
import { agreementService } from "../components/agreement/agreement-service";
import { codeTemplateService } from "../components/code-template-service";
import { globalDefinitionService } from "../components/global-definition-service";
import { transactionService } from "../components/transaction-service";
import { dnaService } from "./dna-service";
import { signalBus } from "./signal-bus";
import { transferInRequestsDB } from "../db/transfer-in-requests-db";
import { zomeCallHistoryDB } from "../db/zome-call-history-db";
import { UnytStore } from "./signal-store/store";

/**
 * Enhanced service for handling Holochain connection with automatic retry
 */

export type QueuedZomeCall = {
  id: string;
  cap_secret?: any;
  role_name: string;
  zome_name: string;
  fn_name: string;
  payload: any;
  queued_at: number;
};

export type ZomeCallHistoryEntry = {
  id: string;
  timestamp: number;
  fn_name: string;
  role_name: string;
  zome_name: string;
  duration_ms: number;
  success: boolean;
  payload?: any;
  error?: string;
  result?: any;
};

/** Window events the connection service dispatches for the UI's error overlay:
 * `-failed` shows it (a bounded, actionable state), `-restored` clears it (in
 * every mode — the Tauri conductor-health "recovered" event only fires in the
 * desktop shell). */
export const CONNECTION_FAILED_EVENT = "holochain-connection-failed";
export const CONNECTION_RESTORED_EVENT = "holochain-connection-restored";

/** Live connection health, for an HONEST status indicator. Distinct from the
 * one-way `boot.appReady` latch (which stays true through a stall): `connected`
 * = a heartbeat-verified live socket, `degraded` = socket up but the conductor
 * stopped answering (a freeze), `reconnecting` = dropped and actively retrying,
 * `disconnected` = the auto-reconnect loop gave up (terminal — no retry is
 * scheduled), `connecting` = initial. Only `reconnecting` pauses the queue;
 * `disconnected` lets calls dispatch again so a user action can re-trigger a
 * connect. */
export type ConnectionHealth =
  | "connecting"
  | "connected"
  | "degraded"
  | "reconnecting"
  | "disconnected";

/** The health a connect can start from that means it is restoring a connection
 * the app already had, so what the app is holding was fetched before the drop.
 * `connecting` is a first boot, which fetches everything anyway. */
const RECOVERING_HEALTH: ReadonlySet<ConnectionHealth> = new Set([
  "degraded",
  "reconnecting",
  "disconnected",
]);

/** After this many consecutive failed connect attempts, surface the actionable
 * error overlay ONCE while still retrying in the background — instead of leaving
 * the user on an indefinite "Connecting…" spinner until the ~100-retry circuit
 * breaker (~1h) trips. */
export const EARLY_FAILURE_NOTICE_ATTEMPTS = 5;

/** Resolve the websocket URL to (re)connect with, in precedence order:
 * an explicit per-app credential port, then the URL passed to this attempt,
 * then the LAST URL that actually connected (so a reconnect that is handed no
 * URL — e.g. the callZome in-place retry calls `connect()` with none — still
 * recovers), then the current socket's URL. `undefined` is valid: direct Tauri
 * IPC needs no URL. The `_lastConnectedUrl` rung is the fix for the reconnect
 * loop that dialed `undefined` forever after an unexpected drop. */
export function resolveConnectUrl(opts: {
  credentialPort: number | null;
  url?: string | undefined;
  lastConnectedUrl?: string | undefined;
  socketUrl?: string | undefined;
}): string | undefined {
  if (opts.credentialPort) return `ws://127.0.0.1:${opts.credentialPort}`;
  return opts.url || opts.lastConnectedUrl || opts.socketUrl || undefined;
}

/** Whether a connect error can NEVER succeed on retry, so the loop must stop
 * immediately and surface the overlay rather than burn ~100 retries (~1h) on
 * it. The signature case: `ConnectionUrlMissing` / "no url provided and not in
 * a launcher environment" — no URL means every attempt fails identically. */
export function isNonRetryableConnectError(e: any): boolean {
  const msg = (e?.message || String(e) || "").toLowerCase();
  return (
    msg.includes("no url provided") ||
    msg.includes("connectionurlmissing") ||
    msg.includes("not in a launcher environment")
  );
}

/** The subset of a browser socket the connection layer reads. */
export interface AppTransportSocket {
  readyState: number;
  url?: string;
  close?: () => void;
  addEventListener?: (type: string, listener: (event: any) => void) => void;
}

/** The browser socket an `AppWebsocket` is talking over, or null when it is not
 * talking over one. Direct Tauri IPC hands `AppWebsocket` a `TauriAppTransport`,
 * whose only fields are `command` and `unsubscribeSignals`, so the shipped desktop
 * and Android app has no socket to read at any point in its life. */
export function appTransportSocket(client: unknown): AppTransportSocket | null {
  return (client as any)?.client?.socket ?? null;
}

const WEBSOCKET_OPEN = 1;

/** Whether the transport is observably dead. Only a socket can be: a client that
 * offers none is live as far as inspection goes, and is probed by asking the
 * conductor instead (`appInfo()`, which every transport carries). */
export function isTransportDown(client: unknown): boolean {
  if (!client) return true;
  const socket = appTransportSocket(client);
  return !!socket && socket.readyState !== WEBSOCKET_OPEN;
}

/** Whether a zome call only reads. It decides which calls may be reissued over a fresh
 * connection, which calls the migration gate lets through, and which are deduplicated,
 * so it errs safe: anything it does not recognise counts as a write. Exported so a suite
 * can hold it to the fn_names the app actually calls.
 *
 * `whoami` and `verify_if_migrated` are reads whose names carry no read-ish prefix.
 * `verify_if_migrated` is the migration probe the restore path calls to drive `init`. */
export function isReadOnlyZomeCall(fn_name: string): boolean {
  return (
    fn_name.startsWith("get_") ||
    fn_name.startsWith("check_") ||
    fn_name.startsWith("search_") ||
    fn_name.startsWith("preview_") ||
    fn_name === "whoami" ||
    fn_name === "verify_if_migrated"
  );
}

/** Pure dispatch-eligibility for one queued zome call — extracted so the boot-queue
 * ordering has a fast, CI-runnable contract. (The Tier-2 UI specs that exercise it do
 * NOT run in CI, which is how a regression once shipped an onboarding deadlock: the
 * global-init wizard's first template read was gated behind an enforced boot trio that
 * onboarding can never complete.)
 *
 * A call may dispatch when ANY holds:
 *  - it is an unconditional-bypass call (`wizardBypass` ⇒ UNCONDITIONAL_BYPASS_FNS — never
 *    waits for the trio); OR
 *  - it is a template read AND the wizard is open (`wizardActive`) — onboarding needs its
 *    first step to run before the trio can complete, so template reads bypass the trio
 *    only then (on a normal boot they wait, preserving the dashboard-ledger ordering); OR
 *  - the enforced boot trio is already complete; OR
 *  - it is itself an enforced call whose predecessors have all been tried. */
export function isZomeCallEligible(
  fnName: string,
  ctx: {
    wizardActive: boolean;
    enforcedComplete: boolean;
    triedFns: Set<string>;
    wizardBypass: Set<string>;
    wizardOnlyBypass: Set<string>;
    enforced: string[];
  }
): boolean {
  if (ctx.wizardBypass.has(fnName)) return true;
  if (ctx.wizardActive && ctx.wizardOnlyBypass.has(fnName)) return true;
  if (ctx.enforcedComplete) return true;
  if (ctx.enforced.includes(fnName)) {
    return ctx.enforced.slice(0, ctx.enforced.indexOf(fnName)).every(fn => ctx.triedFns.has(fn));
  }
  return false;
}

// ---------------------------------------------------------------------------
// Boot-queue fn-name lists. EXPORTED so connection-queue-eligibility.test.ts can pin the
// exact membership the onboarding-deadlock fix depends on: moving get_code_templates_lib
// from WIZARD_ONLY_BYPASS_FNS back into UNCONDITIONAL_BYPASS_FNS is the C06 regression, and
// that test now fails on it. Keep these as the single source of truth for the class fields.
// ---------------------------------------------------------------------------

/** The enforced boot trio: dispatched in order, and every other non-bypass call waits
 * until all three have been tried (see enforcedQueueComplete). */
export const ENFORCED_BOOT_FNS = ["whoami", "get_smart_agreement", "get_ledger"];

/** Template warm-up reads that bypass the enforced trio ONLY while the global-init wizard
 * is open (set via setWizardActive). Rationale: on a NORMAL boot they were front-of-queue
 * and eligible before the trio, so ~24s of template fetches (at 4s RTT) preempted the
 * ledger the dashboard needs — nothing on the first painted frame consumes them there (the
 * app view renders only after appReady). But ONBOARDING is different: the wizard IS the
 * first frame and its very first step reads the template library, so gating those reads
 * behind a trio that onboarding never completes (no dashboard mounts while appReady=false,
 * the sync loop parks at "connected" without a global-def, and the wizard's own whoami is a
 * later step) deadlocks the wizard. Scoping the bypass to "wizard open" keeps C06's
 * normal-boot ordering while letting onboarding proceed. */
export const WIZARD_ONLY_BYPASS_FNS = [
  "get_code_templates_lib",
  "get_smart_agreements_for_code_template",
];

/** Calls that ALWAYS bypass the enforced trio (wizard open or not) — onboarding/migration
 * writes + reads that must jump the boot queue regardless of phase. NB: "unconditional",
 * distinct from WIZARD_ONLY_BYPASS_FNS above. */
export const UNCONDITIONAL_BYPASS_FNS = [
  "get_current_global_definition",
  // The same read for a write rather than a spend: the screens that build a GD
  // edit ask for the newest, and they are the onboarding screens.
  "get_latest_global_definition",
  "create_code_template",
  "create_smart_agreement",
  "initialize_global_definition",
  "initialize_lane",
  "get_smart_agreement",
  "get_smart_agreement_all_versions",
  "update_smart_agreement",
  "search_smart_agreement",
  "get_all_my_smart_agreements",
  "get_all_smart_agreements",
  "preview_migration_state",
  "drop_off_fees",
  "prepare_closing_summary",
  "request_close_check",
  "close_agent_chain",
  "get_migration_close_state",
  // The restore's init-driving probe must jump the boot queue exactly where the retired
  // migration_init did: it drives `init` on the freshly-installed cell, and the enforced
  // boot calls cannot complete until that cell is open — so without the bypass the probe
  // stalls behind a queue that is itself blocked on the probe.
  "verify_if_migrated",
];

export class ConnectionService {
  public client: AppWebsocket | null = null;
  public weaveClient: WeaveClient | null = null;
  public unytStoreSignal = new Signal.State<UnytStore | undefined>(undefined);
  /** Live health for the footer indicator (bug 7 — the dot must not read
   * "connected" through a conductor freeze). Updated at connect success, on
   * each heartbeat verdict, and on disconnect. */
  public connectionHealth = new Signal.State<ConnectionHealth>("connecting");

  /** Last-known agent pubkey (base64). Cached so it survives a reconnect: the
   * agent identity is stable for the session, but `this.client` is nulled during
   * a disconnect (bug 5 keeps components mounted through the outage, so an
   * unguarded `connectionService.client.myPubKey` throws). Caching also keeps
   * "is this me?" checks answering correctly mid-reconnect instead of flickering
   * to "not me". */
  private _cachedPubKeyB64: string | null = null;

  /** The agent's own pubkey as base64, or null before the first successful
   * connect. Once connected, returns the cached value even while `client` is
   * momentarily null during a reconnect. Prefer this over
   * `connectionService.client.myPubKey`, which throws mid-outage. */
  get myPubKeyB64(): string | null {
    // A malformed/partial client (a throwing or invalid `myPubKey` mid-teardown)
    // must not blow up this getter — it's read in the navbar render and ~40 `?? ""`
    // sites where `??` can't catch a throw. Read and encode defensively; on any
    // failure keep the last good cached value rather than clobbering it, so the key
    // is monotonic here too (never null-out an identity we already resolved).
    try {
      const pubKey = this.client?.myPubKey;
      if (pubKey) {
        this._cachedPubKeyB64 = encodeHashToBase64(pubKey);
      }
    } catch {
      // keep _cachedPubKeyB64
    }
    return this._cachedPubKeyB64;
  }
  private _credentialAppId: string = "";
  private _credentialPort: number | null = null;
  private _credentialToken: Uint8Array | null = null;
  private withdrawalRequestListenerSetup = false;
  private _withdrawalUnsubscribe: (() => void) | null = null;
  /** contract_address by request id, for the requests THIS session stored under
   * no lane. Only these are refiled: one transfer in database serves every
   * network in the window, so a row left over from another network cannot be
   * re-resolved against the lane list of the one that is open now. */
  private _unfiledThisSession = new Map<string, string>();
  /** The call currently in flight, tagged with the epoch that installed it. An
   * abandoned call's `processZomeCall` can settle up to 65s later, long after a
   * newer call took the slot. The epoch is what stops its `finally` clearing a
   * handler that is not its own. */
  private _currentCall: { epoch: number; reject: (reason: any) => void } | null = null;
  /** A resolved lane is stable for the session. A MISS is not: the commonest
   * reason for one is that the lane list had not arrived yet, so it is stamped
   * and asked again once LANE_LOOKUP_MISS_TTL_MS has passed. */
  private laneContractAddressCache: Map<string, { laneId: string | null; at: number }> = new Map();
  private static readonly LANE_LOOKUP_MISS_TTL_MS = 60_000;
  private _pendingCallbacks = new Map<string, () => void>();

  public get currentAppId(): string {
    return this._credentialAppId;
  }

  public get unytStore(): UnytStore | undefined {
    return this.unytStoreSignal.get();
  }

  public set unytStore(store: UnytStore | undefined) {
    this.unytStoreSignal.set(store);
  }
  public zomeCallQueue: Signal.State<Array<QueuedZomeCall>> = new Signal.State<
    Array<QueuedZomeCall>
  >([]);
  public queuedZomeCall: Signal.State<QueuedZomeCall | null> =
    new Signal.State<QueuedZomeCall | null>(null);
  public zomeCallHistory: Signal.State<Array<ZomeCallHistoryEntry>> = new Signal.State<
    Array<ZomeCallHistoryEntry>
  >([]);
  public zomeCallHistoryCold: Signal.State<Array<ZomeCallHistoryEntry>> = new Signal.State<
    Array<ZomeCallHistoryEntry>
  >([]);
  private maxHotHistoryEntries = 200;
  private retryCount = 0;
  private maxRetries = 100; // Bounded retry with circuit breaker
  private baseDelay = 1000; // Start with 1 second
  private maxDelay = 30000; // Cap at 30 seconds
  private _lastConnectedUrl: string | undefined = undefined;
  /** Guards the one-shot early failure notice per connect run (reset on success). */
  private _earlyFailureNoticed = false;
  private _reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private _heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  private _missedHeartbeats = 0;
  /** Distinct from `_missedHeartbeats`, which is a ping cadence divisor and
   * counts beats rather than failures. */
  private _heartbeatFailures = 0;
  /** Bumped by every _stopHeartbeat, so a ping still in flight can tell that the
   * run it belongs to is over. A reconnect stops and restarts the heartbeat and
   * a teardown stops it, so this moves on both, where `_connectEpoch` moves only
   * on the teardown. */
  private _heartbeatEpoch = 0;
  private _enforcedRetryCount = new Map<string, number>();
  private _enforcedComplete = false;
  private _callEpoch = 0;
  private _connectEpoch = 0;
  private _inFlightDedup = new Map<string, Promise<any>>();
  private static readonly HEARTBEAT_INTERVAL_MS = 30_000;
  private static readonly MAX_MISSED_HEARTBEATS = 2;
  /** One unanswered ping is not evidence of a dead conductor: the ping gives up
   * after 10s, and a conductor busy with gossip or a heavy zome call can miss
   * that deadline over a connection that is fine. */
  private static readonly MAX_HEARTBEAT_FAILURES = 3;
  private hasLoggedGlobalDefCall = false;
  private zomeCallPreferentialOrder = [
    // Widgets
    "whoami",
    "get_current_global_definition",
    "get_smart_agreement",
    "get_ledger",
    "get_global_units",
    "get_global_units_details",

    // Contacts
    "check_agent_exists",

    // Actionable table
    "check_validation_receipts",
    "get_all_notification_links",
    "get_actionable_transactions",
    "get_transaction",

    // History
    "get_history",

    // Others
    "get_all_lane",
    "get_my_current_applied_credit_limit",
    "get_latest_conversion_sheet",
  ];
  // Boot-queue lists live in the exported consts above (single source of truth so the
  // eligibility unit test pins their membership). `wizardBypassList` is the UNCONDITIONAL
  // set; `wizardOnlyBypassList` is the wizard-gated (template) set — see their doc comments.
  private enforcedQueue = ENFORCED_BOOT_FNS;
  private wizardOnlyBypassList = WIZARD_ONLY_BYPASS_FNS;
  private wizardOnlyBypassSet = new Set(this.wizardOnlyBypassList);
  /** True while the global-init wizard is open (pushed by boot-service.setWizardOpen). */
  private _wizardActive = false;
  private wizardBypassList = UNCONDITIONAL_BYPASS_FNS;
  private wizardBypassSet = new Set(this.wizardBypassList);
  private enforcedQueueSet = new Set(this.enforcedQueue);
  private preferentialOrderMap = new Map(
    this.zomeCallPreferentialOrder.map((fn, i) => [fn, i] as const)
  );

  private _isReadOnlyZomeCall(fn_name: string): boolean {
    return isReadOnlyZomeCall(fn_name);
  }

  /** Migration-mode chokepoint. Installed by migration-mode-service at boot;
   * when it returns an Error for a fn_name, the call is rejected here — at
   * enqueue time AND at execution time (a call queued just before the lock
   * flipped still gets stopped). Read-only calls are never gated, so
   * browse-only mode keeps working. */
  private _mutationGate: ((fn_name: string) => Error | null) | null = null;

  setMutationGate(gate: ((fn_name: string) => Error | null) | null): void {
    this._mutationGate = gate;
  }

  private _gateRejection(fn_name: string): Error | null {
    if (!this._mutationGate || this._isReadOnlyZomeCall(fn_name)) return null;
    return this._mutationGate(fn_name);
  }

  /**
   * Add a zome call to the queue to be executed sequentially.
   * Read-only calls with identical fn_name + payload are deduplicated:
   * if the same call is already in-flight, the existing promise is returned.
   */
  async enqueueZomeCall<T = any>(params: {
    cap_secret?: any;
    role_name: string;
    zome_name: string;
    fn_name: string;
    payload: any;
  }): Promise<T> {
    const gated = this._gateRejection(params.fn_name);
    if (gated) return Promise.reject(gated);
    if (this._isReadOnlyZomeCall(params.fn_name)) {
      const dedupKey = `${params.fn_name}:${JSON.stringify(params.payload ?? null)}`;
      const existing = this._inFlightDedup.get(dedupKey);
      if (existing) return existing as Promise<T>;

      const promise = this._enqueueZomeCallInternal<T>(params);
      this._inFlightDedup.set(dedupKey, promise);
      // The cleanup branch must swallow — `.finally()` returns a NEW promise
      // that re-raises the rejection; unassigned, that becomes an uncaught
      // rejection (a pageerror on every boot for the normal "No closing state
      // summary found" close-probe answer). The real error still reaches the
      // caller via the returned `promise`.
      promise.finally(() => this._inFlightDedup.delete(dedupKey)).catch(() => {});
      return promise;
    }
    return this._enqueueZomeCallInternal<T>(params);
  }

  private _enqueueZomeCallInternal<T = any>(params: {
    cap_secret?: any;
    role_name: string;
    zome_name: string;
    fn_name: string;
    payload: any;
  }): Promise<T> {
    const id = nanoid();
    // console.debug(
    //   `ConnectionService: Enqueueing zome call ${params.fn_name} (id: ${id.substring(0, 5)})`
    // );

    return new Promise<T>((resolve, reject) => {
      let hasProcessed = false;

      const stallTimeout = setTimeout(
        () => {
          if (hasProcessed) return;
          hasProcessed = true;
          this._pendingCallbacks.delete(id);
          this.zomeCallQueue.set(this.zomeCallQueue.get().filter(c => c.id !== id));
          reject(new Error(`Zome call stalled in queue: ${params.fn_name}`));
        },
        5 * 60 * 1000
      ); // 5m

      this._pendingCallbacks.set(id, () => {
        if (hasProcessed) return;
        hasProcessed = true;
        clearTimeout(stallTimeout);
        this.processZomeCall(params, id, resolve, reject);
      });

      // Add to queue
      this.zomeCallQueue.set([
        ...this.zomeCallQueue.get(),
        {
          ...params,
          queued_at: Date.now(),
          id,
        },
      ]);

      this.queueNext();
    });
  }

  /**
   * Add a zome call to the queue to be executed sequentially
   */
  private sortZomeCalls() {
    const isAppReady = this.unytStore?.boot.get().appReady ?? false;

    this.zomeCallQueue.set(
      this.zomeCallQueue.get().sort((a, b) => {
        // Wizard bypass calls get ABSOLUTE PRIORITY only during wizard/boot phase.
        // After appReady, create_* user actions should take precedence over
        // background GET polls that happen to be in the bypass list.
        if (!isAppReady) {
          // While the wizard is open, its template reads share the bypass priority (they
          // are eligible then); on a normal boot they do not, preserving C06's ordering.
          const aWizardBypass =
            this.wizardBypassSet.has(a.fn_name) ||
            (this._wizardActive && this.wizardOnlyBypassSet.has(a.fn_name));
          const bWizardBypass =
            this.wizardBypassSet.has(b.fn_name) ||
            (this._wizardActive && this.wizardOnlyBypassSet.has(b.fn_name));

          if (aWizardBypass && !bWizardBypass) {
            return -1;
          } else if (!aWizardBypass && bWizardBypass) {
            return 1;
          }
        }

        // Put enforced queue calls at the front in order (after wizard calls)
        const aEnforced = this.enforcedQueueSet.has(a.fn_name);
        const bEnforced = this.enforcedQueueSet.has(b.fn_name);

        if (aEnforced && !bEnforced) {
          return -1;
        } else if (!aEnforced && bEnforced) {
          return 1;
        } else if (aEnforced && bEnforced) {
          return this.enforcedQueue.indexOf(a.fn_name) - this.enforcedQueue.indexOf(b.fn_name);
        }

        // If one is a create function, it comes first
        if (a.fn_name.startsWith("create_") && !b.fn_name.startsWith("create_")) {
          return -1;
        } else if (!a.fn_name.startsWith("create_") && b.fn_name.startsWith("create_")) {
          return 1;
        }

        // If one is local-only, it comes first
        if (
          (a.payload?.local === true && b.payload?.local !== true) ||
          (a.payload === "Local" && b.payload !== "Local")
        ) {
          return -1;
        } else if (
          (a.payload?.local !== true && b.payload?.local === true) ||
          (a.payload !== "Local" && b.payload === "Local")
        ) {
          return 1;
        }

        // Sort by preferential order
        const aIndex = this.preferentialOrderMap.get(a.fn_name) ?? -1;
        const bIndex = this.preferentialOrderMap.get(b.fn_name) ?? -1;

        if (aIndex === -1 && bIndex === -1) {
          return 0;
        } else if (aIndex === -1) {
          return 1;
        } else if (bIndex === -1) {
          return -1;
        } else {
          return aIndex - bIndex;
        }
      })
    );
  }

  /** Push global-init-wizard open/closed state (from boot-service.setWizardOpen). While
   * open, the wizard's template reads bypass the enforced boot trio (wizardOnlyBypassList);
   * activating kicks the queue so a read already waiting dispatches at once. */
  public setWizardActive(active: boolean): void {
    if (this._wizardActive === active) return;
    this._wizardActive = active;
    if (active) this.queueNext();
  }

  /**
   * Check if enforced queue calls are complete
   */
  private enforcedQueueComplete(): boolean {
    if (this._enforcedComplete) return true;

    if (this.unytStore?.boot.get().appReady) {
      this._enforcedComplete = true;
      return true;
    }

    const history = this.zomeCallHistory.get();
    for (const fn_name of this.enforcedQueue) {
      const entry = history.find(h => h.fn_name === fn_name);
      if (!entry) return false;
      if (!entry.success) {
        this._reEnqueueEnforcedCall(fn_name);
        return false;
      }
    }
    this._enforcedComplete = true;
    return true;
  }

  /** Remove a failed enforced-queue entry from history and re-enqueue the call.
   *  Bounded retry: immediate for first 5, increasing delay up to 15, then stop. */
  private _reEnqueueEnforcedCall(fn_name: string) {
    const history = this.zomeCallHistory.get();
    this.zomeCallHistory.set(history.filter(h => !(h.fn_name === fn_name && !h.success)));

    const queue = this.zomeCallQueue.get();
    if (queue.some(c => c.fn_name === fn_name)) return;

    const count = (this._enforcedRetryCount.get(fn_name) ?? 0) + 1;
    this._enforcedRetryCount.set(fn_name, count);

    if (count > 15) {
      console.error(
        `[ConnectionService] Enforced boot call ${fn_name} failed ${count} times — giving up.`
      );
      // Without this synthetic entry, enforcedQueueComplete() would find no history
      // record for this fn_name and return false permanently, deadlocking every on-wizard call in the queue.
      // The entry unblocks the queue so the app can continue in a degraded state rather than freezing entirely.
      this.zomeCallHistory.set([
        ...this.zomeCallHistory.get(),
        {
          id: `forced-${fn_name}-${Date.now()}`,
          timestamp: Date.now(),
          fn_name,
          role_name: "alliance",
          zome_name: "transactor",
          duration_ms: 0,
          success: true,
        },
      ]);
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("enforced-boot-stalled", { detail: { fn_name, attempts: count } })
        );
      }
      return;
    }

    const doEnqueue = () => {
      this.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name,
        payload: null,
      }).catch(e => console.warn(`[fireAndForget] re-enqueue enforced call ${fn_name}:`, e));
    };

    if (count <= 5) {
      doEnqueue();
    } else {
      const delayMs = (count - 5) * 10_000; // 10s, 20s, …, 100s
      setTimeout(doEnqueue, delayMs);
    }
  }

  private queueNext() {
    if (this.queuedZomeCall.get()) return;

    // Pause while a drop is being actively recovered (bug 8b). Dispatching now
    // would send the call into a 65s timeout race against a dead conductor AND
    // block the whole queue for those 65s. `_handleUnexpectedDisconnect` owns
    // the reconnect and calls queueNext() again on success (health → connected),
    // which resumes the queue; the 5-min stall timeout bounds a reconnect that
    // never comes. First boot is `connecting`, not `reconnecting`, so the
    // initial connect still dispatches normally.
    if (this.connectionHealth.get() === "reconnecting") return;

    this.sortZomeCalls();
    const queue = this.zomeCallQueue.get();
    if (queue.length === 0) {
      this.queuedZomeCall.set(null);
      return;
    }

    const history = this.zomeCallHistory.get();
    const enforcedQueueComplete = this.enforcedQueueComplete();

    // Find the first eligible call in the queue (see isZomeCallEligible for the rules;
    // the wizard-open bypass is what keeps onboarding's first template read from
    // deadlocking behind a trio it can't complete).
    const triedFns = new Set(history.map(h => h.fn_name));
    const eligibleIndex = queue.findIndex(zomeCall =>
      isZomeCallEligible(zomeCall.fn_name, {
        wizardActive: this._wizardActive,
        enforcedComplete: enforcedQueueComplete,
        triedFns,
        wizardBypass: this.wizardBypassSet,
        wizardOnlyBypass: this.wizardOnlyBypassSet,
        enforced: this.enforcedQueue,
      })
    );

    if (eligibleIndex !== -1) {
      const zomeCall = queue[eligibleIndex];
      if (zomeCall) {
        console.debug(
          `ConnectionService: Queueing next eligible call: ${zomeCall.fn_name} (id: ${zomeCall.id.substring(
            0,
            5
          )})`
        );
        this.queuedZomeCall.set(zomeCall);
        this.zomeCallQueue.set([
          ...queue.slice(0, eligibleIndex),
          ...queue.slice(eligibleIndex + 1),
        ]);

        const callback = this._pendingCallbacks.get(zomeCall.id);
        if (callback) {
          this._pendingCallbacks.delete(zomeCall.id);
          callback();
        }
      }
    } else {
      const firstCall = queue[0];
      if (firstCall) {
        if (this.enforcedQueueSet.has(firstCall.fn_name)) {
          const missing = this.enforcedQueue
            .slice(0, this.enforcedQueue.indexOf(firstCall.fn_name))
            .filter(fn_name => !history.find(h => h.fn_name === fn_name));
          console.debug(
            `ConnectionService: Queue stalled. ${firstCall.fn_name} is waiting for: ${missing.join(
              ", "
            )}`
          );
        } else {
          console.debug(
            `ConnectionService: Queue stalled. ${firstCall.fn_name} is waiting for enforced queue to complete.`
          );
        }
      }
    }
  }

  private recordZomeCallResult(
    id: string,
    params: any,
    duration: number,
    success: boolean,
    result?: any,
    errorMsg?: string
  ) {
    const now = Date.now();
    const hotEntry: ZomeCallHistoryEntry = {
      id,
      timestamp: now,
      fn_name: params.fn_name,
      role_name: params.role_name,
      zome_name: params.zome_name,
      duration_ms: duration,
      success,
      ...(success ? { result, payload: params.payload } : {}),
      ...(!success && errorMsg ? { error: errorMsg } : {}),
    };

    const updated = [hotEntry, ...this.zomeCallHistory.get()].slice(0, this.maxHotHistoryEntries);
    this.zomeCallHistory.set(updated);

    fireAndForget(
      zomeCallHistoryDB.addEntry({
        id,
        timestamp: now,
        fn_name: params.fn_name,
        role_name: params.role_name,
        zome_name: params.zome_name,
        duration_ms: duration,
        success,
        ...(success && params.payload != null ? { payload: params.payload } : {}),
        ...(errorMsg ? { error: errorMsg } : {}),
      }),
      `persist zome call history (${success ? "success" : "error"})`
    );
  }

  /**
   * Process the next zome call in the queue
   */
  private async processZomeCall<T>(
    params: any,
    id: string,
    resolve: (value: T) => void,
    reject: (reason: any) => void
  ) {
    const startTime = performance.now();
    const timeout = 65000;
    const epoch = ++this._callEpoch;
    this._currentCall = { epoch, reject };

    try {
      // ONLY FOR TESTING:sleep for 2 seconds
      // await new Promise(resolve => setTimeout(resolve, 2000));
      const res = await Promise.race([
        this.callZome<T>(params, epoch),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`Zome call timeout: ${params.fn_name}`)), timeout)
        ),
      ]);

      const duration = Math.round(performance.now() - startTime);
      this.recordZomeCallResult(id, params, duration, true, res);

      if (this._isCurrentCall(epoch)) this.queuedZomeCall.set(null);
      resolve(res);
    } catch (error: any) {
      const duration = Math.round(performance.now() - startTime);
      const errorMsg = error?.message || String(error);
      this.recordZomeCallResult(id, params, duration, false, undefined, errorMsg);

      if (this._isCurrentCall(epoch)) this.queuedZomeCall.set(null);
      reject(error);
    } finally {
      if (this._isCurrentCall(epoch)) this._currentCall = null;
      // On the timeout path the abandoned call is still running in the conductor and the
      // slot is handed on regardless, so two writes can overlap there. Holding it instead
      // needs a bound of its own, or a conductor that never answers freezes every call
      // behind it. `_rejectCurrentCall` releases the slot the same way.
      this.queueNext();
    }
  }

  /** Whether this call still owns the in-flight slot. An abandoned call settles up
   * to 65s late, by which time a newer one holds it, and must touch none of its
   * state. */
  private _isCurrentCall(epoch: number): boolean {
    return this._currentCall?.epoch === epoch;
  }

  /** Abandon the call in flight, if any, so the caller learns why instead of
   * waiting out its 65s timeout. */
  private _rejectCurrentCall(reason: string) {
    const current = this._currentCall;
    if (!current) return;
    this._currentCall = null;
    this.queuedZomeCall.set(null);
    current.reject(new Error(reason));
  }

  /** Attach close/error handlers to detect unexpected WebSocket drops. */
  private _attachSocketLifecycleHandlers() {
    try {
      const socket = appTransportSocket(this.client);
      if (!socket || typeof socket.addEventListener !== "function") return;

      socket.addEventListener("close", (event: CloseEvent) => {
        if (event.code !== 1000) {
          console.warn(
            `[ConnectionService] WebSocket closed unexpectedly (code: ${event.code}, reason: ${event.reason || "none"}). Scheduling reconnection...`
          );
          this._handleUnexpectedDisconnect();
        }
      });

      socket.addEventListener("error", () => {
        console.warn("[ConnectionService] WebSocket error detected");
      });
    } catch (e) {
      console.debug("ConnectionService: Could not attach socket lifecycle handlers:", e);
    }
  }

  /** Clear stale client and schedule an automatic reconnection attempt. */
  private _handleUnexpectedDisconnect() {
    if (this.connectionPromise) return;
    this._stopHeartbeat();
    this.connectionHealth.set("reconnecting");

    this._rejectCurrentCall(CONNECTION_LOST_MESSAGE);

    signalBus.release();
    this.client = null;
    this.connectionPromise = null;
    this.retryCount = 0;
    this.withdrawalRequestListenerSetup = false;

    if (this._reconnectTimer) return;
    this._reconnectTimer = setTimeout(async () => {
      this._reconnectTimer = null;
      console.info("[ConnectionService] Attempting automatic reconnection...");

      try {
        // Direct mode reconnects over Tauri IPC (no port/token); web/Weave
        // reconnects with the credentials set before connect. connectWithRetry
        // handles both — there is no app-interface port to refresh in direct mode.
        await this.connect(this._lastConnectedUrl);
        console.info("[ConnectionService] Reconnected successfully, resuming queue");
        this.queueNext();
      } catch (e) {
        // The AUTO-reconnect loop gave up (circuit breaker or a non-retryable
        // error). connectWithRetry already settled health to "disconnected" via
        // _markReconnectGaveUp on the throw; this is the belt-and-suspenders
        // fallback. Crucially, resume the queue: leaving it paused would freeze
        // every zome call forever. The next user action's connect() gets a
        // fresh retry budget (reset at connectWithRetry entry) and recovers when
        // the conductor returns.
        console.error("[ConnectionService] Automatic reconnection failed after retries:", e);
        this._markReconnectGaveUp();
        this.queueNext();
      }
    }, 2000);
  }

  /**
   * Refetch what went stale while the connection was down. A fetch that failed
   * during the outage arms no retry of its own and a poll only re-runs on its
   * own interval, so without this the app keeps showing whatever it had when the
   * drop landed. Never throws.
   */
  private async _refetchAfterReconnect(): Promise<void> {
    try {
      this.resetVolatileState();
      await this._refileUnresolvedLaneIds();

      const store = this.unytStore;
      // Waiting for boot's own preload to have finished also keeps the two off
      // the store's single preload timeout handle. `boot.appReady` is left alone
      // on purpose: clearing it drops the non-Tauri shell to the boot screen.
      if (!store?.criticalDataPreloaded.get()) return;
      await store.preloadCriticalData();
    } catch (e) {
      console.warn("[ConnectionService] Refetch after reconnect failed:", e);
    }
  }

  /** Periodically verify the connection is still alive. */
  private _startHeartbeat() {
    this._stopHeartbeat();
    this._missedHeartbeats = 0;
    this._heartbeatFailures = 0;

    this._heartbeatInterval = setInterval(async () => {
      try {
        if (isTransportDown(this.client)) {
          console.warn("[ConnectionService] Heartbeat: transport is down");
          this._handleUnexpectedDisconnect();
          return;
        }

        // Verify the conductor is actually responsive with a lightweight appInfo()
        // call (which bypasses the zome call queue). A transport with no socket to
        // inspect has no other liveness signal, so it is pinged every beat rather
        // than every other one.
        this._missedHeartbeats++;
        const pingDue =
          appTransportSocket(this.client) === null ||
          this._missedHeartbeats >= ConnectionService.MAX_MISSED_HEARTBEATS;
        if (pingDue) {
          // _stopHeartbeat cannot cancel a ping already in flight, so one can
          // settle long after the run it belongs to ended, on a connection that
          // by then is someone else's and healthy.
          const pingEpoch = this._heartbeatEpoch;
          try {
            await Promise.race([
              this.client!.appInfo(),
              new Promise((_, reject) =>
                setTimeout(() => reject(new Error("ping timeout")), 10_000)
              ),
            ]);
            if (this._heartbeatEpoch !== pingEpoch) return;
            this._missedHeartbeats = 0;
            this._heartbeatFailures = 0;
            // A verified ping means the connection is genuinely live again, so a
            // transient `degraded` clears without waiting for a full reconnect.
            if (this.connectionHealth.get() !== "connected") {
              this.connectionHealth.set("connected");
            }
          } catch (e) {
            if (this._heartbeatEpoch !== pingEpoch) return;
            this._heartbeatFailures++;
            console.warn(
              `[ConnectionService] Heartbeat: conductor ping failed (${this._heartbeatFailures}/${ConnectionService.MAX_HEARTBEAT_FAILURES})`,
              e
            );
            // The transport looked fine but the conductor didn't answer: a freeze.
            // Mark degraded so the indicator stops lying BEFORE the reconnect.
            this.connectionHealth.set("degraded");
            if (this._heartbeatFailures >= ConnectionService.MAX_HEARTBEAT_FAILURES) {
              this._handleUnexpectedDisconnect();
            }
          }
        }
      } catch (_) {
        console.warn("[ConnectionService] Heartbeat: unexpected error, triggering reconnect");
        this._handleUnexpectedDisconnect();
      }
    }, ConnectionService.HEARTBEAT_INTERVAL_MS);
  }

  private _stopHeartbeat() {
    this._heartbeatEpoch++;
    if (this._heartbeatInterval) {
      clearInterval(this._heartbeatInterval);
      this._heartbeatInterval = null;
    }
  }

  /**
   * Generic method to call a zome function.
   * @param epoch - The call epoch from processZomeCall. If the epoch has advanced
   *   (i.e. processZomeCall timed out and moved on), the retry path will NOT
   *   clear this.client to avoid clobbering a fresh connection.
   */
  async callZome<T = any>(
    params: {
      cap_secret?: any;
      role_name: string;
      zome_name: string;
      fn_name: string;
      payload: any;
    },
    epoch?: number
  ): Promise<T> {
    const gated = this._gateRejection(params.fn_name);
    if (gated) return Promise.reject(gated);
    // TEST-ONLY: with VITE_MOCK_CONDUCTOR=1, fake ONLY the final conductor call here.
    // The production queue / dedup / ordering / history machinery above (enqueueZomeCall
    // → processZomeCall → callZome) still runs, so the mocked UI tests exercise it. Gated +
    // dynamically imported → dead-code-eliminated from production builds.
    if (import.meta.env.VITE_MOCK_CONDUCTOR === "1") {
      const { mockZomeCall } = await import("./mock-conductor");
      return mockZomeCall<T>(params);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const client = await this.connect();
      console.debug(
        `ConnectionService: Executing zome call ${params.fn_name} via Holochain client...`
      );
      try {
        const callParams = {
          ...params,
          role_name: "alliance",
          cap_secret: params.cap_secret ?? undefined,
        };
        return await client.callZome(callParams);
      } catch (e: any) {
        if (attempt === 0 && isConnectionError(e)) {
          if (epoch !== undefined && epoch !== this._callEpoch) {
            console.debug(
              `[ConnectionService] Zombie callZome for ${params.fn_name} (epoch ${epoch} vs current ${this._callEpoch}), skipping client reset`
            );
            throw e;
          }
          // A dropped connection says nothing about whether the conductor ran the
          // call, so one that may write is never reissued: a second attempt would
          // commit what the first may already have committed.
          if (!this._isReadOnlyZomeCall(params.fn_name)) {
            console.error(
              `[ConnectionService] Connection error on ${params.fn_name}, not retrying: the call may have written`
            );
            this.client = null;
            // No reconnect is started here, so say the connection is down rather than
            // leave the indicator reading connected until the heartbeat notices.
            // `connectionPromise` is left alone: nulling it without taking the next
            // connect would strand one another caller already has in flight.
            this.connectionHealth.set("reconnecting");
            throw e;
          }
          console.warn(
            `[ConnectionService] Connection error on ${params.fn_name}, reconnecting and retrying...`
          );
          this.client = null;
          this.connectionPromise = null;
          continue;
        }
        console.warn(
          `Failed to call zome function ${params.fn_name} in zome ${params.zome_name}:`,
          e
        );
        throw e;
      }
    }
    throw new Error("unreachable");
  }

  private connectionPromise: Promise<AppWebsocket> | null = null;
  private _connectRetryListeners = new Set<(attempt: number, delay: number, error: any) => void>();

  /**
   * Connects to the Holochain conductor with automatic retry
   */
  async connect(url?: string): Promise<AppWebsocket> {
    // Check if current client is actually connected
    if (this.client) {
      try {
        const socket = appTransportSocket(this.client);
        if (socket && (socket.readyState === 2 || socket.readyState === 3)) {
          console.warn("ConnectionService: Socket is closed, clearing client...");
          this.client = null;
        }
      } catch (e) {}
    }

    // If we already have a client and a specific URL was requested, check if they match
    if (this.client && url) {
      try {
        const socket = appTransportSocket(this.client);
        const currentUrl = socket?.url;
        if (
          currentUrl &&
          !currentUrl.includes(url.replace("ws://", "").replace("127.0.0.1", "localhost"))
        ) {
          console.warn(
            `ConnectionService: URL mismatch (${currentUrl} vs ${url}), forcing reconnection...`
          );
          this.client = null;
        }
      } catch (e) {
        // Ignore errors in URL checking
      }
    }

    if (this.client) return this.client;

    return this.connectSingleFlight(url);
  }

  /**
   * The gate every entry into the retry loop passes through. Two overlapping
   * runs each end at `this.client = await AppWebsocket.connect()`, so the last
   * writer orphans the other's transport, and with 1/2/4/8/16s backoff they
   * overlap for a long time.
   */
  private connectSingleFlight(
    url?: string,
    onRetry?: (attempt: number, delay: number, error: any) => void
  ): Promise<AppWebsocket> {
    // Joining a connect already running must not cost a caller its retry
    // updates: boot passes the one that writes "Connecting… (Attempt N)" on the
    // screen, and it would go silent whenever a zome call's connect got in first.
    if (onRetry) this._connectRetryListeners.add(onRetry);
    if (this.connectionPromise) return this.connectionPromise;

    // Its OWN slot: teardown, a crash and a call's retry all null this from
    // outside while a loop is still backing off, and a loop that then cleared
    // whatever it found would drop the newer connect's slot and let a third
    // caller start a second loop beside it.
    const attempt: Promise<AppWebsocket> = this.connectWithRetry(
      url,
      (attemptNumber, delay, error) => {
        for (const listener of [...this._connectRetryListeners]) {
          listener(attemptNumber, delay, error);
        }
      }
    ).finally(() => {
      if (this.connectionPromise !== attempt) return;
      this.connectionPromise = null;
      this._connectRetryListeners.clear();
    });
    this.connectionPromise = attempt;

    return attempt;
  }

  /**
   * Connects with exponential backoff retry mechanism
   */
  private async connectWithRetry(
    url?: string,
    onRetry?: (attempt: number, delay: number, error: any) => void
  ): Promise<AppWebsocket> {
    // In Tauri mode, wait for global auth token if no per-app credentials are set.
    // SessionManager calls setCredentials() before connect, so _credentialToken
    // should already be populated for Tauri multi-app flows. Skipped under the full
    // mock — there is no token and no real conductor to authenticate to.
    if (
      import.meta.env.VITE_MOCK_CONDUCTOR !== "1" &&
      isTauriContext() &&
      !isWeaveContext() &&
      !this._credentialToken &&
      !(window as any).__HC_TAURI_HOLOCHAIN__?.INSTALLED_APP_ID
    ) {
      console.debug("ConnectionService: Checking for Holochain auth token (global fallback)...");
      let tokenReady = false;
      let checkCount = 0;
      const maxChecks = 50;
      while (!tokenReady && checkCount < maxChecks) {
        if ((window as any).__HC_LAUNCHER_ENV__ || (window as any).__HC_TOKEN__) {
          tokenReady = true;
          console.debug("ConnectionService: Auth token found (fallback)");
        } else {
          checkCount++;
          if (checkCount % 10 === 0) {
            console.debug(
              `ConnectionService: Still waiting for auth token... (${checkCount / 10}s)`
            );
          }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }
    }

    const connectEpoch = this._connectEpoch;

    // retryCount counts attempts WITHIN this one connect, not across the app's
    // lifetime — reset the budget at entry. Without this, a prior exhaustion
    // (circuit breaker gave up) leaves retryCount pinned at maxRetries, so the
    // next user-triggered connect skips the loop entirely and instant-throws
    // forever: the app never reconnects even once the conductor returns. Every
    // connect() must start from a full, fresh budget.
    this.retryCount = 0;

    // Resuming from the terminal "disconnected" (an earlier auto-reconnect gave
    // up) — reflect the live attempt honestly so the footer reads
    // "Reconnecting…", not "Disconnected", while this connect actually runs.
    // First boot is "connecting" and is left untouched.
    if (this.connectionHealth.get() === "disconnected") {
      this.connectionHealth.set("reconnecting");
    }

    while (this.retryCount < this.maxRetries) {
      if (this._connectEpoch !== connectEpoch) {
        throw new Error("Connection cancelled by teardown");
      }

      try {
        const connectUrl = resolveConnectUrl({
          credentialPort: this._credentialPort,
          url,
          lastConnectedUrl: this._lastConnectedUrl,
          socketUrl: appTransportSocket(this.client)?.url,
        });

        const tokenSource = this._credentialToken
          ? "per-app"
          : (window as any).__HC_TOKEN__
            ? "global(__HC_TOKEN__)"
            : "none";
        console.info(
          `[ConnectionService] connectWithRetry: url=${connectUrl || "default"}, tokenSource=${tokenSource}, ` +
            `tokenLen=${this._credentialToken?.length ?? (window as any).__HC_TOKEN__?.length ?? 0}, ` +
            `appId=${this._credentialAppId}, attempt=${this.retryCount + 1}`
        );

        if (import.meta.env.VITE_MOCK_CONDUCTOR === "1") {
          // Full mock (no real conductor): inject an in-memory fake AppWebsocket —
          // myPubKey, appInfo, and zome calls routed to mock-conductor — then fall
          // through to the same post-connect setup (UnytStore, health, listeners)
          // as a real connection. Gated + dynamically imported → stripped from prod.
          const { makeMockClient } = await import("./mock-conductor");
          this.client = makeMockClient() as unknown as AppWebsocket;
          console.info(
            "[ConnectionService] VITE_MOCK_CONDUCTOR=1 — connected to in-memory mock (no real conductor)"
          );
        } else if (isWeaveContext()) {
          console.info("Connecting via WeaveClient...");
          this.weaveClient = await WeaveClient.connect(appletServices);
          if (this.weaveClient.renderInfo.type !== "applet-view")
            throw new Error("This Tool does not implement cross-group views yet");
          console.info("WeaveClient connected:", this.weaveClient);
          this.client = this.weaveClient.renderInfo.appletClient as unknown as AppWebsocket;
        } else if ((window as any).__HC_TAURI_HOLOCHAIN__?.INSTALLED_APP_ID) {
          // Direct mode: the window is bound to an app (non-empty injected
          // INSTALLED_APP_ID), so @holochain/client routes the App API over Tauri
          // IPC. Connect with no url/token — there is no loopback app websocket.
          console.info(
            "[ConnectionService] connectWithRetry: direct Tauri IPC mode — AppWebsocket.connect() with no url/token"
          );
          this.client = await AppWebsocket.connect();
          console.info(
            "[ConnectionService] connectWithRetry: AppWebsocket connected OK (direct IPC)"
          );
        } else {
          const options = {
            url: connectUrl ? new URL(connectUrl) : undefined,
          } as any;

          if (this._credentialToken) {
            options.token = this._credentialToken;
          } else {
            const token = (window as any).__HC_TOKEN__;
            if (token) {
              options.token = token;
            }
          }

          console.info(
            `[ConnectionService] connectWithRetry: calling AppWebsocket.connect with url=${options.url}, hasToken=${!!options.token}`
          );
          this.client = await AppWebsocket.connect(options);
          console.info("[ConnectionService] connectWithRetry: AppWebsocket connected OK");
        }

        if (this._connectEpoch !== connectEpoch) {
          try {
            appTransportSocket(this.client)?.close?.();
          } catch (_) {}
          this.client = null;
          throw new Error("Connection cancelled by teardown");
        }

        // Re-points every signal handler in the app onto the connection that
        // just replaced the one they were created on. A Weave applet client
        // belongs to Moss, so that one is not ours to close.
        signalBus.attach(this.client!, { closable: !isWeaveContext() });

        if (!this.unytStore) {
          this.unytStore = new UnytStore(this.client!, this.weaveClient ?? undefined);
        }
        console.info("ConnectionService: Connected to Holochain successfully");

        // Set up withdrawal request signal listener (only if not already set up)
        if (!this.withdrawalRequestListenerSetup) {
          this.setupWithdrawalRequestListener();
          this.withdrawalRequestListenerSetup = true;
        }

        console.log("Connected to Holochain successfully");
        this.retryCount = 0; // Reset retry count on success
        this._enforcedRetryCount.clear();
        this._earlyFailureNoticed = false;

        // Remember the URL that ACTUALLY connected (not the possibly-undefined
        // param) so every reconnect path — including ones handed no URL — dials
        // it again instead of `undefined`. Then start health monitoring and
        // clear any error overlay a prior failure raised.
        this._lastConnectedUrl = connectUrl;
        this._attachSocketLifecycleHandlers();
        this._startHeartbeat();

        // Here rather than in any one caller: the disconnect handler's timer, the
        // sync poll's connect() and a write's in-place retry all arrive at this
        // line, and each of them is a drop being recovered from.
        const recoveringFromOutage = RECOVERING_HEALTH.has(this.connectionHealth.get());
        this.connectionHealth.set("connected");
        this._dispatchConnectionEvent(CONNECTION_RESTORED_EVENT);
        if (recoveringFromOutage) {
          fireAndForget(this._refetchAfterReconnect(), "refetch-after-reconnect");
        }

        return this.client!;
      } catch (e: any) {
        // A non-retryable error (no URL to dial, not in a launcher) can never
        // succeed on retry — stop now and surface the overlay instead of
        // burning the full ~100-retry budget (~1h) on an identical failure.
        if (isNonRetryableConnectError(e)) {
          console.error(
            "[ConnectionService] connectWithRetry: non-retryable connection error, failing fast:",
            e
          );
          this._markReconnectGaveUp();
          this._dispatchConnectionFailed(e);
          throw e;
        }

        this.retryCount++;
        const delay = Math.min(this.baseDelay * Math.pow(2, this.retryCount - 1), this.maxDelay);

        console.error(
          `[ConnectionService] connectWithRetry FAILED (attempt ${this.retryCount}): ${e?.message || e}`,
          e
        );
        console.info(`[ConnectionService] connectWithRetry: retrying in ${delay / 1000}s...`);

        // Escalate to the actionable overlay ONCE after a bounded number of
        // failures, while STILL retrying — so a persistently slow/refusing
        // conductor gives the user something to act on in ~seconds, not the
        // ~1h circuit breaker. A later success clears it (CONNECTION_RESTORED).
        if (this.retryCount === EARLY_FAILURE_NOTICE_ATTEMPTS && !this._earlyFailureNoticed) {
          this._earlyFailureNoticed = true;
          this._dispatchConnectionFailed(e);
        }

        // Call the retry callback if provided
        if (onRetry) {
          onRetry(this.retryCount, delay, e);
        }

        // Wait before retrying
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }

    const error = new Error(`Failed to connect to Holochain after ${this.maxRetries} attempts`);
    console.error("ConnectionService: Circuit breaker tripped — max retries exhausted");
    // Settle a reconnect attempt to the honest terminal "disconnected" (covers
    // exhaustion on ANY connect path — the auto-reconnect timer AND a later
    // user-triggered connect — not just the timer's catch).
    this._markReconnectGaveUp();
    this._dispatchConnectionFailed(error);
    throw error;
  }

  /** A reconnect attempt just failed terminally (budget exhausted or a
   * non-retryable error) — settle the footer to the honest "disconnected" from
   * "reconnecting" so it stops claiming an active retry. First boot
   * ("connecting") is left alone; it surfaces through the connection-error
   * overlay instead. Idempotent, so every throw path can call it. */
  private _markReconnectGaveUp() {
    if (this.connectionHealth.get() === "reconnecting") {
      this.connectionHealth.set("disconnected");
    }
  }

  /** Dispatch the connection-failed event (UI shows the error overlay). */
  private _dispatchConnectionFailed(error: any) {
    this._dispatchConnectionEvent(CONNECTION_FAILED_EVENT, { retries: this.maxRetries, error });
  }

  private _dispatchConnectionEvent(name: string, detail?: unknown) {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(name, detail ? { detail } : undefined));
    }
  }

  /**
   * Connect with retry and status updates
   */
  async connectWithStatus(
    url?: string,
    onStatusUpdate?: (status: string) => void
  ): Promise<AppWebsocket> {
    // If we already have a healthy client for this URL, just return it
    if (this.client) {
      try {
        // A transport with no URL is not dialed at one, so there is nothing to
        // match and nothing to get wrong. Reuse is bounded by teardown(), which
        // nulls the client on every app switch.
        const socketUrl = appTransportSocket(this.client)?.url;
        const urlMatches =
          !url ||
          !socketUrl ||
          socketUrl.includes(url.replace("ws://", "").replace("127.0.0.1", "localhost"));
        if (!isTransportDown(this.client) && urlMatches) {
          if (onStatusUpdate) {
            onStatusUpdate(INIT_MESSAGES.CONNECTING as string);
          }
          return this.client;
        }
      } catch (e) {}
    }

    if (onStatusUpdate) {
      onStatusUpdate(INIT_MESSAGES.CONNECTING as string);
    }

    return this.connectSingleFlight(url, (attempt, _delay, _error) => {
      if (onStatusUpdate) {
        if (attempt > 1) {
          onStatusUpdate(`${INIT_MESSAGES.CONNECTING} (Attempt ${attempt})`);
        } else {
          onStatusUpdate(INIT_MESSAGES.CONNECTING as string);
        }
      }
    });
  }

  /**
   * Load cold history from IndexedDB into the cold history signal
   */
  async refreshColdHistory(): Promise<void> {
    try {
      const records = await zomeCallHistoryDB.getAll();
      this.zomeCallHistoryCold.set(records);
    } catch (e) {
      console.error("Failed to refresh cold history:", e);
    }
  }

  /**
   * Application-level health check that verifies the conductor is responsive.
   * Uses `client.appInfo()` directly instead of enqueuing a zome call, so it
   * bypasses the zome call queue entirely. This prevents false "Disconnected"
   * status when the queue is busy (e.g. during wizard setup).
   * Called periodically by the `connection-status` component (adaptive: 30s recovering, 2.5min healthy).
   */
  async checkConnection(): Promise<boolean> {
    try {
      if (!this.client) return false;
      await Promise.race([
        this.client.appInfo(),
        new Promise((_, reject) => setTimeout(() => reject(new Error("appInfo timeout")), 10_000)),
      ]);
      return true;
    } catch (e) {
      console.error("Connection check failed:", e);
      return false;
    }
  }

  /**
   * Check if global definition exists (used for app readiness check during connection flow).
   * Tries a fast local DHT lookup first, then falls back to a network call.
   * Delegates to globalDefinitionService.getCurrentGlobalDefinition() for a single implementation and cache.
   */
  async checkGlobalDefinition(): Promise<GlobalDefinition | null> {
    try {
      if (!this.hasLoggedGlobalDefCall) {
        console.info("ConnectionService: Calling get_current_global_definition...");
      }

      let globalDefinition: GlobalDefinition | null = null;
      try {
        globalDefinition = await globalDefinitionService.getCurrentGlobalDefinition(true);
      } catch {
        // Local lookup missed — expected when data hasn't gossiped yet
      }

      if (!globalDefinition) {
        globalDefinition = await globalDefinitionService.getCurrentGlobalDefinition();
      }

      console.debug(
        "ConnectionService: get_current_global_definition result:",
        globalDefinition ? "FOUND" : "NOT FOUND"
      );
      this.hasLoggedGlobalDefCall = false;
      return globalDefinition;
    } catch (e) {
      if (!this.hasLoggedGlobalDefCall) {
        console.debug(
          "ConnectionService: Global definition not yet available (expected to occur during boot)"
        );
        this.hasLoggedGlobalDefCall = true;
      }
      return null;
    }
  }

  /**
   * The global definition as seen in THIS agent's own store — a `Local` GetStrategy
   * with no network fallback, so it never blocks on gossip and can never report a
   * network miss as "absent".
   *
   * This is the read the progenitor's setup decision must use, and it is sound for
   * exactly one reason: an agent's own authored entries are always in its own store.
   * So for the agent responsible for creating the definition, "absent" here means
   * "I have not created it", never "it hasn't reached me yet" — the two readings a
   * network read cannot tell apart. Every other agent is unaffected by the
   * distinction: for them an absent definition and an unsynced one are the same
   * experience (keep waiting), so they use the network read and never the wizard.
   *
   * Tri-state, because the extern signals absence by THROWING and a call can also
   * throw because it never ran (no alliance cell yet on a freshly created network,
   * a dropped socket, an `init` that failed). Collapsing those two would reintroduce
   * the very bug this read exists to kill — an unanswered read reported as "you have
   * not created it".
   *   • a definition → it is in this agent's store
   *   • `null`       → definitively none (the DNA's absence contract)
   *   • `undefined`  → the read could not answer; the caller must not conclude
   *
   * A too-early install is checked FIRST and is `undefined`, not `null`: the DNA's `init`
   * failed, so the cell never opened and every call on it rejects — the read never ran.
   * Its message nests the plain absence wording, so the order here is load-bearing.
   *
   * One caveat this read does NOT resolve: the extern filters by effective date, so a
   * definition that exists but is future-dated reads as absent. That is a pre-existing
   * property of the DNA contract, not something the local read can see through.
   */
  async checkLocalGlobalDefinition(): Promise<GlobalDefinition | null | undefined> {
    try {
      return (await globalDefinitionService.getCurrentGlobalDefinition(true)) ?? null;
    } catch (e) {
      const message = errorMessage(e).toLowerCase();
      // Too-early first: a failed init reports "the cell never opened", not "no definition"
      // — its message nests the plain absence wording, so the order is load-bearing. After
      // it, only a plain absence is a definitive `null`; anything else is unanswerable.
      if (isTooEarlyInstallError(message)) return undefined;
      return message.includes("no global definition found") ? null : undefined;
    }
  }

  /**
   * Gets connection statistics
   */
  async getConnectionStats(): Promise<TransportStats | undefined> {
    try {
      const stats = await this.client?.dumpNetworkStats();
      // do not comment out, its useful for debugging
      console.log("Connection stats:", stats);
      return stats?.transport_stats;
    } catch (e) {
      console.error("Failed to get connection stats:", e);
      return undefined;
    }
  }

  /**
   * Gets connection metrics
   */
  async getConnectionMetrics(): Promise<DumpNetworkMetricsResponse | undefined> {
    try {
      const data = await this.client?.dumpNetworkMetrics({ include_dht_summary: false });
      // do not comment out, its useful for debugging
      console.log("Connection metrics:", data);
      return data;
    } catch (e) {
      console.error("Failed to get connection data:", e);
      return undefined;
    }
  }

  /**
   * Gets connection metrics
   */
  async getAgentInfos(): Promise<AgentInfoResponse | undefined> {
    // console.log("client:", this.client);

    try {
      const data = await this.client?.agentInfo(
        {
          dna_hashes: null,
        },
        1000
      );
      // console.log("Agent infos:", data);
      return data;
    } catch (e) {
      console.error("Failed to get agent infos:", e);
      return undefined;
    }
  }

  async peerMetaInfo(peerUrl: string): Promise<PeerMetaInfoResponse | undefined> {
    try {
      const metaInfo = await this.client?.peerMetaInfo({ url: peerUrl });
      // console.log(`Peer meta info for ${peerUrl}:`, metaInfo);
      return metaInfo;
    } catch (e) {
      console.error(`Failed to get peer meta info for ${peerUrl}:`, e);
      return undefined;
    }
  }

  /**
   * Set up signal listener for Transfer In requests (formerly "withdrawal requests")
   * This listener saves transfer in requests to IndexedDB.
   */
  private setupWithdrawalRequestListener() {
    if (!this.client) {
      console.warn(
        "ConnectionService: Cannot setup withdrawal request listener - client not available"
      );
      return;
    }

    // The bus keys nothing on a handler's contents, so dropping the previous
    // registration is what stops a second connect filing every request twice.
    this._dropWithdrawalRequestListener();
    this._withdrawalUnsubscribe = signalBus.subscribe(async (signal: any) => {
      try {
        const payload = signal?.value?.payload;
        console.log("ConnectionService: handling signal:", {
          zome: signal?.value?.zome_name,
          type: payload?.type,
        });
        if (payload && payload.type === "transfer_in_request") {
          const id = payload.id;
          const mirroring_agent_address = payload.mirroring_agent_address;
          const amount = payload.amount;
          const contract_address = payload.contract_address;

          // Determine which lane this request is for based on contract_address
          const laneId = await this.determineLaneFromContractAddress(contract_address);

          // Store withdrawal request to IndexedDB using the ID from the signal
          await transferInRequestsDB.addTransferInRequest({
            id,
            mirroring_agent_address,
            amount,
            contract_address,
            timestamp: Date.now() * 1000,
            status: "pending",
            lane_id: laneId,
          });
          if (!laneId) this._unfiledThisSession.set(id, contract_address);

          console.debug("ConnectionService: Transfer in request saved to database");

          // A signal arriving is the moment the lane data is worth asking again
          // with, for the requests stored before it that resolved to no lane.
          fireAndForget(this._refileUnresolvedLaneIds(), "refile-unresolved-lane-ids");

          // Trigger refresh of transfer-in requests signal to update UI
          if (this.unytStore) {
            this.unytStore.transferInRequests.refresh().catch(err => {
              console.warn("Failed to refresh transfer-in requests signal:", err);
            });
          }
        }
      } catch (error) {
        console.error("ConnectionService: Error handling withdrawal request signal:", error);
      }
    });
  }

  /** Take the transfer in listener off the bus. The bus outlives a session, so a
   * session that ends without this leaves its handler filing the next one's
   * requests as well as its own. */
  private _dropWithdrawalRequestListener(): void {
    this._withdrawalUnsubscribe?.();
    this._withdrawalUnsubscribe = null;
  }

  /**
   * Determine which lane/bridge a transfer in request belongs to based on contract_address
   * Uses caching to avoid repeated API calls
   */
  private async determineLaneFromContractAddress(contract_address: string): Promise<string | null> {
    // Check cache first
    const cached = this.laneContractAddressCache.get(contract_address);
    if (cached && !this._laneLookupExpired(cached)) {
      return cached.laneId;
    }

    try {
      // Run global path and lane path in parallel
      const [globalMatch, matchedLaneId] = await Promise.all([
        (async (): Promise<string | null> => {
          const globalDef = await globalDefinitionService.getCurrentGlobalDefinition();
          if (!globalDef?.lane_def?.rave_agreements?.bridging_agreement) return null;
          try {
            const agreementId = globalDef.lane_def.rave_agreements.bridging_agreement;
            const agreement = await agreementService.getAgreementSimple(agreementId);
            if (!agreement?.code_template_id) return null;
            const codeTemplate = await codeTemplateService.getCodeTemplateSimple(
              agreement.code_template_id
            );
            const uiProps: BridgingAgreementUiProperties =
              codeTemplate?.agreement_definition_input?.properties?.ui_properties.properties;
            if (uiProps?.transfer_in?.contract_address === contract_address) return "global";
          } catch {
            // Treat as no-match
          }
          return null;
        })(),
        (async (): Promise<string | null> => {
          const lanes = await laneService.getAllLanes();
          const laneResults = await Promise.all(
            lanes.map(async (newest): Promise<string | null> => {
              try {
                // The lane filed here preselects the transfer out that answers the
                // request, and a transfer out offers only a lane's bridge in force.
                const lane = await laneService.laneInForce(newest);
                const agreementId = lane?.definition.rave_agreements?.bridging_agreement;
                if (!lane || !agreementId) return null;
                const agreement = await agreementService.getAgreementSimple(agreementId);
                if (!agreement?.code_template_id) return null;
                const codeTemplate = await codeTemplateService.getCodeTemplateSimple(
                  agreement.code_template_id
                );
                const uiProps = codeTemplate?.agreement_definition_input?.properties?.ui_properties;
                const uiPropsObj: BridgingAgreementUiProperties | undefined = uiProps?.properties;
                if (uiPropsObj?.transfer_in?.contract_address === contract_address) {
                  return lane.basic_properties.id;
                }
              } catch {
                // Treat this lane as no-match on error
              }
              return null;
            })
          );
          return laneResults.find((id): id is string => id != null) ?? null;
        })(),
      ]);

      if (globalMatch === "global") {
        return this._cacheLaneLookup(contract_address, "global");
      }
      if (matchedLaneId) {
        return this._cacheLaneLookup(contract_address, matchedLaneId);
      }

      // No match found - cache the miss so a burst of signals does not re-run the
      // whole lookup, but only until it expires.
      console.warn(
        `ConnectionService: Could not determine lane for contract_address: ${contract_address}`
      );
      return this._cacheLaneLookup(contract_address, null);
    } catch (error) {
      console.error("ConnectionService: Error determining lane from contract address:", error);
      return null;
    }
  }

  private _laneLookupExpired(entry: { laneId: string | null; at: number }): boolean {
    return (
      entry.laneId === null && Date.now() - entry.at >= ConnectionService.LANE_LOOKUP_MISS_TTL_MS
    );
  }

  private _cacheLaneLookup(contract_address: string, laneId: string | null): string | null {
    this.laneContractAddressCache.set(contract_address, { laneId, at: Date.now() });
    return laneId;
  }

  /**
   * The lane is resolved once, when the signal arrives, and written to IndexedDB.
   * A lookup made before the lane list had loaded writes `null`, and every view
   * then reads that request as belonging to the fallback lane. This asks again.
   */
  private async _refileUnresolvedLaneIds(): Promise<void> {
    if (this._unfiledThisSession.size === 0) return;
    try {
      const stillUnfiled = new Set(
        (await transferInRequestsDB.getUnfiledTransferInRequests()).map(request => request.id)
      );

      let refiled = 0;
      for (const [id, contractAddress] of [...this._unfiledThisSession]) {
        // Acted on since it arrived, so its lane is no longer what it is read by.
        if (!stillUnfiled.has(id)) {
          this._unfiledThisSession.delete(id);
          continue;
        }
        const laneId = await this.determineLaneFromContractAddress(contractAddress);
        if (!laneId) continue;
        await transferInRequestsDB.setTransferInRequestLane(id, laneId);
        this._unfiledThisSession.delete(id);
        refiled++;
      }

      if (refiled > 0) {
        console.info(`ConnectionService: refiled ${refiled} transfer in request(s) under a lane`);
        this.unytStore?.transferInRequests.refresh().catch(err => {
          console.warn("Failed to refresh transfer-in requests signal:", err);
        });
      }
    } catch (e) {
      console.warn("ConnectionService: could not refile unresolved transfer in requests:", e);
    }
  }

  /**
   * Clear the lane contract address cache
   * Call this when lanes or agreements are updated
   */
  public clearLaneContractAddressCache(): void {
    this.laneContractAddressCache.clear();
  }

  /**
   * Drop every cache whose contents can have gone stale, leaving session
   * identity alone: credentials, the store and the boot latch all survive. That
   * is what separates it from teardown(), which calls it as part of itself.
   */
  public resetVolatileState(): void {
    transactionService.clearCache();
    agreementService.clearCache();
    laneService.clearCache();
    globalDefinitionService.clearCache();
    codeTemplateService.clearCache();
    dnaService.clearCache();
    this.clearLaneContractAddressCache();
  }

  /**
   * Tear down the current connection state without setting new credentials.
   * SessionManager calls this before switching to a new app.
   * Releasing the signal bus closes the transport the app is leaving: a Tauri
   * transport holds its own subscription to the plugin's signal bridge, and one
   * left behind goes on delivering every signal for the life of the window.
   * That makes teardown the end of this client, so SessionManager's session
   * cache must not be handed one that has been through here: nothing populates
   * that cache today, and whatever revives it has to cache the client and
   * re-attach the bus to it rather than let this close it.
   */
  teardown() {
    console.info("[ConnectionService] teardown");
    this._connectEpoch++;
    this._stopHeartbeat();

    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }

    this._rejectCurrentCall("Session switching");

    // reset, not release: the handlers belong to the store this is discarding,
    // and left registered they would take the next session's signals into it.
    signalBus.reset();
    this._withdrawalUnsubscribe = null;
    this._unfiledThisSession.clear();
    // A session that ends mid-stall would otherwise carry `degraded` into the
    // next one's boot, where the footer reads it as a connection in trouble.
    this.connectionHealth.set("connecting");
    this.client = null;
    this._cachedPubKeyB64 = null;
    this.unytStore = undefined;
    this.zomeCallQueue.set([]);
    this.queuedZomeCall.set(null);
    this.zomeCallHistory.set([]);
    this._enforcedRetryCount.clear();
    this._enforcedComplete = false;
    this._wizardActive = false; // don't carry the wizard-open template bypass into the next boot
    this._pendingCallbacks.clear();
    this._inFlightDedup.clear();

    this.resetVolatileState();

    this.connectionPromise = null;
    this.withdrawalRequestListenerSetup = false;
    this.retryCount = 0;

    this._credentialAppId = "";
    this._credentialPort = null;
    this._credentialToken = null;
  }

  /**
   * Set per-app connection credentials. Called by SessionManager before
   * bootService.initializeApp() triggers connect().
   *
   * Precondition: caller must call teardown() before setCredentials() to
   * avoid orphaned connections. SessionManager.switchTo() enforces this.
   */
  setCredentials(appId: string, port: number, token: Uint8Array) {
    this._credentialAppId = appId;
    this._credentialPort = port;
    this._credentialToken = token;
  }

  /**
   * Handle a fatal conductor crash. Tears down the connection and rejects
   * in-flight calls, but does NOT clear credentials so a future reconnect
   * (after the user refreshes) can reuse them.
   */
  handleConductorCrash() {
    console.warn("[ConnectionService] handleConductorCrash: cleaning up");
    // A retry loop mid-backoff can sleep for 30s and outlive the crash by a long
    // way. Without this it wakes, connects, and assigns itself over whatever
    // reconnected in the meantime.
    this._connectEpoch++;
    this._stopHeartbeat();

    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }

    this._rejectCurrentCall("Conductor crashed");

    signalBus.release();
    this._dropWithdrawalRequestListener();
    this.client = null;
    this.connectionPromise = null;
    this.withdrawalRequestListenerSetup = false;
  }

  /**
   * Restore a cached session without reconnecting.
   * Called by SessionManager when switching back to a previously visited app.
   */
  applySession(client: AppWebsocket, store: UnytStore, appId: string) {
    console.info(`[ConnectionService] applySession: '${appId}'`);
    this._stopHeartbeat();

    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }

    this.client = client;
    // Not ours to close: the session cache is holding this one for the next
    // switch back, so the bus re-points onto it and leaves it open.
    signalBus.attach(client, { closable: false });
    this.unytStore = store;
    this._credentialAppId = appId;
    this.zomeCallQueue.set([]);
    this.queuedZomeCall.set(null);
    this._enforcedRetryCount.clear();
    this._enforcedComplete = false;
    this._wizardActive = false; // don't carry the wizard-open template bypass into the next boot
    this.laneContractAddressCache.clear();
    this._pendingCallbacks.clear();
    this.connectionPromise = null;
    this.retryCount = 0;

    this._attachSocketLifecycleHandlers();
    this._startHeartbeat();
    // teardown() clears the bus, so a restored session has to re-register rather
    // than inherit the registration the session before it left behind.
    this.setupWithdrawalRequestListener();
    this.withdrawalRequestListenerSetup = true;
  }
}

// Create a singleton instance
export const connectionService = new ConnectionService();

// TEST-ONLY marker so UI-test specs can confirm they're running against the mock build
// (the mock + real binaries share one path in target/debug). Set eagerly at module
// load — a fresh agent makes no zome call before onboarding, so the lazy set in
// mock-conductor.ts wouldn't be visible yet. Gated → dead-code-eliminated from prod.
if (import.meta.env.VITE_MOCK_CONDUCTOR === "1") {
  (globalThis as any).__UNYT_MOCK__ = true;
}
