import "@shoelace-style/shoelace/dist/components/skeleton/skeleton.js";
import "@shoelace-style/shoelace/dist/components/tooltip/tooltip.js";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { getCopy } from "../../copy/copy";
import { getUnitTypeCopy } from "../../copy/unit-types";
import { UnitDetail, getUnytTypeName, getUnytTypeProperties } from "../../types/lane";
import { LedgerStatus } from "../../types/transactions";
import {
  formatNumber,
  abbreviateNumber,
  formatNumberSignificant,
  splitFormattedAmount,
  addDecimalStrings,
} from "../../utils/formatters";
import { transactionStyles } from "./shared/transaction-table-css";

@customElement("account-overview-cards")
export class AccountOverviewCards extends LitElement {
  @property({ attribute: false }) units: UnitDetail[] = [];
  @property({ attribute: false }) ledgerStatus: LedgerStatus | null = null;
  @property({ attribute: false })
  creditMap: Record<string, string | number | Record<string, unknown>> = {};
  @property({ type: Boolean }) unitsLoading: boolean = false;
  @property({ type: Boolean }) ledgerLoading: boolean = false;
  @property({ type: Boolean }) creditLoading: boolean = false;
  @property({ type: Boolean }) isMobileNarrow: boolean = false;

  static override styles = [
    transactionStyles,
    css`
      :host {
        display: block;
      }

      .account-overview-cards-grid {
        display: grid;
        grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
        gap: 16px;
      }

      .overview-card {
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: 8px;
        background: var(--sl-color-neutral-0);
        overflow: hidden;
      }

      .overview-card-title {
        padding: 10px 14px;
        border-bottom: 1px solid var(--sl-color-neutral-200);
        background: var(--unyt-table-header-color);
        font-size: 14px;
        font-weight: 600;
        color: var(--sl-color-neutral-700);
        text-align: center;
      }

      .overview-card table {
        margin: 0;
        border-radius: 0;
      }

      .overview-card .account-overview-table thead,
      .overview-card .account-overview-table tbody tr {
        display: table;
        width: 100%;
        table-layout: fixed;
      }

      .overview-card .account-overview-table thead th {
        background: var(--unyt-table-header-bg);
        color: var(--sl-color-neutral-700);
      }

      .overview-card .account-overview-table thead th.account-overview-first-col {
        text-align: center;
      }

      .overview-card .account-overview-table tbody {
        display: block;
        max-height: calc(var(--account-overview-visible-rows) * var(--account-overview-row-height));
        overflow-y: auto;
        overflow-x: hidden;
        scrollbar-width: thin;
        scrollbar-color: var(--sl-color-neutral-300) transparent;
      }

      .overview-card .account-overview-table tbody::-webkit-scrollbar {
        width: 6px;
      }

      .overview-card .account-overview-table tbody::-webkit-scrollbar-track {
        background: transparent;
      }

      .overview-card .account-overview-table tbody::-webkit-scrollbar-thumb {
        background: var(--sl-color-neutral-300);
        border-radius: 999px;
      }

      .overview-card .account-overview-table tbody::-webkit-scrollbar-thumb:hover {
        background: var(--sl-color-neutral-400);
      }

      /* Decimal-aligned amounts: integer part right-aligned, decimal part fixed width so decimal points line up */
      .amount-aligned {
        display: inline-flex;
        font-variant-numeric: tabular-nums;
        align-items: baseline;
      }
      .amount-aligned .amount-int {
        text-align: right;
        min-width: 10ch;
        display: inline-block;
      }
      .amount-aligned .amount-dec {
        min-width: 7ch;
        text-align: left;
        display: inline-block;
      }

      .overview-card-monetary_unit {
        grid-column: 1;
        grid-row: 1;
      }

      .overview-card-measurement {
        grid-column: 2;
        grid-row: 1;
      }

      .overview-card-rated_unit {
        grid-column: 1;
        grid-row: 2;
      }

      .overview-card-nameable_unit {
        grid-column: 2;
        grid-row: 2;
      }

      .overview-card-full-width {
        grid-column: 1 / -1;
      }

      .simple-card-table .c1 {
        width: 60%;
      }

      .simple-card-table .c2 {
        width: 40%;
      }

      .nameable_unit-coming-soon {
        min-height: 168px;
        display: flex;
        align-items: center;
        justify-content: center;
        color: var(--sl-color-neutral-500);
        font-size: 14px;
      }

      .account-overview-unit-name {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .account-overview-table td .amount {
        white-space: nowrap;
      }

      .tooltip-target {
        display: inline-block;
        max-width: 100%;
      }

      .account-overview-table tbody td {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .account-overview-table tbody td.account-overview-unit-cell {
        white-space: normal;
        text-align: center;
      }

      @media (max-width: 1024px) {
        .account-overview-cards-grid {
          grid-template-columns: 1fr;
        }

        .overview-card-monetary_unit,
        .overview-card-measurement,
        .overview-card-rated_unit,
        .overview-card-nameable_unit {
          grid-column: 1;
          grid-row: auto;
        }
      }
    `,
  ];

