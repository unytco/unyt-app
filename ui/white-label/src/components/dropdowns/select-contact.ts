import { LitElement, css, html, nothing } from "lit";
import { customElement, state, property } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { customStyles } from "../../styles/custom-css";
import { contactsDB } from "../../services/db/contacts-db";
import { HeldContactsScope } from "../../services/db/held-contacts";
import { fireAndForget } from "../../utils/fire-and-forget";
import { errorMessage } from "../../services/dht-retry";
import type { Contact } from "../../types/contacts";
import { connectionService, statusService, toAgentPresence } from "../../services";
import type { AgentPresence } from "../../services";
import {
  isHolochainKey,
  isHolochainAgentKey,
  isEthereumKey,
  isSolanaKey,
  isBitcoinKey,
  validatePubkey,
} from "../../utils/validation";
import "../identicon/identicon-component";
import "../contacts/contact-label";
import "../error-message";
import { SignalWatcher } from "@tnesh-stack/signals";
import {
  decodeHashFromBase64,
  encodeHashToBase64,
  HoloHashB64,
  type AgentPubKey,
} from "@holochain/client";
import { getCopy } from "../../copy/copy";
import { announceContactsChanged } from "../../utils/contacts-changed";
import { agentSettingsDB } from "../../services/db/agent-settings-db";
import type { SlDropdown, SlMenu } from "@shoelace-style/shoelace";

/**
 * What `contact-selected` carries. A selection is reported at once as not found, so a consumer
 * never goes on acting for the recipient it replaced, and again once its check answers.
 * `isFound` is true only once the check for that key has answered without finding it absent, and
 * never for a contact on another network. A check that could not complete counts as found, so an
 * unreachable network does not block a payment to an address that is very likely fine.
 * Consumers gate their submit button on it, which is why the distinction matters.
 */
export interface ContactSelectedDetail {
  pubkey: string | null;
  isFound: boolean;
  isSaved?: boolean;
}

@customElement("select-contact")
export class SelectContact extends SignalWatcher(LitElement) {
  @property() theme: "light" | "dark" = "light";
  @property() value: string | null = null;
  @property() filterByChain: string | null = null;
  @property() infrastructure: "holochain" | "ethereum" | "solana" | "bitcoin" | null = null;
  @property() placeholder: string | null = null;
  @state() contacts: Contact[] = [];
  @state() filteredContacts: Contact[] = [];
  @state() private _allContacts: Contact[] = [];
  @property() selectedPubkey: string | null = null;
  @property({ type: Boolean }) inlineAdd: boolean = false;
  @state() tempPubKey: string | null = null;
  @property({ type: Boolean }) hideMyContact: boolean = false;
  /** TODO: Update the functionality to actually search for the agent on the bridged network*/
  /** When true (e.g. on transfer modals), only show agent-check warning for pubkeys that are known contacts on this network, and show bridged-network verification text. */
  @property({ type: Boolean }) transferModalMode: boolean = false;
  /** When true, only show contacts internal to the current network (exclude contacts with a bridged network). */
  @property({ type: Boolean }) internalOnly: boolean = false;
  @property({ type: String }) transactionMode: "pay" | "request" | "" = "";
  @state() dropdownOpen = false;
  @state() viewType: "default" | "add" | "search" | "manual" = "default";
  @state() toastMessage: [string, string] | null = null;
  @state() newContactName: string = "";
  @state() private _currentInput: string = "";
  /** What the network check concluded, `null` until it has one. A check that could not
   * complete is `"unknown"`, which is not the same claim as `"absent"` and must never be
   * shown as one. */
  @state() private _agentPresence: AgentPresence | null = null;
  @state() private _isBridgedContact: boolean = false;
  private _heldScope = new HeldContactsScope();

  private get _agentCheckComplete(): boolean {
    return this._agentPresence !== null;
  }

  /** Every decision about a contact reads the held lists through these, so none is made against a
   * value network the app has left. */
  private get _heldContacts(): Contact[] {
    return this._heldScope.stale ? [] : this.contacts;
  }

  private get _heldAllContacts(): Contact[] {
    return this._heldScope.stale ? [] : this._allContacts;
  }

  private _contactSavedHandler = async (e: Event) => {
    try {
      const pubkey = (e as CustomEvent<{ pubkey?: string }>).detail?.pubkey?.trim();
      if (pubkey) {
        await this.updateContacts();
        if (pubkey === this.selectedPubkey) {
          let contact = this._heldContacts.find(c => c.pubkey === pubkey);
          if (!contact) {
            contact = (await contactsDB.getContact(pubkey)) || undefined;
          }
          if (contact) {
            this._currentInput = contact.name;
            this.requestUpdate();
          }
        }
      }
    } catch (err) {
      console.error("Failed to handle contact saved event:", err);
    }
  };

  private _applyTheme() {
    this.dataset["theme"] = this.theme;
    this.style.setProperty(
      "--theme-background",
      this.theme === "light" ? "var(--unyt-input-bg, #f7f6f6)" : "var(--sl-color-neutral-900)"
    );
    this.style.setProperty(
      "--theme-color",
      this.theme === "light" ? "var(--sl-color-neutral-900)" : "var(--sl-color-neutral-0)"
    );
    this.style.setProperty(
      "--hover-color",
      this.theme === "light" ? "var(--sl-color-neutral-200)" : "var(--sl-color-neutral-700)"
    );
  }

