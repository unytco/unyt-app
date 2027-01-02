import { css, html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { AgentPubKeyB64 } from "@holochain/client";
import { SignalWatcher } from "@tnesh-stack/signals";
import page from "page";
import "./identicon/identicon-component";
import "@shoelace-style/shoelace/dist/components/dropdown/dropdown.js";
import "@shoelace-style/shoelace/dist/components/menu/menu.js";
import "@shoelace-style/shoelace/dist/components/menu-item/menu-item.js";
import { sharedVars } from "../styles/global-vars";
import { sharedStyles } from "../styles/global-css";
import { customVars } from "../styles/custom-vars";
import { customStyles } from "../styles/custom-css";
import { IS_CIRCULO_RELEASE, isTauriContext } from "../utils/conts";
import { getCopy } from "../copy/copy";
import { registerForLocaleRefresh } from "../copy/locale-refresh";
import { connectionService } from "../services";
import { UiMode, showDeveloperFeatures, showPrototypeFeatures } from "../services/ui-mode";
// import { isWeaveContext } from "@theweave/api";
import { ResponsiveController } from "../utils/responsive-controller";
import { BackPressController } from "../utils/back-press";

@customElement("navigation-bar")
export class NavigationBar extends SignalWatcher(LitElement) {
  private _responsive = new ResponsiveController(this);
  @property({ type: String }) activeTab = "transactions";
  @property({ type: Boolean }) isSidebarOpen = false;
  @property({ type: Number }) uiMode: UiMode = UiMode.Basic;
  @property({ type: Boolean }) isDashboard = false;
  // The onboarding home-dashboard has no client yet, so app-element feeds the boot-resolved key here
  // (from network-dashboard) to render the header identicon in the SAME slot as post-onboarding.
  @property({ type: String }) dashboardAgentKey = "";
  // True on the no-network onboarding start page (app-element passes !hasNetworks). The check-updates
  // button is suppressed there — not yet meaningful — while the identicon stays visible.
  @property({ type: Boolean }) onboardingCard = false;

  private get showDevTab() {
    return showDeveloperFeatures(this.uiMode);
  }

  private get showPrototypeTab() {
    return showPrototypeFeatures(this.uiMode);
  }

  /** Latched agent key for the header identicon — resolved and held in `willUpdate`.
   * Holds the last non-empty resolved key so a transient reconnect can never blank the
   * identicon (monotonic). */
  @state() private _lastAgentKey = "";
  @state() private agentKey: AgentPubKeyB64 = "";
  @state() private mobileMenuOpen = false;
  private _back = new BackPressController(
    this,
    () => this.mobileMenuOpen && !this.isDashboard,
    () => (this.mobileMenuOpen = false)
  );
  @state() private adminMenuOpen = false;
  @state() private _unsubLocale: (() => void) | null = null;
  @state() private _indicatorStyle = { left: "0px", width: "0px", opacity: "0" };
  private _resizeObserver: ResizeObserver | null = null;

  override async connectedCallback() {
    super.connectedCallback();
    window.addEventListener("resize", this._handleResize);
    // if (isWeaveContext()) {
    //   this.isMobile = false;
    // }
    this._unsubLocale = registerForLocaleRefresh(this);

    this._resizeObserver = new ResizeObserver(() => {
      this._updateIndicator();
    });
  }

  override firstUpdated() {
    const tabsContainer = this.shadowRoot?.querySelector(".tabs");
    if (tabsContainer) {
      this._resizeObserver?.observe(tabsContainer);
      this._observeTabs();
    }
    // Initial update
    this._updateIndicator();
  }

  private _observeTabs() {
    const tabs = this.shadowRoot?.querySelectorAll(".tab");
    tabs?.forEach(tab => this._resizeObserver?.observe(tab));
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("resize", this._handleResize);
    this._unsubLocale?.();
    this._resizeObserver?.disconnect();
  }

  private _handleResize = () => {
    if (this.mobileMenuOpen && !this._responsive.isMobile) {
      this.mobileMenuOpen = false;
    }
    this._updateIndicator();
  };

  /** Resolve the header identicon's agent key OUT of the render path and latch it
   * monotonically. Reading `connectionHealth` here subscribes this SignalWatcher —
   * its mixin tracks signal reads across the whole update lifecycle, `willUpdate`
   * included — so the identicon still appears the moment the client connects even
   * when the navbar mounted first. Precedence: an explicit `agentKey` (tests / future
   * callers), else the connection's cached pubkey (survives a reconnect nulling
   * `client`), else the boot-resolved dashboard key.
   *
   * The latch is the hardening: once a non-empty key has resolved, a transient empty
   * source (a reconnect nulling the pubkey cache, a health flip caught mid-read)
   * recomputes `key` to "" — we store only non-empty values, so the identicon can only
   * ever advance to a NEW key, never blank. Deriving this in `willUpdate` (not a
   * render-path getter) keeps the `@state` write out of render(), where mutating
   * reactive state is a Lit anti-pattern. */
  override willUpdate(changedProperties: Map<string, any>) {
    super.willUpdate(changedProperties);
    connectionService.connectionHealth.get(); // subscribe → re-render on connect
    const key = this.agentKey || connectionService.myPubKeyB64 || this.dashboardAgentKey || "";
    if (key) this._lastAgentKey = key;
  }

  override updated(changedProperties: Map<string, any>) {
    super.updated(changedProperties);
    if (changedProperties.has("uiMode")) {
      this._observeTabs();
    }

    if (changedProperties.has("activeTab") || changedProperties.has("uiMode")) {
      this._updateIndicator();
    }
  }

  private _updateIndicator() {
    if (this._responsive.isMobile) return;

    // Use task to ensure DOM is settled without the full frame delay of requestAnimationFrame
    setTimeout(() => {
      const activeTab = this.shadowRoot?.querySelector(".tab.active") as HTMLElement;
      const tabsContainer = this.shadowRoot?.querySelector(".tabs") as HTMLElement;

      if (activeTab && tabsContainer) {
        const tabRect = activeTab.getBoundingClientRect();
        const containerRect = tabsContainer.getBoundingClientRect();

        this._indicatorStyle = {
          left: `${tabRect.left - containerRect.left}px`,
          width: `${tabRect.width}px`,
          opacity: "1",
        };
      } else {
        this._indicatorStyle = { ...this._indicatorStyle, opacity: "0" };
      }
    }, 0);
  }

  static override styles = [
    sharedVars,
    sharedStyles,
    css`
      :host {
        display: flex;
        justify-content: space-between;
        color: var(--sl-color-neutral-0);
        font-family: var(--sl-font-sans);
        position: relative;
        top: 0;
        left: 0;
        right: 0;
        z-index: 1000;
        height: calc(60px + var(--app-safe-area-top));
        margin: 0 24px;
        padding-top: var(--app-safe-area-top);
      }

      .agent-sidebar-carot {
        font-size: 28px;
        color: var(--sl-color-neutral-100);
      }

      .navbar {
        display: flex;
        width: 100%;
        align-items: center;
        margin: 0;
        gap: 12px;
      }

      .left-section {
        display: flex;
        align-items: center;
        flex: 0 0 auto;
      }

      .logo {
        display: flex;
        align-items: center;
        font-size: 18px;
      }

      .logo-icon {
        height: 40px;
        border-radius: 5px;
        margin-left: 8px;
        margin-right: 18px;
        display: flex;
        align-items: center;
        justify-content: center;
        transform: rotate(-90deg);
        image-rendering: auto; /* Prevents blurriness */
      }

      .tabs {
        display: flex;
        gap: 8px;
        justify-content: center;
        flex: 1 1 auto;
        position: relative;
        min-width: 0;
      }

      .tab {
        display: flex;
        align-items: center;
        padding: 6px 14px;
        border-radius: 6px;
        cursor: pointer;
        transition:
          color 0.2s ease,
          background-color 0.2s ease;
        font-size: 16px;
        color: var(--sl-input-background-color);
        font-weight: 400;
        z-index: 2;
        position: relative;
        white-space: nowrap;
        font-family: inherit;
      }

      .tab:hover {
        background-color: rgba(128, 128, 136, 0.1);
        filter: brightness(1.5);
      }

      .tab.active {
        color: var(--sl-color-neutral-0);
        font-weight: 590;
      }

      sl-dropdown {
        display: flex;
        align-items: center;
      }

      sl-dropdown::part(panel) {
        background: var(--sl-color-neutral-800);
        border: 1px solid var(--sl-color-neutral-600);
        border-radius: 8px;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
      }

      sl-menu {
        background: transparent;
        color: var(--sl-color-neutral-0);
        border: none;
        padding: 4px;
      }

      sl-menu-item::part(base) {
        border-radius: 4px;
        color: var(--sl-color-neutral-0);
        transition: background-color 0.2s;
      }

      sl-menu-item::part(base):hover {
        background-color: var(--sl-color-neutral-700);
      }

      sl-menu-item.active::part(base) {
        background-color: var(--sl-color-neutral-600);
        font-weight: 590;
      }

      .active-indicator {
        position: absolute;
        top: 0;
        bottom: 0;
        background-color: var(--sl-color-neutral-500);
        border-radius: 6px;
        transition:
          left 0.3s cubic-bezier(0.4, 0, 0.2, 1),
          width 0.3s cubic-bezier(0.4, 0, 0.2, 1),
          opacity 0.3s cubic-bezier(0.4, 0, 0.2, 1);
        z-index: 0;
        pointer-events: none;
      }

      .right-section {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 16px;
        flex: 0 0 auto;
        margin-left: auto;
      }

      .dropdown-toggle {
        display: flex;
        align-items: center;
        gap: 2px;
        cursor: pointer;
        transition: all 0.2s ease;
        border-radius: 6px;
        padding: 4px 4px 4px 0;
      }

      .settings-button {
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        color: var(--sl-color-neutral-400);
        font-size: 23px;
        transition: color 0.15s ease;
      }

      .settings-button:hover {
        color: var(--sl-color-neutral-0);
      }

      .check-updates-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 40px;
        height: 40px;
        padding: 0;
        background: transparent;
        border: none;
        color: var(--sl-color-neutral-400);
        font-size: 22px;
        cursor: pointer;
        transition: color 0.15s ease;
      }

      .check-updates-btn:hover {
        color: var(--sl-color-neutral-0);
      }

      @media (max-width: 425px) {
        .check-updates-btn {
          width: 44px;
          height: 44px;
        }

        .settings-button {
          padding: 10px;
          margin: -10px;
        }
      }

      .user-button {
        display: flex;
        color: var(--sl-color-neutral-0);
        border: 1px solid;
        border-radius: 50%;
        height: 40px;
        width: 40px;
      }

      /* .user-button > img { */
      /* width: 40px; */
      /* } */

      #unyt-logo {
        font-size: 44px;
        position: relative;
        bottom: 0px;
        margin-right: 24px;
        margin-left: 0.4rem;
        cursor: pointer;
      }

      /* sl-icon fits its artwork to its content box, and this icon is 42 by 74. The content
         box takes those proportions at 36px tall, and padding makes up the 44px square the other
         header logos are clicked in. */
      #unyt-logo.holofuel-icon {
        width: calc(36px * 42 / 74);
        height: 36px;
        padding: 4px calc(44px - 36px * 42 / 74) 4px 0;
      }

      #circulo-logo {
        font-size: 60px;
        width: 125px; /* Override the width to make it visually larger */
        height: 50px; /* Set height to match the unyt logo visual size */
        position: relative;
        bottom: -3px;
        left: 5px;
        margin-right: 24px;
        cursor: pointer;
      }
      .hamburger-menu {
        display: none;
        align-items: center;
        justify-content: center;
        margin-right: 1rem;
        width: 40px;
        height: 40px;
        cursor: pointer;
        border-radius: 6px;
        color: var(--sl-color-neutral-0);
        transition: background-color 0.2s;
      }

      .hamburger-menu:hover {
        background-color: var(--sl-color-neutral-600);
      }

      .mobile-menu-dropdown {
        position: absolute;
        top: 3.5rem;
        left: 0px;
        background: var(--sl-color-neutral-800);
        border: 1px solid var(--sl-color-neutral-600);
        border-radius: 8px;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
        z-index: 1001;
        min-width: 200px;
      }

      .mobile-menu-item {
        display: flex;
        align-items: center;
        padding: 12px 16px;
        cursor: pointer;
        transition: background-color 0.2s;
        font-size: 16px;
        color: var(--sl-color-neutral-0);
        border-bottom: 1px solid var(--sl-color-neutral-700);
      }

      .mobile-menu-item:last-child {
        border-bottom: none;
      }

      .mobile-menu-item:hover {
        background-color: var(--sl-color-neutral-700);
      }

      .mobile-menu-item.active {
        background-color: var(--sl-color-neutral-600);
        font-weight: 590;
      }

      @media (max-width: 1100px) {
        :host {
          margin: 0 12px;
        }
      }

      /* Show hamburger menu on small screens (mobile) */
      @media (max-width: 600px) {
        :host {
          margin: 0 4px;
        }

        .tabs {
          display: none;
        }

        .hamburger-menu {
          display: flex;
        }

        .right-section {
          margin-right: 10px;
        }

        #unyt-logo {
          margin-right: 0;
        }

        #circulo-logo {
          margin-right: 0;
        }
      }

      @media (max-width: 425px) {
        :host {
          margin: 0 2px;
        }
      }
    `,
    customVars,
    customStyles,
  ];

  // private _handleDevModeChanged(e: CustomEvent) {
  //   this.showDevTab = e.detail.enabled;
  //   this.dispatchEvent(new CustomEvent('dev-mode-changed', {
  //     bubbles: true,
  //     composed: true,
  //     detail: { enabled: e.detail.enabled }
  //   }));
  // }

  // private _handleAdminModeDisabled() {
  //   this.showAdminTab = false;
  //   this.showDevTab = false;
  //   // If we're on admin or dev tab, switch to transactions
  //   if (this.activeTab === 'admin' || this.activeTab === 'dev') {
  //     this.handleTabChange('transactions');
  //   }
  //   this.dispatchEvent(new CustomEvent('admin-mode-disabled', { bubbles: true, composed: true }));
  // }

  private handleTabChange(tab: string) {
    // console.log("Window width:", window.innerWidth, window);

    this.activeTab = tab;
    this.mobileMenuOpen = false; // Close mobile menu when tab is selected
    // dispatch change-tab if mobile
    this.dispatchEvent(
      new CustomEvent("change-tab", { bubbles: true, composed: true, detail: { tab } })
    );
    page(`/${tab}`);
  }

  private toggleMobileMenu() {
    this.mobileMenuOpen = !this.mobileMenuOpen;
  }

  private toggleUserSidebar() {
    this.dispatchEvent(new CustomEvent("toggle-sidebar", { bubbles: true, composed: true }));
  }

  private _handleSettingsClick(e: Event) {
    e.stopPropagation();
    this.dispatchEvent(new CustomEvent("open-settings", { bubbles: true, composed: true }));
  }

  // The dashboard header's "check for updates" button. Opens the update / migration modal and lets
  // the shell run a fresh check — the modal shows the checking spinner, then the result (migration /
  // build / up-to-date / unreachable). Replaces the former transient hover-title hint.
  private _handleCheckForUpdates() {
    this.dispatchEvent(new CustomEvent("open-update-check", { bubbles: true, composed: true }));
  }

  override render() {
    const showNetworks = !IS_CIRCULO_RELEASE();
    const adminTabsCount = (this.showDevTab ? 1 : 0) + (this.showPrototypeTab ? 1 : 0); //  (showNetworks ? 1 : 0) +  (this.showDevTab ? 1 : 0) + (this.showPrototypeTab ? 1 : 0);
    const shouldCollapse =
      this._responsive.isDesktopNarrow && !this._responsive.isMobile && adminTabsCount > 1;

    return html`
      <div
        class="navbar"
        @click=${() => {
          this.dispatchEvent(new CustomEvent("click-navbar", { bubbles: true, composed: true }));
        }}
      >
        <div class="left-section">
          ${this.isDashboard
            ? ""
            : html`
                <div class="hamburger-menu" @click=${this.toggleMobileMenu}>
                  <sl-icon library="material" name="menu" style="font-size: 24px;"></sl-icon>
                </div>
              `}
          ${IS_CIRCULO_RELEASE()
            ? html`
                <sl-icon
                  name="circulo-logo"
                  id="circulo-logo"
                  library="unyt"
                  @click=${() => this.handleTabChange(isTauriContext() ? "apps" : "transactions")}
                ></sl-icon>
              `
            : this.isDashboard
              ? html`
                  <sl-icon
                    name="logo"
                    id="unyt-logo"
                    library="unyt"
                    @click=${() => this.handleTabChange("apps")}
                  ></sl-icon>
                `
              : html`
                  <sl-icon
                    name="holofuel-icon"
                    id="unyt-logo"
                    class="holofuel-icon"
                    library="unyt"
                    @click=${() => this.handleTabChange(isTauriContext() ? "apps" : "transactions")}
                  ></sl-icon>
                `}
        </div>

        <div class="tabs" style="${this.isDashboard ? "display:none" : ""}">
          <div
            class="active-indicator"
            style="left: ${this._indicatorStyle.left}; width: ${this._indicatorStyle
              .width}; opacity: ${this._indicatorStyle.opacity};"
          ></div>
          <div
            class="tab ${this.activeTab === "transactions" ? "active" : ""}"
            @click=${() => this.handleTabChange("transactions")}
          >
            ${getCopy("home")}
          </div>
          ${showNetworks
            ? html`
                <div
                  class="tab ${this.activeTab === "admin" ? "active" : ""}"
                  @click=${() => this.handleTabChange("admin")}
                >
                  ${getCopy("networks")}
                </div>
              `
            : ""}
          ${shouldCollapse
            ? html`
                <sl-dropdown hoist>
                  <div
                    slot="trigger"
                    class="tab ${["dev", "prototype"].includes(this.activeTab) ? "active" : ""}"
                  >
                    <span>${getCopy("advanced")}</span>
                    <sl-icon
                      library="material"
                      name="arrow_drop_down"
                      style="margin-left: 4px;"
                    ></sl-icon>
                  </div>
                  <sl-menu>
                    ${this.showDevTab
                      ? html`
                          <sl-menu-item
                            class="${this.activeTab === "dev" ? "active" : ""}"
                            @click=${() => this.handleTabChange("dev")}
                          >
                            ${getCopy("build")}
                          </sl-menu-item>
                        `
                      : ""}
                    ${this.showPrototypeTab
                      ? html`
                          <sl-menu-item
                            class="${this.activeTab === "prototype" ? "active" : ""}"
                            @click=${() => this.handleTabChange("prototype")}
                          >
                            ${getCopy("prototype")}
                          </sl-menu-item>
                        `
                      : ""}
                  </sl-menu>
                </sl-dropdown>
              `
            : html`
                ${this.showDevTab
                  ? html`
                      <div
                        class="tab ${this.activeTab === "dev" ? "active" : ""}"
                        @click=${() => this.handleTabChange("dev")}
                      >
                        ${getCopy("build")}
                      </div>
                    `
                  : ""}
                ${this.showPrototypeTab
                  ? html`
                      <div
                        class="tab ${this.activeTab === "prototype" ? "active" : ""}"
                        @click=${() => this.handleTabChange("prototype")}
                      >
                        ${getCopy("prototype")}
                      </div>
                    `
                  : ""}
              `}
        </div>

        <div class="right-section">
          <div
            class="dropdown-toggle"
            @click=${this.isDashboard ? undefined : this.toggleUserSidebar}
          >
            ${this._responsive.isMobile || this.isDashboard
              ? ""
              : html`<ledger-status></ledger-status>`}
            ${this.isDashboard
              ? ""
              : html`<sl-icon
                  library="material"
                  name="arrow_drop_down"
                  class="agent-sidebar-carot"
                  style="transform: rotate(${this.isSidebarOpen
                    ? "180deg"
                    : "0deg"}); transition: transform 0.2s;"
                />`}
          </div>

          ${this.isDashboard
            ? ""
            : html`
                <div class="settings-button" @click=${this._handleSettingsClick}>
                  <sl-icon library="material" name="settings"></sl-icon>
                </div>
              `}
          ${this.isDashboard && !this.onboardingCard
            ? html`
                <button
                  class="check-updates-btn"
                  data-testid="unyt-check-updates"
                  title="Check for updates"
                  @click=${this._handleCheckForUpdates}
                >
                  <sl-icon library="material" name="download"></sl-icon>
                </button>
              `
            : ""}
          ${this._lastAgentKey
            ? html`
                <div class="user-button">
                  <identicon-component
                    pubkey=${this._lastAgentKey}
                    size="40"
                    avatarType="discs"
                  ></identicon-component>
                </div>
              `
            : ""}
        </div>
      </div>

      ${this.mobileMenuOpen && !this.isDashboard
        ? html`
            <div class="mobile-menu-dropdown">
              <div
                class="mobile-menu-item ${this.activeTab === "transactions" ? "active" : ""}"
                @click=${() => this.handleTabChange("transactions")}
              >
                ${getCopy("home")}
              </div>
              ${!IS_CIRCULO_RELEASE()
                ? html`
                    <div
                      class="mobile-menu-item ${this.activeTab === "admin" ? "active" : ""}"
                      @click=${() => this.handleTabChange("admin")}
                    >
                      ${getCopy("networks")}
                    </div>
                  `
                : ""}
              ${this.showDevTab
                ? html`
                    <div
                      class="mobile-menu-item ${this.activeTab === "dev" ? "active" : ""}"
                      @click=${() => this.handleTabChange("dev")}
                    >
                      ${getCopy("build")}
                    </div>
                  `
                : ""}
              ${this.showPrototypeTab
                ? html`
                    <div
                      class="mobile-menu-item ${this.activeTab === "prototype" ? "active" : ""}"
                      @click=${() => this.handleTabChange("prototype")}
                    >
                      ${getCopy("prototype")}
                    </div>
                  `
                : ""}
            </div>
          `
        : ""}
    `;
  }
}
