import "@shoelace-style/shoelace/dist/components/divider/divider.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/skeleton/skeleton.js";
import "@shoelace-style/shoelace/dist/components/tooltip/tooltip.js";
import { css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { getCopy } from "../copy/copy";
import { getUnitTypeCopy } from "../copy/unit-types";
import { registerForLocaleRefresh } from "../copy/locale-refresh";
import { connectionService } from "../services/client/connection-service";
import { LiveLitElement, UnytStore } from "../services/client/signal-store/store";
import {
  convertFromSheetReference,
  requestFallbackRateForSheet,
} from "../constants/fiat-currencies";
import { getCachedFxRate, referenceUnitCode } from "../services/fx-rates-service";
import type { ConversionSheetExt } from "../types/conversion";
import { customStyles } from "../styles/custom-css";
import { sharedStyles } from "../styles/global-css";
import { UnitDetail, getUnytTypeName, getUnytTypeProperties } from "../types/lane";
import { LedgerStatus } from "../types/transactions";
import { UiMode, showAdvancedFeatures } from "../services/ui-mode";
import { feeOwedForUnit } from "../utils/fees";
import {
  formatNumber,
  abbreviateNumber,
  formatNumberSignificant,
  formatNumberExact,
  addDecimalStrings,
  getUnitPrecision,
} from "../utils/formatters";

type SortKey = "symbol" | "name" | "lane" | "amount";
type SortDir = "asc" | "desc";

@customElement("agent-dropdown")
export class AgentDropdown extends LiveLitElement {
  @property({ type: Boolean }) isOpen = false;
  @state() private _hasConnected: boolean = false;
  @state() private _unsubLocale: (() => void) | null = null;
  @state() private _cardCurrencyOverrides = new Map<number, boolean>();
  @state() private _sortKey: Record<string, SortKey> = {};
  @state() private _sortDir: Record<string, SortDir> = {};

  private get unytStore(): UnytStore | null {
    return connectionService.unytStore || null;
  }

  override willUpdate(changed: Map<PropertyKey, unknown>) {
    if (changed.has("isOpen") && this.isOpen) {
      this._cardCurrencyOverrides = new Map();
    }
  }

  override connectedCallback() {
    super.connectedCallback();
    this._hasConnected = true;
    this._unsubLocale = registerForLocaleRefresh(this);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._unsubLocale?.();
    this._hasConnected = false;
  }

  /** Returns HSL in 0–1 range, or null if hex is invalid/missing. */
  private _hexToHsl(hex: string): { h: number; s: number; l: number } | null {
    if (!hex) return null;
    const raw = hex.replace("#", "");
    if (raw.length !== 6) return null;
    const r = parseInt(raw.substring(0, 2), 16) / 255;
    const g = parseInt(raw.substring(2, 4), 16) / 255;
    const b = parseInt(raw.substring(4, 6), 16) / 255;
    const max = Math.max(r, g, b),
      min = Math.min(r, g, b);
    let h = 0,
      s = 0,
      l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
      else if (max === g) h = ((b - r) / d + 2) / 6;
      else h = ((r - g) / d + 4) / 6;
    }
    return { h, s, l };
  }

  private _contrastLaneColor(hex: string, darkBg: boolean): string {
    const hsl = this._hexToHsl(hex);
    if (!hsl) return "";
    const targetL = darkBg ? Math.max(hsl.l, 0.7) : Math.min(hsl.l, 0.3);
    return `hsl(${Math.round(hsl.h * 360)}, ${Math.round(hsl.s * 100)}%, ${Math.round(targetL * 100)}%)`;
  }

  /** Light tint of lane color for measurement card background. intensity 0 = lightest, 1 = slightly stronger. */
  private _lightLaneBg(hex: string, intensity: number): string {
    const hsl = this._hexToHsl(hex);
    if (!hsl) return "#e1e1e1";
    const L = 0.94 - 0.16 * Math.min(Math.max(intensity, 0), 1);
    const S = 0.12 + 0.16 * Math.min(Math.max(intensity, 0), 1);
    return `hsl(${Math.round(hsl.h * 360)}, ${Math.round(S * 100)}%, ${Math.round(L * 100)}%)`;
  }

  private handleSettingsClick() {
    this.dispatchEvent(new CustomEvent("open-settings", { bubbles: true, composed: true }));
  }

  private _toggleCardCurrency(unitIndex: number, globalDefault: boolean) {
    const current = this._cardCurrencyOverrides.has(unitIndex)
      ? this._cardCurrencyOverrides.get(unitIndex)!
      : globalDefault;
    const updated = new Map(this._cardCurrencyOverrides);
    updated.set(unitIndex, !current);
    this._cardCurrencyOverrides = updated;
  }

  private _isCardShowingConverted(unitIndex: number, globalDefault: boolean): boolean {
    return this._cardCurrencyOverrides.has(unitIndex)
      ? this._cardCurrencyOverrides.get(unitIndex)!
      : globalDefault;
  }

  private _convertValue(
    rawVal: string,
    unitIndex: number,
    sheet: ConversionSheetExt | null,
    userRefCode: string,
    sheetRefCode: string
  ): { converted: string; code: string } | null {
    const num = parseFloat(rawVal || "0");
    if (num === 0) return { converted: "0.00", code: userRefCode };
    if (!sheet?.entry?.data) return null;

    const unitData = sheet.entry.data[String(unitIndex)];
    if (!unitData) return null;

    const price = Number.parseFloat(unitData.current_price);
    if (!Number.isFinite(price)) return null;

    const valueInSheetRef = num * price;
    const sheetConverted = convertFromSheetReference(valueInSheetRef, sheet, userRefCode);
    if (sheetConverted != null) {
      return { converted: formatNumber(sheetConverted, 2), code: userRefCode };
    }

    const fallbackRate = getCachedFxRate(sheetRefCode, userRefCode);
    if (fallbackRate != null) {
      return { converted: formatNumber(valueInSheetRef * fallbackRate, 2), code: userRefCode };
    }

    return null;
  }

  // --- Account Overview helpers (ported from account-overview-cards.ts) ---

  private getCreditForUnit(
    creditMap: Record<string, string | number | Record<string, unknown>>,
    unitIndex: string
  ): string {
    const raw = creditMap[unitIndex];
    if (raw == null) return "0";
    if (typeof raw === "object") return String(Object.values(raw)[0] ?? "0");
    return String(raw);
  }

  private calculateAvailableBalance(
    ledgerStatus: LedgerStatus | null,
    creditMap: Record<string, string | number | Record<string, unknown>>
  ): Record<string, string> {
    if (!ledgerStatus) return {};
    const available: Record<string, string> = {};
    const keys = new Set([
      ...Object.keys(ledgerStatus.balance || {}),
      ...Object.keys(ledgerStatus.proposed_balance || {}),
    ]);
    for (const k of keys) {
      available[k] = addDecimalStrings(
        ledgerStatus.balance?.[k] || "0",
        ledgerStatus.proposed_balance?.[k] || "0",
        this.getCreditForUnit(creditMap, k) || "0"
      );
    }
    return available;
  }

  private formatAmount(val: string, unitSymbol: string, precision: number, includeSign = true) {
    const v = String(val ?? "0").trim() || "0";
    const isNeg = v.startsWith("-");
    const abs = v.replace(/^[+-]/, "");
    const isZero = parseFloat(abs) === 0;
    const sign = includeSign && !isZero ? (isNeg ? "-" : "+") : "";
    const formatted = formatNumberExact(abs, precision);
    return `${sign}${formatted} ${unitSymbol}`;
  }

  private renderCardAmount(val: string, unitSymbol: string, precision: number, includeSign = true) {
    const v = String(val ?? "0").trim() || "0";
    const isNeg = v.startsWith("-");
    const abs = v.replace(/^[+-]/, "");
    const isZero = parseFloat(abs) === 0;
    const sign = includeSign && !isZero ? (isNeg ? "-" : "") : "";
    const formatted = formatNumberExact(abs, precision);

    const isInteger = !abs.includes(".");
    const maxChars = isInteger ? 8 : 5;
    const { display, abbreviated } = abbreviateNumber(abs, maxChars, precision);
    const displayValue = abbreviated ? display : formatted;
    const displayText = `${sign}${displayValue} ${unitSymbol}`;
    if (!abbreviated) return displayText;
    const fullText = `${sign}${formatNumberExact(abs, precision)} ${unitSymbol}`;
    return html`<sl-tooltip content=${fullText}><span>${displayText}</span></sl-tooltip>`;
  }

  // --- Render helpers ---

  private renderMonetaryUnitCard(
    unit: UnitDetail,
    ledgerStatus: LedgerStatus | null,
    creditMap: Record<string, string | number | Record<string, unknown>>,
    availableBalance: Record<string, string>,
    ledgerLoading: boolean,
    creditLoading: boolean,
    showConverted: boolean,
    sheet: ConversionSheetExt | null,
    userRefCode: string,
    sheetRefCode: string,
    globalDefault: boolean,
    laneAbbreviation: string,
    laneThemeColor: string,
    showUnpaidFees: boolean
  ) {
    const key = String(unit.index);
    const sym = unit?.unit_symbol ?? "Z";
    const balance = ledgerStatus?.balance?.[key] ?? "0";
    const proposed = ledgerStatus?.proposed_balance?.[key] ?? "0";
    const unpaidFees = showUnpaidFees ? feeOwedForUnit(ledgerStatus?.fees_owed, key) : null;
    const credit = this.getCreditForUnit(creditMap, key);
    const available = availableBalance[key] ?? "0";
    const typeLabel = getUnitTypeCopy(getUnytTypeName(unit.unit_type));
    const bgColor = unit.unit_color || "#02b4b3";
    const props = getUnytTypeProperties(unit.unit_type);
    const precision = "precision" in props ? (props as { precision: number }).precision : 0;

    const canConvert = showConverted && sheet?.entry?.data?.[key] != null;
    const convBal = canConvert
      ? this._convertValue(balance, unit.index, sheet, userRefCode, sheetRefCode)
      : null;
    const convCredit = canConvert
      ? this._convertValue(credit, unit.index, sheet, userRefCode, sheetRefCode)
      : null;
    const convProposed = canConvert
      ? this._convertValue(proposed, unit.index, sheet, userRefCode, sheetRefCode)
      : null;
    const convAvail = canConvert
      ? this._convertValue(available, unit.index, sheet, userRefCode, sheetRefCode)
      : null;
    const useConverted = showConverted && convBal != null;

    const displaySym = useConverted ? userRefCode : sym;
    const displayPrecision = useConverted ? 2 : precision;
    const fmtBal = useConverted ? convBal!.converted : balance;
    const fmtCredit = useConverted ? convCredit!.converted : credit;
    const fmtProposed = useConverted ? convProposed!.converted : proposed;
    const fmtAvail = useConverted ? convAvail!.converted : available;
    const borderStyle = laneThemeColor ? `border: 2px solid ${laneThemeColor}` : "";

    const hasConversionData = sheet?.entry?.data?.[key] != null;
    const swapTooltip = useConverted ? `Show in ${sym}` : `Show in ${userRefCode}`;

    const laneColorStyle = laneThemeColor
      ? `color: ${this._contrastLaneColor(laneThemeColor, false)}`
      : "";

    return html`
      <div class="unit-card" style="background: #e1e1e1; ${borderStyle}">
        <div class="unit-card-header">
          <span>${unit?.unit_name ?? sym} (${sym})</span>
          <span class="unit-card-lane" style="${laneColorStyle}">${laneAbbreviation}</span>
          ${hasConversionData
            ? html`
                <sl-tooltip
                  content="${swapTooltip}"
                  style="--sl-tooltip-background-color:#333;--sl-tooltip-color:#fff"
                >
                  <sl-icon
                    library="material"
                    name="swap_horiz"
                    class="swap-icon"
                    @click=${() => this._toggleCardCurrency(unit.index, globalDefault)}
                  ></sl-icon>
                </sl-tooltip>
              `
            : nothing}
        </div>
        <sl-divider></sl-divider>
        <div class="unit-card-row unit-card-row-balance">
          <span class="unit-card-label">${getCopy("current-bal-mobile")}:</span>
          <span class="unit-card-value">
            ${ledgerLoading
              ? html`<sl-skeleton effect="pulse" style="width: 60px; height: 14px;"></sl-skeleton>`
              : useConverted
                ? `${fmtBal} ${displaySym}`
                : this.renderCardAmount(balance, sym, precision)}
          </span>
        </div>
        <div class="unit-card-row">
          <span class="unit-card-label">${getCopy("credit-limit")}:</span>
          <span class="unit-card-value credit-value">
            ${creditLoading
              ? html`<sl-skeleton effect="pulse" style="width: 60px; height: 14px;"></sl-skeleton>`
              : useConverted
                ? `${fmtCredit} ${displaySym}`
                : this.renderCardAmount(credit, sym, precision, false)}
          </span>
        </div>
        <div class="unit-card-row unit-card-row-proposed">
          <span class="unit-card-label">${getCopy("proposed-mobile")}:</span>
          <span class="unit-card-value proposed-value">
            ${ledgerLoading
              ? html`<sl-skeleton effect="pulse" style="width: 60px; height: 14px;"></sl-skeleton>`
              : useConverted
                ? `${fmtProposed} ${displaySym}`
                : this.renderCardAmount(proposed, sym, precision, false)}
          </span>
        </div>
        <div class="unit-card-row">
          <span class="unit-card-label">${getCopy("avail-bal-mobile")}:</span>
          <span class="unit-card-value available-value">
            ${ledgerLoading || creditLoading
              ? html`<sl-skeleton effect="pulse" style="width: 60px; height: 14px;"></sl-skeleton>`
              : useConverted
                ? `${fmtAvail} ${displaySym}`
                : this.renderCardAmount(available, sym, precision)}
          </span>
        </div>
        ${unpaidFees
          ? html`
              <div class="unit-card-row unit-card-row-unpaid-fees">
                <span class="unit-card-label">${getCopy("unpaid-fees")}:</span>
                <span class="unit-card-value unpaid-fees-value">
                  ${this.renderCardAmount(unpaidFees, sym, precision, false)}
                </span>
              </div>
            `
          : nothing}
      </div>
    `;
  }

  private renderSimpleUnitCard(
    unit: UnitDetail,
    ledgerStatus: LedgerStatus | null,
    ledgerLoading: boolean,
    valueLabel: string,
    showConverted: boolean,
    sheet: ConversionSheetExt | null,
    userRefCode: string,
    sheetRefCode: string,
    globalDefault: boolean,
    laneAbbreviation: string,
    laneThemeColor: string
  ) {
    const key = String(unit.index);
    const sym = unit?.unit_symbol ?? "Z";
    const balance = ledgerStatus?.balance?.[key] ?? "0";
    const typeLabel = getUnitTypeCopy(getUnytTypeName(unit.unit_type));
    const bgColor = unit.unit_color || "#02b4b3";
    const props = getUnytTypeProperties(unit.unit_type);
    const precision = "precision" in props ? (props as { precision: number }).precision : 0;

    const canConvert = showConverted && sheet?.entry?.data?.[key] != null;
    const convBal = canConvert
      ? this._convertValue(balance, unit.index, sheet, userRefCode, sheetRefCode)
      : null;
    const useConverted = showConverted && convBal != null;
    const borderStyle = laneThemeColor ? `border: 2px solid ${laneThemeColor}` : "";
    const laneColorStyle = laneThemeColor
      ? `color: ${this._contrastLaneColor(laneThemeColor, false)}`
      : "";

    const hasConversionData = sheet?.entry?.data?.[key] != null;
    const swapTooltip = useConverted ? `Show in ${sym}` : `Show in ${userRefCode}`;

    return html`
      <div class="unit-card" style="background: #e1e1e1; ${borderStyle}">
        <div class="unit-card-header">
          <span>${unit?.unit_name ?? sym} (${sym})</span>
          <span class="unit-card-lane" style="${laneColorStyle}">${laneAbbreviation}</span>
          ${hasConversionData
            ? html`
                <sl-tooltip
                  content="${swapTooltip}"
                  style="--sl-tooltip-background-color:#333;--sl-tooltip-color:#fff"
                >
                  <sl-icon
                    library="material"
                    name="swap_horiz"
                    class="swap-icon"
                    @click=${() => this._toggleCardCurrency(unit.index, globalDefault)}
                  ></sl-icon>
                </sl-tooltip>
              `
            : nothing}
        </div>
        <sl-divider></sl-divider>
        <div class="unit-card-row">
          <span class="unit-card-label">${valueLabel}:</span>
          <span class="unit-card-value">
            ${ledgerLoading
              ? html`<sl-skeleton effect="pulse" style="width: 60px; height: 14px;"></sl-skeleton>`
              : useConverted
                ? `${convBal!.converted} ${userRefCode}`
                : this.renderCardAmount(balance, sym, precision, false)}
          </span>
        </div>
      </div>
    `;
  }

  private renderMeasurementCards(
    units: UnitDetail[],
    ledgerStatus: LedgerStatus | null,
    ledgerLoading: boolean,
    unitToTheme: Map<string, string>,
    unitToLaneName: Map<string, string>
  ) {
    const rows = units.map(unit => {
      const key = String(unit.index);
      const sym = unit.unit_symbol ?? "Z";
      const name = unit.unit_name ?? sym;
      const balance = ledgerStatus?.balance?.[key] ?? "0";
      const num = parseFloat(balance || "0");
      const props = getUnytTypeProperties(unit.unit_type);
      const precision = "precision" in props ? (props as { precision: number }).precision : 0;
      const laneName = unitToLaneName.get(key) || "";
      const theme = unitToTheme.get(key) || "";
      return { unit, sym, name, num, precision, laneName, theme };
    });

    const maxVal = Math.max(...rows.map(r => Math.abs(r.num)), 0);

    const heatBg = (val: number, themeHex: string) => {
      if (themeHex) {
        const intensity = maxVal === 0 ? 0 : Math.min(Math.abs(val) / maxVal, 1);
        return this._lightLaneBg(themeHex, intensity);
      }
      if (maxVal === 0) return "#e1e1e1";
      const t = Math.min(Math.abs(val) / maxVal, 1);
      const r = Math.round(225 + (8 - 225) * t);
      const g = Math.round(225 + (79 - 225) * t);
      const b = Math.round(225 + (162 - 225) * t);
      return `rgb(${r}, ${g}, ${b})`;
    };

    const isDarkBg = (val: number, themeHex: string) => {
      if (themeHex) return false;
      if (maxVal === 0) return false;
      return Math.min(Math.abs(val) / maxVal, 1) > 0.25;
    };

    const textColor = (val: number, themeHex: string) => {
      return isDarkBg(val, themeHex) ? "color: #fff;" : "color: var(--sl-color-neutral-800);";
    };

    const laneColor = (themeHex: string, val: number) => {
      const intensity = maxVal === 0 ? 0 : Math.min(Math.abs(val) / maxVal, 1);
      if (intensity < 0.05) return themeHex;
      return isDarkBg(val, themeHex) ? "#fff" : "var(--sl-color-neutral-800)";
    };

    return html`
      <div class="unit-cards-grid">
        ${ledgerLoading
          ? html`<div class="element-card">
              <sl-skeleton effect="pulse" style="width: 56px; height: 68px;"></sl-skeleton>
            </div>`
          : rows.map(r => {
              const measurementFormatted = formatNumberSignificant(
                String(Math.abs(r.num)),
                r.precision
              );
              return html`
                <div
                  class="element-card"
                  style="background: ${heatBg(r.num, r.theme)}; ${textColor(
                    r.num,
                    r.theme
                  )} ${r.theme ? `border-color: ${r.theme};` : ""}"
                >
                  ${r.laneName
                    ? html`<span class="element-lane" style="color: ${laneColor(r.theme, r.num)}"
                        >${r.laneName}</span
                      >`
                    : nothing}
                  <span class="element-symbol">${r.sym}</span>
                  <span class="element-name">${r.name}</span>
                  <span class="element-amount">${measurementFormatted}</span>
                </div>
              `;
            })}
      </div>
    `;
  }

  private _toggleSort(section: string, key: SortKey) {
    if (this._sortKey[section] === key) {
      this._sortDir = {
        ...this._sortDir,
        [section]: this._sortDir[section] === "asc" ? "desc" : "asc",
      };
    } else {
      this._sortKey = { ...this._sortKey, [section]: key };
      this._sortDir = { ...this._sortDir, [section]: "asc" };
    }
  }

  private _sortUnits(
    units: UnitDetail[],
    section: string,
    ledgerStatus: LedgerStatus | null,
    unitToLane: Map<string, string>
  ): UnitDetail[] {
    const key = this._sortKey[section] || "name";
    const dir = this._sortDir[section] || "asc";
    const sorted = [...units].sort((a, b) => {
      switch (key) {
        case "symbol":
          return (a.unit_symbol ?? "").localeCompare(b.unit_symbol ?? "");
        case "name":
          return (a.unit_name ?? "").localeCompare(b.unit_name ?? "");
        case "lane":
          return (unitToLane.get(String(a.index)) ?? "").localeCompare(
            unitToLane.get(String(b.index)) ?? ""
          );
        case "amount": {
          const aVal = parseFloat(ledgerStatus?.balance?.[String(a.index)] ?? "0");
          const bVal = parseFloat(ledgerStatus?.balance?.[String(b.index)] ?? "0");
          return aVal - bVal;
        }
        default:
          return 0;
      }
    });
    return dir === "desc" ? sorted.reverse() : sorted;
  }

  private renderSortControl(section: string) {
    const current = this._sortKey[section] || "name";
    const dir = this._sortDir[section] || "asc";
    const arrow = dir === "asc" ? "arrow_upward" : "arrow_downward";
    const options: { key: SortKey; label: string }[] = [
      { key: "symbol", label: getCopy("symbol") },
      { key: "name", label: getCopy("name") },
      { key: "lane", label: getCopy("lane") },
      { key: "amount", label: getCopy("amount") },
    ];
    return html`
      <div class="sort-buttons">
        ${options.map(
          o => html`
            <button
              class="sort-btn ${current === o.key ? "sort-btn-active" : ""}"
              @click=${() => this._toggleSort(section, o.key)}
            >
              ${o.label}${current === o.key
                ? html`<sl-icon library="material" name="${arrow}"></sl-icon>`
                : nothing}
            </button>
          `
        )}
      </div>
    `;
  }

  private renderAccountOverview() {
    if (!this.unytStore) return nothing;

    const globalUnitsResult = this.unytStore.globalUnits.get();
    const ledgerResult = this.unytStore.ledger.get();
    const creditLimitResult = this.unytStore.creditLimit.get();
    const settingsResult = this.unytStore.agentSettings.get();
    const sheetResult = this.unytStore.latestConversionSheet.get();

    const settingsObj =
      settingsResult?.status === "completed" &&
      Array.isArray(settingsResult.value) &&
      settingsResult.value.length > 0
        ? (settingsResult.value[0] as {
            referenceCurrency?: string;
            showBalancesInPreferredCurrency?: boolean;
            uiMode?: UiMode;
          })
        : null;
    // Already deducted and not spendable, so what is owed is diagnostic rather than
    // a balance, and belongs to the advanced view.
    const showUnpaidFees = showAdvancedFeatures(settingsObj?.uiMode ?? UiMode.Basic);

    const globalDefault = false;
    const userRefCode = (settingsObj?.referenceCurrency ?? "USD").trim().toUpperCase();

    const sheet: ConversionSheetExt | null =
      (sheetResult?.status === "completed" &&
      Array.isArray(sheetResult.value) &&
      sheetResult.value.length > 0
        ? (sheetResult.value as ConversionSheetExt[])[0]
        : null) ?? null;

    const sheetRefCode = referenceUnitCode(sheet?.entry?.reference_unit);

    const units =
      globalUnitsResult?.status === "completed"
        ? (globalUnitsResult.value as Record<number, UnitDetail>)
        : {};
    const ledgerStatus: LedgerStatus | null =
      ledgerResult?.status === "completed" && Array.isArray(ledgerResult.value)
        ? (ledgerResult.value[0] ?? null)
        : null;
    const creditLimitRaw: unknown =
      creditLimitResult?.status === "completed" ? creditLimitResult.value : undefined;
    const creditMap: Record<string, string | number | Record<string, unknown>> =
      Array.isArray(creditLimitRaw) && creditLimitRaw.length > 0
        ? (creditLimitRaw[0] as Record<string, string | number | Record<string, unknown>>)
        : {};

    const unitsList = Object.values(units).sort(
      (a, b) => (a?.index ?? 0) - (b?.index ?? 0)
    ) as UnitDetail[];

    const unitsLoading = globalUnitsResult?.status === "pending";
    const ledgerLoading = ledgerResult?.status !== "completed" || ledgerStatus == null;
    const creditLoading = creditLimitResult?.status !== "completed";

    const monetaryUnits = unitsList.filter(unit => {
      const typeName = getUnytTypeName(unit.unit_type);
      return typeName === "MonetaryUnit";
    });
    const measurementUnits = unitsList.filter(
      unit => getUnytTypeName(unit.unit_type) === "MeasurementUnit"
    );
    const ratedUnits = unitsList.filter(unit => getUnytTypeName(unit.unit_type) === "RatedUnit");

    const availableBalance = this.calculateAvailableBalance(ledgerStatus, creditMap);
    const hasUnits =
      monetaryUnits.length > 0 || measurementUnits.length > 0 || ratedUnits.length > 0;

    if (!hasUnits && !unitsLoading) return nothing;

    const lanesResult = this.unytStore.lanes.get();
    const lanesArr = lanesResult?.status === "completed" ? lanesResult.value : [];
    const unitToLane = new Map<string, string>();
    const unitToTheme = new Map<string, string>();
    const shouldBuildLaneName = measurementUnits.length > 0;
    const unitToLaneName = new Map<string, string>();
    if (Array.isArray(lanesArr)) {
      lanesArr.forEach(lane => {
        const su = lane.definition?.service_units;
        if (su && typeof su === "object") {
          const entries = su instanceof Map ? Array.from(su.entries()) : Object.entries(su);
          entries.forEach(([unitIndex]) => {
            if (!unitToLane.has(unitIndex)) {
              unitToLane.set(unitIndex, lane.basic_properties?.abbreviation || "");
              unitToTheme.set(unitIndex, lane.basic_properties?.theme || "");
              if (shouldBuildLaneName) {
                unitToLaneName.set(
                  unitIndex,
                  lane.basic_properties?.abbreviation ?? lane.basic_properties?.name ?? ""
                );
              }
            }
          });
        }
      });
    }

    requestFallbackRateForSheet(sheet, userRefCode, () => this.requestUpdate());

    return html`
      ${unitsLoading
        ? html`
            <div class="unit-cards-grid">
              <div class="unit-card" style="background: #e1e1e1">
                <sl-skeleton
                  effect="pulse"
                  style="width: 80%; height: 18px; margin-bottom: 8px;"
                ></sl-skeleton>
                <sl-skeleton effect="pulse" style="width: 60%; height: 14px;"></sl-skeleton>
              </div>
            </div>
          `
        : html`
            <div class="unit-sections-row">
              ${monetaryUnits.length > 0
                ? html`
                    <div class="unit-type-group">
                      <div class="unit-type-header">
                        <div class="unit-type-label">${getCopy("units-of-exchange")}</div>
                        ${this.renderSortControl("monetary")}
                      </div>
                      <div class="unit-cards-grid">
                        ${this._sortUnits(monetaryUnits, "monetary", ledgerStatus, unitToLane).map(
                          unit =>
                            this.renderMonetaryUnitCard(
                              unit,
                              ledgerStatus,
                              creditMap,
                              availableBalance,
                              ledgerLoading,
                              creditLoading,
                              this._isCardShowingConverted(unit.index, globalDefault),
                              sheet,
                              userRefCode,
                              sheetRefCode,
                              globalDefault,
                              unitToLane.get(String(unit.index)) || "",
                              unitToTheme.get(String(unit.index)) || "",
                              showUnpaidFees
                            )
                        )}
                      </div>
                    </div>
                  `
                : nothing}
              ${measurementUnits.length > 0
                ? html`
                    <div class="unit-type-group">
                      <div class="unit-type-header">
                        <div class="unit-type-label">${getCopy("units-of-measure")}</div>
                        ${this.renderSortControl("measurement")}
                      </div>
                      ${this.renderMeasurementCards(
                        this._sortUnits(measurementUnits, "measurement", ledgerStatus, unitToLane),
                        ledgerStatus,
                        ledgerLoading,
                        unitToTheme,
                        unitToLaneName
                      )}
                    </div>
                  `
                : nothing}
            </div>
            ${ratedUnits.length > 0
              ? html`
                  <div class="unit-type-group">
                    <div class="unit-type-header">
                      <div class="unit-type-label">${getUnitTypeCopy("rated_unit")}</div>
                      ${this.renderSortControl("rated")}
                    </div>
                    <div class="unit-cards-grid">
                      ${this._sortUnits(ratedUnits, "rated", ledgerStatus, unitToLane).map(unit =>
                        this.renderSimpleUnitCard(
                          unit,
                          ledgerStatus,
                          ledgerLoading,
                          getCopy("rating"),
                          this._isCardShowingConverted(unit.index, globalDefault),
                          sheet,
                          userRefCode,
                          sheetRefCode,
                          globalDefault,
                          unitToLane.get(String(unit.index)) || "",
                          unitToTheme.get(String(unit.index)) || ""
                        )
                      )}
                    </div>
                  </div>
                `
              : nothing}
          `}
    `;
  }

  static override styles = [
    sharedStyles,
    customStyles,
    css`
      :host {
        display: block;
      }

      .dropdown-panel {
        color: white;
        max-height: 0;
        opacity: 0;
        overflow: hidden;
        transition:
          max-height 0.25s cubic-bezier(0.4, 0, 0.2, 1),
          opacity 0.18s cubic-bezier(0.4, 0, 0.2, 1),
          margin-bottom 0.25s cubic-bezier(0.4, 0, 0.2, 1);
      }

      .dropdown-panel.open {
        max-height: calc(100vh - 68px);
        opacity: 1;
        overflow-y: auto;
        margin-bottom: 8px;
        transition:
          max-height 0.4s cubic-bezier(0.25, 0.1, 0.25, 1),
          opacity 0.3s cubic-bezier(0.25, 0.1, 0.25, 1),
          margin-bottom 0.4s cubic-bezier(0.25, 0.1, 0.25, 1);
      }

      .dropdown-inner {
        padding: 16px 30px;
        gap: 8px;
        display: flex;
        flex-direction: column;
        background: rgba(12, 12, 18, 0.33);
        border-radius: 12px;
      }

      .section-account {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .section-header {
        font-size: 16px;
        font-weight: 700;
      }

      sl-divider {
        --spacing: var(--sl-spacing-small);
      }

      /* --- Account Overview card styles --- */

      .unit-sections-row {
        display: flex;
        flex-wrap: wrap;
        gap: 12px 60px;
        align-items: flex-start;
      }

      .unit-type-group {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin-top: 6px;
      }

      @media (min-width: 678px) {
        .unit-type-group {
          min-width: 460px;
        }
      }

      .unit-type-header {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 0;
        border-bottom: 1px solid var(--gray-5);
      }

      .unit-type-label {
        font-size: 12px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--sl-color-neutral-400);
      }

      .sort-buttons {
        display: flex;
        gap: 4px;
        margin-left: auto;
      }

      .sort-btn {
        all: unset;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 2px;
        padding: 1px 6px;
        font-size: 10px;
        font-weight: 500;
        border-radius: 4px;
        color: var(--sl-color-neutral-400);
        background: transparent;
        border: 1px solid var(--sl-color-neutral-600);
        transition:
          background 0.15s,
          color 0.15s;
      }

      .sort-btn:hover {
        color: var(--sl-color-neutral-200);
        background: var(--sl-color-neutral-700);
      }

      .sort-btn-active {
        color: var(--sl-color-neutral-100);
        background: var(--sl-color-neutral-700);
        border-color: var(--sl-color-neutral-400);
      }

      .sort-btn sl-icon {
        font-size: 10px;
      }

      .unit-cards-grid {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
      }

      .unit-card {
        overflow: hidden;
        border: 1px solid rgba(0, 0, 0, 0.08);
        border-radius: 10px;
        padding: 12px 16px;
        display: flex;
        flex-direction: column;
        gap: 4px;
        width: 14rem;
        flex: 0 0 14rem;
      }

      .unit-card sl-divider {
        --spacing: var(--sl-spacing-2x-small);
        --color: var(--sl-color-neutral-700);
      }

      .unit-card-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 15px;
        font-weight: 700;
        color: var(--sl-color-neutral-800);
      }

      .unit-card-lane {
        margin-left: auto;
        font-size: 12px;
        font-weight: 400;
        color: var(--sl-color-neutral-500);
      }

      .element-card {
        background: #e1e1e1;
        border: 1px solid rgba(0, 0, 0, 0.08);
        border-radius: 6px;
        padding: 4px 6px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        width: 78px;
        gap: 0px;
        color: var(--sl-color-neutral-800);
      }

      .element-amount {
        align-self: flex-start;
        font-size: 11px;
        font-weight: 700;
        color: inherit;
        opacity: 0.7;
        font-variant-numeric: tabular-nums;
      }

      .element-symbol {
        align-self: flex-start;
        font-size: medium;
        font-weight: 500;
        color: inherit;
        line-height: 1.1;
      }

      .element-name {
        align-self: flex-start;
        font-size: 11px;
        color: inherit;
        opacity: 0.65;
        text-align: center;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .element-lane {
        align-self: flex-start;
        font-size: 10px;
        font-weight: 600;
        color: inherit;
        opacity: 0.6;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .swap-icon {
        font-size: 16px;
        cursor: pointer;
        color: var(--sl-color-neutral-800);
        transition: opacity 0.15s ease;
      }

      .swap-icon:hover {
        opacity: 0.7;
      }

      .unit-card sl-tooltip {
        --sl-tooltip-background-color: #333;
        --sl-tooltip-color: #fff;
      }

      .unit-card sl-tooltip::part(body) {
        background: #333;
        color: #fff;
      }

      .unit-card-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 12px;
        gap: 8px;
      }

      .unit-card-row-balance {
        font-weight: 700;
        font-size: 13px;
      }

      .unit-card-row-balance .unit-card-value {
        font-weight: 700;
      }

      .unit-card-row-proposed {
        padding-bottom: 6px;
        border-bottom: 1px solid #52525ba1;
        margin-bottom: 4px;
      }

      .unit-card-label {
        color: var(--sl-color-neutral-700);
        white-space: nowrap;
      }

      .unit-card-value {
        font-weight: 500;
        color: var(--sl-color-neutral-800);
        text-align: right;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
        min-width: 80px;
      }

      .credit-value {
        color: var(--unyt-credit-text);
      }

      .proposed-value {
        color: var(--unyt-debit-text);
      }

      .available-value {
        color: var(--sl-color-primary-600);
      }

      @media (max-width: 425px) {
        .dropdown-inner {
          padding: 16px;
        }

        .unit-cards-grid {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 8px;
        }

        .unit-card {
          width: auto;
          padding: 10px;
        }

        .unit-card-header {
          font-size: 14px;
        }

        .unit-card-row {
          flex-wrap: wrap;
          column-gap: 6px;
        }

        .unit-card-value {
          min-width: 0;
          margin-left: auto;
        }

        /* A 44px tall hit area around each 28px chip. */
        .sort-btn {
          position: relative;
        }

        .sort-btn::after {
          content: "";
          position: absolute;
          inset: -8px -2px;
        }
      }
    `,
  ];

  override render() {
    return html`
      <div class="dropdown-panel ${this.isOpen ? "open" : ""}">
        <div class="dropdown-inner">
          <div class="section-account">${this.renderAccountOverview()}</div>
        </div>
      </div>
    `;
  }
}
