import { css, html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { Transaction, InteractionStatus } from "../../../../types/transactions";
import { UnitDetail } from "../../../../types/lane";
import { sharedStyles } from "../../../../styles/global-css";
import { customStyles } from "../../../../styles/custom-css";
import { getCopy } from "../../../../copy/copy";
import { truncateHash } from "../../../../utils/formatters";
import { isDetailsVariant } from "../../../../utils/transaction-helpers";
import "../../../contacts/contact-label";
import "../../../error-message";
import "../../../identicon/identicon-component";

@customElement("rave-view")
export class RaveView extends LitElement {
  @property({ type: Object }) transaction!: Transaction;
  @property({ type: Array }) units: UnitDetail[] = [];
  @property({ type: Object }) interactionStatus: InteractionStatus | null = null;
  @state() private error: string | null = null;
  @state() private detailsExpanded: boolean = false;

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

      .details-toggle {
        background: var(--sl-color-neutral-50);
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: 6px;
        padding: 0.75rem;
        margin-bottom: 1rem;
        cursor: pointer;
        user-select: none;
        transition: all 0.2s ease;
      }

      .details-toggle:hover {
        background: var(--sl-color-neutral-50);
        border-color: var(--sl-color-neutral-300);
      }

      .toggle-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        width: 100%;
      }

      .toggle-icon {
        transition: transform 0.2s ease;
        color: var(--sl-color-neutral-500);
      }

      .toggle-icon.expanded {
        transform: rotate(180deg);
      }

      .details-content {
        max-height: 0;
        overflow: hidden;
        transition: max-height 0.3s ease;
      }

      .details-content.expanded {
        max-height: none;
        overflow: visible;
        padding-top: 0.75rem;
        border-top: 1px solid var(--sl-color-neutral-200);
        margin-top: 0.75rem;
      }

      .input-output-section {
        margin-bottom: 1rem;
      }

      .input-output-section:last-child {
        margin-bottom: 0;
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
    `,
  ];

  override render() {
    if (!isDetailsVariant(this.transaction.details, "RAVE")) {
      return html`<div>${getCopy("error-loading-transaction")}</div>`;
    }

    const raveDetails = this.transaction.details.RAVE;

    return html`
      ${this.error
        ? html`
            <error-message
              .toastMessage=${this.error}
              @error-dismissed=${() => (this.error = null)}
            ></error-message>
          `
        : ""}
      ${raveDetails.required_inputs || raveDetails.output
        ? html`
            <div class="details-toggle" @click=${this._toggleDetails}>
              <div class="toggle-header">
                <div class="detail-label">${getCopy("technical-details")}</div>
                <sl-icon
                  library="material"
                  name="expand_more"
                  class="toggle-icon ${this.detailsExpanded ? "expanded" : ""}"
                >
                </sl-icon>
              </div>
              <div class="details-content ${this.detailsExpanded ? "expanded" : ""}">
                ${raveDetails.required_inputs
                  ? html`
                      <div class="input-output-section">
                        <div class="detail-label">${getCopy("required-inputs")}</div>
                        <pre
                          style="margin: 0; font-size: 0.875rem; white-space: pre-wrap; word-break: break-word; background: var(--sl-color-neutral-50); padding: 0.5rem; border-radius: 4px; border: 1px solid var(--sl-color-neutral-200);"
                        >
${JSON.stringify(raveDetails.required_inputs, null, 2)}</pre
                        >
                      </div>
                    `
                  : ""}
                ${raveDetails.output
                  ? html`
                      <div class="input-output-section">
                        <div class="detail-label">${getCopy("expected-output")}</div>
                        <pre
                          style="margin: 0; font-size: 0.875rem; white-space: pre-wrap; word-break: break-word; background: var(--sl-color-neutral-50); padding: 0.5rem; border-radius: 4px; border: 1px solid var(--sl-color-neutral-200);"
                        >
${JSON.stringify(raveDetails.output, null, 2)}</pre
                        >
                      </div>
                    `
                  : ""}
              </div>
            </div>
          `
        : ""}
    `;
  }

  private _toggleDetails() {
    this.detailsExpanded = !this.detailsExpanded;
  }
}