  override async connectedCallback() {
    super.connectedCallback();
    document.addEventListener("contact-saved", this._contactSavedHandler);
    this._applyTheme();
    if (this.value) {
      this.selectedPubkey = this.value;
    }
    try {
      await this.updateContacts();
    } catch (err) {
      console.error("Failed to load contacts on init:", err);
    }
    if (this.selectedPubkey) {
      const contact = this._heldContacts.find(c => c.pubkey === this.selectedPubkey);
      this._currentInput = contact ? contact.name : this.selectedPubkey;
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("contact-saved", this._contactSavedHandler);
  }

  override willUpdate(changedProperties: Map<string | number | symbol, unknown>) {
    if (changedProperties.has("theme")) {
      this._applyTheme();
    }
    if (changedProperties.has("value")) {
      this.selectedPubkey = this.value;
    }
    if (changedProperties.has("selectedPubkey")) {
      if (this.selectedPubkey) {
        // First check current contacts, then refresh to get any newly saved contacts
        const contact = this._heldContacts.find(c => c.pubkey === this.selectedPubkey);
        if (contact) {
          this._currentInput = contact.name;
        } else {
          // Contact not found - refresh contacts list to get newly saved contact
          this._currentInput = this.selectedPubkey;
          this.updateContacts()
            .then(async () => {
              let refreshedContact = this._heldContacts.find(c => c.pubkey === this.selectedPubkey);
              // If not found (due to network filter), look up directly from DB
              if (!refreshedContact) {
                refreshedContact = (await contactsDB.getContact(this.selectedPubkey!)) || undefined;
              }
              if (refreshedContact) {
                this._currentInput = refreshedContact.name;
                this.requestUpdate();
              }
            })
            .catch(err => console.warn("Failed to refresh contacts in willUpdate:", err));
        }
      } else {
        this._currentInput = "";
        this._agentPresence = null;
      }
    }
    if (changedProperties.has("filterByChain") || changedProperties.has("internalOnly")) {
      this.updateContacts();
    }
  }

  override updated(changedProperties: Map<string | number | symbol, unknown>) {
    // Move cursor to end when displaying a pubkey (so last characters are visible)
    if (changedProperties.has("_currentInput") || changedProperties.has("selectedPubkey")) {
      if (this._currentInput && validatePubkey(this._currentInput.trim())) {
        this._scrollInputToEnd();
      }
    }
  }

  private _scrollInputToEnd() {
    // Use setTimeout to ensure the DOM has fully updated
    setTimeout(() => {
      const slInput = this.shadowRoot?.querySelector('sl-input[slot="trigger"]') as any;
      const nativeInput = slInput?.shadowRoot?.querySelector("input") as HTMLInputElement;
      if (nativeInput) {
        const len = nativeInput.value.length;
        nativeInput.setSelectionRange(len, len);
        nativeInput.scrollLeft = nativeInput.scrollWidth;
      }
    }, 10);
  }

  async updateContacts() {
    const allContactsRes = await this._heldScope.load();

    // Store all contacts (unfiltered) for lookups
    this._allContacts = allContactsRes;

    // Filter by network if specified; when internalOnly, only show contacts without a bridged network
    let contactsRes = allContactsRes;
    if (this.filterByChain) {
      contactsRes = contactsRes.filter(c => c.chain === this.filterByChain);
    } else if (this.internalOnly) {
      contactsRes = contactsRes.filter(c => !c.chain);
    }

    // Consider default name for my agent (eg: `me`) as a contact
    if (connectionService?.client) {
      const myPubKey = connectionService.myPubKeyB64 ?? "";
      const myContact = contactsRes.find(c => c.pubkey === myPubKey);
      if (!myContact && !this.hideMyContact) {
        const myName = await agentSettingsDB.getName();
        // When filtering by network, we still show 'me' but potentially with the network tag if we had one
        this.contacts = [
          {
            pubkey: myPubKey,
            name: myName || getCopy("me"),
            avatarType: "discs",
            avatarFile: null,
            chain: (this.filterByChain || undefined) as string,
          },
          ...contactsRes,
        ];
      } else if (myContact && this.hideMyContact) {
        this.contacts = contactsRes.filter(c => c.pubkey !== myPubKey);
      } else {
        this.contacts = contactsRes;
      }
    } else {
      this.contacts = contactsRes;
    }
    this.updateFilteredContacts();
  }

  private updateFilteredContacts() {
    if (this._currentInput && this._currentInput.trim() !== "") {
      const value = this._currentInput;
      this.filteredContacts = this._heldContacts.filter(
        contact =>
          contact.name.toLowerCase().includes(value.toLocaleLowerCase()) ||
          contact.pubkey.toLowerCase().includes(value.toLowerCase())
      );
    } else {
      this.filteredContacts = this._heldContacts;
    }
  }

  private async onSelect(e: CustomEvent) {
    const value = e.detail.item?.value || "";
    if (value !== "") await this.select(value);
  }

  async select(value: string) {
    const validPubkey = validatePubkey(value);
    if (!validPubkey) {
      console.error("Invalid address selected:", value);
      this.toastMessage = [getCopy("invalid-pubkey-selected"), getCopy("invalid-pubkey-selected")];
      return;
    }

    const contact = this._heldContacts.find(c => c.pubkey === value);
    const allContact = this._heldAllContacts.find(c => c.pubkey === value);
    const isBridged =
      !!allContact?.chain &&
      (this.internalOnly || (!!this.filterByChain && allContact.chain !== this.filterByChain));
    this._isBridgedContact = isBridged;
    this.selectedPubkey = value;
    this._currentInput = contact ? contact.name : value;

    this._agentPresence = null;
    this._emitSelected({ pubkey: value, isFound: false, isSaved: !!contact });
    // A selection made while this check runs owns the field, so this answer is dropped.
    const presence = await this._resolveAgentPresence(value);
    if (this.selectedPubkey !== value || !this.isConnected) return;
    this._agentPresence = presence;

    this._emitSelected({
      pubkey: value,
      isFound: !isBridged && presence !== "absent",
      isSaved: this._heldContacts.some(c => c.pubkey === value),
    });

    if (isBridged || presence !== "present") {
      this.dropdownOpen = false;
      const dd = this.renderRoot?.querySelector("sl-dropdown") as HTMLElement & {
        hide?: () => void;
      };
      dd?.hide?.();
      this.updateFilteredContacts();
    } else {
      setTimeout(() => {
        if (this.selectedPubkey !== value) return;
        this.dropdownOpen = false;
        this.updateFilteredContacts();
      }, 500);
    }
  }

  private async handleTriggerInput(e: Event) {
    const value = (e.target as HTMLInputElement).value;
    this._currentInput = value;
    this._agentPresence = null;

    const trimmedValue = value.trim();
    const contactMatch = this._heldContacts.find(
      c => c.pubkey === trimmedValue || c.name.toLowerCase() === trimmedValue.toLowerCase()
    );

    if (contactMatch) {
      await this.select(contactMatch.pubkey);
    } else if (validatePubkey(trimmedValue)) {
      this.selectedPubkey = trimmedValue;

      // On transfer modals, only run agent check (and show warning) when pubkey is a known contact on this network
      const isKnownOnThisNetwork =
        this.filterByChain &&
        this._heldContacts.some(c => c.pubkey === trimmedValue && c.chain === this.filterByChain);
      // A transfer modal skips the check for a pubkey that is not a known contact on this
      // network, and has always rendered that as if the address were fine while still
      // reporting `isFound: false`. Preserved as it stands: reconciling the two is a
      // separate question about what a skipped check should mean.
      const skipCheck = !!this.transferModalMode && !isKnownOnThisNetwork;

      this._emitSelected({ pubkey: trimmedValue, isFound: false, isSaved: false });
      const presence: AgentPresence = skipCheck
        ? "present"
        : await this._resolveAgentPresence(trimmedValue);
      if (this.selectedPubkey !== trimmedValue || !this.isConnected) return;
      this._agentPresence = presence;
      const existingContact = this._heldAllContacts.find(c => c.pubkey === trimmedValue);
      const isContactOnDifferentNetwork =
        !!this.filterByChain && !!existingContact && existingContact.chain !== this.filterByChain;
      const isBridgedPubkey =
        !!existingContact?.chain && (this.internalOnly || isContactOnDifferentNetwork);
      this._isBridgedContact = isBridgedPubkey;
      const isSaved = this._heldContacts.some(c => c.pubkey === trimmedValue);

      this._emitSelected({
        pubkey: trimmedValue,
        isFound: !isBridgedPubkey && !skipCheck && presence !== "absent",
        isSaved,
      });

      const isOwnPubkey = connectionService?.client
        ? trimmedValue === (connectionService.myPubKeyB64 ?? "")
        : false;

      if (
        isBridgedPubkey ||
        skipCheck ||
        presence !== "present" ||
        isSaved ||
        (isOwnPubkey && this.hideMyContact)
      ) {
        this.dropdownOpen = false;
        const dd = this.renderRoot?.querySelector("sl-dropdown") as HTMLElement & {
          hide?: () => void;
        };
        dd?.hide?.();
      } else {
        this.dropdownOpen = true;
      }
      // Scroll input to show end of pubkey
      this._scrollInputToEnd();
    } else {
      // Invalid or incomplete input - clear selection
      this.selectedPubkey = null;
      this._isBridgedContact = false;
      this._agentPresence = null;
      this._emitSelected({ pubkey: null, isFound: false, isSaved: false });
      this.dropdownOpen = true;
    }

    this.updateFilteredContacts();
  }

  /** `sl-dropdown` handles its trigger's keys as a button's: it cancels Space and Enter to toggle
   * the panel, and moves into a menu only when the menu is the panel's own child, which this one
   * is not. The field keeps Space and the arrows. Enter stays with the dropdown, which cancels it,
   * so a form around the picker does not submit on it. */
  private async handleTriggerKeyDown(e: KeyboardEvent) {
    const dropdown = this.renderRoot.querySelector<SlDropdown>("sl-dropdown");
    if (!dropdown) return;
    if (e.key === " ") {
      e.stopPropagation();
    } else if (e.key === "Escape" && dropdown.open) {
      // A dialog holding the picker listens for Escape too, and would close along with the list.
      e.preventDefault();
      e.stopPropagation();
      dropdown.hide();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!dropdown.open) await dropdown.show();
      const menu = this.renderRoot.querySelector<SlMenu>("sl-menu");
      const items = menu?.getAllItems() ?? [];
      const item = e.key === "ArrowDown" ? items[0] : items[items.length - 1];
      if (!menu || !item) return;
      menu.setCurrentItem(item);
      item.focus();
    }
  }

