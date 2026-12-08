import { css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { customStyles } from "../../styles/custom-css";
import "../identicon/identicon-component";
import type { UnitDetail } from "../../types/lane";
import { getUnytTypeName } from "../../types/lane";
import type { LedgerStatus } from "../../types/transactions";
import type { ConversionSheetExt } from "../../types/conversion";
import { LiveLitElement } from "../../services/client/signal-store/store";
import { AsyncResult } from "@tnesh-stack/signals";
import { connectionService } from "../../services";
import { getCopy } from "../../copy/copy";
import {
  convertFromSheetReference,
  requestFallbackRateForSheet,
} from "../../constants/fiat-currencies";
import { getCachedFxRate, referenceUnitCode } from "../../services/fx-rates-service";
import { formatNumber, addDecimalStrings } from "../../utils/formatters";

@customElement("select-unit")
export class SelectUnit extends LiveLitElement {
  @property({ type: Object }) selectedUnit: UnitDetail | null = null;
  @property({ type: Boolean }) disabled: boolean = false;
  @property({ type: String }) size: "small" | "medium" | "large" = "medium";
  @property({ type: Boolean }) filterOutMeasurementUnits: boolean = false;
  /** A link filled the form, so only the sheet's rates value it in another currency, and the rate
   * API is never asked. */
  @property({ type: Boolean }) fromLink: boolean = false;
  @state() private _isConnected: boolean = false;
  @property({ type: Array }) excludeUnitIndexes: number[] = [];
  @state() private _dialogOpen: boolean = false;

  static override styles = [
    sharedStyles,
    css`
      :host {
        display: inline-block;
        min-width: 6rem;
      }

      .trigger-button {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        width: 100%;
        padding: 0 var(--sl-spacing-small);
        height: var(--sl-input-height-medium);
        border: none;
        border-radius: var(--sl-border-radius-medium);
        background: var(--unyt-input-bg, var(--sl-color-neutral-0));
        cursor: pointer;
        font-family: var(--sl-font-sans);
        font-size: var(--sl-font-size-medium);
        color: var(--sl-color-neutral-700);
        transition: border-color 0.15s ease;
      }

      :host([size="small"]) .trigger-button {
        height: var(--sl-input-height-small);
        font-size: var(--sl-font-size-small);
        padding: 0 var(--sl-spacing-x-small);
      }

      .trigger-button:hover:not(.disabled) {
        border-color: var(--sl-color-primary-500);
      }

      .trigger-button.disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      .trigger-label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .trigger-placeholder {
        color: var(--sl-color-neutral-400);
        font-weight: var(--sl-font-weight-light);
      }

      .trigger-caret {
        flex-shrink: 0;
        font-size: 1rem;
        color: var(--sl-color-neutral-500);
      }

      sl-dialog::part(panel) {
        max-width: 420px;
        border-radius: 16px;
      }

      sl-dialog::part(body) {
        padding: 0;
      }

      sl-dialog::part(header) {
        padding: 0;
      }

      sl-dialog::part(header-actions) {
        padding: 0;
      }

      .token-list {
        list-style: none;
        margin: 0;
        padding: 0 0 0.5rem;
        max-height: 400px;
        overflow-y: auto;
      }

      .token-row {
        display: flex;
        align-items: center;
        gap: 0.875rem;
        padding: 0.75rem 1.5rem;
        cursor: pointer;
        transition: background 0.1s ease;
      }

      .token-row:hover {
        background: var(--sl-color-neutral-200);
        border-radius: 8px;
      }

      .token-row.selected {
        background: var(--sl-color-primary-50);
      }

      .token-icon {
        flex-shrink: 0;
        width: 40px;
        height: 40px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        font-weight: 700;
        font-size: 0.875rem;
        color: #fff;
      }

      .token-info {
        display: flex;
        flex-direction: column;
        min-width: 0;
        flex: 1;
      }

      .token-name {
        font-weight: 600;
        font-size: 0.9375rem;
        color: var(--sl-color-neutral-900);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .token-shortcode {
        font-size: 0.8125rem;
        color: var(--sl-color-neutral-500);
        display: flex;
        align-items: center;
        gap: 0.375rem;
      }

      .token-balance {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        flex-shrink: 0;
        text-align: right;
      }

      .balance-amount {
        font-weight: 600;
        font-size: 0.9375rem;
        color: var(--sl-color-neutral-900);
        white-space: nowrap;
      }

      .balance-fiat {
        font-size: 0.8125rem;
        color: var(--sl-color-neutral-500);
        white-space: nowrap;
      }

      .empty-message {
        padding: 2rem 1.5rem;
        text-align: center;
        color: var(--sl-color-neutral-500);
      }
    `,
    customStyles,
  ];

  override async connectedCallback() {
    super.connectedCallback();
    this._isConnected = true;
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._isConnected = false;
  }

  private get units(): UnitDetail[] {
    const result = this._isConnected ? connectionService.unytStore?.globalUnits.get() : undefined;
    return result?.status === "completed" ? (result.value as UnitDetail[]) : [];
  }

  private get displayUnits(): UnitDetail[] {
    let units = this.units;

    if (this.filterOutMeasurementUnits) {
      units = units.filter(unit => getUnytTypeName(unit.unit_type) !== "MeasurementUnit");
    }

    if (!this.excludeUnitIndexes.length) return units;
    const excluded = new Set(this.excludeUnitIndexes);
    return units.filter(unit => !excluded.has(unit.index));
  }

  private get ledgerStatus(): LedgerStatus | null {
    const result = this._isConnected ? connectionService.unytStore?.ledger.get() : undefined;
    if (result?.status === "completed") {
      const arr = result.value as LedgerStatus[];
      return arr[0] || null;
    }
    return null;
  }

  private get conversionSheet(): ConversionSheetExt | null {
    const result = this._isConnected
      ? connectionService.unytStore?.latestConversionSheet.get()
      : undefined;
    if (result?.status !== "completed" || !Array.isArray(result.value) || result.value.length === 0)
      return null;
    return result.value[0] as ConversionSheetExt;
  }

  private get userRefCode(): string {
    const result = this._isConnected ? connectionService.unytStore?.agentSettings.get() : undefined;
    if (result?.status !== "completed" || !Array.isArray(result.value) || result.value.length === 0)
      return "USD";
    const settings = result.value[0] as { referenceCurrency?: string };
    return (settings?.referenceCurrency ?? "USD").trim().toUpperCase();
  }

  private get sheetRefCode(): string {
    return referenceUnitCode(this.conversionSheet?.entry?.reference_unit);
  }

  private getBalance(unitIndex: number): string {
    const ledger = this.ledgerStatus;
    if (!ledger) return "0";
    return addDecimalStrings(
      ledger.balance[unitIndex.toString()] || "0",
      ledger.proposed_balance?.[unitIndex.toString()] || "0"
    );
  }

  private getUnitPrice(unitIndex: number): number | null {
    const sheet = this.conversionSheet;
    if (!sheet?.entry?.data) return null;
    const data = sheet.entry.data[String(unitIndex)];
    if (!data) return null;
    const price = Number.parseFloat(data.current_price);
    return Number.isFinite(price) ? price : null;
  }

  private convertToFiat(value: number): number | null {
    const sheet = this.conversionSheet;
    const userRef = this.userRefCode;
    const sheetConverted = convertFromSheetReference(value, sheet, userRef);
    if (sheetConverted != null) return sheetConverted;
    if (this.fromLink) return null;
    const fallbackRate = getCachedFxRate(this.sheetRefCode, userRef);
    if (fallbackRate != null) return value * fallbackRate;
    return null;
  }

  private selectUnit(unit: UnitDetail) {
    this.selectedUnit = unit;
    this._dialogOpen = false;
    this.dispatchEvent(
      new CustomEvent("unit-selected", {
        detail: { unit },
        bubbles: false,
        composed: true,
      })
    );
  }

  private formatBalance(raw: string): string {
    const num = parseFloat(raw);
    if (isNaN(num)) return "0";
    return formatNumber(num);
  }

  private formatFiat(value: number): string {
    return formatNumber(value, 2);
  }

  override render() {
    const units = this.displayUnits;
    if (!this.fromLink) {
      requestFallbackRateForSheet(this.conversionSheet, this.userRefCode, () =>
        this.requestUpdate()
      );
    }

    const triggerLabel = this.selectedUnit ? this.selectedUnit.unit_symbol : null;

    return html`
      <div
        class="trigger-button ${this.disabled ? "disabled" : ""}"
        @click=${() => {
          if (!this.disabled) this._dialogOpen = true;
        }}
        role="button"
        tabindex="0"
        @keydown=${(e: KeyboardEvent) => {
          if (!this.disabled && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            this._dialogOpen = true;
          }
        }}
      >
        <span class="trigger-label ${!triggerLabel ? "trigger-placeholder" : ""}">
          ${triggerLabel || "Select"}
        </span>
        <sl-icon class="trigger-caret" library="system" name="chevron-down"></sl-icon>
      </div>

      <sl-dialog
        ?open=${this._dialogOpen}
        label=${getCopy("select-unit")}
        @sl-hide=${(e: Event) => {
          e.stopPropagation();
          this._dialogOpen = false;
        }}
        @sl-request-close=${(e: CustomEvent) => {
          e.stopPropagation();
        }}
      >
        ${units.length === 0
          ? html`<div class="empty-message">No units available</div>`
          : html`
              <ul class="token-list">
                ${units.map(unit => this.renderTokenRow(unit))}
              </ul>
            `}
      </sl-dialog>
    `;
  }

  private renderTokenRow(unit: UnitDetail) {
    const isSelected = this.selectedUnit?.index === unit.index;
    const balance = this.getBalance(unit.index);
    const unitPrice = this.getUnitPrice(unit.index);
    const balNum = parseFloat(balance);

    let fiatTotal: number | null = null;
    let fiatPrice: string | null = null;
    const userRef = this.userRefCode;

    if (unitPrice != null) {
      const priceInFiat = this.convertToFiat(unitPrice);
      if (priceInFiat != null) {
        fiatPrice = `$${this.formatFiat(priceInFiat)}`;
      }
      if (!isNaN(balNum) && balNum !== 0) {
        const totalInSheet = balNum * unitPrice;
        fiatTotal = this.convertToFiat(totalInSheet);
      }
    }

    const bgColor = unit.unit_color || "#6366f1";

    return html`
      <li class="token-row ${isSelected ? "selected" : ""}" @click=${() => this.selectUnit(unit)}>
        <div class="token-icon" style="background-color: ${bgColor}">
          ${unit.unit_symbol?.charAt(0)?.toUpperCase() || "?"}
        </div>
        <div class="token-info">
          <span class="token-name">${unit.unit_name || unit.unit_symbol}</span>
          <span class="token-shortcode">
            ${unit.unit_symbol}${fiatPrice != null ? html` &bull; ${fiatPrice}` : nothing}
          </span>
        </div>
        <div class="token-balance">
          <span class="balance-amount">${this.formatBalance(balance)} ${unit.unit_symbol}</span>
          ${fiatTotal != null
            ? html`<span class="balance-fiat">${userRef} ${this.formatFiat(fiatTotal)}</span>`
            : nothing}
        </div>
      </li>
    `;
  }
}
