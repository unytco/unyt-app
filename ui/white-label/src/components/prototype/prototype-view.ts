import { AppClient } from "@holochain/client";
import "@shoelace-style/shoelace/dist/components/alert/alert.js";
import { css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { getCopy } from "../../copy/copy";
import { connectionService, globalDefinitionService } from "../../services";
import { UnytStore } from "../../services/client/signal-store/store";
import { loadAllAgreements, setupLanes } from "../../utils/init_script";
import { prototypeSubtabSectionStyles } from "../../styles/prototype-subtab-section-styles";
import { ViewBase } from "../view-base";
import "./data-blob-form";
import "./data-records-list";
import "./global-display";
import "./holo-hosting-host-view";
import "./lane-config-selector";
import "./troubleshooting-tools";
import "./zomecall-lists";
import "./automation/automation-view";

@customElement("prototype-view")
export class PrototypeView extends ViewBase {
  @property({ type: Object }) override client!: AppClient;
  @state() private swimlaneInitializing: boolean = false;
  @state() private swimlaneAgreements: Map<string, string> | null = null;
  @state() private laneSetupError = "";
  @state() private activeSubTab: string = "global-admin";
  @state() private globalDefinitionExists: boolean = false;
  @state() private selectedNetworkConfigId: string = "";
  @state() private initialLoading: boolean = true;
  @state() private _indicatorStyle = { left: "0px", width: "0px", opacity: "0" };
  private _resizeObserver: ResizeObserver | null = null;

  // Helper getter to access unytStore from connectionService
  get unytStore(): UnytStore {
    return connectionService.unytStore!;
  }

  private get isProgenitor(): boolean {
    return connectionService.unytStore?.boot?.get()?.isProgenitor === true;
  }

  override async connectedCallback() {
    super.connectedCallback();
    try {
      await this.checkGlobalDefinitionExists();
    } catch (err) {
      console.error("Failed to check global definition:", err);
    }
    this.initialLoading = false;

    this._resizeObserver = new ResizeObserver(() => {
      this._updateIndicator();
    });
  }

  override firstUpdated() {
    const navTabs = this.shadowRoot?.querySelector(".nav-tabs");
    if (navTabs) {
      this._resizeObserver?.observe(navTabs);
      const tabs = this.shadowRoot?.querySelectorAll(".tab");
      tabs?.forEach(tab => this._resizeObserver?.observe(tab));
    }
    this._updateIndicator();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._resizeObserver?.disconnect();
  }

  override updated(changedProperties: Map<string, any>) {
    if (changedProperties.has("activeSubTab") || changedProperties.has("initialLoading")) {
      this._updateIndicator();
    }
  }

  private _updateIndicator() {
    const activeTab = this.shadowRoot?.querySelector(".tab.active") as HTMLElement;
    const tabsContainer = this.shadowRoot?.querySelector(".nav-tabs") as HTMLElement;

    if (!activeTab || !tabsContainer) return;

    requestAnimationFrame(() => {
      const freshActiveTab = this.shadowRoot?.querySelector(".tab.active") as HTMLElement;
      const freshTabsContainer = this.shadowRoot?.querySelector(".nav-tabs") as HTMLElement;

      if (freshActiveTab && freshTabsContainer) {
        const tabRect = freshActiveTab.getBoundingClientRect();
        const containerRect = freshTabsContainer.getBoundingClientRect();

        if (tabRect.width > 0 && containerRect.width > 0) {
          const newLeft = `${tabRect.left - containerRect.left}px`;
          const newWidth = `${tabRect.width}px`;

          if (
            this._indicatorStyle.left !== newLeft ||
            this._indicatorStyle.width !== newWidth ||
            this._indicatorStyle.opacity !== "1"
          ) {
            this._indicatorStyle = {
              left: newLeft,
              width: newWidth,
              opacity: "1",
            };
          }
        }
      }
    });
  }

  private async checkGlobalDefinitionExists() {
    try {
      await globalDefinitionService.getCurrentGlobalDefinition();
      this.globalDefinitionExists = true;

      // If global exists, try to get the required agreement IDs
      await this.loadRequiredAgreements();
    } catch (e: any) {
      console.log("No global definition found:", e.message);
      this.globalDefinitionExists = false;
      this.swimlaneAgreements = null;
    }
  }

  private async loadRequiredAgreements() {
    try {
      // Load all agreements (will create missing ones or fetch existing ones)
      const agreementIds = await loadAllAgreements();
      this.laneSetupError = "";

      // Only set if we found the required agreements
      if (agreementIds.size >= 3) {
        this.swimlaneAgreements = agreementIds;
      }
    } catch (e: any) {
      console.error("Failed to load required agreements:", e);
      this.laneSetupError = `Failed to load the network's agreements: ${e.message}`;
    }
  }

  private async refreshGlobalDefinitionState() {
    try {
      await this.checkGlobalDefinitionExists();
    } catch (err) {
      console.error("Failed to refresh global definition state:", err);
    }
    this.requestUpdate();
  }

  static override styles = [
    ...ViewBase.styles,
    prototypeSubtabSectionStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        min-height: 0;
      }

      .view-title {
        color: #d4d4d4;
      }

      .prototype-container {
        background-color: transparent;
        border: none;
        border-radius: 0;
        width: 100%;
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        padding-bottom: 0;
      }

      .prototype-container .view-header,
      .prototype-nav {
        flex-shrink: 0;
      }

      .prototype-nav {
        padding: 12px;
        margin: 0 1rem;
        background-color: var(--sl-color-neutral-900);
        border: 1px solid var(--sl-color-neutral-600);
        border-radius: 8px;
        display: flex;
        align-items: center;
        justify-content: flex-start;
      }

      .nav-tabs {
        display: flex;
        gap: 10px;
        align-items: center;
        position: relative;
      }

      .active-indicator {
        position: absolute;
        bottom: 0px;
        height: 1.2px;
        background-color: var(--sl-color-neutral-0);
        transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
        z-index: 2;
        pointer-events: none;
      }

      .tab {
        display: flex;
        align-items: center;
        padding: 6px 16px 6px 16px;
        cursor: pointer;
        transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
        font-size: 16px;
        color: var(--sl-input-background-color);
        font-weight: 400;
        gap: 8px;
        position: relative;
        z-index: 1;
      }

      .tab:hover {
        background-color: #52525b8c;
        border-radius: var(--sl-border-radius-small);
      }

      .tab.active {
        color: var(--sl-color-neutral-0);
        font-weight: 590;
      }

      .tab sl-icon {
        font-size: 16px;
      }

      .prototype-content {
        /* Horizontal inset matches .prototype-nav margin so tab shells align with the nav bar */
        padding: var(--sl-spacing-large) 1rem 1rem;
        flex: 1;
        min-height: 0;
        overflow: hidden;
        display: flex;
        flex-direction: column;
      }

      .prototype-content > .fade-in-content {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }

      /* Full width under nav; same card surface as automation / Data Blobs */
      .prototype-tab-shell {
        max-width: none;
        width: 100%;
        margin: 0;
        box-sizing: border-box;
        background-color: var(--sl-color-neutral-700);
        border: 2px solid var(--sl-color-neutral-500);
        /* Match Build tab .two-column (8px) */
        border-radius: var(--unyt-dialog-panel-border-radius);
        padding: var(--sl-spacing-large);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
        flex: 1;
        min-height: 0;
        overflow-y: auto;
      }

      .prototype-tab-stack {
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-x-large);
      }

      /* Task Manager: zomecall-lists .queues-card carries the visible frame; hide shell chrome */
      .prototype-tab-shell.prototype-tab-shell--queues-flush {
        padding: 0;
        border: none;
        background: transparent;
        box-shadow: none;
        border-radius: 0;
      }

      /* Lane heading + description + controls share one stack row so tab-stack x-large gap
         does not sit between the description and the selector row */
      /* stretch cross-axis so h2 is full width and .prototype-section-heading border matches other tabs */
      .troubleshooting-lane-block {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        width: 100%;
      }

      .troubleshooting-lane-block .prototype-section-description {
        margin-bottom: 0;
      }

      .lane-setup-error {
        margin-top: var(--sl-spacing-small);
      }

      .troubleshooting-lane-controls {
        display: flex;
        align-items: center;
        justify-content: flex-start;
        gap: var(--sl-spacing-medium);
        flex-wrap: wrap;
        width: 100%;
        margin-top: var(--sl-spacing-small);
      }

      .prototype-controls {
        display: flex;
        gap: var(--sl-spacing-medium);
        margin-top: var(--sl-spacing-medium);
        flex-wrap: wrap;
      }

      .prototype-controls sl-button {
        min-width: 200px;
      }

      .config-selector-row {
        display: flex;
        align-items: center;
        gap: var(--sl-spacing-medium);
        margin-bottom: var(--sl-spacing-medium);
      }

      .config-selector-row label {
        color: var(--sl-color-neutral-200);
        font-weight: 500;
        min-width: 140px;
      }

      .config-selector-row lane-config-selector {
        flex: 1;
      }

      .warning-section {
        background-color: var(--sl-color-warning-900);
        border: 2px solid var(--sl-color-warning-500);
        border-radius: var(--sl-border-radius-medium);
        padding: var(--sl-spacing-medium);
        margin: var(--sl-spacing-large) auto;
        max-width: 800px;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
      }

      .warning-section h3 {
        color: var(--sl-color-warning-100);
        margin: 0 0 var(--sl-spacing-small) 0;
        font-size: 16px;
        font-weight: 600;
      }

      .warning-section p {
        color: var(--sl-color-warning-200);
        margin: 0;
        font-size: 14px;
      }
    `,
  ];

  override getTitle() {
    return getCopy("prototype-tools");
  }

  private handleSubTabChange(tab: string) {
    this.activeSubTab = tab;
  }

  private renderSubHeader() {
    return html`
      <nav class="prototype-nav">
        <div class="nav-tabs">
          <div
            class="active-indicator"
            style="left: ${this._indicatorStyle.left}; width: ${this._indicatorStyle
              .width}; opacity: ${this._indicatorStyle.opacity};"
          ></div>
          <div
            class="tab ${this.activeSubTab === "global-admin" ? "active" : ""}"
            @click=${() => this.handleSubTabChange("global-admin")}
          >
            ${getCopy("prototype-global-admin-tab")}
          </div>
          ${this.isProgenitor
            ? html`<div
                class="tab ${this.activeSubTab === "automation" ? "active" : ""}"
                @click=${() => this.handleSubTabChange("automation")}
              >
                Automation
              </div>`
            : ""}
          <div
            class="tab ${this.activeSubTab === "data-blobs" ? "active" : ""}"
            @click=${() => this.handleSubTabChange("data-blobs")}
          >
            ${getCopy("data-blobs")}
          </div>
          <div
            class="tab ${this.activeSubTab === "holo-home" ? "active" : ""}"
            @click=${() => this.handleSubTabChange("holo-home")}
          >
            ${getCopy("holo-home")}
          </div>
          <div
            class="tab ${this.activeSubTab === "troubleshooting" ? "active" : ""}"
            @click=${() => this.handleSubTabChange("troubleshooting")}
          >
            ${getCopy("troubleshooting")}
          </div>
          <div
            class="tab ${this.activeSubTab === "zomecall-lists" ? "active" : ""}"
            @click=${() => this.handleSubTabChange("zomecall-lists")}
          >
            ${getCopy("task-manager")}
          </div>
        </div>
      </nav>
    `;
  }

  override renderHeader() {
    return html``;
  }

  override renderContent() {
    if (this.initialLoading) {
      return html`
        <div class="loading-container">
          <div class="loading-dots">
            <span class="dot">.</span>
            <span class="dot">.</span>
            <span class="dot">.</span>
          </div>
        </div>
      `;
    }

    return html`
      <div class="prototype-container fade-in-content">
        <div class="view-header">
          <div class="view-title-container">
            <h1 class="view-title">${this.getTitle()}</h1>
            ${this.titleButtons()}
          </div>
        </div>
        ${this.renderSubHeader()}

        <div class="prototype-content">
          ${this.activeSubTab === "global-admin" ? this.renderGlobalAdminTab() : ""}
          ${this.activeSubTab === "automation" ? this.renderAutomationTab() : ""}
          ${this.activeSubTab === "data-blobs" ? this.renderDataBlobsTab() : ""}
          ${this.activeSubTab === "holo-home" ? this.renderHoloHomeTab() : ""}
          ${this.activeSubTab === "troubleshooting" ? this.renderTroubleshootingTab() : ""}
          ${this.activeSubTab === "zomecall-lists" ? this.renderZomecallListsTab() : ""}
        </div>
      </div>
    `;
  }

  private renderGlobalAdminTab() {
    return html`
      <div class="fade-in-content">
        <div class="prototype-tab-shell">
          <global-display
            @global-definition-updated=${this.refreshGlobalDefinitionState}
          ></global-display>
        </div>
      </div>
    `;
  }

  private renderAutomationTab() {
    return html`
      <div class="fade-in-content">
        <div class="prototype-tab-shell">
          <automation-view></automation-view>
        </div>
      </div>
    `;
  }

  private renderDataBlobsTab() {
    return html`
      <div class="fade-in-content">
        <div class="prototype-tab-shell prototype-tab-stack">
          <data-blob-form @data-blob-created=${() => this.refreshDataBlobs()}></data-blob-form>
          <data-blobs-list></data-blobs-list>
        </div>
      </div>
    `;
  }

  private refreshDataBlobs() {
    // Refresh the data blobs list when a new blob is created
    const dataBlobsList = this.shadowRoot?.querySelector("data-blobs-list");
    if (dataBlobsList) {
      (dataBlobsList as any).fetchDataBlobs();
    }
  }

  private renderHoloHomeTab() {
    return html`
      <div class="fade-in-content">
        <div class="prototype-tab-shell">
          <holo-hosting-host-view .client=${this.client}></holo-hosting-host-view>
        </div>
      </div>
    `;
  }

  private renderTroubleshootingTab() {
    return html`
      <div class="fade-in-content">
        <div class="prototype-tab-shell prototype-tab-stack">
          ${this.isProgenitor
            ? html`<div class="troubleshooting-lane-block">
                <h2 class="prototype-section-heading">Lane Configuration</h2>
                <p class="prototype-section-description">
                  Select a network template and initialize it.
                </p>
                <div class="troubleshooting-lane-controls">
                  <lane-config-selector
                    .onConfigSelected=${(configId: string) => {
                      this.selectedNetworkConfigId = configId;
                    }}
                  ></lane-config-selector>
                  <sl-button
                    variant="primary"
                    size="small"
                    ?loading=${this.swimlaneInitializing}
                    ?disabled=${!this.globalDefinitionExists || !this.selectedNetworkConfigId}
                    @click=${async () => {
                      if (!this.selectedNetworkConfigId) {
                        console.error("No network config selected");
                        return;
                      }

                      if (!this.swimlaneAgreements) {
                        console.log("Loading required agreements...");
                        await this.loadRequiredAgreements();
                      }

                      if (this.swimlaneAgreements) {
                        console.log("Initializing lane with config:", this.selectedNetworkConfigId);
                        this.swimlaneInitializing = true;
                        this.laneSetupError = "";
                        try {
                          await setupLanes(this.swimlaneAgreements);
                          console.log("Lane initialized successfully");
                        } catch (e: any) {
                          console.error("Failed to initialize lane:", e);
                          this.laneSetupError = `Failed to initialize the lane: ${e.message}`;
                        } finally {
                          this.swimlaneInitializing = false;
                        }
                      } else {
                        console.error("Required agreements not found");
                      }
                    }}
                  >
                    <sl-icon slot="prefix" library="material" name="settings"></sl-icon>
                    Initialize Lane
                  </sl-button>
                </div>
                ${this.laneSetupError
                  ? html`<sl-alert
                      variant="danger"
                      open
                      class="lane-setup-error"
                      data-testid="prototype-lane-setup-error"
                      >${this.laneSetupError}</sl-alert
                    >`
                  : ""}
              </div>`
            : ""}
          <troubleshooting-tools .client=${this.client}></troubleshooting-tools>
        </div>
      </div>
    `;
  }

  private renderZomecallListsTab() {
    return html`
      <div class="fade-in-content">
        <div class="prototype-tab-shell prototype-tab-shell--queues-flush">
          <zomecall-lists></zomecall-lists>
        </div>
      </div>
    `;
  }
}
