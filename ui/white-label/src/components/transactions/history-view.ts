import { AppClient, encodeHashToBase64 } from "@holochain/client";
import { customElement, query, state } from "lit/decorators.js";
import { css, html } from "lit";
import { laneService, transactionService } from "../../services";

import { type UnytStore } from "../../services/client/signal-store/store";
import { connectionService } from "../../services/client/connection-service";
import { sharedStyles } from "../../styles/global-css";
import { customStyles } from "../../styles/custom-css";
import { LiveLitElement } from "../../services/client/signal-store/store";
import { Transaction } from "../../types/transactions";
import { TableType } from "../../utils/general";
import {
  getNoteFromTransaction,
  getSmartAgreementTitle,
  formatAgreementDisplayTitle,
  getLaneDefsFromTransaction,
  getAllParties,
} from "../../utils/transaction-helpers";
import { UnitDetail } from "../../types/lane";
import { createCSVExporter } from "../../utils/csv-exporter";
import { ResponsiveController } from "../../utils/responsive-controller";
import "@shoelace-style/shoelace/dist/components/tooltip/tooltip.js";
import "./modals/transaction-view";
import "./shared/history-table-v2";
import type { HistoryTableV2 } from "./shared/history-table-v2";
import { transactionStyles } from "./shared/transaction-table-css";
import { adjustSmartEllipsis, extractBadgeText } from "./shared/shared-render";
import { SlInputElement } from "../../types/global";
import { HeldContactsScope } from "../../services/db/held-contacts";
import { agentSettingsDB } from "../../services/db/agent-settings-db";
import { fillCopy, getCopy } from "../../copy/copy";
import { toUserError } from "../../utils/formatters";
import type { SaveOutcome } from "../../utils/platform";
import { commandErrorKind } from "../../types/runtime";
import { registerForLocaleRefresh } from "../../copy/locale-refresh";
import "../error-message";

@customElement("history-view")
export class HistoryView extends LiveLitElement {
  private _responsive = new ResponsiveController(this);
  @query("history-table-v2") private _historyTableV2!: HistoryTableV2;
  @state() private _hasConnected = false;
  @state() private _currentTransaction: Transaction | null = null;
  @state() private _showTransactionDialog = false;
  @state() private _toastMessage: [string, string] | null = null;
  @state() private _toastVariant: "error" | "success" = "error";
  @state() private _contacts: { name: string; pubkey: string }[] = [];
  private _heldScope = new HeldContactsScope();

  private get _heldContacts(): { name: string; pubkey: string }[] {
    return this._heldScope.stale ? [] : this._contacts;
  }
  @state() private _setName: string = "Me";
  @state() private _showFilters: boolean = false;
  @state() private _unsubLocale: (() => void) | null = null;
  @state() private _isRotating: boolean = false;
  private _hasAutoOpenedFilters: boolean = false;
  @state() private _filters: Record<string, string> = {
    filterText: "",
    filterUnit: "",
    filterParty: "",
    filterDate: "",
  };

  get client(): AppClient {
    return connectionService.client!;
  }

  get unytStore(): UnytStore {
    return connectionService.unytStore!;
  }
  private csvExporter: any = null;

  override connectedCallback() {
    super.connectedCallback();
    this._hasConnected = true;
    this._unsubLocale = registerForLocaleRefresh(this);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._hasConnected = false;
    this._unsubLocale?.();
  }

  private _onHistoryLoaded() {
    const txCount = this._historyTableV2?.allTransactions?.length ?? 0;
    if (txCount > 0 && !this._hasAutoOpenedFilters) {
      this._showFilters = true;
      this._hasAutoOpenedFilters = true;
    }
  }

  override updated(changedProperties: Map<string, any>) {
    super.updated(changedProperties);

    if (changedProperties.has("client") || changedProperties.has("_hasConnected")) {
      this._updateContactsAndName();
    }
    requestAnimationFrame(() => {
      if (this.renderRoot) adjustSmartEllipsis(this.renderRoot as ShadowRoot);
    });
  }

  private async _updateContactsAndName() {
    try {
      this._contacts = await this._heldScope.load();
      const agentSettings = await agentSettingsDB.getSettings();
      this._setName = agentSettings.name || getCopy("me");
    } catch (err) {
      console.error("Failed to load contacts/name:", err);
    }
  }

