import { LitElement, html, nothing, css, type TemplateResult, type PropertyValues } from "lit";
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
  renderParties,
  renderDate,
  renderInteractionTypeStageDirection,
} from "./shared-render";
import {
  renderHistoryStatusFromTransaction,
  renderTransactionStatus,
  renderWatchStatusBlock,
} from "./shared-status";
import { handleStatusTooltipHide, handleStatusTooltipShow } from "./status-tooltip-coordinator";
import {
  watchedTransactionsDB,
  type WatchedTransactionEntry,
} from "../../../services/db/watched-transactions-db";
import {
  couponClaimUrl,
  couponFromClaimUrl,
  couponFromStatus,
  couponState,
  fetchCouponStatuses,
  isCouponSettled,
  settlementFromRoute,
  type CouponSettlement,
} from "../../../services/claim-coupons";
import { showToast } from "../../../utils/toast";
import { claimCoupon } from "./claim-coupon";
import { transactionStyles } from "./transaction-table-css";
import { sharedStyles } from "../../../styles/global-css";
import "@shoelace-style/shoelace/dist/components/tooltip/tooltip.js";
import "@shoelace-style/shoelace/dist/components/tag/tag.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/skeleton/skeleton.js";
import "../../identicon/identicon-component";

/** A watched coupon the Action List still holds: unredeemed, or expired and not yet dismissed. */
export interface ClaimableWatchItem {
  transaction: Transaction;
  couponUrl: string;
  expired: boolean;
}

interface WatchedCoupon {
  url: string;
  /** Null when the stored URL is not a HOT bridge claim URL: nothing can be asked or read of it. */
  coupon: string | null;
  settlement: CouponSettlement | undefined;
}

/**
 * Watch table (v2).
 *
 * Displays transactions the user has opted to watch (pinned via creation modals).
 * IDs are persisted in IndexedDB; each is fetched via getTransaction on mount/refresh.
 * Responsive layout mirrors the action-list-table pattern.
 *
 * The table shows a row for EVERY watched DB entry — including one whose id doesn't resolve to a
 * transaction (an id watched on another network: the store is global, keyed by app version only;
 * or an id that was never a transaction). Those rows render as "unavailable" rather than being
 * filtered out, because the migration gate counts every DB entry: an entry with no row blocked
 * migration with nothing for the user to clear. Unwatch deletes the entry's DB key and re-reads
 * the store, so what is on screen is what is in the DB.
 */
@customElement("watch-table-v2")
export class WatchTableV2 extends LitElement {
  static override styles = [
    sharedStyles,
    transactionStyles,
    css`
      .unwatch-btn,
      .action-btn {
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        border-radius: 4px;
        color: var(--sl-color-neutral-500);
        transition: color 0.15s ease;
        border: 1px solid var(--sl-color-neutral-200);
        box-shadow: rgb(0 0 0 / 7%) 0px 3px 6px;
      }
      .unwatch-btn sl-icon,
      .action-btn sl-icon {
        font-size: 16px;
      }
      .unwatch-btn:hover {
        color: var(--sl-color-danger-600);
      }
      .action-btn:hover {
        color: var(--sl-color-primary-600);
      }
      .unavailable-transaction .cell-content,
      .unavailable-label {
        color: var(--sl-color-neutral-500);
        font-style: italic;
      }
    `,
  ];

  @property({ type: Object }) units: UnitDetail[] | Record<number, UnitDetail> = {};
  @property({ type: Boolean }) isMobile: boolean = false;
  @property({ type: Boolean }) isCompactParties: boolean = false;
  @property({ type: Number }) partiesColWidth: number = 0;
  @property({ type: Array }) historyTransactions: Transaction[] = [];
  @property({ attribute: false }) historyStatusMap: Map<string, InteractionStatus> = new Map();

  @state() private _watchedTransactions: Transaction[] = [];
  /** Watched DB keys whose id didn't resolve to a transaction — rendered as unavailable rows. */
  @state() private _unresolvedEntryIds: string[] = [];
  @state() private _loading: boolean = true;
  @state() private _statusMap: Map<string, InteractionStatus> = new Map();
  /** Watched entry id → its coupon, exactly as the store holds it. */
  @state() private _couponMap: Map<string, WatchedCoupon> = new Map();

