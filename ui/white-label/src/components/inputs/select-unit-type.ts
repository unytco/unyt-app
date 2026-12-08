import { LitElement, css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { customStyles } from "../../styles/custom-css";
import { UnytTypeName } from "../../types/lane";
import { getCopy } from "../../copy/copy";

@customElement("select-unit-type")
export class SelectUnitType extends LitElement {
  @property({ type: String }) selectedType: UnytTypeName = "MonetaryUnit";
  @property({ type: Boolean }) disabled: boolean = false;
  @property({ type: Boolean }) required: boolean = true;
  @property({ type: String }) size: "small" | "medium" | "large" = "medium";
  @property({ type: Array }) disabledTypes: UnytTypeName[] = ["RatedUnit", "NameableUnit"];
  @state() private showHelp: boolean = false;

  private getUnitTypeDescriptions(): Record<
    UnytTypeName,
    { label: string; description: string; helpText: string }
  > {
    return {
      MonetaryUnit: {
        label: getCopy("monetary_unit-label"),
        description: getCopy("monetary_unit-description"),
        helpText: getCopy("monetary_unit-help"),
      },
      MeasurementUnit: {
        label: getCopy("measurement_unit-label"),
        description: getCopy("measurement_unit-description"),
        helpText: getCopy("measurement_unit-help"),
      },
      RatedUnit: {
        label: getCopy("rated_unit-label"),
        description: getCopy("rated_unit-description"),
        helpText: getCopy("rated_unit-help"),
      },
      NameableUnit: {
        label: getCopy("nameable_unit-label"),
        description: getCopy("nameable_unit-description"),
        helpText: getCopy("nameable_unit-help"),
      },
    };
  }

  private handleTypeChange(e: CustomEvent) {
    const newType = (e.target as HTMLSelectElement).value as UnytTypeName;
    this.selectedType = newType;
    this.dispatchEvent(
      new CustomEvent("type-selected", {
        detail: { typeName: newType },
        bubbles: true,
        composed: true,
      })
    );
  }

  private toggleHelp(e: Event) {
    e.stopPropagation();
    this.showHelp = !this.showHelp;
  }

  override render() {
    const unitTypeDescriptions = this.getUnitTypeDescriptions();

    // Filter out disabled types
    const availableTypes = Object.entries(unitTypeDescriptions).filter(
      ([typeName]) => !this.disabledTypes.includes(typeName as UnytTypeName)
    );

    // If current selected type is disabled, switch to first available type
    let currentType = this.selectedType;
    if (this.disabledTypes.includes(this.selectedType)) {
      currentType = (availableTypes[0]?.[0] as UnytTypeName) || "MonetaryUnit";
      if (currentType !== this.selectedType) {
        this.selectedType = currentType;
        this.dispatchEvent(
          new CustomEvent("type-selected", {
            detail: { typeName: currentType },
            bubbles: true,
            composed: true,
          })
        );
      }
    }

    const currentTypeInfo = unitTypeDescriptions[currentType];

    return html`
      <div class="select-unit-type-container">
        <div class="label-row">
          <label for="unit-type-select">
            ${getCopy("unit-type")} ${this.required ? html`<span class="required">*</span>` : ""}
          </label>
          <sl-icon-button
            name="question-circle"
            label=${getCopy("help")}
            class="help-icon"
            @click=${this.toggleHelp}
          ></sl-icon-button>
        </div>

        <sl-select
          id="unit-type-select"
          .value=${currentType}
          ?disabled=${this.disabled}
          ?required=${this.required}
          size=${this.size}
          @sl-change=${this.handleTypeChange}
          hoist
        >
          <sl-icon library="material" name="arrow_drop_down" slot="expand-icon"></sl-icon>
          ${availableTypes.map(
            ([typeName, info]) => html` <sl-option value=${typeName}> ${info.label} </sl-option> `
          )}
        </sl-select>

        <div class="type-description">${currentTypeInfo.description}</div>

        ${this.showHelp
          ? html`
              <div class="help-panel">
                <div class="help-header">
                  <strong>${currentTypeInfo.label}</strong>
                  <sl-icon-button
                    name="x"
                    label=${getCopy("close")}
                    @click=${this.toggleHelp}
                  ></sl-icon-button>
                </div>
                <div class="help-content">${currentTypeInfo.helpText}</div>
              </div>
            `
          : ""}
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    customStyles,
    css`
      :host {
        display: block;
      }

      .select-unit-type-container {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }

      .label-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
      }

      label {
        font-size: 0.875rem;
        font-weight: 500;
        color: var(--sl-color-neutral-0);
      }

      .required {
        color: var(--sl-color-danger-400);
        margin-left: 0.25rem;
      }

      .help-icon {
        font-size: 1rem;
        color: var(--sl-color-primary-400);
      }

      .type-description {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-300);
        font-style: italic;
        margin-top: -0.25rem;
      }

      .help-panel {
        background: var(--sl-color-neutral-800);
        border: 1px solid var(--sl-color-primary-600);
        border-radius: var(--sl-border-radius-medium);
        padding: 1rem;
        margin-top: 0.5rem;
      }

      .help-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 0.5rem;
        color: var(--sl-color-primary-400);
      }

      .help-content {
        font-size: 0.875rem;
        line-height: 1.5;
        color: var(--sl-color-neutral-200);
      }

      sl-select {
        width: 100%;
      }

      sl-select::part(expand-icon) {
        color: var(--sl-color-neutral-900);
        opacity: 1;
      }

      sl-option::part(checked-icon) {
        display: none;
      }
    `,
  ];
}
