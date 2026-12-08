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

@customElement("parked-view")
export class ParkedView extends LitElement {
  @property({ type: Object }) transaction!: Transaction;
  @property({ type: Array }) units: UnitDetail[] = [];
  @state() private error: string | null = null;
  @state() private payloadExpanded: boolean = false;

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

      .payload-dropdown {
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border-radius: 6px;
        border: 1px solid var(--sl-color-neutral-200);
        margin-bottom: 1rem;
        overflow: hidden;
      }

      .payload-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0.75rem;
        background: var(--sl-color-neutral-50);
        cursor: pointer;
        border: none;
        width: 100%;
        transition: background-color 0.2s ease;
      }

      .payload-header:hover {
        background: var(--sl-color-neutral-100);
      }

      .payload-content {
        padding: 0.75rem;
        border-top: 1px solid var(--sl-color-neutral-200);
        background: var(--sl-color-neutral-25);
      }

      .payload-json {
        font-family: "Monaco", "Menlo", "Ubuntu Mono", monospace;
        font-size: 0.875rem;
        white-space: pre-wrap;
        margin: 0;
        line-height: 1.4;
        color: var(--sl-color-neutral-700);
      }

      .chevron-icon {
        transition: transform 0.2s ease;
      }

      .chevron-icon.expanded {
        transform: rotate(180deg);
      }
    `,
  ];

  override render() {
    const parkedDetails = this.transaction.details?.Parked;

    return html`
      ${this.error
        ? html`
            <error-message
              .toastMessage=${this.error}
              @error-dismissed=${() => (this.error = null)}
            ></error-message>
          `
        : ""}
      ${parkedDetails?.attached_payload
        ? html`
            <div class="payload-dropdown">
              <button
                class="payload-header"
                @click=${() => (this.payloadExpanded = !this.payloadExpanded)}
                type="button"
              >
                <div class="detail-label" style="margin-bottom: 0;">
                  ${getCopy("attached-payload")}
                </div>
                <sl-icon
                  library="material"
                  name="expand_more"
                  class="chevron-icon ${this.payloadExpanded ? "expanded" : ""}"
                ></sl-icon>
              </button>
              ${this.payloadExpanded
                ? html`
                    <div class="payload-content">
                      <pre class="payload-json">
${JSON.stringify(parkedDetails.attached_payload, null, 2)}</pre
                      >
                    </div>
                  `
                : ""}
            </div>
          `
        : ""}
    `;
  }
}
