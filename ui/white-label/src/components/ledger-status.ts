import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/tooltip/tooltip.js";
import { css, html, nothing } from "lit";
import { UnytStore, LiveLitElement } from "../services/client/signal-store/store";
import { customElement, state } from "lit/decorators.js";
import { LedgerStatus } from "../services";
import { UnitDetail } from "../types/lane";
import { connectionService } from "../services/client/connection-service";
import { getSheetRateToCurrency } from "../constants/fiat-currencies";
import {
  getCachedFxRate,
  requestFallbackRate,
  referenceUnitCode,
} from "../services/fx-rates-service";
import { getCopy } from "../copy/copy";
import { registerForLocaleRefresh } from "../copy/locale-refresh";
import type { ConversionSheetExt } from "../types/conversion";
import {
  formatNumber,
  formatNumberExact,
  addDecimalStrings,
  getUnitPrecision,
} from "../utils/formatters";

type SheetRate =
  | { readonly kind: "rate"; readonly value: number }
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "pending" };

type BalanceConversion =
  | { readonly state: "converted"; readonly value: number; readonly code: string }
  | { readonly state: "no-rate" }
  | { readonly state: "sheet-unreadable" }
  | { readonly state: "sheet-pending" };

type BalanceNote = { readonly icon: "info" | "warning" | "pending"; readonly message: string };

/** Why the balance beside it is the base unit. A converted balance is not annotated. */
function noteFor(state: Exclude<BalanceConversion["state"], "converted">): BalanceNote {
  switch (state) {
    case "sheet-pending":
      return { icon: "pending", message: getCopy("balance-conversion-loading") };
    case "sheet-unreadable":
      return { icon: "warning", message: getCopy("balance-conversion-unreadable") };
    case "no-rate":
      return { icon: "info", message: getCopy("balance-not-converted") };
  }
}

function unconvertedFrom(sheetRate: SheetRate): BalanceConversion {
  switch (sheetRate.kind) {
    case "pending":
      return { state: "sheet-pending" };
    case "unreadable":
      return { state: "sheet-unreadable" };
    case "rate":
    case "absent":
      return { state: "no-rate" };
  }
}

/**
 * Throwing rather than classifying would take the balance off the screen or freeze it at the last
 * figure, and this is a Tauri and Android build with no reporter and no console to open. The log is
 * the only place the exception's own text exists.
 */
function readSheetRate(sheet: ConversionSheetExt | null, targetCode: string): SheetRate {
  try {
    const rate = getSheetRateToCurrency(sheet, targetCode);
    return rate == null ? { kind: "absent" } : { kind: "rate", value: rate };
  } catch (error) {
    console.error("The conversion sheet's rates could not be read:", sheet?.hash, error);
    return { kind: "unreadable" };
  }
}

function convertBalance(
  rawBalance: number,
  sheet: ConversionSheetExt | null,
  sheetRefCode: string,
  userRefCode: string,
  sheetRate: SheetRate
): BalanceConversion {
  const unconverted = unconvertedFrom(sheetRate);

  const unitData = sheet?.entry?.data?.["0"];
  if (!unitData) return unconverted;

  // The oracle publishes every price as a positive decimal string, so anything else is a sheet the
  // app cannot read rather than a price it does not have.
  const price = Number.parseFloat(unitData.current_price);
  if (!Number.isFinite(price) || price <= 0) {
    console.error("The conversion sheet's base unit price could not be read:", unitData);
    return { state: "sheet-unreadable" };
  }

  const valueInSheetRef = rawBalance * price;
  if (sheetRate.kind === "rate") {
    return { state: "converted", value: valueInSheetRef * sheetRate.value, code: userRefCode };
  }

  const fallbackRate = getCachedFxRate(sheetRefCode, userRefCode);
  if (fallbackRate != null) {
    return { state: "converted", value: valueInSheetRef * fallbackRate, code: userRefCode };
  }

  return unconverted;
}

@customElement("ledger-status")
export class LedgerStatusComponent extends LiveLitElement {
  @state() private _hasConnected: boolean = false;
  private _unsubLocale: (() => void) | null = null;

  private get unytStore(): UnytStore | null {
    return connectionService.unytStore || null;
  }

