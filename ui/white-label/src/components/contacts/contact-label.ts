import { html, css } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { HeldContactsScope } from "../../services/db/held-contacts";
import type { AgentSettings } from "../../services/db/agent-settings-db";
import { encodeHashToBase64 } from "@holochain/client";
import "@shoelace-style/shoelace/dist/components/dropdown/dropdown.js";
import "../identicon/identicon-component";
import { LiveLitElement } from "../../services/client/signal-store/store";
import { connectionService } from "../../services";
import { effect } from "../../services/client/helper";
import { Lane } from "../../types/lane";
import { Contact } from "../../types/contacts";
import { getCopy } from "../../copy/copy";
import { fireAndForget } from "../../utils/fire-and-forget";
import { CONTACTS_CHANGED } from "../../utils/contacts-changed";
import { syncStateService } from "../../services/client/sync-state-service";
import { truncateHash, truncateHashCompact, truncateHashProgressive } from "../../utils/formatters";

@customElement("contact-label")
export class ContactLabel extends LiveLitElement {
  private static _activeDropdownInstance: ContactLabel | null = null;
  @state() private _hasConnected: boolean = false;
  @property() pubkey: string = "";
  @property() theme: "light" | "dark" = "light";
  @property() size: number | null = null;
  @state() contact: Contact | null = null;
  private _heldScope = new HeldContactsScope();
  @state() agentAddress: string = "";
  @state() setName: string = getCopy("me");
  @property({ type: Boolean }) showName: boolean = true;
  @property({ type: Boolean }) uncontactable: boolean = false;
  /** When true, use compact pubkey format (...last6) for narrow spaces. Ignored when maxPubkeyChars is set. */
  @property({ type: Boolean }) compactPubkey: boolean = false;
  /** When set, use progressive truncation from ...last1 up to first6...last6 based on available width */
  @property({ type: Number }) maxPubkeyChars: number | null = null;
  /** When true, do not show hover tooltip on the agent identicon (e.g. in interaction detail modals). */
  @property({ type: Boolean }) noTooltip: boolean = false;
  /** When true, hide the bridging-agent/role line (e.g. in detail modal spenders/receivers). */
  @property({ type: Boolean }) hideRole: boolean = false;
  /** When true, show the full role line with wrapping (e.g. lane editor modals). Default keeps a single truncated line. */
  @property({ type: Boolean, attribute: "wrap-role" }) wrapRole: boolean = false;

  @query("sl-dropdown") private _contactDropdown?: HTMLElement & { show(): void; hide(): void };
  private _hideTimeout: ReturnType<typeof setTimeout> | null = null;

