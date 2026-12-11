import { AsyncResult } from "@tnesh-stack/signals";
import { css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { fillCopy, getCopy } from "../../copy/copy";
import { getLocale } from "../../copy/locale-store";
import { connectionService } from "../../services";
import { LiveLitElement } from "../../services/client/signal-store/store";
import { customStyles } from "../../styles/custom-css";
import { sharedStyles } from "../../styles/global-css";
import {
  convertFromSheetReference,
  getCurrencyDisplayName,
  requestFallbackRateForSheet,
} from "../../constants/fiat-currencies";
import { getCachedFxRate, referenceUnitCode } from "../../services/fx-rates-service";
import { globalDefinitionService } from "../../services/components/global-definition-service";
import type { ConversionSheetExt } from "../../types/conversion";
import type { UnitFee } from "../../types/global";
import { chargeOn } from "../../utils/fees";
import { formatNumber, formatNumberExact } from "../../utils/formatters";
import type { UnitDetail } from "../../types/lane";
import { getUnytTypeName } from "../../types/lane";
import type { AmountUnitData } from "../../types/transactions";
import "../dropdowns/select-unit";
import "./amount-unit-input";

/** The price a link gave in place of the row's amount. */
export interface LinkPrice {
  value: string;
  currency: string;
  /** Currency per unit, exact decimal text. */
  rate: string;
  /** The sheet's timestamp, in microseconds since the Unix epoch. */
  sheetTime: number;
}

/** `price` stays only while the row keeps the amount and unit the link's price gave. */
export type AmountRow = AmountUnitData & { price?: LinkPrice };

@customElement("multi-amount-unit-input")
export class MultiAmountUnitInput extends LiveLitElement {
  @property({ type: Array }) amounts: AmountRow[] = [];
  @property({ type: String }) label: string | null = null;
  @property({ type: String }) addButtonText: string = getCopy("add-another-amount");
  @property({ type: String }) amountPlaceholder: string = "0";
  @property({ type: Boolean }) required: boolean = false;
  @property({ type: Boolean }) allowMultiple: boolean = true;
  @property({ type: Boolean }) disabled: boolean = false;
  @property({ type: Boolean }) requireBothCreditAndDebit: boolean = false;
  @property({ type: String }) visibleSections: "both" | "debit" | "credit" = "both";
  @property({ type: Boolean }) stackSections: boolean = false;
  @property({ type: Boolean }) filterOutMeasurementUnits: boolean = false;
  @property({ type: String }) inputSize: "small" | "medium" = "small";
  @property({ type: String }) min: string = "0";
  @property({ type: String }) step: string = "1";
  /** A link filled the form, so only the sheet's rates value it in another currency, and the rate
   * API is never asked. */
  @property({ type: Boolean }) fromLink: boolean = false;
  @state() private _isConected = false;
  /** Null until read, and null again if the read could not answer. */
  @state() private _unitFees: UnitFee[] | null = null;
  private get globalUnitsResult(): AsyncResult<UnitDetail[] | unknown> | undefined {
    return this._isConected ? connectionService.unytStore?.globalUnits.get() : undefined;
  }
  private get units(): UnitDetail[] {
    return this.globalUnitsResult?.status === "completed"
      ? (this.globalUnitsResult.value as UnitDetail[])
      : [];
  }
  private get selectableUnits(): UnitDetail[] {
    if (!this.filterOutMeasurementUnits) return this.units;
    return this.units.filter(unit => getUnytTypeName(unit.unit_type) !== "MeasurementUnit");
  }
  private get latestConversionSheetResult(): AsyncResult<unknown> | undefined {
    return this._isConected ? connectionService.unytStore?.latestConversionSheet.get() : undefined;
  }
  private get conversionSheet(): ConversionSheetExt | null {
    const result = this.latestConversionSheetResult;
    if (result?.status !== "completed" || !Array.isArray(result.value) || result.value.length === 0)
      return null;
    return result.value[0] as ConversionSheetExt;
  }
  private get agentSettingsResult(): AsyncResult<unknown> | undefined {
    return this._isConected ? connectionService.unytStore?.agentSettings.get() : undefined;
  }
  /** User's preferred reference currency (default USD). */
  private get userReferenceCurrency(): string {
    const result = this.agentSettingsResult;
    if (result?.status !== "completed" || !Array.isArray(result.value) || result.value.length === 0)
      return "USD";
    const settings = result.value[0] as { referenceCurrency?: string };
    return settings?.referenceCurrency ?? "USD";
  }
  private hasConversionDataForUnit(unitIndex: number | undefined): boolean {
    if (unitIndex == null || !this.conversionSheet?.entry?.data) return false;
    return this.conversionSheet.entry.data[String(unitIndex)] != null;
  }
  private getEstimatedTotalForSection(items: Array<{ item: AmountUnitData }>): {
    total: number;
    hasAnyConversion: boolean;
  } {
    const sheet = this.conversionSheet;
    if (!sheet?.entry?.data) return { total: 0, hasAnyConversion: false };
    let total = 0;
    let hasAnyConversion = false;
    for (const { item } of items) {
      if (item.unit?.index == null || !item.amount) continue;
      const data = sheet.entry.data[String(item.unit.index)];
      if (!data) continue;
      hasAnyConversion = true;
      const price = Number.parseFloat(data.current_price);
      const amount = Number.parseFloat(item.amount);
      if (!Number.isNaN(price) && !Number.isNaN(amount)) total += amount * price;
    }
    return { total, hasAnyConversion };
  }

  private getSheetReferenceCode(): string {
    return referenceUnitCode(this.conversionSheet?.entry?.reference_unit);
  }

  private getUserReferenceCode(): string {
    return this.userReferenceCurrency.trim().toUpperCase() || "USD";
  }

  override updated(changedProperties: Map<PropertyKey, unknown>) {
    super.updated(changedProperties);
    if (this.fromLink) return;
    requestFallbackRateForSheet(this.conversionSheet, this.getUserReferenceCode(), () =>
      this.requestUpdate()
    );
  }

  private convertEstimatedTotal(
    totalInSheetRef: number
  ): { value: number; source: "sheet" | "api" } | null {
    const sheet = this.conversionSheet;
    if (!sheet?.entry?.reference_unit) return null;

    const userRefCode = this.getUserReferenceCode();
    const sheetValue = convertFromSheetReference(totalInSheetRef, sheet, userRefCode);
    if (sheetValue != null) return { value: sheetValue, source: "sheet" };
    if (this.fromLink) return null;

    const fallbackRate = getCachedFxRate(this.getSheetReferenceCode(), userRefCode);
    if (fallbackRate == null) return null;
    return { value: totalInSheetRef * fallbackRate, source: "api" };
  }
  @state() private draggedIndex: number | null = null;
  @state() private _showDuplicateWarning: boolean = false;
  private _duplicateWarningTimeout: any = null;

  static override styles = [
    sharedStyles,
    customStyles,
    css`
      :host {
        display: block;
      }

      .amounts-container {
        display: flex;
        flex-direction: column;
        gap: 0.75em;
      }

      .sections-wrapper {
        display: grid;
        grid-template-columns: 1fr;
        gap: 1rem;
      }

      .sections-wrapper.both-visible {
        grid-template-columns: 1fr 1fr;
      }

      .sections-wrapper.both-visible.stack-sections {
        grid-template-columns: 1fr;
      }

      @media (max-width: 768px) {
        .sections-wrapper.both-visible {
          grid-template-columns: 1fr;
        }
      }

      .section {
        display: flex;
        flex-direction: column;
        gap: 0.5em;
        padding: 0.75em;
        border-radius: var(--sl-border-radius-medium);
        border: 1px solid var(--sl-color-neutral-200);
      }

      .section.credit {
        background-color: var(--unyt-credit-bg);
        border-color: var(--unyt-credit-border);
      }

      .section.debit {
        background-color: var(--unyt-debit-bg);
        border-color: var(--unyt-debit-border);
      }

      .section.drag-over {
        border-color: var(--sl-color-primary-500);
        border-width: 2px;
        box-shadow: 0 0 0 2px var(--sl-color-primary-100);
      }

      .section.debit.drag-over {
        border-color: var(--sl-color-danger-500);
        box-shadow: 0 0 0 2px var(--sl-color-danger-100);
      }

      .section.credit.drag-over {
        border-color: var(--sl-color-success-500);
        box-shadow: 0 0 0 2px var(--sl-color-success-100);
      }

      .section-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 0.25em;
        min-height: 1.75rem; /* Ensure consistent header height */
      }

      .section-title {
        display: flex;
        align-items: center;
        gap: 0.375em;
        font-size: 0.875rem;
        font-weight: 600;
      }

      .section-title.credit {
        color: var(--unyt-credit-text);
      }

      .section-title.debit {
        color: var(--unyt-debit-text);
      }

      .section-icon {
        font-size: 1rem;
        display: inline-block;
        vertical-align: middle;
      }

      .section-title.credit .section-icon {
        color: var(--unyt-credit-text);
      }

      .section-title.debit .section-icon {
        color: var(--unyt-debit-text);
      }

      .est-value-line {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-600);
        margin-top: 0.5em;
        padding: 0 0.5em;
      }

      .link-price-line {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-600);
        padding: 0 2.25em 0 1.75em;
      }

      .link-price-line.input-size-medium {
        padding: 0 2.5rem 0 2rem;
      }

      .unit-cell {
        display: flex;
        align-items: center;
        gap: 0.25em;
      }

      .est-asterisk {
        color: var(--sl-color-neutral-500);
        font-size: 0.875rem;
      }

      .section-items {
        display: flex;
        flex-direction: column;
        gap: 0.375em;
      }

      .section-column-headers {
        display: grid;
        grid-template-columns: 55% 45%;
        gap: 0.5em;
        padding: 0 0.5em 0.25em 0.5em;
        font-size: 0.75rem;
        font-weight: 600;
        color: var(--sl-color-neutral-600);
      }

      .section-item-wrapper {
        position: relative;
        display: grid;
        grid-template-columns: 55% 45%;
        gap: 0.5em;
        align-items: center;
        padding: 0 2.25em 0 1.75em;
        transition:
          opacity 0.2s,
          transform 0.2s;
      }

      .section-item-wrapper.dragging {
        opacity: 0.5;
      }

      .section-item-wrapper .drag-button {
        position: absolute;
        top: 50%;
        left: 0.25em;
        transform: translateY(-50%);
        z-index: 10;
        padding: 0.125em;
        width: 1.25em;
        height: 1.25em;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: grab;
        pointer-events: none;
      }

      .section-item-wrapper[draggable="true"] {
        cursor: grab;
      }

      .section-item-wrapper[draggable="true"]:active {
        cursor: grabbing;
      }

      .section-item-wrapper .drag-button sl-icon {
        font-size: 0.875rem;
        color: var(--sl-color-neutral-400);
        pointer-events: none;
      }

      .section-item-wrapper:hover .drag-button sl-icon {
        color: var(--sl-color-neutral-600);
      }

      .section-item-wrapper[draggable="false"] .drag-button {
        display: none;
      }

      .section-item-wrapper sl-input {
        --sl-input-background-color: var(--sl-color-neutral-0);
        --sl-input-border-color: var(--sl-color-neutral-300);
        width: 100%;
        min-width: 0;
      }

      .section-item-wrapper sl-input::part(base) {
        height: var(--sl-input-height-small);
      }

      .section-item-wrapper.input-size-medium {
        padding: 0.5rem 2.5rem 0.5rem 2rem;
        gap: 0.75em;
      }

      .section-item-wrapper.input-size-medium .drag-button {
        min-width: 44px;
        min-height: 44px;
        width: 44px;
        height: 44px;
      }

      .section-item-wrapper.input-size-medium .remove-button {
        min-width: 44px;
        min-height: 44px;
        width: 44px;
        height: 44px;
      }

      .section-item-wrapper.input-size-medium sl-input::part(base) {
        min-height: 44px;
      }

      .add-button.input-size-medium {
        padding: 0.5rem 0.75rem;
        min-height: 44px;
      }

      .section-item-wrapper.input-size-medium sl-input::part(base) {
        height: auto;
        min-height: 44px;
      }

      .section-item-wrapper select-unit {
        width: 100%;
        min-width: 0;
        display: block;
      }

      .section-item-wrapper select-unit sl-select {
        width: 100%;
        min-width: 0;
      }

      .section-item-wrapper select-unit sl-select::part(combobox) {
        width: 100%;
        min-width: 0;
        background-color: var(--sl-color-neutral-0);
        border-color: var(--sl-color-neutral-300);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .section-item-wrapper.input-size-medium select-unit sl-select::part(combobox) {
        min-height: 44px;
      }

      .section-item-wrapper select-unit sl-select::part(display-input) {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 0.875rem;
      }

      .section-item-wrapper .remove-button {
        position: absolute;
        top: 50%;
        right: 0.5em;
        transform: translateY(-50%);
        z-index: 10;
        padding: 0.125em;
        min-width: auto;
        width: 1.25em;
        height: 1.25em;
        display: flex;
        align-items: center;
        justify-content: center;
        background: transparent;
        border: none;
      }

      .section-item-wrapper .remove-button sl-icon {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-500);
      }

      .section-item-wrapper .remove-button:hover sl-icon {
        color: var(--sl-color-neutral-700);
      }

      .add-button {
        width: fit-content;
        margin-top: 0.25em;
        font-size: 0.875rem;
      }

      .move-button {
        display: none;
        align-self: flex-end;
      }

      @media (pointer: coarse) {
        .section-item-wrapper .drag-button {
          display: none;
        }

        .section-item-wrapper,
        .section-item-wrapper.input-size-medium {
          padding-left: 0.5rem;
          padding-right: 2.75rem;
        }

        .section-item-wrapper:not(:has(.remove-button)) {
          padding-right: 0.5rem;
        }

        .section-item-wrapper .remove-button,
        .section-item-wrapper.input-size-medium .remove-button {
          right: 0;
          width: 2.75rem;
          height: 2.75rem;
        }

        .move-button {
          display: block;
        }

        .move-button::part(base) {
          min-height: 44px;
          line-height: 44px;
        }
      }

      @media (max-width: 425px) {
        .section-column-headers,
        .section-item-wrapper {
          grid-template-columns: minmax(0, 1fr) 5.25rem;
        }
      }

      .duplicate-warning {
        font-size: 0.875rem;
        color: var(--sl-color-warning-900);
        background-color: var(--sl-color-warning-50);
        border: 1px solid var(--sl-color-warning-200);
        padding: 0.75rem 1rem;
        border-radius: var(--sl-border-radius-medium);
        margin-bottom: 1rem;
        display: flex;
        align-items: center;
        gap: 0.5rem;
        box-shadow: var(--sl-shadow-x-small);
      }
    `,
  ];

  override async connectedCallback() {
    super.connectedCallback();
    this._isConected = true;
    void this.loadUnitFees();
    // await this.loadUnits();
    // console.debug("Connected callback", this.amounts);
    if (this.amounts.length === 0) {
      // Initialize amounts if empty on first connect
      this.initializeAmounts();
    }
  }

  /** Served from the global-definition cache, which the service invalidates when
   * the definition is written. Only a definition stating an empty list charges
   * nothing: a shape this cannot read is unknown, which is not the same answer. */
  private async loadUnitFees(): Promise<void> {
    try {
      const globalDef = await globalDefinitionService.getCurrentGlobalDefinition();
      const unitFees = globalDef?.system_rave_agreements?.compute_transaction_fee?.unit_fees;
      if (!Array.isArray(unitFees)) {
        console.error("The global definition states no readable unit fees:", globalDef);
        this._unitFees = null;
        return;
      }
      this._unitFees = unitFees;
    } catch (error) {
      console.error("Could not read the transaction fees to estimate with:", error);
      this._unitFees = null;
    }
  }

  /** Priced for the agent using the app, so on a form where one agent allocates on
   * another's behalf the exemption applied is the viewer's. */
  private debitFeeEstimates(
    items: Array<{ item: AmountUnitData }>
  ): Array<{ charged: string; symbol: string }> {
    if (this._unitFees === null) return [];
    const lines: Array<{ charged: string; symbol: string }> = [];
    for (const { item } of items) {
      const unitIndex = item.unit?.index;
      if (unitIndex == null || !item.amount) continue;
      const charged = chargeOn(
        this._unitFees,
        unitIndex,
        item.amount,
        connectionService.myPubKeyB64
      );
      if (charged === null) continue;
      lines.push({ charged, symbol: item.unit?.unit_symbol ?? "" });
    }
    return lines;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this._isConected = false;
    if (this._duplicateWarningTimeout) {
      clearTimeout(this._duplicateWarningTimeout);
      this._duplicateWarningTimeout = null;
    }
  }

  private getFirstUnusedUnit(): UnitDetail | null {
    if (!this.selectableUnits?.length) return null;
    const used = new Set(
      this.amounts
        .map(a => a.unit?.index)
        .filter((id): id is number => id !== undefined && id !== null)
    );
    const next = this.selectableUnits.find(u => !used.has(u.index));
    return next ?? null;
  }

  private getExcludedUnitIndexes(currentIndex: number): number[] {
    const currentItem = this.amounts[currentIndex];
    if (!currentItem) return [];

    const currentItemType = currentItem.type || "debit";
    // Get all unit indexes that are used with the opposite type (can't use same unit in both sections)
    const oppositeType = currentItemType === "credit" ? "debit" : "credit";
    return this.amounts
      .filter(a => (a.type || "debit") === oppositeType)
      .map(a => a.unit?.index)
      .filter((id): id is number => id !== undefined && id !== null);
  }

  private initializeAmounts() {
    if (this.amounts.length === 0) {
      const type = this.visibleSections === "credit" ? "credit" : "debit";
      this.amounts = [{ amount: "", unit: null, type }];
      this.dispatchAmountsChange();
    }
  }

  private handleAmountUnitChange(index: number, e: CustomEvent) {
    const { amount, unit, type } = e.detail;

    // Clean amount input: remove leading zeros, handle decimals
    let cleanedAmount = amount;
    if (amount && typeof amount === "string" && amount !== "0") {
      if (amount.includes(".")) {
        const parts = amount.split(".");
        // Clean the integer part, keep the decimal part
        const integerPart = (parts[0] ?? "").replace(/^0+/, "") || "0";
        cleanedAmount = `${integerPart}.${parts.slice(1).join("")}`;
      } else {
        cleanedAmount = amount.replace(/^0+/, "") || "0";
      }
    }

    let duplicateFound = false;
    const newAmounts = this.amounts.map((item, i): AmountRow => {
      const itemType = item.type || "debit";
      const currentItemType = type || this.amounts[index]?.type || "debit";
      const { price, ...row } = item;

      if (i === index) {
        const edited = { amount: cleanedAmount, unit, type: currentItemType };
        const holdsPricedAmount =
          price && cleanedAmount === item.amount && unit?.index === item.unit?.index;
        return holdsPricedAmount ? { ...edited, price } : edited;
      }

      // 1. Unselect logic (Within Side): If the newly selected unit is already in the SAME section, unselect it
      if (unit && item.unit && item.unit.index === unit.index && itemType === currentItemType) {
        return { ...row, unit: null };
      }

      // 2. Unselect logic (Across Side): If the newly selected unit is already in the opposite section, unselect it
      if (unit && item.unit && item.unit.index === unit.index && itemType !== currentItemType) {
        duplicateFound = true;
        return { ...row, unit: null };
      }

      return item;
    });

    if (duplicateFound) {
      this.showDuplicateWarning();
    }

    this.amounts = newAmounts;
    this.dispatchAmountsChange();
  }

  private clearAmountWhenZero(index: number, type: "credit" | "debit", e: Event) {
    const input = e.currentTarget as (HTMLElement & { value?: string }) | null;
    if (!input || input.value !== "0") return;
    const currentItem = this.amounts[index];
    if (!currentItem) return;
    this.handleAmountUnitChange(index, {
      detail: { amount: "", unit: currentItem.unit, type },
    } as CustomEvent);
  }

  private showDuplicateWarning() {
    this._showDuplicateWarning = true;
    if (this._duplicateWarningTimeout) {
      clearTimeout(this._duplicateWarningTimeout);
    }
    this._duplicateWarningTimeout = setTimeout(() => {
      this._showDuplicateWarning = false;
    }, 30000); // 30 seconds
  }

  private hideDuplicateWarning() {
    if (this._showDuplicateWarning) {
      this._showDuplicateWarning = false;
      if (this._duplicateWarningTimeout) {
        clearTimeout(this._duplicateWarningTimeout);
        this._duplicateWarningTimeout = null;
      }
    }
  }

  private handleRemoveItem(index: number) {
    const item = this.amounts[index];
    if (!item) return;

    if (this.requireBothCreditAndDebit) {
      // For bi-directional transactions (propose modal), require at least one in each section
      const sameTypeItems = this.amounts.filter(a => a.type === item.type);
      if (sameTypeItems.length <= 1) return;
    } else {
      // For other modals, require at least one total (either credit or debit)
      if (this.amounts.length <= 1) return;
    }

    this.amounts = this.amounts.filter((_, i) => i !== index);
    this.dispatchAmountsChange();
  }

  private addAmount(type: "credit" | "debit") {
    this.amounts = [...this.amounts, { amount: "", unit: null, type }];
    this.dispatchAmountsChange();
  }

  private getFirstUnusedUnitForType(type: "credit" | "debit"): UnitDetail | null {
    if (!this.selectableUnits?.length) return null;
    // Get units used in the opposite type section
    const oppositeType = type === "credit" ? "debit" : "credit";
    const usedInOpposite = new Set(
      this.amounts
        .filter(a => (a.type || "debit") === oppositeType)
        .map(a => a.unit?.index)
        .filter((id): id is number => id !== undefined && id !== null)
    );
    // Get units already used in this type section
    const usedInSame = new Set(
      this.amounts
        .filter(a => (a.type || "debit") === type)
        .map(a => a.unit?.index)
        .filter((id): id is number => id !== undefined && id !== null)
    );
    // Find first unit not used in opposite type and not already in this section
    const next = this.selectableUnits.find(
      u => !usedInOpposite.has(u.index) && !usedInSame.has(u.index)
    );
    return next ?? null;
  }

  private dispatchAmountsChange() {
    this.dispatchEvent(
      new CustomEvent("amounts-change", {
        detail: { amounts: this.amounts },
        bubbles: true,
        composed: true,
      })
    );
  }

  private handleDragStart(e: DragEvent, index: number) {
    if (this.disabled) {
      e.preventDefault();
      return;
    }
    this.draggedIndex = index;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", index.toString());
    }
    // Add dragging class to the dragged element
    const target = e.target as HTMLElement;
    const wrapper = target.closest(".section-item-wrapper");
    if (wrapper) {
      wrapper.classList.add("dragging");
    }
  }

  private handleDragEnd(e: DragEvent) {
    this.draggedIndex = null;
    // Remove dragging class from all elements
    const target = e.target as HTMLElement;
    const wrapper = target.closest(".section-item-wrapper");
    if (wrapper) {
      wrapper.classList.remove("dragging");
    }
    // Remove drag-over class from all sections
    this.shadowRoot?.querySelectorAll(".section").forEach(section => {
      section.classList.remove("drag-over");
    });
  }

  private handleDragOver(e: DragEvent, sectionType: "credit" | "debit") {
    if (this.disabled || this.draggedIndex === null) return;

    const draggedItem = this.amounts[this.draggedIndex];
    if (!draggedItem) return;

    // Don't allow dropping on the same section type
    if (draggedItem.type === sectionType) {
      e.preventDefault();
      return;
    }

    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = "move";
    }

    // Add drag-over class to the section
    const target = e.target as HTMLElement;
    const section = target.closest(".section");
    if (section) {
      section.classList.add("drag-over");
    }
  }

  private handleDragLeave(e: DragEvent) {
    // Only remove drag-over if we're leaving the section itself, not a child
    const target = e.target as HTMLElement;
    const section = target.closest(".section");
    if (section && !section.contains(e.relatedTarget as Node)) {
      section.classList.remove("drag-over");
    }
  }

  private handleDrop(e: DragEvent, targetType: "credit" | "debit") {
    e.preventDefault();
    e.stopPropagation();

    if (this.disabled || this.draggedIndex === null) return;

    this.moveToSection(this.draggedIndex, targetType);
    this.draggedIndex = null;
    (e.target as HTMLElement).closest(".section")?.classList.remove("drag-over");
  }

  /** A form that needs both sides keeps the last amount on each, as removing does. */
  private canLeaveSection(index: number): boolean {
    const from = this.amounts[index]?.type || "debit";
    return (
      !this.requireBothCreditAndDebit ||
      this.amounts.filter(a => (a.type || "debit") === from).length > 1
    );
  }

  private moveToSection(index: number, targetType: "credit" | "debit") {
    const item = this.amounts[index];
    if (!item || (item.type || "debit") === targetType || !this.canLeaveSection(index)) return;

    const usedInTarget = this.amounts
      .filter(a => (a.type || "debit") === targetType)
      .map(a => a.unit?.index)
      .filter((id): id is number => id !== undefined && id !== null);
    if (item.unit && usedInTarget.includes(item.unit.index)) {
      this.showDuplicateWarning();
      return;
    }

    this.amounts = this.amounts.map((a, i) => (i === index ? { ...a, type: targetType } : a));
    this.dispatchAmountsChange();
  }

  /** Only a coarse pointer sees this button, in place of the drag handle. */
  private renderMoveButton(index: number, targetType: "credit" | "debit") {
    if (
      this.visibleSections !== "both" ||
      this.disabled ||
      !this.allowMultiple ||
      !this.canLeaveSection(index)
    ) {
      return nothing;
    }
    return html`
      <sl-button
        variant="text"
        size="small"
        class="move-button"
        data-testid="unyt-amount-move"
        @click=${() => this.moveToSection(index, targetType)}
      >
        ${fillCopy("move-to", {
          section: targetType === "credit" ? getCopy("credit") : getCopy("debit"),
        })}
      </sl-button>
    `;
  }

  private renderPriceLine({ price, unit }: AmountRow) {
    if (!price || !unit) return nothing;
    const time = new Date(price.sheetTime / 1000).toLocaleTimeString(getLocale(), {
      timeStyle: "short",
      hourCycle: "h23",
    });
    return html`
      <div class="link-price-line ${this.inputSize === "medium" ? "input-size-medium" : ""}">
        ${fillCopy("link-price-line", {
          price: formatNumberExact(price.value),
          currency: price.currency,
          rate: formatNumberExact(price.rate),
          unit: unit.unit_symbol,
          time,
        })}
      </div>
    `;
  }

  override render() {
    // Separate amounts by type
    // Items without type default to debit
    const creditAmounts = this.amounts
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => item.type === "credit");
    const debitAmounts = this.amounts
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => !item.type || item.type === "debit");

    const canAddCredit = this.amounts.length < this.selectableUnits.length;
    const canAddDebit = this.amounts.length < this.selectableUnits.length;

    return html`
      <div class="amounts-container">
        ${this.label
          ? html`
              <sl-form-group label="${this.label}">
                <sl-label>${this.label}</sl-label>
              </sl-form-group>
            `
          : ""}
        ${this._showDuplicateWarning
          ? html`
              <div class="duplicate-warning" data-testid="unyt-amount-duplicate-warning">
                <sl-icon library="material" name="warning"></sl-icon>
                ${getCopy("trade-interactions-units-cannot-be-duplicated")}
              </div>
            `
          : ""}

        <div
          class="sections-wrapper ${this.visibleSections === "both" ? "both-visible" : ""} ${this
            .stackSections
            ? "stack-sections"
            : ""}"
        >
          <!-- Debit Section -->
          ${this.visibleSections === "both" || this.visibleSections === "debit"
            ? html`
                <div
                  class="section debit"
                  @dragover=${(e: DragEvent) => this.handleDragOver(e, "debit")}
                  @dragleave=${(e: DragEvent) => this.handleDragLeave(e)}
                  @drop=${(e: DragEvent) => this.handleDrop(e, "debit")}
                >
                  <div class="section-header">
                    <div class="section-title debit">
                      <sl-icon library="material" name="send_money" class="section-icon"></sl-icon>
                      ${getCopy("debit")}
                    </div>
                    ${this.allowMultiple && canAddDebit && !this.disabled
                      ? html`
                          <sl-button
                            variant="text"
                            size=${this.inputSize}
                            class="add-button ${this.inputSize === "medium"
                              ? "input-size-medium"
                              : ""}"
                            @click=${() => this.addAmount("debit")}
                          >
                            <sl-icon slot="prefix" library="material" name="add_circle"></sl-icon>
                            ${getCopy("add-another-debit")}
                          </sl-button>
                        `
                      : ""}
                  </div>
                  <div class="section-items">
                    ${debitAmounts.length > 0
                      ? html`
                          <div class="section-column-headers">
                            <div>${getCopy("amount")}</div>
                            <div>${getCopy("unit")}</div>
                          </div>
                          ${debitAmounts.map(({ item, index: originalIndex }) => {
                            // Get units excluded due to opposite type
                            const excludedByType = this.getExcludedUnitIndexes(originalIndex);
                            // Get units already selected in debit section (excluding current)
                            const selectedInDebit = debitAmounts
                              .filter(({ index }) => index !== originalIndex)
                              .map(({ item }) => item.unit?.index)
                              .filter((id): id is number => id !== undefined && id !== null);
                            const allExcluded = [
                              ...new Set([...selectedInDebit, ...excludedByType]),
                            ];
                            const canRemove =
                              this.allowMultiple &&
                              !this.disabled &&
                              (this.requireBothCreditAndDebit
                                ? debitAmounts.length > 1
                                : this.amounts.length > 1);
                            const canDrag = !this.disabled && this.allowMultiple;
                            return html`
                              <div
                                class="section-item-wrapper ${this.inputSize === "medium"
                                  ? "input-size-medium"
                                  : ""}"
                                draggable=${canDrag}
                                @dragstart=${(e: DragEvent) =>
                                  this.handleDragStart(e, originalIndex)}
                                @dragend=${(e: DragEvent) => this.handleDragEnd(e)}
                              >
                                ${canDrag
                                  ? html`
                                      <div class="drag-button">
                                        <sl-icon library="material" name="drag"></sl-icon>
                                      </div>
                                    `
                                  : ""}
                                ${canRemove
                                  ? html`
                                      <sl-button
                                        variant="text"
                                        size="small"
                                        class="remove-button"
                                        @click=${() => this.handleRemoveItem(originalIndex)}
                                      >
                                        <sl-icon library="material" name="close"></sl-icon>
                                      </sl-button>
                                    `
                                  : ""}
                                <sl-input
                                  type="number"
                                  inputmode="decimal"
                                  min="${this.min}"
                                  step="${this.step}"
                                  .value=${item.amount}
                                  placeholder="${this.amountPlaceholder}"
                                  @sl-focus=${(e: Event) =>
                                    this.clearAmountWhenZero(originalIndex, "debit", e)}
                                  @click=${(e: Event) =>
                                    this.clearAmountWhenZero(originalIndex, "debit", e)}
                                  @sl-input=${(e: CustomEvent) => {
                                    const value = (e.target as HTMLInputElement).value;
                                    this.handleAmountUnitChange(originalIndex, {
                                      detail: { amount: value, unit: item.unit, type: "debit" },
                                    } as CustomEvent);
                                  }}
                                  ?required=${this.required}
                                  ?disabled=${this.disabled}
                                  size=${this.inputSize}
                                ></sl-input>
                                <div class="unit-cell">
                                  <select-unit
                                    .unytStore=${connectionService.unytStore}
                                    .filterOutMeasurementUnits=${this.filterOutMeasurementUnits}
                                    .fromLink=${this.fromLink}
                                    .excludeUnitIndexes=${allExcluded}
                                    .selectedUnit=${item.unit}
                                    size=${this.inputSize}
                                    ?disabled=${this.disabled}
                                    @sl-show=${this.hideDuplicateWarning}
                                    @unit-selected=${(e: CustomEvent) => {
                                      this.handleAmountUnitChange(originalIndex, {
                                        detail: {
                                          amount: item.amount,
                                          unit: e.detail.unit,
                                          type: "debit",
                                        },
                                      } as CustomEvent);
                                    }}
                                    style="width: 100%;"
                                  ></select-unit>
                                  ${this.hasConversionDataForUnit(item.unit?.index)
                                    ? html`<span
                                        class="est-asterisk"
                                        title="Estimated value in reference unit"
                                        >*</span
                                      >`
                                    : ""}
                                </div>
                              </div>
                              ${this.renderPriceLine(item)}
                              ${this.renderMoveButton(originalIndex, "credit")}
                            `;
                          })}
                        `
                      : html``}
                  </div>
                  ${this.debitFeeEstimates(debitAmounts).map(
                    ({ charged, symbol }) => html`
                      <div class="est-value-line fee-est-line">
                        *${getCopy("est-fee")} ${charged} ${symbol}
                      </div>
                    `
                  )}
                  ${(() => {
                    const { total, hasAnyConversion } =
                      this.getEstimatedTotalForSection(debitAmounts);
                    const ref = this.conversionSheet?.entry?.reference_unit;
                    if (!hasAnyConversion || !ref) return nothing;
                    const userRefCode = this.getUserReferenceCode();
                    const converted = this.convertEstimatedTotal(total);
                    if (!converted) return nothing;
                    const name = getCurrencyDisplayName(this.conversionSheet, userRefCode);
                    return html`
                      <div class="est-value-line">
                        *est. value ${userRefCode} ${formatNumber(converted.value, 2)}
                        ${name}${converted.source === "api" ? " (API fallback)" : ""}
                      </div>
                    `;
                  })()}
                </div>
              `
            : ""}

          <!-- Credit Section -->
          ${this.visibleSections === "both" || this.visibleSections === "credit"
            ? html`
                <div
                  class="section credit"
                  @dragover=${(e: DragEvent) => this.handleDragOver(e, "credit")}
                  @dragleave=${(e: DragEvent) => this.handleDragLeave(e)}
                  @drop=${(e: DragEvent) => this.handleDrop(e, "credit")}
                >
                  <div class="section-header">
                    <div class="section-title credit">
                      <sl-icon library="material" name="toll" class="section-icon"></sl-icon>
                      ${getCopy("credit")}
                    </div>
                    ${this.allowMultiple && canAddCredit && !this.disabled
                      ? html`
                          <sl-button
                            variant="text"
                            size=${this.inputSize}
                            class="add-button ${this.inputSize === "medium"
                              ? "input-size-medium"
                              : ""}"
                            @click=${() => this.addAmount("credit")}
                          >
                            ${getCopy("add-another-credit")}
                            <sl-icon slot="prefix" library="material" name="add_circle"></sl-icon>
                          </sl-button>
                        `
                      : ""}
                  </div>
                  <div class="section-items">
                    ${creditAmounts.length > 0
                      ? html`
                          <div class="section-column-headers">
                            <div>${getCopy("amount")}</div>
                            <div>${getCopy("unit")}</div>
                          </div>
                          ${creditAmounts.map(({ item, index: originalIndex }) => {
                            // Get units excluded due to opposite type
                            const excludedByType = this.getExcludedUnitIndexes(originalIndex);
                            // Get units already selected in credit section (excluding current)
                            const selectedInCredit = creditAmounts
                              .filter(({ index }) => index !== originalIndex)
                              .map(({ item }) => item.unit?.index)
                              .filter((id): id is number => id !== undefined && id !== null);
                            const allExcluded = [
                              ...new Set([...selectedInCredit, ...excludedByType]),
                            ];
                            const canRemove =
                              this.allowMultiple &&
                              !this.disabled &&
                              (this.requireBothCreditAndDebit
                                ? creditAmounts.length > 1
                                : this.amounts.length > 1);
                            const canDrag = !this.disabled && this.allowMultiple;
                            return html`
                              <div
                                class="section-item-wrapper ${this.inputSize === "medium"
                                  ? "input-size-medium"
                                  : ""}"
                                draggable=${canDrag}
                                @dragstart=${(e: DragEvent) =>
                                  this.handleDragStart(e, originalIndex)}
                                @dragend=${(e: DragEvent) => this.handleDragEnd(e)}
                              >
                                ${canDrag
                                  ? html`
                                      <div class="drag-button">
                                        <sl-icon library="material" name="drag"></sl-icon>
                                      </div>
                                    `
                                  : ""}
                                ${canRemove
                                  ? html`
                                      <sl-button
                                        variant="text"
                                        size="small"
                                        class="remove-button"
                                        @click=${() => this.handleRemoveItem(originalIndex)}
                                      >
                                        <sl-icon library="material" name="close"></sl-icon>
                                      </sl-button>
                                    `
                                  : ""}
                                <sl-input
                                  type="number"
                                  inputmode="decimal"
                                  min="${this.min}"
                                  step="${this.step}"
                                  .value=${item.amount}
                                  placeholder="${this.amountPlaceholder}"
                                  @sl-focus=${(e: Event) =>
                                    this.clearAmountWhenZero(originalIndex, "credit", e)}
                                  @click=${(e: Event) =>
                                    this.clearAmountWhenZero(originalIndex, "credit", e)}
                                  @sl-input=${(e: CustomEvent) => {
                                    const value = (e.target as HTMLInputElement).value;
                                    this.handleAmountUnitChange(originalIndex, {
                                      detail: { amount: value, unit: item.unit, type: "credit" },
                                    } as CustomEvent);
                                  }}
                                  ?required=${this.required}
                                  ?disabled=${this.disabled}
                                  size=${this.inputSize}
                                ></sl-input>
                                <div class="unit-cell">
                                  <select-unit
                                    .unytStore=${connectionService.unytStore}
                                    .filterOutMeasurementUnits=${this.filterOutMeasurementUnits}
                                    .fromLink=${this.fromLink}
                                    .excludeUnitIndexes=${allExcluded}
                                    .selectedUnit=${item.unit}
                                    size=${this.inputSize}
                                    ?disabled=${this.disabled}
                                    @sl-show=${this.hideDuplicateWarning}
                                    @unit-selected=${(e: CustomEvent) => {
                                      this.handleAmountUnitChange(originalIndex, {
                                        detail: {
                                          amount: item.amount,
                                          unit: e.detail.unit,
                                          type: "credit",
                                        },
                                      } as CustomEvent);
                                    }}
                                    style="width: 100%;"
                                  ></select-unit>
                                  ${this.hasConversionDataForUnit(item.unit?.index)
                                    ? html`<span
                                        class="est-asterisk"
                                        title="Estimated value in reference unit"
                                        >*</span
                                      >`
                                    : ""}
                                </div>
                              </div>
                              ${this.renderPriceLine(item)}
                              ${this.renderMoveButton(originalIndex, "debit")}
                            `;
                          })}
                        `
                      : html``}
                  </div>
                  ${(() => {
                    const { total, hasAnyConversion } =
                      this.getEstimatedTotalForSection(creditAmounts);
                    const ref = this.conversionSheet?.entry?.reference_unit;
                    if (!hasAnyConversion || !ref) return nothing;
                    const userRefCode = this.getUserReferenceCode();
                    const converted = this.convertEstimatedTotal(total);
                    if (!converted) return nothing;
                    const name = getCurrencyDisplayName(this.conversionSheet, userRefCode);
                    return html`
                      <div class="est-value-line">
                        *est. value ${userRefCode} ${formatNumber(converted.value, 2)}
                        ${name}${converted.source === "api" ? " (API fallback)" : ""}
                      </div>
                    `;
                  })()}
                </div>
              `
            : ""}
        </div>
      </div>
    `;
  }
}
