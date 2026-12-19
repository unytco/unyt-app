import { AppWebsocket } from "@holochain/client";
import { Signal } from "@tnesh-stack/signals";
import { invoke, type InvokeArgs } from "@tauri-apps/api/core";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { isTauriContext } from "../../utils/conts";
import {
  appTransportSocket,
  connectionService,
  isTransportDown,
  type ZomeCallHistoryEntry,
} from "./connection-service";
import { bootService } from "./boot-service";
import { UnytStore } from "./signal-store/store";
import { RUNTIME_STATUS } from "../../types/runtime";
import { fireAndForget } from "../../utils/fire-and-forget";
import { listenFromPageStart } from "../../utils/page-start-ipc";

const VIEW_MODE_KEY = "unyt-view-mode";
const ACTIVE_APP_KEY = "unyt-active-app-id";

const REBOUND_EVENT = "holochain://rebound";

/** What tauri-plugin-holochain emits after it rebinds the window. */
interface ReboundEvent {
  seq: number;
  app_id: string | null;
}

/** tauri-plugin-holochain injects its env only into a window it can rebind. */
function inRebindableWindow(): boolean {
  return isTauriContext() && !!(window as any).__HC_TAURI_HOLOCHAIN__;
}

export type AppLifecycle = "idle" | "connecting" | "booting" | "ready" | "error" | "switching";

/**
 * Bound on cached AppWebsocket sessions. The active app + this many
 * cached sockets is the worst-case open count. Switching back to a
 * cached app is instant; switching back to an evicted one pays the
 * same first-time-open cost (fetch credentials, connect, boot).
 */
const SESSION_CACHE_MAX = 3;

/**
 * If a cached session hasn't been touched in this long, drop it on the
 * next access. Long-idle sockets are at risk of NAT timeouts or having
 * watched the conductor restart, and `restoreSession` would otherwise
 * hand the user a stale handle before our heartbeat noticed.
 */
const SESSION_CACHE_IDLE_MS = 10 * 60 * 1000;

interface CachedSession {
  client: AppWebsocket;
  ts: number;
}

/** Best-effort close of an AppWebsocket's underlying browser socket. Direct Tauri
 * IPC has none, and nothing to close. */
function closeAppSocket(client: AppWebsocket | null | undefined): void {
  if (!client) return;
  try {
    const socket = appTransportSocket(client);
    if (socket && typeof socket.close === "function") {
      socket.close();
    }
  } catch (e) {
    console.debug("[SessionManager] socket close failed (ignored):", e);
  }
}

/**
 * Lifecycle states that indicate a session operation is already in progress,
 * so a new switchTo / restoreFromRefresh call should be ignored.
 *
 * Exported as the single source of truth for the concurrency guard -- tests
 * import this helper instead of mirroring the list, so the guard cannot drift.
 */
export function canAcceptSessionOperation(lifecycle: AppLifecycle): boolean {
  return lifecycle !== "switching" && lifecycle !== "connecting" && lifecycle !== "booting";
}

export class SessionManagerService {
  public currentAppId: Signal.State<string>;
  public mode: Signal.State<"home" | "app">;
  public lifecycle: Signal.State<AppLifecycle>;

  private stores = new Map<string, UnytStore>();
  /**
   * Bounded LRU of per-app AppWebsocket clients. Map insertion order is
   * the recency order; on insert/access we delete-then-set to bump the
   * entry to most-recent. On overflow, the oldest entry's socket is
   * closed and its companion store/history are dropped.
   */
  private clients = new Map<string, CachedSession>();
  private histories = new Map<string, ZomeCallHistoryEntry[]>();

  private _pageHideHandler: (() => void) | null = null;
  // tauri-plugin-holochain registers its own rebound listener at document start, which Tauri
  // can refuse on Android. This one is retried and also does that listener's job.
  private _reboundListener: Promise<UnlistenFn | null> = Promise.resolve(null);
  private _lastReboundEventSeq = 0;