  private handleClear() {
    this._currentInput = "";
    this.selectedPubkey = null;
    this._isBridgedContact = false;
    this.dropdownOpen = true;
    this.updateFilteredContacts();
    this._emitSelected({ pubkey: null, isFound: false });
  }

  /** Selects a contact saved elsewhere once the list holds it, so the selection reports it saved.
   * A list that will not reload leaves the contact unchecked, and so not found. `isCurrent` is the
   * caller's word that it still wants this contact once the list has reloaded: nothing else ties
   * the reload to the dialog session that asked for it. */
  async selectSaved(pubkey: string, isCurrent: () => boolean) {
    this._agentPresence = null;
    await this.updateContacts();
    if (!isCurrent()) return;
    await this.select(pubkey);
  }

  private _emitSelected(detail: ContactSelectedDetail) {
    this.dispatchEvent(
      new CustomEvent<ContactSelectedDetail>("contact-selected", {
        detail,
        bubbles: false,
        composed: true,
      })
    );
  }

  private toggleDropdown() {
    this.dropdownOpen = !this.dropdownOpen;
    if (!this.dropdownOpen) {
      this.viewType = "default"; // Reset view type when closing
    }
    if (this.dropdownOpen) {
      fireAndForget(this.updateContacts(), "update contacts on toggle");
    }
  }

