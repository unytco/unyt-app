import { css, html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { Transaction } from "../../../../types/transactions";
import { UnitDetail } from "../../../../types/lane";
import { sharedStyles } from "../../../../styles/global-css";
import { customStyles } from "../../../../styles/custom-css";
import { extractErrorMessage, truncateHash } from "../../../../utils/formatters";
import { getCopy } from "../../../../copy/copy";
import "../../../contacts/contact-label";
import "../../../error-message";
import "../../../identicon/identicon-component";

@customElement("parked-spend-view")
export class ParkedSpendView extends LitElement {
  @property({ type: Object }) transaction!: Transaction;
  @property({ type: Array }) units: UnitDetail[] = [];
  @state() private error: string | null = null;

  static override styles = [
    sharedStyles,
    customStyles,
    css`
      .detail-label {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-600);
        text-transform: uppercase;
        letter-spacing: 0.05em;
        margin-bottom: 0.25rem;
      }

      .definitions-row {
        display: grid;
        grid-template-columns: 1fr 1fr;
        background-color: var(--sl-color-neutral-50);
        border-radius: 6px;
        border: 1px solid var(--sl-color-neutral-200);
        overflow: hidden;
        font-size: 0.8125rem;
      }

      .definition-cell {
        padding: 0.5rem 0.75rem;
      }

      .definition-cell:first-child {
        border-right: 1px solid var(--sl-color-neutral-200);
      }

      .transaction-id {
        color: var(--sl-color-neutral-500);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 200px;
        font-family: monospace;
        font-size: 0.875rem;
        word-break: break-all;
      }

      .transaction-id-container {
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }
    `,
  ];

  override render() {
    const parkedSpendDetails = this.transaction.details?.ParkedSpend;

    return html`
      ${this.error
        ? html`
            <error-message
              .toastMessage=${this.error}
              @error-dismissed=${() => (this.error = null)}
            ></error-message>
          `
        : ""}
    `;
  }
}