  // Live rebounds are handled fire-and-forget from the `holochain://rebound`
  // listener, so two rapid network switches can overlap. `_reboundChain`
  // serializes the reconnects — one runs to completion before the next starts —
  // and `_reboundSeq` lets a reconnect that a newer rebound has superseded bail
  // instead of tearing down or settling "ready" over the latest one.
  private _reboundSeq = 0;
  private _reboundChain: Promise<void> = Promise.resolve();

  constructor() {
    // Direct mode: the persistent window's injected __HC_TAURI_HOLOCHAIN__ carries
    // the current INSTALLED_APP_ID — non-empty when bound to a network, empty on
    // the dashboard — so the window's binding, not persisted state, decides the mode.
    const boundAppId: string =
      (typeof window !== "undefined" && (window as any).__HC_TAURI_HOLOCHAIN__?.INSTALLED_APP_ID) ||
      "";

    this.currentAppId = new Signal.State<string>(boundAppId);
    this.mode = new Signal.State<"home" | "app">(boundAppId ? "app" : "home");
    // Always start "idle": no session operation has started yet, and pre-seeding
    // "connecting" would deadlock restoreFromRefresh's guard on refresh-in-app.
    // Restore is driven by _triggerSessionRestore/restoreFromRefresh.
    this.lifecycle = new Signal.State<AppLifecycle>("idle");

    // Close cached + active sockets cleanly when the page goes away.
    // Browsers eventually GC them anyway, but explicit close yields
    // cleaner shutdown logs and avoids server-side half-open
    // connections during page navigation.
    if (typeof window !== "undefined") {
      this._pageHideHandler = () => this._closeAllSockets();
      window.addEventListener("pagehide", this._pageHideHandler);
    }

    if (inRebindableWindow()) this._reboundListener = this._listenForRebounds();
  }

  private _listenForRebounds(): Promise<UnlistenFn | null> {
    return listenFromPageStart<ReboundEvent>(REBOUND_EVENT, e =>
      this._onReboundEvent(e.payload)
    ).catch(e => {
      console.error("[SessionManager] Not listening for network switches:", e);
      return null;
    });
  }

  /** Drops a rebound whose seq is not newer, as the plugin's own listener does. */
  private _onReboundEvent({ seq, app_id }: ReboundEvent): void {
    if (seq <= this._lastReboundEventSeq) return;
    this._lastReboundEventSeq = seq;
    const env = (window as any).__HC_TAURI_HOLOCHAIN__;
    if (env) env.INSTALLED_APP_ID = app_id ?? "";
    void this.handleRebound(app_id);
  }

  /** Waits for the rebound listener: a rebind nobody hears leaves Rust on the new app and the
   * screen on the old one. */
  private async _rebindWindow(command: "open_network" | "open_dashboard", args?: InvokeArgs) {
    if (inRebindableWindow()) {
      const listening = this._reboundListener;
      if (!(await listening) && this._reboundListener === listening) {
        this._reboundListener = this._listenForRebounds();
      }
      if (!(await this._reboundListener)) {
        throw new Error(`${command} skipped: the app is not listening for ${REBOUND_EVENT}`);
      }
    }
    await invoke(command, args);
  }

  /** Test teardown only: production never disposes the singleton. */
  dispose() {
    if (typeof window !== "undefined" && this._pageHideHandler) {
      window.removeEventListener("pagehide", this._pageHideHandler);
    }
    this._pageHideHandler = null;
    void this._reboundListener.then(unlisten => unlisten?.());
  }

  /**
   * Get or create a UnytStore for a given app.
   * Stores persist across reconnects and app switches.
   */
  getOrCreateStore(appId: string, client: AppWebsocket): UnytStore {
    let store = this.stores.get(appId);
    if (!store) {
      store = new UnytStore(client, connectionService.weaveClient ?? undefined);
      this.stores.set(appId, store);
      console.info(`[SessionManager] Created new store for '${appId}'`);
    }
    return store;
  }

