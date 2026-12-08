import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";
import { customStyles } from "../../styles/custom-css";
import { sharedStyles } from "../../styles/global-css";
import "../dropdowns/select-unit";
import type { UnitDetail } from "../../types/lane";
import type { AmountUnitData } from "../../types/transactions";
import { getCopy } from "../../copy/copy";
import { connectionService } from "../../services";

@customElement("amount-unit-input")
export class AmountUnitInput extends LitElement {
  @property({ type: String }) amount: string = "";
  @property({ type: Object }) unit: UnitDetail | null = null;
  @property({ type: String }) label: string = getCopy("amount");
  @property({ type: String }) amountPlaceholder: string = "0";
  @property({ type: Boolean }) required: boolean = false;
  @property({ type: Boolean }) showRemoveButton: boolean = false;
  @property({ type: Boolean }) disabled: boolean = false;
  @property({ type: String }) min: string = "0";
  @property({ type: String }) step: string = "any";
  @property({ type: Array }) excludeUnitIndexes: number[] = [];
  @property({ type: String }) type: "credit" | "debit" = "credit";
  @property({ type: Boolean }) showTypeToggle: boolean = false;

  static override styles = [
    sharedStyles,
    customStyles,
    css`
      :host {
        display: block;
      }

      .input-row {
        display: flex;
        flex-direction: row;
        align-items: flex-end;
        gap: 1em;
      }

      .type-button-group {
        display: flex;
        flex-direction: row;
        gap: 0.25em;
        align-items: center;
        flex-shrink: 0;
      }

      .type-button-group sl-button {
        font-size: 0.875rem;
        padding: 0.375rem 0.625rem;
        min-width: auto;
        white-space: nowrap;
      }

      .type-button-group sl-button[data-type="credit"][data-active] {
        --sl-color-primary-600: var(--sl-color-success-600);
        --sl-color-primary-700: var(--sl-color-success-700);
      }

      .type-button-group sl-button[data-type="debit"][data-active] {
        --sl-color-primary-600: var(--sl-color-danger-600);
        --sl-color-primary-700: var(--sl-color-danger-700);
      }

      #amountAndCurrency {
        display: flex;
        flex-direction: row;
        align-items: flex-end;
        gap: 1em;
        flex: 1;
      }

      #amount {
        width: 60%;
      }

      .remove-button {
        display: flex;
        align-items: flex-end;
      }

      :host([disabled]) {
        opacity: 0.7;
        pointer-events: none;
      }
    `,
  ];

  private handleAmountChange(e: CustomEvent) {
    const value = (e.target as HTMLInputElement).value;
    // Prevent negative values in UI
    const numValue = parseFloat(value);
    if (!isNaN(numValue) && numValue < 0) {
      return;
    }
    this.amount = value;
    this.dispatchEvent(
      new CustomEvent("amount-change", {
        detail: { amount: value, unit: this.unit, type: this.type },
        bubbles: true,
        composed: true,
      })
    );
  }

  private handleUnitChange(e: CustomEvent) {
    this.unit = e.detail.unit;
    this.dispatchEvent(
      new CustomEvent("unit-change", {
        detail: { amount: this.amount, unit: e.detail.unit, type: this.type },
        bubbles: true,
        composed: true,
      })
    );
  }

  private handleTypeChange(newType: "credit" | "debit") {
    this.type = newType;
    this.dispatchEvent(
      new CustomEvent("type-change", {
        detail: { amount: this.amount, unit: this.unit, type: this.type },
        bubbles: true,
        composed: true,
      })
    );
    // Also emit amount-change to update parent
    this.dispatchEvent(
      new CustomEvent("amount-change", {
        detail: { amount: this.amount, unit: this.unit, type: this.type },
        bubbles: true,
        composed: true,
      })
    );
  }

  private handleRemove() {
    this.dispatchEvent(
      new CustomEvent("remove-item", {
        bubbles: true,
        composed: true,
      })
    );
  }

  override render() {
    return html`
      <sl-form-group
        id="amountAndCurrency"
        label="${this.label} (${this.unit?.unit_symbol || getCopy("select-currency")})"
      >
        <div class="input-row">
          ${this.showTypeToggle
            ? html`
                <div class="type-button-group">
                  <sl-button
                    data-type="credit"
                    data-active=${this.type === "credit" ? "" : null}
                    variant=${this.type === "credit" ? "primary" : "default"}
                    ?outline=${this.type !== "credit"}
                    size="small"
                    ?disabled=${this.disabled}
                    @click=${() => this.handleTypeChange("credit")}
                  >
                    ${getCopy("credit")}
                  </sl-button>
                  <sl-button
                    data-type="debit"
                    data-active=${this.type === "debit" ? "" : null}
                    variant=${this.type === "debit" ? "primary" : "default"}
                    ?outline=${this.type !== "debit"}
                    size="small"
                    ?disabled=${this.disabled}
                    @click=${() => this.handleTypeChange("debit")}
                  >
                    ${getCopy("debit")}
                  </sl-button>
                </div>
              `
            : ""}
          <div id="amountAndCurrency">
            <div id="amount">
              <sl-label for="amount">${getCopy("amount")}</sl-label>
              <sl-input
                type="number"
                min="${this.min}"
                step="${this.step}"
                .value=${this.amount}
                placeholder="${this.amountPlaceholder}"
                @sl-input=${this.handleAmountChange}
                ?required=${this.required}
                ?disabled=${this.disabled}
                ?readonly=${this.disabled}
                autofocus
              ></sl-input>
            </div>
            <div>
              <sl-label for="unit">${getCopy("unit")}</sl-label>
              <select-unit
                .unytStore=${connectionService.unytStore}
                .excludeUnitIndexes=${this.excludeUnitIndexes}
                .selectedUnit=${this.unit}
                ?disabled=${this.disabled}
                @unit-selected=${this.handleUnitChange}
              ></select-unit>
            </div>
          </div>
          ${this.showRemoveButton
            ? html`
                <div class="remove-button">
                  <sl-button variant="secondary" @click=${this.handleRemove}>
                    <sl-icon slot="prefix" library="material" name="close"></sl-icon>
                  </sl-button>
                </div>
              `
            : ""}
        </div>
      </sl-form-group>
    `;
  }
}
