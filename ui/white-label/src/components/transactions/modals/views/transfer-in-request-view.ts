import { css, html, LitElement, PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { UnitDetail } from "../../../../types/lane";
import { sharedStyles } from "../../../../styles/global-css";
import { customStyles } from "../../../../styles/custom-css";
import { getCopy } from "../../../../copy/copy";
import { getDisplaySymbol } from "../../../../utils/transaction-helpers";
import "../../../contacts/contact-label";
import type { TransferInRequest } from "../../../../services/db/transfer-in-requests-db";
import { renderDate } from "../../shared/shared-render";

@customElement("transfer-in-request-view")
export class TransferInRequestView extends LitElement {
  @property({ type: Object }) request!: TransferInRequest;
  @property({ type: Array }) units: UnitDetail[] = [];
  @state() private loading: boolean = false;

  override willUpdate(changed: PropertyValues) {
    if (changed.has("request")) this.loading = false;
  }

  static override styles = [
    sharedStyles,
    customStyles,
    css`
      .request-card {
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: 8px;
        padding: 1rem;
        margin-bottom: 1rem;
      }

      .request-header {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        margin-bottom: 1rem;
      }

      .title-section {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        flex: 1;
      }

      .request-title {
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
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }

      .request-details {
        display: grid;
        grid-template-columns: 1fr;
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

      .detail-value {
        font-family: monospace;
        font-size: 0.875rem;
        word-break: break-all;
        color: var(--sl-color-neutral-700);
      }

      .action-buttons {
        display: flex;
        gap: 0.5rem;
        justify-content: center;
      }

      sl-badge.request-badge {
        --sl-color-neutral-600: var(--sl-color-neutral-200);
        --sl-color-neutral-0: var(--sl-color-neutral-700);
        border-radius: 12px;
      }
    `,
  ];

  override render() {
    if (!this.request) {
      return html`<div>No transfer in request data</div>`;
    }

    // Format amount
    const amountEntries = Object.entries(this.request.amount || {});

    return html`
      <div class="request-card">
        <div class="request-header">
          <div class="title-section">
            <div class="request-title">${getCopy("transfer-in-request")}</div>
            <div class="timestamp">${renderDate(this.request.timestamp)}</div>
          </div>
          <sl-badge variant="neutral" class="request-badge">${getCopy("pending")}</sl-badge>
        </div>

        <div class="amount-section">
          <div class="detail-label">${getCopy("amount")}</div>
          <div class="amount-value">
            ${amountEntries.length > 0
              ? amountEntries.map(([key, value]) => {
                  const unit = this.units.find(u => u.index == parseInt(key));
                  const cleanVal = value.replace(/^[+-]/, "");
                  const isZero = parseFloat(cleanVal) === 0;
                  const sign = isZero ? "" : "+";
                  const displayVal = isZero ? cleanVal : value;
                  return html`<div>
                    ${sign}${displayVal} ${getDisplaySymbol(unit, true) || getCopy("units")}
                  </div>`;
                })
              : html`<div>-</div>`}
          </div>
        </div>

        <div class="request-details">
          <div class="detail-section">
            <div class="detail-label">${getCopy("from-sender")}</div>
            <contact-label pubkey=${this.request.mirroring_agent_address}></contact-label>
          </div>

          <div class="detail-section">
            <div class="detail-label">${getCopy("contract-address")}</div>
            <div class="detail-value">${this.request.contract_address || "-"}</div>
          </div>
        </div>

        <div class="action-buttons">
          <sl-button
            variant="default"
            size="medium"
            @click=${() => this._handleDismiss()}
            ?disabled=${this.loading}
          >
            <sl-icon slot="prefix" library="material" name="close"></sl-icon>
            ${getCopy("dismiss")}
          </sl-button>
          <sl-button
            variant="primary"
            size="medium"
            @click=${() => this._handleTransferOut()}
            ?loading=${this.loading}
            ?disabled=${this.loading}
          >
            <sl-icon slot="prefix" library="material" name="arrow_upward"></sl-icon>
            ${getCopy("transfer-out")}
          </sl-button>
        </div>
      </div>
    `;
  }

  private _handleTransferOut() {
    this.dispatchEvent(
      new CustomEvent("transfer-out", {
        detail: this.request,
        bubbles: true,
        composed: true,
      })
    );
  }

  private _handleDismiss() {
    this.dispatchEvent(
      new CustomEvent("dismiss", {
        detail: this.request,
        bubbles: true,
        composed: true,
      })
    );
  }
}
