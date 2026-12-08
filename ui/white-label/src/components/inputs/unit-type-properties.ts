import { LitElement, css, html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { customStyles } from "../../styles/custom-css";
import {
  UnytTypeName,
  MonetaryUnitProperties,
  MeasurementUnitProperties,
  RatedUnitProperties,
  NameableUnitProperties,
  StateSummaryFunction,
} from "../../types/lane";
import { getCopy } from "../../copy/copy";
import "./nameable-unit-dictionary-editor";

type UnitTypeProperties =
  | MonetaryUnitProperties
  | MeasurementUnitProperties
  | RatedUnitProperties
  | NameableUnitProperties;

@customElement("unit-type-properties")
export class UnitTypePropertiesComponent extends LitElement {
  @property({ type: String }) unitTypeName!: UnytTypeName;
  @property({ type: Object }) properties!: UnitTypeProperties;
  @property({ type: Boolean }) disabled: boolean = false;
  @property({ type: String }) size: "small" | "medium" | "large" = "medium";

  private handlePrecisionChange(e: CustomEvent) {
    const value = parseInt((e.target as HTMLInputElement).value);
    const clampedValue = Math.max(0, Math.min(6, value)); // Clamp to 0-6

    const updatedProperties = { ...this.properties, precision: clampedValue };
    this.dispatchPropertiesChange(updatedProperties);
  }

  private handleExternalChange(e: CustomEvent) {
    const checked = (e.target as HTMLInputElement).checked;
    const updatedProperties = { ...this.properties, is_external: checked };
    this.dispatchPropertiesChange(updatedProperties);
  }

  private handleRangeMinChange(e: CustomEvent) {
    const value = parseFloat((e.target as HTMLInputElement).value);
    const props = this.properties as RatedUnitProperties;
    const currentRange = props.range || [0, 100];
    const updatedProperties = { ...props, range: [value, currentRange[1]] as [number, number] };
    this.dispatchPropertiesChange(updatedProperties);
  }

  private handleRangeMaxChange(e: CustomEvent) {
    const value = parseFloat((e.target as HTMLInputElement).value);
    const props = this.properties as RatedUnitProperties;
    const currentRange = props.range || [0, 100];
    const updatedProperties = { ...props, range: [currentRange[0], value] as [number, number] };
    this.dispatchPropertiesChange(updatedProperties);
  }

  private handleRangeClear() {
    const props = this.properties as RatedUnitProperties;
    const { range, ...rest } = props;
    this.dispatchPropertiesChange(rest as RatedUnitProperties);
  }

  private handleSummaryFunctionChange(e: CustomEvent) {
    const value = (e.target as HTMLSelectElement).value as StateSummaryFunction;
    const updatedProperties = { ...this.properties, summary_function: value };
    this.dispatchPropertiesChange(updatedProperties);
  }

  private handleDictionaryChange(e: CustomEvent) {
    const dictionary = e.detail.dictionary;
    const props = this.properties as NameableUnitProperties;
    const updatedProperties = { ...props, dictionary };
    this.dispatchPropertiesChange(updatedProperties);
  }

  private handleTransferableChange(e: CustomEvent) {
    const checked = (e.target as HTMLInputElement).checked;
    const props = this.properties as NameableUnitProperties;
    this.dispatchPropertiesChange({ ...props, carry_forward: checked });
  }

  private handleExpirationDurationChange(e: CustomEvent) {
    const raw = (e.target as HTMLInputElement).value;
    const value = raw === "" ? undefined : parseInt(raw, 10);
    const props = this.properties as NameableUnitProperties;
    const expiration_duration = value !== undefined && !isNaN(value) ? value : undefined;
    const updated: NameableUnitProperties = {
      dictionary: props.dictionary ?? {},
      carry_forward: props.carry_forward !== false,
    };
    if (expiration_duration !== undefined) {
      updated.expiration_duration = expiration_duration;
    }
    this.dispatchPropertiesChange(updated);
  }

  private dispatchPropertiesChange(properties: UnitTypeProperties) {
    this.properties = properties;
    this.dispatchEvent(
      new CustomEvent("properties-changed", {
        detail: { properties },
        bubbles: true,
        composed: true,
      })
    );
  }

  private renderMonetaryUnitProperties() {
    const props = this.properties as MonetaryUnitProperties;
    return html`
      <div class="properties-section">
        <div class="form-group">
          <label for="precision">
            ${getCopy("precision")}
            <span class="help-text">(0-6 decimal places)</span>
          </label>
          <sl-input
            id="precision"
            type="number"
            min="0"
            max="6"
            .value=${props.precision?.toString() || "6"}
            @sl-input=${this.handlePrecisionChange}
            ?disabled=${this.disabled}
            size=${this.size}
          ></sl-input>
        </div>

        <div class="form-group">
          <sl-switch
            .checked=${props.is_external || false}
            @sl-change=${this.handleExternalChange}
            ?disabled=${this.disabled}
          >
            ${getCopy("is-external")}
          </sl-switch>
          <div class="help-text">${getCopy("is-external-description")}</div>
        </div>
      </div>
    `;
  }

  private renderMeasurementUnitProperties() {
    const props = this.properties as MeasurementUnitProperties;
    return html`
      <div class="properties-section">
        <div class="form-group">
          <label for="precision">
            ${getCopy("precision")}
            <span class="help-text">(0-6 decimal places)</span>
          </label>
          <sl-input
            id="precision"
            type="number"
            min="0"
            max="6"
            .value=${props.precision?.toString() || "6"}
            @sl-input=${this.handlePrecisionChange}
            ?disabled=${this.disabled}
            size=${this.size}
          ></sl-input>
        </div>
      </div>
    `;
  }

  private renderRatedUnitProperties() {
    const props = this.properties as RatedUnitProperties;
    const hasRange = props.range !== undefined;

    return html`
      <div class="properties-section">
        <div class="form-group">
          <div class="label-with-action">
            <label>${getCopy("range-optional")}</label>
            ${hasRange
              ? html`<sl-button size="small" variant="text" @click=${this.handleRangeClear}>
                  ${getCopy("clear")}
                </sl-button>`
              : ""}
          </div>
          <div class="range-inputs">
            <sl-input
              type="number"
              placeholder=${getCopy("min")}
              .value=${props.range?.[0]?.toString() || ""}
              @sl-input=${this.handleRangeMinChange}
              ?disabled=${this.disabled}
              size=${this.size}
            ></sl-input>
            <span class="range-separator">to</span>
            <sl-input
              type="number"
              placeholder=${getCopy("max")}
              .value=${props.range?.[1]?.toString() || ""}
              @sl-input=${this.handleRangeMaxChange}
              ?disabled=${this.disabled}
              size=${this.size}
            ></sl-input>
          </div>
          <div class="help-text">${getCopy("rated_unit-range-description")}</div>
        </div>

        <div class="form-group">
          <label for="summary-function">
            ${getCopy("summary-function")}
            <span class="required">*</span>
          </label>
          <sl-select
            id="summary-function"
            .value=${props.summary_function || StateSummaryFunction.Balance}
            @sl-change=${this.handleSummaryFunctionChange}
            ?disabled=${this.disabled}
            size=${this.size}
            hoist
          >
            <sl-option value=${StateSummaryFunction.Balance}>
              ${getCopy("balance-summary")}
            </sl-option>
            <sl-option value=${StateSummaryFunction.Average} disabled>
              ${getCopy("average-summary")} (${getCopy("coming-soon")})
            </sl-option>
            <sl-option value=${StateSummaryFunction.List}> ${getCopy("list-summary")} </sl-option>
            <sl-option value=${StateSummaryFunction.Links}> ${getCopy("links-summary")} </sl-option>
            <sl-option value=${StateSummaryFunction.Verbose}>
              ${getCopy("verbose-summary")}
            </sl-option>
          </sl-select>
        </div>

        <div class="info-note">
          <sl-icon library="material" name="info"></sl-icon>
          ${getCopy("rated_unit-precision-note")}
        </div>
      </div>
    `;
  }

  private renderNameableUnitProperties() {
    const props = this.properties as NameableUnitProperties;
    const dictionary = props.dictionary ?? {};
    return html`
      <div class="properties-section">
        <nameable-unit-dictionary-editor
          .dictionary=${dictionary}
          ?disabled=${this.disabled}
          @dictionary-changed=${this.handleDictionaryChange}
        ></nameable-unit-dictionary-editor>

        <div class="form-group">
          <sl-switch
            .checked=${props.carry_forward !== false}
            @sl-change=${this.handleTransferableChange}
            ?disabled=${this.disabled}
          >
            ${getCopy("carry_forward")}
          </sl-switch>
          <div class="help-text">${getCopy("carry_forward-description")}</div>
        </div>

        <div class="form-group">
          <label for="expiration-duration">${getCopy("expiration-duration")}</label>
          <sl-input
            id="expiration-duration"
            type="number"
            min="0"
            placeholder=${getCopy("expiration-duration-placeholder")}
            .value=${props.expiration_duration != null ? String(props.expiration_duration) : ""}
            @sl-input=${this.handleExpirationDurationChange}
            ?disabled=${this.disabled}
            size=${this.size}
          ></sl-input>
          <div class="help-text">${getCopy("expiration-duration-description")}</div>
        </div>

        <div class="info-note">
          <sl-icon library="material" name="info"></sl-icon>
          ${getCopy("nameable_unit-precision-note")}
        </div>
      </div>
    `;
  }

  override render() {
    let content;
    switch (this.unitTypeName) {
      case "MonetaryUnit":
        content = this.renderMonetaryUnitProperties();
        break;
      case "MeasurementUnit":
        content = this.renderMeasurementUnitProperties();
        break;
      case "RatedUnit":
        content = this.renderRatedUnitProperties();
        break;
      case "NameableUnit":
        content = this.renderNameableUnitProperties();
        break;
      default:
        content = html`<div>${getCopy("unknown-unit-type")}</div>`;
    }

    return html`
      <div class="unit-type-properties">
        <h4 class="properties-title">${getCopy("properties")}</h4>
        ${content}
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

      .unit-type-properties {
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }

      .properties-title {
        font-size: 1rem;
        font-weight: 500;
        color: var(--sl-color-neutral-0);
        margin: 0;
      }

      .properties-section {
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }

      .form-group {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }

      label {
        font-size: 0.875rem;
        font-weight: 500;
        color: var(--sl-color-neutral-0);
      }

      .label-with-action {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }

      .required {
        color: var(--sl-color-danger-400);
        margin-left: 0.25rem;
      }

      .help-text {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-300);
        font-style: italic;
      }

      .range-inputs {
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }

      .range-inputs sl-input {
        flex: 1;
      }

      .range-separator {
        color: var(--sl-color-neutral-300);
        font-size: 0.875rem;
      }

      .info-note {
        display: flex;
        align-items: flex-start;
        gap: 0.5rem;
        padding: 0.75rem;
        background: var(--sl-color-neutral-800);
        border: 1px solid var(--sl-color-neutral-600);
        border-radius: var(--sl-border-radius-medium);
        font-size: 0.875rem;
        color: var(--sl-color-neutral-200);
      }

      .info-note sl-icon {
        color: var(--sl-color-primary-400);
        flex-shrink: 0;
        margin-top: 0.125rem;
      }

      sl-switch {
        --sl-spacing-small: 0.5rem;
      }
    `,
  ];
}