  static override styles = [
    sharedStyles,
    css`
      :host {
        position: relative;
        display: block;
        width: 100%;
      }

      .internal-only-note {
        margin: 0 0 0.5rem 0;
        padding: 0.5rem 2px;
        font-size: 0.8125rem;
        color: var(--sl-color-neutral-600);
        line-height: 1.35;
        font-weight: 200;
      }

      .bridge-link {
        color: var(--sl-color-primary-600);
        text-decoration: underline;
        cursor: pointer;
      }

      .bridge-link:hover {
        color: var(--sl-color-primary-700);
      }

      /* Dark theme: match admin edit modals (neutral-900 field, neutral-500 border, light icons). */
      :host([data-theme="dark"]) sl-input[slot="trigger"]::part(base) {
        border-color: var(--sl-color-neutral-500);
      }

      :host([data-theme="dark"]) sl-input[slot="trigger"]:hover::part(base) {
        border-color: var(--sl-color-neutral-400);
      }

      :host([data-theme="dark"]) sl-input[slot="trigger"]::part(input) {
        color: var(--theme-color);
      }

      :host([data-theme="dark"]) sl-input[slot="trigger"]::part(input)::placeholder {
        color: var(--sl-color-neutral-400);
      }

      :host([data-theme="dark"]) sl-input[slot="trigger"]::part(prefix) {
        color: var(--sl-color-neutral-0);
      }

      :host([data-theme="dark"]) sl-input[slot="trigger"]::part(suffix) {
        color: var(--sl-color-neutral-0);
      }

      :host([data-theme="dark"]) .expand-icon {
        color: var(--sl-color-neutral-0);
      }

      :host([data-theme="dark"]) .clear-button {
        color: var(--sl-color-neutral-400);
      }

      :host([data-theme="dark"]) .clear-button:hover {
        color: var(--sl-color-neutral-200);
      }

      :host([data-theme="dark"]) .trigger-display {
        border-color: var(--sl-color-neutral-500);
      }

      :host([data-theme="dark"]) .trigger-display .clear-button {
        color: var(--sl-color-neutral-400);
      }

      :host([data-theme="dark"]) .trigger-display .clear-button:hover {
        color: var(--sl-color-neutral-200);
      }

      sl-dropdown::part(panel) {
        padding: 0;
        overflow-x: hidden;
        overflow-y: auto;
        background: var(--theme-background);
        min-width: 0;
      }

      sl-menu {
        padding: 0;
      }

      sl-input#search-input::part(base) {
        border: none;
      }

      sl-divider#search-divider {
        margin: 0;
      }

      sl-form {
        display: flex;
        flex-direction: column;
        gap: 1em;
      }

      #amountAndCurrency {
        display: flex;
        flex-direction: row;
        align-items: flex-end;
        gap: 1em;
      }

      #amount {
        width: 70%;
      }

      .buttons {
        margin-top: 20px;
        gap: 16px;
      }

      #options {
        display: flex;
        flex-direction: column;
        align-items: center;
      }

      sl-divider {
        --color: var(--sl-panel-border-color);
      }

      sl-dropdown {
        width: 100%;
        display: flex;
        flex-direction: column;
      }

      sl-dropdown::part(trigger) {
        width: 100%;
        display: flex;
        overflow: visible;
      }

      sl-dropdown::part(panel) {
        max-height: min(70vh, 420px);
        min-width: 0;
      }

      /* trigger should be 100% width */
      sl-input[slot="trigger"] {
        width: 100%;
        flex: 1 1 auto;
        min-width: 0;
      }

      sl-input[slot="trigger"]::part(base) {
        background-color: var(--theme-background);
        color: var(--theme-color);
        border: 1px solid var(--sl-color-neutral-300);
        width: 100%;
        display: flex;
        padding-right: 0;
      }

      sl-input[slot="trigger"]::part(input) {
        width: 100%;
        min-width: 0;
        text-overflow: ellipsis;
        flex: 1 1 auto;
        overflow: hidden;
        white-space: nowrap;
        padding-right: 4px;
      }

      sl-input[slot="trigger"]::part(input)::placeholder {
        font-weight: var(--sl-font-weight-light);
      }

      sl-input[slot="trigger"]:hover::part(base) {
        border-color: var(--sl-color-neutral-400);
      }

      sl-input[slot="trigger"]::part(prefix) {
        margin-inline-start: 0.4rem !important;
        padding: 0;
        margin-inline-end: 2px !important;
      }

      sl-input[slot="trigger"] [slot="prefix"] {
        margin-inline-start: 0 !important;
      }

      sl-input[slot="trigger"]::part(suffix) {
        display: flex !important;
        align-items: center;
        gap: 2px;
        margin-inline-end: 1px;
        margin-inline-start: 0;
        color: var(--sl-color-neutral-900);
        opacity: 1;
        flex: 0 0 auto;
        justify-content: flex-end;
        padding: 0;
      }

      sl-input[slot="trigger"] [slot="suffix"] {
        margin-inline-end: 0 !important;
      }

      .status-icon {
        font-size: 16px;
        display: flex;
        align-items: center;
        justify-content: center;
      }

      .status-icon.valid {
        color: var(--sl-color-success-500);
      }

      .status-icon.invalid {
        color: var(--sl-color-danger-500);
      }

      .clear-button {
        cursor: pointer;
        color: var(--sl-color-neutral-400);
        font-size: 16px !important;
        display: flex !important;
        align-items: center;
        justify-content: center;
        transition: all 0.2s;
        padding: 4px;
        box-sizing: border-box;
        line-height: 1;
        z-index: 10;
        pointer-events: all !important;
        border: none !important;
        background: none !important;
        border-radius: 0 !important;
      }

      .clear-button:hover {
        color: var(--sl-color-neutral-600);
        background: none !important;
      }

      .expand-icon {
        cursor: pointer;
        color: var(--sl-color-neutral-900);
        font-size: 20px;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: transform 0.2s ease;
      }

      .expand-icon.rotated {
        transform: rotate(180deg);
      }

      .selected-contact {
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }

      sl-menu-item::part(label) {
        color: var(--theme-color);
        white-space: normal;
        word-wrap: break-word;
        overflow-wrap: break-word;
      }

      .contact-info {
        display: flex;
        min-width: 0;
        overflow: hidden;
        align-items: baseline;
        gap: 0;
      }

      .contact-name-truncatable {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .contact-info .network-context {
        flex-shrink: 0;
      }

      sl-menu-item::part(checked-icon) {
        display: none;
      }

      sl-label {
        color: var(--theme-color);
      }

      sl-button[slot="trigger"]::part(prefix) {
        color: var(--theme-color);
      }

      sl-button[slot="trigger"]::part(base):hover {
        border-color: var(--hover-color);
      }

      sl-menu-item::part(base) {
        padding-inline-start: var(--sl-spacing-small);
      }

      sl-menu-item:hover::part(base) {
        background-color: var(--hover-color);
      }

      /* The contact the keyboard is on keeps Shoelace's light text on its primary background.
         Not under the pointer: an item focuses itself on mouseover, and the hover background
         above replaces the primary one there. */
      sl-menu-item:focus-visible:not(:hover)::part(label),
      sl-menu-item:focus-visible:not(:hover) .network-context {
        color: var(--sl-color-neutral-0);
      }

      sl-menu {
        position: sticky;
        z-index: 1;
        background-color: var(--theme-background);
        width: 100%;
        box-sizing: border-box;
      }

      sl-menu-item {
        width: 100%;
      }

      sl-button[slot="trigger"] {
        color: var(--theme-color);
      }

      sl-button[slot="trigger"]::part(base),
      sl-input::part(base) {
        background-color: var(--theme-background);
        color: var(--theme-color);
      }

      sl-input::part(input) {
        background-color: var(--theme-background);
        color: var(--sl-color-neutral-700);
        font-weight: var(--sl-font-weight-normal);
      }

      sl-button[slot="trigger"]::part(prefix) {
        font-size: 16px;
      }

      sl-button[variant="primary"]::part(label) {
        color: var(--sl-color-neutral-0);
      }

      .row {
        margin: 0 0.5em;
        gap: 0.5em;
        justify-content: flex-start;
      }

      .row > sl-input {
        width: 100%;
      }

      .contact-row {
        display: flex;
        flex-direction: row;
        justify-content: flex-start;
        gap: 0.5em;
        width: 100%;
      }

      .contact-row > sl-alert {
        width: 100%;
        margin: 0;
      }

      .contact-row > sl-alert::part(base) {
        width: 100%;
        border-radius: 0;
      }

      .contact-row > sl-input::part(base) {
        border: none;
        border-top: none;
        border-radius: 0;
      }

      .pseudo-button {
        padding: 0.5em 1em;
        background-color: var(--sl-color-neutral-600);
        color: var(--sl-color-neutral-0);
        border-radius: 4px;
        cursor: pointer;
        user-select: none;
        text-align: center;
        white-space: nowrap;
      }

      .pseudo-button:hover {
        background-color: var(--sl-color-primary-700);
      }

      .toast {
        color: var(--sl-color-red-600);
        display: flex;
        align-items: center;
      }
      .search-outer {
        display: flex;
        flex-direction: column;
        gap: 0.5em;
        width: 100%;
        box-sizing: border-box;
      }
      .contacts-list {
        width: 100%;
        margin: 0;
        border-top-left-radius: 0;
        border-top-right-radius: 0;
      }
      sl-button[variant="secondary"]::part(base) {
        background-color: var(--sl-color-neutral-200);
        color: var(--sl-color-neutral-900);
      }
      sl-button[variant="secondary"]::part(base):hover {
        background-color: var(--sl-color-neutral-300);
        color: var(--sl-color-neutral-900);
      }
      sl-button[variant="secondary"] {
        margin: 0.4em;
        border-radius: 8px;
      }

      .network-context {
        font-size: 0.85em;
        font-style: italic;
        color: var(--sl-color-neutral-500);
        margin-left: 4px;
        white-space: normal;
        display: inline;
      }

      .trigger-display {
        display: flex;
        align-items: center;
        gap: 8px;
        min-height: var(--sl-input-height-medium, 2.5rem);
        padding: 0 var(--sl-input-spacing-medium, 1rem);
        background-color: var(--theme-background);
        color: var(--theme-color);
        border: 1px solid var(--sl-color-neutral-300);
        border-radius: var(--sl-border-radius-medium);
        cursor: pointer;
        width: 100%;
        box-sizing: border-box;
      }

      .trigger-display .trigger-text {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .trigger-display .clear-button {
        cursor: pointer;
        color: var(--sl-color-neutral-500);
        flex-shrink: 0;
      }

      .trigger-display .clear-button:hover {
        color: var(--sl-color-neutral-700);
      }

      .dropdown-body {
        width: 100%;
        min-width: 0;
        max-width: 100%;
        box-sizing: border-box;
        background: var(--theme-background);
        overflow-x: hidden;
        overflow-y: visible;
        border-radius: var(--sl-border-radius-medium);
      }

      .contacts-row {
        display: flex;
        align-items: center;
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        gap: 4px;
        padding-right: 8px;
      }

      .dropdown-body .contacts-list {
        border: none;
        min-width: 0;
        flex: 1;
      }

      .contacts-row > .add-contact-btn {
        flex-shrink: 0;
        margin-left: auto;
      }

      .unfound-contact-row {
        display: flex;
        align-items: center;
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        gap: 4px;
        padding: 4px 8px 4px 0;
      }

      .unfound-contact-row > .add-contact-btn {
        flex-shrink: 0;
        margin-left: auto;
      }

      .add-contact-btn {
        width: auto;
        min-width: 0;
        flex-shrink: 0;
      }

      .add-contact-btn::part(base) {
        min-width: 0;
        overflow: hidden;
      }

      /* The field shows a slice of a pasted key; at phone width the whole key shows under it. */
      .full-key {
        display: none;
        margin-top: 0.25rem;
        font-family: var(--sl-font-mono);
        font-size: var(--sl-font-size-x-small);
        color: var(--sl-color-neutral-600);
        word-break: break-all;
      }

      @media (max-width: 425px) {
        .full-key {
          display: block;
        }
      }

      .inline-warning {
        display: flex;
        align-items: flex-start;
        gap: 0.4rem;
        color: var(--sl-color-warning-600);
        font-size: var(--sl-font-size-small);
        margin: 0.25rem 0;
      }
      .inline-warning sl-icon {
        flex-shrink: 0;
        margin-top: 2px;
      }
      .inline-danger {
        display: flex;
        align-items: flex-start;
        gap: 0.4rem;
        color: var(--sl-color-danger-600);
        font-size: var(--sl-font-size-small);
        margin: 0.25rem 0;
      }
      .inline-danger sl-icon {
        flex-shrink: 0;
        margin-top: 2px;
      }

      @media (max-width: 768px) {
        .enter-pubkey::part(input) {
          width: 100%;
        }
        .search-outer > sl-input::part(input) {
          width: 100%;
        }
      }
    `,
    customStyles,
  ];

