import { LitElement, html, nothing, css, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { Transaction, TransactionType, type InteractionStatus } from "../../../types/transactions";
import { TableType } from "../../../utils/general";
import { UnitDetail } from "../../../types/lane";
import { connectionService } from "../../../services";
import { hurryOnSignal } from "../../../services/client/signal-hurry";
import {
  transactionService,
  STATUS_UNSUPPORTED_TX_TYPES,
} from "../../../services/components/transaction-service";
import { getCopy } from "../../../copy/copy";
import {
  renderSkeletonRows,
  formatAmount,
  formatFee,
  formatBalance,
  renderParties,
  renderDate,
  renderInteractionTypeStageDirection,
  getDisplayUnitIndex,
} from "./shared-render";
import {
  renderHistoryStatusFromTransaction,
  renderTransactionStatus,
  renderWatchStatusBlock,
} from "./shared-status";
import { handleStatusTooltipHide, handleStatusTooltipShow } from "./status-tooltip-coordinator";
import {
  getNoteFromTransaction,
  getSmartAgreementTitle,
  formatAgreementDisplayTitle,
  getLaneDefsFromTransaction,
  getInteractionCategory,
  isCreditOrDebit,
  isRequestFromAmount,
  isDetailsVariant,
} from "../../../utils/transaction-helpers";
import { transactionStyles } from "./transaction-table-css";
import "@shoelace-style/shoelace/dist/components/tooltip/tooltip.js";
import "@shoelace-style/shoelace/dist/components/tag/tag.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/skeleton/skeleton.js";
import "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import "../../identicon/identicon-component";
import "../../contacts/contact-label";

/**
 * Self-contained history table (v2).
 *
 * Fetches data directly via transactionService.getHistory() on mount.
 * Every transaction from get_history becomes its own row (no flow grouping).
 * Status is cross-referenced: if a later tx in the batch supersedes this one,
 * the row's effective status reflects the flow outcome.
 */
@customElement("history-table-v2")
export class HistoryTableV2 extends LitElement {
  static override styles = [
    transactionStyles,
    css`
      @keyframes v2-row-highlight {
        0% {
          background-color: var(--sl-color-primary-100, rgba(59, 130, 246, 0.08));
        }
        100% {
          background-color: transparent;
        }
      }
      tr.viewable-transaction.new-row,
      .interaction-card.new-row {
        animation: v2-row-highlight 1.5s ease-out forwards;
      }
    `,
  ];

  @property({ type: Object }) units: UnitDetail[] | Record<number, UnitDetail> = {};
  @property({ type: Number }) perPage: number = 10;
  @property({ type: Boolean }) isMobile: boolean = false;
  @property({ type: Boolean }) isCompactParties: boolean = false;
  @property({ type: Number }) partiesColWidth: number = 0;
  @property({ attribute: false }) filterFn: ((tx: Transaction) => boolean) | null = null;
  @property({ type: String }) emptyMessageKey: string = "no-recent";

  @state() private _allTransactions: Transaction[] = [];
  @state() private _loading: boolean = true;
  /** True when the last fetch FAILED (vs. genuinely returned no rows). Gates the
   * "no interactions" empty state so a failed/stalled load isn't shown as a
   * definitive "no history" — the false-empty bug after a reconnect. */
  @state() private _loadError: boolean = false;
  @state() private _loadingMore: boolean = false;
  @state() private _expandedRows: Set<string> = new Set();
  @state() private _flowModalTx: Transaction | null = null;
  @state() private _refreshingIds: Set<string> = new Set();
  @state() private _newRowIds: Set<string> = new Set();
  @state() private _statusMap: Map<string, InteractionStatus> = new Map();
  @state() private _endOfDataReached: boolean = false;

  private _initialLoadDone = false;
  private _lastChunkId: number | null = null;
  private _viewerPubKeyB64: string = "";

  /**
   * Rows at `Completed`, the one answer `get_status` will not replace. Parked, ParkedSpend
   * and RAVE stay eligible whatever supersedes them, so the settled backlog was re-read in
   * full every tick and grew with loaded history. Anything a counterparty can still move is
   * deliberately absent from this, and is read again every tick as it always was.
   */
  private _settledIds: Set<string> = new Set();

  // ── Polling ───────────────────────────────────────────────
  private static readonly POLL_MS = 1000 * 60 * 3;
  private _pollInterval: ReturnType<typeof setInterval> | null = null;
  private _unhurry: (() => void) | null = null;
  private _enrichment: Promise<unknown> = Promise.resolve();
  private _refreshInFlight = false;
  private _visibilityHandler: (() => void) | null = null;

  // ── Lifecycle ──────────────────────────────────────────────

  override connectedCallback() {
    super.connectedCallback();
    this._resolveViewer();
    // A hurried pass ends once its rows are enriched, so the next one waits for it.
    this._unhurry = hurryOnSignal(async () => {
      await this._pollTick();
      await this._enrichment;
    });
    // Hold the in-flight flag across the initial load so the first poll tick
    // can't run a second concurrent fetch before _initialLoadDone is set.
    this._refreshInFlight = true;
    void this._fetchHistory().finally(() => {
      this._refreshInFlight = false;
    });
    this._startPolling();
    this._visibilityHandler = () => {
      if (document.hidden) {
        this._stopPolling();
      } else {
        this._startPolling();
        this._pollTick();
      }
    };
    document.addEventListener("visibilitychange", this._visibilityHandler);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._stopPolling();
    this._unhurry?.();
    this._unhurry = null;
    if (this._visibilityHandler) {
      document.removeEventListener("visibilitychange", this._visibilityHandler);
      this._visibilityHandler = null;
    }
  }

  private _resolveViewer() {
    this._viewerPubKeyB64 = connectionService.client?.myPubKey
      ? (connectionService.myPubKeyB64 ?? "")
      : "";
  }

  private _startPolling() {
    if (this._pollInterval !== null) return;
    this._pollInterval = setInterval(() => this._pollTick(), HistoryTableV2.POLL_MS);
  }

  private _stopPolling() {
    if (this._pollInterval !== null) {
      clearInterval(this._pollInterval);
      this._pollInterval = null;
    }
  }

  private async _pollTick() {
    // Skip while a user-driven loadMore is in flight: both write _allTransactions
    // from a snapshot, so running concurrently could drop the just-loaded page.
    if (document.hidden || this._refreshInFlight || this._loadingMore) return;
    this._refreshInFlight = true;
    try {
      // Refresh the first page and MERGE — never collapse a loaded-more list.
      // The initial load still goes through _fetchHistory (sets the cursor);
      // subsequent polls preserve the loaded-more tail and pagination position.
      if (this._initialLoadDone) {
        await this._refreshFirstPage();
      } else {
        await this._fetchHistory();
      }
    } finally {
      this._refreshInFlight = false;
    }
  }

  /**
   * Poll refresh that does not truncate pagination. Re-fetches only the first
   * page, replaces those rows in place (status may have changed) and prepends
   * genuinely new ones, while keeping any already-loaded-more tail and the
   * `_lastChunkId` cursor intact. (`_fetchHistory` replaces everything and
   * resets the cursor — correct for the initial load / `refreshAll`, wrong for a
   * background poll.)
   */
  private async _refreshFirstPage() {
    try {
      const result = await transactionService.getHistory({ per_page: this.perPage });
      const prevIds = new Set(this._allTransactions.map(tx => tx.id));
      const fetchedIds = new Set(result.items.map(tx => tx.id));
      // Keep the already-loaded tail (everything not on the refreshed first page)
      // in its existing order; the fresh page goes on top.
      const tail = this._allTransactions.filter(tx => !fetchedIds.has(tx.id));
      this._allTransactions = [...result.items, ...tail];
      this._highlightNewRows(result.items, prevIds);
      // Intentionally NOT touching _lastChunkId / _endOfDataReached: the
      // pagination cursor must survive a background refresh.
    } catch (e) {
      console.error("[history-table-v2] Failed to refresh first page:", e);
      return;
    }
    this.dispatchEvent(new CustomEvent("history-loaded", { bubbles: true, composed: true }));
    this._enrichment = Promise.all([this._enrichStandaloneRows(), this._enrichWithStatus()]);
  }

  // ── Data fetching ──────────────────────────────────────────

  /** The empty-row text: the honest error/reconnecting notice when the last
   * fetch failed, otherwise the genuine "no interactions" copy. */
  private _emptyStateText(): string {
    return this._loadError ? getCopy("history-load-error") : getCopy(this.emptyMessageKey);
  }

  private async _fetchHistory() {
    if (!this._initialLoadDone) {
      this._loading = true;
    }
    // `refreshAll` empties the status map before it reaches here, so a row still recorded
    // as settled would render with no status and never ask for one again. Cleared before
    // the await rather than on success, since a failed reload is the case that keeps those
    // rows on screen.
    this._settledIds.clear();
    try {
      const result = await transactionService.getHistory({ per_page: this.perPage });
      const prevIds = new Set(this._allTransactions.map(tx => tx.id));
      this._allTransactions = result.items;
      this._lastChunkId = result.lastChunkId ?? null;
      this._endOfDataReached = result.endOfDataReached ?? false;
      this._loadError = false;
      this._highlightNewRows(result.items, prevIds);
    } catch (e) {
      // A failed fetch is NOT an empty history — flag it so the render shows an
      // error/retry state, and keep any rows already on screen rather than
      // blanking them (a stale list beats a false "no interactions").
      console.error("[history-table-v2] Failed to fetch history:", e);
      this._loadError = true;
    } finally {
      this._loading = false;
      this._initialLoadDone = true;
    }
    this.dispatchEvent(new CustomEvent("history-loaded", { bubbles: true, composed: true }));
    this._enrichStandaloneRows();
    this._enrichWithStatus();
  }

  private _highlightNewRows(items: Transaction[], prevIds: Set<string>) {
    if (prevIds.size === 0) return;
    const fresh = new Set(items.filter(tx => !prevIds.has(tx.id)).map(tx => tx.id));
    if (fresh.size === 0) return;
    this._newRowIds = fresh;
    setTimeout(() => {
      this._newRowIds = new Set();
    }, 1500);
  }

  /**
   * Re-fetch standalone Proposals/Commitments via get_transaction so their
   * history arrays include counterparty Rejects that happened after the
   * original chain entry was written. This lets renderHistoryStatusFromTransaction
   * show "Rejected" for a proposal that was rejected but not yet reclaimed.
   */
  private async _enrichStandaloneRows() {
    const superseding = this._buildSupersedingMap(this._allTransactions);
    // Deliberately reads every eligible row, every pass. A row here is one nothing in the
    // list supersedes, which is either still open or was resolved on a chain this history
    // does not carry, and re-reading it is the only way the second ever becomes "Rejected".
    // The set is the user's open items, so it does not grow with how much history is loaded.
    const toEnrich = this._allTransactions.filter(
      tx =>
        !superseding.has(tx.id) &&
        (tx.tx_type === TransactionType.Proposal || tx.tx_type === TransactionType.Commitment)
    );
    if (toEnrich.length === 0) return;

    const refreshed = await Promise.all(
      toEnrich.map(tx =>
        transactionService
          .getTransaction(tx.id)
          .then(updated => (updated?.id != null ? updated : tx))
          .catch(e => {
            console.warn("[history-table-v2] get_transaction failed for", tx.id, e);
            return tx;
          })
      )
    );

    const refreshedMap = new Map(refreshed.map(tx => [tx.id, tx]));
    this._allTransactions = this._allTransactions.map(tx => refreshedMap.get(tx.id) ?? tx);
  }

  /**
   * Fire-and-forget: call get_status for Parked/ParkedSpend (no history chain)
   * and non-superseded Proposals/Commitments (to get OutstandingActionBy agents).
   */
  private async _enrichWithStatus() {
    const superseding = this._buildSupersedingMap(this._allTransactions);
    const toFetch = this._allTransactions.filter(tx => {
      if (this._settledIds.has(tx.id)) return false;
      if (STATUS_UNSUPPORTED_TX_TYPES.has(tx.tx_type)) return false;
      // Parked/ParkedSpend/RAVE need status to show "Completed"
      if (
        tx.tx_type === TransactionType.Parked ||
        tx.tx_type === TransactionType.ParkedSpend ||
        tx.tx_type === TransactionType.RAVE
      )
        return true;
      if (superseding.has(tx.id)) return false;
      return tx.tx_type === TransactionType.Proposal || tx.tx_type === TransactionType.Commitment;
    });
    if (toFetch.length === 0) return;

    const results = await Promise.all(
      toFetch.map(tx =>
        transactionService
          .getStatus(tx.id, tx.tx_type)
          .then(s => [tx.id, s] as const)
          .catch(e => {
            console.warn("[history-table-v2] get_status failed for", tx.id, e);
            return null;
          })
      )
    );

    const next = new Map(this._statusMap);
    for (const r of results) {
      if (!r) continue;
      next.set(r[0], r[1]);
      if (r[1]?.status === "Completed") this._settledIds.add(r[0]);
    }
    this._statusMap = next;
  }

  // ── Public API ─────────────────────────────────────────────

  get allTransactions(): Transaction[] {
    return this._allTransactions;
  }

  get statusMap(): Map<string, InteractionStatus> {
    return this._statusMap;
  }

  get loading(): boolean {
    return this._loading;
  }

  get loadingMore(): boolean {
    return this._loadingMore;
  }

  get endOfDataReached(): boolean {
    return this._endOfDataReached;
  }

  async refreshAll() {
    transactionService.invalidateTransactionCache();
    this._statusMap = new Map();
    this._lastChunkId = null;
    this._endOfDataReached = false;
    await this._fetchHistory();
  }

  async loadMore() {
    // Also skip while a background poll is refreshing, for the same reason
    // _pollTick skips during loadMore — they share _allTransactions.
    if (this._endOfDataReached || this._loadingMore || this._refreshInFlight) return;
    this._loadingMore = true;
    try {
      const params =
        this._lastChunkId != null
          ? { per_page: this.perPage, high_boundary: this._lastChunkId }
          : { per_page: this.perPage };
      const result = await transactionService.getHistory(params);
      const prevIds = new Set(this._allTransactions.map(tx => tx.id));
      const merged = [...this._allTransactions];
      for (const tx of result.items) {
        if (!prevIds.has(tx.id)) merged.push(tx);
      }
      this._allTransactions = merged;
      this._lastChunkId = result.lastChunkId ?? null;
      this._endOfDataReached = result.endOfDataReached ?? false;
    } catch (e) {
      console.error("[history-table-v2] Failed to load more history:", e);
    } finally {
      this._loadingMore = false;
    }
    this._enrichStandaloneRows();
    this._enrichWithStatus();
  }

  async refreshTransaction(hash: string) {
    const next = new Set(this._refreshingIds);
    next.add(hash);
    this._refreshingIds = next;
    try {
      transactionService.invalidateTransactionCache();
      const updated = await transactionService.getTransaction(hash);
      if (!updated || (updated as any).id == null) return;
      this._allTransactions = this._allTransactions.map(tx => (tx.id === hash ? updated : tx));
      // The whole point of asking is that this row moved, so whatever it settled at before
      // is not an answer any more.
      this._settledIds.delete(hash);
    } catch (e) {
      console.error("[history-table-v2] Failed to refresh transaction:", hash, e);
    } finally {
      const after = new Set(this._refreshingIds);
      after.delete(hash);
      this._refreshingIds = after;
    }
  }

  // ── Display rows (flat, sorted by timestamp desc) ──────────

  private get _displayRows(): Transaction[] {
    let sorted = [...this._allTransactions];
    sorted.sort((a, b) => b.timestamp - a.timestamp);
    const superseding = this._supersedingTxMap;
    sorted = sorted.filter(tx => !(superseding.has(tx.id) && this._isProposal(tx)));
    if (this.filterFn) sorted = sorted.filter(this.filterFn);
    return sorted;
  }

  // ── Cross-reference status map ─────────────────────────────

  private _buildSupersedingMap(txs: Transaction[]): Map<string, Transaction> {
    const map = new Map<string, Transaction>();
    for (const tx of txs) {
      for (const child of tx.history || []) {
        const existing = map.get(child.id);
        if (!existing || tx.timestamp > existing.timestamp) {
          map.set(child.id, tx);
        }
      }
    }
    return map;
  }

  private get _supersedingTxMap(): Map<string, Transaction> {
    return this._buildSupersedingMap(this._allTransactions);
  }

  /**
   * Derive the effective status for a row based on what supersedes it.
   * - No superseding tx → use renderHistoryStatusFromTransaction (handles own type)
   * - Superseded by Reclaim → "Rejected" (the commitment/proposal was rejected)
   * - Superseded by Receipt or Accept → "Completed"
   * - Superseded by Reject → "Rejected"
   * - Superseded by Commitment → "Committed"
   */
  private _renderEffectiveStatus(tx: Transaction): TemplateResult {
    const backendStatus = this._statusMap.get(tx.id);
    if (backendStatus) {
      const watchBlock = renderWatchStatusBlock(backendStatus.status);
      if (watchBlock) return watchBlock;

      const agents =
        typeof backendStatus.status === "object" && "OutstandingActionBy" in backendStatus.status
          ? (backendStatus.status as { OutstandingActionBy: string[] }).OutstandingActionBy
          : [];
      if (agents.length > 0) {
        return renderTransactionStatus(tx, this._viewerPubKeyB64 || undefined, {
          outstandingActionByAgents: agents,
          compactOutstandingStatusLabels: true,
        });
      }
    }

    const superseding = this._supersedingTxMap.get(tx.id);
    if (!superseding) {
      return renderHistoryStatusFromTransaction(tx, this._viewerPubKeyB64 || undefined, {
        applyHistoryOnlyAuthorRules: true,
      });
    }

    switch (superseding.tx_type) {
      case TransactionType.Reclaim:
      case TransactionType.Reject:
        return html`<sl-tooltip
          content=${getCopy("status-rejected")}
          placement="top"
          hoist
          trigger="hover"
          @sl-show=${handleStatusTooltipShow}
          @sl-hide=${handleStatusTooltipHide}
        >
          <span class="status-with-label">
            <sl-icon library="material" name="cancel" class="status-icon rejected"></sl-icon>
            <span class="status-label">${getCopy("status-rejected")}</span>
          </span>
        </sl-tooltip>`;

      case TransactionType.Receipt:
      case TransactionType.Accept:
        return html`<sl-tooltip
          content=${getCopy("status-completed")}
          placement="top"
          hoist
          trigger="hover"
          @sl-show=${handleStatusTooltipShow}
          @sl-hide=${handleStatusTooltipHide}
        >
          <span class="status-with-label">
            <sl-icon library="material" name="check_circle" class="status-icon success"></sl-icon>
            <span class="status-label">${getCopy("status-completed")}</span>
          </span>
        </sl-tooltip>`;

      case TransactionType.Commitment:
        return html`<sl-tooltip
          content=${getCopy("committed")}
          placement="top"
          hoist
          trigger="hover"
          @sl-show=${handleStatusTooltipShow}
          @sl-hide=${handleStatusTooltipHide}
        >
          <span class="status-with-label">
            <sl-icon library="material" name="check_circle" class="status-icon neutral"></sl-icon>
            <span class="status-label">${getCopy("committed")}</span>
          </span>
        </sl-tooltip>`;

      default:
        return renderHistoryStatusFromTransaction(tx, this._viewerPubKeyB64 || undefined, {
          applyHistoryOnlyAuthorRules: true,
        });
    }
  }

  // ── Shared helpers ─────────────────────────────────────────

  private _toggleExpand(txId: string, e: Event) {
    e.stopPropagation();
    const next = new Set(this._expandedRows);
    if (next.has(txId)) next.delete(txId);
    else next.add(txId);
    this._expandedRows = next;
  }

  private _handleRowClick(tx: Transaction) {
    this.dispatchEvent(
      new CustomEvent("row-select", {
        detail: tx,
        bubbles: true,
        composed: true,
      })
    );
  }

  private _isProposal(tx: Transaction): boolean {
    return tx.tx_type === TransactionType.Proposal;
  }

  private _flowOriginId(tx: Transaction): string {
    if (!tx.history?.length) return tx.id;
    return tx.history.reduce((a, b) => (a.timestamp < b.timestamp ? a : b)).id;
  }

  private _hasHistory(tx: Transaction): boolean {
    return !!(tx.history && tx.history.length > 0);
  }

  private _renderTimeColumn(tx: Transaction) {
    if (!tx.history || tx.history.length === 0) {
      return html`<span class="flow-date">${renderDate(tx.timestamp)}</span>`;
    }
    const startTs = Math.min(...tx.history.map(h => h.timestamp));
    return html`<div class="time-stack">
      <span class="time-row">
        <sl-icon library="material" name="location_on" class="time-icon"></sl-icon>
        <span class="time-label">${getCopy("start")}:</span>
        <span class="flow-date">${renderDate(startTs)}</span>
      </span>
      <span class="time-row">
        <sl-icon library="material" name="flag" class="time-icon"></sl-icon>
        <span class="time-label">${getCopy("end")}:</span>
        <span class="flow-date">${renderDate(tx.timestamp)}</span>
      </span>
    </div>`;
  }

  private _getNote(tx: Transaction): string {
    const note = getNoteFromTransaction(tx);
    if (note) return note;
    const title = getSmartAgreementTitle(tx);
    if (!title) return "";
    const lanesResult = connectionService.unytStore?.lanes.get();
    const lanes = lanesResult?.status === "completed" ? (lanesResult.value as any[]) : undefined;
    return formatAgreementDisplayTitle(title, lanes, getLaneDefsFromTransaction(tx));
  }

  private _getSubRows(tx: Transaction): Transaction[] {
    const steps = [...(tx.history || []), tx];
    steps.sort((a, b) => a.timestamp - b.timestamp);
    return steps;
  }

  private _getSubRowStageLabel(childTx: Transaction, isTrade: boolean): string {
    if (childTx.tx_type === "Proposal") {
      const isCounter =
        isDetailsVariant(childTx.details, "Proposal") &&
        !!childTx.details.Proposal.previous_proposal;
      if (isCounter) return getCopy("counter");
      if (isTrade) return getCopy("propose");
      return getCopy(isRequestFromAmount(childTx.amount) ? "request" : "offer");
    }
    if (childTx.tx_type === "Reclaim") {
      const isReclaimer =
        this._viewerPubKeyB64 && isCreditOrDebit(childTx, this._viewerPubKeyB64) === "debit";
      return getCopy(isReclaimer ? "reclaim" : "cancel");
    }
    return getCopy(childTx.tx_type.toLowerCase(), undefined, true);
  }

  private _subRowsIncludeCounterProposal(subRows: Transaction[]): boolean {
    return subRows.some(
      t =>
        t.tx_type === TransactionType.Proposal &&
        isDetailsVariant(t.details, "Proposal") &&
        !!t.details.Proposal.previous_proposal
    );
  }

  // ── Desktop rendering ──────────────────────────────────────

  private _renderDesktopTable() {
    const txs = this._displayRows;

    return html`
      <table
        class="transactions-table history-table ${this._loading
          ? "has-skeletons"
          : ""} ${txs.length === 0 && !this._loading ? "empty-table" : ""}"
      >
        <thead>
          <tr>
            <th class="c1">
              <span class="th-text">${getCopy("interaction")}</span>
              <span class="th-icon"
                ><sl-tooltip content="${getCopy("interaction")}">
                  <span class="th-icon-group">
                    <sl-icon library="material" name="toll"></sl-icon>
                    <span class="th-sep">|</span>
                    <sl-icon library="material" name="looks"></sl-icon>
                    <span class="th-sep">|</span>
                    <sl-icon library="material" name="action_key"></sl-icon>
                  </span> </sl-tooltip
              ></span>
            </th>
            <th class="c4">
              <span class="th-text">${getCopy("parties")}</span>
              <span class="th-icon"
                ><sl-tooltip content="${getCopy("parties")}"
                  ><sl-icon library="material" name="group"></sl-icon></sl-tooltip
              ></span>
            </th>
            <th class="c2">
              <span class="th-text">${getCopy("amounts")}</span>
              <span class="th-icon"
                ><sl-tooltip content="${getCopy("amounts")}"
                  ><sl-icon library="material" name="paid"></sl-icon></sl-tooltip
              ></span>
            </th>
            <th class="c_fee right">
              <span class="th-text">${getCopy("fees")}</span>
              <span class="th-icon"
                ><sl-tooltip content="${getCopy("fees")}"
                  ><sl-icon library="material" name="receipt"></sl-icon></sl-tooltip
              ></span>
            </th>
            <th class="c_bal right">
              <span class="th-text">${getCopy("balance")}</span>
              <span class="th-icon"
                ><sl-tooltip content="${getCopy("balance")}"
                  ><sl-icon library="material" name="functions"></sl-icon></sl-tooltip
              ></span>
            </th>
            <th class="c_status">
              <span class="th-text">${getCopy("status")}</span>
              <span class="th-icon"
                ><sl-tooltip content="${getCopy("status")}"
                  ><sl-icon
                    library="material"
                    name="incomplete_circle"
                    style="color: var(--sl-color-neutral-500)"
                  ></sl-icon></sl-tooltip
              ></span>
            </th>
            <th class="c_time right">
              <span class="th-text">${getCopy("time")}</span>
              <span class="th-icon"
                ><sl-tooltip content="${getCopy("time")}"
                  ><sl-icon library="material" name="watch_later"></sl-icon></sl-tooltip
              ></span>
            </th>
          </tr>
        </thead>
        <tbody>
          ${this._loading
            ? renderSkeletonRows(3, 7)
            : html`
                ${txs.length === 0
                  ? html`<tr class="empty-row">
                      <td>${this._emptyStateText()}</td>
                      <td></td>
                      <td></td>
                      <td class="c_fee"></td>
                      <td class="c_bal"></td>
                      <td></td>
                      <td></td>
                    </tr>`
                  : html`
                      ${repeat(
                        txs,
                        (tx: Transaction) => tx.id,
                        (tx: Transaction) => this._renderRow(tx)
                      )}
                    `}
              `}
        </tbody>
      </table>
    `;
  }

  private _renderRow(tx: Transaction) {
    const hasHistory = this._hasHistory(tx);
    const expanded = this._expandedRows.has(tx.id);
    const isProposal = this._isProposal(tx);
    const unitIdx = getDisplayUnitIndex(tx);

    return html`
      <tr
        class="viewable-transaction${this._newRowIds.has(tx.id) ? " new-row" : ""}"
        @click=${() => this._handleRowClick(tx)}
      >
        <td class="basic-transaction-info">
          <div class="cell-content">
            ${hasHistory
              ? html`<span
                  class="inline-expand-toggle"
                  @click=${(e: Event) => this._toggleExpand(tx.id, e)}
                >
                  <sl-icon
                    library="material"
                    name="expand_more"
                    class=${expanded ? "expanded" : ""}
                  ></sl-icon>
                </span>`
              : html`<span class="inline-expand-toggle empty-toggle"></span>`}
            <div class="identicon-outer">
              <identicon-component
                pubkey=${this._flowOriginId(tx)}
                size="20"
                avatarType="discs"
                shape="diamond"
              ></identicon-component>
            </div>
            ${renderInteractionTypeStageDirection(tx, TableType.History)}
          </div>
        </td>
        <td class="c4">
          <div class="cell-content">
            ${renderParties(tx, this.isMobile, this.isCompactParties, this.partiesColWidth)}
          </div>
        </td>
        <td class="c2 right">
          <div class="cell-content">
            <div class="amounts-stack">
              <span class="amounts-row">${formatAmount(tx, this.units, TableType.History)}</span>
              ${isProposal
                ? html`<span class="balance-row"><span class="null-indicator">—</span></span>`
                : html`<span class="balance-row"
                    ><span class="balance-prefix">Bal:</span>${formatBalance(
                      tx,
                      this.units,
                      unitIdx
                    )}</span
                  >`}
            </div>
          </div>
        </td>
        <td class="c_fee right">
          <div class="cell-content">${formatFee(tx, this.units)}</div>
        </td>
        <td class="c_bal right">
          <div class="cell-content">
            ${isProposal
              ? html`<span class="null-indicator">—</span>`
              : formatBalance(tx, this.units, unitIdx)}
          </div>
        </td>
        <td class="c_status">
          <div class="cell-content">${this._renderEffectiveStatus(tx)}</div>
        </td>
        <td class="c_time right">
          <div class="time-wrapper">${this._renderTimeColumn(tx)}</div>
        </td>
      </tr>
      ${hasHistory && expanded ? this._renderSubRows(tx) : nothing}
    `;
  }

  // ── Sub-rows (expanded stages) ─────────────────────────────

  private _renderSubRows(tx: Transaction) {
    const subRows = this._getSubRows(tx);
    const isDesktop = window.matchMedia("(min-width: 1024px)").matches;
    // The Balance column is hidden below 1024px, so a sub-row spans one fewer.
    const colSpan = isDesktop ? 7 : 6;
    const isTrade = getInteractionCategory(tx) === "trade";
    const shiftCpNotes = isDesktop && !this._subRowsIncludeCounterProposal(subRows);

    return html`
      <tr class="history-sub-wrapper-row">
        <td colspan=${colSpan} class="history-sub-wrapper-cell">
          <div class="history-sub-border">
            <table
              class="history-sub-table${isTrade ? " has-amounts" : ""}${shiftCpNotes
                ? " shift-cp-note-cols"
                : ""}"
            >
              <thead>
                <tr class="history-sub-header">
                  <th><span class="sub-header-indent">${getCopy("stages")}</span></th>
                  <th>${getCopy("creator")}</th>
                  ${shiftCpNotes
                    ? html`<th class="sub-col-spacer" aria-hidden="true"></th>`
                    : nothing}
                  <th>${getCopy("counterparty")}</th>
                  ${isTrade ? html`<th class="right">${getCopy("amounts")}</th>` : nothing}
                  <th class="c_note" colspan=${isTrade ? 1 : 2}>${getCopy("notes")}</th>
                  <th class="right">${getCopy("time")}</th>
                </tr>
              </thead>
              <tbody>
                ${subRows.map(
                  (childTx: Transaction) => html`
                    <tr class="history-sub-row">
                      <td class="basic-transaction-info">
                        <div class="cell-content">
                          <div class="identicon-outer">
                            <identicon-component
                              pubkey=${childTx.id}
                              size="16"
                              avatarType="discs"
                              shape="diamond"
                            ></identicon-component>
                          </div>
                          <span class="sub-row-stage"
                            >${this._getSubRowStageLabel(childTx, isTrade)}</span
                          >
                        </div>
                      </td>
                      <td class="sub-author">
                        <div class="cell-content">
                          <contact-label
                            pubkey=${childTx.creator}
                            .compactPubkey=${true}
                          ></contact-label>
                        </div>
                      </td>
                      ${shiftCpNotes ? html`<td class="sub-col-spacer"></td>` : nothing}
                      <td class="sub-counterparty">
                        <div class="cell-content">
                          ${childTx.counterparty?.length
                            ? html`<contact-label
                                pubkey=${childTx.counterparty[0]}
                                .compactPubkey=${true}
                              ></contact-label>`
                            : html`<span class="null-indicator">—</span>`}
                        </div>
                      </td>
                      ${isTrade
                        ? html`<td class="sub-amount right">
                            <div class="cell-content">
                              ${formatAmount(childTx, this.units, TableType.History)}
                            </div>
                          </td>`
                        : nothing}
                      <td class="c_note" colspan=${isTrade ? 1 : 2}>
                        <div class="cell-content">
                          ${this._getNote(childTx) || html`<span class="null-indicator">—</span>`}
                        </div>
                      </td>
                      <td class="sub-time right">
                        <div class="cell-content">${renderDate(childTx.timestamp)}</div>
                      </td>
                    </tr>
                  `
                )}
              </tbody>
            </table>
          </div>
        </td>
      </tr>
    `;
  }

  // ── Mobile rendering ───────────────────────────────────────

  private _renderMobileCards() {
    const txs = this._displayRows;

    return html`
      <div class="interaction-cards history-cards">
        <div class="mobile-card-header">
          <div class="mobile-card-header-col1">${getCopy("interaction-details")}</div>
          <div class="mobile-card-header-col2">${getCopy("overview")}</div>
        </div>
        ${!this._loading
          ? txs.length === 0
            ? html`<div class="empty-cards-message">${this._emptyStateText()}</div>`
            : html`
                ${repeat(
                  txs,
                  (tx: Transaction) => `card-${tx.id}`,
                  (tx: Transaction) => this._renderMobileCard(tx)
                )}
              `
          : nothing}
      </div>
    `;
  }

  private _renderMobileCard(tx: Transaction) {
    const hasHistory = this._hasHistory(tx);
    const isProposal = this._isProposal(tx);
    const unitIdx = getDisplayUnitIndex(tx);

    return html`
      <div
        class="interaction-card${this._newRowIds.has(tx.id) ? " new-row" : ""}"
        @click=${(e: Event) => {
          if ((e.target as Element).closest("sl-dropdown")) return;
          if ((e.target as Element).closest(".card-flow-icon")) return;
          this._handleRowClick(tx);
        }}
      >
        <div class="card-left" style="flex: 1; min-width: 0;">
          <div class="card-row-1">
            <div class="identicon-outer">
              <identicon-component
                pubkey=${this._flowOriginId(tx)}
                size="20"
                avatarType="discs"
                shape="diamond"
              ></identicon-component>
            </div>
            ${renderInteractionTypeStageDirection(tx, TableType.History)}
          </div>
          <div class="card-row-2">
            <span class="parties">${renderParties(tx, true)}</span>
            <span class="pipe-sep">|</span>
            <div class="amounts-stack">
              <span class="amounts-row">${formatAmount(tx, this.units, TableType.History)}</span>
              <span class="balance-row"
                >${isProposal
                  ? html`<span class="null-indicator">—</span>`
                  : formatBalance(tx, this.units, unitIdx)}</span
              >
            </div>
            <span class="pipe-sep">|</span>
            ${this._renderTimeColumn(tx)}
          </div>
        </div>
        <div class="card-right">
          <div class="card-status-row">
            <div class="card-status">${this._renderEffectiveStatus(tx)}</div>
            ${hasHistory
              ? html`<sl-tooltip content=${getCopy("see-transaction-stages")} placement="top" hoist>
                  <sl-icon
                    library="material"
                    name="manage_search"
                    class="card-flow-icon"
                    @click=${(e: Event) => {
                      e.stopPropagation();
                      this._flowModalTx = tx;
                    }}
                  ></sl-icon>
                </sl-tooltip>`
              : nothing}
          </div>
        </div>
      </div>
    `;
  }

  // ── Flow modal (mobile stages detail) ──────────────────────

  private _renderFlowModal() {
    const tx = this._flowModalTx;
    return html`
      <sl-dialog
        class="flow-modal"
        ?open=${!!tx}
        @sl-hide=${() => {
          this._flowModalTx = null;
        }}
        @sl-after-hide=${() => {
          const outer = this.closest(".transactions-list-outer");
          if (outer) (outer as HTMLElement).style.zIndex = "";
        }}
        @sl-show=${() => {
          const outer = this.closest(".transactions-list-outer");
          if (outer) (outer as HTMLElement).style.zIndex = "10";
        }}
      >
        <div class="flow-modal-header" slot="label">
          ${tx ? renderInteractionTypeStageDirection(tx, TableType.History) : nothing}
        </div>
        ${tx
          ? (() => {
              const isTrade = getInteractionCategory(tx) === "trade";
              return this._getSubRows(tx).map(
                (childTx: Transaction) => html`
                  <div class="history-sub-card">
                    <div class="card-row-1">
                      <identicon-component
                        pubkey=${childTx.id}
                        size="16"
                        avatarType="discs"
                        shape="diamond"
                      ></identicon-component>
                      <span class="sub-row-stage"
                        >${this._getSubRowStageLabel(childTx, isTrade)}</span
                      >
                    </div>
                    <div class="card-row-2">
                      <span class="author">
                        <contact-label
                          pubkey=${childTx.creator}
                          .compactPubkey=${true}
                        ></contact-label>
                      </span>
                      <span class="time">${renderDate(childTx.timestamp)}</span>
                    </div>
                  </div>
                `
              );
            })()
          : nothing}
      </sl-dialog>
    `;
  }

  // ── Main render ────────────────────────────────────────────

  override render() {
    return html`
      <div class="interaction-table-view">
        ${this._renderDesktopTable()} ${this._renderMobileCards()}
      </div>
      ${this._renderFlowModal()}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "history-table-v2": HistoryTableV2;
  }
}