  /** The mock runtime skips the rebind, so `holochain://rebound` never fires: this stands in
   * for it. The client is faked, so this only moves the UI. */
  private _mockReboundIfMocked(installedAppId: string | null): void {
    if (import.meta.env.VITE_MOCK_CONDUCTOR !== "1" || typeof window === "undefined") {
      return;
    }
    (window as any).__HC_TAURI_HOLOCHAIN__ = {
      ...((window as any).__HC_TAURI_HOLOCHAIN__ || {}),
      INSTALLED_APP_ID: installedAppId ?? "",
    };
    // Direct-mode parity: the real persistent window stays bound to its last app across a
    // page reload. Persist the active app so index.ts re-enters it on the next boot — this
    // is what lets a mid-migration relaunch re-enter a network and auto-resume the ceremony
    // (loadDnaInfo → deriveOnBoot → _maybeResumeMigration), instead of landing on the picker.
    try {
      if (installedAppId) localStorage.setItem("__unytMockActiveApp", installedAppId);
      else localStorage.removeItem("__unytMockActiveApp");
    } catch {
      /* storage unavailable — reload falls back to the scenario default */
    }
    void this.handleRebound(installedAppId);
  }

  /**
   * Switch to a specific app by ID.
   * If the session is cached and still connected, restores instantly.
   * Otherwise fetches credentials, connects, and boots.
   */
  async switchTo(appId: string): Promise<void> {
    if (appId === this.currentAppId.get() && this.mode.get() === "app") {
      console.info(`[SessionManager] Already on '${appId}', skipping`);
      return;
    }
    // Direct mode: enter the network by rebinding the persistent main window to
    // its app in place (Rust `open_network` -> rebind_window) — no window
    // recreate. The reconnect is driven by the `holochain://rebound` event
    // (see handleRebound).
    console.info(`[SessionManager] switchTo('${appId}') -> open_network (rebind)`);
    try {
      await this._rebindWindow("open_network", { appId });
      this._mockReboundIfMocked(appId);
    } catch (e) {
      // Nothing was rebound, so the window stays on its current app. Logged rather than
      // left to reach the click handler.
      console.error(`[SessionManager] switchTo('${appId}') failed; staying on current app:`, e);
    }
  }

  /**
   * Navigate back to the dashboard.
   *
   * In the app-less dashboard window we are already home, so this just ensures
   * the mode (the "apps" route calls goHome on every dashboard load — recreating
   * the window here would loop). From an app-bound window, leave the app by
   * rebinding the main window to the app-less dashboard.
   */
  goHome() {
    const boundAppId: string = (window as any).__HC_TAURI_HOLOCHAIN__?.INSTALLED_APP_ID || "";
    if (!boundAppId) {
      // The persistent window is already unbound (on the dashboard) — nothing to
      // rebind; just settle the mode. (The "apps" route calls goHome on every
      // dashboard load, so re-invoking open_dashboard here would loop.)
      this.mode.set("home");
      this.lifecycle.set("idle");
      return;
    }
    console.info("[SessionManager] goHome -> open_dashboard (rebind to dashboard)");
    this._rebindWindow("open_dashboard")
      .then(() => this._mockReboundIfMocked(null))
      .catch(e => console.error(`[SessionManager] goHome failed; staying on '${boundAppId}':`, e));
  }

  /**
   * Called once from app-element when backendReady becomes true.
   * Reads localStorage to determine whether to show dashboard or restore an app.
   * @param enabledApps - list of enabled apps (caller is responsible for refreshing)
   */
  async restoreFromRefresh(_enabledApps: Array<{ installedAppId: string }>): Promise<void> {
    if (!isTauriContext()) return;

    // The window's binding decides what to do. The persistent window always has
    // the injected env; an empty INSTALLED_APP_ID means it is unbound (dashboard)
    // — nothing to connect, show the network picker.
    const tauriEnv = (window as any).__HC_TAURI_HOLOCHAIN__;
    const boundAppId: string = tauriEnv?.INSTALLED_APP_ID || "";
    if (!boundAppId) {
      this.mode.set("home");
      this.lifecycle.set("idle");
      return;
    }

    const current = this.lifecycle.get();
    if (!canAcceptSessionOperation(current)) {
      console.warn(`[SessionManager] restoreFromRefresh ignored -- already ${current}`);
      return;
    }

    // App-bound window: connect to the bound app over direct Tauri IPC (no
    // port/token — @holochain/client routes via the injected env).
    const appId: string = boundAppId;
    console.info(`[SessionManager] restoreFromRefresh: bound app '${appId}' (direct IPC)`);
    this.currentAppId.set(appId);
    this.mode.set("app");
    this.lifecycle.set("booting");

    try {
      connectionService.teardown();
      await bootService.initializeApp();
      this.lifecycle.set("ready");
    } catch (e) {
      console.error(`[SessionManager] restoreFromRefresh failed:`, e);
      this.lifecycle.set("error");
    }
  }

