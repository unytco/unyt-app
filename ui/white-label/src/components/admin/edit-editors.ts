import { LitElement, css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { customStyles } from "../../styles/custom-css";
import { getCopy } from "../../copy/copy";
import { adminEditModalStyles } from "./admin-edit-modal.styles";

@customElement("edit-editors")
export class EditEditors extends LitElement {
  @property({ type: Boolean }) isOpen = false;
  @state() draft: string[] = [];
  @state() newDraft: string[] = [];
  @state() _selectedPubkey: string = "";

  async _addRoleAgent(agentPubKey: string) {
    console.log("Adding agent:", agentPubKey);
    this._selectedPubkey = agentPubKey;
    if (agentPubKey && !this.newDraft.includes(agentPubKey)) {
      this.newDraft = [...this.newDraft, agentPubKey];
    }
    await new Promise(resolve => setTimeout(resolve, 1)); // Trigger re-render
    this._selectedPubkey = ""; // Reset selected pubkey after adding
  }

  _removeRoleAgent(agentPubKey: string) {
    if (this.newDraft.length <= 1) return;
    console.log("Removing agent:", agentPubKey);
    this.newDraft = this.newDraft.filter(key => key !== agentPubKey);
  }

  async _handleDialogOpen() {
    console.log("Dialog opened from edit-editors");
    this.newDraft = [...this.draft]; // Reset newDraft to the current draft
  }

  async _handleDialogClose() {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  override render() {
    return html`
      <sl-dialog
        class="admin-edit-modal"
        ?open="${this.isOpen}"
        @sl-show="${this._handleDialogOpen}"
        @sl-hide="${this._handleDialogClose}"
        label="${getCopy("edit-lane-editors")}"
      >
        <div class="dialog-content">
          ${this.newDraft.length <= 1
            ? html`<div class="min-editors-hint">
                <sl-icon library="material" name="info"></sl-icon>
                ${getCopy("at-least-one-editor-required")}
              </div>`
            : ""}
          ${this.newDraft.map(
            agentPubKey => html`
              <div class="row agent">
                <contact-label theme="dark" wrap-role pubkey=${agentPubKey}></contact-label>
                <sl-button
                  variant="neutral"
                  size="small"
                  ?disabled=${this.newDraft.length <= 1}
                  @click=${() => {
                    this._removeRoleAgent(agentPubKey);
                  }}
                >
                  <sl-icon library="material" slot="prefix" name="close"></sl-icon>
                </sl-button>
              </div>
            `
          )}
          ${this._selectedPubkey == "placeholder"
            ? ""
            : html`
                <label for="role-qualification-value">${getCopy("add-editor")}</label>
                <select-contact
                  id="role-qualification-value"
                  placeholder="${getCopy("select-agent")}"
                  theme="dark"
                  .selectedPubkey=${this._selectedPubkey}
                  @contact-selected=${(e: CustomEvent) => {
                    console.log("Selected PubKey:", e);
                    this._addRoleAgent(e.detail?.pubkey);
                  }}
                ></select-contact>
              `}

          <div class="row-right">
            <sl-button variant="neutral" @click="${this._handleDialogClose}"
              >${getCopy("cancel")}</sl-button
            >
            <sl-button
              variant="primary"
              @click="${() => {
                this.dispatchEvent(
                  new CustomEvent("save", { detail: this.newDraft, bubbles: true, composed: true })
                );
              }}"
              >${getCopy("save")}</sl-button
            >
          </div>
        </div>
      </sl-dialog>
    `;
  }

  static override styles = [
    sharedStyles,
    adminEditModalStyles,
    css`
      .dialog-content {
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }
      .row-right {
        gap: 1rem;
      }
      label {
        color: var(--sl-color-neutral-0);
        font-weight: 600;
        margin-bottom: 0.5rem;
        display: block;
      }
      .row.agent {
        background: var(--sl-color-neutral-700);
        padding: 0.75rem 1rem;
        border-radius: var(--sl-border-radius-medium);
        border: 1px solid var(--sl-color-neutral-600);
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 0.5rem;
      }
      .row.agent contact-label {
        flex: 1;
        min-width: 0;
      }
      .min-editors-hint {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        padding: 0.5rem 0.75rem;
        border-radius: var(--sl-border-radius-medium);
        background: var(--sl-color-neutral-700);
        border: 1px solid var(--sl-color-warning-600);
        color: var(--sl-color-warning-400);
        font-size: 0.85rem;
      }
      .min-editors-hint sl-icon {
        font-size: 1rem;
        flex-shrink: 0;
      }
    `,
    customStyles,
  ];
}