  static override styles = css`
    :host {
      display: inline-flex;
      align-items: center;
      gap: 0.5em;
      color: var(--theme-color, #2b2b38);
      flex-shrink: var(
        --contact-label-flex-shrink,
        1
      ); /* Default 1 so bridging-agent can truncate in constrained layouts */
      min-width: var(
        --contact-label-min-width,
        0
      ); /* Allow shrink so ellipsis works in flex/grid parents */
      max-width: var(--contact-label-max-width, none);
    }
    .pubkey {
      display: inline;
      white-space: nowrap;
      overflow: hidden;
      /* Truncate hash on the left via truncateHash(...). Avoid adding a second
         "right-side" ellipsis via CSS when the container clips it. */
      text-overflow: clip;
      max-width: 100%;
      min-width: 0;
      /* Match saved contact name styling */
      color: var(--theme-color, #2b2b38);
    }

    .contact-label {
      display: inline-flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.5em;
      padding: 0.2em 0;
      border-radius: 4px;
      cursor: pointer;
      max-width: 100%;
      overflow: hidden;
      position: relative;
    }

    :host([has-role]) .contact-label {
      padding-bottom: 1.4em;
    }

    .contact-text {
      position: relative;
      display: flex;
      flex-direction: column;
      flex: 1 1 0;
      min-width: 0;
      text-align: left;
      line-height: 1.4;
    }

    .action-items {
      display: flex;
      color: var(--copy-color, --sl-color-primary-600);
      gap: 0.5em;
      background: transparent;
      padding: 4px 8px;
      align-items: center;
      justify-content: center;
      white-space: nowrap;
    }

    .action-items sl-icon {
      font-size: 16px;
    }

    .action-items .action-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 4px;
      border-radius: 4px;
      cursor: pointer;
      transition:
        background-color 0.2s ease,
        color 0.2s ease;
    }

    .action-items .action-btn:hover {
      background-color: var(--sl-color-neutral-100);
    }

    :host([theme="dark"]) .action-items .action-btn:hover {
      background-color: var(--sl-color-neutral-700);
    }

    .action-items .action-btn:hover sl-icon {
      color: var(--sl-color-primary-300);
    }

    sl-dropdown {
      flex: 1 1 0;
      min-width: 0;
      overflow: hidden;
    }
    sl-dropdown::part(base) {
      max-width: 100%;
      overflow: hidden;
    }

    /* Contact action dropdown panel – match tooltip styling */
    sl-dropdown::part(panel) {
      background: var(--theme-background, #fff);
      border: 1px solid var(--theme-border-color, var(--sl-color-neutral-200));
      color: var(--theme-color, #2b2b38);
      border-radius: 6px;
      box-shadow: var(--sl-shadow-medium);
      padding: 4px 8px;
    }

    /* Override Shoelace default dark tooltip – match original light action-items styling */
    sl-tooltip::part(body) {
      background: var(--theme-background, #fff);
      border: 1px solid var(--theme-border-color, var(--sl-color-neutral-200));
      color: var(--theme-color, #2b2b38);
      border-radius: 6px;
      box-shadow: var(--sl-shadow-medium);
      /* Use same padding as global tooltips (Agent summary identicon) for consistency */
      padding: var(--sl-tooltip-padding);
    }

    /* Tooltip arrow: contact-label doesn't adopt sharedStyles, so global arrow styles
       don't reach sl-tooltip here. Add locally so identicon tooltip shows the arrow. */
    sl-tooltip {
      --arrow-color: var(--theme-background, var(--sl-color-neutral-0));
    }
    sl-tooltip::part(base__arrow) {
      border: 1px solid var(--theme-border-color, var(--sl-color-neutral-200));
      z-index: 1; /* Override Shoelace default -1 so arrow is visible behind tooltip body */
    }

    .contact-name {
      display: flex;
      flex-direction: column;
      transition: opacity 0.2s ease;
      min-width: 0;
      overflow: hidden;
      max-width: 100%;
    }
    /* Contact name and network/role lines truncate with ellipsis when constrained */
    .contact-name-text,
    .network-context {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }

    .bridging-agent {
      font-size: 0.7em;
      font-style: italic;
      margin: 0;
      opacity: 0.7;
      color: var(--theme-color, #4f4f5e);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
      max-width: 100%;
      position: absolute;
      bottom: 0;
      left: 0;
      right: 0;
    }

    :host([wrap-role]) .contact-label {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      column-gap: 0.5em;
      row-gap: 0.15em;
      align-items: start;
    }

    :host([wrap-role]) .contact-label > :first-child {
      grid-column: 1;
      grid-row: 1;
      align-self: center;
    }

    /* Second child is .contact-text (saved contact) or sl-dropdown (pubkey fallback). */
    :host([wrap-role]) .contact-label > :nth-child(2) {
      grid-column: 2;
      grid-row: 1;
      min-width: 0;
    }

    :host([wrap-role]) .bridging-agent {
      grid-column: 2;
      grid-row: 2;
      position: static;
      white-space: normal;
      word-break: break-word;
      overflow: visible;
      text-overflow: unset;
      max-width: none;
      left: auto;
      right: auto;
      bottom: auto;
    }

    :host([wrap-role][has-role]) .contact-label {
      padding-bottom: 0.2em;
    }

    :host([wrap-role]) sl-dropdown {
      min-width: 0;
      width: 100%;
    }

    @media screen and (max-width: 600px) {
      .contact-text {
        display: none;
      }
      .bridging-agent {
        display: none;
      }
    }

    .network-context {
      font-size: 0.7em;
      font-style: italic;
      color: var(--sl-color-neutral-500);
      margin-left: 4px;
      /* Ellipsis when truncated (e.g. "on HoloFuel Network") */
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
  `;

  openContactForm(e: Event) {
    if (this.uncontactable) return;
    e.preventDefault();
    e.stopPropagation();
    if (this.agentAddress && this.agentAddress === this.pubkey) {
      this.dispatchEvent(new CustomEvent("open-settings", { bubbles: true, composed: true }));
      return;
    }
    this.dispatchEvent(
      new CustomEvent("open-contacts-modal", {
        detail: { pubkey: this.pubkey },
        bubbles: true,
        composed: true,
      })
    );
  }

  override disconnectedCallback() {
    if (this._hideTimeout) {
      clearTimeout(this._hideTimeout);
      this._hideTimeout = null;
    }
    document.removeEventListener(CONTACTS_CHANGED, this._contactsChangedHandler);
    super.disconnectedCallback();
    this._hasConnected = false;
  }

  private _contactsChangedHandler = () => {
    fireAndForget(this._updateContactInfo(), "contact-label contacts changed");
  };