  /**
   * React to a live window rebind (the `holochain://rebound` event): the plugin
   * rebound the persistent main window to `installedAppId` — or to the app-less
   * dashboard when null — without recreating it. Reconnect @holochain/client to
   * the new app, or show the picker.
   *
   * The listener fires this fire-and-forget, so two quick network switches would
   * otherwise overlap — the second's teardown racing the first's boot, both
   * settling over the one window binding. Each call is queued behind the
   * previous (serialized), and a call a newer rebound has superseded bails
   * rather than settling a stale session.
   */
  async handleRebound(installedAppId: string | null): Promise<void> {
    const seq = ++this._reboundSeq;
    const run = this._reboundChain.then(() => this._applyRebound(installedAppId, seq));
    // Keep the chain alive even if one reconnect throws, so later rebounds run.
    this._reboundChain = run.catch(() => {});
    return run;
  }

  private async _applyRebound(installedAppId: string | null, seq: number): Promise<void> {
    // A newer rebound arrived while this one was queued — it owns the session now.
    if (seq !== this._reboundSeq) return;

    if (!installedAppId) {
      // Unbound to the app-less dashboard. Already home → nothing to tear down.
      if (this.mode.get() === "home") return;
      console.info("[SessionManager] rebound -> dashboard");
      connectionService.teardown();
      // In-place rebind keeps this JS context across enter→leave, so the sync poll
      // must be stopped by hand here — else it keeps retrying connect() against the
      // unbound window. Guarded so a sessionStorage failure can't strand us in
      // "app" before the mode settles home.
      try {
        bootService.resetForSwitch();
      } catch (e) {
        console.warn("[SessionManager] resetForSwitch on leave failed (non-fatal):", e);
      }
      this.currentAppId.set("");
      this.mode.set("home");
      this.lifecycle.set("idle");
      return;
    }
    if (installedAppId === this.currentAppId.get() && this.mode.get() === "app") {
      return;
    }
    console.info(`[SessionManager] rebound -> app '${installedAppId}' (in-place reconnect)`);
    this.currentAppId.set(installedAppId);
    this.mode.set("app");
    this.lifecycle.set("booting");
    try {
      connectionService.teardown();
      await bootService.initializeApp();
      // A newer rebound superseded us mid-boot — let it settle, not us.
      if (seq !== this._reboundSeq) return;
      this.lifecycle.set("ready");
    } catch (e) {
      if (seq !== this._reboundSeq) return;
      console.error(`[SessionManager] rebound reconnect failed:`, e);
      this.lifecycle.set("error");
    }
  }

  /**
   * Handle a newly created/joined network: the backend installed + enabled it,
   * so enter it by rebinding the main window to it (Rust `open_network`).
   */
  async handleNetworkCreated(detail: {
    installed_app_id: string;
    port: number;
    token: number[];
  }): Promise<void> {
    const { installed_app_id: appId } = detail;
    console.info(`[SessionManager] handleNetworkCreated('${appId}') -> open_network`);
    await this._rebindWindow("open_network", { appId });
    this._mockReboundIfMocked(appId);
  }

  // --- Private helpers ---

  private saveCurrentSession() {
    const appId = this.currentAppId.get();
    if (!appId || !connectionService.client) return;
    const store = connectionService.unytStore;
    if (!store) return;

    console.info(`[SessionManager] Caching session for '${appId}'`);
    this.stores.set(appId, store);
    this._setCachedClient(appId, connectionService.client);
    this.histories.set(appId, connectionService.zomeCallHistory.get());
  }

