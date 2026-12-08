import { LitElement, html, css } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { InteractionStatus, Transaction } from "../../../types/transactions";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import { getCopy } from "../../../copy/copy";
import { connectionService } from "../../../services";
import "../../contacts/contact-label";
import "../../identicon/identicon-component";
import {
  isDetailsVariant,
  getSpendersAndReceivers,
  getAllParties,
  getExecutorFromTransaction,
} from "../../../utils/transaction-helpers";
import { extractNote } from "./shared-render";
import { truncateHash } from "../../../utils/formatters";

@customElement("interaction-basic-info")
export class InteractionBasicInfo extends LitElement {
  @property({ type: Object }) interaction: Transaction | null = null;
  @state() interactionStatus: InteractionStatus | null = null;

  static override styles = [
    sharedStyles,
    css`
      .spend-header {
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

      .spend-title {
        font-size: 1.1rem;
        font-weight: 600;
        color: var(--sl-color-neutral-700);
      }

      .timestamp {
        font-size: 0.875rem;
        color: var(--sl-color-neutral-500);
      }

      .detail-section {
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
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

      .detail-value {
        margin-top: 0.5rem;
        font-size: 1rem;
        color: var(--sl-color-neutral-700);
        min-width: 0;
        overflow: hidden;
      }

      .detail-value contact-label {
        max-width: 100%;
      }

      .detail-section strong {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-600);
        text-transform: uppercase;
        letter-spacing: 0.05em;
        font-weight: 600;
      }

      .validation-count {
        margin-top: 0.5rem;
        margin-bottom: 0.25rem;
        display: flex;
        align-items: center;
        gap: 0.5rem;
        font-size: 0.875rem;
        color: var(--sl-color-neutral-700);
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
    // console.log("Rendering InteractionBasicInfo with interaction:", this.interaction);
    const note = extractNote(this.interaction!);

    // const interactionType = determineInteractionType(this.interaction!);

    const validationReceiptsCount = (this.interactionStatus?.validation_receipts ?? [])
      .flatMap((set: any) => set.receipts ?? [])
      .reduce((sum: number, info: any) => sum + (info.validators?.length ?? 0), 0);

    // const isOutstanding = this.interactionStatus?.status?.hasOwnProperty("OutstandingActionBy");
    // const outstandingBy = isOutstanding
    //   ? (this.interactionStatus?.status as any)["OutstandingActionBy"]
    //   : [];

    // Get creator and counterparties
    const myPubKey = connectionService.myPubKeyB64;
    const creator = this.interaction!.creator;
    const allParticipants = getAllParties(this.interaction!);
    const counterparties = Array.from(allParticipants).filter(p => p !== myPubKey);

    // Check if this is a self-executed transaction (user is the executor)
    const executor = getExecutorFromTransaction(this.interaction!);
    const isSelfExecuted = executor !== null && executor === myPubKey;

    return html`
      <div class="outer">
        <div class="detail-section id-section">
          <strong>${getCopy("interaction-id")}</strong>
          <div class="detail-value">
            <div class="transaction-id-container">
              <identicon-component
                .pubkey=${this.interaction!.id}
                size="20"
                avatarType="discs"
                shape="diamond"
              ></identicon-component>
              <div class="transaction-id">${truncateHash(this.interaction!.id)}</div>
            </div>
          </div>
        </div>

        <div class="detail-section">
          <strong>${getCopy("creator")}</strong>
          <div class="detail-value">
            ${creator
              ? html` <contact-label .pubkey=${creator} .noTooltip=${true}></contact-label> `
              : getCopy("unknown")}
          </div>
        </div>

        <div class="detail-section">
          <strong>${getCopy("counterparty")}</strong>
          <div class="detail-value">
            ${counterparties.length > 0
              ? html`
                  ${counterparties.map(
                    (party: string) => html`
                      <contact-label .pubkey=${party} .noTooltip=${true}></contact-label>
                    `
                  )}
                `
              : isSelfExecuted
                ? getCopy("self-executed")
                : getCopy("none")}
          </div>
        </div>

        <!-- Note -->
        ${note
          ? html`
              <div class="detail-section">
                <strong>${getCopy("note")}</strong>
                <div class="detail-value">${note}</div>
              </div>
            `
          : ""}

        <!-- Status -->

        ${this.interaction?.creator === myPubKey
          ? html`
              <div class="detail-section">
                <strong>${getCopy("status")}</strong>
                <div class="validation-count">
                  <!-- hover text -->
                  <sl-tooltip
                    @sl-hide=${(e: any) => {
                      e.stopPropagation();
                    }}
                    content=${getCopy("validation-receipts-tooltip")}
                    hoist
                  >
                    <sl-icon library="material" name="info"></sl-icon>
                  </sl-tooltip>
                  ${getCopy("validation-receipts-number")}
                </div>
                <sl-progress-bar
                  ?indeterminate=${this.interactionStatus?.validation_receipts == null}
                  .value=${Math.min((validationReceiptsCount / 5) * 100, 100)}
                ></sl-progress-bar>
              </div>
            `
          : ""}
      </div>
    `;
  }
}