  private async _resetFilters() {
    this._isRotating = true;
    this._filters = {
      filterText: "",
      filterUnit: "",
      filterParty: "",
      filterDate: "",
    };

    transactionService.invalidateTransactionCache();
    await this._historyTableV2?.refreshAll();

    setTimeout(() => {
      this._isRotating = false;
    }, 600);
    this.requestUpdate();
  }

  static override styles = [
    sharedStyles,
    transactionStyles,
    css`
      #end-of-history {
        margin-top: 1rem;
        padding-bottom: 1rem;
        width: 100%;
        text-align: center;
        color: var(--sl-color-neutral-500);
        font-size: 0.9rem;
      }
      #load-more-button {
        width: 100%;
        margin-bottom: 1rem;
      }
      #load-more-button::part(base) {
        background-color: var(--sl-color-neutral-400);
        border-color: var(--sl-color-neutral-300);
        color: var(--sl-color-neutral-0);
      }
      #load-more-button::part(base):hover {
        background-color: var(--sl-color-neutral-500);
        border-color: var(--sl-color-neutral-400);
      }

      sl-option small {
        color: var(--sl-color-neutral-500);
        font-size: 11px;
        font-weight: 400;
        opacity: 0.8;
      }

      .header-with-toggle {
        display: flex;
        align-items: center;
        gap: 4px;
        cursor: pointer;
        user-select: none;
        margin-left: -8px;
      }

      .header-with-toggle:hover {
        opacity: 0.8;
      }

      sl-dropdown sl-menu {
        min-width: 280px;
      }
      /* Filter Section Styles */
      .filter-container {
        overflow: hidden;
        max-height: 0;
        opacity: 0;
        transition: all 0.5s cubic-bezier(0.4, 0, 0.2, 1);
        margin-bottom: 0;
        width: 100%;
      }

      .filter-container.expanded {
        max-height: 400px; /* Increased to allow wrapping */
        opacity: 1;
        margin-bottom: 1.5rem;
        overflow: visible;
      }

      .filter-toggle-icon {
        font-size: 1.1rem;
        color: var(--sl-color-neutral-400);
        transition: color 0.3s ease;
      }

      .filter-toggle-icon:hover {
        color: var(--sl-color-neutral-600);
      }

      .filter-toggle-icon.active {
        color: var(--sl-color-primary-600);
      }

      .filter-reset-icon {
        font-size: 1.1rem;
        color: var(--sl-color-neutral-400);
        transition: all 0.3s ease;
        cursor: pointer;
      }

      .filter-reset-icon:hover {
        color: var(--sl-color-neutral-600);
      }

      .filter-reset-icon.rotating {
        animation: rotate-once 0.6s ease-in-out;
      }

      @keyframes rotate-once {
        from {
          transform: rotate(0deg);
        }
        to {
          transform: rotate(360deg);
        }
      }

      .filter-row-inner {
        display: flex;
        flex-wrap: wrap; /* Allow wrapping for responsiveness */
        align-items: center;
        gap: 16px;
        padding: 16px;
        background: var(--sl-color-neutral-50);
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: 8px;
        width: 100%;
        box-sizing: border-box;
      }

      .filter-col {
        display: flex;
        flex: 1 1 200px; /* Flexible growth with a minimum width */
        align-items: center;
        padding: 0;
        box-sizing: border-box;
      }

      @media (max-width: 600px) {
        .filter-col {
          flex: 1 1 100%; /* Stack on small screens */
        }

        .filter-container.expanded {
          max-height: 600px;
        }
      }

      .filter-cell-inner {
        width: 100%;
      }

      .search-input::part(base),
      .filter-select::part(base),
      .search-input::part(input),
      .filter-select::part(combobox),
      .filter-select::part(display-label),
      .filter-select::part(placeholder) {
        font-family: var(--sl-font-sans);
        font-size: 14px;
        font-weight: 400;
        font-style: normal;
        color: var(--sl-color-neutral-700);
      }

      .search-input::part(base),
      .filter-select::part(base),
      .filter-select::part(combobox) {
        border: none !important;
        border-bottom: 1px solid var(--sl-color-neutral-300) !important;
        border-radius: 0 !important;
        background: transparent !important;
        transition: border-color 0.3s ease;
        box-shadow: none !important;
        min-height: 40px;
      }

      .search-input:focus-within::part(base),
      .filter-select:focus-within::part(base),
      .filter-select:focus-within::part(combobox) {
        border-bottom-color: var(--sl-color-primary-600) !important;
      }

      /* Make inputs fill their table cells without expanding the table */
      .search-input,
      .filter-select {
        width: 100%;
        max-width: 100%;
        box-sizing: border-box;
      }

      /* Ensure table doesn't expand beyond natural width */
      .transactions-table {
        width: 100%;
      }
    `,
    customStyles,
  ];