  override async connectedCallback() {
    super.connectedCallback();
    this._hasConnected = true;
    document.addEventListener(CONTACTS_CHANGED, this._contactsChangedHandler);
    fireAndForget(this._updateContactInfo(), "contact-label init");

    // Listen for connection changes
    this.addController({
      hostConnected: () => {
        this._connUnsub = effect(() => {
          if (connectionService.unytStore) {
            fireAndForget(this._updateContactInfo(), "contact-label connection change");
          }
        });
      },
      hostDisconnected: () => {
        this._connUnsub?.();
      },
    });
  }

  private _connUnsub: (() => void) | null = null;

  override async willUpdate(changed: Map<string, unknown>) {
    if (changed.has("pubkey")) {
      fireAndForget(this._updateContactInfo(), "contact-label pubkey change");
    }
  }

  /**
   * The agent's own settings, off the app wide signal rather than the settings store, whose
   * read migrates and writes back and so costs a read-write transaction per label per ask.
   * Null until the signal answers, which leaves whatever is held standing.
   */
  private get _agentSettings(): AgentSettings | null {
    if (!this._hasConnected) return null;
    const response = connectionService.unytStore?.agentSettings.get();
    return response?.status === "completed" ? (response.value?.[0] ?? null) : null;
  }

  private async _updateContactInfo() {
    if (!this.pubkey) {
      this.contact = null;
      return;
    }

    // Try to get my pubkey
    if (!this.agentAddress) {
      const myPubKey = connectionService.client?.myPubKey;
      if (myPubKey) {
        this.agentAddress = encodeHashToBase64(myPubKey);
      }
    }

    // Fetch settings and contacts
    try {
      const contacts = await this._heldScope.load();
      const agentSettings = this._agentSettings;

      if (agentSettings) this.setName = agentSettings.name || getCopy("me");

      // If this is me, use my settings for avatar too if no contact exists
      if (this.agentAddress === this.pubkey) {
        this.contact = {
          pubkey: this.pubkey,
          name: this.setName,
          avatarType: agentSettings?.avatarType || "discs",
          avatarFile: agentSettings?.avatarFile || null,
        };
      } else {
        this.contact = contacts.find(c => c.pubkey === this.pubkey) ?? null;
      }
    } catch (e) {
      console.warn("ContactLabel: Error loading contact data:", e);
    }

    // Update styles based on theme
    this.style.setProperty(
      "--theme-background",
      this.theme === "light" ? "var(--sl-color-neutral-0)" : "var(--sl-color-neutral-800)"
    );
    this.style.setProperty(
      "--theme-color",
      this.theme === "light" ? "var(--sl-color-neutral-700)" : "var(--sl-color-neutral-0)"
    );
    this.style.setProperty(
      "--theme-border-color",
      this.theme === "light" ? "var(--sl-color-neutral-200)" : "var(--sl-color-neutral-600)"
    );
    this.style.setProperty(
      "--copy-color",
      this.theme === "light" ? "var(--sl-color-primary-600)" : "var(--sl-color-primary-300)"
    );
  }

  private _scheduleHide() {
    if (this._hideTimeout) clearTimeout(this._hideTimeout);
    this._hideTimeout = setTimeout(() => {
      this._contactDropdown?.hide();
      this._hideTimeout = null;
      if (ContactLabel._activeDropdownInstance === this) {
        ContactLabel._activeDropdownInstance = null;
      }
    }, 300);
  }

  private _clearHideTimeout() {
    if (this._hideTimeout) {
      clearTimeout(this._hideTimeout);
      this._hideTimeout = null;
    }
  }

  // Only show one dropdown at a time
  private _showExclusive() {
    if (ContactLabel._activeDropdownInstance && ContactLabel._activeDropdownInstance !== this) {
      ContactLabel._activeDropdownInstance._contactDropdown?.hide();
    }
    ContactLabel._activeDropdownInstance = this;
    this._clearHideTimeout();
    this._contactDropdown?.show();
  }

  renderActionItemsContent() {
    if (this.uncontactable) return null;
    const isMe = this.agentAddress && this.agentAddress === this.pubkey;
    return html`
      <span
        class="action-btn"
        title=${isMe ? getCopy("agent-settings") : getCopy("open-in-contacts")}
        @click=${(e: Event) => {
          e.stopPropagation();
          this.openContactForm(e);
        }}
      >
        <sl-icon name=${isMe ? "settings" : "person_edit"} library="material"></sl-icon>
      </span>
    `;
  }

