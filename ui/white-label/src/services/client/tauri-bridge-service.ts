import { Signal } from "@tnesh-stack/signals";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { RuntimeStatus, RUNTIME_STATUS, BACKEND_COMMANDS } from "../../types/runtime";
import { isTauriContext } from "../../utils/conts";
import { listenFromPageStart } from "../../utils/page-start-ipc";
import { connectionService } from "./connection-service";
import { sessionManager } from "./session-manager";

export interface TauriBridgeState {
  status: RuntimeStatus;
  backendReady: boolean;
  port?: number;
}

const STATUS_CHECK_TIMEOUT_MS = 2000;
const STATUS_CHECK_PAUSE_MS = 1000;
/** Roughly 45s of asking. The window exists only because the conductor is already up
 * (`ensure_main_window` runs from `post_conductor_ready`), so a check that comes back
 * empty means this thread was busy, not that there is nothing to report. */
const STATUS_CHECK_ATTEMPTS = 15;

/** Statuses that mean the conductor is up AND nothing has failed, so each one on its
 * own is enough to signal readiness. Not every status the backend reports with the
 * conductor running belongs here: `ConductorDisconnected`, `ConductorCrashed`,
 * `JoiningRequired` and the account statuses (`isAccountStatus`) all qualify by that reading
 * and are excluded on purpose, because none of them is a shell the user can be handed. */
export const PAST_UNLOCK_STATUSES: readonly RuntimeStatus["status"][] = [
  RUNTIME_STATUS.LAIR_READY,
  RUNTIME_STATUS.CONDUCTOR_STARTING,
  RUNTIME_STATUS.APP_INSTALLING,
  RUNTIME_STATUS.SYNCING,
  RUNTIME_STATUS.READY,
  RUNTIME_STATUS.NETWORK_SETUP_REQUIRED,
];

class TauriBridgeService {
  public state = new Signal.State<TauriBridgeState>({
    status: { status: RUNTIME_STATUS.STARTING },
    backendReady: false,
  });

  private _unlistenStatus: UnlistenFn | undefined;
  private _unlistenReady: UnlistenFn | undefined;
  private _unlistenDisconnected: UnlistenFn | undefined;
  private _unlistenHealth: UnlistenFn | undefined;
  private _unlistenForceGoHome: UnlistenFn | undefined;
  private _initPromise: Promise<void> | null = null;

  constructor() {
    this.init().catch(e =>
      console.error("TauriBridgeService: not every runtime event is heard:", e)
    );
  }

  public init(): Promise<void> {
    if (!isTauriContext()) return Promise.resolve();
    if (this._initPromise) return this._initPromise;
    this._initPromise = this._doInit().finally(() => {
      this._initPromise = null;
    });
    return this._initPromise;
  }

  /** The status check runs even when a listener could not be added, since it alone reaches
   * `backendReady` on a cold start. */
  private async _doInit() {
    try {
      await this._listen();
    } finally {
      this.checkInitialStatus();
    }
  }

  private async _listen() {
    this._unlistenStatus = await listenFromPageStart<RuntimeStatus>(
      "runtime://status-update",
      event => {
        console.debug("TauriBridgeService: Backend status update:", event.payload);
        this.updateStatus(event.payload);
      }
    );

    this._unlistenReady = await listenFromPageStart<number>("backend-ready", event => {
      console.info("TauriBridgeService: Backend is READY on port:", event.payload);
      this.handleBackendReady(event.payload);
    });

    this._unlistenDisconnected = await listenFromPageStart(
      "runtime://conductor-disconnected",
      () => {
        console.warn("TauriBridgeService: Conductor crashed (heartbeat gave up).");
        connectionService.handleConductorCrash();
        sessionManager.clearAllSessions();
        this.state.set({
          ...this.state.get(),
          backendReady: false,
          status: { status: RUNTIME_STATUS.CONDUCTOR_CRASHED },
        });
      }
    );

    // Health is healthy, disconnected, recovered or crashed.
    this._unlistenHealth = await listenFromPageStart<string>(
      "runtime://conductor-health",
      event => {
        const health = event.payload;
        console.debug("TauriBridgeService: Conductor health:", health);
        if (health === "disconnected") {
          this.state.set({
            ...this.state.get(),
            status: { status: RUNTIME_STATUS.CONDUCTOR_DISCONNECTED },
          });
        } else if (health === "recovered") {
          // Mark the conductor healthy again, but do NOT force READY: the backend emits a
          // status-update carrying the RESTORED pre-disconnect status (Ready, or a
          // first-run NetworkSetupRequired), which the status-update listener above
          // applies. Forcing READY here would bump a first-run user onto the empty
          // dashboard.
          this.state.set({
            ...this.state.get(),
            backendReady: true,
          });
        }
      }
    );

    // Rust emits this when a network is uninstalled.
    this._unlistenForceGoHome = await listenFromPageStart<string>(
      "runtime://force-go-home",
      event => {
        console.info("TauriBridgeService: force-go-home for app:", event.payload);
        sessionManager.goHome();
      }
    );
  }