  /** Ask the value network about a Holochain agent key. The service reports a failed
   * lookup as an `Error` value rather than throwing, so both that and a thrown one are
   * folded back together here and logged once, whichever road the failure took. */
  private async _checkHolochainAgent(pubkey: string): Promise<AgentPresence> {
    let key: AgentPubKey;
    try {
      key = decodeHashFromBase64(pubkey);
    } catch (e) {
      // `isHolochainAgentKey` already passed, so this is that test being wrong about the
      // key rather than anything to do with the network.
      console.error("An agent key passed the shape test but did not decode:", e);
      return "unknown";
    }

    let result: boolean | Error;
    try {
      result = await statusService.agentDataPresent(key);
    } catch (e) {
      result = e instanceof Error ? e : new Error(String(e));
    }

    const presence = toAgentPresence(result);
    if (presence === "unknown") {
      console.warn(
        "An agent presence check did not complete:",
        result instanceof Error ? result.name : result
      );
    }
    return presence;
  }

  /** Only the Holochain branch consults the network, so it is the only one that can
   * answer `"unknown"`: the others read the key's own shape. */
  private async _resolveAgentPresence(pubkey: string): Promise<AgentPresence> {
    switch (this.infrastructure) {
      case "holochain":
        if (isHolochainAgentKey(pubkey)) return this._checkHolochainAgent(pubkey);
        return isHolochainKey(pubkey) ? "present" : "absent";
      case "ethereum":
        return isEthereumKey(pubkey) ? "present" : "absent";
      case "solana":
        return isSolanaKey(pubkey) ? "present" : "absent";
      case "bitcoin":
        return isBitcoinKey(pubkey) ? "present" : "absent";
    }

    if (isHolochainAgentKey(pubkey)) return this._checkHolochainAgent(pubkey);
    return isHolochainKey(pubkey) ||
      isEthereumKey(pubkey) ||
      isSolanaKey(pubkey) ||
      isBitcoinKey(pubkey)
      ? "present"
      : "absent";
  }

