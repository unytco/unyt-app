import { css, html, LitElement, PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { Transaction, RejectHash } from "../../../../types/transactions";
import { UnitDetail } from "../../../../types/lane";
import { sharedStyles } from "../../../../styles/global-css";
import { customStyles } from "../../../../styles/custom-css";
import { migrationModeService } from "../../../../services/migration-mode-service";
import { transactionService } from "../../../../services/components/transaction-service";
import { toUserError } from "../../../../utils/formatters";
import { getLocale } from "../../../../copy/locale-store";
import { getCopy } from "../../../../copy/copy";
import { TableType } from "../../../../utils/general";
import { getSpendersAndReceivers, isDetailsVariant } from "../../../../utils/transaction-helpers";
import "../../../contacts/contact-label";
import "../../../error-message";

@customElement("reject-view")
export class RejectView extends LitElement {
  @property({ type: Object }) transaction!: Transaction;
  @property({ type: Array }) units: UnitDetail[] = [];
  @property({ type: String }) tableType?: string;
  @property({ type: Boolean }) readOnly = false;
  @state() private loading: boolean = false;
  @state() private error: [string, string] | null = null;
  @state() private locale = getLocale();

  override willUpdate(changed: PropertyValues) {
    if (changed.has("transaction")) {
      this.loading = false;
      this.error = null;
    }
  }

  static override styles = [
    sharedStyles,
    customStyles,
    css`
      .reject-card {
        background: var(--sl-color-neutral-50);
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: 8px;
        padding: 1rem;
        margin-bottom: 1rem;
      }

      .reject-header {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        margin-bottom: 1rem;
      }

      .title-section {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }

      .reject-title {
        font-size: 1.1rem;
        font-weight: 600;
        color: var(--sl-color-neutral-700);
      }

      .timestamp {
        font-size: 0.875rem;
        color: var(--sl-color-neutral-500);
      }

      .amount-section {
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border-radius: 6px;
        padding: 0.75rem;
        margin-bottom: 1rem;
        border: 1px solid var(--sl-color-neutral-200);
      }

      .amount-value {
        font-size: 1.5rem;
        font-weight: bold;
        color: var(--sl-color-neutral-700);
      }

      .amount-value {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }

      .reject-details {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 1rem;
        margin-bottom: 1rem;
      }

      .detail-section {
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border-radius: 6px;
        padding: 0.75rem;
        border: 1px solid var(--sl-color-neutral-200);
      }

      .detail-label {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-600);
        text-transform: uppercase;
        letter-spacing: 0.05em;
        margin-bottom: 0.25rem;
      }

      .note-section {
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border-radius: 6px;
        padding: 0.75rem;
        border: 1px solid var(--sl-color-neutral-200);
        margin-bottom: 1rem;
        word-break: break-word;
      }

      .action-buttons {
        display: flex;
        gap: 0.5rem;
        justify-content: center;
      }

      identicon-component {
        flex-shrink: 0;
      }

      sl-badge.reject-badge {
        --sl-color-danger-600: var(--sl-color-danger-200);
        --sl-color-neutral-0: var(--sl-color-danger-700);
        border-radius: 12px;
      }
    `,
  ];

  override render() {
    if (!isDetailsVariant(this.transaction.details, "Reject")) {
      return html`<div>Invalid transaction type: Expected Reject</div>`;
    }

    const rejectDetails = this.transaction.details.Reject;
    const note =
      rejectDetails?.payload &&
      typeof rejectDetails.payload === "object" &&
      "SimpleNote" in rejectDetails.payload
        ? rejectDetails.payload.SimpleNote
        : "";

    const isTxFromActionTable = this.tableType === TableType.Action;
    const { spenders, receivers } = getSpendersAndReceivers(this.transaction);

    // Determine rejected type
    const rejectedHash: RejectHash = rejectDetails.rejected_hash;
    const rejectedType = "Proposal" in rejectedHash ? "Proposal" : "Commitment";

    return html`
      <div class="reject-card">
        <div class="reject-header">
          <sl-badge class="reject-badge" variant="danger">${getCopy("rejected")}</sl-badge>
        </div>

        <div class="amount-section">
          <div class="detail-label">${getCopy("amount")}</div>
          <div class="amount-value">
            ${Object.entries(this.transaction.amount).map(([key, value]) => {
              const unit = this.units.find(u => u.index == parseInt(key));
              return html`<div>${value} ${unit?.unit_symbol || getCopy("units")}</div>`;
            })}
          </div>
        </div>

        <div class="reject-details">
          <div class="detail-section">
            <div class="detail-label">${getCopy("from-sender")}</div>
            ${spenders.length > 0
              ? html`<contact-label pubkey=${spenders[0]}></contact-label>`
              : html`<div>${getCopy("unknown")}</div>`}
          </div>
          <div class="detail-section">
            <div class="detail-label">${getCopy("to-receiver")}</div>
            ${receivers.length > 0
              ? html`<contact-label pubkey=${receivers[0]}></contact-label>`
              : html`<div>${getCopy("unknown")}</div>`}
          </div>
        </div>

        <div class="detail-section" style="margin-bottom: 1rem;">
          <div class="detail-label">${getCopy("rejected-type")}</div>
          <div>${rejectedType}</div>
        </div>

        ${note
          ? html`
              <div class="note-section">
                <div class="detail-label">${getCopy("note")}</div>
                <div>${note}</div>
              </div>
            `
          : ""}
        ${isTxFromActionTable && !this.readOnly
          ? html`
              <div class="action-buttons">
                <sl-button
                  variant="primary"
                  size="medium"
                  @click=${() => this._handleReclaim()}
                  ?disabled=${this.loading}
                >
                  <sl-icon
                    slot="prefix"
                    library="material"
                    name="settings_backup_restore"
                  ></sl-icon>
                  ${getCopy("reclaim")}
                </sl-button>
              </div>
            `
          : ""}
        ${this.error
          ? html`<error-message
              .toastMessage=${this.error}
              @error-dismissed=${() => (this.error = null)}
            ></error-message>`
          : ""}
      </div>
    `;
  }

  private async _handleReclaim() {
    if (migrationModeService.guardAction()) return;
    this.loading = true;
    this.error = null;
    try {
      console.log("Reclaiming transaction:", this.transaction);
      await transactionService.reclaimBalance(this.transaction);
      console.log("Transaction reclaimed successfully");
      this.dispatchEvent(
        new CustomEvent("transaction-reclaimed", {
          detail: this.transaction,
          bubbles: true,
          composed: true,
        })
      );
    } catch (error) {
      console.error("Error reclaiming transaction:", error);
      this.error = toUserError(error);
    } finally {
      this.loading = false;
    }
  }
}
