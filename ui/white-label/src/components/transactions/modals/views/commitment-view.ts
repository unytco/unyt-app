import { css, html, LitElement, nothing, PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { Transaction } from "../../../../types/transactions";
import { UnitDetail } from "../../../../types/lane";
import { sharedStyles } from "../../../../styles/global-css";
import { customStyles } from "../../../../styles/custom-css";
import { migrationModeService } from "../../../../services/migration-mode-service";
import { transactionService } from "../../../../services/components/transaction-service";
import { toUserError } from "../../../../utils/formatters";
import { getLocale } from "../../../../copy/locale-store";
import { getCopy } from "../../../../copy/copy";
import {
  getSpendersAndReceivers,
  isCreditOrDebit,
  isDetailsVariant,
} from "../../../../utils/transaction-helpers";
import { connectionService } from "../../../../services";
import "../../../contacts/contact-label";
import "../../../error-message";

@customElement("commitment-view")
export class CommitmentView extends LitElement {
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
      .commitment-card {
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: 8px;
        padding: 1rem;
        margin-bottom: 1rem;
      }

      .commitment-header {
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

      .commitment-title {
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

      .commitment-details {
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

      .balance-info {
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border-radius: 6px;
        padding: 0.75rem;
        border: 1px solid var(--sl-color-neutral-200);
        margin-bottom: 1rem;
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

      sl-badge.commitment-badge {
        --sl-color-neutral-600: var(--sl-color-neutral-200);
        --sl-color-neutral-0: var(--sl-color-neutral-700);
        border-radius: 12px;
      }
    `,
  ];

  override render() {
    if (!isDetailsVariant(this.transaction.details, "Commitment")) {
      return html`<div>Invalid transaction type: Expected Commitment</div>`;
    }

    const commitmentDetails = this.transaction.details.Commitment;
    const note =
      commitmentDetails?.payload &&
      typeof commitmentDetails.payload === "object" &&
      "SimpleNote" in commitmentDetails.payload
        ? commitmentDetails.payload.SimpleNote
        : "";

    const { spenders, receivers } = getSpendersAndReceivers(this.transaction);
    const myPubKey = connectionService.client?.myPubKey
      ? (connectionService.myPubKeyB64 ?? "")
      : "";
    const isCredit = isCreditOrDebit(this.transaction, myPubKey) === "credit";

    return html`
      ${this.error
        ? html`<error-message
            .toastMessage=${this.error}
            @error-dismissed=${() => {
              this.error = null;
            }}
          ></error-message>`
        : ""}

      <div class="commitment-card">
        <div class="commitment-header">
          <div class="title-section">
            ${(() => {
              return isCredit
                ? html`<div class="commitment-title">${getCopy("payment-received")}</div>`
                : html`<div class="commitment-title">${getCopy("payment-sent")}</div>`;
            })()}
            <div class="timestamp">
              <sl-format-date
                lang="${this.locale.split("-")[0]}"
                date="${new Date(Math.floor(this.transaction.timestamp / 1000))}"
                month="short"
                day="numeric"
                year="numeric"
                hour="numeric"
                minute="numeric"
              >
              </sl-format-date>
            </div>
          </div>
          <sl-badge variant="neutral" class="commitment-badge">${getCopy("commitment")}</sl-badge>
        </div>

        <div class="amount-section">
          <div class="detail-label">
            ${(() => {
              return isCredit ? getCopy("amount-received") : getCopy("amount-sent");
            })()}
          </div>
          <div class="amount-value">
            ${Object.entries(this.transaction.amount).map(([key, value]) => {
              const unit = this.units.find(u => u.index == parseInt(key));
              const showSign = parseInt(key) === 0;
              const isZero = parseFloat(value.replace(/^[+-]/, "")) === 0;
              const decorator = isZero
                ? ""
                : showSign
                  ? isCredit
                    ? "+"
                    : "-"
                  : value.startsWith("-")
                    ? ""
                    : "+";
              return html`<div>${decorator}${value} ${unit?.unit_symbol || getCopy("units")}</div>`;
            })}
          </div>
        </div>

        <div class="commitment-details">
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

        ${note
          ? html`
              <div class="note-section">
                <div class="detail-label">${getCopy("note")}</div>
                <div>${note}</div>
              </div>
            `
          : ""}
        ${this.readOnly
          ? nothing
          : html`
              <div class="action-buttons">
                <sl-button
                  variant="danger"
                  size="medium"
                  @click=${() => this._handleReject()}
                  ?disabled=${this.loading}
                >
                  <sl-icon slot="prefix" library="material" name="close"></sl-icon>
                  ${getCopy("reject")}
                </sl-button>
                <sl-button
                  class="unyt-accept-action"
                  variant="primary"
                  size="medium"
                  @click=${() => this._handleAccept()}
                  ?loading=${this.loading}
                  ?disabled=${this.loading}
                >
                  <sl-icon slot="prefix" library="material" name="check"></sl-icon>
                  ${getCopy("accept-payment")}
                </sl-button>
              </div>
            `}
      </div>
    `;
  }

  private async _handleAccept() {
    if (migrationModeService.guardAction()) return;
    this.loading = true;
    this.error = null;

    try {
      await transactionService!.acceptTransaction(this.transaction);
      this.dispatchEvent(
        new CustomEvent("transaction-completed", {
          detail: this.transaction,
          bubbles: true,
          composed: true,
        })
      );
    } catch (error) {
      console.error("Error accepting transaction:", error);
      this.error = toUserError(error);
    } finally {
      this.loading = false;
    }
  }

  private async _handleReject() {
    if (migrationModeService.guardAction()) return;
    this.loading = true;
    this.error = null;
    try {
      console.log("Rejecting transaction:", this.transaction);
      await transactionService.rejectTransaction(this.transaction);
      console.log("Transaction rejected successfully");
      this.dispatchEvent(
        new CustomEvent("transaction-rejected", {
          detail: this.transaction,
          bubbles: true,
          composed: true,
        })
      );
    } catch (error) {
      console.error("Error rejecting transaction:", error);
      this.error = toUserError(error);
    } finally {
      this.loading = false;
    }
  }
}