  /** Row id → the DB key that row was loaded from, so unwatch always deletes the stored key. Today
   * the two are equal for a resolved row (`get_transaction(hash)` answers the record at that hash,
   * and the superseding rewrite at `_enrichWatchedWithHistory` deliberately keeps the watched id) —
   * but the rows ARE derived objects, and a delete on an id the store isn't keyed by is a silent
   * no-op that leaves the entry blocking migration, so the mapping is kept rather than assumed. */
  private _entryIdByTxId = new Map<string, string>();

  private _initialLoadDone = false;
  /** Generation guard for `_fetchWatched`, mirroring `_enrichmentGen`: an unwatch's re-read and the
   * poll's can overlap, and a slow earlier pass landing last would resurrect a cleared row. */
  private _fetchGen = 0;
  private _viewerPubKeyB64: string = "";
  private _enrichmentGen = 0;
  /** The newest coupon read wins, so a slow one cannot bring back a coupon since settled. */
  private _couponGen = 0;
  private _couponCheckInFlight = false;
  private _prevClaimableKey = "";

  // ── Polling ───────────────────────────────────────────────
  private static readonly POLL_MS = 1000 * 60 * 3;
  private static readonly POLL_OFFSET_MS = 1000 * 90;
  private _pollInterval: ReturnType<typeof setInterval> | null = null;
  private _pollOffsetTimer: ReturnType<typeof setTimeout> | null = null;
  private _unhurry: (() => void) | null = null;
  private _enrichment: Promise<unknown> = Promise.resolve();
  private _refreshInFlight = false;
  private _visibilityHandler: (() => void) | null = null;

  // ── Lifecycle ──────────────────────────────────────────────

  override connectedCallback() {
    super.connectedCallback();
    this._resolveViewer();
    void this._fetchWatched()
      .then(() => this._enrichment)
      .then(() => this._checkCoupons());
    // A hurried pass ends once its rows are enriched, so the next one waits for it.
    this._unhurry = hurryOnSignal(async () => {
      await this._pollTick();
      await this._enrichment;
    });
    this._pollOffsetTimer = setTimeout(() => {
      this._pollOffsetTimer = null;
      this._startPolling();
    }, WatchTableV2.POLL_OFFSET_MS);
    this._visibilityHandler = () => {
      if (document.hidden) {
        this._stopPolling();
      } else {
        this._startPolling();
        void this._poll();
      }
    };
    document.addEventListener("visibilitychange", this._visibilityHandler);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._stopPolling();
    this._unhurry?.();
    this._unhurry = null;
    if (this._pollOffsetTimer !== null) {
      clearTimeout(this._pollOffsetTimer);
      this._pollOffsetTimer = null;
    }
    if (this._visibilityHandler) {
      document.removeEventListener("visibilitychange", this._visibilityHandler);
      this._visibilityHandler = null;
    }
  }

  override updated(changedProperties: PropertyValues) {
    super.updated(changedProperties);
    if (
      this._initialLoadDone &&
      (changedProperties.has("historyTransactions") || changedProperties.has("historyStatusMap"))
    ) {
      this._enrichWatchedWithHistory();
    }
    if (changedProperties.has("_couponMap") || changedProperties.has("_watchedTransactions")) {
      this._emitIfClaimablesChanged();
    }
  }

  private _resolveViewer() {
    this._viewerPubKeyB64 = connectionService.client?.myPubKey
      ? (connectionService.myPubKeyB64 ?? "")
      : "";
  }

  private _emitIfClaimablesChanged() {
    const key = this.claimableItems
      .map(ci => `${ci.transaction.id}${ci.expired ? ":expired" : ""}`)
      .sort()
      .join(",");
    if (key === this._prevClaimableKey) return;
    this._prevClaimableKey = key;
    this.dispatchEvent(new CustomEvent("coupons-changed", { bubbles: true, composed: true }));
  }

