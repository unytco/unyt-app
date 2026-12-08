import { LitElement, css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { customStyles } from "../../styles/custom-css";
import { getCopy } from "../../copy/copy";
import { adminEditModalStyles } from "./admin-edit-modal.styles";
import type { SpecialAgents } from "../../types/lane";
import "../contacts/contact-label";
import "../dropdowns/select-contact";

@customElement("edit-special-agents")
export class EditSpecialAgents extends LitElement {
  @property({ type: Boolean }) isOpen = false;
  @property({ type: Boolean }) globalLane = false;
  @property({ type: Object }) draft: SpecialAgents = {
    bridging_agent: { pub_key: "", address_book_data: {} },
    ops_accounts: [],
  };

  @state() private _bridgingAgent: string = "";
  @state() private _reserver: string = "";
  @state() private _serviceInfraAccount: string = "";
  @state() private _opsAccounts: string[] = [];
  @state() private _resetOpsSelector: string = "";

  /** Overlays inside the dialog emit their own `sl-show` and `sl-hide`, which bubble here. */
  private _handleDialogOpen(e: Event) {
    if (e.target !== e.currentTarget) return;
    this._bridgingAgent = this.draft?.bridging_agent?.pub_key || "";
    this._reserver = this.draft?.reserver?.pub_key || "";
    this._serviceInfraAccount = this.draft?.service_infrastructure_account?.pub_key || "";
    this._opsAccounts = (this.draft?.ops_accounts || []).map(a => a.pub_key);
  }

  private _handleDialogHide(e: Event) {
    if (e.target === e.currentTarget) this._close();
  }

  private _close() {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private async _addOpsAccount(pubkey: string) {
    if (!pubkey || this._opsAccounts.includes(pubkey)) return;
    this._opsAccounts = [...this._opsAccounts, pubkey];
    this._resetOpsSelector = "reset";
    await new Promise(resolve => setTimeout(resolve, 1));
    this._resetOpsSelector = "";
  }

  private _removeOpsAccount(pubkey: string) {
    this._opsAccounts = this._opsAccounts.filter(k => k !== pubkey);
  }

  private _buildSpecialAgents(): SpecialAgents {
    const result: SpecialAgents = {
      bridging_agent: {
        pub_key: this._bridgingAgent,
        address_book_data: this.draft?.bridging_agent?.address_book_data || {},
      },
      ops_accounts: this._opsAccounts.map(pub_key => {
        const existing = this.draft?.ops_accounts?.find(a => a.pub_key === pub_key);
        return {
          pub_key,
          address_book_data: existing?.address_book_data || {},
        };
      }),
    };
    if (this._reserver) {
      const kept = this.draft?.reserver?.pub_key === this._reserver;
      result.reserver = {
        pub_key: this._reserver,
        address_book_data: (kept && this.draft?.reserver?.address_book_data) || {},
      };
    }
    if (this._serviceInfraAccount) {
      result.service_infrastructure_account = {
        pub_key: this._serviceInfraAccount,
        address_book_data: this.draft?.service_infrastructure_account?.address_book_data || {},
      };
    }
    // Not edited here, and a write that leaves them out clears them.
    if (this.draft?.unit_issuers) {
      result.unit_issuers = this.draft.unit_issuers;
    }
    return result;
  }

  private _handleSave() {
    this.dispatchEvent(
      new CustomEvent("save", {
        detail: this._buildSpecialAgents(),
        bubbles: true,
        composed: true,
      })
    );
  }

  override render() {
    return html`
      <sl-dialog
        class="admin-edit-modal"
        ?open="${this.isOpen}"
        @sl-show="${this._handleDialogOpen}"
        @sl-hide="${this._handleDialogHide}"
        label="${getCopy("edit-special-agents")}"
      >
        <div class="dialog-content">
          <div class="section">
            <label>${getCopy("bridging-agent")}</label>
            <select-contact
              theme="dark"
              .selectedPubkey=${this._bridgingAgent}
              @contact-selected=${(e: CustomEvent) => {
                this._bridgingAgent = e.detail?.pubkey || "";
              }}
            ></select-contact>
          </div>

          <div class="section">
            <label>${getCopy(this.globalLane ? "hot-reserve" : "reserver")}</label>
            <select-contact
              theme="dark"
              .selectedPubkey=${this._reserver}
              @contact-selected=${(e: CustomEvent) => {
                this._reserver = e.detail?.pubkey || "";
              }}
            ></select-contact>
          </div>

          <div class="section">
            <label>${getCopy("service-infrastructure-account")}</label>
            <select-contact
              theme="dark"
              .selectedPubkey=${this._serviceInfraAccount}
              @contact-selected=${(e: CustomEvent) => {
                this._serviceInfraAccount = e.detail?.pubkey || "";
              }}
            ></select-contact>
          </div>

          <div class="section">
            <label>${getCopy("operations-accounts")}</label>
            ${this._opsAccounts.map(
              pubkey => html`
                <div class="row agent">
                  <contact-label theme="dark" wrap-role pubkey=${pubkey}></contact-label>
                  <sl-button
                    variant="neutral"
                    size="small"
                    @click=${() => this._removeOpsAccount(pubkey)}
                  >
                    <sl-icon library="material" slot="prefix" name="close"></sl-icon>
                  </sl-button>
                </div>
              `
            )}
            <select-contact
              placeholder="${getCopy("select-agent")}"
              theme="dark"
              .selectedPubkey=${this._resetOpsSelector}
              @contact-selected=${(e: CustomEvent) => {
                this._addOpsAccount(e.detail?.pubkey);
              }}
            ></select-contact>
          </div>

          <div class="row-right">
            <sl-button variant="neutral" @click="${this._close}"> ${getCopy("cancel")} </sl-button>
            <sl-button variant="primary" @click="${this._handleSave}">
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
      .section {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }
      .row-right {
        gap: 1rem;
      }
      label {
        color: var(--sl-color-neutral-0);
        font-weight: 600;
        margin-bottom: 0.25rem;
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
    `,
    customStyles,
  ];
}
