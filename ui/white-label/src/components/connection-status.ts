import {
  AgentInfoResponse,
  DumpNetworkMetricsResponse,
  encodeHashToBase64,
  TransportStats,
} from "@holochain/client";
import { isWeaveContext } from "@theweave/api";
import { SignalWatcher } from "@tnesh-stack/signals";
import { css, html, LitElement } from "lit";
import { customElement, state } from "lit/decorators.js";
import { getCopy } from "../copy/copy";
import { connectionService } from "../services";
import { bootService } from "../services/client/boot-service";
import { syncStateService } from "../services/client/sync-state-service";
import { invalidateCheckNetworkSyncCache } from "../utils/network_status";
import { appLocalGet } from "../utils/app-storage";
import { ResponsiveController } from "../utils/responsive-controller";
import { customStyles } from "../styles/custom-css";
import { sharedStyles } from "../styles/global-css";
import { GlobalDefinition } from "../types/global";
import "./contacts/contact-label";
import "./network-graph";

@customElement("connection-status")
export class ConnectionStatus extends SignalWatcher(LitElement) {
  private _responsive = new ResponsiveController(this);
  @state() private _connectionActive = false;
  @state() private _isSynced = false;
  @state() private _statusText = getCopy("checking-connection");
  @state() private _isChecking = false;
  @state() private _stats: TransportStats | undefined = undefined;
  @state() private _metrics: DumpNetworkMetricsResponse | undefined = undefined;
  @state() private _agentInfos: AgentInfoResponse = [];
  @state() private _showPopup = false;
  @state() private _showNetworkGraphModal = false;
  @state() private _showSetupModal: boolean = false;
  @state() private _globalDefinition: GlobalDefinition | null = null;
  @state() private _skippedSetup: boolean = false;
  private static readonly CHECK_INTERVAL_CONNECTED_MS = 150_000; // 2.5 min
  private static readonly CHECK_INTERVAL_RECOVERING_MS = 30_000; // 30s
  private _intervalId: ReturnType<typeof setTimeout> | null = null;
  private _statsIntervalId: any;
  private _fetchingStats = false;
  private _boundHandleClickOutside = this.handleClickOutside.bind(this);

