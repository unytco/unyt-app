import { Signal } from "@tnesh-stack/signals";
import { connectionService } from "./connection-service";
import { agreementService } from "../components/agreement/agreement-service";
import type { GlobalDefinition } from "../../types/global";

export type SyncPhase = "disconnected" | "connected" | "syncing" | "synced";

export interface SyncState {
  phase: SyncPhase;
  globalDefinition: GlobalDefinition | null;
  lastChecked: number;
  startedAt: number;
  detail?: string;
}

const INTERVAL_SYNCED_MS = 150_000; // 2.5 min when healthy
const INTERVAL_SYNCING_MS = 3_000; // 3s while actively syncing
const INTERVAL_DISCONNECTED_MS = 5_000; // 5s when trying to reconnect

const RECONNECT_THRESHOLD_MS = 30_000; // trigger reconnect after 30s disconnected

/**
 * Single source of truth for DHT sync state. Replaces the independent polling
 * loops that existed in BootService, connection-status component, and
 * network_status.ts.
 *
 * Start polling with `startPolling()` after the WebSocket connection is
 * established. Consumers read `state` (a Signal) or call `waitForSync()`
 * to block until phase === "synced".
 *
 * When the connection is lost, this service actively attempts to reconnect
 * (via connectionService.connect()) rather than passively polling a dead socket.
 */
class SyncStateService {
  public state = new Signal.State<SyncState>({
    phase: "disconnected",
    globalDefinition: null,
    lastChecked: 0,
    startedAt: 0,
  });

  private _polling = false;
  private _pollTimeoutId: ReturnType<typeof setTimeout> | null = null;
  /** Bumped on every startPolling so a poll chain suspended across a
   * stop→start can detect it is stale (its epoch no longer matches) and bail
   * instead of scheduling a second, un-cancellable timer chain. */
  private _epoch = 0;
  /** Cancel callbacks for in-flight waitForSync promises, so stopPolling/reset
   * settle them (resolve false) instead of stranding them forever. */
  private _waiters = new Set<() => void>();
  private _disconnectedSince: number | null = null;
  private _reconnecting = false;

  startPolling() {
    if (this._polling) return;
    this._polling = true;
    this._epoch++;
    const now = Date.now();
    const prev = this.state.get();
    this.state.set({ ...prev, startedAt: now });
    this._poll(this._epoch);
  }

  stopPolling() {
    this._polling = false;
    if (this._pollTimeoutId) {
      clearTimeout(this._pollTimeoutId);
      this._pollTimeoutId = null;
    }
    // Settle any in-flight waitForSync promises — polling has stopped, so they
    // can never reach "synced"; resolving false beats hanging the caller.
    const waiters = [...this._waiters];
    this._waiters.clear();
    for (const cancel of waiters) cancel();
  }

  reset() {
    this.stopPolling();
    this._disconnectedSince = null;
    this._reconnecting = false;
    this.state.set({
      phase: "disconnected",
      globalDefinition: null,
      lastChecked: 0,
      startedAt: 0,
    });
  }

  /** A poll chain is stale once polling stopped or a newer chain started. */
  private _stale(epoch: number): boolean {
    return !this._polling || epoch !== this._epoch;
  }