  private _startPolling() {
    if (this._pollInterval !== null) return;
    this._pollInterval = setInterval(() => void this._poll(), WatchTableV2.POLL_MS);
  }

  private _stopPolling() {
    if (this._pollInterval !== null) {
      clearInterval(this._pollInterval);
      this._pollInterval = null;
    }
  }

  /** The regular poll: the watch list, then the HOT bridge for its coupons. A hurried pass reads
   * the list only, since a transaction signal says nothing about Ethereum. */
  private async _poll() {
    if (document.hidden) return;
    await this._pollTick();
    await this._enrichment;
    await this._checkCoupons();
  }

  private async _pollTick() {
    if (document.hidden || this._refreshInFlight) return;
    this._refreshInFlight = true;
    try {
      await this._fetchWatched();
    } finally {
      this._refreshInFlight = false;
    }
  }

  // ── Data fetching ──────────────────────────────────────────

  private async _fetchWatched() {
    if (!this._initialLoadDone) {
      this._loading = true;
    }
    const gen = ++this._fetchGen;
    try {
      const entries = await watchedTransactionsDB.getAllWatchedIds();
      if (gen !== this._fetchGen) return;
      this._showCoupons(++this._couponGen, entries);
      if (entries.length === 0) {
        this._watchedTransactions = [];
        this._unresolvedEntryIds = [];
        this._entryIdByTxId.clear();
        return;
      }

      const txs = await Promise.all(
        entries.map(entry =>
          transactionService
            .getTransaction(entry.id)
            .then(tx => (tx?.id != null ? tx : null))
            .catch(() => null)
        )
      );
      if (gen !== this._fetchGen) return;
      const entryIdByTxId = new Map<string, string>();
      const unresolved: string[] = [];
      const resolved: Transaction[] = [];
      entries.forEach((entry, i) => {
        const tx = txs[i];
        if (tx) {
          resolved.push(tx);
          entryIdByTxId.set(tx.id, entry.id);
        } else {
          unresolved.push(entry.id);
        }
      });
      this._entryIdByTxId = entryIdByTxId;
      this._watchedTransactions = resolved;
      this._unresolvedEntryIds = unresolved;
      this._enrichment = this._enrichWatchedWithHistory();
    } catch (e) {
      console.error("[watch-table-v2] Failed to fetch watched items:", e);
      if (!this._initialLoadDone) {
        this._watchedTransactions = [];
        this._unresolvedEntryIds = [];
      }
    } finally {
      // Only the newest pass settles the load flags — a superseded one flipping `_initialLoadDone`
      // would switch the live pass's error branch from "clear the rows" to "keep the stale ones".
      if (gen === this._fetchGen) {
        this._loading = false;
        this._initialLoadDone = true;
      }
    }
  }