  protected getTitle(): string {
    return getCopy("interaction-history-browser");
  }

  private async ensureCSVExporterInitialized(): Promise<void> {
    if (this.csvExporter) {
      return;
    }
    // Get units from store (preloaded on boot)
    const unitsResult = this.unytStore.globalUnits.get();
    let unitsRes: UnitDetail[] =
      unitsResult?.status === "completed" ? (unitsResult.value as UnitDetail[]) : [];
    const swimlanes = await laneService.getAllLanes();
    for (const lane of swimlanes) {
      const laneUnits = lane?.definition?.service_units;
      if (laneUnits && typeof laneUnits === "object") {
        // service_units is a Map<string, string> where key = unit index, value = unit definition hash
        const entries =
          laneUnits instanceof Map ? Array.from(laneUnits.entries()) : Object.entries(laneUnits);
        for (const [unitIndex] of entries) {
          if (unitsRes && Array.isArray(unitsRes)) {
            const unit = unitsRes.find((u: UnitDetail) => u.index.toString() === unitIndex);
            if (unit) {
              // Add color property dynamically for CSV export
              (unit as any).color = lane?.basic_properties?.theme || "#2B2B38";
            }
          }
        }
      }
    }
    // Initialize CSV exporter
    this.csvExporter = createCSVExporter(this.client, unitsRes, swimlanes);
  }

  private async downloadDetailedHistory(): Promise<void> {
    this._toastMessage = null;
    try {
      const history = this._historyTableV2?.allTransactions ?? [];
      await this.ensureCSVExporterInitialized();
      if (!this.csvExporter) {
        console.error("CSV exporter not initialized");
        const confirm = await window.confirm(
          "CSV exporter not initialized. Click OK to reload the page and try again."
        );
        if (confirm) {
          window.location.reload();
        }
        return;
      }

      this._showExportOutcome(
        await this.csvExporter.downloadDetailedHistory(history),
        getCopy("no-transaction-data-to-export")
      );
    } catch (err) {
      console.error("Failed to download detailed history CSV:", err);
      this._showExportFailure(err);
    }
  }

  /** A cancelled save shows no toast. */
  private _showExportOutcome(saved: SaveOutcome | null, nothingToExport: string): void {
    if (saved === null) {
      this._toastVariant = "error";
      this._toastMessage = [nothingToExport, nothingToExport];
    } else if (saved.outcome === "saved") {
      this._toastVariant = "success";
      this._toastMessage = [fillCopy("backup-saved", { file: saved.file_name }), ""];
    }
  }

  /** A thrown Error comes from this side; anything else is the save command's own failure. */
  private _showExportFailure(err: unknown): void {
    this._toastVariant = "error";
    if (err instanceof Error) this._toastMessage = toUserError(err);
    else if (commandErrorKind(err) === "write")
      this._toastMessage = [getCopy("backup-not-saved"), ""];
    else this._toastMessage = [getCopy("file-not-saved"), ""];
  }

  private getNote(tx: Transaction): string {
    const note = getNoteFromTransaction(tx);
    if (note) return note;

    const title = getSmartAgreementTitle(tx);
    if (!title) return "";
    const lanesResult = connectionService.unytStore?.lanes.get();
    const lanes = lanesResult?.status === "completed" ? (lanesResult.value as any[]) : undefined;
    return formatAgreementDisplayTitle(title, lanes, getLaneDefsFromTransaction(tx));
  }

