import { LitElement, html, css } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { Transaction } from "../../../types/transactions";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import { getCopy } from "../../../copy/copy";
import { extractBadgeText } from "./shared-render";
import {
  getEarliestTransaction,
  getFlowEndTimestampForDisplay,
} from "../../../utils/transaction-helpers";
import { connectionService } from "../../../services";
import { getLocale, type Locale } from "../../../copy/locale-store";

@customElement("interaction-title-pretty")
export class InteractionTitlePretty extends LitElement {
  @state() private interaction: Transaction | null = null;
  @state() private locale: Locale = getLocale();
  @property() showcasedAmount: string | null = null;
  @property() showcasedUnitSymbol: string | null = null;

  static override styles = [
    sharedStyles,
    css`
      .spend-header {
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }

      .title-section {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }

      .spend-title {
        font-size: 1.1rem;
        font-weight: 600;
        color: var(--sl-color-neutral-700);
      }

      .timestamp {
        font-size: 0.875rem;
        color: var(--sl-color-neutral-500);
      }

      .timestamp-stack {
        display: flex;
        flex-direction: column;
        gap: 0.1rem;
      }

      .timestamp-label {
        font-weight: 500;
      }

      .detail-section {
        background: var(--sl-color-neutral-50);
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: 6px;
        padding: 0.75rem;
      }

      identicon-component {
        flex-shrink: 0;
      }

      .outer {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        padding-right: 1rem;
        margin-right: 1rem;
      }

      .transaction-id {
        color: var(--sl-color-neutral-500);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 200px;
      }

      .transaction-id-container {
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }

      .interaction-title {
        display: flex;
        align-items: center;
        gap: 4.5rem;
      }

      .showcased-amount-inline {
        display: inline-flex;
        align-items: center;
        gap: 0.35rem;
        font-size: 1.7rem;
        font-weight: 600;
        color: var(--sl-color-neutral-600);
        margin-left: auto;
      }

      @media (max-width: 600px) {
        .id-section {
          display: none;
        }
      }
    `,
    customStyles,
  ];

  override render() {
    return html`
      <div class="spend-header">
        <identicon-component
          @sl-hide=${(e: CustomEvent) => {
            e.stopPropagation();
          }}
          pubkey=${this.interaction ? getEarliestTransaction(this.interaction).id : undefined}
          size="32"
          avatarType="discs"
          shape="diamond"
        ></identicon-component>
        <div class="title-section">
          <div class="interaction-title" title="${extractBadgeText(this.interaction!).label}">
            <span>${getCopy("interaction-details")}</span>
            ${this.showcasedAmount != null
              ? html`
                  <span class="showcased-amount-inline">
                    ${this.showcasedAmount} ${this.showcasedUnitSymbol ?? ""}
                  </span>
                `
              : ""}
          </div>
          <div class="timestamp">${this._renderTimestamp()}</div>
        </div>
      </div>
    `;
  }

  private _formatDate(timestamp: number) {
    return html`<sl-format-date
      date="${new Date(Math.floor(timestamp / 1000))}"
      month="short"
      day="numeric"
      year="numeric"
      hour="numeric"
      minute="numeric"
      lang="${this.locale.split("-")[0]}"
    ></sl-format-date>`;
  }

  private _renderTimestamp() {
    if (!this.interaction) return "";

    const earliestTx = getEarliestTransaction(this.interaction);
    const isMultiStep = earliestTx.id !== this.interaction.id;

    if (!isMultiStep) {
      return this._formatDate(this.interaction.timestamp);
    }

    const viewerPubKeyB64 = connectionService.client?.myPubKey
      ? (connectionService.myPubKeyB64 ?? "")
      : undefined;
    const endTs = getFlowEndTimestampForDisplay(this.interaction, viewerPubKeyB64);

    return html`
      <div class="timestamp-stack">
        <span
          ><span class="timestamp-label">${getCopy("start")}:</span> ${this._formatDate(
            earliestTx.timestamp
          )}</span
        >
        <span
          ><span class="timestamp-label">${getCopy("end")}:</span> ${endTs != null
            ? this._formatDate(endTs)
            : html`<span class="null-indicator">—</span>`}</span
        >
      </div>
    `;
  }
}
