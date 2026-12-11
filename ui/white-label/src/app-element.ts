import { AppClient, decodeHashFromBase64, encodeHashToBase64, HoloHash } from "@holochain/client";
import { invoke } from "@tauri-apps/api/core";
import { LitElement, css, html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { SignalWatcher } from "@tnesh-stack/signals";
import "./components/admin/admin-view";
import "./components/dev/dev-view";
import "./components/connection-status";
import "./components/ledger-status";
import "./components/navigation-bar";
import "./components/contacts/all-contacts";
import "./components/settings-dialog";
import "./components/agent-key-backup-modal";
import { backupPrompt } from "./services/backup-prompt-service";
import "./components/migration/migration-wizard";
import "./components/migration/update-banner";
import "./components/migration/update-modal";
// Universal Web Component will be imported dynamically
// import './components/settings-view';
import "./components/transactions/transactions-view";
import "./components/agent-dropdown";
import "./components/transactions/history-view";
import "./components/runtime/loading-spinner";
import "./components/runtime/runtime-boot-view";
import "./components/runtime/network-stats-bar";
import "./components/runtime/connection-error-overlay";
import "./components/network/network-dashboard";
import "./components/transactions/modals/transfer-credits";
import "./components/transactions/modals/propose-transfer";
import { appRender, setupRoutes } from "./router.js";
import { UiMode, showDeveloperFeatures, showPrototypeFeatures } from "./services/ui-mode";
import { devFeaturesEnabled } from "./services/dev-features";
import {
  DnaInfo,
  dnaService,
  transactionService,
  agreementService,
  globalDefinitionService,
  bootService,
  tauriBridgeService,
} from "./services";
import { agentSettingsDB } from "./services/db/agent-settings-db";
import type { OpenContactsModalDetail } from "./types/contacts";
import { UnytStore } from "./services/client/signal-store/store";
import { connectionService } from "./services/client/connection-service";
import { networkManager } from "./services/client/network-manager";
import { currentNetwork } from "./services/client/current-value-network";
import { migrationModeService } from "./services/migration-mode-service";
import {
  migrationUpdateService,
  type UpdateCheckOutcome,
} from "./services/migration-update-service";
import { markMigrated, driveRestoreInit } from "./services/migration-open-service";
import { getMigrationReadiness } from "./services/migration-readiness";
import { sessionManager } from "./services/client/session-manager";
import { deepLinkService } from "./services/deep-link-service";
import { sharedVars } from "./styles/global-vars";
import { customVars } from "./styles/custom-vars";
import { sharedStyles } from "./styles/global-css";
import { customStyles } from "./styles/custom-css";
import { Transaction } from "./types/transactions";
import { refreshAllForLocale } from "./copy/locale-refresh";
import { getCopy } from "./copy/copy";
import { isWeaveContext, WAL } from "@theweave/api";
import { IS_CIRCULO_RELEASE, INIT_MESSAGES, isTauriContext } from "./utils/conts";
import { showToast } from "./utils/toast";
import { invalidateCheckNetworkSyncCache } from "./utils/network_status";
import { BACKEND_COMMANDS, RUNTIME_STATUS, isAccountStatus } from "./types/runtime";
import { resolveRenderView } from "./services/client/render-state";
import { syncStateService, type SyncPhase } from "./services/client/sync-state-service";
import { shouldRetrySessionRestoreAfterEmptyApps } from "./services/client/session-restore-retry";
import "./components/date-display";
import "./components/prototype/global-init-wizard";
import type { RouteAccess, RouteToEventDetail } from "./router.js";
import { sendTo } from "./router.js";
import { NetworkAgent } from "./components/network-graph";
import { contactsDB } from "./services/db/contacts-db";
import { voucherDB } from "./services/db/voucher-db";
import { fireAndForget } from "./utils/fire-and-forget";

// Restore-flow notice copy (one home — used by the finishing toast + the two
// outcome notices): balance-safe reassurance for the too-early wait, actionable
// guidance for a genuine failure.
const RESTORE_FINISHING_MSG =
  "Finishing your account restore, waiting for the new network to catch up. Your balance is safe on the old network.";
const RESTORE_TIMED_OUT_MSG =
  "Still finishing your account restore. The new network is catching up. Your balance is safe on the old network and will appear here once setup completes. If it doesn't, rejoin with the same invite to retry.";
const RESTORE_FAILED_MSG =
  "Couldn't finish restoring your account. Your balance is safe on the old network. Rejoin with the same invite to retry the restore.";

/**
 * Whether the progenitor's global-init wizard should AUTO-open.
 *
 * The wizard is only ever for the agent responsible for CREATING the definition, and
 * their question — "have I created it?" — is answered by their own store, not by the
 * network: `hasLocalGlobalDefinition === false` is a definitive no, because an agent's
 * own authored entries are always local to it. A network read cannot answer it, since
 * an absent definition and one that simply hasn't arrived read identically — which is
 * precisely how the wizard used to flash at a returning progenitor mid-sync. The
 * tri-state matters: `undefined` means the read hasn't answered, and an unanswered read
 * must not open the wizard.
 *
 * `!hasGlobalDefinition` (the network read) is kept as a cheap suppressor once the
 * definition HAS arrived — not as a guard against a joiner. Be clear about what it does
 * not do: on a network that designates no progenitor, every agent is flagged progenitor
 * (boot-service's detectProgenitorStatus, mirroring the DNA, which likewise lets anyone
 * write the definition when none is designated), so a plain joiner reaches this gate with
 * an empty local store — and "connected with no definition yet" is exactly their normal
 * pre-gossip state, in the only window this gate is evaluated in (`!appReady`). So a
 * joiner of such a network CAN still be offered the wizard. Closing that needs
 * progenitor-ness to be a fact rather than a default; it is tracked, not solved here.
 *
 * Restricted to a healthy in-progress boot (`!appReady && !bootErrored`) so it never
 * opens over an errored boot screen. Auto-opens at most once per session
 * (`wizardAutoOpened`, which the open sets and nothing resets), so a dismissal stays
 * dismissed for the rest of the session and a mid-session reconnect can't re-trigger it.
 * The next launch offers it again while the network still has no definition.
 */
export function shouldAutoOpenGlobalWizard(args: {
  isProgenitor: boolean;
  appReady: boolean;
  bootErrored: boolean;
  wizardAutoOpened: boolean;
  syncPhase: SyncPhase;
  hasGlobalDefinition: boolean;
  hasLocalGlobalDefinition: boolean | undefined;
}): boolean {
  const {
    isProgenitor,
    appReady,
    bootErrored,
    wizardAutoOpened,
    syncPhase,
    hasGlobalDefinition,
    hasLocalGlobalDefinition,
  } = args;
  // No `!wizardOpen` guard: openGlobalWizard is the sole opener and sets wizardAutoOpened,
  // so `!wizardAutoOpened` already implies the wizard isn't open.
  return (
    isProgenitor &&
    !appReady &&
    !bootErrored &&
    !wizardAutoOpened &&
    hasLocalGlobalDefinition === false &&
    syncPhase === "connected" &&
    !hasGlobalDefinition
  );
}

/**
 * Which network Start-migration should enter when it is pressed on the app-less dashboard, where
 * there is no conductor connection to run the readiness check against. The close ceremony walks
 * every network once it is running, so any enabled one is a valid way in: prefer the session's
 * last active network (the user's own last choice), else the first enabled one. `null` when no
 * network is enabled — there is nothing to migrate.
 */
export function pickMigrationEntryApp(
  networks: Array<{ installedAppId: string; enabled: boolean }>,
  currentAppId: string
): string | null {
  const enabled = networks.filter(n => n.enabled);
  const active = enabled.find(n => n.installedAppId === currentAppId);
  return (active ?? enabled[0])?.installedAppId ?? null;
}

/**
 * Whether the auto-opened global-init wizard should auto-close: it is still showing
 * (`autoOpenedShowing`, set at the auto-open site and cleared on every close) and a
 * global definition now exists on any network, so boot can proceed.
 */
export function shouldAutoCloseGlobalWizard(args: {
  autoOpenedShowing: boolean;
  hasGlobalDefinition: boolean;
}): boolean {
  const { autoOpenedShowing, hasGlobalDefinition } = args;
  return autoOpenedShowing && hasGlobalDefinition;
}

function restoredRoute(): string {
  const route = localStorage.getItem("unyt-current-route");
  return route && (route !== "prototype" || devFeaturesEnabled()) ? route : "transactions";
}

@customElement("app-root")
export class AppRoot extends SignalWatcher(LitElement) {
  @state() currentRoute = restoredRoute();
  @state() routeParams: Record<string, any> = JSON.parse(
    localStorage.getItem("unyt-route-params") || "{}"
  );
  /** Access class of the current route, persisted alongside it. `handleRouteTo()` skips the
   *  access guard until settings load, and a restored route never re-dispatches — so the
   *  `updated()` backstop needs the route's ACCESS (not just its key) to re-gate an
   *  admin/dev route once `uiMode` is known: `/admin/:tab` and `/admin/new-lane` carry
   *  access "admin" while bare `/admin` (Networks) is public under the same route key. */
  @state() currentRouteAccess: RouteAccess =
    (localStorage.getItem("unyt-current-route-access") as RouteAccess) || "public";
  @state() private isSidebarOpen = true;
  // Boot-resolved agent key lifted from the onboarding network-dashboard (which has no client yet)
  // so the dashboard header (navigation-bar) renders the identicon in its own slot.
  @state() private _onboardingAgentKey = "";
  @state() isSettingsOpen = false;
  @state() isContactsOpen = false;
  @state() isContactFormOpen = false;
  @state() forceContactFormView = false;
  @state() prefillContactChain: string | undefined = undefined;
  @state() editingContactPubkey: string | undefined = undefined;

  get settings() {
    const settingsResponse = this.connectionUnytStore?.agentSettings.get();
    return settingsResponse?.status === "completed" ? settingsResponse.value?.[0] : null;
  }

  /** True once the agentSettings signal has actually resolved. While this is `false`, `uiMode`
   *  falls back to `UiMode.Basic`, which would falsely deny `dev`/`admin` route access on a
   *  page reload (settings load asynchronously, but route handlers run synchronously). */
  private get _settingsLoaded(): boolean {
    return this.connectionUnytStore?.agentSettings.get()?.status === "completed";
  }

  get uiMode(): UiMode {
    return this.settings?.uiMode ?? UiMode.Basic;
  }

  get isAdmin() {
    return showDeveloperFeatures(this.uiMode);
  }

  get isDev() {
    return showDeveloperFeatures(this.uiMode);
  }

  get showPrototypeTab() {
    return showPrototypeFeatures(this.uiMode);
  }

  get showZomeCalls() {
    return this.settings?.showZomeCallQueues ?? false;
  }

  @state() private zomeCallPosition = { x: 16, y: 60 }; // right: 16px, bottom: 60px converted to positioning
  @state() private zomeCallSize = { width: 500, height: 400 };
  @state() private isDragging = false;
  @state() private dragOffset = { x: 0, y: 0 };
  @state() private dnaInfo: DnaInfo = {
    version: "0.0.0",
    dnaHash: "unknown dna",
    fullDnaHash: null,
    appName: "Unyt",
  };
  @state() private _isMobile: boolean = window.innerWidth <= 425;
  @state() private _isTablet: boolean = window.innerWidth <= 1024 && window.innerWidth > 425;
  @state() private showNavigation = true;
  @state() private _focusTransaction: Transaction | null = null;
  @state() private _focusAgreement: any | null = null;
  @state() private isWizardOpen = false;
  @state() private isNetworkGraphOpen = false;
  @state() private networkGraphData: any = null;
  @state() private _showConnectionError = false;
  /** The close ceremony runs as a modal over the home dashboard (W2–W6). */
  @state() private _migrationWizardOpen = false;
  /** The unified update / migration modal — opened by the header check-updates button (with a
   * fresh check) and by the migration banner (from cached state). */
  @state() private _updateModalOpen = false;
  @state() private _updateModalChecking = false;
  @state() private _updateModalOutcome: UpdateCheckOutcome | null = null;
  /** When Start-migration is blocked, which block view the modal shows: "open-app" (on the app-less
   * dashboard — enter a network first), "unresolved" (real pending items — wait / contact the other
   * agents) or "clear-watch" (only completed watch items — safe to clear). "" = not blocked. */
  @state() private _updateModalBlockReason: "" | "open-app" | "unresolved" | "clear-watch" = "";
  /** Floor for the download-button "searching" state so a ~30ms router answer still reads as
   * deliberate work. Only the fresh-check path honours it; the banner→cache path stays instant.
   * A field (not a const) so tests can zero it out. */
  private _updateCheckMinSearchMs = 2000;
  /** A readiness check is running for Start-migration — a second click is ignored while it is. */
  private _startMigrationInFlight = false;
  private _sessionRestoreTriggered = false;
  /** Latches once the app has fully booted; a later socket drop then keeps the
   * shell instead of tearing it down to the boot screen (bug 5). */
  private _everReady = false;
  private _unlistenConductorDisconnected?: () => void;
  private _unlistenConductorHealth?: () => void;

  get isProgenitor() {
    return this.boot?.isProgenitor;
  }

  get _activeNetworkDisplayName(): string {
    return currentNetwork()?.displayName || "";
  }

  /** Set once the global-init wizard has auto-opened this session and never reset, so the
   *  auto-open fires at most once and a dismissal stays dismissed. See
   *  shouldAutoOpenGlobalWizard. */
  private _wizardAutoOpened = false;
  /** True while the auto-opened wizard is showing, cleared on any close. See
   *  shouldAutoCloseGlobalWizard. */
  private _autoOpenedWizardShowing = false;

  // Store bound event handler for proper cleanup
  private boundHandleRouteTo = (e: Event) => {
    const detail = (e as CustomEvent<RouteToEventDetail>).detail;
    this.handleRouteTo(detail);
  };

  // Helper getters
  get tauriBridgeState() {
    return tauriBridgeService.state.get();
  }

  get backendReady() {
    return this.tauriBridgeState.backendReady;
  }

  get currentStatus() {
    return this.tauriBridgeState.status;
  }

  get connectionClient(): AppClient | null {
    return connectionService.client;
  }

  get connectionUnytStore(): UnytStore | null {
    return connectionService.unytStore || null;
  }

  get boot() {
    return this.connectionUnytStore?.boot.get();
  }

  constructor() {
    super();
    this.addEventListener("close-sidebar", () => {
      this.isSidebarOpen = false;
    });
  }

  private _boundConnectionFailed = () => {
    this._showConnectionError = true;
  };

  // Clears the error overlay when the connection (re)establishes. The Tauri
  // shell also clears it on its conductor-health "recovered" event, but that
  // never fires in web/standalone mode — this restore event covers every mode.
  private _boundConnectionRestored = () => {
    this._showConnectionError = false;
  };

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("unyt-route-to", this.boundHandleRouteTo);
    window.addEventListener("resize", this._handleResize);
    window.addEventListener("holochain-connection-failed", this._boundConnectionFailed);
    window.addEventListener("holochain-connection-restored", this._boundConnectionRestored);
    // Host-level (not per-element): the check-updates button and the migration banner each render
    // on several shell branches, and both events are composed+bubbling, so one listener on the host
    // catches them from whichever branch is live.
    this.addEventListener("open-update-check", this._boundOpenUpdateCheck);
    this.addEventListener("open-update-modal", this._boundOpenUpdateModalFromCache);

    if (isTauriContext()) {
      import("@tauri-apps/api/event").then(({ listen }) => {
        listen("runtime://conductor-disconnected", () => {
          this._sessionRestoreTriggered = false;
        }).then(unlisten => (this._unlistenConductorDisconnected = unlisten));

        listen<string>("runtime://conductor-health", event => {
          if (event.payload === "recovered") {
            this._showConnectionError = false;
          }
        }).then(unlisten => (this._unlistenConductorHealth = unlisten));
      });
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("unyt-route-to", this.boundHandleRouteTo);
    window.removeEventListener("resize", this._handleResize);
    window.removeEventListener("holochain-connection-failed", this._boundConnectionFailed);
    window.removeEventListener("holochain-connection-restored", this._boundConnectionRestored);
    this.removeEventListener("open-update-check", this._boundOpenUpdateCheck);
    this.removeEventListener("open-update-modal", this._boundOpenUpdateModalFromCache);
    this._unlistenConductorDisconnected?.();
    this._unlistenConductorHealth?.();
    migrationUpdateService.stop();
  }

  private _handleResize = () => {
    this._isMobile = window.innerWidth <= 425;
    this._isTablet = window.innerWidth <= 1024 && window.innerWidth > 425;
  };

  protected override firstUpdated() {
    this._reportUiReady();
    this._firstUpdated();
  }

  /**
   * Tell the backend this view is on screen. It shows the main window, which is built hidden
   * so the splash covers the bundle load, and closes the splash; it also logs the line the
   * release install-smoke test greps, since every other readiness signal is emitted from Rust
   * during boot and still passes when WebKit never loads its injected bundle. Removing this
   * call leaves every launch waiting out the backend's ten second fallback.
   *
   * Fire-and-forget by contract: the caller never awaits it and it never rejects, so an IPC
   * that fails (or a binary without the command) can neither stall boot nor surface an error.
   */
  private async _reportUiReady() {
    if (!isTauriContext()) return;
    try {
      await invoke(BACKEND_COMMANDS.UI_READY);
    } catch (e) {
      console.warn("AppRoot: ui_ready breadcrumb failed:", e);
    }
  }

  protected override updated(changedProperties: Map<string, any>) {
    super.updated(changedProperties);
    if (changedProperties.has("currentRoute")) {
      localStorage.setItem("unyt-current-route", this.currentRoute);
    }
    if (changedProperties.has("routeParams")) {
      localStorage.setItem("unyt-route-params", JSON.stringify(this.routeParams));
    }
    if (changedProperties.has("currentRouteAccess")) {
      localStorage.setItem("unyt-current-route-access", this.currentRouteAccess);
    }

    // Re-evaluate the active route once settings actually finish loading. If a Basic user
    // landed on an access-gated route during the initial boot (the access guard is skipped
    // while settings are unknown — a deep link/refresh of `/admin/:tab` or `/admin/new-lane`
    // dispatches access "admin" before uiMode resolves) or restored one from a previous
    // session, redirect them away now that the mode is known. Gating keys off the route's
    // stored ACCESS, not its key: bare `/admin` (the Networks view) dispatches access
    // "public" and stays reachable in every mode; the `dev` key check also covers legacy
    // persisted state from before the access was stored.
    if (this._settingsLoaded && !showDeveloperFeatures(this.uiMode)) {
      if (this.currentRoute === "dev" || this.currentRouteAccess !== "public") {
        sendTo(
          "/",
          this.currentRouteAccess === "admin" ? "Admin access required" : "Dev access required"
        );
      }
    }

    this._checkBackupAtStart();

    // Auto-open the progenitor's global-init wizard once this agent's OWN store confirms
    // it has no global definition to create (see shouldAutoOpenGlobalWizard), and once the
    // backup prompt no longer holds it.
    const sync = syncStateService.state.get();
    if (
      !backupPrompt.holdsWizard.get() &&
      shouldAutoOpenGlobalWizard({
        isProgenitor: !!this.isProgenitor,
        appReady: !!this.boot?.appReady,
        bootErrored: this.boot?.status.status === RUNTIME_STATUS.ERROR,
        wizardAutoOpened: this._wizardAutoOpened,
        syncPhase: sync.phase,
        hasGlobalDefinition: !!sync.globalDefinition,
        hasLocalGlobalDefinition: this.boot?.hasLocalGlobalDefinition,
      })
    ) {
      this._autoOpenedWizardShowing = true;
      this.openGlobalWizard();
    }
    // Auto-close the auto-opened wizard once a definition appears (created via the wizard,
    // or fetched for a returning progenitor) so boot can complete — see
    // shouldAutoCloseGlobalWizard.
    if (
      shouldAutoCloseGlobalWizard({
        autoOpenedShowing: this._autoOpenedWizardShowing,
        hasGlobalDefinition: !!sync.globalDefinition,
      })
    ) {
      this.handleWizardClose();
    }
  }

  /** The backend publishes `Ready` or `NetworkSetupRequired` only after the old-copy check
   * passes. */
  private _checkBackupAtStart() {
    const status = tauriBridgeService.state.get().status?.status;
    if (
      !networkManager.networksKnown ||
      (status !== RUNTIME_STATUS.READY && status !== RUNTIME_STATUS.NETWORK_SETUP_REQUIRED)
    ) {
      return;
    }
    fireAndForget(
      backupPrompt.checkAtStart(networkManager.networks.get().length > 0),
      "AppRoot backup prompt at start"
    );
  }

  async loadDnaInfo() {
    try {
      this.dnaInfo = await dnaService.getDnaInfo();
      // Now that we have a connected DNA hash, begin migration update-detection.
      // Idempotent + re-targets the current cell on app switch.
      if (this.dnaInfo.fullDnaHash) {
        migrationUpdateService.start();
        // Migration-mode lock: arm the zome-call chokepoint, then probe the
        // newly active app's chain — each app switch reconciles one more
        // network against chain truth (closed chains re-lock a wiped cache).
        migrationModeService.installChokepointGate();
        void migrationModeService.deriveOnBoot().then(() => this._maybeResumeMigration());
      }
    } catch (error) {
      console.error("AppRoot: Error getting DNA info:", error);
    }
  }

  private async _triggerSessionRestore() {
    if (this._sessionRestoreTriggered) return;
    this._sessionRestoreTriggered = true;
    console.info("[AppRoot] Triggering session restore via SessionManager");
    try {
      // A Tauri command, so it lists in an app-less window too.
      await networkManager.refreshNetworks();
      // The backup check at start waits for a known list, so a failed read is asked again.
      fireAndForget(networkManager.whenNetworksKnown(), "AppRoot network list at start");
      await sessionManager.restoreFromRefresh([]);
      if (sessionManager.mode.get() === "app") {
        await this.loadDnaInfo();
      }
    } catch (e) {
      console.error("[AppRoot] Session restore failed:", e);
    }
  }

  private async _firstUpdated() {
    try {
      // Defer route setup to avoid collision with the first update cycle
      await Promise.resolve();
      setupRoutes();

      fireAndForget(deepLinkService.start(), "deep-link-service-start");

      if (isWeaveContext()) {
        this._isMobile = false;
      }

      // Initial boot check
      if (!isTauriContext()) {
        // In Web/Weave, we go straight to app initialization
        // Try to get port from query string (common in dev environments like hc-spin)
        const urlParams = new URLSearchParams(window.location.search);
        const appPortStr = urlParams.get("app_port") || urlParams.get("appPort");
        const appPort = appPortStr ? parseInt(appPortStr) : undefined;

        if (appPort && !isNaN(appPort)) {
          console.debug(
            "AppRoot: Initializing app in standalone context and detected conductor app port:",
            appPort
          );
          await bootService.initializeApp(appPort);
        } else {
          console.debug(
            "AppRoot: Initializing app in standalone context and no app port is detected, using default."
          );
          await bootService.initializeApp();
        }
        await this.loadDnaInfo();
        await networkManager.refreshNetworks(connectionService.client);

        if (!this.currentRoute || this.currentRoute === "apps") {
          this.currentRoute = "transactions";
          this.currentRouteAccess = "public";
          sendTo("/transactions");
        }
      }
    } catch (e) {
      console.error("AppRoot: Error in firstUpdated:", e);
    }
  }

  private openGlobalWizard() {
    this.isWizardOpen = true;
    // Consumes the one-shot auto-open, so the wizard never auto-pops again once the user
    // has seen it this session.
    this._wizardAutoOpened = true;
    bootService.setWizardOpen(true);
  }

  private handleWizardClose() {
    this.isWizardOpen = false;
    this._autoOpenedWizardShowing = false;
    bootService.setWizardOpen(false);
  }

  private _handleRetryPreload() {
    this.connectionUnytStore?.retryPreload();
  }

  /**
   * Handle wizard submission from the global initialization wizard.
   * Note: The wizard component only dispatches a 'submit' event with the payload.
   * The parent component (app-element) is responsible for making the actual zome call.
   * This pattern allows the wizard to be reused in different contexts (prototype tab, loading page, etc.)
   */
  private async handleWizardSubmit(e: CustomEvent) {
    try {
      const payload = e.detail;

      // Use the global definition service for consistency
      await globalDefinitionService.initializeGlobalDefinition(
        payload.global_definition,
        payload.new_unit_definitions,
        payload.migration
      );

      // The definition is on this agent's chain the moment the write returns, so record
      // that FIRST — before the network read-back below, which is exactly the call that
      // fails on the flaky-network case this whole gate exists for. Sequencing it after
      // would skip it precisely when it matters and leave the gate believing the
      // progenitor still has no definition.
      await bootService.refreshLocalGlobalDefinition();

      // Force a read-back to ensure it's in the local cache and published to DHT
      console.debug("AppRoot: Forcing global definition read-back...");
      await globalDefinitionService.getCurrentGlobalDefinition();
      invalidateCheckNetworkSyncCache();

      // Re-check app status after successful submission
      // Note: We don't call `checkAppStatusUntilReady` here because
      // the original loop is still running and will resume once that `isWizardOpen`
      // shows as false (ie: now). Same teardown as a dismiss.
      this.handleWizardClose();

      // Notify wizard submission is complete
      const wizard = e.target as any;
      if (wizard && typeof wizard.setSubmittingComplete === "function") {
        wizard.setSubmittingComplete();
      }
    } catch (error: any) {
      console.error("Error submitting global definition:", error);
      alert(`Initialization failed: ${error.message || error}`);
      const wizard = e.target as any;
      if (wizard && typeof wizard.setSubmittingComplete === "function") {
        wizard.setSubmittingComplete();
      }
    }
  }

  private renderGlobalWizard() {
    return html`
      <global-init-wizard
        data-testid="unyt-global-init-wizard"
        ?isOpen=${this.isWizardOpen}
        ?isProgenitorContext=${this.isProgenitor && !this.boot?.appReady}
        @close=${this.handleWizardClose}
        @submit=${this.handleWizardSubmit}
      >
      </global-init-wizard>
    `;
  }

  private toggleSidebar() {
    requestAnimationFrame(() => {
      this.isSidebarOpen = !this.isSidebarOpen;
    });
  }

  private closeSidebar() {
    requestAnimationFrame(() => {
      this.isSidebarOpen = false;
    });
  }

  private _goToHome() {
    sessionManager.goHome();
  }

  private _handleOpenApp(e: CustomEvent<{ installedAppId: string }>) {
    this._openApp(e.detail.installedAppId);
  }

  /** Enter a network: route to its transactions view and switch the session onto it. */
  private _openApp(installedAppId: string) {
    this.currentRoute = "transactions";
    this.currentRouteAccess = "public";
    sendTo("/transactions");

    fireAndForget(
      sessionManager.switchTo(installedAppId).then(async () => {
        await this.loadDnaInfo();
        await networkManager.refreshNetworks();
      }),
      "AppRoot switch app via SessionManager"
    );
  }

  /** W5 crash/restart resume: booting in migration mode with chains still open
   * re-opens the wizard automatically — it re-derives each network's status
   * from the chain and picks up exactly where the user left off. Once per
   * boot; the permanent all-closed state shows the W6b banner instead. */
  private _migrationResumeChecked = false;
  private _maybeResumeMigration() {
    if (this._migrationResumeChecked) return;
    const mode = migrationModeService.state.get();
    // Don't consume the once-per-boot slot before the network list has loaded —
    // the wizard needs an enabled network to resume against; a later probe
    // (next app switch) retries.
    if (!networkManager.networks.get().some(n => n.enabled)) return;
    this._migrationResumeChecked = true;
    if (mode.locked && !mode.allClosed && !this._migrationWizardOpen) {
      this._openMigrationWizard();
    }
  }

  /** Drive a W8 restore's `init` and map the settled outcome. Runs after the boot
   * refreshes (it can wait minutes on a too-early install). The finishing toast is
   * a CALL-LOCAL handle so two concurrent restores never clobber each other's, and
   * on success the chain is re-read so the header/units reflect the migrated state. */
  private async _runRestoreDrive(
    migrationToDnaB64: string,
    migrationFromDnaB64?: string
  ): Promise<void> {
    const toast: { el: (HTMLElement & { hide: () => Promise<void> }) | null } = { el: null };
    const outcome = await driveRestoreInit({
      onWaiting: () => {
        toast.el = this._showRestoreFinishingToast();
      },
    });
    void toast.el?.hide();
    if (outcome === "migrated") {
      markMigrated(migrationToDnaB64);
      await this._carryForward(migrationFromDnaB64, migrationToDnaB64);
      // The chain is now open — reload so the header + units reflect it (the
      // pre-drive refresh ran before the chain opened).
      await networkManager.refreshNetworks();
      await this.loadDnaInfo();
    } else if (outcome === "timed-out") {
      this._showRestoreWaitingNotice();
    } else {
      this._showRestoreFailedNotice();
    }
  }

  /** A migrated network keeps its contacts and its voucher email. A carry that throws, or that
   * declines, leaves the migration standing: what it held stays in the predecessor's partition. */
  private async _carryForward(fromDnaB64: string | undefined, toDnaB64: string) {
    if (!fromDnaB64) {
      // A restore reached without a predecessor is the join flow having lost the router's answer:
      // the migration is sound but this network starts with no contacts, so say which one.
      console.error(
        "[migration] no predecessor named on a migrated join; no contacts carried into",
        toDnaB64
      );
      return;
    }
    try {
      const outcome = await contactsDB.carryForward(fromDnaB64, toDnaB64);
      // `carryForward` has already logged which of its reasons applied.
      if (outcome === "predecessor-unknown") {
        console.error("[migration] no contacts carried from", fromDnaB64, "into", toDnaB64);
      }
    } catch (e) {
      console.error("[migration] carrying the predecessor's contacts forward failed:", e);
    }
    try {
      await voucherDB.carryForward(fromDnaB64, toDnaB64);
    } catch (e) {
      console.error("[migration] carrying the predecessor's voucher email forward failed:", e);
    }
  }

  /** Persistent, non-blocking notice shown WHILE a too-early restore waits for the
   * successor network to catch up (hidden when the drive settles). Deliberately a
   * toast, not a loading-view state: it shows regardless of lifecycle, never
   * mislabels an unrelated network's boot, and never suppresses that view's own
   * recovery affordances. */
  private _showRestoreFinishingToast() {
    return showToast({
      variant: "primary",
      icon: "hourglass-split",
      message: RESTORE_FINISHING_MSG,
    });
  }

  /** The restore's `init` didn't finish within the wait window — the successor
   * network hasn't caught up. Not a failure (balance safe on the old network), so
   * a neutral, reassuring, self-dismissing notice. */
  private _showRestoreWaitingNotice() {
    showToast({
      variant: "primary",
      icon: "hourglass-split",
      message: RESTORE_TIMED_OUT_MSG,
      duration: 12_000,
    });
  }

  /** A genuine, non-timing restore failure (rejected package, invalid successor
   * GD, or the chain reporting not-migrated) — actionable: rejoin to retry. */
  private _showRestoreFailedNotice() {
    showToast({
      variant: "warning",
      icon: "exclamation-triangle",
      message: RESTORE_FAILED_MSG,
      duration: 15_000,
    });
  }

  /** The close wizard runs as a MODAL over the Tauri home dashboard — the
   * user keeps their network cards in view while the ceremony walks each
   * network. The wizard does its own per-network session switching; the
   * `_migrationWizardOpen` flag pins the shell to the dashboard branch while
   * those switches flip the session mode underneath. */
  private _openMigrationWizard() {
    sessionManager.goHome();
    this._migrationWizardOpen = true;
  }

  private _closeMigrationWizard() {
    this._migrationWizardOpen = false;
    // A mid-ceremony switch may have left the session in app mode on a closed
    // network — land back on the dashboard.
    sessionManager.goHome();
  }

  private _boundOpenUpdateCheck = () => void this._openUpdateModalWithCheck();
  private _boundOpenUpdateModalFromCache = () => this._openUpdateModalFromCache();

  /** Header check-updates button: open the modal and run a FRESH check. The modal shows the
   * checking spinner (driven by `_updateModalChecking`) then the result; `_updateModalOutcome`
   * carries the outcome so the modal can distinguish up-to-date from unreachable. Guarded so a
   * rapid second click doesn't start a concurrent check. */
  private async _openUpdateModalWithCheck() {
    if (this._updateModalChecking) return;
    this._updateModalOpen = true;
    this._updateModalBlockReason = "";
    this._updateModalChecking = true;
    let outcome: UpdateCheckOutcome = "unreachable";
    try {
      // Hold the "searching" state for at least the floor even when the router answers fast, so
      // the check reads as deliberate work rather than a flicker.
      const [result] = await Promise.all([
        migrationUpdateService.runCheck(),
        new Promise(resolve => setTimeout(resolve, this._updateCheckMinSearchMs)),
      ]);
      outcome = result;
    } catch (err) {
      console.warn("Manual update check failed:", err);
      outcome = "unreachable";
    } finally {
      this._updateModalChecking = false;
      this._updateModalOutcome = outcome;
    }
  }

  /** Migration banner: open the modal from the ALREADY-CACHED detection state — NO re-check. The
   * banner only shows under the all-networks `show` gate, so cached `pending` is non-empty and the
   * modal renders the migration view. Clearing `outcome` keeps a stale prior manual-check result
   * from leaking in. The undismissable banner remains — the modal is only a detail surface. */
  private _openUpdateModalFromCache() {
    this._updateModalChecking = false;
    this._updateModalOutcome = null;
    this._updateModalBlockReason = "";
    this._updateModalOpen = true;
  }

  private _closeUpdateModal() {
    this._updateModalOpen = false;
    this._updateModalBlockReason = "";
  }

  /** The modal's "Start migration" — the forward-only funnel where banner→modal→Start converge
   * before the wizard. Gate here (NOT in `_openMigrationWizard`, which the crash-resume path also
   * calls and MUST proceed regardless): migration may be started only from INSIDE a network, and
   * only when nothing needs the user's attention. A non-"ready" status keeps the modal open on the
   * matching block view — "open-app" (on the dashboard), "unresolved" (real pending items) or
   * "clear-watch" (only completed watch items). The undismissable banner keeps the migration
   * requirement either way.
   *
   * The banner (and so this modal) also shows on the home dashboard, where the window is bound to
   * no network and there is no conductor connection: the readiness check resolves every watched
   * transaction through a zome call that can never dispatch there, so it hangs until the queue's
   * stall timeout and Start-migration looks dead. Route the user into a network instead, so the
   * check has a conductor to run against. (Only the CHECK needs to be inside a network — the
   * ceremony itself still runs as a modal over the dashboard, which `_openMigrationWizard` returns
   * to.) */
  private async _startMigrationFromModal() {
    if (sessionManager.mode.get() !== "app") {
      this._updateModalBlockReason = "open-app";
      return;
    }
    // The check is a round of zome calls; a second click while it runs would stack another round
    // onto the same queue (mirrors the check-updates button's `_updateModalChecking` guard).
    if (this._startMigrationInFlight) return;
    this._startMigrationInFlight = true;
    let status: "ready" | "unresolved" | "clear-watch";
    try {
      status = (await getMigrationReadiness()).status;
    } catch (err) {
      // Couldn't determine readiness (e.g. the watch-list DB read failed) — conservatively do NOT
      // start migrating on an indeterminate check; stay on the migration view so the user can retry.
      console.warn("Migration readiness check failed:", err);
      return;
    } finally {
      this._startMigrationInFlight = false;
    }
    if (status !== "ready") {
      this._updateModalBlockReason = status;
      return;
    }
    this._updateModalBlockReason = "";
    this._updateModalOpen = false;
    this._openMigrationWizard();
  }

  /** The "open-app" block view's action: enter a network so the migration can be started from
   * inside it. The ceremony walks every network once running, so any enabled one is a valid way in
   * — prefer the last active. With nothing to enter (no enabled network — nothing to migrate, or
   * the list hasn't loaded) the modal STAYS on this view rather than closing onto a dashboard that
   * would keep demanding a migration the user was given no way to start. */
  private _enterAppForMigration() {
    const target = pickMigrationEntryApp(
      networkManager.networks.get(),
      sessionManager.currentAppId.get()
    );
    if (!target) {
      console.warn("[AppRoot] Start-migration: no enabled network to enter");
      return;
    }
    this._updateModalOpen = false;
    this._updateModalBlockReason = "";
    this._openApp(target);
  }

  /** The migration banner pinned above the navigation bar on every screen: the
   * permanent "migrated" state (W6b) once every network's chain is closed,
   * otherwise the undismissable update prompt when the all-networks detection
   * gate is open. */
  private _renderMigrationBanner() {
    const migrationUpdate = migrationUpdateService.state.get();
    const migrationMode = migrationModeService.state.get();
    const releaseUrl = migrationUpdate.pending[0]?.target.release_url;
    if (migrationMode.allClosed) {
      return html`
        <migration-update-banner
          variant="migrated"
          .appName=${this.dnaInfo.appName}
          .releaseUrl=${releaseUrl}
        ></migration-update-banner>
      `;
    }
    if (!migrationUpdate.show) return "";
    // `open-update-modal` is caught by the host-level listener (see connectedCallback), same as the
    // navbar's `open-update-check` — the banner renders in more than one shell branch.
    return html`
      <migration-update-banner
        .count=${migrationUpdate.pending.length}
        .appName=${this.dnaInfo.appName}
        .releaseUrl=${releaseUrl}
      ></migration-update-banner>
    `;
  }

  private _handleNetworkCreated(e: CustomEvent) {
    const detail = e.detail as
      | {
          installed_app_id?: string;
          port?: number;
          token?: number[];
          migrationToDnaB64?: string;
          migrationFromDnaB64?: string;
        }
      | undefined;
    console.info("[AppRoot] _handleNetworkCreated:", detail?.installed_app_id);
    fireAndForget(backupPrompt.check(), "AppRoot backup prompt after an install");

    if (detail?.installed_app_id && detail.port != null && detail.token) {
      this._sessionRestoreTriggered = true;
      tauriBridgeService.handleBackendReady(detail.port);

      this.currentRoute = "transactions";
      this.currentRouteAccess = "public";
      sendTo("/transactions");

      fireAndForget(
        sessionManager
          .handleNetworkCreated({
            installed_app_id: detail.installed_app_id,
            port: detail.port,
            token: detail.token,
          })
          .then(async () => {
            // Refresh the network list + DNA info promptly: the restore drive below
            // can wait minutes on a too-early install and must not defer these, or
            // the shell renders stale DNA info for the whole wait.
            await networkManager.refreshNetworks();
            await this.loadDnaInfo();
            // Restore path (W8): the fetched close package rode the install as the
            // alliance role's init_properties, so the DNA's `init` opens the
            // migrated chain on the first zome call. Drive that call and map the
            // settled outcome — a too-early install self-heals (finishing toast +
            // retry), a genuine failure gets an actionable notice, and only a
            // confirmed migrated chain is cached (never a silent false success).
            if (detail.migrationToDnaB64) {
              await this._runRestoreDrive(detail.migrationToDnaB64, detail.migrationFromDnaB64);
            }
          }),
        "AppRoot init after network created"
      );
    } else {
      console.info("[AppRoot] _handleNetworkCreated: No credentials, refreshing networks only");
      fireAndForget(networkManager.refreshNetworks(), "AppRoot refresh after network create/join");
    }
  }

  private openSettings() {
    this.isSettingsOpen = true;
    // this.isSidebarOpen = false;
  }

  private handleSettingsClose() {
    this.isSettingsOpen = false;
  }

  private handleRouteTo(detail: RouteToEventDetail) {
    const { routeKey, access, context, extraRouteParams } = detail;
    console.debug("AppRoot: handleRouteTo:", routeKey, access);

    const routeParams = {
      ...(context.params || {}),
      ...(extraRouteParams || {}),
    };

    // Check access permissions. Skip while agent settings are still loading — otherwise a
    // page refresh on `/dev` (or `/admin`) hits the synchronous route handler before the
    // signal-backed `uiMode` resolves, defaults to `Basic`, and falsely redirects the user
    // to `/transactions`. Once settings resolve, navigation triggered by the user goes
    // through here again with the correct mode.
    if (this._settingsLoaded) {
      if (access === "admin" && !showDeveloperFeatures(this.uiMode)) {
        sendTo("/", "Admin access required");
        return;
      }

      if (access === "dev" && !showDeveloperFeatures(this.uiMode)) {
        sendTo("/", "Dev access required");
        return;
      }
    }

    // Update state
    this.routeParams = routeParams;
    this.currentRoute = routeKey;
    this.currentRouteAccess = access;

    // Apps route = home dashboard view (Tauri only).
    // In standalone mode, redirect to transactions instead of the dashboard.
    if (routeKey === "apps") {
      if (!isTauriContext()) {
        this.currentRoute = "transactions";
        sendTo("/transactions");
        return;
      }
      this._goToHome();
    }

    // Scroll to top: .main-content scrolls, or #main-and-sidebar on a route that scrolls as one
    // page, never window.
    window.scrollTo({ top: 0 });
    this.updateComplete.then(() => {
      this.shadowRoot?.querySelector(".main-content")?.scrollTo({ top: 0 });
      this.shadowRoot?.querySelector("#main-and-sidebar")?.scrollTo({ top: 0 });
    });
  }

  private openContacts() {
    // this.isSidebarOpen = false;
    this.isContactFormOpen = false;
    this.isContactsOpen = true;
  }

  private openContactForm() {
    this.isContactsOpen = false;
    this.isContactFormOpen = true;
  }

  private handleContactsClose() {
    this.isContactsOpen = false;
  }

  // Drag and drop handlers for zome call lists container
  private startDrag = (e: MouseEvent) => {
    const path = e.composedPath();
    const isSwitch = path.some(el => (el as HTMLElement).tagName === "SL-SWITCH");
    if (isSwitch) return;

    const isHeader = path.some(el => (el as HTMLElement).classList?.contains("card-header"));
    if (!isHeader) return;

    this.isDragging = true;
    const container = e.currentTarget as HTMLElement;
    const rect = container.getBoundingClientRect();
    this.zomeCallSize = { width: rect.width, height: rect.height };
    this.dragOffset = {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };

    document.addEventListener("mousemove", this.onDrag);
    document.addEventListener("mouseup", this.stopDrag);
    e.preventDefault();
  };

  private onDrag = (e: MouseEvent) => {
    if (!this.isDragging) return;

    this.zomeCallPosition = {
      x: e.clientX - this.dragOffset.x,
      y: e.clientY - this.dragOffset.y,
    };
  };

  private stopDrag = () => {
    this.isDragging = false;
    document.removeEventListener("mousemove", this.onDrag);
    document.removeEventListener("mouseup", this.stopDrag);
  };

  static override styles = [
    sharedVars,
    sharedStyles,
    css`
      .navbar {
        display: grid;
        grid-template-columns: 1fr auto 1fr;
        width: 100%;
        align-items: center;
        margin: 0;
        padding: 0 1em;
      }

      .left-section {
        display: flex;
        align-items: center;
        grid-column: 1;
      }

      .right-section {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 16px;
        grid-column: 3;
        margin-right: 2em;
      }

      #unyt-logo {
        font-size: 44px;
        position: relative;
        bottom: 0px;
        margin-right: 137px;
        cursor: pointer;
      }

      #circulo-logo {
        font-size: 60px;
        width: 125px; /* Override the width to make it visually larger */
        height: 50px; /* Set height to match the unyt logo visual size */
        position: relative;
        bottom: -3px;
        left: 5px;
        margin-right: 137px;
        cursor: pointer;
      }

      #main-and-sidebar {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        width: 100%;
        margin: 0 auto;
        padding: 0 24px;
        padding-bottom: var(--app-footer-reserve);
        box-sizing: border-box;
        flex: 1;
        min-height: 0;
      }

      .container {
        /* Fixed footer does not consume flex space; reserve its height so content borders stay visible */
        --app-footer-reserve: calc(56px + env(safe-area-inset-bottom, 0px));
        display: flex;
        flex-direction: column;
        height: 100vh;
        overflow: hidden;
        background-color: var(--sl-color-neutral-700);
        /* background-size: 50vw auto; */
        background-size: 740px 208px;
        background-position: left 0 bottom -0.8rem;
      }

      .main-content {
        border-radius: 12px;
        overflow: auto;
        position: relative;
        background-color: var(--sl-color-neutral-100);
        color: var(--sl-color-neutral-900);
        flex: 1;
        min-height: 0;
        padding: 0 2px 1.5rem 2px;
        box-sizing: border-box;
      }

      .network-graph-modal-content {
        height: 500px;
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        background: var(--sl-color-neutral-0);
        position: relative;
        margin-top: -2rem;
      }

      sl-dialog.network-graph-dialog::part(panel) {
        max-height: 600px;
        overflow: hidden;
      }

      sl-dialog.network-graph-dialog::part(body) {
        padding: 0;
        overflow: hidden;
      }

      sl-dialog.network-graph-dialog .info-note {
        font-size: var(--sl-font-size-x-small);
        color: var(--sl-color-neutral-600);
        font-weight: var(--sl-font-weight-normal);
        display: inline-flex;
        align-items: center;
        gap: 4px;
        margin-left: 12px;
      }

      sl-dialog.network-graph-dialog .info-note sl-icon {
        font-size: 14px;
      }

      sl-dialog.network-graph-dialog::part(header) {
        color: var(--sl-color-neutral-900);
        font-weight: var(--sl-font-weight-bold);
        background: var(--sl-color-neutral-0);
      }

      sl-dialog.network-graph-dialog::part(title) {
        color: var(--sl-color-neutral-900);
      }

      sl-dialog.network-graph-dialog::part(close-button) {
        color: var(--sl-color-neutral-900);
      }

      .main-content.apps {
        padding-top: 1rem;
      }

      /* Onboarding (no networks): the first-launch card melts into the header/footer — one continuous
         neutral-700 surface with no inset seam. The center panel (network-dashboard's
         .translucent-overlay) is unified to the same token; once networks exist the class drops and the
         grid keeps its light card. */
      .main-content.apps.onboarding {
        background-color: var(--sl-color-neutral-700);
      }

      .main-content.loading {
        padding: 0;
        overflow: hidden;
      }

      .main-content.transactions,
      .main-content.history {
        /* background-size: 12.5vw auto; */
        background-size: 185px 52px;
        background-attachment: scroll;
        background-position: left 0 bottom -0.8rem;
      }

      .main-content.admin,
      .main-content.dev,
      .main-content.prototype,
      .main-content.new-lane {
        background-color: var(--sl-color-neutral-800);
        border: 1px solid #65656f;
        color: var(--sl-color-neutral-0);
      }

      .main-content.admin,
      .main-content.dev,
      .main-content.prototype {
        padding-bottom: 0;
      }

      /* Inner view handles scroll (shell only); keep header/nav visible */
      .main-content.prototype {
        overflow: hidden;
      }

      /* Value Networks scrolls as one page with the balances band, so a definition reads in the
         whole window rather than in the strip the open band leaves. */
      #main-and-sidebar:has(> .main-content.admin) {
        overflow-y: auto;
      }

      .main-content.admin {
        flex: 1 0 auto;
        overflow: visible;
      }

      .main-content.library {
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        color: var(--sl-color-neutral-900);
      }

      .footer {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 14px 32px;
        background: var(--sl-color-neutral-700);
        font-size: 12px;
        position: fixed;
        bottom: 0;
        left: 0;
        right: 0;
        width: 100%;
        height: calc(40px + env(safe-area-inset-bottom, 0px));
        box-sizing: border-box;
        z-index: 1000;
        padding-bottom: calc(14px + env(safe-area-inset-bottom, 0px));
      }

      .footer-content {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
        width: 100%;
        margin: 0 auto;
      }

      .footer-right {
        flex-shrink: 0;
      }

      /* Light status bar icons need a dark strip under them. The banner carries it when shown,
         else the navigation bar does. */
      migration-update-banner {
        border-top: env(safe-area-inset-top, 0px) solid var(--sl-color-neutral-700);
      }

      migration-update-banner + navigation-bar {
        height: 60px;
        padding-top: 0;
      }

      .address {
        font-family: monospace;
        font-family: var(--sl-font-sans);
        font-size: 14.4px;
        color: var(--sl-color-neutral-400);
        display: flex;
        align-items: center;
        gap: 4px;
        min-width: 0;
        white-space: nowrap;
      }
      .address .network-name {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .address a {
        color: #0febc6a3;
        text-decoration: none;
        cursor: pointer;
      }
      .address a:hover {
        text-decoration: underline;
      }

      .zomecall-lists-container {
        position: fixed;
        width: 500px;
        height: 400px;
        z-index: 9999;
        resize: both;
        overflow: auto;
        border: 1px solid var(--sl-color-neutral-300);
        border-radius: 8px;
        background: var(--sl-color-neutral-0);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
      }

      @media (max-width: 1024px) {
        #main-and-sidebar {
          padding: 0 8px;
          padding-bottom: var(--app-footer-reserve);
        }
        .main-content {
          border-radius: 8px;
        }
      }

      @media (max-width: 425px) {
        #main-and-sidebar {
          padding: 0 2px;
          padding-bottom: var(--app-footer-reserve);
        }
        .footer {
          padding-left: 12px;
          padding-right: 12px;
        }
        .address {
          font-size: 12px;
        }
      }
    `,
    customVars,
    customStyles,
  ];

  private renderAssetHeader() {
    return html` <div class="navbar">
      <div class="left-section">
        ${IS_CIRCULO_RELEASE()
          ? html` <sl-icon name="circulo-logo" id="circulo-logo" library="unyt"></sl-icon> `
          : html` <sl-icon name="logo" id="unyt-logo" library="unyt"></sl-icon> `}
      </div>
      <div class="right-section">
        <div class="wallet-display">
          <ledger-status></ledger-status>
        </div>
      </div>
    </div>`;
  }

  private async _openUnytLink(e: Event) {
    e.preventDefault();
    const url = "https://unyt.co";
    if (isTauriContext()) {
      const { open } = await import("@tauri-apps/plugin-shell");
      await open(url);
    } else {
      window.open(url, "_blank", "noopener");
    }
  }

  // Footer branding: the active network name is a "<name> | " separator-prefixed lead-in to "Powered
  // by Unyt". On the no-network onboarding screen there's no name, so the "|" separator is gated on it
  // to avoid an orphaned leading pipe. One home, used by every footer copy.
  private _renderPoweredBy() {
    const name = this._activeNetworkDisplayName;
    return html`${name ? html`<span class="network-name">${name}</span> | ` : ""}Powered by
      <a @click=${this._openUnytLink}>Unyt</a>`;
  }

  // Footer-right connection/sync status, shared by the app-view footer and the onboarding footer so
  // onboarding shows the same real sync-driven states. connection-status reads syncStateService +
  // connectionService.connectionHealth (frontend state), so it advances even under the mock runtime.
  private _renderConnectionStatus() {
    return html`<connection-status
      @connection-status=${async () => {
        try {
          await connectionService.unytStore?.globalUnits.refresh();
        } catch (err) {
          console.error("Failed to refresh global units on reconnect:", err);
        }
      }}
      @network-data-updated=${(e: CustomEvent) => {
        if (this.isNetworkGraphOpen) {
          this.networkGraphData = e.detail;
        }
      }}
      @add-to-contacts=${async (e: CustomEvent) => {
        console.info("Adding to contacts from footer, pubkey:", e.detail);
        this.editingContactPubkey = e.detail;
        this.forceContactFormView = true;
        this.isContactFormOpen = true;
        this.isContactsOpen = true;
      }}
      @open-network-graph=${(e: CustomEvent) => {
        this.networkGraphData = e.detail;
        this.isNetworkGraphOpen = true;
      }}
    ></connection-status>`;
  }

  private renderAssetFooter() {
    return html` <div class="footer">
      <div class="footer-content">
        <div class="address">${this._renderPoweredBy()}</div>
        <div class="footer-right">
          <connection-status
            @connection-status=${async () => {
              try {
                await connectionService.unytStore?.globalUnits.refresh();
              } catch (err) {
                console.error("Failed to refresh global units on reconnect:", err);
              }
            }}
          ></connection-status>
        </div>
      </div>
    </div>`;
  }

  private renderTransactionView(id: HoloHash) {
    if (!this._focusTransaction) {
      transactionService
        .getCompletedTransaction(encodeHashToBase64(id))
        .then(transaction => {
          this._focusTransaction = transaction;
        })
        .catch(e => {
          console.error("Failed to load transaction for view:", e);
        });
      return html`<loading-spinner message=${getCopy("loading")} size="large"></loading-spinner>`;
    }
    return html`
      <transaction-view
        .isOpen=${true}
        .transaction=${this._focusTransaction}
        .standalone=${true}
        .handleAccept=${async (tx: Transaction) => {
          try {
            await transactionService.acceptTransaction(tx);
            const res = await transactionService.getCompletedTransaction(tx.id);
            this._focusTransaction = res;
          } catch (err) {
            console.error("Failed to accept standalone transaction:", err);
          }
        }}
      ></transaction-view>
    `;
  }

  private renderAgreementView(id: HoloHash) {
    if (!this._focusAgreement) {
      agreementService
        .getAgreementSimple(encodeHashToBase64(id))
        .then(agreement => {
          this._focusAgreement = agreement;
        })
        .catch(e => {
          console.error("Failed to load agreement for view:", e);
        });
      return html`<loading-spinner message=${getCopy("loading")} size="large"></loading-spinner>`;
    }

    return html`
      <agreement-view
        .client=${this.connectionClient}
        .editMode=${false}
        .publishedItem=${this._focusAgreement}
        .standalone=${true}
      ></agreement-view>
    `;
  }

  /** These modals render outside every shell branch, so a branch change never unmounts them.
   * A mid-ceremony session switch selects the loading view, and unmounting the migration
   * wizard there loses in-flight ceremony state. Unmounting the Export Agent Key dialog
   * loses a save in flight and its guard against a second save. */
  override render() {
    return html`${this._renderShell()}
      <agent-key-backup-modal></agent-key-backup-modal>
      ${this._migrationWizardOpen
        ? html`<migration-wizard @close=${() => this._closeMigrationWizard()}></migration-wizard>`
        : ""}
      <migration-update-modal
        ?open=${this._updateModalOpen}
        ?checking=${this._updateModalChecking}
        .blockReason=${this._updateModalBlockReason}
        .outcome=${this._updateModalOutcome}
        .appName=${this.dnaInfo.appName}
        @close=${() => this._closeUpdateModal()}
        @start-migration=${() => this._startMigrationFromModal()}
        @open-app=${() => this._enterAppForMigration()}
      ></migration-update-modal>`;
  }

  private _renderShell() {
    // Read ALL signals eagerly so SignalWatcher subscribes to them on every
    // render cycle, regardless of which branch we take below.
    const bridgeState = tauriBridgeService.state.get();
    const lifecycle = sessionManager.lifecycle.get();
    const mode = sessionManager.mode.get();
    const networks = networkManager.networks.get();
    // Subscribe so updated() re-fires when sync state (and globalDefinition)
    // changes — this is what gates the progenitor init wizard.
    syncStateService.state.get();
    migrationUpdateService.state.get();
    migrationModeService.state.get();
    const isTauri = isTauriContext();
    const isWeave = isWeaveContext();

    const isConductorCrashed = bridgeState.status?.status === RUNTIME_STATUS.CONDUCTOR_CRASHED;
    if (isConductorCrashed) {
      this._showConnectionError = true;
    }
    // A bounded install/boot await timed out (see joining::install_network_app): route to
    // the retryable "couldn't reach the network" boot view regardless of which onboarding
    // surface triggered the install.
    const networkUnreachable = bridgeState.status?.status === RUNTIME_STATUS.NETWORK_UNREACHABLE;

    const store = this.connectionUnytStore;
    const hasAppReady = !!this.boot?.appReady;
    const hasClient = !!this.connectionClient;
    const criticalDataReady = store?.criticalDataPreloaded.get() ?? false;
    // Latch "has fully booted once" — a fully-ready frame requires app-ready +
    // a live client + preloaded data all true together.
    if (hasAppReady && hasClient && criticalDataReady) this._everReady = true;

    const view = resolveRenderView({
      isTauri,
      isWeave,
      backendReady: bridgeState.backendReady,
      sessionRestoreTriggered: this._sessionRestoreTriggered,
      showConnectionError: this._showConnectionError,
      isConductorCrashed,
      networkUnreachable,
      accountStatus: isAccountStatus(bridgeState.status),
      lifecycle,
      mode,
      hasNetworks: networks.length > 0,
      hasAppReady,
      hasClient,
      hasStore: !!store,
      isConnecting: !!this.boot?.isConnecting,
      bootStatusIsStarting: this.boot?.status.status === RUNTIME_STATUS.STARTING,
      criticalDataReady,
      preloadTimedOut: store?.preloadTimedOut.get() ?? false,
      everReady: this._everReady,
    });
    const pinnedToWizard =
      this._migrationWizardOpen && (view === "app-view" || view === "home-dashboard");
    deepLinkService.showing(pinnedToWizard ? "migration-wizard" : view);

    if (view === "connection-error-overlay") {
      return html`
        <connection-error-overlay
          data-testid="unyt-connection-error"
          data-unyt-render-view="connection-error-overlay"
          .status=${{
            status: isConductorCrashed ? RUNTIME_STATUS.CONDUCTOR_CRASHED : RUNTIME_STATUS.ERROR,
          }}
        ></connection-error-overlay>
      `;
    }

    if (view === "network-unreachable") {
      return html`
        <runtime-boot-view
          data-testid="unyt-network-unreachable"
          data-unyt-render-view="network-unreachable"
          .status=${{ status: RUNTIME_STATUS.NETWORK_UNREACHABLE }}
        ></runtime-boot-view>
      `;
    }

    if (view === "account-gate") {
      // A session restore that ran before this gate read the networks before the account
      // restore installed them, so it runs again once the gate lifts.
      this._sessionRestoreTriggered = false;
      return html`<runtime-boot-view
        data-testid="unyt-account-gate"
        data-unyt-render-view="account-gate"
      ></runtime-boot-view>`;
    }

    if (view === "boot-restore") {
      fireAndForget(this._triggerSessionRestore(), "AppRoot session restore");
      return html`<runtime-boot-view
        data-testid="unyt-boot-restore"
        data-unyt-render-view="boot-restore"
        .status=${{ status: RUNTIME_STATUS.STARTING }}
        @retry-preload=${this._handleRetryPreload}
      ></runtime-boot-view>`;
    }

    if (view === "boot-backend-waiting") {
      return html`
        <runtime-boot-view
          data-testid="unyt-boot-backend-waiting"
          data-unyt-render-view="boot-backend-waiting"
          ?showBanner=${true}
          @network-created=${this._handleNetworkCreated}
          @network-joined=${this._handleNetworkCreated}
          @retry-preload=${this._handleRetryPreload}
        ></runtime-boot-view>
      `;
    }

    if (view === "error-banner") {
      return html`
        <div class="container" data-testid="unyt-error-banner" data-unyt-render-view="error-banner">
          <navigation-bar .activeTab=${"apps"} .isDashboard=${true}></navigation-bar>
          <div id="main-and-sidebar">
            <div class="main-content apps">
              <div
                style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1rem;padding:3rem 1rem;text-align:center;"
              >
                <sl-icon
                  name="exclamation-triangle"
                  style="font-size:2.5rem;color:var(--sl-color-warning-600);"
                ></sl-icon>
                <h3 style="margin:0;">Failed to restore session</h3>
                <p style="margin:0;color:var(--sl-color-neutral-600);max-width:400px;">
                  The app was unable to reconnect. This could be due to a network issue or the
                  conductor restarting.
                </p>
                <sl-button
                  variant="primary"
                  @click=${() => {
                    this._sessionRestoreTriggered = false;
                    sessionManager.lifecycle.set("idle");
                  }}
                  >Retry</sl-button
                >
              </div>
              <network-dashboard
                ?isHomePage=${true}
                @open-network=${this._handleOpenApp}
                @network-created=${this._handleNetworkCreated}
                @network-joined=${this._handleNetworkCreated}
              ></network-dashboard>
            </div>
          </div>
        </div>
      `;
    }

    const hasNetworks = networks.length > 0;
    const viewMode = isTauri ? mode : "app";

    if (view === "loading-with-nav" || view === "loading-no-nav") {
      const backendStatus = this.boot?.status.status || this.currentStatus;
      const isErrorStatus =
        backendStatus === RUNTIME_STATUS.LAIR_AWAITING_PASSWORD ||
        backendStatus === RUNTIME_STATUS.LAIR_INVALID_PASSWORD ||
        backendStatus === RUNTIME_STATUS.CONDUCTOR_ERROR ||
        backendStatus === RUNTIME_STATUS.ERROR;

      const _preloadTimedOut = this.connectionUnytStore?.preloadTimedOut.get() ?? false;
      const status = isErrorStatus
        ? this.boot?.status
        : _preloadTimedOut
          ? {
              status: RUNTIME_STATUS.SYNCING,
              data: {
                step: 7,
                total_steps: 8,
                message: "Loading is taking longer than expected.",
                preloadTimedOut: true,
              },
            }
          : {
              status: RUNTIME_STATUS.SYNCING,
              data: {
                step:
                  this.boot?.status.status === RUNTIME_STATUS.SYNCING
                    ? this.boot.status.data.step
                    : isTauriContext()
                      ? 4
                      : 3,
                total_steps: 8,
                message:
                  this.boot?.status.status === RUNTIME_STATUS.SYNCING
                    ? this.boot.status.data.message
                    : INIT_MESSAGES.CONNECTING,
              },
            };

      if (hasNetworks) {
        return html`
          <div
            class="container"
            data-testid="unyt-loading-with-nav"
            data-unyt-render-view="loading-with-nav"
          >
            <navigation-bar .activeTab=${"apps"} .isDashboard=${true}></navigation-bar>

            <div id="main-and-sidebar">
              <div class="main-content loading">
                <runtime-boot-view
                  .status=${status}
                  ?showBanner=${true}
                  viewMode="main"
                  @retry-preload=${this._handleRetryPreload}
                ></runtime-boot-view>
              </div>
            </div>

            <div class="footer">
              <div class="footer-content">
                <div class="address">${this._renderPoweredBy()}</div>
              </div>
            </div>
          </div>

          ${this.renderGlobalWizard()}
        `;
      }

      return html`
        <runtime-boot-view
          data-testid="unyt-loading-no-nav"
          data-unyt-render-view="loading-no-nav"
          .status=${status}
          ?showBanner=${true}
          @retry-preload=${this._handleRetryPreload}
        ></runtime-boot-view>

        ${this.renderGlobalWizard()}
      `;
    }

    const weaveClient = this.connectionUnytStore?.weaveClient;
    if (isWeaveContext() && weaveClient) {
      const view = weaveClient.renderInfo?.view;
      const viewType = view?.type;
      const viewName = (view as any)?.name;
      if (viewType === "creatable") {
        // const viewName = "Send%20Units"
        // if (true) {
        return html`
          <div class="container">
            ${this.renderAssetHeader()}
            <div class="main-content transactions" style="flex-grow: 0;">
              ${viewName === "Send%20Units"
                ? html`
                    <transfer-credits
                      .client=${this.connectionClient as any}
                      .isOpen=${true}
                      .standalone=${true}
                      @transaction-created=${(e: CustomEvent) => {
                        console.debug("Transaction created, closing modal");
                        const dnaHash = this.dnaInfo.fullDnaHash;
                        console.debug("Dna hash:", dnaHash);
                        if (dnaHash) {
                          const wal: WAL = {
                            hrl: [dnaHash, decodeHashFromBase64(e.detail.id)],
                            context: {
                              assetType: "transaction",
                              title: `${getCopy("payment-sent")}`,
                            },
                          };
                          const view = weaveClient?.renderInfo?.view;
                          if (view && view.type === "creatable") {
                            (view as any).resolve(wal);
                          }
                        }
                      }}
                    ></transfer-credits>
                  `
                : html`
                    <propose-transfer
                      .client=${this.connectionClient as any}
                      .isOpen=${true}
                      .standalone=${true}
                      @transaction-created=${(_e: CustomEvent) => {
                        console.debug("Transaction created, closing modal");
                        const dnaHash = this.dnaInfo.fullDnaHash;
                        console.debug("Dna hash:", dnaHash);
                        if (dnaHash) {
                          const wal: WAL = {
                            hrl: [dnaHash, decodeHashFromBase64(_e.detail.id)],
                            context: {
                              assetType: "transaction",
                              title: `${getCopy("proposal-created")}`,
                            },
                          };
                          const view = weaveClient?.renderInfo?.view;
                          if (view && view.type === "creatable") {
                            (view as any).resolve(wal);
                          }
                        }
                      }}
                    ></propose-transfer>
                  `}
            </div>
          </div>
          ${this.renderAssetFooter()}
        `;
        // }
      } else if (viewType === "asset") {
        console.info("Weave WAL", view);
        const context = (view as any)?.wal?.context;
        if (context?.assetType === "transaction") {
          const transactionId = (view as any)?.wal?.hrl[1];
          if (!transactionId) {
            return html`<div>No transaction ID found in WAL.</div>`;
          }
          // const transactionId = decodeHashFromBase64("uhCkkFBMRbmBcX6Z97rp2uj2mCehMfQRdoSzGE7BKkUqC7Lz93NQD")
          return html`
            <div class="container">
              ${this.renderAssetHeader()}
              <div class="main-content transactions" style="flex-grow: 0;">
                ${this.renderTransactionView(transactionId)}
              </div>
            </div>
            ${this.renderAssetFooter()}
          `;
        } else if (context?.assetType === "agreement") {
          const agreementId = (view as any)?.wal?.hrl[1];
          if (!agreementId) {
            return html`<div>No agreement ID found in WAL.</div>`;
          }
          return html`
            <div class="container">
              ${this.renderAssetHeader()}
              <div class="main-content dev" style="flex-grow: 0;">
                <div class="view-container">
                  <div class="view-content">${this.renderAgreementView(agreementId)}</div>
                </div>
              </div>
            </div>
            ${this.renderAssetFooter()}
          `;
        }
      }
    }

    // App dashboard (home) view: only available inside Tauri. The migration
    // wizard pins the shell here while open — its per-network session switches
    // flip the mode to "app" underneath, but the user stays on the dashboard
    // with the ceremony modal on top.
    if (
      isTauriContext() &&
      !isWeaveContext() &&
      (viewMode === "home" || this._migrationWizardOpen)
    ) {
      return html`
        <div
          class="container"
          data-testid="unyt-home-dashboard"
          data-unyt-render-view="home-dashboard"
          @onboarding-agent-key=${(e: Event) => {
            this._onboardingAgentKey =
              (e as CustomEvent<{ agentKey?: string }>).detail?.agentKey ?? "";
          }}
        >
          ${this._renderMigrationBanner()}
          <navigation-bar
            .activeTab=${"apps"}
            .isDashboard=${true}
            .dashboardAgentKey=${this._onboardingAgentKey}
            ?onboardingCard=${!hasNetworks}
          ></navigation-bar>

          <div id="main-and-sidebar">
            <div class="main-content apps ${hasNetworks ? "" : "onboarding"}">
              <network-dashboard
                ?isHomePage=${true}
                ?onboardingCard=${!hasNetworks}
                @open-network=${this._handleOpenApp}
                @network-created=${this._handleNetworkCreated}
                @network-joined=${this._handleNetworkCreated}
              ></network-dashboard>
            </div>
          </div>

          <div class="footer">
            <div class="footer-content">
              <div class="address">${this._renderPoweredBy()}</div>
              <div class="footer-right">${this._renderConnectionStatus()}</div>
            </div>
          </div>
        </div>
      `;
    }

    return html`
      <div
        class="container"
        data-testid="unyt-app-shell"
        data-unyt-render-view="app-view"
        @open-contacts-modal=${async (e: CustomEvent<OpenContactsModalDetail>) => {
          this.editingContactPubkey = undefined;
          if (e.detail?.pubkey) {
            this.editingContactPubkey = e.detail.pubkey;
            this.isContactFormOpen = true;
          } else {
            this.isContactFormOpen = false;
          }
          this.forceContactFormView = true;
          this.prefillContactChain = e.detail?.chain || undefined;
          this.isContactsOpen = true;
        }}
        @open-transfer-in=${() => {
          this.isSettingsOpen = false;
          this.isContactsOpen = false;
          this.isContactFormOpen = false;
          const txView = this.shadowRoot?.querySelector("transactions-view") as any;
          txView?._handleTransferIn();
        }}
        @open-transfer-out=${() => {
          this.isSettingsOpen = false;
          this.isContactsOpen = false;
          this.isContactFormOpen = false;
          const txView = this.shadowRoot?.querySelector("transactions-view") as any;
          txView?._handleTransferOut();
        }}
      >
        ${this._renderMigrationBanner()}
        ${this.showNavigation
          ? html`
              <navigation-bar
                .activeTab=${this.currentRoute}
                .isSidebarOpen=${this.isSidebarOpen}
                .uiMode=${this.uiMode}
                @open-settings=${this.openSettings}
                @open-contacts=${this.openContacts}
                @toggle-sidebar=${() => {
                  this.isContactsOpen = false;
                  this.isContactFormOpen = false;
                  this.isSettingsOpen = false;
                  this.toggleSidebar();
                }}
                @change-tab=${() => {
                  this.isContactsOpen = false;
                  this.isContactFormOpen = false;
                  this.isSettingsOpen = false;
                }}
                @click-navbar=${() => {
                  this.isContactsOpen = false;
                  this.isContactFormOpen = false;
                  this.isSettingsOpen = false;
                }}
              >
              </navigation-bar>
            `
          : ""}

        <div id="main-and-sidebar">
          <agent-dropdown ?isOpen=${this.isSidebarOpen} @open-settings=${this.openSettings}>
          </agent-dropdown>
          <div class="main-content ${this.currentRoute}">
            ${appRender({
              currentRoute: this.currentRoute,
              routeParams: this.routeParams,
              uiMode: this.uiMode,
              client: this.connectionClient,
            })}
          </div>
        </div>

        <div class="footer">
          <div class="footer-content">
            <div class="address">${this._renderPoweredBy()}</div>
            <div class="footer-right">${this._renderConnectionStatus()}</div>
          </div>
        </div>

        <div
          label="Zome Call Queues"
          class="zomecall-lists-container ${this.isDragging ? "dragging" : ""}"
          style="display: ${this.showZomeCalls ? "block" : "none"}; left: ${this.zomeCallPosition
            .x}px; top: ${this.zomeCallPosition.y}px; width: ${this.zomeCallSize
            .width}px; height: ${this.zomeCallSize.height}px;"
          @mousedown=${this.startDrag}
        >
          ${this.showZomeCalls
            ? html`<zomecall-lists .toggleOn=${this.showZomeCalls}></zomecall-lists>`
            : ""}
        </div>

        <settings-dialog
          ?isOpen=${this.isSettingsOpen}
          .networkName=${this._activeNetworkDisplayName}
          @close-settings=${this.handleSettingsClose}
          @open-contacts=${this.openContacts}
          @locale-changed=${() => {
            this.requestUpdate();
            refreshAllForLocale();
          }}
        >
        </settings-dialog>

        ${this.renderGlobalWizard()}

        <all-contacts
          ?isOpen=${this.isContactsOpen || this.isContactFormOpen}
          .editContactPubkey=${this.isContactFormOpen ? this.editingContactPubkey : undefined}
          .prefillChain=${this.prefillContactChain}
          .forceFormView=${this.forceContactFormView}
          @close-contacts=${() => {
            this.handleContactsClose();
            this.isContactFormOpen = false;
            this.forceContactFormView = false;
            this.prefillContactChain = undefined;
            this.editingContactPubkey = undefined;
          }}
          @contact-saved=${() => {
            const wasForced = this.forceContactFormView;
            this.isContactFormOpen = false;
            this.forceContactFormView = false;
            this.prefillContactChain = undefined;
            if (wasForced) {
              this.isContactsOpen = false;
            } else {
              this.isContactsOpen = true;
            }
          }}
        >
        </all-contacts>

        <sl-dialog
          class="network-graph-dialog"
          ?open=${this.isNetworkGraphOpen}
          @sl-hide=${() => (this.isNetworkGraphOpen = false)}
          style="--width: 800px;"
        >
          <div slot="label">
            ${getCopy("network-graph")}
            <span class="info-note">
              <sl-icon name="info" library="material"></sl-icon>
              <i
                >Hover over your peers to see details about your network and traffic exchange with
                them.</i
              >
            </span>
          </div>
          <div class="network-graph-modal-content">
            ${this.isNetworkGraphOpen
              ? html`
                  <network-graph
                    .getNetworkAgent=${async (agentId: string): Promise<NetworkAgent | null> => {
                      return contactsDB.getContact(agentId).then(contact => {
                        if (!contact) return null;
                        const networkAgent: NetworkAgent = {
                          name: contact.name,
                          pubkey: contact.pubkey,
                        };
                        if (contact.avatarFile) {
                          networkAgent.iconFile = contact.avatarFile;
                        }
                        if (contact.avatarType) {
                          networkAgent.iconStyle = contact.avatarType;
                        }
                        return networkAgent;
                      });
                    }}
                    .myPubKey=${connectionService.client?.myPubKey
                      ? (connectionService.myPubKeyB64 ?? "")
                      : ""}
                    .stats=${this.networkGraphData?.stats}
                    .metrics=${this.networkGraphData?.metrics}
                    .agentInfos=${this.networkGraphData?.agentInfos}
                    @add-to-contacts=${async (e: CustomEvent) => {
                      this.isNetworkGraphOpen = false;
                      this.editingContactPubkey = e.detail;
                      this.forceContactFormView = true;
                      this.isContactFormOpen = true;
                      this.isContactsOpen = true;
                    }}
                  ></network-graph>
                `
              : ""}
          </div>
        </sl-dialog>
      </div>
    `;
  }
}