  static override styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 16px;
        font-weight: 400;
        font-family: var(--sl-font-sans);
        font-style: italic;
        color: var(--sl-color-neutral-300);
        position: relative;
      }

      .status-indicator {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background-color: var(--accent-red, #e74c3c);
        transition: background-color 0.3s ease;
        cursor: pointer;
        position: relative;
      }

      .status-indicator.connected {
        background-color: transparent;
        border: 2px solid transparent;
        border-top: 2px solid var(--accent-yellow, #f39c12);
        border-right: 2px solid var(--accent-yellow, #f39c12);
        animation: spin 1s linear infinite;
      }

      .popup-content {
        padding: 12px 16px;
        overflow-y: auto;
        max-height: 300px;
      }

      .status-indicator.synced {
        background-color: var(--profile-lime);
        border: none;
        animation: none;
      }

      .status-indicator.checking {
        background-color: var(--accent-yellow, #f39c12);
      }

      .status-indicator.idle {
        background-color: var(--sl-color-neutral-400);
        border: none;
        animation: none;
      }

      .status-indicator.disconnected {
        background-color: var(--accent-red, #e74c3c);
        border: none;
        animation: none;
      }

      @keyframes spin {
        0% {
          transform: rotate(0deg);
        }
        100% {
          transform: rotate(360deg);
        }
      }

      .popup {
        position: absolute;
        bottom: 100%;
        left: -13px;
        width: 300px;
        transform: translateX(-54%);
        margin-bottom: 8px;
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border: 1px solid #ccc;
        border-radius: 4px;
        font-size: 12px;
        font-style: normal;
        color: var(--gray-9);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
        z-index: 2000;
      }

      .popup::after {
        content: "";
        position: absolute;
        top: 100%;
        left: 178px;
        transform: translateX(-50%);
        border: 5px solid transparent;
        border-top-color: white;
      }

      .popup-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 12px 16px 8px;
        border-bottom: 1px solid #eee;
        font-weight: 600;
        font-size: 14px;
      }

      .popup-content {
        padding: 12px 16px;
        overflow-y: auto;
      }

      .stats-section {
        margin-bottom: 16px;
      }

      .stats-section:last-child {
        margin-bottom: 0;
      }

      .section-title {
        font-weight: 600;
        margin-bottom: 8px;
        color: #3d3d4d;
        font-size: 13px;
      }

      .stat-row {
        display: flex;
        justify-content: space-between;
        padding: 4px 0;
        border-bottom: 1px solid #f5f5f5;
      }

      .stat-row:last-child {
        border-bottom: none;
      }

      .stat-label-wrap {
        display: flex;
        align-items: center;
        gap: 4px;
        flex: 1;
        color: #4f4f5e;
      }

      .stat-label-wrap sl-icon {
        font-size: 14px;
        color: var(--sl-color-neutral-500);
      }

      .stat-label {
        color: #4f4f5e;
      }

      .stat-value {
        font-weight: 500;
        color: var(--gray-9);
        text-align: right;
      }

      .peer-item {
        background: #f8f9fa;
        border-radius: 4px;
        padding: 8px;
        margin-bottom: 6px;
        font-size: 11px;
      }

      .peer-item:last-child {
        margin-bottom: 0;
      }

      .peer-id {
        font-family: monospace;
        font-size: 10px;
        color: #4f4f5e;
        word-break: break-all;
        margin-bottom: 4px;
      }

      .peer-stats {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 4px;
      }

      .status-container {
        display: flex;
        align-items: center;
        gap: 8px;
        cursor: pointer;
        position: relative;
        padding-right: 6px;
      }

      .details-status {
        margin-bottom: 8px;
        /* font-size: 14px; */
        font-style: normal;
        color: var(--sl-color-neutral-600);
        /* font-weight: 500; */
      }

      .network-graph-button {
        width: 100%;
      }

      .network-graph-container {
        height: 300px;
        width: 300px;
        flex-shrink: 0;
      }
    `,
    customStyles,
  ];

  private async setupInterval() {
    if (this._intervalId) {
      clearTimeout(this._intervalId);
      this._intervalId = null;
    }

    // Skip initial check if connectedCallback already confirmed connectivity
    if (!this._connectionActive) {
      await this.checkConnection();

      // Do a few faster checks on boot if not yet connected
      for (let i = 0; i < 5; i++) {
        if (!this.isConnected) return;
        if (this._connectionActive) break;
        await new Promise(resolve => setTimeout(resolve, 1000 * 10));
        await this.checkConnection();
      }
    }

    if (!this.isConnected) return;
    this._scheduleNextCheck();
  }

  private _scheduleNextCheck() {
    if (this._intervalId) {
      clearTimeout(this._intervalId);
      this._intervalId = null;
    }
    const delay = this._connectionActive
      ? ConnectionStatus.CHECK_INTERVAL_CONNECTED_MS
      : ConnectionStatus.CHECK_INTERVAL_RECOVERING_MS;
    this._intervalId = setTimeout(async () => {
      if (!this.isConnected) return;
      await this.checkConnection();
      this._scheduleNextCheck();
    }, delay);
  }

  private setupStatsInterval() {
    if (this._statsIntervalId) clearInterval(this._statsIntervalId);

    // Poll stats every 30 seconds, only when the network popup or graph modal is visible
    this._statsIntervalId = setInterval(() => {
      if (this._connectionActive && (this._showPopup || this._showNetworkGraphModal)) {
        this.getConnectionData();
      }
    }, 30000);
  }

  override connectedCallback() {
    super.connectedCallback();

    if (isWeaveContext()) {
      this._skippedSetup = appLocalGet("skipGlobalConfiguration") === "true";
    }

    // Initialize state from boot signal if app is already ready
    const boot = connectionService.unytStore?.boot.get();
    if (boot?.appReady) {
      this._connectionActive = true;
      this._isSynced = true;
      this._statusText = getCopy("connected");
    }

    // Check connection periodically
    this.setupInterval();
    this.setupStatsInterval();

    // Add click outside listener
    document.addEventListener("click", this._boundHandleClickOutside);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    if (this._intervalId) {
      clearTimeout(this._intervalId);
      this._intervalId = null;
    }
    if (this._statsIntervalId) clearInterval(this._statsIntervalId);
    document.removeEventListener("click", this._boundHandleClickOutside);
  }

  private async checkInstaller() {
    // console.log("view type", connectionService.weaveClient?.renderInfo.type, connectionService.weaveClient?.renderInfo.groupHash)
    if (isWeaveContext() && connectionService.weaveClient?.renderInfo.type === "applet-view") {
      // const appletInfo = await connectionService.weaveClient?.appletInfo(
      //   connectionService.weaveClient?.renderInfo.appletHash
      // );
      const installer = await connectionService.weaveClient?.toolInstaller(
        connectionService.weaveClient.renderInfo.appletHash
        // appletInfo?.groupsHashes?.[0] || undefined
      );
      const installerBase64 = installer ? encodeHashToBase64(installer) : null;
      console.debug("Installer pubkey:", installer);
      const myPubKeyBase64 = connectionService.client?.myPubKey
        ? (connectionService.myPubKeyB64 ?? "")
        : null;
      console.debug("My pubkey:", myPubKeyBase64);
      const iAmInstaller = installerBase64 === myPubKeyBase64;
      // The Moss installer is this network's progenitor, so the same contract as the
      // standalone gate (app-element's shouldAutoOpenGlobalWizard) applies: whether they
      // still have to create the definition is answered by their OWN store, never by a
      // network read — which reads identically for "no definition exists" and "it hasn't
      // reached me yet", and so pops setup at a progenitor who is merely mid-sync.
      // `undefined` (the read hasn't answered) is not an invitation to set up.
      //
      // KNOWN LIMITATION (Moss/Weave): on a network created with no progenitor designated
      // in its DNA properties, is_authorized_progenitor defaults every agent to progenitor
      // (mirroring the DNA, which lets anyone write the definition when none is designated).
      // A joiner of such a network therefore has an empty own-store too, so this gate can
      // still offer them the setup wizard, and submitting it overwrites the live definition.
      // Closing it needs progenitor-ness to be a fact rather than a default — which requires
      // the joining service to serve `progenitor_pubkey` (an external dependency), so it is
      // tracked as its own work, not fixed here.
      const hasLocal = connectionService.unytStore?.boot?.get()?.hasLocalGlobalDefinition;
      this._showSetupModal = iAmInstaller && hasLocal === false;
      console.debug("Am I the installer?", iAmInstaller);
      console.debug("Show setup modal?", this._showSetupModal);
      return iAmInstaller;
    }
    return false;
  }

  private async handleNetworkInit(event: CustomEvent) {
    const wizard = event.target as any;
    try {
      await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "initialize_global_definition",
        payload: event.detail,
      });
      invalidateCheckNetworkSyncCache();
      // The definition is on this agent's chain now — record it before the network
      // read-back, which is the call that fails on a slow network. Without this the boot
      // store still says "no definition in my store", and the next poll tick re-opens the
      // wizard at the installer who just finished it.
      await bootService.refreshLocalGlobalDefinition();
      invalidateCheckNetworkSyncCache();
      this._globalDefinition = await connectionService.checkGlobalDefinition();
      this._showSetupModal = false;
      this.dispatchEvent(
        new CustomEvent("global-definition-updated", {
          bubbles: true,
          composed: true,
        })
      );
      if (wizard && typeof wizard.setSubmittingComplete === "function") {
        wizard.setSubmittingComplete();
      }
    } catch (e: any) {
      console.error("Error submitting global definition:", e);
      if (wizard && typeof wizard.setSubmittingComplete === "function") {
        wizard.setSubmittingComplete();
      }
      alert(
        `Failed to ${this._globalDefinition ? "update" : "initialize"} global definition: ${e.message}`
      );
    }
  }

  /**
   * Reads sync state from the centralized SyncStateService instead of
   * running independent DHT queries. This eliminates duplicate zome calls
   * that were competing with the boot polling loop.
   */
  async checkConnection() {
    const boot = connectionService.unytStore?.boot.get();
    const syncState = syncStateService.state.get();
    const wasConnected = this._connectionActive;

    // Derive display state from the unified sync signal
    switch (syncState.phase) {
      case "synced":
        this._connectionActive = true;
        this._isSynced = true;
        this._statusText = getCopy("connected");
        this._globalDefinition = syncState.globalDefinition;
        // System is configured — make sure the setup modal isn't latched open
        // from an earlier transient null-globalDefinition window.
        if (syncState.globalDefinition) this._showSetupModal = false;
        if (!wasConnected || !this._isSynced) {
          this.dispatchEvent(
            new CustomEvent("connection-status", {
              detail: { connected: true, synced: true },
            })
          );
        }
        break;
      case "syncing":
        this._connectionActive = true;
        this._isSynced = false;
        this._globalDefinition = syncState.globalDefinition;
        this._statusText = this._responsive.isTablet
          ? getCopy("syncing-short")
          : getCopy("syncing-message");
        if (syncState.globalDefinition) {
          // Definition exists — suppress any previously-shown setup modal.
          this._showSetupModal = false;
        } else {
          this.checkInstaller();
        }
        break;
      case "connected":
        this._connectionActive = true;
        this._isSynced = false;
        this._statusText = this._responsive.isTablet
          ? getCopy("syncing-short")
          : getCopy("syncing-message");
        this.checkInstaller();
        break;
      case "disconnected":
      default:
        // If boot says app is ready, trust that over a momentary disconnect
        if (boot?.appReady) {
          this._connectionActive = true;
          this._isSynced = true;
          this._statusText = getCopy("connected");
        } else {
          this._connectionActive = false;
          this._isSynced = false;
          this._statusText = getCopy("disconnected");
        }
        break;
    }

    this._isChecking = false;
  }

  /**
   * No conductor session has ever been opened in this window: the home dashboard
   * mounts this widget before any network is entered, and leaving one tears the store
   * down and resets the sync poll to never-checked. A dropped connection keeps both,
   * so it still reads as disconnected.
   */
  private get _noNetworkOpen(): boolean {
    return !connectionService.unytStore && syncStateService.state.get().lastChecked === 0;
  }

  private async getConnectionData() {
    // Prevent overlapping fetches
    if (this._fetchingStats) return;
    this._fetchingStats = true;
    try {
      this._stats = await connectionService.getConnectionStats();
      this._metrics = await connectionService.getConnectionMetrics();
      this._agentInfos = (await connectionService.getAgentInfos()) || [];

      // If the network graph modal is open, dispatch an update event
      // The parent (app-element) should listen for this to keep the modal data live
      this.dispatchEvent(
        new CustomEvent("network-data-updated", {
          detail: {
            stats: this._stats,
            metrics: this._metrics,
            agentInfos: this._agentInfos,
          },
          bubbles: true,
          composed: true,
        })
      );
    } catch (err) {
      console.error("Failed to fetch connection data:", err);
    } finally {
      this._fetchingStats = false;
    }
  }

  private async handleIndicatorClick() {
    this._showPopup = !this._showPopup;
    // Fetch fresh stats when opening the popup
    if (this._showPopup && this._connectionActive) {
      this.getConnectionData();
    }
  }

  private handleClickOutside(event: Event) {
    if (!this._showPopup) return;

    const composedPath = event.composedPath();
    const clickedInsideComponent = composedPath.includes(this);

    if (!clickedInsideComponent) {
      this._showPopup = false;
    }
  }

  private openNetworkGraphModal() {
    this._showNetworkGraphModal = true;
    this.dispatchEvent(
      new CustomEvent("open-network-graph", {
        detail: {
          stats: this._stats,
          metrics: this._metrics,
          agentInfos: this._agentInfos,
        },
        bubbles: true,
        composed: true,
      })
    );
    this._showPopup = false;
    // Fetch fresh data for the modal
    if (this._connectionActive) {
      this.getConnectionData();
    }
  }

  private closeNetworkGraphModal() {
    // This is now handled by app-element
    this._showNetworkGraphModal = false;
  }

  private formatBytes(bytes: number): string {
    if (bytes === 0) return "0 B";
    const k = 1024;
    const sizes = ["B", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
  }

  private renderConnectionStats() {
    let connectionStats = this._stats?.connections || null;
    if (!connectionStats || !Array.isArray(connectionStats)) {
      return html`<div class="stats-section">
        <div class="section-title">${getCopy("connection-stats")}</div>
        <div>${getCopy("no-connection-data")}</div>
      </div>`;
    }

    const totalSent = connectionStats.reduce((sum, peer) => sum + peer.send_bytes, 0);
    const totalReceived = connectionStats.reduce((sum, peer) => sum + peer.recv_bytes, 0);
    const totalMessages = connectionStats.reduce(
      (sum, peer) => sum + peer.send_message_count + peer.recv_message_count,
      0
    );

    // Follow-up: This is not used anywhere - can we delete it?
    // let WS2Keys: { wsKeys: string[]; pubkey: string; }[] = [];
    // Object.keys(this.metrics || {}).forEach(key => {
    //   const peer = this.metrics?.[key];
    //   console.log('Full Peer:', peer);
    //   const wsKeys = Object.keys(peer.gossip_state_summary?.peer_meta || {}).map(k => {
    //     return k.split('/')[3];
    //   });
    //   console.log('WS Keys:', wsKeys);

    //   // const wsKey = Object.keys(peer.gossip_state_summary?.peer_meta || {})[0]?.split('/')[3];
    //   // console.log('WS2 Key:', wsKey);
    //   // console.log(peer?.local_agents?.[0]?.agent)
    //   const pubkey = encodeHashToBase64(peer.local_agents?.[0]?.agent)
    //   console.log('Pubkey:', pubkey);
    //   // WS2Keys[wsKey] = pubkey;
    //   WS2Keys.push({wsKeys, pubkey});
    // });
    // console.log('WS2Keys:', WS2Keys);

    return html`
      <div class="stats-section">
        <div class="section-title">${getCopy("network-status")}</div>
        <div class="stat-row">
          <span class="stat-label-wrap">
            <span class="stat-label">${getCopy("connected-peers")}</span>
            <sl-tooltip content=${getCopy("connected-peers-tooltip")} placement="top" hoist>
              <sl-icon library="material" name="info"></sl-icon>
            </sl-tooltip>
          </span>
          <span class="stat-value">${connectionStats.length}</span>
        </div>
        <div class="stat-row">
          <span class="stat-label-wrap">
            <span class="stat-label">${getCopy("total-sent")}</span>
            <sl-tooltip content=${getCopy("total-sent-tooltip")} placement="top" hoist>
              <sl-icon library="material" name="info"></sl-icon>
            </sl-tooltip>
          </span>
          <span class="stat-value">${this.formatBytes(totalSent)}</span>
        </div>
        <div class="stat-row">
          <span class="stat-label-wrap">
            <span class="stat-label">${getCopy("total-received")}</span>
            <sl-tooltip content=${getCopy("total-received-tooltip")} placement="top" hoist>
              <sl-icon library="material" name="info"></sl-icon>
            </sl-tooltip>
          </span>
          <span class="stat-value">${this.formatBytes(totalReceived)}</span>
        </div>
        <div class="stat-row">
          <span class="stat-label-wrap">
            <span class="stat-label">${getCopy("network-messages")}</span>
            <sl-tooltip content=${getCopy("network-messages-tooltip")} placement="top" hoist>
              <sl-icon library="material" name="info"></sl-icon>
            </sl-tooltip>
          </span>
          <span class="stat-value">${totalMessages}</span>
        </div>
      </div>

      <!-- <div class="stats-section">
        <div class="section-title">${getCopy("connection-type")}</div>
        <div class="stat-row">
          <span class="stat-value">${this._stats?.backend || "Unknown"}</span>
        </div>
      </div> -->
    `;
  }

  override render() {
    const boot = connectionService.unytStore?.boot.get();
    const appReady = boot?.appReady || (this._connectionActive && this._isSynced);
    // Live health is AUTHORITATIVE over the boot-latch: `boot.appReady` stays
    // true through a conductor freeze, so trusting it alone kept the dot green
    // while zome calls were dead (bug 7). Reading the signal here (SignalWatcher)
    // also repaints within a heartbeat rather than the multi-minute status poll.
    const health = connectionService.connectionHealth.get();
    const reconnecting = health === "degraded" || health === "reconnecting";
    const givenUp = health === "disconnected";
    const unhealthy = reconnecting || givenUp;

    let appName = "Unyt App";
    //@ts-ignore
    if (typeof import.meta.env.VITE_APP_NAME !== "undefined") {
      //@ts-ignore
      appName = import.meta.env.VITE_APP_NAME;
    }

    let indicatorClass = "";
    let statusText = this._statusText;

    if (unhealthy) {
      // A live stall/drop shows red, even if appReady latched. Distinguish an
      // active retry ("Reconnecting…") from a terminal give-up ("Disconnected")
      // so the indicator never claims a retry that isn't happening.
      indicatorClass = "disconnected";
      statusText = givenUp ? getCopy("disconnected") : getCopy("reconnecting");
    } else if (appReady) {
      indicatorClass = "synced";
      statusText = getCopy("connected");
    } else if (this._noNetworkOpen) {
      indicatorClass = "idle";
      statusText = getCopy("no-network-open");
    } else if (this._isChecking) {
      indicatorClass = "checking";
    } else if (this._connectionActive && this._isSynced) {
      indicatorClass = "synced";
    } else if (this._connectionActive) {
      indicatorClass = "connected";
    }

    return html`
      ${this._showPopup
        ? html`<div class="popup">
            <div class="popup-header">
              <span>${getCopy("network-info")}</span>
              <sl-button
                size="small"
                variant="text"
                @click=${() => {
                  this._showPopup = false;
                }}
              >
                <sl-icon library="material" name="close"></sl-icon>
              </sl-button>
            </div>
            <div class="popup-content">
              <div class="stats-section">
                <div class="section-title">${appName} ${getCopy("app-status")}</div>
                <div class="status-container details-status" @click=${this.handleIndicatorClick}>
                  <div class="status-indicator ${indicatorClass}"></div>
                  ${statusText}
                </div>
              </div>
              ${this.renderConnectionStats()}

              <sl-button
                class="network-graph-button"
                variant="primary"
                @click=${this.openNetworkGraphModal}
              >
                <sl-icon library="material" name="hub" slot="prefix"></sl-icon>
                ${getCopy("view-network")}
              </sl-button>
            </div>
          </div>`
        : ""}

      <global-init-wizard
        ?isOpen=${this._showSetupModal &&
        !this._skippedSetup &&
        !syncStateService.state.get().globalDefinition &&
        !this._globalDefinition}
        ?isProgenitorContext=${connectionService.unytStore?.boot?.get()?.isProgenitor === true}
        .globalDefinition=${this._globalDefinition || syncStateService.state.get().globalDefinition}
        @close=${() => {
          this._showSetupModal = false;
          this._skippedSetup = appLocalGet("skipGlobalConfiguration") === "true";
        }}
        @submit=${this.handleNetworkInit}
      ></global-init-wizard>

      <div class="status-container" @click=${this.handleIndicatorClick}>
        <div class="status-indicator ${indicatorClass}"></div>
        ${statusText}
      </div>
    `;
  }
}