  /**
   * Ask the backend for its current status until it answers. This is the only
   * cold-start route to `backendReady`: `post_conductor_ready()` emits no
   * `backend-ready` (the listener above has nothing to hear), the heartbeat's
   * "recovered" health only fires after a crash, and `update_status` publishes only
   * on a CHANGE, so a boot arriving at a settled `Ready` gets no later status-update
   * either. One race lost to a main thread busy parsing the bundle therefore stranded
   * the user on the boot screen for good. Asking again costs a mutex read.
   */
  private async checkInitialStatus() {
    for (let attempt = 1; attempt <= STATUS_CHECK_ATTEMPTS; attempt++) {
      try {
        const statusPromise = invoke<RuntimeStatus>(BACKEND_COMMANDS.GET_RUNTIME_STATUS);
        const timeoutPromise = new Promise<null>((_, reject) =>
          setTimeout(
            () => reject(new Error("Timeout waiting for Tauri status")),
            STATUS_CHECK_TIMEOUT_MS
          )
        );

        const status = await Promise.race([statusPromise, timeoutPromise]);
        console.debug("TauriBridgeService: Initial status check:", status);

        if (status) {
          this.updateStatus(status);

          // `updateStatus` above has already signalled this. Kept as the route this
          // method was written around, and a no-op behind the first-caller-wins guard.
          const pastUnlock = PAST_UNLOCK_STATUSES.includes(status.status);

          if (pastUnlock) {
            // Direct mode: there is no app-interface port. If the conductor is up,
            // signal readiness; each per-window SPA connects over Tauri IPC: the
            // app-bound window via __HC_TAURI_HOLOCHAIN__, the dashboard window not
            // at all.
            this.handleBackendReady(undefined);
          }
          return;
        }
      } catch (e) {
        console.debug(`TauriBridgeService: status check attempt ${attempt} failed:`, e);
        if (!isTauriContext()) {
          this.state.set({
            ...this.state.get(),
            backendReady: true,
          });
          return;
        }
      }
      await new Promise(resolve => setTimeout(resolve, STATUS_CHECK_PAUSE_MS));
    }
    console.error(
      `TauriBridgeService: no status after ${STATUS_CHECK_ATTEMPTS} attempts; the shell stays on the boot screen`
    );
  }

  private updateStatus(status: RuntimeStatus) {
    this.state.set({
      ...this.state.get(),
      status,
    });
    // A second route to readiness for a `checkInitialStatus` that never got an answer.
    // It only reaches a boot the backend publishes a status CHANGE to, which is why
    // the check retries rather than relying on this.
    if (PAST_UNLOCK_STATUSES.includes(status.status)) {
      this.handleBackendReady(undefined);
    }
  }

  // Intentional: first caller wins. Subsequent handleBackendReady calls are
  // ignored because the port is set once during startup. After a conductor
  // crash, backendReady resets to false, so the guard reopens.
  public handleBackendReady(port?: number) {
    const current = this.state.get();
    if (!current.backendReady) {
      const newState: TauriBridgeState = {
        ...current,
        backendReady: true,
      };
      if (port !== undefined) {
        newState.port = port;
      }
      this.state.set(newState);
    }
  }

  public async cleanup() {
    if (this._unlistenStatus) this._unlistenStatus();
    if (this._unlistenReady) this._unlistenReady();
    if (this._unlistenDisconnected) this._unlistenDisconnected();
    if (this._unlistenHealth) this._unlistenHealth();
    if (this._unlistenForceGoHome) this._unlistenForceGoHome();
  }
}

export const tauriBridgeService = new TauriBridgeService();