  private async _poll(epoch: number) {
    if (this._stale(epoch)) return;

    const { startedAt } = this.state.get();
    const elapsed = startedAt > 0 ? Date.now() - startedAt : 0;

    // 1. Verify WebSocket is alive
    try {
      const isConnected = await connectionService.checkConnection();
      if (this._stale(epoch)) return;
      if (!isConnected) {
        if (this._disconnectedSince === null) {
          this._disconnectedSince = Date.now();
        }

        const disconnectedFor = Date.now() - this._disconnectedSince;

        // Actively attempt reconnection after threshold
        if (disconnectedFor > RECONNECT_THRESHOLD_MS && !this._reconnecting) {
          this._reconnecting = true;
          const detail = "Connection to conductor lost. Attempting to reconnect...";
          this._update("disconnected", null, detail);

          try {
            console.info("SyncStateService: Attempting active reconnection...");
            await connectionService.connect();
            if (this._stale(epoch)) return;
            console.info("SyncStateService: Reconnection succeeded");
            this._disconnectedSince = null;
            this._reconnecting = false;
            // Fall through to normal polling below
          } catch (e) {
            if (this._stale(epoch)) return;
            console.warn("SyncStateService: Reconnection attempt failed:", e);
            this._reconnecting = false;
            this._scheduleNext(epoch);
            return;
          }
        } else {
          const detail =
            disconnectedFor > RECONNECT_THRESHOLD_MS
              ? "Connection to conductor lost. Attempting to reconnect..."
              : "Checking connection to conductor...";
          this._update("disconnected", null, detail);
          this._scheduleNext(epoch);
          return;
        }
      } else {
        this._disconnectedSince = null;
        this._reconnecting = false;
      }
    } catch {
      if (this._stale(epoch)) return;
      if (this._disconnectedSince === null) {
        this._disconnectedSince = Date.now();
      }
      this._update("disconnected", null, "Connection check failed. Retrying...");
      this._scheduleNext(epoch);
      return;
    }

    const prev = this.state.get();
    if (prev.phase !== "synced") {
      this._update("syncing", prev.globalDefinition, "Checking global definition...");
    }

    // 2. Fetch global definition
    try {
      const globalDef = await connectionService.checkGlobalDefinition();
      if (this._stale(epoch)) return;
      if (!globalDef) {
        const detail =
          elapsed > 2 * 60 * 1000
            ? "Connected to peers. Waiting for network configuration data. This is normal for new or restarting networks."
            : "Waiting for global definition from network";
        this._update("connected", null, detail);
        this._scheduleNext(epoch);
        return;
      }

      // 3. Verify agreement sync
      const creditLimitId = globalDef.system_rave_agreements?.compute_credit_limit;
      if (!creditLimitId) {
        this._update("connected", globalDef, "Global definition missing credit limit agreement");
        this._scheduleNext(epoch);
        return;
      }

      const agreement = await agreementService.getAgreementSimple(creditLimitId);
      if (this._stale(epoch)) return;
      const isSynced = creditLimitId === agreement?.id;

      const detail = isSynced
        ? undefined
        : elapsed > 5 * 60 * 1000
          ? "Syncing agreement data from peers. Large networks may take several minutes."
          : "Syncing agreement data...";
      this._update(isSynced ? "synced" : "syncing", globalDef, detail);
    } catch (e) {
      if (this._stale(epoch)) return;
      // Keep current phase on transient errors if we were already synced
      const fallback = prev.phase === "synced" ? "synced" : "connected";
      this._update(fallback, prev.globalDefinition, `Sync check error: ${e}`);
    }

    this._scheduleNext(epoch);
  }

  private _update(phase: SyncPhase, globalDef: GlobalDefinition | null, detail?: string) {
    const prev = this.state.get();
    this.state.set({
      phase,
      globalDefinition: globalDef,
      lastChecked: Date.now(),
      startedAt: prev.startedAt,
      ...(detail !== undefined ? { detail } : {}),
    });
  }

  private _scheduleNext(epoch: number) {
    if (this._stale(epoch)) return;
    const { phase } = this.state.get();
    const delay =
      phase === "synced"
        ? INTERVAL_SYNCED_MS
        : phase === "disconnected"
          ? INTERVAL_DISCONNECTED_MS
          : INTERVAL_SYNCING_MS;
    this._pollTimeoutId = setTimeout(() => this._poll(epoch), delay);
  }

  /**
   * Returns a promise that resolves `true` when sync reaches "synced", or
   * `false` on timeout — or if `stopPolling()`/`reset()` is called first (the
   * loop can no longer reach "synced", so the caller is settled rather than
   * left hanging). Each call owns its own timer; concurrent waiters do not
   * clobber one another.
   */
  waitForSync(timeoutMs = 10 * 60 * 1000): Promise<boolean> {
    if (this.state.get().phase === "synced") return Promise.resolve(true);

    return new Promise(resolve => {
      const start = Date.now();
      let timer: ReturnType<typeof setTimeout> | null = null;

      const settle = (value: boolean) => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        this._waiters.delete(cancel);
        resolve(value);
      };
      // Registered with the service so stopPolling()/reset() can settle us.
      const cancel = () => settle(false);

      const check = () => {
        if (this.state.get().phase === "synced") return settle(true);
        if (Date.now() - start > timeoutMs) return settle(false);
        timer = setTimeout(check, 1000);
      };

      this._waiters.add(cancel);
      timer = setTimeout(check, 500);
    });
  }
}

export const syncStateService = new SyncStateService();