  private getCreditForUnit(unitIndex: string): string {
    const raw = this.creditMap[unitIndex];
    if (raw == null) return "0";
    if (typeof raw === "object") return String(Object.values(raw)[0] ?? "0");
    return String(raw);
  }

  private calculateAvailableBalance(): Record<string, string> {
    const ledger = this.ledgerStatus;
    if (!ledger) return {};
    const available: Record<string, string> = {};
    const keys = new Set([
      ...Object.keys(ledger.balance || {}),
      ...Object.keys(ledger.proposed_balance || {}),
    ]);
    for (const k of keys) {
      available[k] = addDecimalStrings(
        ledger.balance?.[k] || "0",
        ledger.proposed_balance?.[k] || "0",
        this.getCreditForUnit(k) || "0"
      );
    }
    return available;
  }

  /** Max decimal places for the unit (MonetaryUnit/MeasurementUnit), or undefined to use significant only. */
  private getUnitMaxDecimals(unit: UnitDetail | undefined): number | undefined {
    if (!unit) return undefined;
    try {
      const props = getUnytTypeProperties(unit.unit_type);
      return "precision" in props ? props.precision : undefined;
    } catch {
      return undefined;
    }
  }

  private formatAccountAmount(
    val: string,
    unitSymbol: string,
    includeSign = true,
    unit?: UnitDetail
  ) {
    const v = String(val ?? "0").trim() || "0";
    const isNeg = v.startsWith("-");
    const abs = isNeg ? v.slice(1) : v;
    const num = parseFloat(abs);
    const isZero = num === 0;
    const sign = includeSign && !isZero ? (isNeg ? "-" : "+") : "";
    const maxDec = this.getUnitMaxDecimals(unit);
    const formatted = formatNumberSignificant(abs, maxDec);
    const { integerPart, decimalPart } = splitFormattedAmount(formatted);
    return html`<span class="amount amount-aligned">
      <span class="amount-int">${sign}${integerPart}</span
      ><span class="amount-dec">${decimalPart}</span>
      <span class="unit-symbol">${unitSymbol}</span>
    </span>`;
  }

  private formatAccountAmountPlain(
    val: string,
    unitSymbol: string,
    includeSign = true,
    unit?: UnitDetail
  ): string {
    const v = String(val ?? "0").trim() || "0";
    const isNeg = v.startsWith("-");
    const abs = isNeg ? v.slice(1) : v;
    const num = parseFloat(abs);
    const isZero = num === 0;
    const sign = includeSign && !isZero ? (isNeg ? "-" : "+") : "";
    const maxDec = this.getUnitMaxDecimals(unit);
    return `${sign}${formatNumberSignificant(abs, maxDec)} ${unitSymbol}`;
  }

  private renderTooltip(content: string, target: unknown) {
    return html`<sl-tooltip content=${content}
      ><span class="tooltip-target">${target}</span></sl-tooltip
    >`;
  }

  private formatTruncatedAmountPlain(val: string, unitSymbol: string): string {
    const abs = String(val || "0").replace(/^[+-]/, "");
    const { display } = abbreviateNumber(abs, 10);
    return `${display} ${unitSymbol}`;
  }

  private renderSkeletonRows(colspan: number) {
    return Array.from({ length: 3 }).map(
      () =>
        html`<tr>
          <td class="c1" colspan=${colspan}>
            <sl-skeleton
              effect="pulse"
              style="width: 60%; height: 18px; display: inline-block;"
            ></sl-skeleton>
          </td>
        </tr>`
    );
  }

