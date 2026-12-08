import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import { getCopy } from "../../../copy/copy";
import { AppClient } from "@holochain/client";
import type { SmartAgreement } from "../../../types/agreement";

export interface AvailableInteraction {
  role: any;
  displayName: string;
  isExecutor?: boolean;
}

@customElement("runtime-error-interaction-modal")
export class RuntimeErrorInteractionModal extends LitElement {
  @property({ type: Boolean }) isOpen: boolean = false;
  @property({ type: Object }) client!: AppClient;
  @property({ type: Object }) agreement: SmartAgreement | null = null;
  @property({ type: String }) errorMessage: string = "";
  @property({ type: Array }) availableInteractions: AvailableInteraction[] = [];

  static override styles = [
    sharedStyles,
    css`
      sl-dialog::part(panel) {
        min-width: 700px;
        max-width: 700px;
      }

      @media (max-width: 768px) {
        sl-dialog::part(panel) {
          min-width: unset;
          max-width: unset;
          width: 100vw;
        }
      }

      sl-dialog::part(header) {
        background-color: var(--sl-color-neutral-50);
        border-bottom: none;
      }

      sl-dialog::part(footer) {
        background-color: var(--sl-color-neutral-50);
      }

      .error-content {
        display: flex;
        flex-direction: column;
        gap: 24px;
      }

      .error-message {
        padding: 16px;
        background-color: var(--sl-color-danger-50);
        border-left: 4px solid var(--sl-color-danger-600);
        border-radius: 4px;
        color: var(--sl-color-neutral-900);
      }

      .interaction-prompt {
        font-size: 16px;
        font-weight: 500;
        color: var(--sl-color-neutral-900);
        margin-bottom: 8px;
      }

      .interaction-buttons {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .dialog-footer {
        display: flex;
        justify-content: flex-end;
        gap: 12px;
      }
    `,
    customStyles,
  ];

  private _handleClose() {
    this.dispatchEvent(new CustomEvent("close-dialog", { bubbles: true, composed: true }));
  }

  private _handleInteractionSelect(interaction: AvailableInteraction) {
    // Dispatch event to update the role in the parent act-on-agreement modal
    this.dispatchEvent(
      new CustomEvent("switch-role", {
        bubbles: true,
        composed: true,
        detail: {
          role: interaction.isExecutor ? "executor" : interaction.role,
        },
      })
    );
    this._handleClose();
  }

  override render() {
    if (!this.isOpen || !this.agreement) return html``;

    return html`
      <sl-dialog
        ?open=${this.isOpen}
        @sl-hide=${this._handleClose}
        label="${getCopy("execution-error")}"
      >
        <div class="error-content">
          <!-- remove the "Execution error:" prefix from the error message-->
          <div class="error-message">${this.errorMessage.replace("Execution error:", "")}</div>

          ${this.availableInteractions.length > 0
            ? html`
                <div>
                  <div class="interaction-prompt">${getCopy("execution-error-question")}</div>
                  <div class="interaction-buttons">
                    ${this.availableInteractions.map(
                      interaction => html`
                        <sl-button
                          variant="primary"
                          size="medium"
                          @click=${() => this._handleInteractionSelect(interaction)}
                        >
                          ${interaction.displayName}
                        </sl-button>
                      `
                    )}
                  </div>
                </div>
              `
            : html``}
        </div>

        <div class="dialog-footer" slot="footer">
          <sl-button variant="neutral" @click=${this._handleClose}> ${getCopy("close")} </sl-button>
        </div>
      </sl-dialog>
    `;
  }
}