  /**
   * Not requestFallbackRateForSheet: the sheet is read once, through readSheetRate, so a malformed
   * one is classified rather than thrown into a render.
   */
  private _maybeFetchFallbackRate(
    sheetRefCode: string,
    userRefCode: string,
    sheet: ConversionSheetExt | null,
    sheetRate: SheetRate
  ): void {
    if (!sheet?.entry?.reference_unit) return;
    if (sheetRate.kind === "rate") return;
    requestFallbackRate(sheetRefCode, userRefCode, () => this.requestUpdate());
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

  static override styles = css`
    :host {
      display: inline-flex;
      align-items: center;
      white-space: nowrap;
      font-weight: 510;
    }

    .balance-unit {
      margin-left: 4px;
    }

    .loading {
      font-size: 12px;
      opacity: 0.7;
    }

    .conversion-note {
      margin-left: 4px;
      font-size: 14px;
      color: var(--sl-color-neutral-500);
    }
  `;

  override render() {
    if (!this._hasConnected || !connectionService.unytStore) return html``;

    const ledgerResult = this.unytStore!.ledger.get();
    const globalUnitsResult = this.unytStore!.globalUnits.get();

    const ledgerStatus =
      ledgerResult?.status === "completed"
        ? ((ledgerResult.value as LedgerStatus[])[0] ?? null)
        : null;

    const units =
      globalUnitsResult?.status === "completed" ? (globalUnitsResult.value as UnitDetail[]) : [];

    const baseUnitDetail = units.find(unit => unit.index === 0);
    const baseUnit = baseUnitDetail || {
      index: 0,
      unit_symbol: "Z",
      unit_name: "Z",
      unit_description: "Z",
      color: "var(--sl-color-primary-600)",
    };

    const calculateAvailableBalance = (balance: any, proposedBalance?: any): any => {
      const available: any = {};
      const allUnitKeys = new Set([
        ...Object.keys(balance || {}),
        ...(proposedBalance ? Object.keys(proposedBalance) : []),
      ]);

      for (const unitKey of allUnitKeys) {
        available[unitKey] = addDecimalStrings(
          balance?.[unitKey] || "0",
          proposedBalance?.[unitKey] || "0"
        );
      }

      return available;
    };

    const availableBalance = ledgerStatus
      ? calculateAvailableBalance(ledgerStatus.balance, ledgerStatus.proposed_balance)
      : { "0": "0" };

    if (ledgerResult?.status === "pending") {
      return html`<span class="loading">...</span>`;
    }

    const renderBaseUnit = (note?: BalanceNote) => html`
      <span class="balance-value"
        >${formatNumberExact(
          availableBalance?.["0"] || "0",
          getUnitPrecision(baseUnitDetail)
        )}</span
      >
      <span class="balance-unit">${baseUnit.unit_symbol}</span>
      ${note
        ? html`<sl-tooltip content=${note.message} placement="bottom" hoist>
            <sl-icon
              library="material"
              name=${note.icon}
              label=${note.message}
              class="conversion-note"
            ></sl-icon>
          </sl-tooltip>`
        : nothing}
    `;

    const settingsResult = this.unytStore!.agentSettings.get();

    const settingsObj =
      settingsResult?.status === "completed" &&
      Array.isArray(settingsResult.value) &&
      settingsResult.value.length > 0
        ? (settingsResult.value[0] as {
            referenceCurrency?: string;
            showBalancesInPreferredCurrency?: boolean;
          })
        : null;

    const showConverted = settingsObj?.showBalancesInPreferredCurrency ?? false;

    if (!showConverted) return renderBaseUnit();

    const sheetResult = this.unytStore!.latestConversionSheet.get();

    const sheet: ConversionSheetExt | null =
      (sheetResult?.status === "completed" &&
      Array.isArray(sheetResult.value) &&
      sheetResult.value.length > 0
        ? (sheetResult.value as ConversionSheetExt[])[0]
        : null) ?? null;

    const userRefCode: string = (settingsObj?.referenceCurrency ?? "USD").trim().toUpperCase();

    const sheetRefCode: string = referenceUnitCode(sheet?.entry?.reference_unit);

    const rawBalance = parseFloat(availableBalance?.["0"] || "0");
    const sheetRate: SheetRate =
      sheetResult?.status === "pending" ? { kind: "pending" } : readSheetRate(sheet, userRefCode);
    const conversion = convertBalance(rawBalance, sheet, sheetRefCode, userRefCode, sheetRate);

    this._maybeFetchFallbackRate(sheetRefCode, userRefCode, sheet, sheetRate);

    if (conversion.state === "converted") {
      return html`
        <span class="balance-value">${formatNumber(conversion.value, 2)}</span>
        <span class="balance-unit">${conversion.code}</span>
      `;
    }

    return renderBaseUnit(noteFor(conversion.state));
  }
}
