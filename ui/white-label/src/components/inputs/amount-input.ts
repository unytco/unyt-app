import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";
import { customStyles } from "../../styles/custom-css";
import { sharedStyles } from "../../styles/global-css";

@customElement("amount-input")
export class AmountInput extends LitElement {
  @property({ type: String }) amount: string = "";
  @property({ type: String }) label: string = "Amount";
  @property({ type: String }) placeholder: string = "Enter amount";
  @property({ type: Boolean }) required: boolean = false;
  @property({ type: String }) min: string = "0";
  @property({ type: String }) step: string = "any";
  @property({ type: String }) name: string = "";
  @property({ type: String }) override id: string = "";

  static override styles = [
    sharedStyles,
    customStyles,
    css`
      :host {
        display: block;
      }
    `,
  ];

  private handleAmountChange(e: CustomEvent) {
    const value = (e.target as HTMLInputElement).value;
    this.amount = value;
    this.dispatchEvent(
      new CustomEvent("amount-change", {
        detail: { amount: value },
        bubbles: true,
        composed: true,
      })
    );
  }

  override render() {
    return html`
      <sl-form-group label="${this.label}">
        <sl-label for="${this.id || this.name}">${this.label}</sl-label>
        <sl-input
          type="number"
          min="${this.min}"
          step="${this.step}"
          .value=${this.amount}
          placeholder="${this.placeholder}"
          name="${this.name}"
          id="${this.id || this.name}"
          @sl-input=${this.handleAmountChange}
          ?required=${this.required}
        ></sl-input>
      </sl-form-group>
    `;
  }
}
