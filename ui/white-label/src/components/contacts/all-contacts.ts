import { LitElement, css, html, nothing } from "lit";
import { customElement, eventOptions, property, state, query } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { customStyles } from "../../styles/custom-css";
import { contactsDB } from "../../services/db/contacts-db";
import { HeldContactsScope } from "../../services/db/held-contacts";
import { Contact } from "../../types/contacts";
import "../identicon/identicon-component";
import "../error-message";
import { getCopy } from "../../copy/copy";
// import { isWeaveContext, RenderInfo } from "@theweave/api";
import { RenderInfo } from "@theweave/api";
import { connectionService, statusService } from "../../services";
import { announceContactsChanged } from "../../utils/contacts-changed";
import { valueNetworkNow } from "../../services/client/current-value-network";
import { AgentPubKey, encodeHashToBase64, decodeHashFromBase64 } from "@holochain/client";
import { decode } from "@msgpack/msgpack";
import {
  isHolochainKey,
  isHolochainAgentKey,
  isEthereumKey,
  isSolanaKey,
  isBitcoinKey,
  validatePubkey,
  validatePubkeyForNetwork,
} from "../../utils/validation";
import { truncateHash } from "../../utils/formatters";
import { errorMessage } from "../../services/dht-retry";
import { ResponsiveController } from "../../utils/responsive-controller";
import { KeyboardSubmitController } from "../../utils/keyboard-submit-controller";
import { SlInputEvent } from "@shoelace-style/shoelace";
import { visuallyHidden } from "../../styles/visually-hidden";

@customElement("all-contacts")
export class AllContacts extends LitElement {
  private _responsive = new ResponsiveController(this);
  @property({ type: Boolean }) isOpen: boolean = false;
  @property({ type: String }) editContactPubkey: string | undefined = undefined;
  @property({ type: String }) prefillChain: string | undefined = undefined;
  @property({ type: Boolean }) forceFormView: boolean = false;
  @property({ type: Boolean }) embedded = false;
  @state() private _contacts: Contact[] = [];
  @state() private _filteredContacts: Contact[] = [];
  private _heldScope = new HeldContactsScope();
  @state() private _importDuplicatesDialog: boolean = false;
  @state() private _duplicateContacts: Contact[] = [];
  @state() private _newContacts: Contact[] = [];

  // New view states
  @state() private _view: "list" | "form" = "list";
  @state() private _editExisting: string | undefined = undefined;
  /**
   * The value network the row in the form was opened from. A contact is keyed by network and
   * pubkey together, so a form that outlived a switch is holding half an identity: the same
   * address is a different contact on the network that is open now.
   */
  private _editExistingFrom: string | undefined = undefined;
  @state() private _pubkey: string = "";
  @state() private _contactName: string = "";
  @state() private _notes: string = "";
  @state() private _selectedChain: string = "";
  @state() private _saving: boolean = false;
  @state() private _toastMessage: [string, string] | null = null;
  /** A failure raised from the list view, where the form's inline message is off-screen. */
  @state() private _failureMessage: [string, string] | null = null;
  @state() private _validationAttempted: boolean = false;
  @state() private _showLimitFeedback: boolean = false;

  @state() private _avatarType: string = "discs";
  @state() private _avatarFile: File | Blob | null = null;
  @state() private _initialName: string = "";
  @state() private _initialNotes: string = "";
  @state() private _initialChain: string = "";
  @state() private _scrolled: boolean = false;
  @state() private _canScrollMore: boolean = false;
  @state() private _deleteAllDialog: boolean = false;
  @state() private _confirmingDelete = false;
  @state() private _csvErrors: string[] = [];
  @state() private _editingContactName = false;
  @state() private _editingContactNote = false;

  @query("input.csv-upload") private _csvInput!: HTMLInputElement;

  private _feedbackTimeout: any;
  private _scrollLock: boolean = false;

  constructor() {
    super();
  }

