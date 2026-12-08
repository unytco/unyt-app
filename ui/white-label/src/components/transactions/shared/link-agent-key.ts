import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { getCopy } from "../../../copy/copy";
import { HeldContactsScope } from "../../../services/db/held-contacts";
import { sharedStyles } from "../../../styles/global-css";
import type { Contact } from "../../../types/contacts";
import { CONTACTS_CHANGED } from "../../../utils/contacts-changed";
import { withTimeout } from "../../../utils/with-timeout";

/** The read waits on the network list, which has no time limit, and an unanswered read warns of
 * nothing. */
const CONTACTS_READ_TIMEOUT_MS = 5000;

/**
 * A key a link gave, in full where the app elsewhere shortens keys, so every character can be
 * checked.
 */
@customElement("link-agent-key")
export class LinkAgentKey extends LitElement {
  @property() agentKey = "";
  /** Undefined until the contacts answer, so neither the name nor the warning flashes. */
  @state() private _contact: Contact | null | undefined = undefined;
  private _heldScope = new HeldContactsScope();
  private _reads = 0;

  static override styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        min-width: 0;
      }

      .contact-name {
        font-weight: 600;
        color: var(--sl-color-neutral-900);
      }

      .agent-key {
        font-family: var(--sl-font-mono);
        font-size: var(--sl-font-size-small);
        color: var(--sl-color-neutral-700);
        word-break: break-all;
        line-height: 1.4;
      }

      .not-in-contacts {
        display: flex;
        align-items: flex-start;
        gap: 0.4rem;
        color: var(--sl-color-warning-600);
        font-size: var(--sl-font-size-small);
        margin: 0.25rem 0;
      }

      .not-in-contacts sl-icon {
        flex-shrink: 0;
        margin-top: 2px;
      }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener(CONTACTS_CHANGED, this._reload);
    if (this.hasUpdated) this._reload();
  }

  override disconnectedCallback(): void {
    document.removeEventListener(CONTACTS_CHANGED, this._reload);
    super.disconnectedCallback();
  }

  override willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (!changed.has("agentKey")) return;
    this._contact = undefined;
    this._reload();
  }

  private readonly _reload = (): void => {
    void this._loadContact();
  };

  private async _loadContact(): Promise<void> {
    const read = ++this._reads;
    const key = this.agentKey;
    let contact: Contact | null;
    try {
      const contacts = await withTimeout(
        this._heldScope.load(),
        CONTACTS_READ_TIMEOUT_MS,
        "The contacts read"
      );
      contact = this._heldScope.resolved ? (contacts.find(c => c.pubkey === key) ?? null) : null;
    } catch (error) {
      console.error("Could not read the contacts to name a key a link gave:", error);
      contact = null;
    }
    if (read === this._reads) this._contact = contact;
  }

  override render() {
    const contact = this._contact;
    return html`
      ${contact ? html`<div class="contact-name">${contact.name}</div>` : nothing}
      <div class="agent-key">${this.agentKey}</div>
      ${contact === null
        ? html`<div class="not-in-contacts">
            <sl-icon library="material" name="info"></sl-icon>
            <span>${getCopy("not-in-your-contacts")}</span>
          </div>`
        : nothing}
    `;
  }
}
