import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";

@customElement("interaction-fixed-values")
export class InteractionFixedValues extends LitElement {
  @property({ type: Object }) agreement: any = null;

  static override styles = [
    sharedStyles,
    css`
      .fixed-values-container {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        margin-top: 1rem;
        margin-bottom: 1.5rem;
      }

      .fixed-value-item {
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: 6px;
        padding: 0.75rem;
      }

      .fixed-value-label {
        font-size: 0.75rem;
        font-weight: 600;
        color: var(--sl-color-neutral-600);
        text-transform: uppercase;
        letter-spacing: 0.05em;
        margin-bottom: 0.5rem;
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }

      .fixed-badge {
        font-size: 0.65rem;
        padding: 0.15rem 0.4rem;
        background: var(--sl-color-primary-100);
        color: var(--sl-color-primary-700);
        border-radius: 3px;
        text-transform: uppercase;
        letter-spacing: 0.05em;
      }

      .fixed-value-content {
        font-size: 0.875rem;
        color: var(--sl-color-neutral-700);
        word-break: break-word;
        overflow-wrap: break-word;
        line-height: 1.5;
      }

      .json-value {
        font-family: monospace;
        font-size: 0.8rem;
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        padding: 0.5rem;
        border-radius: 4px;
        overflow-x: auto;
        white-space: pre-wrap;
      }

      .no-fixed-values {
        color: var(--sl-color-neutral-500);
        font-size: 0.875rem;
        font-style: italic;
      }
    `,
    customStyles,
  ];

  private getFixedInputs() {
    if (!this.agreement || !this.agreement.input_rules) return [];

    // Filter input rules that have Fixed instruction type
    let all_fixed_inputs = this.agreement.input_rules.filter(
      (rule: any) => rule.instruction?.Fixed !== undefined
    );
    // Do not show the fixed inputs that start with this strings
    const DO_NOT_SHOW_FIXED_INPUTS = ["service_agent_address", "index_of_"];
    return all_fixed_inputs.filter(
      (rule: any) => !DO_NOT_SHOW_FIXED_INPUTS.some(prefix => rule.name.startsWith(prefix))
    );
  }

  private formatValue(value: any): any {
    // If it's a simple string or number, return as is
    if (typeof value === "string" || typeof value === "number") {
      return value;
    }

    // For objects or arrays, format as JSON
    return html`<div class="json-value">${JSON.stringify(value, null, 2)}</div>`;
  }

  override render() {
    const fixedInputs = this.getFixedInputs();

    if (fixedInputs.length === 0) {
      return html``;
    }

    return html`
      <div class="fixed-values-container">
        ${fixedInputs.map(
          (input: any) => html`
            <div class="fixed-value-item">
              <div class="fixed-value-label">
                ${input.name.replace(/_/g, " ")}
                <span class="fixed-badge">Fixed Input</span>
              </div>
              <div class="fixed-value-content">${this.formatValue(input.instruction.Fixed)}</div>
            </div>
          `
        )}
      </div>
    `;
  }
}