  /**
   * Cross-reference watched items with history data (passed from history-table-v2),
   * enrich Proposals with superseding tx data, fetch get_status for items
   * not found in history or needing backend status, and extract coupons.
   */
  private async _enrichWatchedWithHistory() {
    const gen = ++this._enrichmentGen;
    try {
      const historyItems = this.historyTransactions;

      // 1. Build superseding map from history + watched transactions
      const supersedingMap = new Map<string, Transaction>();
      const allTxs = [...historyItems, ...this._watchedTransactions];
      for (const htx of allTxs) {
        for (const child of htx.history || []) {
          const existing = supersedingMap.get(child.id);
          if (!existing || htx.timestamp > existing.timestamp) {
            supersedingMap.set(child.id, htx);
          }
        }
      }

      // 2. Replace watched Proposals/Commitments with their superseding tx
      const replaceableIds = new Set(
        this._watchedTransactions
          .filter(
            tx =>
              tx.tx_type === TransactionType.Proposal || tx.tx_type === TransactionType.Commitment
          )
          .map(p => p.id)
      );
      let changed = false;
      this._watchedTransactions = this._watchedTransactions.map(tx => {
        if (!replaceableIds.has(tx.id)) return tx;
        let superseding = supersedingMap.get(tx.id);
        if (!superseding) return tx;
        // Follow the chain transitively to the latest superseding tx
        // (e.g. Proposal → Commitment → Accept → Receipt).
        const visited = new Set<string>([tx.id]);
        while (true) {
          const next = supersedingMap.get(superseding.id);
          if (!next || visited.has(superseding.id)) break;
          visited.add(superseding.id);
          superseding = next;
        }
        changed = true;
        return { ...superseding, id: tx.id };
      });
      if (changed) this.requestUpdate();

      // 3. Copy matching entries from historyStatusMap (skip superseded items
      //    whose status would be stale — the superseding tx is the ground truth)
      const nextStatus = new Map(this._statusMap);
      for (const id of supersedingMap.keys()) {
        nextStatus.delete(id);
      }
      for (const [id, status] of this.historyStatusMap) {
        const isWatched = this._watchedTransactions.some(tx => tx.id === id);
        if (isWatched && !supersedingMap.has(id)) nextStatus.set(id, status);
      }

      // 4. Always re-fetch get_status for non-superseded Proposals/Commitments
      //    and Parked/ParkedSpend items so stale OutstandingActionBy statuses are
      //    replaced with the current backend value (mirrors history-table-v2).
      const needsFetch = this._watchedTransactions.filter(tx => {
        if (STATUS_UNSUPPORTED_TX_TYPES.has(tx.tx_type)) return false;
        if (tx.tx_type === TransactionType.Parked || tx.tx_type === TransactionType.ParkedSpend)
          return true;
        if (supersedingMap.has(tx.id) && tx.tx_type !== TransactionType.Commitment) return false;
        if (replaceableIds.has(tx.id)) return true;
        return false;
      });

      if (needsFetch.length > 0) {
        const results = await Promise.all(
          needsFetch.map(tx =>
            transactionService
              .getStatus(tx.id, tx.tx_type)
              .then(s => [tx.id, s] as const)
              .catch(() => null)
          )
        );
        if (gen !== this._enrichmentGen) return;
        for (const r of results) {
          if (r) nextStatus.set(r[0], r[1]);
        }
      }

      if (gen !== this._enrichmentGen) return;
      this._statusMap = nextStatus;

      // 5. Extract coupons from RAVEExecuted statuses
      await this._extractCoupons();
    } catch (e) {
      console.error("[watch-table-v2] Enrichment failed:", e);
    }
  }

  /** Store the claim URL of each coupon a watched transaction's run computed, for the entries
   * that have none yet, and show what the store then holds. */
  private async _extractCoupons() {
    let stored = false;
    for (const [txId, status] of this._statusMap) {
      const coupon = couponFromStatus(status.status, txId);
      if (!coupon) continue;
      const dbEntry = await watchedTransactionsDB.getEntry(txId);
      if (dbEntry && !dbEntry.couponUrl) {
        await watchedTransactionsDB.updateCouponUrl(txId, couponClaimUrl(coupon));
        stored = true;
      }
    }
    if (stored) await this.reloadCoupons();
  }

  private _showCoupons(gen: number, entries: WatchedTransactionEntry[]) {
    if (gen !== this._couponGen) return;
    const coupons = new Map<string, WatchedCoupon>();
    for (const entry of entries) {
      if (!entry.couponUrl) continue;
      coupons.set(entry.id, {
        url: entry.couponUrl,
        coupon: couponFromClaimUrl(entry.couponUrl),
        settlement: entry.couponStatus,
      });
    }
    this._couponMap = coupons;
  }

  /**
   * Ask the HOT bridge about every coupon with nothing recorded (see CouponSettlement), and
   * record a redemption, or an expiry, that it reports. When the bridge cannot be reached
   * nothing changes, and the next poll asks again.
   */
  private async _checkCoupons(): Promise<void> {
    if (this._couponCheckInFlight) return;
    const open = [...this._couponMap].filter(
      (pair): pair is [string, WatchedCoupon & { coupon: string }] =>
        pair[1].coupon !== null && pair[1].settlement === undefined
    );
    if (open.length === 0) return;
    this._couponCheckInFlight = true;
    let recorded = false;
    try {
      const answers = await fetchCouponStatuses(open.map(([, c]) => c.coupon));
      for (const [id, { coupon }] of open) {
        const settlement = settlementFromRoute(answers.get(coupon), coupon);
        if (!settlement) continue;
        await watchedTransactionsDB.settleCoupon(id, settlement);
        recorded = true;
      }
    } catch (e) {
      console.warn("[watch-table-v2] Could not check coupon status; the next poll asks again:", e);
    } finally {
      this._couponCheckInFlight = false;
    }
    if (recorded) await this.reloadCoupons();
  }

