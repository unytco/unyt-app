import { css, html, LitElement, PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { Transaction } from "../../../../types/transactions";
import { UnitDetail } from "../../../../types/lane";
import { sharedStyles } from "../../../../styles/global-css";
import { customStyles } from "../../../../styles/custom-css";
import { transactionService } from "../../../../services/components/transaction-service";
import { extractErrorMessage } from "../../../../utils/formatters";
import { getLocale, type Locale } from "../../../../copy/locale-store";
import { getCopy } from "../../../../copy/copy";
import "../../../contacts/contact-label";
import { getSpendersAndReceivers } from "../../../../utils/transaction-helpers";
import { renderDate } from "../../shared/shared-render";

@customElement("accept-view")
export class AcceptView extends LitElement {
  @property({ type: Object }) transaction!: Transaction;
  @property({ type: Array }) units: UnitDetail[] = [];
  @state() private loading: boolean = false;
  @state() private error: string | null = null;
  @state() private locale: Locale = getLocale();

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
      .accept-card {
        background: var(--sl-color-neutral-50);
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: 8px;
        padding: 1rem;
        margin-bottom: 1rem;
      }

      .accept-header {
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

      .accept-title {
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

      .accept-details {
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
      }

      .action-buttons {
        display: flex;
        gap: 0.5rem;
        justify-content: center;
      }

      identicon-component {
        flex-shrink: 0;
      }

      sl-badge.accept-badge {
        --sl-color-neutral-600: var(--sl-color-neutral-200);
        --sl-color-neutral-0: var(--sl-color-neutral-700);
        border-radius: 12px;
      }
    `,
  ];

  override render() {
    const acceptDetails = this.transaction.details?.Accept;
    // Accept transactions typically don't have notes in the current structure
    const note = "";
    const { spenders, receivers } = getSpendersAndReceivers(this.transaction);

    return html`
      ${this.error
        ? html`
            <error-message
              .toastMessage=${this.error}
              @error-dismissed=${() => (this.error = null)}
            ></error-message>
          `
        : ""}

      <div class="accept-card">
        <div class="accept-header">
          <!-- <identicon-component pubkey=${this.transaction
            .id} size="32" avatarType="discs" .circle=${false}></identicon-component> -->
          <div class="title-section">
            <div class="accept-title">${getCopy("payment-accepted", this.locale)}</div>
            <div class="timestamp">${renderDate(this.transaction.timestamp)}</div>
          </div>
          <sl-badge variant="neutral" class="accept-badge"
            >${getCopy("accepted", this.locale)}</sl-badge
          >
        </div>

        <div class="amount-section">
          <div class="detail-label">${getCopy("amount-accepted", this.locale)}</div>
          <div class="amount-value">
            ${Object.entries(this.transaction.amount).map(([key, value]) => {
              const unit = this.units.find(u => u.index == parseInt(key));
              const showSign = parseInt(key) === 0 && parseFloat(value.replace(/^[+-]/, "")) !== 0;
              return html`<div>
                ${showSign ? "+" : ""}${value} ${unit?.unit_symbol || getCopy("units", this.locale)}
              </div>`;
            })}
          </div>
        </div>

        <div class="accept-details">
          <div class="detail-section">
            <div class="detail-label">${getCopy("from-original-sender", this.locale)}</div>
            <div class="detail-value">
              ${spenders.length > 0
                ? html` <contact-label .pubkey=${spenders[0]}></contact-label> `
                : getCopy("unknown", this.locale)}
            </div>
          </div>

          <div class="detail-section">
            <div class="detail-label">${getCopy("to-final-receiver", this.locale)}</div>
            <div class="detail-value">
              ${receivers.length > 0
                ? html` <contact-label .pubkey=${receivers[0]}></contact-label> `
                : getCopy("unknown", this.locale)}
            </div>
          </div>
        </div>

        ${note
          ? html`
              <div class="note-section">
                <div class="detail-label">${getCopy("note", this.locale)}</div>
                <div>${note}</div>
              </div>
            `
          : ""}
      </div>
    `;
  }
}