  private async downloadASmartAgreementInteraction(): Promise<void> {
    this._toastMessage = null;
    try {
      const history = this._historyTableV2?.allTransactions ?? [];
      await this.ensureCSVExporterInitialized();
      if (!this.csvExporter) {
        console.error("CSV exporter not initialized");
        const confirm = await window.confirm(
          "CSV exporter not initialized. Click OK to reload the page and try again."
        );
        if (confirm) {
          window.location.reload();
        }
        return;
      }

      this._showExportOutcome(
        await this.csvExporter.downloadASmartAgreementInteraction(history),
        getCopy("no-agreement-data-to-export")
      );
    } catch (err) {
      console.error("Failed to download agreement interaction CSV:", err);
      this._showExportFailure(err);
    }
  }

  protected passesFilter(tx: Transaction): boolean {
    // Text filter (searches notes and parties)
    const textFilter = this._filters["filterText"]?.toLowerCase();
    if (textFilter) {
      // Use extractBadgeText to get the displayed UX label (e.g., "Smart Agreement", "Collect Credits")
      // instead of raw DNA names (e.g., "RAVE", "GroupedParked") so filtering matches what users see
      const badgeText = extractBadgeText(tx, TableType.History).label.toLowerCase();
      const txId = tx.id.toLowerCase();
      const note = this.getNote(tx).toLowerCase();
      const counterparty = Array.isArray(tx.counterparty)
        ? tx.counterparty
        : tx.counterparty
          ? [tx.counterparty as string]
          : [];
      const parties = [...counterparty, tx.creator].map(p => p.toLowerCase());
      if (
        !note.includes(textFilter) &&
        !parties.some(p => p.includes(textFilter)) &&
        !badgeText.includes(textFilter) &&
        !txId.includes(textFilter)
      ) {
        return false;
      }
    }

    // Unit filter
    const unitFilter = this._filters["filterUnit"];
    if (unitFilter) {
      const allSymbols = Object.keys(tx.amount);
      if (!allSymbols.includes(unitFilter)) {
        return false;
      }
    }

    // Party filter (searches spenders and receivers)
    const partyFilter = this._filters["filterParty"]?.toLowerCase();
    if (partyFilter) {
      const parties = getAllParties(tx);
      let foundParty = false;

      // Check if any contact's name matches the filter
      parties.forEach(p => {
        const foundContact = this._heldContacts.find(c => c.pubkey === p);
        if (foundContact && foundContact?.name.toLowerCase().includes(partyFilter)) {
          foundParty = true;
        }
      });

      // Also check if the user's own name matches the filter
      const myPubKeyBase64 = this.client?.myPubKey ? encodeHashToBase64(this.client.myPubKey) : "";
      const myPubKeyPresentInParties = parties.has(myPubKeyBase64);

      // Better "Me" detection: literal "me", localized "me", or if current user name matches
      const meLocalized = getCopy("me").toLowerCase();
      const isMeFilter =
        partyFilter === "me" ||
        partyFilter === meLocalized ||
        this._setName.toLowerCase().includes(partyFilter);

      if (myPubKeyPresentInParties && isMeFilter) {
        foundParty = true;
      }

      if (!Array.from(parties).some(p => p.toLowerCase().includes(partyFilter)) && !foundParty) {
        return false;
      }
    }

    // Date filter
    const dateFilter = this._filters["filterDate"];
    if (dateFilter) {
      const txDate = new Date(tx.timestamp / 1000);
      const now = new Date();
      if (dateFilter === "last_minute") {
        const oneMinuteAgo = new Date(now);
        oneMinuteAgo.setMinutes(now.getMinutes() - 1);
        if (txDate < oneMinuteAgo) {
          return false;
        }
      } else if (dateFilter === "last_7_days") {
        const sevenDaysAgo = new Date(now);
        sevenDaysAgo.setDate(now.getDate() - 7);
        if (txDate < sevenDaysAgo) {
          return false;
        }
      } else if (dateFilter === "last_30_days") {
        const thirtyDaysAgo = new Date(now);
        thirtyDaysAgo.setDate(now.getDate() - 30);
        if (txDate < thirtyDaysAgo) {
          return false;
        }
      } else if (dateFilter === "last_90_days") {
        const ninetyDaysAgo = new Date(now);
        ninetyDaysAgo.setDate(now.getDate() - 90);
        if (txDate < ninetyDaysAgo) {
          return false;
        }
      }
    }

    return true;
  }