  override render() {
    const unytStore = connectionService.unytStore;
    const laneResponse = this._hasConnected ? unytStore?.lanes.get() : undefined;
    const lanes: Lane[] =
      laneResponse?.status === "completed" ? (laneResponse.value as Lane[]) : [];

    const agentSettings = this._agentSettings;

    // Only the scoped read names a contact here. The app wide contacts signal carries no value
    // network, so it can answer for one the app has left. The user's own key is never named: it
    // has no contact row, and the branch that renders one offers no way into agent settings.
    const currentContact =
      this._heldScope.resolved && this.agentAddress !== this.pubkey ? this.contact : null;
    const currentSetName = agentSettings?.name || this.setName || getCopy("me");

    const bridgingAgentOf =
      lanes
        ?.map((sn: Lane) => {
          return sn.definition?.special_agents?.bridging_agent?.pub_key == this.pubkey
            ? sn?.basic_properties?.abbreviation
            : null;
        })
        .filter(sn => sn) || [];

    const bridgingAgentString =
      bridgingAgentOf.length > 0
        ? `${getCopy("bridging-agent")}: ` + bridgingAgentOf.filter(sn => sn).join(", ")
        : "";

    const isHotReserve =
      !!this.pubkey &&
      syncStateService.state.get().globalDefinition?.lane_def.special_agents.reserver?.pub_key ===
        this.pubkey;
    const hotReserveString = isHotReserve ? getCopy("hot-reserve") : "";

    const roleString = [bridgingAgentString, hotReserveString].filter(Boolean).join(" | ");

    this.toggleAttribute("has-role", !!roleString && !this.hideRole);

    if (!this.pubkey) {
      return html`<span>-</span>`;
    }

    if (currentContact) {
      const identicon = html`
        <identicon-component
          suppressTitle
          @sl-hide=${(e: CustomEvent) => {
            e.stopPropagation();
          }}
          pubkey=${currentContact.pubkey}
          size=${this.size || 20}
          avatarType=${currentContact.avatarType || "discs"}
          .avatarFile=${currentContact.avatarFile}
        ></identicon-component>
      `;
      return html`
        <div class="contact-label">
          ${this.noTooltip
            ? identicon
            : html`<sl-tooltip
                content=${getCopy("click-to-copy")}
                placement="top"
                hoist
                @sl-hide=${(e: CustomEvent) => {
                  e.stopPropagation();
                }}
                >${identicon}</sl-tooltip
              >`}
          ${this.showName
            ? html`
                <div class="contact-text">
                  <span class="contact-name">
                    <span class="contact-name-text" title=${currentContact.name}
                      >${currentContact.name}</span
                    >
                    ${currentContact.chain
                      ? html`<span class="network-context" title=${"on " + currentContact.chain}
                          >on ${currentContact.chain}</span
                        >`
                      : ""}
                  </span>
                </div>
              `
            : ""}
          ${!this.hideRole && roleString
            ? html`<span class="bridging-agent" title=${roleString}>${roleString}</span>`
            : ""}
        </div>
      `;
    }
    const identiconFallback = html`
      <identicon-component
        suppressTitle
        @sl-hide=${(e: CustomEvent) => {
          e.stopPropagation();
        }}
        pubkey=${this.pubkey}
        size=${this.size || 20}
        avatarType="discs"
      ></identicon-component>
    `;
    return html`
      <!-- <sl-icon library="material" name="person"></sl-icon> -->
      <div class="contact-label">
        ${this.noTooltip
          ? identiconFallback
          : html`<sl-tooltip
              content=${getCopy("click-to-copy")}
              placement="top"
              hoist
              @sl-hide=${(e: CustomEvent) => {
                e.stopPropagation();
              }}
              >${identiconFallback}</sl-tooltip
            >`}
        ${this.showName
          ? html`
              <sl-dropdown
                hoist
                placement="top"
                distance="2"
                stay-open-on-select
                @sl-hide=${(e: CustomEvent) => {
                  e.stopPropagation();
                }}
                @pointerenter=${this._clearHideTimeout}
                @pointerleave=${this._scheduleHide}
              >
                <div
                  slot="trigger"
                  class="contact-text"
                  @pointerenter=${() => this._showExclusive()}
                  @pointerleave=${this._scheduleHide}
                >
                  <span class="contact-name">
                    ${this.agentAddress && this.agentAddress === this.pubkey
                      ? html`<span>${currentSetName}</span>`
                      : html`<span class="pubkey" title=${this.pubkey}
                          >${this.maxPubkeyChars != null
                            ? truncateHashProgressive(this.pubkey, this.maxPubkeyChars)
                            : this.compactPubkey
                              ? truncateHashCompact(this.pubkey)
                              : truncateHash(this.pubkey)}</span
                        >`}
                  </span>
                </div>
                <div
                  class="action-items"
                  @click=${(e: Event) => e.stopPropagation()}
                  @pointerenter=${this._clearHideTimeout}
                  @pointerleave=${this._scheduleHide}
                >
                  ${this.renderActionItemsContent()}
                </div>
              </sl-dropdown>
            `
          : ""}
        ${!this.hideRole && roleString
          ? html`<span class="bridging-agent" title=${roleString}>${roleString}</span>`
          : ""}
      </div>
    `;
  }
}