  private renderUnitCell(unit: UnitDetail, sym: string) {
    const typeLabel = getUnitTypeCopy(getUnytTypeName(unit.unit_type));
    const tooltip = `${unit?.unit_name ?? ""} (${sym}): ${typeLabel}`;
    return html`<td class="c1 account-overview-unit-cell">
      ${this.renderTooltip(tooltip, html`<div class="account-overview-unit-name">${sym}</div>`)}
    </td>`;
  }

  private renderMonetaryUnitCard(
    units: UnitDetail[],
    availableBalance: Record<string, string>,
    className = ""
  ) {
    return html`<section class="overview-card overview-card-monetary_unit ${className}">
      <div class="overview-card-title">${getCopy("monetary_unit")}</div>
      <table class="transactions-table account-overview-table">
        <thead>
          <tr>
            <th class="c1 account-overview-first-col">
              ${this.renderTooltip(
                getCopy("unit-name-unit-code"),
                getCopy("unit-name-code-mobile")
              )}
            </th>
            <th class="c2 right">
              ${this.renderTooltip(getCopy("current-balance"), getCopy("current-bal-mobile"))}
            </th>
            <th class="c2 right">
              ${this.renderTooltip(
                getCopy("credit-limit"),
                html`<span class="account-overview-sign account-overview-credit-sign">+</span
                  >${getCopy("credit-limit")}`
              )}
            </th>
            <th class="c2 right">
              ${this.renderTooltip(
                getCopy("proposed"),
                html`<span class="account-overview-sign account-overview-proposed-sign">-</span
                  >${getCopy("proposed-mobile")}`
              )}
            </th>
            <th class="c2 right">
              ${this.renderTooltip(
                getCopy("available-balance"),
                html`<span class="account-overview-sign account-overview-avail-sign">=</span
                  >${getCopy("avail-bal-mobile")}`
              )}
            </th>
          </tr>
        </thead>
        <tbody>
          ${this.unitsLoading
            ? this.renderSkeletonRows(5)
            : units.map((unit: UnitDetail) => {
                const key = String(unit.index);
                const balance = this.ledgerStatus?.balance?.[key] ?? "0";
                const proposed = this.ledgerStatus?.proposed_balance?.[key] ?? "0";
                const available = availableBalance[key] ?? "0";
                const credit = this.getCreditForUnit(key);
                const sym = unit?.unit_symbol ?? "Z";
                return html`
                  <tr>
                    ${this.renderUnitCell(unit, sym)}
                    <td class="c2 right">
                      ${this.ledgerLoading
                        ? html`<sl-skeleton
                            effect="pulse"
                            style="width: 60%; height: 18px; display: inline-block;"
                          ></sl-skeleton>`
                        : this.renderTooltip(
                            this.formatAccountAmountPlain(balance, sym, true, unit),
                            this.formatAccountAmount(balance, sym, true, unit)
                          )}
                    </td>
                    <td class="c2 right">
                      ${this.creditLoading
                        ? html`<sl-skeleton
                            effect="pulse"
                            style="width: 60%; height: 18px; display: inline-block;"
                          ></sl-skeleton>`
                        : this.renderTooltip(
                            `${String(credit).replace(/^[+-]/, "")} ${sym}`,
                            this.formatTruncatedAmountPlain(credit, sym)
                          )}
                    </td>
                    <td class="c2 right">
                      ${this.ledgerLoading
                        ? html`<sl-skeleton
                            effect="pulse"
                            style="width: 60%; height: 18px; display: inline-block;"
                          ></sl-skeleton>`
                        : this.renderTooltip(
                            this.formatAccountAmountPlain(proposed, sym, false, unit),
                            this.formatAccountAmount(proposed, sym, false, unit)
                          )}
                    </td>
                    <td class="c2 right">
                      ${this.ledgerLoading || this.creditLoading
                        ? html`<sl-skeleton
                            effect="pulse"
                            style="width: 60%; height: 18px; display: inline-block;"
                          ></sl-skeleton>`
                        : this.renderTooltip(
                            this.formatAccountAmountPlain(available, sym, true, unit),
                            this.formatAccountAmount(available, sym, true, unit)
                          )}
                    </td>
                  </tr>
                `;
              })}
        </tbody>
      </table>
    </section>`;
  }