  override render() {
    if (!this._hasConnected || !connectionService.unytStore) return html``;

    const globalUnitsResult = this.unytStore.globalUnits.get();
    const units =
      globalUnitsResult.status === "completed" ? (globalUnitsResult.value as UnitDetail[]) : [];

    const v2 = this._historyTableV2;
    const v2Loading = v2?.loading ?? true;
    const v2LoadingMore = v2?.loadingMore ?? false;
    const v2EndOfData = v2?.endOfDataReached ?? false;
    const v2HasData = (v2?.allTransactions?.length ?? 0) > 0;

    return html`
      ${this._toastMessage
        ? html`<error-message
            .toastMessage=${this._toastMessage}
            .variant=${this._toastVariant}
            @error-dismissed=${() => (this._toastMessage = null)}
          ></error-message>`
        : ""}
      <div class="transactions-list-outer">
        <div class="section-header-outer">
          <div class="section-header">
            <div class="section-header-action">
              <sl-icon
                library="material"
                name="funnel"
                class="filter-toggle-icon ${this._showFilters ? "active" : ""}"
                @click=${() => {
                  this._showFilters = !this._showFilters;
                }}
              ></sl-icon>
              <sl-icon
                library="material"
                name="refresh"
                class="filter-reset-icon ${this._isRotating ? "rotating" : ""}"
                style="margin-left: 2px;"
                @click=${this._resetFilters}
              ></sl-icon>
            </div>
            <h3>${this.getTitle()}</h3>
          </div>
          <div class="actions">
            <sl-dropdown hoist>
              <sl-button slot="trigger" caret variant="secondary" size="medium">
                <sl-icon
                  style="color: var(--sl-color-neutral-600)"
                  library="material"
                  name="download"
                  slot="prefix"
                ></sl-icon>
                <span style="color: var(--sl-color-neutral-600)"> ${getCopy("export-csv")} </span>
              </sl-button>
              <sl-menu>
                <sl-menu-item @click=${this.downloadDetailedHistory}>
                  <sl-icon library="material" name="check_circle" slot="prefix"></sl-icon>
                  ${getCopy("detailed-history")}
                </sl-menu-item>
                <sl-menu-item @click=${this.downloadASmartAgreementInteraction}>
                  <sl-icon library="material" name="pending_actions" slot="prefix"></sl-icon>
                  ${getCopy("smart-agreement-interactions")}
                </sl-menu-item>
              </sl-menu>
            </sl-dropdown>
          </div>
          <div class="mobile-actions">
            <sl-dropdown hoist>
              <sl-button slot="trigger" caret variant="secondary" size="medium">
                <sl-icon
                  style="color: var(--sl-color-neutral-600)"
                  library="material"
                  name="download"
                  slot="prefix"
                ></sl-icon>
                <span slot="prefix" class="visually-hidden">${getCopy("export-csv")}</span>
              </sl-button>
              <sl-menu>
                <sl-menu-item @click=${this.downloadDetailedHistory}>
                  <sl-icon library="material" name="check_circle" slot="prefix"></sl-icon>
                  ${getCopy("detailed-history")}
                </sl-menu-item>
                <sl-menu-item @click=${this.downloadASmartAgreementInteraction}>
                  <sl-icon library="material" name="pending_actions" slot="prefix"></sl-icon>
                  ${getCopy("smart-agreement-interactions")}
                </sl-menu-item>
              </sl-menu>
            </sl-dropdown>
          </div>
        </div>
        <div class="filter-container ${this._showFilters ? "expanded" : ""}">
          <div class="filter-row-inner">
            <!-- Filter by Date (Timeframe) -->
            <div class="filter-col">
              <div class="filter-cell-inner">
                <sl-select
                  hoist
                  class="filter-select"
                  placeholder=${getCopy("filter-by-date")}
                  value=${this._filters["filterDate"]}
                  @sl-change=${(e: Event) => {
                    const select = e.target as HTMLSelectElement;
                    this._filters["filterDate"] = select.value;
                    this.requestUpdate();
                  }}
                >
                  <sl-icon slot="prefix" name="calendar_today" library="material"></sl-icon>
                  <sl-option value="">${getCopy("all-dates")}</sl-option>
                  <sl-option value="last_minute">${getCopy("last-minute")}</sl-option>
                  <sl-option value="last_7_days">${getCopy("last-7-days")}</sl-option>
                  <sl-option value="last_30_days">${getCopy("last-30-days")}</sl-option>
                  <sl-option value="last_90_days">${getCopy("last-90-days")}</sl-option>
                </sl-select>
              </div>
            </div>

            <!-- Filter by Unit -->
            <div class="filter-col">
              <div class="filter-cell-inner">
                <sl-select
                  hoist
                  class="filter-select"
                  placeholder=${getCopy("filter-by-unit")}
                  value=${this._filters["filterUnit"]}
                  @sl-change=${(e: Event) => {
                    const select = e.target as EventTarget & { value: string };
                    this._filters["filterUnit"] = select.value;
                    this.requestUpdate();
                  }}
                >
                  <sl-icon slot="prefix" name="payments" library="material"></sl-icon>
                  <sl-option value="">${getCopy("all-units")}</sl-option>
                  ${units.map(
                    unit =>
                      html`<sl-option value=${unit.index}
                        >${unit.unit_name} (${unit.unit_symbol})</sl-option
                      >`
                  )}
                </sl-select>
              </div>
            </div>

            <!-- Filter by Party -->
            <div class="filter-col">
              <div class="filter-cell-inner">
                <sl-input
                  type="text"
                  class="search-input"
                  placeholder=${getCopy("filter-by-party")}
                  value=${this._filters["filterParty"]}
                  @input=${(e: Event) => {
                    const input = e.target as SlInputElement;
                    this._filters["filterParty"] = input.value;
                    this.requestUpdate();
                  }}
                >
                  <sl-icon slot="prefix" name="person" library="material"></sl-icon>
                </sl-input>
              </div>
            </div>

            <!-- Search Interactions -->
            <div class="filter-col">
              <div class="filter-cell-inner">
                <sl-input
                  type="text"
                  class="search-input"
                  placeholder=${getCopy("search-interactions")}
                  value=${this._filters["filterText"]}
                  @input=${(e: Event) => {
                    const input = e.target as SlInputElement;
                    this._filters["filterText"] = input.value;
                    this.requestUpdate();
                  }}
                >
                  <sl-icon slot="prefix" name="search" library="material"></sl-icon>
                </sl-input>
              </div>
            </div>
          </div>
        </div>
        <div id="history-content" class="interaction-table-view">
          <history-table-v2
            .units=${units}
            .perPage=${15}
            .isMobile=${this._responsive.isMobileNarrow}
            .isCompactParties=${this._responsive.isCompact}
            .filterFn=${(tx: Transaction) => this.passesFilter(tx)}
            emptyMessageKey="no-completed-interactions"
            @row-select=${(e: CustomEvent<Transaction>) => {
              this._showTransactionDialog = true;
              this._currentTransaction = e.detail;
            }}
            @history-loaded=${() => this._onHistoryLoaded()}
          ></history-table-v2>
          <div class="load-more-outer">
            ${v2Loading || v2LoadingMore
              ? ""
              : html`
                  ${v2HasData
                    ? v2EndOfData
                      ? html`<div id="end-of-history">${getCopy("end-of-history")}</div>`
                      : html`
                          <sl-button
                            id="load-more-button"
                            size="medium"
                            variant="primary"
                            @click=${async () => {
                              await this._historyTableV2?.loadMore();
                              this.requestUpdate();
                            }}
                            >${getCopy("load-more-history")}</sl-button
                          >
                        `
                    : ""}
                `}
          </div>
        </div>

        <transaction-view
          .client=${this.client as any}
          .isOpen=${this._showTransactionDialog}
          .transaction=${this._currentTransaction}
          .tableType=${TableType.History}
          .units=${units}
          @close-dialog=${() => {
            this._showTransactionDialog = false;
            this._currentTransaction = null;
          }}
          @interaction-completed=${() => {
            this._historyTableV2?.refreshAll();
          }}
        ></transaction-view>
      </div>
    `;
  }
}