  private _keyboard = new KeyboardSubmitController(this, {
    isActive: () => this.isOpen && this._view === "form",
    onSubmit: () => this._handleSubmit(),
  });

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("resize", this._handleResize);
    // if (isWeaveContext()) {
    //   this._isMobile = false;
    // }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("resize", this._handleResize);
  }

  @eventOptions({ passive: true })
  private _handleScroll(e: Event) {
    if (this._scrollLock) return;

    const target = e.target as HTMLElement;
    const scrollTop = target.scrollTop;

    // Check if there's more content to scroll down (account for mask/fade effect and bottom padding)
    const hasMoreBelow = target.scrollTop + target.clientHeight < target.scrollHeight - 80;
    if (this._canScrollMore !== hasMoreBelow) {
      this._canScrollMore = hasMoreBelow;
    }

    // Once scrolled, stay in compact mode until fully back to top
    if (!this._scrolled && scrollTop > 10) {
      this._scrollLock = true;
      this._scrolled = true;
      // Allow scroll events again after layout settles
      setTimeout(() => {
        this._scrollLock = false;
      }, 350);
    } else if (this._scrolled && scrollTop <= 0) {
      this._scrolled = false;
    }
  }

  private _handleWheel = (e: WheelEvent) => {
    const target = e.currentTarget as HTMLElement;
    // Only slow down scroll if there's overflow
    if (target.scrollHeight > target.clientHeight) {
      e.preventDefault();
      // Slow down scroll by reducing delta (0.3 = 30% of normal speed)
      const slowFactor = 0.3;
      const newScrollTop = target.scrollTop + e.deltaY * slowFactor;

      // Ensure we can reach the very top and bottom (use same threshold as _canScrollMore: 80px)
      const maxScroll = target.scrollHeight - target.clientHeight;
      if (e.deltaY > 0 && newScrollTop > maxScroll - 80) {
        // Scrolling down and close to bottom - snap to bottom
        target.scrollTop = maxScroll;
      } else if (e.deltaY < 0 && newScrollTop < 10) {
        // Scrolling up and close to top - snap to top
        target.scrollTop = 0;
      } else {
        target.scrollTop = newScrollTop;
      }
    }
  };

  private _scrollToTop() {
    const scrollArea = this.shadowRoot?.querySelector(".contacts-scroll-area");
    if (scrollArea) {
      scrollArea.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  private _scrollDown() {
    const scrollArea = this.shadowRoot?.querySelector(".contacts-scroll-area") as HTMLElement;
    if (scrollArea) {
      const remainingScroll =
        scrollArea.scrollHeight - scrollArea.scrollTop - scrollArea.clientHeight;
      // If close to bottom, scroll to the very bottom; otherwise scroll by 80% of visible height
      if (remainingScroll < scrollArea.clientHeight) {
        scrollArea.scrollTo({ top: scrollArea.scrollHeight, behavior: "smooth" });
      } else {
        const scrollAmount = scrollArea.clientHeight * 0.8;
        scrollArea.scrollBy({ top: scrollAmount, behavior: "smooth" });
      }
    }
  }

  private _scrollUp() {
    const scrollArea = this.shadowRoot?.querySelector(".contacts-scroll-area") as HTMLElement;
    if (scrollArea) {
      // If close to top, scroll to the very top; otherwise scroll up by 80% of visible height
      if (scrollArea.scrollTop < scrollArea.clientHeight) {
        scrollArea.scrollTo({ top: 0, behavior: "smooth" });
      } else {
        const scrollAmount = scrollArea.clientHeight * 0.8;
        scrollArea.scrollBy({ top: -scrollAmount, behavior: "smooth" });
      }
    }
  }

  private _handleResize = () => {
    requestAnimationFrame(() => this._checkScrollIndicator());
  };

  protected override willUpdate(changedProperties: Map<string, any>) {
    if (changedProperties.has("isOpen") && this.isOpen) {
      if (this.forceFormView && !!this.prefillChain) {
        this._selectedChain = this.prefillChain;
      }
      if (this.embedded) {
        if (this.forceFormView) {
          this._view = "form";
        } else {
          this._view = "list";
        }
        this._handleDialogOpen();
      }
    }
    if (changedProperties.has("isOpen") && !this.isOpen) {
      this._deleteAllDialog = false;
      this._confirmingDelete = false;
    }
  }

  private async _handleDialogOpen() {
    try {
      this._contacts = await this._heldScope.load();
      this._filteredContacts = this._contacts;

      if (this.editContactPubkey) {
        await this._openForm(this.editContactPubkey);
      } else if (this.forceFormView) {
        this._resetForm();
        if (!!this.prefillChain) {
          this._selectedChain = this.prefillChain;
        }
        this._view = "form";
      } else {
        this._view = "list";
        this._forgetEditing();
        this._resetForm();
      }
      this._scrolled = false;
      this.requestUpdate();

      // Check if there's scrollable content after render completes
      await this.updateComplete;
      setTimeout(() => {
        this._checkScrollIndicator();
      }, 100);
    } catch (err) {
      console.error("Failed to open contacts dialog:", err);
      // Otherwise a database that will not open is indistinguishable from a slow one: both leave
      // the list blank, and the user has neither a reason nor anything to try.
      this._failureMessage = [
        getCopy("error-occurred"),
        errorMessage(err) || getCopy("unknown-error"),
      ];
    }
  }

  private _checkScrollIndicator() {
    const scrollArea = this.shadowRoot?.querySelector(".contacts-scroll-area") as HTMLElement;
    if (scrollArea) {
      // Check if content overflows (with a small buffer for rounding)
      const hasMoreBelow = scrollArea.scrollHeight > scrollArea.clientHeight + 5;
      if (this._canScrollMore !== hasMoreBelow) {
        this._canScrollMore = hasMoreBelow;
      }
    }
  }

  private _handleDialogClose() {
    this._clearSearchFilter();
    this._deleteAllDialog = false;
    this._confirmingDelete = false;
    this.dispatchEvent(new CustomEvent("close-contacts", { bubbles: true, composed: true }));
  }

  private _clearSearchFilter() {
    this._filteredContacts = this._contacts;
    const searchInput = this.shadowRoot?.querySelector(".search-input") as HTMLInputElement | null;
    if (searchInput) {
      searchInput.value = "";
    }
  }

  private _requestClose() {
    this._handleDialogClose();
  }

  private get _heldContacts(): Contact[] {
    return this._heldScope.stale ? [] : this._contacts;
  }

  private get _heldFilteredContacts(): Contact[] {
    return this._heldScope.stale ? [] : this._filteredContacts;
  }

  private get _effectiveChain(): string | undefined {
    return this._selectedChain || this.prefillChain || undefined;
  }

  private _isValidKeyForContext(pubkey: string): boolean {
    return this._effectiveChain
      ? validatePubkeyForNetwork(pubkey, this._effectiveChain)
      : validatePubkey(pubkey);
  }

  private get _isFormValid(): boolean {
    const name = this._contactName.trim();
    const pubkey = this._pubkey.trim();
    return (
      name !== "" &&
      name !== pubkey &&
      this._isValidKeyForContext(this._pubkey) &&
      !this._isOwnPubkey
    );
  }

  private get _isOwnPubkey(): boolean {
    if (!this._pubkey?.trim() || !connectionService.client?.myPubKey) return false;
    return this._pubkey.trim() === (connectionService.myPubKeyB64 ?? "");
  }

  /** Both halves of the row's identity, the network taken from the read that produced the row. */
  private _rememberEditing(pubkey: string, valueNetwork: string | undefined) {
    this._editExisting = pubkey;
    this._editExistingFrom = valueNetwork;
  }

  private _forgetEditing() {
    this._editExisting = undefined;
    this._editExistingFrom = undefined;
  }

  /** Whether the form names a row, and if so one this value network holds. */
  private get _editingThisNetwork(): boolean {
    return !this._editExisting || this._editExistingFrom === valueNetworkNow();
  }

  private get _hasChanges(): boolean {
    if (!this._editExisting) return true;
    return (
      this._contactName !== this._initialName ||
      this._notes !== this._initialNotes ||
      this._selectedChain !== this._initialChain
    );
  }

  private get _canSave(): boolean {
    return this._isFormValid && this._hasChanges;
  }

  private _resetForm() {
    this._pubkey = "";
    this._contactName = "";
    this._notes = "";
    this._selectedChain = "";
    this._avatarType = "discs";
    this._avatarFile = null;
    this._toastMessage = null;
    this._validationAttempted = false;
    this._showLimitFeedback = false;
    if (this._feedbackTimeout) clearTimeout(this._feedbackTimeout);
    this._forgetEditing();

    this._initialName = "";
    this._initialNotes = "";
    this._initialChain = "";
  }

  private async _openForm(contactPubkey?: string) {
    this._validationAttempted = false;
    this._showLimitFeedback = false;
    this._editingContactName = false;
    this._editingContactNote = false;
    this._clearSearchFilter();
    if (this._feedbackTimeout) clearTimeout(this._feedbackTimeout);
    try {
      if (contactPubkey) {
        const { valueNetwork, contact } = await contactsDB.readContact(contactPubkey);
        if (contact) {
          this._rememberEditing(contactPubkey, valueNetwork);
          this._pubkey = contact.pubkey;
          this._contactName = contact.name;
          this._notes = contact.notes || "";
          this._selectedChain = contact.chain || "";
          this._avatarType = contact.avatarType || "discs";
          this._avatarFile = contact.avatarFile ?? null;

          this._initialName = this._contactName;
          this._initialNotes = this._notes;
          this._initialChain = this._selectedChain;

          if (this.prefillChain && this._selectedChain !== this.prefillChain) {
            this._selectedChain = this.prefillChain;
          }
        } else {
          // If contact not found, reset form and set prefilled network if provided
          this._resetForm();
          this._pubkey = contactPubkey;
          if (!!this.prefillChain) {
            this._selectedChain = this.prefillChain;
          }
        }
      } else {
        // If we're forcing the from display, set prefilled network if provided
        this._resetForm();
        if (this.forceFormView && !!this.prefillChain) {
          this._selectedChain = this.prefillChain;
        }
      }
      this._view = "form";
    } catch (err) {
      console.error("Failed to open contact form:", err);
    }
  }

  private _goBack() {
    this._confirmingDelete = false;
    if (this.forceFormView) {
      this._handleDialogClose();
    } else {
      this._view = "list";
    }
  }

  private async _handlePubkeyLookup() {
    try {
      if (validatePubkey(this._pubkey)) {
        const { valueNetwork, contact: existing } = await contactsDB.readContact(this._pubkey);
        if (existing) {
          this._rememberEditing(existing.pubkey, valueNetwork);
          this._contactName = existing.name;
          this._notes = existing.notes || "";
          this._selectedChain = existing.chain || "";
          this._avatarType = existing.avatarType || "discs";
          this._avatarFile = existing.avatarFile ?? null;

          this._initialName = this._contactName;
          this._initialNotes = this._notes;
          this._initialChain = this._selectedChain;

          if (this.prefillChain && this._selectedChain !== this.prefillChain) {
            this._selectedChain = this.prefillChain;
          }
        } else {
          // If it's a valid pubkey but doesn't exist, and we weren't already in edit mode
          // from an external property, reset to "Add" mode
          if (!this.editContactPubkey) {
            this._forgetEditing();
          }

          // For Holochain agent keys, check if they exist on the network
          if (isHolochainAgentKey(this._pubkey)) {
            try {
              const exists = await statusService.agentDataPresent(
                decodeHashFromBase64(this._pubkey)
              );
              if (exists === true) {
                this._toastMessage = null;
              }
            } catch (err) {
              console.error("Error checking agent status:", err);
            }
          }
        }
      } else {
        if (!this.editContactPubkey) {
          this._forgetEditing();
        }
      }
    } catch (err) {
      console.error("Failed to look up pubkey:", err);
    }
    this.requestUpdate();
  }

  private _syncFormFromDOM() {
    // Only sync when in add mode - in edit mode we show saved-pubkey-display (no sl-input),
    // so querying .agent-key-input would return null and we'd incorrectly clear _pubkey.
    if (this._editExisting) return;

    // Sync from DOM in case @sl-input bindings missed updates (e.g. when opened from Pay modal).
    // sl-dialog teleports content to body when open, so query shadowRoot first, then document.
    type SlInputWithValue = HTMLInputElement & { value?: string };
    const agentKeyInput = (this.shadowRoot?.querySelector(".agent-key-input") ??
      document.querySelector("sl-dialog.main-dialog .agent-key-input")) as SlInputWithValue | null;
    const nameInput = (this.shadowRoot?.querySelector(".name-input") ??
      document.querySelector("sl-dialog.main-dialog .name-input")) as SlInputWithValue | null;
    const domPubkey = (agentKeyInput?.value ?? "").trim();
    const domName = (nameInput?.value ?? "").trim();
    if (domPubkey !== this._pubkey) this._pubkey = domPubkey;
    if (domName !== this._contactName) this._contactName = domName;
  }

  private async _handleSubmit() {
    this._syncFormFromDOM();
    this._validationAttempted = true;
    if (!this._isFormValid) {
      if (this._isOwnPubkey) {
        this._toastMessage = ["Cannot Save", getCopy("cannot-save-self-as-contact")];
      } else if (!this._contactName.trim()) {
        this._toastMessage = ["Required", "Name is required"];
      } else if (this._contactName.trim() === this._pubkey.trim()) {
        this._toastMessage = ["Cannot Save", getCopy("contact-name-cannot-be-pubkey")];
      } else if (!this._isValidKeyForContext(this._pubkey)) {
        const chain = this._effectiveChain;
        this._toastMessage = chain
          ? ["Invalid Key", `Key does not match the expected format for ${chain}`]
          : ["Invalid Key", "Invalid Agent Key format"];
      }
      return;
    }

    const contact: Contact = {
      pubkey: this._pubkey,
      name: this._contactName,
      notes: this._notes,
      avatarType: this._avatarType,
      avatarFile: (this._avatarFile ?? undefined) as File | Blob | null,
      updatedAt: Date.now(),
    };
    if (this._selectedChain) contact.chain = this._selectedChain;

    if (!this._editingThisNetwork) {
      // The form names a row on a network the app has left, and the write below scopes to
      // whichever one is open. Saving here would put this form into a row it never came from.
      // Left on the form, both its buttons would go on refusing with nothing to show for it.
      this._toastMessage = [getCopy("error-occurred"), getCopy("contact-not-saved")];
      this._forgetEditing();
      this._goBack();
      return;
    }

    this._saving = true;
    let written: boolean;
    try {
      // Updated rather than blocked when the address is already here: the user asked to save it.
      const existing = this._editExisting ? true : !!(await contactsDB.getContact(this._pubkey));
      written = existing
        ? await contactsDB.updateContact(contact)
        : await contactsDB.addContact(contact);
    } catch (e) {
      console.error(e);
      this._toastMessage = [getCopy("error-occurred"), errorMessage(e) || getCopy("unknown-error")];
      this.requestUpdate();
      return;
    } finally {
      this._saving = false;
    }

    if (!written) {
      // The row was there when the form opened and is not there now, on a network that has not
      // changed: something else removed it.
      console.warn("[contacts] the save wrote nothing:", contact.pubkey);
      this._toastMessage = [getCopy("error-occurred"), getCopy("contact-not-saved")];
      this.requestUpdate();
      return;
    }

    // Past the write, so nothing here can report a saved contact as a failed one.
    await this._refreshAfterWrite();

    // Dispatched before closing so app-element still has forceContactFormView true and can close
    // contacts, returning the user to where they came from (e.g. transfer-out).
    const saved = { pubkey: contact.pubkey, name: contact.name };
    this.dispatchEvent(
      new CustomEvent("contact-saved", { bubbles: true, composed: true, detail: saved })
    );
    document.dispatchEvent(new CustomEvent("contact-saved", { bubbles: false, detail: saved }));
    announceContactsChanged();

    if (this.forceFormView) {
      this._handleDialogClose();
    } else {
      this._view = "list";
    }
  }

  /** Reloads what the screen shows after a write. A failure here is not a failed write. */
  private async _refreshAfterWrite(): Promise<void> {
    try {
      this._contacts = await this._heldScope.load();
      this._filteredContacts = this._contacts;
    } catch (e) {
      console.error("The contact was saved, but the list could not be reloaded:", e);
    }
  }

  private async _deleteContact() {
    if (!this._editExisting) return;
    if (!this._editingThisNetwork) {
      // The row named belongs to a network the app has left and the delete below scopes to
      // whichever one is open, so it would destroy a contact this form never showed. Deletion is
      // irreversible, so it refuses rather than guessing, as the delete-all path does.
      this._forgetEditing();
      this._goBack();
      return;
    }
    try {
      await contactsDB.deleteContact(this._editExisting);
      announceContactsChanged();
    } catch (err) {
      console.error("Failed to delete contact:", err);
      this._toastMessage = [
        getCopy("error-occurred"),
        errorMessage(err) || getCopy("unknown-error"),
      ];
      return;
    }

    // Past the delete, so a reload that fails cannot report a contact that is gone as still here.
    await this._refreshAfterWrite();
    this._confirmingDelete = false;
    this._view = "list";
  }

  async deleteAllContacts() {
    if (!this._heldScope.resolved) {
      // The confirmation counted a list this value network has not answered for, and the clear
      // below scopes to whichever one is open now. Deletion is irreversible, so it does not guess.
      this._deleteAllDialog = false;
      return;
    }
    try {
      await contactsDB.clearContacts();
      announceContactsChanged();
      this._contacts = [];
      this._filteredContacts = [];
      this._deleteAllDialog = false;
      requestAnimationFrame(() => this._checkScrollIndicator());
    } catch (err) {
      console.error("Failed to delete all contacts:", err);
      // The form's inline message is off-screen from the list view, and leaving the confirmation
      // open with no explanation is indistinguishable from a dead button.
      this._deleteAllDialog = false;
      this._failureMessage = [
        getCopy("error-occurred"),
        errorMessage(err) || getCopy("unknown-error"),
      ];
    }
  }

  private _dataUrlToBlob(dataUrl: string): Blob | null {
    try {
      const matches = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (!matches || matches.length !== 3) return null;
      const mimeType = matches[1]!;
      const base64Data = matches[2]!;
      const binaryString = atob(base64Data);
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      return new Blob([bytes], { type: mimeType });
    } catch (error) {
      return null;
    }
  }

  private async importMossContacts() {
    try {
      const renderInfo = (await connectionService.weaveClient?.renderInfo) as RenderInfo;
      if (!renderInfo || renderInfo.type !== "applet-view") return;

      const mossAgents: AgentPubKey[] = await renderInfo.profilesClient?.getAgentsWithProfile();
      if (mossAgents && mossAgents.length > 0) {
        let contactsToAdd: Contact[] = [];
        for (const agentPubKey of mossAgents) {
          const agentRecord = await renderInfo.profilesClient?.getAgentProfile(agentPubKey);
          const entry = (agentRecord?.record?.entry as any)?.Present?.entry;
          if (entry) {
            const decoded = decode(entry) as any;
            let avatarBlob: Blob | null = null;
            const avatarDataUrl = decoded?.fields?.avatar;
            if (
              avatarDataUrl &&
              typeof avatarDataUrl === "string" &&
              avatarDataUrl.startsWith("data:")
            ) {
              avatarBlob = this._dataUrlToBlob(avatarDataUrl);
            }
            contactsToAdd.push({
              pubkey: encodeHashToBase64(agentPubKey),
              name: decoded?.nickname,
              notes: "",
              avatarType: "upload",
              avatarFile: avatarBlob,
            });
          }
        }

        const existingPubkeys = new Set(this._heldContacts.map(c => c.pubkey));
        const duplicates: Contact[] = [];
        const newContacts: Contact[] = [];
        for (const contact of contactsToAdd) {
          if (existingPubkeys.has(contact.pubkey)) duplicates.push(contact);
          else newContacts.push(contact);
        }

        this._newContacts = newContacts;
        this._duplicateContacts = duplicates;
        if (duplicates.length > 0) this._importDuplicatesDialog = true;
        else await this._executeImport(false);
      }
    } catch (err) {
      console.error("Failed to import Moss contacts:", err);
    }
  }

  private async _executeImport(overwriteDuplicates: boolean) {
    try {
      let written = 0;
      for (const contact of this._newContacts) {
        if (await contactsDB.addContact(contact)) written++;
      }
      if (overwriteDuplicates) {
        for (const contact of this._duplicateContacts) {
          if (await contactsDB.updateContact(contact)) written++;
        }
      }
      if (written > 0) announceContactsChanged();
      this._contacts = await this._heldScope.load();
      this._filteredContacts = this._contacts;
      this._importDuplicatesDialog = false;
      this.requestUpdate();
    } catch (err) {
      console.error("Failed to import contacts:", err);
      this._importDuplicatesDialog = false;
      this._failureMessage = [
        getCopy("error-occurred"),
        errorMessage(err) || getCopy("unknown-error"),
      ];
    }
  }

  private _cancelImport() {
    this._importDuplicatesDialog = false;
    this._duplicateContacts = [];
    this._newContacts = [];
  }

  private _triggerCsvUpload() {
    this._csvInput?.click();
  }

  private async _handleCsvFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;

    const text = await file.text();
    input.value = "";

    const lines = text.split(/\r?\n/).filter(l => l.trim());
    if (lines.length === 0) return;

    let startIdx = 0;
    const firstCols = (lines[0] ?? "").split(",").map(c => c.trim().toLowerCase());
    if (firstCols.includes("key") || firstCols.includes("name") || firstCols.includes("note")) {
      startIdx = 1;
    }

    const errors: string[] = [];
    const parsed: Contact[] = [];

    for (let i = startIdx; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const cols = line.split(",").map(c => c.trim());
      const key = cols[0] ?? "";
      const name = cols[1] ?? "";
      const note = cols[2] ?? "";

      if (!key || !name) {
        errors.push(`Row ${i + 1}: missing key or name`);
        continue;
      }

      if (!validatePubkey(key)) {
        errors.push(
          `Row ${i + 1}: invalid key "${key.length > 20 ? key.slice(0, 20) + "…" : key}"`
        );
        continue;
      }

      parsed.push({ pubkey: key, name, notes: note, updatedAt: Date.now() });
    }

    this._csvErrors = errors;

    if (parsed.length === 0) return;

    const existingPubkeys = new Set(this._heldContacts.map(c => c.pubkey));
    const duplicates: Contact[] = [];
    const newContacts: Contact[] = [];
    for (const contact of parsed) {
      if (existingPubkeys.has(contact.pubkey)) duplicates.push(contact);
      else newContacts.push(contact);
    }

    this._newContacts = newContacts;
    this._duplicateContacts = duplicates;
    if (duplicates.length > 0) this._importDuplicatesDialog = true;
    else await this._executeImport(false);
  }

  override render() {
    const innerContent = html`
      ${this._failureMessage
        ? html`<error-message
            .toastMessage=${this._failureMessage}
            @error-dismissed=${() => {
              this._failureMessage = null;
            }}
          ></error-message>`
        : ""}
      <div class="modal-body">
        <div class="sliding-container ${this._view}">
          <!-- LIST VIEW -->
          <div class="view-panel list-view ${this._scrolled ? "scrolled" : ""}">
            <div class="list-header">
              <div class="header-top">
                ${this.embedded
                  ? html`<sl-button
                      variant="text"
                      class="back-btn"
                      @click=${() => this._handleDialogClose()}
                    >
                      <sl-icon slot="prefix" library="material" name="arrow_back"></sl-icon>
                      ${getCopy("back")}
                    </sl-button>`
                  : nothing}
                <h1>${getCopy("my-contacts")}</h1>
                ${this.embedded ? html`<div class="header-spacer"></div>` : nothing}
                <sl-button
                  variant="default"
                  class="add-button-icon ${this._scrolled ? "visible" : ""}"
                  @click=${(e: Event) => {
                    e.stopPropagation();
                    this._openForm();
                  }}
                >
                  <sl-icon name="add_circle" library="material"></sl-icon>
                </sl-button>
              </div>
              <div class="description-card ${this._scrolled ? "hidden" : ""}">
                <p class="description">${getCopy("contacts-description")}</p>
              </div>
              <div class="header-actions ${this._scrolled ? "compact" : ""}">
                <div class="action-buttons-top ${this._scrolled ? "hidden" : ""}">
                  <sl-button
                    variant="primary"
                    @click=${(e: Event) => {
                      e.stopPropagation();
                      this._openForm();
                    }}
                  >
                    ${getCopy("add-contact")}
                  </sl-button>
                </div>
                <div class="search-bar">
                  <sl-input
                    clearable
                    type="text"
                    placeholder=${getCopy("search-contacts")}
                    class="search-input"
                    @sl-input=${(e: SlInputEvent) => {
                      const value = (e.target as HTMLInputElement)?.value.toLowerCase() || "";
                      this._filteredContacts = this._contacts.filter(
                        c =>
                          c.name.toLowerCase().includes(value) ||
                          c.pubkey.toLowerCase().includes(value)
                      );
                      // Recheck scroll overflow after filtering
                      requestAnimationFrame(() => this._checkScrollIndicator());
                    }}
                  >
                    <sl-icon slot="prefix" name="search" library="material"></sl-icon>
                  </sl-input>
                </div>
              </div>
            </div>

            <div
              class="contacts-scroll-area ${this._canScrollMore ? "has-overflow" : ""}"
              @scroll=${this._handleScroll}
              @wheel=${this._handleWheel}
            >
              <div class="contacts-list">
                ${!this._heldScope.resolved
                  ? nothing
                  : this._heldContacts.length === 0
                    ? html`<div class="no-contacts">${getCopy("no-contacts")}</div>`
                    : this._heldFilteredContacts.length === 0
                      ? html`<div class="no-contacts">${getCopy("no-matching-contacts")}</div>`
                      : this._heldFilteredContacts.map(
                          contact => html`
                            <div class="contact-row" @click=${() => this._openForm(contact.pubkey)}>
                              <div class="contact-info-left">
                                <identicon-component
                                  pubkey=${contact.pubkey}
                                  size="40"
                                  avatarType="discs"
                                  .circle=${true}
                                ></identicon-component>
                                <div class="contact-text">
                                  <span class="contact-name">
                                    ${contact.name}
                                    ${contact.chain
                                      ? html`<span class="network-context"
                                          >on ${contact.chain}</span
                                        >`
                                      : ""}
                                  </span>
                                  <span class="contact-pubkey"
                                    >${truncateHash(contact.pubkey)}</span
                                  >
                                  ${contact.notes
                                    ? html` <div class="contact-list-note">${contact.notes}</div> `
                                    : ""}
                                </div>
                              </div>
                              <div class="contact-tags">
                                ${isHolochainKey(contact.pubkey)
                                  ? html`<sl-tag size="small" class="holochain"
                                      >hc agent key</sl-tag
                                    >`
                                  : ""}
                                ${isEthereumKey(contact.pubkey)
                                  ? html`<sl-tag size="small" class="ethereum">evm wallet</sl-tag>`
                                  : ""}
                                ${isSolanaKey(contact.pubkey)
                                  ? html`<sl-tag size="small" class="solana">solana</sl-tag>`
                                  : ""}
                                ${isBitcoinKey(contact.pubkey)
                                  ? html`<sl-tag size="small" class="bitcoin">bitcoin</sl-tag>`
                                  : ""}
                              </div>
                            </div>
                          `
                        )}
              </div>
            </div>

            <!-- Modal footer -->
            <div class="list-modal-footer">
              <div class="footer-actions">
                <div class="footer-left">
                  ${this._heldContacts.length > 0
                    ? html`
                        <sl-button
                          variant="text"
                          size="small"
                          class="delete-all-button"
                          @click=${() => {
                            if (this.embedded) {
                              this.dispatchEvent(
                                new CustomEvent("request-delete-all", {
                                  bubbles: true,
                                  composed: true,
                                  detail: { count: this._heldContacts.length },
                                })
                              );
                            } else {
                              this._deleteAllDialog = true;
                            }
                          }}
                        >
                          <sl-icon slot="prefix" name="delete" library="material"></sl-icon>
                          Delete All
                        </sl-button>
                      `
                    : ""}
                </div>
                <div class="footer-center">
                  ${this._scrolled
                    ? html`
                        <sl-button
                          variant="text"
                          size="small"
                          class="back-to-top-small"
                          @click=${(e: Event) => {
                            e.stopPropagation();
                            this._scrollToTop();
                          }}
                        >
                          <sl-icon slot="prefix" name="arrow_upward" library="material"></sl-icon>
                          Back to Top
                        </sl-button>
                      `
                    : ""}
                </div>
                <div class="footer-right">
                  <div
                    class="scroll-up-button ${!this._scrolled ? "disabled" : ""}"
                    @click=${(e: Event) => {
                      e.stopPropagation();
                      if (this._scrolled) this._scrollUp();
                    }}
                  >
                    <sl-icon name="arrow_upward" library="material"></sl-icon>
                  </div>
                  <div
                    class="scroll-down-button ${!this._canScrollMore ? "disabled" : ""}"
                    @click=${(e: Event) => {
                      e.stopPropagation();
                      if (this._canScrollMore) this._scrollDown();
                    }}
                  >
                    <sl-icon name="arrow_downward" library="material"></sl-icon>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- FORM VIEW -->
          <div class="view-panel form-view">
            <div class="header">
              <div class="header-row">
                <sl-button variant="text" class="back-btn" @click=${() => this._goBack()}>
                  <sl-icon slot="prefix" library="material" name="arrow_back"></sl-icon>
                  ${getCopy("back")}
                </sl-button>
                <h1>${this._editExisting ? getCopy("edit-contact") : getCopy("add-contact")}</h1>
              </div>
            </div>

            <div class="form-content">
              ${this._toastMessage
                ? html`<div class="error-msg">${this._toastMessage[1]}</div>`
                : ""}

              <!-- CSV import temporarily removed from UI -->

              <div class="form-card">
                ${this._editExisting
                  ? html`
                      <div class="saved-pubkey-display">
                        <span class="field-label">${getCopy("agent-key")}</span>
                        <div class="pubkey-with-identicon">
                          <identicon-component
                            pubkey=${this._pubkey}
                            size="32"
                            avatarType=${this._avatarType}
                            .avatarFile=${this._avatarFile}
                            .circle=${true}
                          ></identicon-component>
                          <span class="pubkey-text"
                            >${this._pubkey && this._pubkey.length >= 6
                              ? html`${this._pubkey.slice(0, -6)}<span class="pubkey-end"
                                    >${this._pubkey.slice(-6)}</span
                                  >`
                              : this._pubkey || "—"}</span
                          >
                        </div>
                      </div>
                    `
                  : html`
                      <sl-input
                        label=${getCopy("agent-key")}
                        .value=${this._pubkey}
                        @sl-input=${(e: SlInputEvent) => {
                          this._pubkey = (e.target as any).value;
                          if (
                            !this.editContactPubkey &&
                            !this._isValidKeyForContext(this._pubkey)
                          ) {
                            this._forgetEditing();
                          }
                          this.requestUpdate();
                        }}
                        @sl-change=${(e: SlInputEvent) => {
                          this._pubkey = (e.target as any).value ?? this._pubkey;
                          this._handlePubkeyLookup();
                        }}
                        placeholder="Enter public key"
                        class="agent-key-input ${this._validationAttempted &&
                        !this._isValidKeyForContext(this._pubkey)
                          ? "invalid-field"
                          : ""}"
                      >
                        ${this._pubkey
                          ? html`
                              <sl-icon
                                slot="suffix"
                                name=${this._isValidKeyForContext(this._pubkey) ? "check" : "close"}
                                library="material"
                                style="color: var(--sl-color-${this._isValidKeyForContext(
                                  this._pubkey
                                )
                                  ? "success"
                                  : "danger"}-500);"
                              ></sl-icon>
                            `
                          : ""}
                      </sl-input>
                      ${this._isOwnPubkey && this._pubkey?.trim()
                        ? html`<div class="own-pubkey-error">
                            ${getCopy("cannot-save-self-as-contact")}
                          </div>`
                        : ""}
                    `}
                ${this._effectiveChain
                  ? html`
                      <div class="network-display">
                        <span class="field-label">${getCopy("network")}</span>
                        <div class="network-value">
                          <sl-icon name="hub" library="material"></sl-icon>
                          <strong>${this._effectiveChain}</strong>
                        </div>
                      </div>
                    `
                  : ""}
                ${this._editExisting && !this._editingContactName
                  ? html` <div class="editable-field">
                      <div class="field-header">
                        <span class="field-label">${getCopy("name")}</span>
                        <sl-icon
                          library="material"
                          name="edit"
                          class="field-edit-icon"
                          @click=${() => {
                            this._editingContactName = true;
                          }}
                        ></sl-icon>
                      </div>
                      <span class="field-value">${this._contactName}</span>
                    </div>`
                  : this._editExisting
                    ? html` <div class="editable-field-input-row">
                        <sl-input
                          label=${getCopy("name")}
                          .value=${this._contactName}
                          @sl-input=${(e: SlInputEvent) =>
                            (this._contactName = (e.target as any).value)}
                          @sl-change=${(e: SlInputEvent) =>
                            (this._contactName = (e.target as any).value ?? this._contactName)}
                          placeholder="Enter name"
                          class="name-input ${this._validationAttempted && !this._contactName.trim()
                            ? "invalid-field"
                            : ""}"
                        ></sl-input>
                        <sl-icon
                          library="material"
                          name="check"
                          class="field-edit-icon"
                          @click=${() => {
                            this._editingContactName = false;
                          }}
                        ></sl-icon>
                      </div>`
                    : html`
                        <sl-input
                          label=${getCopy("name")}
                          .value=${this._contactName}
                          @sl-input=${(e: SlInputEvent) =>
                            (this._contactName = (e.target as any).value)}
                          @sl-change=${(e: SlInputEvent) =>
                            (this._contactName = (e.target as any).value ?? this._contactName)}
                          placeholder="Enter name"
                          class="name-input ${this._validationAttempted && !this._contactName.trim()
                            ? "invalid-field"
                            : ""}"
                        ></sl-input>
                      `}
                ${this._editExisting && !this._editingContactNote
                  ? html` <div class="editable-field">
                      <div class="field-header">
                        <span class="field-label">${getCopy("note")}</span>
                        <sl-icon
                          library="material"
                          name="edit"
                          class="field-edit-icon"
                          @click=${() => {
                            this._editingContactNote = true;
                          }}
                        ></sl-icon>
                      </div>
                      ${this._notes
                        ? html`<span class="field-value">${this._notes}</span>`
                        : html`<span class="field-value empty-note">No note</span>`}
                    </div>`
                  : this._editExisting
                    ? html` <div class="note-section">
                        <h3>${getCopy("note")} ${getCopy("optional")}</h3>
                        <div class="editable-field-input-row">
                          <sl-input
                            label=${getCopy("distinguish-contact-label")}
                            .value=${this._notes}
                            maxlength="24"
                            @sl-input=${(e: any) => {
                              this._notes = e.target.value;
                              if (this._notes.length < 24 && this._showLimitFeedback) {
                                this._showLimitFeedback = false;
                                if (this._feedbackTimeout) clearTimeout(this._feedbackTimeout);
                              }
                            }}
                            @keydown=${(e: KeyboardEvent) => {
                              if (
                                this._notes.length >= 24 &&
                                ![
                                  "Backspace",
                                  "Delete",
                                  "ArrowLeft",
                                  "ArrowRight",
                                  "Tab",
                                  "Escape",
                                  "Enter",
                                ].includes(e.key) &&
                                !e.ctrlKey &&
                                !e.metaKey &&
                                !e.altKey
                              ) {
                                this._showLimitFeedback = true;
                                if (this._feedbackTimeout) clearTimeout(this._feedbackTimeout);
                                this._feedbackTimeout = setTimeout(() => {
                                  this._showLimitFeedback = false;
                                  this.requestUpdate();
                                }, 5000);
                              }
                            }}
                            placeholder="Small note (max 24 chars)"
                            ?invalid=${this._showLimitFeedback}
                            class="note-input"
                          >
                            ${this._showLimitFeedback
                              ? html`<div
                                  slot="help-text"
                                  style="color: var(--sl-color-danger-300); font-weight: 600; margin-top: 4px;"
                                >
                                  Note cannot exceed 24 characters
                                </div>`
                              : ""}
                          </sl-input>
                          <sl-icon
                            library="material"
                            name="check"
                            class="field-edit-icon"
                            @click=${() => {
                              this._editingContactNote = false;
                            }}
                          ></sl-icon>
                        </div>
                      </div>`
                    : html`
                        <div class="note-section">
                          <h3>${getCopy("note")} ${getCopy("optional")}</h3>
                          <sl-input
                            label=${getCopy("distinguish-contact-label")}
                            .value=${this._notes}
                            maxlength="24"
                            @sl-input=${(e: any) => {
                              this._notes = e.target.value;
                              if (this._notes.length < 24 && this._showLimitFeedback) {
                                this._showLimitFeedback = false;
                                if (this._feedbackTimeout) clearTimeout(this._feedbackTimeout);
                              }
                            }}
                            @keydown=${(e: KeyboardEvent) => {
                              if (
                                this._notes.length >= 24 &&
                                ![
                                  "Backspace",
                                  "Delete",
                                  "ArrowLeft",
                                  "ArrowRight",
                                  "Tab",
                                  "Escape",
                                  "Enter",
                                ].includes(e.key) &&
                                !e.ctrlKey &&
                                !e.metaKey &&
                                !e.altKey
                              ) {
                                this._showLimitFeedback = true;
                                if (this._feedbackTimeout) clearTimeout(this._feedbackTimeout);
                                this._feedbackTimeout = setTimeout(() => {
                                  this._showLimitFeedback = false;
                                  this.requestUpdate();
                                }, 5000);
                              }
                            }}
                            placeholder="Small note (max 24 chars)"
                            ?invalid=${this._showLimitFeedback}
                            class="note-input"
                          >
                            ${this._showLimitFeedback
                              ? html`<div
                                  slot="help-text"
                                  style="color: var(--sl-color-danger-300); font-weight: 600; margin-top: 4px;"
                                >
                                  Note cannot exceed 24 characters
                                </div>`
                              : ""}
                          </sl-input>
                        </div>
                      `}
              </div>

              ${!this._editExisting && !this._effectiveChain
                ? html`
                    <div class="add-contact-notice-wrapper">
                      <div class="add-contact-notice">
                        <sl-icon name="info" library="material"></sl-icon>
                        <div>
                          <p>
                            <em
                              >${getCopy("add-contact-alternate-network-notice-prefix")}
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
                              ${getCopy("or")}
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
                              ${getCopy("add-contact-alternate-network-notice-suffix")}</em
                            >
                          </p>
                        </div>
                      </div>
                    </div>
                  `
                : ""}
              ${this._editExisting
                ? html`
                    <div class="delete-section">
                      <div class="delete-card">
                        <div>
                          ${!this._confirmingDelete
                            ? html`
                                <p><em>Would you like to delete this contact?</em></p>
                                <sl-button
                                  variant="danger"
                                  outline
                                  size="small"
                                  @click=${() => (this._confirmingDelete = true)}
                                  style="width: fit-content;"
                                >
                                  <sl-icon slot="prefix" name="trash" library="material"></sl-icon>
                                  Delete
                                </sl-button>
                              `
                            : html`
                                <p><em>Are you sure? This cannot be undone.</em></p>
                                <div class="delete-confirm-actions">
                                  <sl-button
                                    variant="default"
                                    size="small"
                                    @click=${() => (this._confirmingDelete = false)}
                                  >
                                    Cancel
                                  </sl-button>
                                  <sl-button
                                    variant="danger"
                                    size="small"
                                    @click=${this._deleteContact}
                                  >
                                    <sl-icon
                                      slot="prefix"
                                      name="delete"
                                      library="material"
                                    ></sl-icon>
                                    Delete
                                  </sl-button>
                                </div>
                              `}
                        </div>
                      </div>
                    </div>
                  `
                : ""}
            </div>

            <div class="footer form-footer">
              <div class="left-actions"></div>
              <div class="right-actions">
                <sl-button
                  variant="primary"
                  ?loading=${this._saving}
                  ?disabled=${!this._canSave}
                  @click=${this._handleSubmit}
                >
                  ${getCopy("save-contact")}
                </sl-button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    const secondaryDialogs = html`
      <!-- Duplicate Contacts Import Dialog -->
      <sl-dialog
        ?open=${this._importDuplicatesDialog}
        @sl-after-hide=${(e: Event) => e.stopPropagation()}
        label=${getCopy("import-contacts-duplicates-found")}
      >
        <div class="duplicates-content">
          <p>${getCopy("import-contacts-duplicates-message")}</p>
          <div class="import-summary">
            <div>
              <strong>${this._newContacts.length}</strong> new ${getCopy("import-contacts-count")}
            </div>
            <div>
              <strong>${this._duplicateContacts.length}</strong> ${getCopy(
                "import-contacts-duplicates-found"
              ).toLowerCase()}
            </div>
          </div>
        </div>

        <div class="row-right buttons" slot="footer">
          <sl-button variant="default" @click=${this._cancelImport}>
            ${getCopy("cancel")}
          </sl-button>
          <sl-button variant="primary" @click=${() => this._executeImport(false)}>
            ${getCopy("import-contacts-skip-duplicates")}
          </sl-button>
          <sl-button variant="warning" @click=${() => this._executeImport(true)}>
            ${getCopy("import-contacts-overwrite-duplicates")}
          </sl-button>
        </div>
      </sl-dialog>

      <!-- Delete All Contacts Confirmation Dialog (only for non-embedded mode) -->
      ${!this.embedded
        ? html`
            <sl-dialog
              ?open=${this._deleteAllDialog}
              @sl-after-hide=${(e: Event) => {
                e.stopPropagation();
                this._deleteAllDialog = false;
              }}
              label="Delete All Contacts"
              class="delete-all-dialog"
            >
              <div class="delete-all-content">
                <p>
                  Are you sure you want to delete all
                  <strong>${this._heldContacts.length}</strong> contacts?
                </p>
                <p class="warning-text">This action cannot be undone.</p>
              </div>

              <div class="row-right buttons" slot="footer">
                <sl-button variant="default" @click=${() => (this._deleteAllDialog = false)}>
                  ${getCopy("cancel")}
                </sl-button>
                <sl-button variant="danger" @click=${this.deleteAllContacts}>
                  <sl-icon slot="prefix" name="delete" library="material"></sl-icon>
                  Delete All
                </sl-button>
              </div>
            </sl-dialog>
          `
        : ""}
    `;

    if (this.embedded) {
      return html`
        <div class="embedded-contacts ${this._view === "list" ? "list-view-active" : ""}">
          ${innerContent}
        </div>
        ${secondaryDialogs}
      `;
    }

    return html`
      <sl-dialog
        class="main-dialog ${this._view === "list" ? "list-view-active" : ""}"
        ?open=${this.isOpen}
        @sl-after-show=${(e: Event) => {
          if (e.target === this.shadowRoot?.querySelector("sl-dialog.main-dialog")) {
            this._handleDialogOpen();
          }
        }}
        @sl-hide=${(e: Event) => {
          if (e.target === this.shadowRoot?.querySelector("sl-dialog.main-dialog")) {
            this._handleDialogClose();
          }
        }}
      >
        ${innerContent}
      </sl-dialog>
      ${secondaryDialogs}
    `;
  }

  static override styles = [
    sharedStyles,
    customStyles,
    css`
      sl-dialog::part(overlay) {
        background-color: rgba(0, 0, 0, 0.65);
        backdrop-filter: blur(4px);
      }

      .delete-all-dialog::part(overlay) {
        backdrop-filter: blur(4px);
        -webkit-backdrop-filter: blur(4px);
      }

      .main-dialog::part(panel) {
        --width: 450px;
        height: min(746px, 80vh);
        max-height: 80vh;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        box-shadow: 0 10px 40px rgba(0, 0, 0, 0.2);
        position: relative;
      }

      .embedded-contacts {
        position: relative;
        display: flex;
        flex-direction: column;
        height: 100%;
        overflow: hidden;
      }
      .embedded-contacts .modal-body {
        flex: 1;
        overflow: hidden;
      }
      .embedded-contacts .sliding-container {
        transition: none;
      }
      .embedded-contacts .view-panel {
        padding-top: 16px;
      }
      .embedded-contacts .header-top,
      .embedded-contacts .header-row {
        position: relative;
        justify-content: center;
      }
      .embedded-contacts .header-top h1,
      .embedded-contacts .header-row h1 {
        text-align: center;
        flex: none;
        margin: 1rem 0 !important;
      }

      .embedded-contacts .add-button-icon {
        position: absolute;
        right: 0;
      }
      .embedded-contacts .header-spacer {
        display: none;
      }
      .header-row {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        position: relative;
      }

      .header-row h1 {
        flex: none;
        text-align: center;
      }

      .header-spacer {
        width: 52px;
        flex-shrink: 0;
      }

      .back-btn {
        flex-shrink: 0;
        position: absolute;
        left: 0;
      }

      .back-btn::part(base) {
        color: var(--sl-color-neutral-600);
        font-size: var(--sl-font-size-medium);
        padding: 0;
      }

      .back-btn::part(base):hover {
        color: var(--sl-color-neutral-800);
      }

      sl-icon {
        font-variation-settings: "wght" 400;
      }

      .main-dialog::part(header) {
        position: absolute;
        top: 22px;
        right: 16px;
        z-index: 100;
        padding: 0;
        border-bottom: none !important;
      }

      .main-dialog::part(title) {
        display: none;
      }

      .main-dialog::part(header-actions) {
        padding-left: var(--header-spacing);
      }

      .main-dialog::part(close-button) {
        color: var(--sl-color-neutral-500);
        font-size: var(--sl-font-size-large);
      }

      .main-dialog::part(body) {
        padding: 0;
        display: flex;
        flex-direction: column;
        flex: 1;
        min-height: 0;
        overflow: hidden;
        max-height: none;
      }

      .main-dialog.list-view-active::part(body) {
        min-height: 0;
      }

      .modal-body {
        position: relative;
        width: 100%;
        height: 100%;
        overflow: hidden;
        display: flex;
        flex-direction: column;
      }

      .sliding-container {
        display: flex;
        width: 200%;
        height: 100%;
        transition: transform 0.4s cubic-bezier(0.4, 0, 0.2, 1);
        flex: 1;
        will-change: transform;
      }

      .sliding-container.list {
        transform: translateX(0);
      }

      .sliding-container.form {
        transform: translateX(-50%);
      }

      .view-panel {
        width: 50%;
        height: 100%;
        display: flex;
        flex-direction: column;
        padding: 32px;
        box-sizing: border-box;
        overflow: hidden;
      }

      .view-panel.list-view {
        min-height: 0;
        padding-bottom: 0;
      }

      .view-panel.form-view {
        overflow: hidden;
      }

      .list-header {
        flex-shrink: 0;
      }

      .header {
        flex-shrink: 0;
      }

      .header-top {
        display: flex;
        justify-content: flex-start;
        align-items: center;
        gap: 12px;
        margin-bottom: 24px;
        transition: margin-bottom 0.3s ease;
      }

      .view-panel.list-view.scrolled .header-top {
        margin-bottom: 16px;
      }

      .list-header h1,
      .header h1 {
        display: inline-block;
        font-size: var(--sl-font-size-x-large);
        font-weight: 600;
        margin: 0;
        color: var(--sl-color-neutral-700);
        position: relative;
        line-height: 1;
      }

      .list-header h1::after {
        content: "";
        position: absolute;
        bottom: -8px;
        left: 0;
        width: 100%;
        height: 2px;
        background-color: var(--blue-6);
      }

      .header h1::after {
        content: "";
        position: absolute;
        bottom: -8px;
        left: 0;
        width: 100%;
        height: 2px;
        background-color: var(--blue-6);
      }

      /* Add button icon (visible when scrolled) */
      .add-button-icon {
        opacity: 0;
        visibility: hidden;
        transition:
          opacity 0.3s ease,
          visibility 0.3s ease;
      }

      .add-button-icon.visible {
        opacity: 1;
        visibility: visible;
      }

      .add-button-icon::part(base) {
        width: 32px;
        height: 32px;
        padding: 0;
        display: flex;
        justify-content: center;
        align-items: center;
        background-color: transparent !important;
        border-color: transparent !important;
        color: var(--blue-6) !important;
        border-radius: 6px;
        font-size: var(--sl-font-size-medium);
      }

      .add-button-icon:hover::part(base) {
        color: var(--blue-7) !important;
      }

      .add-button-icon sl-icon {
        margin: 0;
        color: inherit;
        font-size: 1.5rem;
      }

      .action-buttons-top {
        display: flex;
        flex-direction: column;
        gap: 16px;
        margin-bottom: 16px;
        flex-shrink: 0;
        max-height: 100px;
        opacity: 1;
        overflow: hidden;
        transition:
          max-height 0.3s ease,
          opacity 0.3s ease,
          margin-bottom 0.3s ease;
      }

      .action-buttons-top.hidden {
        max-height: 0;
        opacity: 0;
        margin-bottom: 0;
      }

      .action-buttons-top sl-button::part(base) {
        display: flex;
        justify-content: center;
        align-items: center;
        padding: 16px;
        height: 56px;
        font-size: var(--sl-font-size-medium);
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.1em;
        border-radius: var(--sl-border-radius-large);
        width: 100%;
        background-color: var(--blue-6);
        border-color: var(--blue-6);
        color: white;
      }

      .action-buttons-top sl-button:not([disabled]):hover::part(base) {
        background-color: var(--blue-7);
        border-color: var(--blue-7);
      }

      .action-buttons-top sl-button::part(label) {
        padding: 0;
        flex: none;
      }

      .back-button {
        margin-bottom: 16px;
      }

      .back-button::part(base) {
        border-color: var(--sl-color-neutral-700);
        color: var(--sl-color-neutral-700);
        background-color: var(--sl-color-neutral-50);
        border-radius: 8px;
      }

      .back-button:hover::part(base) {
        background-color: var(--sl-color-neutral-100);
        border-color: var(--sl-color-neutral-800);
        color: var(--sl-color-neutral-800);
      }

      .description-card {
        background: var(--sl-input-background-color);
        border: 1px solid var(--blue-6);
        margin-top: -12px;
        padding: 12px 16px;
        border-radius: 8px;
        margin-bottom: 14px;
        max-height: 250px;
        opacity: 1;
        overflow: hidden;
        transition:
          max-height 0.3s ease,
          opacity 0.3s ease,
          margin-bottom 0.3s ease;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
      }

      .description-card.hidden {
        max-height: 0;
        opacity: 0;
        margin-bottom: 0;
        padding: 0 16px;
        border-color: transparent;
      }

      .description {
        font-size: var(--sl-font-size-small);
        line-height: 1.6;
        color: var(--sl-color-neutral-600);
        margin: 0;
      }

      .header-actions {
        display: flex;
        flex-direction: column;
        margin-bottom: 16px;
        transition: margin-bottom 0.3s ease;
      }

      .header-actions.compact {
        margin-bottom: 12px;
      }

      .search-bar {
        width: 100%;
        flex-shrink: 0;
      }

      .search-input::part(base) {
        border-color: var(--blue-5) !important;
        background: var(--sl-input-background-color);
        border-radius: var(--sl-border-radius-large);
      }

      .search-input::part(input) {
        color: var(--sl-color-neutral-400);
      }

      .search-input::part(input)::placeholder {
        color: var(--sl-color-neutral-500);
      }

      .search-input sl-icon {
        color: var(--sl-color-neutral-500);
      }

      .search-input:focus-within::part(base) {
        border-color: var(--sl-color-neutral-500) !important;
      }

      .search-input:focus-within::part(input) {
        color: var(--sl-color-neutral-500);
      }

      .search-input:focus-within sl-icon {
        color: var(--sl-color-neutral-500);
      }

      /* Scroll area for contacts */
      .contacts-scroll-area {
        flex: 1;
        overflow-y: auto;
        overflow-x: hidden;
        min-height: 0;
        /* Hide scrollbar */
        scrollbar-width: none;
        -ms-overflow-style: none;
      }

      /* Only apply fade effect when scrollable */
      .contacts-scroll-area.has-overflow {
        mask-image: linear-gradient(
          to bottom,
          transparent 0%,
          black 6%,
          black 85%,
          transparent 100%
        );
        -webkit-mask-image: linear-gradient(
          to bottom,
          transparent 0%,
          black 6%,
          black 85%,
          transparent 100%
        );
      }

      .contacts-scroll-area::-webkit-scrollbar {
        display: none;
      }

      .contacts-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding-top: 4px;
        padding-bottom: 24px; /* Allow last item to scroll past the bottom fade zone */
      }

      /* Modal footer area */
      .list-modal-footer {
        flex-shrink: 0;
        min-height: 44px;
        display: flex;
        justify-content: center;
        align-items: center;
        padding: 8px 0;
      }

      /* Footer actions container */
      .footer-actions {
        display: flex;
        justify-content: space-between;
        align-items: center;
        width: 100%;
      }

      .footer-left {
        display: flex;
        align-items: center;
        gap: 8px;
        flex: 1;
      }

      .footer-center {
        display: flex;
        align-items: center;
        justify-content: center;
        flex: 1;
      }

      .footer-right {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 8px;
        flex: 1;
      }

      .scroll-down-button,
      .scroll-up-button {
        display: flex;
        justify-content: center;
        align-items: center;
        width: 32px;
        height: 32px;
        border-radius: 50%;
        border: 2px solid var(--sl-color-neutral-300);
        color: var(--sl-color-neutral-400);
      }

      .scroll-down-button.disabled,
      .scroll-up-button.disabled {
        opacity: 0.3;
        pointer-events: none;
      }

      .scroll-down-button sl-icon,
      .scroll-up-button sl-icon {
        font-size: 1.25rem;
      }

      .footer-back-button {
        width: 100%;
      }

      .footer-back-button::part(base) {
        display: flex;
        justify-content: center;
        align-items: center;
        padding: 12px 16px;
        height: 44px;
        font-size: var(--sl-font-size-small);
        font-weight: 500;
        border-radius: 4px;
        width: 100%;
        background-color: var(--sl-color-neutral-100);
        border-color: var(--sl-color-neutral-300);
        color: var(--sl-color-neutral-600);
      }

      .footer-back-button:hover::part(base) {
        background-color: var(--sl-color-neutral-200);
        border-color: var(--sl-color-neutral-400);
        color: var(--sl-color-neutral-700);
      }

      .footer-back-button sl-icon {
        font-size: 1.1rem;
      }

      .delete-all-button::part(base) {
        color: var(--sl-color-danger-800) !important;
        font-size: var(--sl-font-size-x-small);
      }

      .delete-all-button::part(label) {
        color: var(--sl-color-danger-800);
      }

      .delete-all-button:hover::part(base) {
        color: var(--sl-color-danger-900) !important;
      }

      .delete-all-button:hover::part(label) {
        color: var(--sl-color-danger-900);
      }

      .delete-all-button sl-icon {
        font-size: 0.9rem;
        color: var(--sl-color-danger-800);
      }

      .delete-all-button:hover sl-icon {
        color: var(--sl-color-danger-900);
      }

      .back-to-top-small::part(base) {
        color: var(--sl-color-neutral-500);
        font-size: var(--sl-font-size-x-small);
      }

      .back-to-top-small:hover::part(base) {
        color: var(--sl-color-neutral-700);
      }

      .back-to-top-small sl-icon {
        font-size: 0.9rem;
      }

      /* Delete All Confirmation Dialog */
      .delete-all-dialog::part(panel) {
        max-width: 400px;
      }

      .delete-all-dialog::part(title) {
        font-size: var(--sl-font-size-x-large);
        font-weight: 600;
        color: var(--sl-color-neutral-700);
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

      .delete-all-content {
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        gap: 12px;
        padding: 16px 0;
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

      .contact-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 8px 0;
        border-bottom: 1px solid var(--sl-color-neutral-200);
        cursor: pointer;
      }

      .contact-row:last-child {
        border-bottom: none;
      }

      .contact-row:hover {
        background: rgba(0, 0, 0, 0.02);
      }

      .contact-info-left {
        display: flex;
        align-items: center;
        gap: 20px;
      }

      .contact-text {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }

      .contact-name {
        font-size: var(--sl-font-size-medium);
        font-weight: 600;
        color: var(--sl-color-neutral-700);
      }

      .network-context {
        font-size: 0.7em;
        font-style: italic;
        color: var(--sl-color-neutral-500);
        margin-left: 4px;
      }

      .contact-pubkey {
        font-size: var(--sl-font-size-x-small);
        color: var(--sl-color-neutral-500);
        font-family: var(--sl-font-mono);
      }

      .contact-tags {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 4px;
      }

      .contact-tags sl-tag::part(base) {
        border-radius: var(--sl-border-radius-large);
        font-size: 10px;
        height: auto;
        min-height: 18px;
        padding: 0 4px;
        width: 80px;
        box-sizing: border-box;
        justify-content: center;
      }

      .contact-tags sl-tag::part(content) {
        white-space: normal;
        text-align: center;
        line-height: 1.2;
        padding: 0 6px;
      }

      .contact-tags sl-tag.holochain::part(base) {
        background-color: rgb(52 0 130 / 82%);
        border-color: var(--unyt-purple);
        color: #fff;
        padding: 1px 8px;
      }

      .contact-tags sl-tag.ethereum::part(base) {
        background-color: var(--sl-color-primary-600);
        border-color: var(--sl-color-primary-600);
        color: #fff;
        padding: 1px 8px;
      }

      .contact-tags sl-tag.solana::part(base) {
        background-color: #9945ff;
        border-color: #9945ff;
        color: #fff;
        padding: 1px 8px;
      }

      .contact-tags sl-tag.bitcoin::part(base) {
        background-color: #f7931a;
        border-color: #f7931a;
        color: #fff;
        padding: 1px 8px;
      }

      .footer {
        margin-top: 8px;
        display: flex;
        justify-content: flex-end;
        flex-shrink: 0;
      }

      .footer.list-footer {
        margin-top: 0;
      }

      /* Form View Specifics */
      .form-content {
        margin-top: 1.8rem;
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        gap: 16px;
        overflow-y: auto;
      }

      .note-section {
        margin-top: 0;
        padding-top: 2px;
        position: relative;
      }

      .note-section h3 {
        font-size: var(--sl-font-size-medium);
        font-weight: 600;
        margin: 0 0 12px 0;
        color: var(--sl-color-neutral-500);
      }

      .note-input::part(base) {
        max-width: 250px;
      }

      .note-section sl-input::part(form-control-label) {
        font-weight: 400;
        margin-bottom: 12px;
      }

      .delete-card {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        padding: 12px;
        background: rgb(191 146 146 / 40%);
        border: 1px solid var(--unyt-debit-border);
        border-radius: 8px;
        margin: 0;
      }

      .delete-card p {
        margin: 0 0 8px;
        color: var(--unyt-debit-text);
        font-size: var(--sl-font-size-small);
      }

      .delete-card sl-button::part(base) {
        color: var(--unyt-debit-text);
        border-color: var(--unyt-debit-text);
      }

      .delete-card sl-button:hover::part(base) {
        color: var(--unyt-debit-text);
        border-color: var(--unyt-debit-text);
        background-color: var(--unyt-debit-bg);
      }

      .delete-confirm-actions {
        display: flex;
        gap: 8px;
        margin-top: 8px;
      }

      .delete-confirm-actions sl-button[variant="default"]::part(base) {
        background-color: rgba(0, 0, 0, 0.03);
      }

      .field-title {
        font-weight: 600;
        color: var(--sl-color-neutral-500);
        font-size: var(--sl-font-size-small);
      }

      .add-contact-notice-wrapper {
        display: flex;
        flex-direction: column;
        gap: 0;
        margin: 0;
      }

      .add-contact-notice {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        padding: 12px;
        background: var(--blue-1);
        border: 1px solid var(--blue-6);
        border-radius: 8px;
        margin: 0;
      }

      .import-card {
        background: rgb(143 174 86 / 10%);
        border-color: var(--profile-lime);
      }

      .import-card sl-button::part(base):hover {
        background: rgba(0, 0, 0, 0.04);
      }

      .form-card {
        display: flex;
        flex-direction: column;
        gap: 16px;
        padding: 16px;
        background: rgba(0, 0, 0, 0.03);
        border: 1px solid rgb(0 0 0 / 27%);
        border-radius: 8px;
      }

      .editable-field {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }

      .editable-field-input-row {
        display: flex;
        align-items: center;
        gap: 8px;
      }

      .editable-field-input-row sl-input {
        flex: 1;
      }

      .field-header {
        display: flex;
        align-items: center;
        gap: 6px;
        margin: 0px 0 4px 0;
      }

      .field-header .field-label {
        font-size: var(--sl-font-size-medium);
        font-weight: 600;
        color: var(--sl-color-neutral-500);
      }

      .field-edit-icon {
        font-size: 0.8rem;
        color: var(--sl-color-neutral-500);
        cursor: pointer;
        opacity: 0.7;
      }

      .field-edit-icon:hover {
        opacity: 1;
      }

      .field-value {
        font-size: var(--sl-font-size-medium);
        color: var(--sl-color-neutral-800);
        font-weight: 600;
        padding: 4px 10px;
        margin-left: 4px;
      }

      .field-value.empty-note {
        color: var(--sl-color-neutral-400);
        font-style: italic;
      }

      input.csv-upload {
        display: none;
      }

      .csv-errors {
        margin-top: 8px;
        font-size: var(--sl-font-size-small);
        color: var(--sl-color-danger-500);
      }

      .csv-error-row {
        padding: 2px 0;
      }

      .add-contact-notice sl-icon {
        flex-shrink: 0;
        color: var(--blue-8);
        font-size: var(--sl-font-size-large);
        margin-top: 2px;
      }

      .add-contact-notice p {
        margin: 0 0 6px 0;
        font-size: var(--sl-font-size-small);
        line-height: 1.5;
        font-weight: 300;
        color: var(--sl-color-neutral-700);
      }

      .add-contact-notice p:first-child {
        font-weight: 400;
      }
      .add-contact-notice p:last-child {
        margin-bottom: 0;
      }

      .form-footer {
        display: flex;
        justify-content: space-between;
        align-items: center;
        flex-shrink: 0;
      }

      .right-actions {
        display: flex;
        gap: 12px;
      }

      .error-msg {
        color: var(--sl-color-danger-300);
        font-size: var(--sl-font-size-small);
        padding: 8px;
        background: var(--sl-color-danger-50);
        border-radius: 4px;
      }

      .own-pubkey-error {
        color: var(--sl-color-danger-700);
        font-size: var(--sl-font-size-small);
      }

      .no-contacts {
        text-align: center;
        padding: 40px;
        font-size: var(--sl-font-size-small);
        color: var(--sl-color-neutral-400);
      }

      sl-input::part(base),
      sl-textarea::part(base) {
        border-color: var(--sl-color-neutral-500) !important;
        border-radius: var(--sl-border-radius-large);
      }

      sl-input:hover::part(base),
      sl-textarea:hover::part(base) {
        border-color: var(--sl-color-neutral-500) !important;
      }

      sl-input:focus-within::part(base),
      sl-textarea:focus-within::part(base) {
        border-color: var(--sl-color-neutral-500) !important;
      }

      sl-input::part(form-control-label),
      sl-textarea::part(form-control-label) {
        color: var(--sl-color-neutral-500);
        font-weight: 600;
        font-size: var(--sl-font-size-small);
      }

      sl-input[disabled]::part(form-control-label),
      sl-textarea[disabled]::part(form-control-label) {
        opacity: 0.5;
      }

      sl-input::part(input),
      sl-textarea::part(textarea) {
        color: var(--sl-color-neutral-500);
      }

      sl-input::part(input)::placeholder,
      sl-textarea::part(textarea)::placeholder {
        color: var(--sl-color-neutral-500);
      }

      .footer sl-button::part(base) {
        border-radius: var(--sl-border-radius-large);
      }

      .footer sl-button[variant="primary"]::part(base) {
        background-color: var(--blue-6);
        border-color: var(--blue-6);
        color: var(--sl-input-background-color);
      }

      .footer sl-button[variant="primary"]:hover::part(base) {
        background-color: var(--blue-7);
        border-color: var(--blue-7);
        color: var(--sl-input-background-color);
      }

      .footer sl-button[variant="neutral"]::part(base) {
        background-color: var(--sl-input-background-color);
        border-color: var(--sl-color-neutral-500);
        color: var(--sl-color-neutral-500);
      }

      .footer sl-button[variant="neutral"]:hover::part(base) {
        background-color: var(--sl-color-neutral-100);
        border-color: var(--sl-color-neutral-700);
        color: var(--sl-color-neutral-700);
      }

      .close-button::part(base) {
        background-color: var(--sl-color-neutral-700);
        border-color: var(--sl-color-neutral-700);
        color: white;
      }

      .close-button:hover::part(base) {
        background-color: var(--sl-color-neutral-900);
        border-color: var(--sl-color-neutral-900);
        color: white;
      }

      /* Validation Styles */
      .invalid-field::part(base),
      .invalid-field::part(combobox) {
        border-color: var(--sl-color-danger-300) !important;
      }

      .disabled-appearance::part(base) {
        opacity: 0.5;
        cursor: not-allowed;
        pointer-events: auto;
      }

      .disabled-appearance:hover::part(base) {
        opacity: 0.5;
        cursor: not-allowed;
      }

      .contact-list-note {
        font-size: var(--sl-font-size-x-small);
        font-style: italic;
        color: var(--sl-color-neutral-500);
        margin-top: 4px;
        max-width: 250px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .network-display {
        display: flex;
        flex-direction: column;
        gap: 0;
      }

      .network-display .field-label {
        font-size: var(--sl-font-size-medium);
        font-weight: 600;
        margin: 0 0 12px 0;
        color: var(--sl-color-neutral-500);
      }

      .network-value {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 12px 16px;
        background: var(--sl-color-primary-50);
        border: 1px solid var(--sl-color-primary-200);
        border-radius: 8px;
        color: var(--sl-color-primary-700);
        font-size: var(--sl-font-size-small);
      }

      .network-value sl-icon {
        font-size: var(--sl-font-size-large);
        color: var(--sl-color-primary-600);
      }

      .saved-pubkey-display {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .saved-pubkey-display .field-label {
        font-size: var(--sl-font-size-medium);
        font-weight: 600;
        color: var(--sl-color-neutral-500);
      }

      .agent-key-input::part(form-control-label),
      .name-input::part(form-control-label) {
        font-size: var(--sl-font-size-medium) !important;
        font-weight: 600;
        margin-bottom: 12px;
        color: var(--sl-color-neutral-500);
      }

      .pubkey-with-identicon {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        margin-left: 10px;
      }

      .pubkey-text {
        font-family: var(--sl-font-mono);
        font-size: var(--sl-font-size-small);
        color: var(--sl-color-neutral-600);
        word-break: break-all;
        line-height: 1.4;
        font-style: italic;
      }

      .pubkey-text .pubkey-end {
        font-weight: 700;
      }

      @media (max-width: 425px) {
        .main-dialog::part(panel) {
          height: 100vh;
          max-height: 100vh;
          width: 100vw;
          max-width: 100vw;
          border-radius: 0;
        }

        .modal-body {
          height: 100%;
          display: flex;
          flex-direction: column;
        }

        .description {
          font-size: var(--sl-font-size-x-small);
          line-height: 1.4;
        }

        .view-panel {
          height: 100%;
          min-height: 100%;
          padding: 24px;
          border-radius: 0;
        }

        .form-content {
          flex: 1;
        }

        /* Back shows its icon only, so the title fits between it and the dialog's close button. */
        .header-row,
        .embedded-contacts .header-top {
          padding: 0 44px;
        }

        .back-btn::part(base) {
          min-width: 44px;
          min-height: 44px;
          justify-content: center;
        }

        .back-btn::part(label) {
          ${visuallyHidden}
        }

        .form-footer {
          margin-top: auto;
          padding: 16px 24px;
          background: var(--unyt-main-bg);
          border-top: 1px solid var(--sl-color-neutral-200);
          position: sticky;
          bottom: 0;
          left: 0;
          right: 0;
          z-index: 10;
          display: flex;
          justify-content: flex-end;
          gap: 12px;
        }
      }

      @media (max-height: 700px) and (min-width: 426px) {
        .main-dialog::part(panel) {
          max-height: min(500px, 85vh);
        }

        .view-panel {
          padding: 20px 32px;
        }
      }
    `,
  ];
}
