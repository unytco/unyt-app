import { LitElement, css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { customStyles } from "../../styles/custom-css";
import {
  UnytTypeName,
  getUnytTypeName,
  getUnytTypeProperties,
  createUnytType,
  StateSummaryFunction,
  UnitConfigModalData,
} from "../../types/lane";
import { getCopy } from "../../copy/copy";
import { getUnitTypeCopy } from "../../copy/unit-types";
import "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/input/input.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "../inputs/select-unit-type";
import "../inputs/unit-type-properties";
import { adminEditModalStyles } from "../admin/admin-edit-modal.styles";

@customElement("unit-config-modal")
export class UnitConfigModal extends LitElement {
  @property({ type: Boolean }) open: boolean = false;
  @property({ type: Object }) unitData: UnitConfigModalData | null = null;
  @property({ type: String }) mode: "add" | "edit" = "add";
  @property({ type: Boolean }) typeEditable: boolean = true;
  @state() private localData: UnitConfigModalData = this.getDefaultUnitData();
  @state() private validationErrors: Map<string, string> = new Map();

  private getDefaultUnitData(): UnitConfigModalData {
    // Default values for new units: MonetaryUnit type with 6 decimal precision
    return {
      unit_symbol: "USD",
      unit_name: "US Dollar",
      unit_description: "United States Dollar",
      unit_color: "#b2d680",
      unit_type: { MonetaryUnit: { precision: 6, is_external: false } },
    };
  }

  override willUpdate(changedProperties: Map<string, any>) {
    if (changedProperties.has("unitData") || (changedProperties.has("open") && this.open)) {
      this.localData = this.unitData ? { ...this.unitData } : this.getDefaultUnitData();
      this.validationErrors.clear();
    }
  }

  private handleClose() {
    this.open = false;
    this.dispatchEvent(new CustomEvent("close"));
  }

  private handleSave() {
    // Validation
    this.validationErrors.clear();

    if (!this.localData.unit_symbol.trim()) {
      this.validationErrors.set("symbol", getCopy("symbol-required"));
    }
    if (!this.localData.unit_name.trim()) {
      this.validationErrors.set("name", getCopy("name-required"));
    }

    // A unit that already carries Average reaches this form from the conductor, and
    // the DNA refuses such a definition on create and on update alike.
    const unitType = this.localData.unit_type;
    if (
      "RatedUnit" in unitType &&
      unitType.RatedUnit.summary_function === StateSummaryFunction.Average
    ) {
      this.validationErrors.set("unit_type", getCopy("average-not-implemented"));
    }

    if (this.validationErrors.size > 0) {
      this.requestUpdate();
      return;
    }

    // Dispatch save event
    this.dispatchEvent(
      new CustomEvent("save-unit", {
        detail: { unit: this.localData },
        bubbles: true,
        composed: true,
      })
    );

    this.handleClose();
  }

  private updateField(field: keyof UnitConfigModalData, value: any) {
    this.localData = { ...this.localData, [field]: value };
    this.validationErrors.delete(field);
    this.requestUpdate();
  }

  private handleTypeChange(e: CustomEvent) {
    const typeName = e.detail.typeName as UnytTypeName;
    // Create default properties for the selected type
    let defaultProperties: any;
    switch (typeName) {
      case "MonetaryUnit":
        defaultProperties = { precision: 6, is_external: false };
        break;
      case "MeasurementUnit":
        defaultProperties = { precision: 6 };
        break;
      case "RatedUnit":
        defaultProperties = { range: null, summary_function: "Balance" };
        break;
      case "NameableUnit":
        defaultProperties = { dictionary: {}, carry_forward: true, expiration_duration: undefined };
        break;
    }
    const newUnitType = createUnytType(typeName, defaultProperties);
    this.updateField("unit_type", newUnitType);
  }

  private handlePropertiesChange(e: CustomEvent) {
    const properties = e.detail.properties;
    const typeName = getUnytTypeName(this.localData.unit_type);
    const updatedUnitType = createUnytType(typeName, properties);
    this.updateField("unit_type", updatedUnitType);
  }

  private formatPropertiesForDisplay(typeName: UnytTypeName, properties: any): string {
    switch (typeName) {
      case "MonetaryUnit":
        return `Precision: ${properties.precision}, External: ${properties.is_external ? "Yes" : "No"}`;
      case "MeasurementUnit":
        return `Precision: ${properties.precision}`;
      case "RatedUnit":
        const range = properties.range
          ? `${properties.range[0]} - ${properties.range[1]}`
          : "No range";
        return `Range: ${range}, Summary Function: ${properties.summary_function}`;
      case "NameableUnit": {
        const dict = properties.dictionary || {};
        const dictEntries = Object.entries(dict)
          .map(([k, v]) => {
            const entry = typeof v === "string" ? { name: v } : v;
            const name = (entry as any)?.name ?? "";
            const badge = (entry as any)?.badge ? ` (badge)` : "";
            return `${k}: ${name}${badge}`;
          })
          .join(", ");
        const carry_forward = properties.carry_forward !== false ? "Yes" : "No";
        const expiration =
          properties.expiration_duration != null
            ? `, Expiration: ${properties.expiration_duration}`
            : "";
        return `Dictionary: ${dictEntries || "Empty"}, Carry Forward: ${carry_forward}, Expiration: ${expiration}`;
      }
      default:
        return JSON.stringify(properties, null, 2);
    }
  }

  override render() {
    const typeName = getUnytTypeName(this.localData.unit_type);
    const properties = getUnytTypeProperties(this.localData.unit_type);

    return html`
      <sl-dialog
        class="admin-edit-modal unit-config-modal"
        .open=${this.open}
        @sl-request-close=${this.handleClose}
        label=${this.mode === "add" ? getCopy("add-unit") : getCopy("edit-unit")}
      >
        <div class="modal-content">
          <div class="form-section">
            <h4>${getCopy("basic-information")}</h4>
            <div class="form-row">
              <div class="form-group">
                <label>
                  ${getCopy("symbol")}
                  <span class="required">*</span>
                </label>
                <sl-input
                  .value=${this.localData.unit_symbol}
                  @sl-input=${(e: CustomEvent) =>
                    this.updateField("unit_symbol", (e.target as any).value)}
                  placeholder=${getCopy("symbol-placeholder")}
                  class=${this.validationErrors.has("symbol") ? "error" : ""}
                ></sl-input>
                ${this.validationErrors.has("symbol")
                  ? html`<div class="error-message">${this.validationErrors.get("symbol")}</div>`
                  : ""}
              </div>

              <div class="form-group">
                <label>
                  ${getCopy("name")}
                  <span class="required">*</span>
                </label>
                <sl-input
                  .value=${this.localData.unit_name}
                  @sl-input=${(e: CustomEvent) =>
                    this.updateField("unit_name", (e.target as any).value)}
                  placeholder=${getCopy("name-placeholder")}
                  class=${this.validationErrors.has("name") ? "error" : ""}
                ></sl-input>
                ${this.validationErrors.has("name")
                  ? html`<div class="error-message">${this.validationErrors.get("name")}</div>`
                  : ""}
              </div>
            </div>

            <div class="form-row">
              <div class="form-group">
                <label>${getCopy("description")}</label>
                <sl-input
                  .value=${this.localData.unit_description}
                  @sl-input=${(e: CustomEvent) =>
                    this.updateField("unit_description", (e.target as any).value)}
                  placeholder=${getCopy("description-placeholder")}
                ></sl-input>
              </div>

              <div class="form-group">
                <label>${getCopy("color")}</label>
                <div class="color-picker-wrapper">
                  <button
                    type="button"
                    class="color-preview"
                    style="background-color: ${this.localData.unit_color};"
                    @click=${() => {
                      const input = this.shadowRoot?.querySelector(
                        "#color-input"
                      ) as HTMLInputElement;
                      input?.click();
                    }}
                  >
                    <sl-icon library="material" name="palette"></sl-icon>
                  </button>
                  <input
                    type="color"
                    id="color-input"
                    .value=${this.localData.unit_color}
                    @change=${(e: any) => this.updateField("unit_color", e.target.value)}
                    class="color-input-hidden"
                  />
                  <span class="color-value">${this.localData.unit_color}</span>
                </div>
              </div>
            </div>
          </div>

          <div class="form-section">
            <h4>${getCopy("unit-type-configuration")}</h4>
            ${this.typeEditable
              ? html`
                  <select-unit-type
                    .selectedType=${typeName}
                    @type-selected=${this.handleTypeChange}
                    size="medium"
                  ></select-unit-type>
                  <unit-type-properties
                    .unitTypeName=${typeName}
                    .properties=${properties}
                    @properties-changed=${this.handlePropertiesChange}
                    size="medium"
                  ></unit-type-properties>
                `
              : html`
                  <div class="read-only-type-info">
                    <div class="type-display">
                      <label>${getCopy("unit-type")}</label>
                      <div class="type-value">
                        <span class="type-badge">${getUnitTypeCopy(typeName)}</span>
                      </div>
                    </div>
                    <div class="properties-display">
                      <label>${getCopy("properties")}</label>
                      <div class="properties-value">
                        ${this.formatPropertiesForDisplay(typeName, properties)}
                      </div>
                    </div>
                  </div>
                `}
            ${this.validationErrors.has("unit_type")
              ? html`<div class="error-message">${this.validationErrors.get("unit_type")}</div>`
              : ""}
          </div>
        </div>

        <div slot="footer" class="modal-footer">
          <sl-button variant="neutral" @click=${this.handleClose}>${getCopy("cancel")}</sl-button>
          <sl-button variant="primary" @click=${this.handleSave}>
            ${this.mode === "add" ? getCopy("add") : getCopy("save")}
          </sl-button>
        </div>
      </sl-dialog>
    `;
  }

  static override styles = [
    sharedStyles,
    customStyles,
    adminEditModalStyles,
    css`
      :host {
        display: block;
      }

      sl-dialog.unit-config-modal {
        --sl-dialog-width: min(700px, 90vw);
      }

      sl-dialog.unit-config-modal::part(panel) {
        min-width: 700px;
        max-width: 90vw;
        max-height: 90vh;
      }

      sl-dialog.unit-config-modal::part(header) {
        border-bottom: 1px solid var(--sl-color-neutral-600);
      }

      sl-dialog.unit-config-modal::part(header-actions) {
        color: var(--sl-color-neutral-0);
      }

      sl-dialog.unit-config-modal::part(close-button) {
        color: var(--sl-color-neutral-0);
      }

      sl-dialog.unit-config-modal::part(close-button):hover {
        color: var(--sl-color-neutral-300);
      }

      sl-dialog.unit-config-modal::part(body) {
        padding: 2rem;
        overflow-y: auto;
        max-height: calc(90vh - 150px);
      }

      sl-dialog.unit-config-modal::part(footer) {
        border-top: 1px solid var(--sl-color-neutral-600);
      }

      .modal-content {
        display: flex;
        flex-direction: column;
        gap: 32px;
      }

      .form-section {
        display: flex;
        flex-direction: column;
        gap: 18px;
        padding: 16px;
        background: var(--sl-color-neutral-700);
        border-radius: 8px;
        border: 1px solid var(--sl-color-neutral-600);
      }

      .form-section h4 {
        margin: 0;
        font-size: 20px;
        font-weight: 500;
        color: var(--sl-color-neutral-0);
        padding-bottom: 0;
        border-bottom: none;
      }

      .form-row {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 1rem;
      }

      .form-group {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        min-width: 0;
      }

      .form-group sl-input {
        width: 100%;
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

      .error-message {
        font-size: 0.75rem;
        color: var(--sl-color-danger-400);
        margin-top: -0.25rem;
      }

      sl-dialog.admin-edit-modal .modal-content sl-input::part(input),
      sl-dialog.admin-edit-modal .modal-content sl-textarea::part(textarea) {
        user-select: text !important;
        -webkit-user-select: text !important;
        cursor: text !important;
        font-size: 16px !important;
        padding: 10px !important;
      }

      sl-dialog.admin-edit-modal .modal-content sl-input.error::part(base) {
        border-color: var(--sl-color-danger-600);
      }

      .color-picker-wrapper {
        display: flex;
        align-items: center;
        gap: 0.75rem;
      }

      .color-preview {
        width: 3rem;
        height: 2.5rem;
        border: 2px solid var(--sl-color-neutral-300);
        border-radius: var(--sl-border-radius-medium);
        cursor: pointer;
        transition: all 0.2s ease;
        display: flex;
        align-items: center;
        justify-content: center;
        color: white;
        text-shadow: 0 0 2px rgba(0, 0, 0, 0.5);
      }

      .color-preview:hover {
        border-color: var(--sl-color-primary-600);
        transform: scale(1.05);
      }

      .color-input-hidden {
        position: absolute;
        opacity: 0;
        pointer-events: none;
      }

      .color-value {
        font-family: monospace;
        font-size: 0.875rem;
        color: var(--sl-color-neutral-200);
        background: var(--sl-color-neutral-900);
        padding: 0.25rem 0.5rem;
        border-radius: var(--sl-border-radius-small);
      }

      .read-only-type-info {
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }

      .type-display,
      .properties-display {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }

      .type-display label,
      .properties-display label {
        font-size: 0.875rem;
        font-weight: 500;
        color: var(--sl-color-neutral-0);
      }

      .type-value {
        display: flex;
        align-items: center;
      }

      .type-badge {
        display: inline-block;
        padding: 0.5rem 1rem;
        background: var(--unyt-primary-badge-bg);
        border: 1px solid var(--sl-color-primary-600);
        color: white;
        border-radius: var(--sl-border-radius-small);
        font-size: 0.875rem;
        font-weight: 500;
      }

      .properties-value {
        font-size: 0.875rem;
        color: var(--sl-color-neutral-200);
        background: var(--sl-color-neutral-900);
        padding: 0.75rem;
        border-radius: var(--sl-border-radius-small);
        border: 1px solid var(--sl-color-neutral-700);
        font-family: monospace;
        white-space: pre-wrap;
        word-break: break-word;
      }

      .modal-footer {
        display: flex;
        justify-content: flex-end;
        gap: 0.75rem;
      }

      @media (max-width: 768px) {
        sl-dialog.unit-config-modal::part(panel) {
          min-width: 95vw;
        }

        .form-row {
          grid-template-columns: 1fr;
        }
      }
    `,
  ];
}
