import { encodeHashToBase64 } from "@holochain/client";
import { SignalWatcher } from "@tnesh-stack/signals";
import { Task } from "@lit/task";
import "@shoelace-style/shoelace/dist/components/button-group/button-group.js";
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import "@shoelace-style/shoelace/dist/components/icon-button/icon-button.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/input/input.js";
import "@shoelace-style/shoelace/dist/components/option/option.js";
import "@shoelace-style/shoelace/dist/components/select/select.js";
import "@shoelace-style/shoelace/dist/components/switch/switch.js";
import "@shoelace-style/shoelace/dist/components/tooltip/tooltip.js";
import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { CopyController } from "../utils/copy-controller";
import { getCopy } from "../copy/copy";
import {
  buildReferenceCurrencyState,
  type ReferenceCurrencyOption,
} from "../constants/fiat-currencies";
import { getLocale, setLocale, type Locale } from "../copy/locale-store";
import { DnaInfo, connectionService, dnaService } from "../services";
import { agentSettingsDB } from "../services/db/agent-settings-db";
import { devFeaturesEnabled } from "../services/dev-features";
import { HeldContactsScope } from "../services/db/held-contacts";
import { UiMode } from "../services/ui-mode";
import { customStyles } from "../styles/custom-css";
import { sharedStyles } from "../styles/global-css";
import { truncateHash } from "../utils/formatters";
import { offersVoucherRedemption } from "../services/voucher-service";
import type { ConversionSheetExt } from "../types/conversion";
import type { Contact } from "../types/contacts";
import "./prototype/prototype-password-modal";
import "./identicon/identicon-component";
import "./contacts/all-contacts";
import "./vouchers/vouchers-panel";
import "./vouchers/redeem-voucher";
import { VoucherSession } from "./vouchers/voucher-session";
import { settingsTabStyles } from "./settings-tab-css";

const ADDRESS_CONTROL = "agent-address";
const DNA_CONTROL = "dna-hash";

type SettingsTab = "agent" | "preferences" | "vouchers" | "about";

/** The tab row, in order. Vouchers shows only where `offersVoucherRedemption` allows it. */
const TABS: { id: SettingsTab; icon: string; label: () => string }[] = [
  { id: "agent", icon: "groups", label: () => getCopy("contacts-tab") },
  { id: "preferences", icon: "settings", label: () => getCopy("options-tab") },
  { id: "vouchers", icon: "redeem", label: () => getCopy("vouchers-tab") },
  { id: "about", icon: "info", label: () => getCopy("about-tab") },
];

@customElement("settings-dialog")
export class SettingsDialog extends SignalWatcher(LitElement) {
  @property({ type: Boolean }) isOpen: boolean = false;
  @property({ type: String }) networkName: string = "";
  @state() private uiMode: UiMode = UiMode.Basic;
  @state() private ctrlPressCount: number = 0;
  @state() private dnaInfo: DnaInfo = {
    version: "unknown version",
    dnaHash: "unknown dna",
    fullDnaHash: null,
    appName: "Unyt App",
  };
  @state() private showPrototypeSwitch: boolean = false;
  @state() private prototypeAccessGranted: boolean = false;
  @state() private isPrototypeMode: boolean = false;
  @state() private showPrototypeModal: boolean = false;
  @state() private locale: Locale = getLocale();
  private _copy = new CopyController(this);
  @state() private autoCompleteEnabled: boolean = true;
  @state() private showBalancesInPreferredCurrency: boolean = false;
  @state() private referenceCurrency: string = "USD";
  @state() private referenceCurrencyOptions: ReferenceCurrencyOption[] = [
    { code: "USD", name: "US Dollar", source: "fallback" },
  ];
  @state() private referenceCurrencyEditable: boolean = false;
  @state() private referenceCurrencySource: "sheet" | "fallback-usd" = "fallback-usd";

  @state() private _activeTab: SettingsTab | "contacts-view" = "agent";
  @state() private _contactSearch = "";
  @state() private _contactSearchResults: Contact[] = [];
  @state() private _searchFocused = false;
  @state() private _contactsViewPubkey: string | undefined;
  @state() private _contactsViewMode: "list" | "form" = "list";
  @state() private _deleteAllDialog = false;
  @state() private _deleteAllCount = 0;
  @state() private _contactSavedDialog = false;
  @state() private _contactSavedName = "";
  @state() private _redeemVoucherOpen = false;
  private _vouchers = new VoucherSession();

  // Agent Details state
  @state() private agentAddress = "";
  @state() private agentAddressShort = "";
  @state() private nameChangeEnabled = false;
  @state() private contacts: Contact[] = [];
  private _heldScope = new HeldContactsScope();

  private get _heldContacts(): Contact[] {
    return this._heldScope.stale ? [] : this.contacts;
  }
  @state() private agentName = "";
  @state() private _isNameTruncated = false;

  constructor() {
    super();
    this._handleKeyDown = this._handleKeyDown.bind(this);
  }