  private async _submitNewContact() {
    // Use selectedPubkey if it's passed in / available, otherwise use the input if it's a valid pubkey
    const inputTrimmed = this._currentInput.trim();
    const pubkey = this.selectedPubkey || (validatePubkey(inputTrimmed) ? inputTrimmed : null);
    if (!pubkey) return;

    const myPubKey = connectionService?.client ? (connectionService.myPubKeyB64 ?? "") : "";
    if (myPubKey && pubkey === myPubKey) {
      this.toastMessage = ["Cannot Save", getCopy("cannot-save-self-as-contact")];
      return;
    }

    try {
      if (this.inlineAdd) {
        const nameTrimmed = this.newContactName?.trim();
        if (!nameTrimmed || nameTrimmed === pubkey) {
          this.toastMessage = ["Cannot Save", getCopy("contact-name-cannot-be-pubkey")];
          return;
        }
        const contact = {
          pubkey,
          name: nameTrimmed,
          chain: (this.filterByChain || undefined) as string,
          updatedAt: Date.now(),
        };
        // Updated when the address is already here, so the name the user just typed is the one
        // stored rather than one silently kept and reported as saved.
        const written = (await contactsDB.getContact(pubkey))
          ? await contactsDB.updateContact(contact)
          : await contactsDB.addContact(contact);
        if (!written) {
          this.toastMessage = [getCopy("error-occurred"), getCopy("contact-not-saved")];
          this.viewType = "default";
          return;
        }
        announceContactsChanged();
        // Outside the write's own failure path: a list that will not reload is not a lost contact,
        // and reporting it as one would drop the selection the caller is waiting for.
        try {
          await this.updateContacts();
        } catch (e) {
          console.error("The contact was saved, but the list could not be reloaded:", e);
        }
        this.selectedPubkey = pubkey;
        this._currentInput = nameTrimmed;
        this._emitSelected({
          pubkey,
          // An unanswered check has not found the agent.
          isFound: this._agentCheckComplete && this._agentPresence !== "absent",
          isSaved: true,
        });
        this.dropdownOpen = false;
      } else {
        this.dispatchEvent(
          new CustomEvent("open-contacts-modal", {
            bubbles: true,
            composed: true,
            detail: {
              pubkey: pubkey,
              chain: this.filterByChain,
            },
          })
        );
        this.dropdownOpen = false;
      }
    } catch (err) {
      console.error("Failed to submit new contact:", err);
      this.toastMessage = [
        getCopy("error-occurred"),
        errorMessage(err) || getCopy("unknown-error"),
      ];
    }
    this.viewType = "default";
  }

  renderUnfoundContact(isFilteredByNetwork: boolean = false) {
    const input = this._currentInput.trim();
    const validPubkey = validatePubkey(input);
    const hasValidSelectedPubkey = !!this.selectedPubkey && validatePubkey(this.selectedPubkey);
    const myPubKey = connectionService?.client ? (connectionService.myPubKeyB64 ?? "") : "";

    if (this.filterByChain && isFilteredByNetwork) {
      // Check if the pubkey belongs to an existing contact without the required network
      const pubkeyToCheck = this.selectedPubkey || (validPubkey ? input : null);
      const existingContact = pubkeyToCheck
        ? this._heldAllContacts.find(c => c.pubkey === pubkeyToCheck)
        : null;

      const isExistingContactWithoutNetwork =
        existingContact && existingContact.chain !== this.filterByChain;

      if (isExistingContactWithoutNetwork) {
        return html``;
      }

      // Empty-state is rendered below the dropdown, not inside it
      return html``;
    }

    if (!validPubkey && input !== "" && !hasValidSelectedPubkey) {
      return html`
        <div class="search-outer">
          <div class="inline-danger">
            <sl-icon library="material" name="info"></sl-icon>
            <span>${getCopy("agent-key-not-found")}</span>
          </div>
        </div>
      `;
    }

    const pubkeyToAdd = this.selectedPubkey || (validPubkey ? input : null);
    const isOwnPubkey = !!myPubKey && !!pubkeyToAdd && pubkeyToAdd === myPubKey;

    if (
      (validPubkey || hasValidSelectedPubkey) &&
      (!this.hideMyContact || myPubKey != (this.selectedPubkey || input))
    ) {
      // When agent is a known contact but not on the transfer network, don't show Add Contact (use Assign Network below instead)
      const selectedContactFromAllForAdd = this.selectedPubkey
        ? this._heldAllContacts.find(c => c.pubkey === this.selectedPubkey)
        : null;
      const isSavedContactWithoutNetworkForAdd =
        !!this.filterByChain &&
        !!selectedContactFromAllForAdd &&
        selectedContactFromAllForAdd.chain !== this.filterByChain;
      const isBridgedContact =
        !!selectedContactFromAllForAdd?.chain &&
        (this.internalOnly ||
          (!!this.filterByChain && selectedContactFromAllForAdd.chain !== this.filterByChain));

      // Network check is now handled in handleTriggerInput
      return html`
        <div class="search-outer">
          ${isOwnPubkey && this.inlineAdd
            ? html`
                <div class="inline-danger">
                  <sl-icon library="material" name="info"></sl-icon>
                  <span>${getCopy("cannot-save-self-as-contact")}</span>
                </div>
              `
            : ""}
          <div class="unfound-contact-row">
            ${this.inlineAdd && !isOwnPubkey && !isBridgedContact
              ? html`
                  <div class="contact-row" style="flex: 1; min-width: 0;">
                    <sl-input
                      placeholder=${getCopy("enter-name-for-contact")}
                      style="width: 100%;"
                      @keydown=${(e: KeyboardEvent) => {
                        // Prevent menu from handling space key
                        if (e.key === " ") {
                          e.stopPropagation();
                        }
                        // Handle Enter key to save contact
                        if (e.key === "Enter") {
                          e.preventDefault();
                          e.stopPropagation();
                          this._submitNewContact();
                        }
                      }}
                      @sl-change=${(e: Event) => {
                        e.stopPropagation();
                      }}
                      @sl-input=${(e: Event) => {
                        const input = e.target as HTMLInputElement;
                        const name = input.value.trim();
                        const pubkeyBeingAdded =
                          this.selectedPubkey ||
                          (validatePubkey(this._currentInput.trim())
                            ? this._currentInput.trim()
                            : null);
                        if (name.length > 0) {
                          // Check for duplicate names
                          const duplicate = this._heldContacts.find(
                            c => c.name.toLowerCase() === name.toLowerCase()
                          );
                          if (duplicate) {
                            input.setCustomValidity(getCopy("duplicate-contact-name"));
                            input.reportValidity();
                          } else if (pubkeyBeingAdded && name === pubkeyBeingAdded) {
                            input.setCustomValidity(getCopy("contact-name-cannot-be-pubkey"));
                            input.reportValidity();
                          } else {
                            input.setCustomValidity("");
                            this.newContactName = name;
                          }
                        } else {
                          input.setCustomValidity("");
                          this.newContactName = name;
                        }
                      }}
                    ></sl-input>
                  </div>
                `
              : ""}
            ${!isBridgedContact && !isSavedContactWithoutNetworkForAdd && !isOwnPubkey
              ? html`
                  <sl-button
                    class="add-contact-btn"
                    variant="secondary"
                    id="add-contact-button"
                    ?disabled=${!this._agentCheckComplete}
                    @click=${(_e: Event) => {
                      this._submitNewContact();
                    }}
                  >
                    <sl-icon library="material" name="person_add" slot="prefix"></sl-icon>
                    ${getCopy("add-contact")}
                  </sl-button>
                `
              : ""}
          </div>
        </div>
      `;
    } else if (this._heldScope.resolved) {
      return html`
        <div
          style="padding: 1em; color: var(--sl-color-neutral-500); width: 100%; box-sizing: border-box;"
        >
          ${getCopy("no-contacts-found")}
        </div>
      `;
    }
    // Nothing found is only worth saying once this network has answered what it holds.
    return nothing;
  }