  /** LRU insert with eviction; closes evicted (and any replaced) sockets. */
  private _setCachedClient(appId: string, client: AppWebsocket) {
    const existing = this.clients.get(appId);
    if (existing && existing.client !== client) {
      // We're replacing the cached client for this app with a different
      // socket (reconnect path). The old one is no longer reachable
      // through any other reference, so close it explicitly.
      closeAppSocket(existing.client);
    }
    // Re-insert to bump to most-recent in Map insertion order.
    this.clients.delete(appId);
    this.clients.set(appId, { client, ts: Date.now() });

    while (this.clients.size > SESSION_CACHE_MAX) {
      const oldestKey = this.clients.keys().next().value as string | undefined;
      if (!oldestKey) break;
      const evicted = this.clients.get(oldestKey);
      this.clients.delete(oldestKey);
      // Drop the per-app store/history along with the socket so a
      // later switch-back rebuilds cleanly instead of re-attaching a
      // stale store on top of a fresh client.
      this.stores.delete(oldestKey);
      this.histories.delete(oldestKey);
      if (evicted) {
        // Defensive: do not close a socket that somehow happens to be
        // the active client (shouldn't occur in practice -- the active
        // app is always at the most-recent end of the LRU).
        if (evicted.client !== connectionService.client) {
          closeAppSocket(evicted.client);
        }
      }
      console.info(`[SessionManager] LRU evicted cached session for '${oldestKey}'`);
    }
  }

  private restoreSession(appId: string): boolean {
    const cached = this.clients.get(appId);
    const store = this.stores.get(appId);
    if (!cached || !store) return false;

    // Discard entries that have been idle longer than the TTL: they
    // may hand the user a stale connection (NAT timeouts, conductor
    // restart, etc.) before our heartbeat catches it.
    if (Date.now() - cached.ts > SESSION_CACHE_IDLE_MS) {
      console.info(`[SessionManager] Cached session for '${appId}' exceeded idle TTL, discarding`);
      closeAppSocket(cached.client);
      this.clients.delete(appId);
      this.stores.delete(appId);
      this.histories.delete(appId);
      return false;
    }

    try {
      // A socket-less transport cannot be read as down here. applySession() starts
      // the heartbeat on every restore, whose appInfo() ping is what finds a
      // direct-mode session whose conductor has gone.
      if (isTransportDown(cached.client)) {
        console.info(`[SessionManager] Cached session for '${appId}' is down, discarding`);
        this.clients.delete(appId);
        return false;
      }
    } catch {
      this.clients.delete(appId);
      return false;
    }

    // Refresh recency on read so frequently-revisited apps stay hot.
    this.clients.delete(appId);
    this.clients.set(appId, { client: cached.client, ts: Date.now() });

    connectionService.applySession(cached.client, store, appId);
    const history = this.histories.get(appId);
    if (history) connectionService.zomeCallHistory.set(history);
    return true;
  }

  /**
   * Clear all cached sessions (clients, stores, histories) and close
   * every backing socket. Called when the conductor crashes
   * (`runtime://conductor-disconnected`) so no dead-socket references
   * survive into a reconnection attempt. The active client's socket is
   * also closed; by the time this fires `handleConductorCrash` has
   * already nulled the active reference, so the close is a defensive
   * no-op in the common case.
   */
  clearAllSessions() {
    console.info("[SessionManager] Clearing all cached sessions");
    this._closeAllSockets();
    this.clients.clear();
    this.stores.clear();
    this.histories.clear();
  }

  /** Close every cached socket plus the active client's socket. */
  private _closeAllSockets() {
    for (const cached of this.clients.values()) {
      closeAppSocket(cached.client);
    }
    closeAppSocket(connectionService.client);
  }

  private persistState(appId: string) {
    localStorage.setItem(ACTIVE_APP_KEY, appId);
    localStorage.setItem(VIEW_MODE_KEY, `app:${appId}`);
  }
}

export const sessionManager = new SessionManagerService();
