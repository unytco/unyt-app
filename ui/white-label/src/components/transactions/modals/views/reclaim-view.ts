import { css, html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";
import { Transaction } from "../../../../types/transactions";
import { UnitDetail } from "../../../../types/lane";
import { sharedStyles } from "../../../../styles/global-css";
import { customStyles } from "../../../../styles/custom-css";
import { getCopy } from "../../../../copy/copy";
import { isDetailsVariant } from "../../../../utils/transaction-helpers";
import { connectionService } from "../../../../services";
import "../../../contacts/contact-label";
import "../../../error-message";

@customElement("reclaim-view")
export class ReclaimView extends LitElement {
  @property({ type: Object }) transaction!: Transaction;
  @property({ type: Array }) units: UnitDetail[] = [];
  @property({ type: String }) tableType?: string;

  static override styles = [
    sharedStyles,
    customStyles,
    css`
      .reclaim-card {
        background: var(--sl-color-neutral-50);
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: 8px;
        padding: 1rem;
        margin-bottom: 1rem;
      }

      .reclaim-header {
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

      .reclaim-title {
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
        color: var(--sl-color-success-700);
      }

      .amount-value {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }

      .reclaim-details {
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

      .info-section {
        background: var(--sl-color-success-50);
        border: 1px solid var(--sl-color-success-200);
        border-radius: 6px;
        padding: 0.75rem;
        margin-bottom: 1rem;
      }

      .info-text {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        color: var(--sl-color-success-700);
      }

      identicon-component {
        flex-shrink: 0;
      }

      sl-badge.reclaim-badge {
        --sl-color-success-600: var(--sl-color-success-200);
        --sl-color-neutral-0: var(--sl-color-success-700);
        border-radius: 12px;
      }
    `,
  ];

  override render() {
    if (!isDetailsVariant(this.transaction.details, "Reclaim")) {
      return html`<div>Invalid transaction type: Expected Reclaim</div>`;
    }

    const reclaimDetails = this.transaction.details.Reclaim;
    const note =
      reclaimDetails?.payload &&
      typeof reclaimDetails.payload === "object" &&
      "SimpleNote" in reclaimDetails.payload
        ? reclaimDetails.payload.SimpleNote
        : "";

    const counterparty = this.transaction.counterparty || [];
    const reclaimer = this.transaction.creator;
    const myPubKey = connectionService.client?.myPubKey
      ? (connectionService.myPubKeyB64 ?? "")
      : undefined;
    const isReclaimer = myPubKey === reclaimer;

    const reject = reclaimDetails.reject;
    const rejectedType = "Proposal" in reject.hash ? "Proposal" : "Commitment";

    return html`
      <div class="reclaim-card">
        <div class="reclaim-header">
          <sl-badge class="reclaim-badge" variant="success"
            >${getCopy(isReclaimer ? "reclaimed" : "cancelled")}</sl-badge
          >
        </div>

        <div class="info-section">
          <div class="info-text">
            <sl-icon library="material" name="info"></sl-icon>
            <span>
              ${isReclaimer ? getCopy("reclaim-description") : getCopy("cancelled-description")}
            </span>
          </div>
        </div>

        <div class="amount-section">
          <div class="detail-label">${getCopy("reclaimed-amount")}</div>
          <div class="amount-value">
            ${Object.entries(this.transaction.amount).map(([key, value]) => {
              const unit = this.units.find(u => u.index == parseInt(key));
              const cleanVal = value.replace(/^[+-]/, "");
              const isZero = parseFloat(cleanVal) === 0;
              const sign = isZero ? "" : "+";
              const displayVal = isZero ? cleanVal : value;
              return html`<div>${sign}${displayVal} ${unit?.unit_symbol || getCopy("units")}</div>`;
            })}
          </div>
        </div>

        <div class="reclaim-details">
          <div class="detail-section">
            <div class="detail-label">${getCopy("reclaimed-by")}</div>
            ${reclaimer
              ? html`<contact-label pubkey=${reclaimer}></contact-label>`
              : html`<div>${getCopy("unknown")}</div>`}
          </div>
          <div class="detail-section">
            <div class="detail-label">${getCopy("from")}</div>
            ${counterparty.length > 0
              ? html`<contact-label pubkey=${counterparty[0]}></contact-label>`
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
      </div>
    `;
  }
}
