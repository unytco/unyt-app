import { LitElement, css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { getCopy } from "../../copy/copy";
import { customStyles } from "../../styles/custom-css";
import { sharedStyles } from "../../styles/global-css";
import { adminEditModalStyles } from "./admin-edit-modal.styles";
import type { SmartAgreement } from "../../types/agreement";
import type { CommonRAVEAgreements } from "../../types/lane";

@customElement("edit-agreements")
export class EditAgreements extends LitElement {
  @property({ type: Boolean }) isOpen = false;
  @property({ type: Object }) draft: CommonRAVEAgreements = {
    credit_limit_adjustment: null,
    bridging_agreement: null,
    proof_of_service: "",
  };
  @property({ type: Array }) laneAgreements: SmartAgreement[] = [];

  @state() private newDraft: CommonRAVEAgreements = {
    credit_limit_adjustment: null,
    bridging_agreement: null,
    proof_of_service: "",
  };

  /** Prevent sl-select dropdown close from bubbling up and closing the dialog */
  private _handleSelectHide(e: CustomEvent) {
    e.stopPropagation();
  }

  async _handleDialogOpen() {
    this.style.setProperty("--sl-panel-background-color", "var(--sl-color-neutral-700)");
    this.newDraft = { ...this.draft };
  }

  async _handleDialogClose() {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private _getAgreementTitle(id: string | null | undefined): string {
    if (!id) return "(None)";
    const agreement = this.laneAgreements.find(a => a.id === id);
    return agreement?.title || id;
  }

  private _renderAgreementSelect(
    label: string,
    value: string | null | undefined,
    onChange: (val: string | null) => void,
    allowNone = false
  ) {
    return html`
      <div class="form-group">
        <label>${label}</label>
        <sl-select
          placeholder="None selected"
          .value=${value ?? ""}
          @sl-hide=${this._handleSelectHide}
          @sl-change=${(e: any) => {
            const val = e.target.value;
            if (allowNone && (!val || val.trim().length === 0)) {
              onChange(null);
            } else {
              onChange(val);
            }
            this.requestUpdate();
          }}
        >
          <sl-icon library="material" name="arrow_drop_down" slot="expand-icon"></sl-icon>
          ${allowNone ? html`<sl-option value="">(None)</sl-option>` : ""}
          ${this.laneAgreements.map(
            agreement => html`
              <sl-option value=${agreement.id}>
                <div style="display: flex; align-items: center; gap: 8px;">
                  <identicon-component
                    pubkey=${agreement.id}
                    size="20"
                    shape="square"
                    copies="id"
                  ></identicon-component>
                  <span>${agreement.title}</span>
                </div>
              </sl-option>
            `
          )}
        </sl-select>
        ${value ? html`<span class="current-value">${this._getAgreementTitle(value)}</span>` : ""}
      </div>
    `;
  }

  override render() {
    return html`
      <sl-dialog
        class="admin-edit-modal"
        ?open="${this.isOpen}"
        @sl-show="${this._handleDialogOpen}"
        @sl-hide="${this._handleDialogClose}"
        label="${getCopy("core-agreements")}"
      >
        <div class="dialog-content">
          ${this._renderAgreementSelect(
            getCopy("credit-limit-adjustment"),
            this.newDraft.credit_limit_adjustment,
            val => {
              this.newDraft = {
                ...this.newDraft,
                credit_limit_adjustment: val,
              };
            },
            true
          )}
          ${this._renderAgreementSelect(
            getCopy("bridging-agreement"),
            this.newDraft.bridging_agreement,
            val => {
              this.newDraft = {
                ...this.newDraft,
                bridging_agreement: val,
              };
            },
            true
          )}
          ${this._renderAgreementSelect(
            getCopy("proof-of-service"),
            this.newDraft.proof_of_service,
            val => {
              this.newDraft = {
                ...this.newDraft,
                proof_of_service: val || "",
              };
            }
          )}
          <div class="row-right">
            <sl-button variant="neutral" @click="${this._handleDialogClose}">
              ${getCopy("cancel")}
            </sl-button>
            <sl-button
              variant="primary"
              @click="${() => {
                if (!this.newDraft.proof_of_service) {
                  return;
                }
                this.dispatchEvent(
                  new CustomEvent("save", {
                    detail: this.newDraft,
                    bubbles: true,
                    composed: true,
                  })
                );
              }}"
            >
              ${getCopy("save")}
            </sl-button>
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
      .form-group {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }
      .form-group label {
        color: var(--sl-color-neutral-0);
        font-weight: 600;
        margin-bottom: 0.25rem;
        display: block;
      }
      .current-value {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-400);
        margin-top: 0.125rem;
      }
      .row-right {
        display: flex;
        justify-content: flex-end;
        gap: 1rem;
        margin-top: 0.5rem;
      }
    `,
    customStyles,
  ];
}