  override render() {
    // The scoped read is the only list here. The app wide contacts signal carries no value
    // network of its own, so it can answer for one the app has left, and no test on this
    // component's own read can tell that the signal was refreshed for the same network.
    let displayContacts = [...this._heldContacts];

    let selectedContact = displayContacts.find(c => c.pubkey === this.selectedPubkey);

    if (!selectedContact && this.selectedPubkey) {
      selectedContact = {
        pubkey: this.selectedPubkey,
        name: this.selectedPubkey,
        avatarType: "discs",
        avatarFile: null,
      };
    }

    // Apply network filter if specified; when internalOnly, only show internal contacts
    if (this.filterByChain) {
      displayContacts = displayContacts.filter(c => c.chain === this.filterByChain);
    } else if (this.internalOnly) {
      displayContacts = displayContacts.filter(c => !c.chain);
    }

    // Gated on `resolved`, or an unanswered list both claims the user has nobody on this chain and
    // disables the field they would use to add someone.
    const hasNoNetworkContacts =
      !!this.filterByChain && this._heldScope.resolved && displayContacts.length === 0;

    // Compute display value including network context
    const displayValue =
      selectedContact?.chain && this._currentInput === selectedContact.name
        ? `${this._currentInput} on ${selectedContact.chain}`
        : this._currentInput;

    return html`
      ${this.toastMessage
        ? html`<error-message
            .toastMessage=${this.toastMessage}
            @error-dismissed=${() => {
              this.toastMessage = null;
            }}
          ></error-message>`
        : ""}
      ${this.internalOnly
        ? html`<p class="internal-only-note">
            ${getCopy("internal-contacts-note")}
            ${this.transactionMode === "pay" || this.transactionMode === "request"
              ? html`<br />${(() => {
                    const copyKey =
                      this.transactionMode === "pay"
                        ? "internal-contacts-bridge-link"
                        : "internal-contacts-bridge-link-request";
                    const eventName =
                      this.transactionMode === "pay" ? "open-transfer-out" : "open-transfer-in";
                    const linkText = getCopy(copyKey);
                    const hereIdx = linkText.lastIndexOf("here.");
                    if (hereIdx >= 0) {
                      const before = linkText.slice(0, hereIdx);
                      return html`${before}<a
                          href="#"
                          class="bridge-link"
                          @click=${(e: Event) => {
                            e.preventDefault();
                            this.dispatchEvent(
                              new CustomEvent(eventName, { bubbles: true, composed: true })
                            );
                          }}
                          >here</a
                        >.`;
                    }
                    return linkText;
                  })()}`
              : ""}
          </p>`
        : ""}
      <sl-dropdown
        hoist
        sync="width"
        placement="bottom-start"
        ?open=${this.dropdownOpen && !hasNoNetworkContacts}
        @sl-hide=${(e: CustomEvent) => {
          e.stopPropagation();
          this.dropdownOpen = false;
        }}
        @sl-show=${(e: CustomEvent) => {
          e.stopPropagation();
          if (hasNoNetworkContacts) {
            e.preventDefault();
            this.dropdownOpen = false;
            return;
          }
          this.dropdownOpen = true;
          this.updateContacts();
          // Disable flip so dropdown always appears below the input (Shoelace flips by default when near viewport edge)
          requestAnimationFrame(() => {
            const dropdown = this.renderRoot?.querySelector("sl-dropdown") as HTMLElement & {
              reposition?: () => void;
            };
            const popup = dropdown?.shadowRoot?.querySelector("sl-popup") as HTMLElement & {
              flip?: boolean;
              reposition?: () => void;
            };
            if (popup) {
              popup.flip = false;
              popup.reposition?.();
            }
          });
        }}
      >
        ${selectedContact?.chain
          ? html`
              <div
                slot="trigger"
                class="trigger-display"
                @click=${(e: Event) => {
                  e.stopPropagation();
                  this.dropdownOpen = true;
                }}
              >
                <identicon-component
                  pubkey=${selectedContact.pubkey}
                  size="20"
                  avatarType=${selectedContact.avatarType || "discs"}
                  .avatarFile=${selectedContact.avatarFile}
                ></identicon-component>
                <span class="trigger-text"
                  >${this._currentInput}<span class="network-context"
                    >on ${selectedContact.chain}</span
                  ></span
                >
                <sl-icon
                  class="clear-button"
                  name="close"
                  library="material"
                  @click=${(e: Event) => {
                    e.stopPropagation();
                    this.handleClear();
                  }}
                ></sl-icon>
              </div>
            `
          : html`
              <sl-input
                slot="trigger"
                placeholder=${this.placeholder || getCopy("search-or-add-contact")}
                .value=${displayValue}
                ?disabled=${hasNoNetworkContacts}
                @sl-input=${this.handleTriggerInput}
                @keydown=${this.handleTriggerKeyDown}
                @click=${(e: Event) => {
                  e.stopPropagation();
                  if (!hasNoNetworkContacts) this.dropdownOpen = true;
                }}
              >
                ${selectedContact
                  ? html`
                      <identicon-component
                        slot="prefix"
                        pubkey=${selectedContact.pubkey}
                        size="20"
                        avatarType=${selectedContact.avatarType || "discs"}
                        .avatarFile=${selectedContact.avatarFile}
                      ></identicon-component>
                    `
                  : html` <sl-icon slot="prefix" name="person" library="material"></sl-icon> `}
                ${this._currentInput || this.selectedPubkey
                  ? html`
                      ${(this.selectedPubkey
                        ? validatePubkey(this.selectedPubkey)
                        : validatePubkey(this._currentInput.trim())) &&
                      this._agentPresence === "present"
                        ? html`
                            <sl-icon
                              slot="suffix"
                              class="status-icon valid"
                              name="check"
                              library="material"
                            ></sl-icon>
                          `
                        : ""}
                      <sl-icon
                        slot="suffix"
                        class="clear-button"
                        name="close"
                        library="material"
                        @click=${(e: Event) => {
                          e.stopPropagation();
                          this.handleClear();
                        }}
                      ></sl-icon>
                    `
                  : html`
                      <sl-icon
                        slot="suffix"
                        class="expand-icon ${this.dropdownOpen ? "rotated" : ""}"
                        name="arrow_drop_down"
                        library="material"
                        @click=${(e: Event) => {
                          e.stopPropagation();
                          this.toggleDropdown();
                        }}
                      ></sl-icon>
                    `}
              </sl-input>
            `}
        <div class="dropdown-body">
          <div class="contacts-row">
            <sl-menu @sl-select=${this.onSelect} class="contacts-list">
              ${(() => {
                const searchedContacts = displayContacts.filter(contact => {
                  if (!this._currentInput || this._currentInput.trim() === "") return true;
                  const value = this._currentInput.toLowerCase();
                  return (
                    contact.name.toLowerCase().includes(value) ||
                    contact.pubkey.toLowerCase().includes(value)
                  );
                });

                return searchedContacts.length === 0
                  ? this.renderUnfoundContact(displayContacts.length === 0)
                  : searchedContacts.map(
                      contact => html`
                        <sl-menu-item
                          type="checkbox"
                          value=${contact.pubkey}
                          ?checked=${this.selectedPubkey === contact.pubkey}
                        >
                          <identicon-component
                            slot="prefix"
                            pubkey=${contact.pubkey}
                            size="20"
                            avatarType=${contact.avatarType || "discs"}
                            .avatarFile=${contact.avatarFile}
                          ></identicon-component>
                          <span
                            class="contact-info"
                            title=${contact.chain
                              ? `${contact.name} on ${contact.chain}`
                              : contact.name}
                            ><span class="contact-name-truncatable">${contact.name}</span
                            >${contact.chain
                              ? html`<span class="network-context"> on ${contact.chain}</span>`
                              : ""}</span
                          >
                        </sl-menu-item>
                      `
                    );
              })()}
            </sl-menu>
          </div>
        </div>
      </sl-dropdown>
      ${validatePubkey(this._currentInput.trim())
        ? html`<div class="full-key" data-testid="unyt-recipient-full-key">
            ${this._currentInput.trim()}
          </div>`
        : ""}
      ${hasNoNetworkContacts
        ? html`
            <div
              style="padding: 0.75em 0; text-align: center; color: var(--sl-color-neutral-500); width: 100%; box-sizing: border-box;"
            >
              <p style="margin: 0 0 12px;">
                ${getCopy("no-contacts-registered-prefix")} ${this.filterByChain}
                ${getCopy("no-contacts-registered-suffix")}
              </p>
              <sl-button
                style="width: 100%; margin: 0;"
                variant="secondary"
                @click=${() => {
                  const input = this._currentInput.trim();
                  const pubkey = this.selectedPubkey || (validatePubkey(input) ? input : null);
                  this.dispatchEvent(
                    new CustomEvent("open-contacts-modal", {
                      bubbles: true,
                      composed: true,
                      detail: {
                        chain: this.filterByChain,
                        pubkey: pubkey,
                      },
                    })
                  );
                }}
              >
                <sl-icon library="material" name="person_add" slot="prefix"></sl-icon>
                ${getCopy("add-contact")}
              </sl-button>
            </div>
          `
        : ""}
      ${this._isBridgedContact && !this.transferModalMode
        ? html`
            <div class="inline-warning">
              <sl-icon library="material" name="info"></sl-icon>
              <span>${getCopy("cannot-select-bridged-contact")}</span>
            </div>
          `
        : ""}
      ${this._agentPresence === "absent" && !this._isBridgedContact
        ? html`
            <div class="inline-warning">
              <sl-icon library="material" name="info"></sl-icon>
              <span
                >${getCopy("agent-not-found-on-network")}${this.transferModalMode
                  ? html` ${getCopy("agent-bridged-network-verify")}`
                  : ""}</span
              >
            </div>
          `
        : ""}
      ${this._agentPresence === "unknown" && !this._isBridgedContact
        ? html`
            <div class="inline-warning">
              <sl-icon library="material" name="info"></sl-icon>
              <span>${getCopy("agent-check-unavailable")}</span>
            </div>
          `
        : ""}
      ${(() => {
        // Show informative UX when user has selected a saved contact without the required network (transfer modal)
        if (!this.filterByChain || !this.selectedPubkey) return "";
        const selectedContactFromAll = this._heldAllContacts.find(
          c => c.pubkey === this.selectedPubkey
        );
        const isSelectedContactWithoutNetwork =
          selectedContactFromAll && selectedContactFromAll.chain !== this.filterByChain;
        if (!isSelectedContactWithoutNetwork) return "";
        return html`
          <div>
            <div class="inline-warning">
              <sl-icon library="material" name="info"></sl-icon>
              <span
                >This agent is not registered in the ${this.filterByChain} network. Assign the
                ${this.filterByChain} network to this contact or choose another address.</span
              >
            </div>
            <sl-button
              variant="primary"
              size="small"
              @click=${() => {
                this.dispatchEvent(
                  new CustomEvent("open-contacts-modal", {
                    bubbles: true,
                    composed: true,
                    detail: {
                      chain: this.filterByChain,
                      pubkey: this.selectedPubkey,
                    },
                  })
                );
              }}
            >
              Assign Network
            </sl-button>
          </div>
        `;
      })()}
    `;
  }
}