  private renderSingleBalanceCard(
    className: string,
    titleKey: string,
    valueKey: string,
    units: UnitDetail[]
  ) {
    return html`<section class="overview-card ${className}">
      <div class="overview-card-title">${getCopy(titleKey)}</div>
      <table class="transactions-table account-overview-table simple-card-table">
        <thead>
          <tr>
            <th class="c1 account-overview-first-col">
              ${this.renderTooltip(
                getCopy("unit-name-unit-code"),
                this.isMobileNarrow
                  ? getCopy("unit-name-code-mobile")
                  : getCopy("unit-name-unit-code")
              )}
            </th>
            <th class="c2 right">${this.renderTooltip(getCopy(valueKey), getCopy(valueKey))}</th>
          </tr>
        </thead>
        <tbody>
          ${this.unitsLoading
            ? this.renderSkeletonRows(2)
            : units.map((unit: UnitDetail) => {
                const key = String(unit.index);
                const balance = this.ledgerStatus?.balance?.[key] ?? "0";
                const sym = unit?.unit_symbol ?? "Z";
                return html`<tr>
                  ${this.renderUnitCell(unit, sym)}
                  <td class="c2 right">
                    ${this.ledgerLoading
                      ? html`<sl-skeleton
                          effect="pulse"
                          style="width: 60%; height: 18px; display: inline-block;"
                        ></sl-skeleton>`
                      : this.renderTooltip(
                          this.formatAccountAmountPlain(balance, sym, false, unit),
                          this.formatAccountAmount(balance, sym, false, unit)
                        )}
                  </td>
                </tr>`;
              })}
        </tbody>
      </table>
    </section>`;
  }

  override render() {
    const monetary_unitUnits = this.units.filter(unit => {
      const typeName = getUnytTypeName(unit.unit_type);
      return typeName === "MonetaryUnit";
    });
    const measurementUnits = this.units.filter(
      unit => getUnytTypeName(unit.unit_type) === "MeasurementUnit"
    );
    const rated_unitUnits = this.units.filter(
      unit => getUnytTypeName(unit.unit_type) === "RatedUnit"
    );
    const nameable_unitUnits = this.units.filter(
      unit => getUnytTypeName(unit.unit_type) === "NameableUnit"
    );
    const availableBalance = this.calculateAvailableBalance();

    const showMonetaryUnit = monetary_unitUnits.length > 0;
    const showMeasurement = measurementUnits.length > 0;
    const showRatedUnit = rated_unitUnits.length > 0;
    const showNameableUnit = nameable_unitUnits.length > 0;
    const topRowSingle = showMonetaryUnit !== showMeasurement;
    const bottomRowSingle = showRatedUnit !== showNameableUnit;

    if (!showMonetaryUnit && !showMeasurement && !showRatedUnit && !showNameableUnit) {
      return nothing;
    }

    return html`
      <div class="account-overview-cards-grid">
        ${showMonetaryUnit
          ? this.renderMonetaryUnitCard(
              monetary_unitUnits,
              availableBalance,
              topRowSingle ? "overview-card-full-width" : ""
            )
          : nothing}
        ${showMeasurement
          ? this.renderSingleBalanceCard(
              `overview-card-measurement ${topRowSingle ? "overview-card-full-width" : ""}`,
              "measurement",
              "amount",
              measurementUnits
            )
          : nothing}
        ${showRatedUnit
          ? this.renderSingleBalanceCard(
              `overview-card-rated_unit ${bottomRowSingle ? "overview-card-full-width" : ""}`,
              "rated_unit",
              "rating",
              rated_unitUnits
            )
          : nothing}
        ${showNameableUnit
          ? html`<section
              class="overview-card overview-card-nameable_unit ${bottomRowSingle
                ? "overview-card-full-width"
                : ""}"
            >
              <div class="overview-card-title">${getCopy("nameable_unit")}</div>
              <div class="nameable_unit-coming-soon">${getCopy("coming-soon")}</div>
            </section>`
          : nothing}
      </div>
    `;
  }
}
