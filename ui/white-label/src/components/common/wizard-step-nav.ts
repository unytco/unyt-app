import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { wizardStepNavStyles } from "./wizard-shell.styles";

export type WizardNavStep = {
  key: string;
  label: string;
  /** Shown in the circle; defaults to 1-based index */
  number?: number;
};

/** `pill` = sliding highlight + glide animation (default). `row` = primary bar painted on the active row only (no glide). */
export type WizardStepNavHighlight = "pill" | "row";

@customElement("wizard-step-nav")
export class WizardStepNav extends LitElement {
  @property({ type: Array }) steps: WizardNavStep[] = [];
  @property({ type: String }) activeKey = "";
  @property({ type: Array }) completedKeys: string[] = [];
  @property({ type: Boolean }) interactive = false;
  /** Keys that are not clickable (e.g. unreachable future steps). */
  @property({ type: Object }) disabledByKey: Record<string, boolean> = {};
  @property({ type: String }) highlightStyle: WizardStepNavHighlight = "pill";

  private _onRowClick(key: string) {
    if (!this.interactive || this.disabledByKey[key]) return;
    this.dispatchEvent(
      new CustomEvent("step-select", {
        detail: { key },
        bubbles: true,
        composed: true,
      })
    );
  }

  override render() {
    const activeIndex = Math.max(
      0,
      this.steps.findIndex(s => s.key === this.activeKey)
    );

    const rowHighlight = this.highlightStyle === "row";
    return html`
      <div
        class="step-nav ${this.interactive ? "step-nav--interactive" : ""} ${rowHighlight
          ? "step-nav--highlight-row"
          : ""}"
      >
        ${this.steps.map((step, index) => {
          const isActive = step.key === this.activeKey;
          const isCompleted = this.completedKeys.includes(step.key);
          const isDisabled = !!this.disabledByKey[step.key];
          const num = step.number ?? index + 1;
          return html`
            <div
              class="step-item ${isActive ? "active" : ""} ${isCompleted
                ? "completed"
                : ""} ${isDisabled ? "disabled" : ""}"
              @click=${() => this._onRowClick(step.key)}
            >
              <div class="step-number">${num}</div>
              <div class="step-label">${step.label}</div>
            </div>
          `;
        })}
        ${rowHighlight
          ? ""
          : html`<div class="active-indicator" style="--step-index: ${activeIndex}"></div>`}
      </div>
    `;
  }

  static override styles = [sharedStyles, wizardStepNavStyles];
}