  // ── Public API ─────────────────────────────────────────────

  async refreshAll() {
    transactionService.invalidateTransactionCache();
    this._statusMap = new Map();
    await this._fetchWatched();
  }

  get watchedCount(): number {
    return this._watchedTransactions.length + this._unresolvedEntryIds.length;
  }

  get claimableItems(): ClaimableWatchItem[] {
    const items: ClaimableWatchItem[] = [];
    for (const tx of this._watchedTransactions) {
      const coupon = this._couponMap.get(tx.id);
      if (!coupon || isCouponSettled(coupon.settlement)) continue;
      items.push({
        transaction: tx,
        couponUrl: coupon.url,
        expired: couponState(coupon.coupon, coupon.settlement).kind === "expired",
      });
    }
    return items;
  }

  /** Re-read the coupons from the store, as after Interaction Details settles one. */
  async reloadCoupons(): Promise<void> {
    const gen = ++this._couponGen;
    try {
      this._showCoupons(gen, await watchedTransactionsDB.getAllWatchedIds());
    } catch (e) {
      console.error("[watch-table-v2] Failed to re-read coupons:", e);
    }
  }

  async claimCouponById(txId: string): Promise<void> {
    const coupon = this._couponMap.get(txId);
    if (!coupon) return;
    await claimCoupon(coupon.url);
  }

  async dismissCouponById(txId: string): Promise<void> {
    await watchedTransactionsDB.settleCoupon(txId, "dismissed");
    await this.reloadCoupons();
  }

  // ── Unwatch ────────────────────────────────────────────────

  /** Stop watching a row's entry — the single unwatch path (the transaction dialog's Unwatch comes
   * through here too, so both delete the same way). Deletes the DB key the row was loaded from,
   * then re-reads the store: dropping the row from the local array instead would hide a delete that
   * didn't land (Dexie's delete on an absent key resolves silently), which is how an entry the user
   * believed cleared went on blocking migration. A failure keeps the row and says so — a watch item
   * that silently refuses to clear is a migration the user can't start. */
  async unwatchRow(rowId: string): Promise<void> {
    try {
      await watchedTransactionsDB.unwatchItem(this._entryIdByTxId.get(rowId) ?? rowId);
    } catch (err) {
      console.error("[watch-table-v2] Failed to unwatch item:", err);
      showToast({
        variant: "warning",
        icon: "exclamation-triangle",
        message: getCopy("unwatch-failed"),
      });
    }
    await this._fetchWatched();
    this.dispatchEvent(new CustomEvent("watch-changed", { bubbles: true, composed: true }));
  }

  private _unwatch(rowId: string, e: Event) {
    e.stopPropagation();
    void this.unwatchRow(rowId);
  }

  // ── Display rows (sorted by timestamp desc) ────────────────

  private get _displayRows(): Transaction[] {
    const sorted = [...this._watchedTransactions];
    sorted.sort((a, b) => b.timestamp - a.timestamp);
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
    return this._buildSupersedingMap(this._watchedTransactions);
  }

  private _renderEffectiveStatus(tx: Transaction): TemplateResult {
    const superseding = this._supersedingTxMap.get(tx.id);

    // 1. Terminal superseding types are DHT facts — they always take priority
    if (superseding) {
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
      }
    }