  override async connectedCallback() {
    super.connectedCallback();
    this._addKeyListeners();
    document.addEventListener("click", this._handleSearchClickOutside);
    try {
      this.dnaInfo = await dnaService.getDnaInfo();

      const settings = await agentSettingsDB.getSettings();
      this.uiMode = settings.uiMode ?? UiMode.Basic;
      this.isPrototypeMode = settings.prototypeMode || false;
      this.prototypeAccessGranted = settings.prototypeAccessGranted || false;
      this.showPrototypeSwitch = this.isPrototypeMode || this.prototypeAccessGranted;
      this.autoCompleteEnabled = settings.autoCompleteTransactions ?? true;
      this.showBalancesInPreferredCurrency = settings.showBalancesInPreferredCurrency ?? false;
      this.referenceCurrency = settings.referenceCurrency ?? "USD";
      this.agentName = settings.name || "";
      await this._refreshReferenceCurrencyState();
    } catch (err) {
      console.error("Failed to initialize settings dialog:", err);
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._removeKeyListeners();
    document.removeEventListener("click", this._handleSearchClickOutside);
  }

  private _addKeyListeners() {
    window.addEventListener("keydown", this._handleKeyDown);
  }

  private _removeKeyListeners() {
    window.removeEventListener("keydown", this._handleKeyDown);
  }

  private _handleKeyDown(e: KeyboardEvent) {
    if (!this.isOpen || !devFeaturesEnabled()) return;
    if (e.key === "Control" && !e.repeat) {
      this.ctrlPressCount++;
      if (this.ctrlPressCount >= 6) {
        this.showPrototypeModal = true;
      }
    }
  }

  private _handleKeyUp(_e: KeyboardEvent) {
    // No longer resetting ctrlPressCount here
  }

  private async _setUiMode(newMode: UiMode) {
    this.uiMode = newMode;
    try {
      await agentSettingsDB.setUiMode(newMode);
      connectionService.unytStore?.agentSettings.refresh().catch(() => {});
      this.dispatchEvent(
        new CustomEvent("ui-mode-changed", {
          bubbles: true,
          composed: true,
          detail: { mode: newMode },
        })
      );
    } catch (err) {
      console.error("Failed to set UI mode:", err);
    }
  }

  private _handlePrototypeModalClosed() {
    this.showPrototypeModal = false;
    this.ctrlPressCount = 0;
    this.requestUpdate();
  }

  private async _handlePrototypeAccessGranted() {
    this.showPrototypeModal = false;
    this.ctrlPressCount = 0;
    this.prototypeAccessGranted = true;
    this.showPrototypeSwitch = true;
    try {
      await agentSettingsDB.savePrototypeAccessGranted(true);
      connectionService.unytStore?.agentSettings.refresh().catch(() => {});
    } catch (err) {
      console.error("Failed to save prototype access:", err);
    }
  }

  private async _handleLocaleChange(e: Event) {
    const select = e.target as HTMLSelectElement;
    setLocale(select.value as Locale);
    try {
      await agentSettingsDB.saveLocale(select.value as Locale);
      connectionService.unytStore?.agentSettings.refresh().catch(() => {});
      this.dispatchEvent(
        new CustomEvent("locale-changed", {
          bubbles: true,
          composed: true,
          detail: { locale: this.locale },
        })
      );
    } catch (err) {
      console.error("Failed to save locale:", err);
    }
    this.requestUpdate();
  }

  private async _handleAutoCompleteToggle(e: Event) {
    const input = e.target as HTMLInputElement;
    this.autoCompleteEnabled = input.checked;
    try {
      await agentSettingsDB.toggleAutoCompleteTransactions(this.autoCompleteEnabled);
      connectionService.unytStore?.agentSettings.refresh().catch(() => {});
      this.dispatchEvent(
        new CustomEvent("auto-complete-changed", {
          bubbles: true,
          composed: true,
          detail: { enabled: this.autoCompleteEnabled },
        })
      );
    } catch (err) {
      console.error("Failed to toggle auto-complete:", err);
    }
  }

  private async _handleShowBalancesToggle(e: Event) {
    const input = e.target as HTMLInputElement;
    this.showBalancesInPreferredCurrency = input.checked;
    try {
      await agentSettingsDB.toggleShowBalancesInPreferredCurrency(
        this.showBalancesInPreferredCurrency
      );
      connectionService.unytStore?.agentSettings.refresh().catch(() => {});
      this.dispatchEvent(
        new CustomEvent("show-balances-changed", {
          bubbles: true,
          composed: true,
          detail: { enabled: this.showBalancesInPreferredCurrency },
        })
      );
    } catch (err) {
      console.error("Failed to toggle show balances in preferred currency:", err);
    }
  }

  private async _handleReferenceCurrencyChange(e: Event) {
    const select = e.target as HTMLSelectElement;
    const code = select.value;
    this.referenceCurrency = code;
    try {
      await agentSettingsDB.saveReferenceCurrency(code);
      connectionService.unytStore?.agentSettings.refresh().catch(() => {});
    } catch (err) {
      console.error("Failed to save reference currency:", err);
    }
  }

  private _getLatestConversionSheetFromStore(): ConversionSheetExt | null {
    const result = connectionService.unytStore?.latestConversionSheet.get();
    if (result?.status !== "completed" || !Array.isArray(result.value) || result.value.length === 0)
      return null;
    return result.value[0] as ConversionSheetExt;
  }

  private async _refreshReferenceCurrencyState() {
    const existing = connectionService.unytStore?.latestConversionSheet.get();
    if (!existing || existing.status !== "completed") {
      await connectionService.unytStore?.latestConversionSheet.refresh().catch(() => {});
    }

    const sheet = this._getLatestConversionSheetFromStore();
    const state = buildReferenceCurrencyState(sheet, this.referenceCurrency);
    this.referenceCurrencyOptions = state.options;
    this.referenceCurrencyEditable = state.editable;
    this.referenceCurrencySource = state.source;

    if (!state.editable) {
      if (this.referenceCurrency !== "USD") {
        this.referenceCurrency = "USD";
        try {
          await agentSettingsDB.saveReferenceCurrency("USD");
          connectionService.unytStore?.agentSettings.refresh().catch(() => {});
        } catch (err) {
          console.error("Failed to enforce USD reference currency fallback:", err);
        }
      }
      if (this.showBalancesInPreferredCurrency) {
        this.showBalancesInPreferredCurrency = false;
        try {
          await agentSettingsDB.toggleShowBalancesInPreferredCurrency(false);
          connectionService.unytStore?.agentSettings.refresh().catch(() => {});
        } catch (err) {
          console.error("Failed to disable show balances toggle:", err);
        }
      }
    }
  }

  private _settingsTask = new Task(this, {
    args: () => [this.isOpen] as const,
    task: async ([isOpen]) => {
      if (!isOpen) return;
      const settings = await agentSettingsDB.getSettings();
      this.uiMode = settings.uiMode ?? UiMode.Basic;
      this.prototypeAccessGranted = settings.prototypeAccessGranted || false;
      this.showPrototypeSwitch = this.prototypeAccessGranted;
      this.autoCompleteEnabled = settings.autoCompleteTransactions ?? true;
      this.showBalancesInPreferredCurrency = settings.showBalancesInPreferredCurrency ?? false;
      this.referenceCurrency = settings.referenceCurrency ?? "USD";
      this.agentName = settings.name || "";
      await this._refreshReferenceCurrencyState();
      await this._loadAgentInfo();
    },
    autoRun: true,
  });

  /** Hold the agent key the moment it is knowable, ahead of everything the settings
   * task awaits. Reading `connectionHealth` is what subscribes this watcher, so the
   * key re-resolves when the connection returns. */
  override willUpdate(changedProperties: Map<string, unknown>) {
    super.willUpdate(changedProperties);
    connectionService.connectionHealth.get();
    const key = connectionService.myPubKeyB64;
    if (key) {
      this.agentAddress = key;
      this.agentAddressShort = truncateHash(key);
    }
  }

  private async _loadAgentInfo() {
    try {
      const settings = await agentSettingsDB.getSettings();
      this.agentName = settings.name || "";
      this.contacts = await this._heldScope.load();
    } catch (error) {
      console.error("Error loading agent info:", error);
    }
  }

  private async _copyAddressToClipboard() {
    if (!this.agentAddress) return;
    await this._copy.copy(this.agentAddress, { key: ADDRESS_CONTROL, context: "agent address" });
  }

  private _handleDialogOpen() {
    this.dispatchEvent(new CustomEvent("collapse-sidebar", { bubbles: true, composed: true }));
    this.ctrlPressCount = 0;
    this._addKeyListeners();
  }

  private _handleDialogClose() {
    this.dispatchEvent(new CustomEvent("collapse-sidebar", { bubbles: true, composed: true }));
    this.dispatchEvent(new CustomEvent("close-settings", { bubbles: true, composed: true }));
    this.isOpen = false;
    this._activeTab = "agent";
    this._contactSearch = "";
    this._contactSearchResults = [];
    this._searchFocused = false;
    this._deleteAllDialog = false;
    this._contactSavedDialog = false;
    this._redeemVoucherOpen = false;
    this.ctrlPressCount = 0;
    this.showPrototypeModal = false;
    this.nameChangeEnabled = false;
    this._activeTab = "agent";
    this._removeKeyListeners();
  }

  private async _copyDnaToClipboard() {
    if (!this.dnaInfo.fullDnaHash) {
      console.error("Full DNA hash is not available");
      return;
    }
    await this._copy.copy(encodeHashToBase64(this.dnaInfo.fullDnaHash), {
      key: DNA_CONTROL,
      context: "DNA hash",
    });
  }

  private _handleAccordionShow(e: Event) {
    const target = e.target as HTMLElement;
    if (target.tagName !== "SL-DETAILS") return;
    const allDetails = this.shadowRoot?.querySelectorAll(".tab-content sl-details");
    allDetails?.forEach(d => {
      if (d !== target) (d as any).open = false;
    });
  }

  private _handleContactSearch(e: Event) {
    const value = ((e.target as HTMLInputElement)?.value || "").toLowerCase();
    this._contactSearch = value;
    this._contactSearchResults = value
      ? this._heldContacts.filter(
          c => c.name.toLowerCase().includes(value) || c.pubkey.toLowerCase().includes(value)
        )
      : [];
  }

  private _openContactFromSearch(pubkey: string) {
    this._contactSearch = "";
    this._searchFocused = false;
    const input = this.shadowRoot?.querySelector(".contact-search-input") as any;
    if (input) input.value = "";
    this._contactsViewPubkey = pubkey;
    this._contactsViewMode = "form";
    this._activeTab = "contacts-view";
  }

  private _handleSearchClickOutside = (e: MouseEvent) => {
    const wrapper = this.shadowRoot?.querySelector(".contact-search-wrapper");
    if (wrapper && !e.composedPath().includes(wrapper)) {
      this._searchFocused = false;
    }
  };

  private _handleOpenContacts() {
    this._contactsViewPubkey = undefined;
    this._contactsViewMode = "list";
    this._activeTab = "contacts-view";
  }

  private _handleAddContact() {
    this._contactsViewPubkey = undefined;
    this._contactsViewMode = "form";
    this._activeTab = "contacts-view";
  }

  override updated() {
    const nameEl = this.shadowRoot?.querySelector(".agent-name-display") as HTMLElement;
    if (nameEl) {
      const truncated = nameEl.scrollHeight > nameEl.clientHeight;
      if (truncated !== this._isNameTruncated) this._isNameTruncated = truncated;
    }
  }

  /** A tab opens on click. The Vouchers tab loads the list each time it opens. */
  private _openTab(tab: SettingsTab) {
    if (tab === "vouchers" && this._activeTab !== "vouchers") void this._vouchers.open();
    this._activeTab = tab;
  }

  override render() {
    const offersVouchers = offersVoucherRedemption(this.networkName);
    const tabs = offersVouchers ? TABS : TABS.filter(tab => tab.id !== "vouchers");
    // The contacts page slides over the tabs and leaves the first behind it; a tab the network
    // no longer offers falls back to the first.
    const shownTab = tabs.some(tab => tab.id === this._activeTab) ? this._activeTab : "agent";
    return html`
      <sl-dialog
        class="settings-dialog"
        ?open=${this.isOpen}
        @sl-after-show=${(e: Event) => {
          if ((e.target as HTMLElement).tagName === "SL-DIALOG") {
            this._handleDialogOpen();
          }
        }}
        @sl-after-hide=${(e: Event) => {
          if ((e.target as HTMLElement).tagName === "SL-DIALOG") {
            this._handleDialogClose();
          }
        }}
      >
        <div class="modal-body">
          <div
            class="vertical-slider ${this._activeTab === "contacts-view" ? "contacts-active" : ""}"
          >
            <div class="vslide-page settings-page">
              <div class="settings-header">
                <h1>${getCopy("agent-settings")}</h1>
              </div>

              <div class="profile-section">
                <div class="profile-identicon" @click=${this._copyAddressToClipboard}>
                  <sl-tooltip
                    content=${this._copy.copiedIs(ADDRESS_CONTROL)
                      ? getCopy("copied")
                      : getCopy("click-to-copy")}
                    placement="bottom"
                    hoist
                  >
                    <identicon-component
                      .pubkey=${this.agentAddress}
                      .copied=${this._copy.copiedIs(ADDRESS_CONTROL)}
                      size="120"
                      static
                    ></identicon-component>
                  </sl-tooltip>
                </div>
                <div class="profile-info">
                  <div class="profile-hash" @click=${this._copyAddressToClipboard}>
                    <sl-tooltip
                      content=${this._copy.copiedIs(ADDRESS_CONTROL)
                        ? getCopy("copied")
                        : this.agentAddress}
                      placement="bottom"
                      hoist
                    >
                      <span class="hash-value hash-full"
                        >${this.agentAddress.slice(0, -6)}<strong
                          >${this.agentAddress.slice(-6)}</strong
                        ></span
                      >
                      <span class="hash-value hash-short"
                        >${this.agentAddressShort.slice(0, -6)}<strong
                          >${this.agentAddressShort.slice(-6)}</strong
                        ></span
                      >
                    </sl-tooltip>
                  </div>
                  <div
                    class="profile-name"
                    @click=${() => {
                      this.nameChangeEnabled = true;
                      requestAnimationFrame(() => {
                        const input = this.shadowRoot?.querySelector(
                          ".agent-name-input"
                        ) as HTMLInputElement;
                        input?.focus();
                      });
                    }}
                  >
                    ${!this.nameChangeEnabled
                      ? html`
                          ${this._isNameTruncated
                            ? html`<sl-tooltip
                                content=${this.agentName || getCopy("name-default")}
                                placement="bottom"
                                hoist
                              >
                                <span
                                  class="agent-name-display ${!this.agentName
                                    ? "default-name"
                                    : ""}"
                                >
                                  ${this.agentName || getCopy("name-default")}
                                </span>
                              </sl-tooltip>`
                            : html`<span
                                class="agent-name-display ${!this.agentName ? "default-name" : ""}"
                              >
                                ${this.agentName || getCopy("name-default")}
                              </span>`}
                        `
                      : html`
                          <input
                            class="agent-name-input focused"
                            style="width: 100%"
                            type="text"
                            placeholder=${getCopy("name-default")}
                            .value=${this.agentName}
                            @click=${(e: MouseEvent) => {
                              e.stopPropagation();
                            }}
                            @blur=${async (e: FocusEvent) => {
                              const input = e.target as HTMLInputElement;
                              try {
                                if (!input.dataset["cancelled"]) {
                                  await agentSettingsDB.saveName(input.value.trim());
                                  connectionService.unytStore?.agentSettings
                                    .refresh()
                                    .catch(err => {
                                      console.warn("Failed to refresh agent settings signal:", err);
                                    });
                                  this.agentName = input.value.trim();
                                }
                              } catch (err) {
                                console.error("Failed to save name:", err);
                              }
                              this.nameChangeEnabled = false;
                              if (input.dataset["cancelled"]) delete input.dataset["cancelled"];
                            }}
                            @keydown=${async (e: KeyboardEvent) => {
                              try {
                                const input = e.target as HTMLInputElement;
                                if (e.key === "Enter") {
                                  input.blur();
                                }
                                if (e.key === "Escape") {
                                  input.dataset["cancelled"] = "true";
                                  input.value = this.agentName;
                                  input.blur();
                                }
                              } catch (err) {
                                console.error("Error handling keydown:", err);
                              }
                            }}
                          />
                        `}
                    <span class="edit-icon-wrap ${this.nameChangeEnabled ? "hidden" : ""}">
                      <sl-tooltip content=${getCopy("edit-your-name")} placement="bottom" hoist>
                        <sl-icon library="material" name="edit" class="edit-icon"></sl-icon>
                      </sl-tooltip>
                    </span>
                  </div>
                </div>
              </div>

              <div class="tab-nav ${this._activeTab === "contacts-view" ? "hidden" : ""}">
                ${tabs.map(
                  tab => html`
                    <button
                      class="tab-btn ${shownTab === tab.id ? "active" : ""}"
                      data-tab=${tab.id}
                      @click=${() => this._openTab(tab.id)}
                    >
                      <sl-icon library="material" name=${tab.icon}></sl-icon>${tab.label()}
                    </button>
                  `
                )}
              </div>

              <div
                class="sliding-container"
                style="--panels: ${tabs.length}; --index: ${tabs.findIndex(
                  tab => tab.id === shownTab
                )};"
              >
                <div class="view-panel">
                  <div class="tab-content">
                    <div class="contact-buttons">
                      <sl-button variant="success" size="small" @click=${this._handleAddContact}>
                        ${getCopy("add-contact")}
                      </sl-button>
                      <sl-button
                        variant="success"
                        size="small"
                        outline
                        @click=${this._handleOpenContacts}
                      >
                        ${getCopy("see-contacts")}
                      </sl-button>
                    </div>

                    <div class="contact-search-wrapper">
                      <sl-input
                        clearable
                        size="small"
                        type="text"
                        placeholder=${getCopy("search-contacts")}
                        class="contact-search-input"
                        @sl-input=${this._handleContactSearch}
                        @focus=${() => (this._searchFocused = true)}
                        @sl-clear=${() => {
                          this._contactSearch = "";
                          this._contactSearchResults = [];
                        }}
                      >
                        <sl-icon slot="prefix" name="search" library="material"></sl-icon>
                      </sl-input>
                      ${this._searchFocused &&
                      this._contactSearch &&
                      (this._heldScope.resolved || this._contactSearchResults.length > 0)
                        ? html`
                            <div class="search-dropdown">
                              ${this._contactSearchResults.length === 0
                                ? html`<div class="search-no-results">
                                    ${getCopy("no-matching-contacts")}
                                  </div>`
                                : this._contactSearchResults.map(
                                    c =>
                                      html` <div
                                        class="search-result-row"
                                        @click=${() => this._openContactFromSearch(c.pubkey)}
                                      >
                                        <identicon-component
                                          pubkey=${c.pubkey}
                                          size="28"
                                          avatarType="discs"
                                          .circle=${true}
                                        ></identicon-component>
                                        <div class="search-result-text">
                                          <span class="search-result-name">${c.name}</span>
                                          <span class="search-result-key"
                                            >${truncateHash(c.pubkey)}</span
                                          >
                                        </div>
                                      </div>`
                                  )}
                            </div>
                          `
                        : ""}
                    </div>

                    <div class="settings-contact-notice">
                      <sl-icon name="info" library="material"></sl-icon>
                      <div>
                        <p>
                          ${getCopy("add-contact-alternate-network-notice-prefix")}
                          <a
                            href="#"
                            class="notice-link"
                            @click=${(e: Event) => {
                              e.preventDefault();
                              this.dispatchEvent(
                                new CustomEvent("open-transfer-in", {
                                  bubbles: true,
                                  composed: true,
                                })
                              );
                            }}
                            >${getCopy("transfer-in")}</a
                          >
                          or
                          <a
                            href="#"
                            class="notice-link"
                            @click=${(e: Event) => {
                              e.preventDefault();
                              this.dispatchEvent(
                                new CustomEvent("open-transfer-out", {
                                  bubbles: true,
                                  composed: true,
                                })
                              );
                            }}
                            >${getCopy("transfer-out")}</a
                          >
                          ${getCopy("add-contact-alternate-network-notice-suffix")}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                <div class="view-panel">
                  <div class="tab-content">
                    <sl-details
                      summary=${getCopy("preferences")}
                      open
                      @sl-show=${this._handleAccordionShow}
                    >
                      <div class="accordion-body">
                        <sl-select
                          id="locale-select"
                          label=${getCopy("select-language")}
                          value=${this.locale}
                          size="small"
                          hoist
                          @sl-after-hide=${(e: CustomEvent) => {
                            e.stopPropagation();
                          }}
                          @sl-change=${this._handleLocaleChange}
                        >
                          <sl-option value="en-US">English</sl-option>
                          <sl-option value="tr-TR">Türkçe</sl-option>
                          <sl-option value="ru-RU">Русский</sl-option>
                          <sl-option value="it-IT">Italiano</sl-option>
                          <sl-option value="de-DE">Deutsch</sl-option>
                          <sl-option value="fr-FR">Français</sl-option>
                          <sl-option value="es-ES">Español</sl-option>
                          <sl-option value="nl-NL">Nederlands</sl-option>
                        </sl-select>

                        <sl-select
                          id="reference-currency-select"
                          class="reference-currency-select"
                          label=${getCopy("reference-currency")}
                          value=${this.referenceCurrency}
                          ?disabled=${!this.referenceCurrencyEditable}
                          size="small"
                          hoist
                          @sl-change=${this._handleReferenceCurrencyChange}
                        >
                          ${this.referenceCurrencySource === "fallback-usd"
                            ? html`<sl-option value="USD">—</sl-option>`
                            : this.referenceCurrencyOptions.map(
                                c => html`
                                  <sl-option value=${c.code}>
                                    ${c.code}
                                    (${c.name})${c.source === "fallback"
                                      ? getCopy("api-fallback-label")
                                      : ""}
                                  </sl-option>
                                `
                              )}
                        </sl-select>
                        ${this.referenceCurrencySource === "fallback-usd"
                          ? html`
                              <div class="settings-help-text">
                                ${getCopy("conversion-sheet-unavailable")}
                              </div>
                            `
                          : ""}

                        <sl-switch
                          id="show-balances-checkbox"
                          size="small"
                          ?checked=${this.showBalancesInPreferredCurrency}
                          ?disabled=${this.referenceCurrencySource === "fallback-usd"}
                          @sl-change=${this._handleShowBalancesToggle}
                        >
                          <span>${getCopy("show-balances-preferred-currency")}</span>
                        </sl-switch>
                        ${this.referenceCurrencySource === "fallback-usd"
                          ? html`<div class="settings-help-text">
                              ${getCopy("requires-conversion-sheet")}
                            </div>`
                          : ""}

                        <sl-switch
                          id="auto-complete-checkbox"
                          size="small"
                          ?checked=${this.autoCompleteEnabled}
                          @sl-change=${this._handleAutoCompleteToggle}
                        >
                          <span>${getCopy("auto-complete-transactions")}</span>
                        </sl-switch>
                      </div>
                    </sl-details>

                    ${this.prototypeAccessGranted
                      ? html` <sl-details
                          summary=${getCopy("modes")}
                          @sl-show=${this._handleAccordionShow}
                        >
                          <div class="accordion-body" style="align-items: center;">
                            <sl-button-group label="UI Mode">
                              <sl-button
                                size="small"
                                variant=${this.uiMode === UiMode.Basic ? "primary" : "default"}
                                @click=${() => this._setUiMode(UiMode.Basic)}
                                >${getCopy("basic-mode")}</sl-button
                              >
                              <sl-button
                                size="small"
                                variant=${this.uiMode === UiMode.Advanced ? "primary" : "default"}
                                @click=${() => this._setUiMode(UiMode.Advanced)}
                                >${getCopy("advanced-mode")}</sl-button
                              >
                              <sl-button
                                size="small"
                                variant=${this.uiMode === UiMode.Developer ? "primary" : "default"}
                                @click=${() => this._setUiMode(UiMode.Developer)}
                                >${getCopy("developer-mode")}</sl-button
                              >
                              <sl-button
                                size="small"
                                variant=${this.uiMode === UiMode.Prototype ? "primary" : "default"}
                                @click=${() => this._setUiMode(UiMode.Prototype)}
                                >${getCopy("prototype-mode")}</sl-button
                              >
                            </sl-button-group>
                          </div>
                        </sl-details>`
                      : ""}
                  </div>
                </div>

                ${offersVouchers
                  ? html`<div class="view-panel">
                      <vouchers-panel
                        .session=${this._vouchers}
                        @redeem-voucher=${() => {
                          this._redeemVoucherOpen = true;
                        }}
                      ></vouchers-panel>
                    </div>`
                  : nothing}

                <div class="view-panel">
                  <div class="tab-content">
                    <div class="info-item">
                      <span class="label">${getCopy("application-version")}:</span>
                      <span class="value"> v${this.dnaInfo.version}</span>
                    </div>
                    <div class="info-item interactable" @click=${this._copyDnaToClipboard}>
                      <span class="label">${getCopy("dna-hash")}:</span>
                      ${this.dnaInfo.dnaHash}
                      <span class="copy-icon-outer">
                        <sl-icon
                          library="material"
                          name="content_copy"
                          title=${getCopy("copy-dna-hash")}
                        ></sl-icon>
                        <span class="${this._copy.copiedIs(DNA_CONTROL) ? "" : "invisible"}"
                          >${getCopy("copied")}</span
                        >
                      </span>
                    </div>
                    ${this.networkName
                      ? html`<div class="info-item">
                          <span class="label">Unyt Network:</span>
                          <span class="value">${this.networkName}</span>
                        </div>`
                      : ``}
                    <div class="info-item">
                      <span class="value"><em>Copyright © 2024-26 Unyt Accounting Ltd.</em></span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div class="vslide-page contacts-page">
              <all-contacts
                .isOpen=${this._activeTab === "contacts-view"}
                .editContactPubkey=${this._contactsViewPubkey}
                .forceFormView=${this._contactsViewMode === "form"}
                ?embedded=${true}
                @close-contacts=${() => {
                  this._loadAgentInfo().catch(() => {});
                  this._activeTab = "agent";
                }}
                @request-delete-all=${(e: CustomEvent) => {
                  this._deleteAllCount = e.detail?.count || 0;
                  this._deleteAllDialog = true;
                }}
                @contact-saved=${(e: CustomEvent) => {
                  this._contactSavedName = e.detail?.name || "";
                  this._contactSavedDialog = true;
                  this._loadAgentInfo().catch(() => {});
                  this._activeTab = "agent";
                }}
              ></all-contacts>
            </div>
          </div>
        </div>
      </sl-dialog>

      <sl-dialog
        ?open=${this._deleteAllDialog}
        @sl-after-hide=${(e: Event) => {
          if ((e.target as HTMLElement).classList.contains("delete-all-dialog")) {
            this._deleteAllDialog = false;
          }
        }}
        label=${getCopy("delete-all-contacts")}
        class="delete-all-dialog"
      >
        <div class="delete-all-content">
          <sl-icon name="exclamation" library="material" class="warning-icon"></sl-icon>
          <p>
            ${getCopy("delete-all-contacts-confirm-prefix")}
            <strong>${this._deleteAllCount}</strong> ${getCopy(
              "delete-all-contacts-confirm-suffix"
            )}
          </p>
          <p class="warning-text">${getCopy("action-cannot-be-undone")}</p>
        </div>
        <div class="row-right buttons" slot="footer">
          <sl-button
            variant="danger"
            @click=${async () => {
              try {
                const allContacts = this.shadowRoot?.querySelector("all-contacts") as any;
                if (allContacts?.deleteAllContacts) {
                  await allContacts.deleteAllContacts();
                }
                this._deleteAllDialog = false;
                this._loadAgentInfo().catch(() => {});
              } catch (err) {
                console.error("Failed to delete all contacts:", err);
              }
            }}
          >
            <sl-icon slot="prefix" name="delete" library="material"></sl-icon>
            ${getCopy("delete-all")}
          </sl-button>
        </div>
      </sl-dialog>

      <sl-dialog
        ?open=${this._contactSavedDialog}
        @sl-after-hide=${(e: Event) => {
          if ((e.target as HTMLElement).classList.contains("contact-saved-dialog")) {
            this._contactSavedDialog = false;
          }
        }}
        label=${getCopy("contact-saved")}
        class="contact-saved-dialog"
      >
        <div class="delete-all-content">
          <sl-icon name="check_circle" library="material" class="success-icon"></sl-icon>
          <p>
            ${getCopy("contact-saved-prefix")} <strong>${this._contactSavedName}</strong> ${getCopy(
              "contact-saved-suffix"
            )}
          </p>
        </div>
      </sl-dialog>

      ${offersVouchers
        ? html`<redeem-voucher
            .session=${this._vouchers}
            .isOpen=${this._redeemVoucherOpen}
            @close-dialog=${() => {
              this._redeemVoucherOpen = false;
            }}
          ></redeem-voucher>`
        : nothing}

      <prototype-password-modal
        ?isOpen=${this.showPrototypeModal}
        @prototype-access-granted=${this._handlePrototypeAccessGranted}
        @modal-closed=${this._handlePrototypeModalClosed}
      ></prototype-password-modal>
    `;
  }

  static override styles = [
    sharedStyles,
    settingsTabStyles,
    css`
      /* Dialog panel styling (matches contacts modal) */

      .settings-dialog::part(overlay) {
        background-color: rgba(0, 0, 0, 0.65);
        backdrop-filter: blur(4px);
      }

      .settings-dialog::part(panel) {
        --width: 450px;
        height: min(820px, 88vh);
        display: flex;
        flex-direction: column;
        overflow: hidden;
        box-shadow:
          0 10px 40px rgba(0, 0, 0, 0.3),
          0 4px 16px rgba(0, 0, 0, 0.15);
        position: relative;
      }

      .settings-dialog::part(header) {
        position: absolute;
        top: 22px;
        right: 16px;
        z-index: 100;
        padding: 0;
        background: transparent;
        border-bottom: none !important;
      }

      .settings-dialog::part(title) {
        display: none;
      }

      .settings-dialog::part(close-button) {
        color: var(--sl-color-neutral-700);
        font-size: var(--sl-font-size-large);
        background: transparent;
      }

      .settings-dialog::part(close-button__base) {
        background: transparent;
      }

      .delete-all-dialog::part(panel) {
        max-width: 400px;
      }
      .delete-all-dialog::part(title) {
        font-size: var(--sl-font-size-x-large);
        font-weight: 600;
        color: var(--sl-color-neutral-700);
      }
      .delete-all-content {
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        gap: 12px;
        padding: 16px 0;
      }
      .delete-all-content .warning-icon {
        font-size: 3rem;
        color: var(--sl-color-danger-800);
      }
      .delete-all-content p {
        margin: 0;
        color: var(--sl-color-neutral-700);
      }
      .delete-all-content .warning-text {
        font-size: var(--sl-font-size-small);
        color: var(--sl-color-danger-800);
        font-weight: 600;
      }
      .delete-all-dialog .buttons {
        gap: 12px;
      }
      .delete-all-dialog sl-button[variant="danger"]::part(base) {
        background-color: var(--sl-color-danger-800);
        border-color: var(--sl-color-danger-800);
      }
      .delete-all-dialog sl-button[variant="danger"]::part(label) {
        color: var(--sl-color-neutral-100);
      }
      .delete-all-dialog sl-button[variant="danger"] sl-icon {
        color: var(--sl-color-neutral-100);
      }
      .delete-all-dialog sl-button[variant="danger"]:hover::part(base) {
        background-color: var(--sl-color-danger-900);
        border-color: var(--sl-color-danger-900);
      }

      .contact-saved-dialog::part(panel) {
        max-width: 400px;
      }
      .contact-saved-dialog::part(title) {
        font-size: var(--sl-font-size-x-large);
        font-weight: 600;
        color: var(--sl-color-neutral-700);
      }
      .success-icon {
        font-size: 2rem;
        color: var(--sl-color-success-600);
      }

      .settings-dialog::part(body) {
        padding: 0;
        display: flex;
        flex-direction: column;
        flex: 1;
        min-height: 0;
        max-height: none;
        height: 100%;
        overflow: hidden;
      }

      .settings-dialog::part(footer) {
        display: none;
      }

      /* Modal body structure */

      .modal-body {
        position: relative;
        width: 100%;
        height: 100%;
        overflow: hidden;
        display: flex;
        flex-direction: column;
        box-sizing: border-box;
        color: var(--sl-color-neutral-800);
      }

      .vertical-slider {
        display: flex;
        flex-direction: column;
        height: 200%;
        flex-shrink: 0;
        transition: transform 0.4s cubic-bezier(0.4, 0, 0.2, 1);
        transform: translateY(0);
      }
      .vertical-slider.contacts-active {
        transform: translateY(-50%);
      }
      .vslide-page {
        height: 50%;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .vslide-page.settings-page {
        overflow-y: auto;
      }
      .contacts-page all-contacts {
        height: 100%;
      }

      .settings-header {
        flex-shrink: 0;
        margin-bottom: 1.2rem;
        padding: 28px 0 0;
        margin-left: 32px;
      }

      .settings-header h1 {
        display: inline-block;
        font-size: var(--sl-font-size-x-large);
        font-weight: 600;
        margin: 0;
        color: var(--sl-color-neutral-800);
        position: relative;
        line-height: 1;
      }

      .settings-header h1::after {
        content: "";
        position: absolute;
        bottom: -8px;
        left: 0;
        width: 100%;
        height: 2px;
        background-color: var(--blue-6);
      }

      /* Custom tab nav */

      .tab-nav.hidden {
        display: none;
      }

      .tab-nav {
        display: flex;
        gap: 4px;
        flex-shrink: 0;
        margin: 12px 5% 16px;
        border-bottom: 1px solid var(--sl-panel-border-color);
        padding: 0 12px;
      }

      .tab-btn {
        background: none;
        border: none;
        border-radius: 0;
        padding: 8px;
        font-size: var(--sl-font-size-small);
        color: var(--sl-color-neutral-600);
        cursor: pointer;
        border-bottom: 3px solid transparent;
        margin-bottom: -1px;
        transition:
          color 0.2s,
          border-color 0.2s;
        font-family: inherit;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex: 1;
        justify-content: center;
      }

      .tab-btn sl-icon {
        font-size: 18px;
      }

      .tab-btn:hover {
        color: var(--sl-color-neutral-800);
      }

      .tab-btn.active {
        color: var(--blue-7);
        border-bottom-color: var(--blue-7);
      }

      /* Sliding container */

      /* --panels: how many tabs the row has; --index: the one shown. */
      .sliding-container {
        display: flex;
        width: calc(var(--panels) * 100%);
        flex: 1;
        min-height: 0;
        transition: transform 0.4s cubic-bezier(0.4, 0, 0.2, 1);
        will-change: transform;
        overflow: hidden;
        transform: translateX(calc(var(--index) * -100% / var(--panels)));
      }

      .view-panel {
        width: calc(100% / var(--panels));
        height: 100%;
        display: flex;
        flex-direction: column;
        box-sizing: border-box;
        overflow-y: auto;
        padding: 1% 32px;
      }

      /* The voucher table scrolls inside the panel, and Redeem Voucher stays at its bottom. */
      .view-panel > vouchers-panel {
        flex: 1;
        min-height: 0;
      }

      .contact-buttons {
        display: flex;
        gap: 8px;
      }

      .contact-buttons sl-button {
        flex: 1;
      }

      /* Shoelace: label lives in shadow DOM; ::part reaches it (unlike .button__label selectors). */
      .contact-buttons sl-button::part(label) {
        padding: 0 var(--sl-spacing-x-small);
      }

      .contact-search-wrapper {
        position: relative;
      }
      .search-dropdown {
        position: absolute;
        top: 100%;
        left: 0;
        right: 0;
        z-index: 10;
        background: var(--sl-color-neutral-0);
        border: 1px solid var(--sl-color-neutral-300);
        border-radius: 8px;
        max-height: 200px;
        overflow-y: auto;
        box-shadow: var(--sl-shadow-medium);
      }
      .search-result-row {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 12px;
        cursor: pointer;
      }
      .search-result-row:hover {
        background: var(--sl-color-neutral-100);
      }
      .search-result-text {
        display: flex;
        flex-direction: column;
      }
      .search-result-name {
        font-size: 0.85rem;
        font-weight: 500;
      }
      .search-result-key {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-500);
        font-family: monospace;
      }
      .search-no-results {
        padding: 12px;
        text-align: center;
        font-size: 0.85rem;
        color: var(--sl-color-neutral-500);
      }

      .settings-contact-notice {
        display: flex;
        gap: 8px;
        align-items: flex-start;
        margin-top: 1rem;
        padding: 18px 12px;
        font-size: 0.78rem;
        color: var(--sl-color-neutral-600);
        background: var(--blue-2);
        border-radius: 8px;
        border: 1px solid rgba(0, 0, 0, 0.06);
      }
      .settings-contact-notice sl-icon {
        flex-shrink: 0;
        font-size: 16px;
        margin-top: 2px;
      }
      .settings-contact-notice p {
        margin: 0 0 6px 0;
        line-height: 1.4;
      }
      .settings-contact-notice p:last-child {
        margin-bottom: 0;
      }

      .accordion-body {
        display: flex;
        flex-direction: column;
        gap: 12px;
        margin-left: 4px;
      }

      sl-button-group sl-button::part(base) {
        border-radius: 0;
      }
      sl-button-group sl-button:first-of-type::part(base) {
        border-top-left-radius: var(--sl-border-radius-medium);
        border-bottom-left-radius: var(--sl-border-radius-medium);
      }
      sl-button-group sl-button:last-of-type::part(base) {
        border-top-right-radius: var(--sl-border-radius-medium);
        border-bottom-right-radius: var(--sl-border-radius-medium);
      }

      sl-details::part(base) {
        border: none;
        border-radius: 0;
        background: transparent;
      }

      sl-details::part(header) {
        font-weight: bold;
        padding: 8px 0;
      }

      sl-details::part(content) {
        padding: 4px 0 8px;
      }

      /* Agent Details tab */

      .profile-section {
        position: relative;
        display: flex;
        flex-direction: row;
        align-items: center;
        justify-content: center;
        gap: 20px;
        padding: 24px 32px;
        margin: 0 auto 1rem;
        margin-top: 1.2rem;
        width: 90%;
        max-width: 90%;
        background-color: var(--blue-7);
        border: none;
        border-radius: 8px;
      }

      .profile-identicon {
        cursor: pointer;
        display: flex;
        flex-shrink: 0;
      }

      .profile-info {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
        overflow: hidden;
        flex: 1;
      }

      .profile-hash {
        cursor: pointer;
        margin-bottom: 2px;
      }

      .profile-name {
        display: flex;
        align-items: flex-start;
        gap: 4px;
        cursor: pointer;
        width: 100%;
        overflow: hidden;
      }

      .agent-name-display {
        font-size: 1rem;
        font-family: inherit;
        color: #fff;
        font-weight: 600;
        padding: 4px 6px;
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
        text-overflow: ellipsis;
        word-break: break-word;
        max-width: 100%;
        line-height: 1.3;
        max-height: calc(1.3em * 3);
      }
      .agent-name-display.default-name {
        font-style: italic;
        opacity: 0.8;
      }

      .profile-name .agent-name-input {
        flex: 1;
        min-width: 0;
        max-width: 100%;
      }

      .profile-name .agent-name-input.focused {
        flex: 1;
        text-align: left;
      }

      .edit-icon-wrap {
        display: flex;
        align-items: center;
        cursor: pointer;
        flex-shrink: 0;
      }

      .edit-icon-wrap.hidden {
        visibility: hidden;
      }

      .agent-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        color: var(--sl-color-neutral-800);
      }

      .agent-info {
        display: flex;
        align-items: center;
        gap: 8px;
        flex: 1;
        min-width: 0;
      }

      .agent-label {
        font-weight: 400;
        white-space: nowrap;
        color: var(--sl-color-neutral-900);
      }

      .agent-value {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .hash-value {
        color: #fff;
        font-family: monospace;
        font-size: 0.8rem;
      }

      .hash-full {
        word-break: break-all;
        line-height: 1.4;
        font-size: 0.77rem;
      }

      .hash-short {
        display: none;
      }

      .agent-name-input {
        font-size: 1.1rem;
        font-family: inherit;
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        background: transparent;
        border: 1px solid transparent;
        border-radius: 4px;
        outline: none;
        color: #fff;
        padding: 4px 6px;
        transition:
          border-color 0.15s,
          background 0.15s;
      }

      .agent-name-input::placeholder {
        color: rgba(255, 255, 255, 0.7);
      }

      .agent-name-input:hover {
        border-color: rgba(255, 255, 255, 0.3);
      }

      .agent-name-input.default-name {
        font-style: italic;
      }

      .agent-name-input.focused {
        background: rgba(255, 255, 255, 0.15);
        border-color: rgba(255, 255, 255, 0.4);
        color: #fff;
      }

      .edit-icon {
        font-size: 11.2px;
        color: #fff;
        cursor: pointer;
        opacity: 0.7;
      }

      .chevron-icon {
        font-size: 18px;
        color: var(--blue-7);
      }

      /* About tab / info items */

      .info-item {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 0.95rem;
      }

      .copy-icon-outer {
        display: flex;
        align-items: center;
        gap: 4px;
        cursor: pointer;
        color: var(--blue-7);
      }

      .label {
        font-weight: bold;
      }

      .info-item em {
        opacity: 0.7;
        margin-top: 1.2rem;
        display: inline-block;
        font-size: smaller;
      }

      /* Preferences tab */

      sl-select#locale-select,
      sl-select.reference-currency-select {
        width: 100%;
        --sl-input-label-color: var(--sl-color-neutral-900);
        --sl-input-label-font-size-medium: 0.9rem;
        font-weight: 400;
      }

      sl-select#locale-select::part(form-control-label),
      sl-select.reference-currency-select::part(form-control-label) {
        font-weight: 400;
      }

      .section-label {
        font-weight: 400;
        font-size: 0.9rem;
        color: var(--sl-color-neutral-900);
      }

      .settings-help-text {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-600);
        margin-top: -4px;
      }

      sl-switch {
        --sl-color-primary-600: var(--blue-7);
        margin-left: 2px;
      }

      sl-switch::part(label) {
        font-size: 0.85rem;
      }

      sl-button[variant="success"]::part(base) {
        background-color: var(--blue-6);
        border-color: var(--blue-6);
      }
      sl-button[variant="success"]::part(base):hover {
        background-color: var(--blue-5);
        border-color: var(--blue-5);
      }
      sl-button[variant="success"][outline]::part(base) {
        background-color: rgb(255 255 255 / 58%);
        border-color: var(--blue-6);
        color: var(--blue-6);
      }
      sl-button[variant="success"][outline]::part(base):hover {
        background-color: #fff;
      }

      @media (max-width: 480px) {
        .profile-identicon {
          transform: scale(0.75);
          transform-origin: center center;
        }

        .profile-section {
          padding: 24px 0px;
          gap: 4px;
        }

        .view-panel {
          padding: 0.5% 8px;
        }

        .tab-btn {
          font-size: 0;
          gap: 0;
          padding: 8px 12px;
        }

        .tab-btn sl-icon {
          font-size: 20px;
        }

        .hash-full {
          display: none;
        }

        .hash-short {
          display: inline;
        }
      }

      @media (max-width: 360px) {
        .profile-identicon {
          transform: scale(0.6);
        }
      }

      @media (max-width: 280px) {
        .profile-identicon {
          transform: scale(0.5);
        }
      }
    `,
    customStyles,
  ];
}