    // 2. Backend status for non-terminal states (OutstandingActionBy, TransferringOut, etc.)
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
        });
      }
    }

    // 3. Non-terminal superseding types (Commitment)
    if (superseding) {
      switch (superseding.tx_type) {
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

    // 4. Fallback: local client-side inference
    return renderHistoryStatusFromTransaction(tx, this._viewerPubKeyB64 || undefined, {
      applyHistoryOnlyAuthorRules: true,
    });
  }

  // ── Coupon actions ─────────────────────────────────────────

  private _renderCouponActions(txId: string) {
    const coupon = this._couponMap.get(txId);
    if (!coupon || couponState(coupon.coupon, coupon.settlement).kind !== "unredeemed") {
      return nothing;
    }

    return html`
      <sl-tooltip content=${getCopy("view-claim-info")} placement="top">
        <span class="action-btn" @click=${(e: Event) => this._claimCoupon(txId, e)}>
          <sl-icon
            library="material"
            name="search"
            style="color: var(--sl-color-primary-600)"
          ></sl-icon>
        </span>
      </sl-tooltip>
    `;
  }

  private async _claimCoupon(txId: string, e: Event) {
    e.stopPropagation();
    await this.claimCouponById(txId);
  }

  private async _dismissCoupon(txId: string, e: Event) {
    e.stopPropagation();
    await this.dismissCouponById(txId);
  }

  // ── Shared helpers ─────────────────────────────────────────

  private _handleRowClick(tx: Transaction) {
    this.dispatchEvent(
      new CustomEvent("row-select", {
        detail: tx,
        bubbles: true,
        composed: true,
      })
    );
  }

  // ── Desktop rendering ──────────────────────────────────────

  private _renderDesktopTable() {
    const txs = this._displayRows;

    return html`
      <table
        class="transactions-table action-list-table watch-table ${this._loading
          ? "has-skeletons"
          : ""} ${this.watchedCount === 0 && !this._loading ? "empty-table" : ""}"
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
            <th class="c5 right">
              <span class="th-text">${getCopy("time")}</span>
              <span class="th-icon"
                ><sl-tooltip content="${getCopy("time")}"
                  ><sl-icon library="material" name="watch_later"></sl-icon></sl-tooltip
              ></span>
            </th>
            <th class="c6 right">
              <span class="th-text">${getCopy("actions")}</span>
              <span class="th-icon"
                ><sl-tooltip content="${getCopy("actions")}"
                  ><sl-icon library="material" name="handshake"></sl-icon></sl-tooltip
              ></span>
            </th>
          </tr>
        </thead>
        <tbody>
          ${this._loading
            ? renderSkeletonRows(3, 6)
            : html`
                ${this.watchedCount === 0
                  ? html`<tr class="empty-row">
                      <td>${getCopy("no-watched")}</td>
                      <td></td>
                      <td></td>
                      <td></td>
                      <td></td>
                      <td></td>
                    </tr>`
                  : html`
                      ${repeat(
                        txs,
                        (tx: Transaction) => tx.id,
                        (tx: Transaction) => this._renderRow(tx)
                      )}
                      ${repeat(
                        this._unresolvedEntryIds,
                        (entryId: string) => entryId,
                        (entryId: string) => this._renderUnavailableRow(entryId)
                      )}
                    `}
              `}
        </tbody>
      </table>
    `;
  }

  /** A watched entry whose id no longer resolves to a transaction on this network. It has no
   * details to show and nothing to open — only its coupon (if one was persisted) and the unwatch
   * that clears it. */
  private _renderUnavailableRow(entryId: string) {
    return html`
      <tr class="unavailable-transaction">
        <td class="basic-transaction-info">
          <div class="cell-content">
            <sl-icon library="material" name="help" class="status-icon"></sl-icon>
            <span class="unavailable-label">${getCopy("watch-unavailable")}</span>
          </div>
        </td>
        <td class="c4"></td>
        <td class="c2 right"></td>
        <td class="c_status"></td>
        <td class="c5 right"></td>
        <td class="c6 right">
          <div class="cell-content">
            <div class="action-actions-wrapper">
              <div class="action-buttons">
                ${this._renderCouponActions(entryId)}
                <sl-tooltip content=${getCopy("unwatch")} placement="top">
                  <span class="unwatch-btn" @click=${(e: Event) => this._unwatch(entryId, e)}>
                    <sl-icon library="material" name="visibility_off"></sl-icon>
                  </span>
                </sl-tooltip>
              </div>
            </div>
          </div>
        </td>
      </tr>
    `;
  }

  private _renderRow(tx: Transaction) {
    return html`
      <tr class="viewable-transaction" @click=${() => this._handleRowClick(tx)}>
        <td class="basic-transaction-info">
          <div class="cell-content">
            <div class="identicon-outer">
              <identicon-component
                pubkey=${tx.id}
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
            <span class="amounts-row">${formatAmount(tx, this.units, TableType.History)}</span>
          </div>
        </td>
        <td class="c_status">
          <div class="cell-content">${this._renderEffectiveStatus(tx)}</div>
        </td>
        <td class="c5 right">
          <div class="cell-content">${renderDate(tx.timestamp)}</div>
        </td>
        <td class="c6 right">
          <div class="cell-content">
            <div class="action-actions-wrapper">
              <div class="action-buttons">
                ${this._renderCouponActions(tx.id)}
                <sl-tooltip content=${getCopy("unwatch")} placement="top">
                  <span class="unwatch-btn" @click=${(e: Event) => this._unwatch(tx.id, e)}>
                    <sl-icon library="material" name="visibility_off"></sl-icon>
                  </span>
                </sl-tooltip>
              </div>
            </div>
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
          ? this.watchedCount === 0
            ? html`<div class="empty-cards-message">${getCopy("no-watched")}</div>`
            : html`
                ${repeat(
                  txs,
                  (tx: Transaction) => `card-${tx.id}`,
                  (tx: Transaction) => this._renderMobileCard(tx)
                )}
                ${repeat(
                  this._unresolvedEntryIds,
                  (entryId: string) => `card-${entryId}`,
                  (entryId: string) => this._renderUnavailableMobileCard(entryId)
                )}
              `
          : nothing}
      </div>
    `;
  }

  private _renderUnavailableMobileCard(entryId: string) {
    return html`
      <div class="interaction-card">
        <div class="card-left" style="flex: 1; min-width: 0;">
          <div class="card-row-1">
            <sl-icon library="material" name="help" class="status-icon"></sl-icon>
            <span class="unavailable-label">${getCopy("watch-unavailable")}</span>
          </div>
        </div>
        <div class="card-right">
          <div class="card-status-row">
            ${this._renderCouponActions(entryId)}
            <sl-tooltip content=${getCopy("unwatch")} placement="top">
              <span class="unwatch-btn" @click=${(e: Event) => this._unwatch(entryId, e)}>
                <sl-icon library="material" name="visibility_off"></sl-icon>
              </span>
            </sl-tooltip>
          </div>
        </div>
      </div>
    `;
  }

  private _renderMobileCard(tx: Transaction) {
    return html`
      <div
        class="interaction-card"
        @click=${(e: Event) => {
          if ((e.target as Element).closest("sl-dropdown")) return;
          if ((e.target as Element).closest(".unwatch-btn")) return;
          if ((e.target as Element).closest(".action-btn")) return;
          this._handleRowClick(tx);
        }}
      >
        <div class="card-left" style="flex: 1; min-width: 0;">
          <div class="card-row-1">
            <div class="identicon-outer">
              <identicon-component
                pubkey=${tx.id}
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
            <span class="amounts-row">${formatAmount(tx, this.units, TableType.History)}</span>
            <span class="pipe-sep">|</span>
            <span class="time">${renderDate(tx.timestamp)}</span>
          </div>
        </div>
        <div class="card-right">
          <div class="card-status-row">
            <div class="card-status">${this._renderEffectiveStatus(tx)}</div>
            ${this._renderCouponActions(tx.id)}
            <sl-tooltip content=${getCopy("unwatch")} placement="top">
              <span class="unwatch-btn" @click=${(e: Event) => this._unwatch(tx.id, e)}>
                <sl-icon library="material" name="visibility_off"></sl-icon>
              </span>
            </sl-tooltip>
          </div>
        </div>
      </div>
    `;
  }

  // ── Main render ────────────────────────────────────────────

  override render() {
    return html`
      <div class="interaction-table-view">
        ${this._renderDesktopTable()} ${this._renderMobileCards()}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "watch-table-v2": WatchTableV2;
  }
}
