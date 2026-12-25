# Watch List Feature — Full Reference for Reconstruction

> **Purpose:** This document preserves every artifact, code path, and architectural decision
> behind the Watch List table feature as it existed at the time of removal. Use this as a
> blueprint to rebuild the feature (wholly or in part) without re-discovering design decisions.

> **Created:** 2026-03-28 (prior to deletion)

---

## Table of Contents

1. [Feature Overview](#1-feature-overview)
2. [Architecture Diagram](#2-architecture-diagram)
3. [Data Types](#3-data-types)
4. [Database Layer — `watched-items-db.ts`](#4-database-layer)
5. [Store Signals — `store.ts`](#5-store-signals)
6. [Store — `refreshAfterAction` Watched Integration](#6-refreshafteraction-integration)
7. [UI: Watch List Table Rendering — `transactions-view.ts`](#7-watch-list-table-rendering)
8. [UI: Watched Item Detail Modal — `watched-item-view.ts`](#8-watched-item-detail-modal)
9. [UI: Watched Status Rendering — `watched-status.ts`](#9-watched-status-rendering)
10. [UI: Envelope-Only Status — `renderWatchedStatusWithoutTx`](#10-envelope-only-status)
11. [Shared Render Utilities — Watch-Specific Parameters](#11-shared-render-utilities)
12. [Helper: `resolveWatchedForkSteps`](#12-helper-resolvewatchedforksteps)
13. [Helper: `mergeTransactionsForHistorySubrowLookup`](#13-helper-mergetransactionsforhistorysubrowlookup)
14. [Modal Integration — "Add to Watch List" Checkbox](#14-modal-integration)
15. [CSS — Watch List Table Styles](#15-css-styles)
16. [Copy Strings (i18n)](#16-copy-strings)
17. [Claimable Items / Coupon Pipeline](#17-claimable-items--coupon-pipeline)
18. [Cross-Signal Refresh Triggers](#18-cross-signal-refresh-triggers)
19. [Concurrency & Caching Invariants](#19-concurrency--caching-invariants)
20. [File Inventory](#20-file-inventory)

---

## 1. Feature Overview

The Watch List was a user-facing table on the dashboard that allowed users to track the
lifecycle of transactions and agreements they cared about. Key capabilities:

- **Add to watch list:** After creating a Proposal, Commitment, Structured Transaction, Swap,
  or Transfer Out, users could opt in (checkbox) to add the item to their watch list.
- **Status polling:** Each watched item's status was fetched via `get_status` zome calls on a
  60-second poll interval, with a 60-second TTL cache.
- **Terminal status optimization:** Items in terminal states (Completed, WarrantFound,
  RAVEExecuted) were cached indefinitely to avoid redundant zome calls.
- **Coupon claiming:** For RAVE-executed items, a coupon URL was extracted and presented
  with Claim / Copy / Dismiss actions.
- **Claimable items in Action table:** Unclaimed coupon items from the watch list were
  promoted into the Action table's top section for visibility.
- **Watched item detail modal:** Clicking a watched item opened a rich detail view with
  transaction flow, parties, amounts, related transactions, and status.
- **Unwatch:** Users could remove items from the watch list via the modal footer.

### Sub-features

| Sub-feature | Description | Key Files |
|-------------|-------------|-----------|
| Watch list table (desktop) | `<table>` with columns: type badge, parties, amounts, note, status, date, actions | `transactions-view.ts` lines 2172-2428 |
| Watch list cards (mobile) | Card-based layout for small screens | `transactions-view.ts` lines 2432-2600 |
| Claimable items pipeline | Coupon items from watch list promoted to Action table top | `transactions-view.ts` lines 648-685 |
| Watched item detail modal | `<watched-item-view>` custom element | `watched-item-view.ts` |
| Add-to-watch-list checkbox | Toggle in creation modals | `propose-transfer.ts`, `transfer-credits.ts`, `structured-transaction.ts` |
| Auto-watch (no checkbox) | Certain flows always add to watch | `hot-reserve-swap.ts`, `transfer-out.ts` |
| Status rendering | Watch-specific status with envelope overrides | `watched-status.ts`, `shared-status.ts` |
| Coupon claim/dismiss | Open bridge URL, copy URL, dismiss confirmation | `watched-item-view.ts`, `transactions-view.ts` |

---

## 2. Architecture Diagram

```
┌─────────────────────────────────────────────────────────────────────┐
│                        transactions-view.ts                         │
│  ┌──────────────┐  ┌──────────────┐  ┌───────────────────────────┐ │
│  │ Action Table  │  │ Watch Table  │  │ History Table (dashboard) │ │
│  │ (includes     │  │ (dedicated   │  │                           │ │
│  │  claimables)  │  │  section)    │  │                           │ │
│  └──────┬───────┘  └──────┬───────┘  └───────────┬───────────────┘ │
│         │                  │                       │                 │
│         │    ┌─────────────┤                       │                 │
│         │    │             │                       │                 │
│         ▼    ▼             ▼                       ▼                 │
│  ┌──────────────────────────────────────────────────────────────┐   │
│  │                      UnytStore (store.ts)                    │   │
│  │  ┌────────────┐  ┌───────────┐  ┌──────────┐  ┌──────────┐ │   │
│  │  │transactions│  │  watched  │  │watchedIds│  │  history  │ │   │
│  │  │  signal    │  │  signal   │  │  signal  │  │  signal   │ │   │
│  │  └─────┬──────┘  └─────┬─────┘  └────┬─────┘  └────┬─────┘ │   │
│  │        │               │              │              │       │   │
│  │        │    ┌──────────┴──────────────┘              │       │   │
│  │        │    │                                        │       │   │
│  │        │    ▼                                        │       │   │
│  │        │  ┌──────────────────┐                       │       │   │
│  │        │  │ watchedItemsDB   │                       │       │   │
│  │        │  │ (IndexedDB +     │                       │       │   │
│  │        │  │  in-memory cache) │                      │       │   │
│  │        │  └────────┬─────────┘                       │       │   │
│  │        │           │                                 │       │   │
│  │        ▼           ▼                                 ▼       │   │
│  │  ┌──────────────────────────────────────────────────────┐   │   │
│  │  │            connectionService.enqueueZomeCall          │   │   │
│  │  │  get_status | get_transaction | getActionableLinks    │   │   │
│  │  └──────────────────────────────────────────────────────┘   │   │
│  └──────────────────────────────────────────────────────────────┘   │
│                                                                     │
│  ┌──────────────────────────────────────────────────┐               │
│  │        refreshAfterAction (RAF batching)          │               │
│  │  sync: removeItem ──► RAF: history, ledger,       │               │
│  │  creditLimit, watched.refresh, watchedIds.refresh │               │
│  └──────────────────────────────────────────────────┘               │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 3. Data Types

### `InteractionStatusCombined` (from `types/transactions.ts`)

```typescript
export interface InteractionStatusCombined {
  addedDate: number;
  context?: string | undefined;
  dataType: string;
  id: string;
  status: WatchStatus;
  initial_amount?: Units;
  action_message: string;
  related_transaction: Transaction[];
  outstandingActionByAgents?: string[];
  coupon?: string;
  couponClaimed?: boolean;
}
```

### `WatchStatus` (from `types/transactions.ts`)

```typescript
export type WatchStatus =
  | OutstandingActionBy
  | "ActiveAgreement"
  | "TransferringOut"
  | "AwaitingCoupon"
  | "Completed"
  | "Unavailable"
  | "WarrantFound"
  | { RAVEExecuted: Transaction };

type OutstandingActionBy = { OutstandingActionBy: AgentPubKeyB64[] };
```

### `InteractionStatus` (from `types/transactions.ts`)

Note: This type is also used by `get_status` zome responses elsewhere, so it may
still exist in the codebase. If it was removed, here is its definition:

```typescript
export interface InteractionStatus {
  id: string;
  status: WatchStatus;
  initial_amount?: Units;
  action_message: string;
  related_transaction: Transaction[];
  validation_receipts?: any[];
}
```

### `WatchedItem` (from `watched-items-db.ts`)

```typescript
export interface WatchedItem {
  id: string;
  addedDate: number;
  dataType: string;
  context?: string | undefined;
  status?: string;
  couponClaimed?: boolean;
  lastKnownCoupon?: string;
  txType?: string;
  isFlowComplete?: boolean;
}
```

---

## 4. Database Layer

**File:** `services/db/watched-items-db.ts`

The `WatchedItemsDB` class extended `BaseDB` (Dexie wrapper) with an IndexedDB table
`watchedItems` indexed on `id, addedDate, dataType`, plus an in-memory `cachedItems` Map
with 60s TTL and 200-entry LRU cap.

### Concurrency Model

- `_dbLock`: Promise-chain mutex serializing all IndexedDB + cache mutations
- `_cacheGen`: Generation counter preventing stale Phase C writes after `invalidateCache`
- Three-phase pattern for `getWatchedItems`:
  - **Phase A (lock):** Read IndexedDB rows + snapshot `_cacheGen`
  - **Phase B (free):** Zome calls (`get_status`, `get_transaction`) — cache reads only
  - **Phase C (lock):** Apply cache writes + persist status updates (skip if `_cacheGen` changed)

### Key Methods

| Method | Purpose | Lock? |
|--------|---------|-------|
| `watchItem(hash, dataType, context?, txType?)` | Upsert into IndexedDB, clear cache entry, refresh signals | Yes (then refresh outside lock) |
| `unwatchItem(hash)` | Delete from IndexedDB + cache, refresh signals | Yes (then refresh outside lock) |
| `markCouponClaimed(hash)` | Mark coupon claimed in IndexedDB + cache, refresh signals | Yes (Dexie tx inside) |
| `getWatchedItems(onlyRefreshId?)` | Full fetch with phased locking | Phases A+C only |
| `getWatchedItemStatus(id)` | Single-item fetch with phased locking | Phases A+C only |
| `getWatchedItemIds()` | IndexedDB-only read (no zome calls) | Yes |
| `invalidateCache(id?)` | Bump `_cacheGen`, delete cache entries | Yes |
| `invalidateNonTerminalCache()` | Bump `_cacheGen`, delete non-terminal entries | Yes |

### `_fetchWatchedStatuses` — The Core Fetch Logic

This private method performed the actual zome calls for each watched item:

1. **Cache hit (within TTL):** Return cached data, skip zome call
2. **Terminal cache hit (expired TTL):** Return cached data for Completed/WarrantFound/RAVEExecuted
3. **Unsupported tx types:** Directly mark as Completed (no `get_status` call)
4. **Commitment special case:** Fetch the parent Proposal hash first, then `get_status` on that
5. **Normal path:** Call `get_status`, extract coupon from RAVEExecuted, fetch `get_transaction` if `related_transaction` is empty
6. **Flow-complete detection:** Combine backend terminal status + `isTransactionEndedForViewer`

Returns accumulated arrays: `results`, `statusUpdates`, `cacheWrites`, `watchedMetadataUpdates`

### Helper Functions

```typescript
function isTerminalWatchStatus(status: WatchStatus): boolean {
  return (
    status === "Completed" ||
    status === "WarrantFound" ||
    (typeof status === "object" && status !== null && "RAVEExecuted" in status)
  );
}

function watchStatusToLabel(status: WatchStatus): string {
  if (status === "ActiveAgreement") return "active agreement";
  if (status === "TransferringOut") return "transferring out";
  if (status === "AwaitingCoupon") return "awaiting coupon";
  if (status === "Completed") return "completed";
  if (status === "Unavailable") return "unavailable";
  if (status === "WarrantFound") return "warrant found";
  if (typeof status === "object" && "OutstandingActionBy" in status) return "awating action by";
  if (typeof status === "object" && "RAVEExecuted" in status) return "completed";
  return "unknown";
}
```

### Full Source

The complete `watched-items-db.ts` was 634 lines. See the git history at the commit
where this file was deleted for the full source.

---

## 5. Store Signals

**File:** `services/client/signal-store/store.ts`

### `watchedIds` Signal

```typescript
watchedIds = customSignalGeneric<WatchedItem>({
  client: this.client,
  fetchCollection: () => watchedItemsDB.getWatchedItemIds(),
  sortFn: (a: WatchedItem, b: WatchedItem) => b.addedDate - a.addedDate,
  identifyFn: (item: WatchedItem) => item.id as unknown as HoloHashB64,
  pollIntervalMs: 1000 * 60,
});
```

- Purpose: Fast IndexedDB-only list for rendering table rows before statuses load
- Poll: 60 seconds
- Sort: Newest first by `addedDate`

### `watched` Signal

```typescript
watched = customSignalGeneric<InteractionStatusCombined>({
  client: this.client,
  fetchCollection: (id?: string) => {
    return watchedItemsDB.getWatchedItems(id);
  },
  fetchSingle: (id: HoloHashB64) => {
    return watchedItemsDB.getWatchedItemStatus(id as string);
  },
  sortFn: (a: InteractionStatusCombined, b: InteractionStatusCombined) =>
    b.addedDate - a.addedDate,
  identifyFn: (item: InteractionStatusCombined) => item.id as unknown as HoloHashB64,
  pollIntervalMs: 1000 * 60,
  skipWatchFetch: true,
  persistant: true,
  reconcileEveryNTicks: 5,
});
```

- Purpose: Full status data for each watched item (with zome calls)
- Poll: 60 seconds
- `skipWatchFetch: true`: Don't fetch on first watch (wait for explicit refresh)
- `persistant: true`: Merge new data with existing items (don't replace)
- `reconcileEveryNTicks: 5`: Every 5th tick (~5 min), do a full replace to remove stale items

### `transactions.secondCompleteFn` Integration

When a transaction validates (via `validRecord`), the secondCompleteFn:
1. Calls `watchedItemsDB.invalidateNonTerminalCache()` (fire-and-forget)
2. Calls `this.watched.refresh()` (fire-and-forget)

This ensures watched items update when transactions they track complete.

---

## 6. `refreshAfterAction` Integration

The `refreshAfterAction` method accepted an optional `watchedId` parameter:

```typescript
public refreshAfterAction(opts?: {
  removeTransactionId?: string | undefined;
  watchedId?: string | null;        // <-- Watch-specific
  includeTransactions?: boolean | undefined;
}): void
```

### Accumulation Logic

```typescript
// Accumulate parameters so earlier calls' watchedIds aren't lost.
if (opts?.watchedId !== undefined) {
  if (opts.watchedId === null) {
    this._pendingFullWatchedRefresh = true;
    this._pendingWatchedIds.clear();
  } else {
    this._pendingWatchedIds.add(opts.watchedId);
  }
}
```

### RAF Body — Watched Refresh

```typescript
if (fullWatchedRefresh || watchedIds.size > 0) {
  const inv = watchedItemsDB.invalidateNonTerminalCache();
  refreshPromises.push(inv.then(() => this.watched.refresh()));
}
if (fullWatchedRefresh || watchedIds.size > 0) {
  refreshPromises.push(this.watchedIds.refresh());
}
```

### Re-queue Check

```typescript
if (
  this._pendingBasicRefresh ||
  this._pendingWatchedIds.size > 0 ||
  this._pendingFullWatchedRefresh ||
  this._pendingIncludeTransactions
) {
  this._pendingBasicRefresh = false;
  this.refreshAfterAction({});
}
```

### Call Sites with `watchedId`

Every `handle*` method in `transactions-view.ts` that acted on a transaction passed
`watchedId: transaction.id` (or the relevant ID) to `refreshAfterAction`. This ensured
the watched item's status refreshed after the action. Examples:

- `handleAcceptTransaction` → `watchedId: transaction.id`
- `handleCollect` → `watchedId: transaction.id`
- `handleReclaimBalance` → `watchedId: transaction.id`
- `handleCommitToProposal` → `watchedId: transaction.id`
- `handleAccept` → `watchedId: transaction.id`
- `handleReceipt` → `watchedId: transaction.id`
- `handleRejectTransaction` → `watchedId: transaction.id`
- `handleRejectProposal` → `watchedId: transaction.id`
- `_handleTransactionCreated` (counter-proposal) → `watchedId: event.detail.originalProposalId`
- `@transaction-completed` handler → `watchedId: interactionId || null`
- `watched-item-view @transaction-flow-action` → `watchedId: tx.id`
- `act-on-agreement @agreement-act-submitted` → `watchedId: this._currentInteraction?.id || ...`

---

## 7. Watch List Table Rendering

**File:** `transactions-view.ts`

### State Properties

```typescript
@state() private _showAllWatchedItems = false;
@state() private _showWatched = true;
@state() private _showWatchedItemDialog = false;
@state() private _currentWatchedItem: InteractionStatusCombined | null = null;
@state() private _currentWatchedStatusTx: Transaction | null = null;
@state() private _watchedRefresh = false;
@state() private _watchedSpinActive = false;
@state() private _watchedShouldSpin = false;
@state() private _onWatchedSpinIter = 0;
@state() private _watchedRefreshTriggered = false;
@state() private _watchedTxPrefetching = false;
@state() private _prefetchedWatchedTx: Map<string, Transaction> = new Map();

@query("#watched-gliding-container") private _watchedGlidingContainer?: HTMLElement;
@query("#watched-content") private _watchedContent?: HTMLElement;
```

### Claimable Items Pipeline (Lines 648-685)

This logic extracted coupon items from watched data and promoted them to the Action table:

```typescript
const watchedDataMap = watchedResult.status === "completed"
  ? (watchedResult.value as InteractionStatusCombined[])
  : [];
const watchedItems = watchedDataMap.filter(w => w.related_transaction?.length > 0);

// Claimable = has coupon + not yet claimed
const claimableItems = watchedDataMap.filter(
  w => w.coupon && !w.couponClaimed && w.related_transaction?.length > 0
);

// Dedup: collect ALL related_transaction IDs from claimable items
const claimableTxIds = new Set<string>();
for (const ci of claimableItems) {
  for (const rtx of ci.related_transaction ?? []) {
    if (rtx?.id) claimableTxIds.add(String(rtx.id));
  }
}

// Action table = claimables first, then transactions minus claimable IDs, then transfer-in requests
const transactionsWithoutClaimable = allTransactions.filter(
  tx => !claimableTxIds.has(String(tx.id))
);
const allActionableItems = [
  ...claimableItems,
  ...transactionsWithoutClaimable,
  ...pendingTransferInRequests,
];
```

### Watch Table Section (~Lines 2113-2600)

The watched table section included:
- Section header with title, refresh button (with spin animation), expand/collapse toggle
- Desktop `<table>` with `.watch-list-table` class
- Columns: Type badge, Parties, Amount, Note, Status, Date, Actions (unwatch button)
- "Show more" row for pagination (`ACTION_WATCH_MAX_ROWS = 10`)
- Mobile cards layout with `.watch-list-cards` class

### Claimable Row Rendering (~Lines 840-970)

The `renderClaimableRow` function rendered coupon items in the Action table:
- Showed "Claim" and "Dismiss" buttons
- Claim opened the HOT Bridge URL and marked coupon as claimed
- Dismiss called `markCouponClaimed` to hide the item

---

## 8. Watched Item Detail Modal

**File:** `components/transactions/modals/watched-item-view.ts` — 1652 lines

Custom element: `<watched-item-view>`

Properties:
- `watchedItem: InteractionStatusCombined | null`
- `resolvedStatusTx: Transaction | null`
- `units: UnitDetail[]`

Events dispatched:
- `close-dialog` — Close the modal
- `refresh-watched` — Trigger watch list refresh
- `open-transaction` — Open a related transaction detail
- `transaction-flow-action` — Forward an action from the flow tree

Key features:
- Transaction flow tree visualization
- Party boxes (spender/receiver) with amounts
- Trade card layout for trade-type transactions
- Related transactions expandable section
- Coupon claim/copy/dismiss section with confirmation dialog
- Unwatch button in footer
- Smart agreement metadata (title, lane defs, executor, etc.)

The full source was 1652 lines (see git history for complete code).

---

## 9. Watched Status Rendering

**File:** `components/transactions/shared/watched-status.ts` — 68 lines

```typescript
export function renderWatchedStatus(
  item: InteractionStatusCombined,
  resolvedStatusTx?: Transaction
): TemplateResult {
  const related = item.related_transaction;
  if (!related?.length && !resolvedStatusTx) {
    return renderWatchedStatusWithoutTx(item);
  }

  const myPubKey = connectionService.client?.myPubKey
    ? encodeHashToBase64(connectionService.client.myPubKey) : "";
  const v = myPubKey || undefined;

  let statusTx: Transaction;
  if (resolvedStatusTx) {
    statusTx = resolvedStatusTx;
  } else {
    // Priority: latest authored stage > ID-match tx > related_transaction[0] > grouped parent
    const authoredTx = v ? findLatestAuthoredStage(related!, v) : undefined;
    const idMatchTx = related!.find(t => t.id === item.id);
    const fallbackTx = idMatchTx ?? related![0];
    const baseTx = authoredTx ?? fallbackTx;
    if (!baseTx) return renderWatchedStatusWithoutTx(item);

    let parentTx: Transaction | undefined;
    for (const candidate of related!) {
      if (candidate.history?.some(h => h.id === item.id)) {
        if (!parentTx || candidate.timestamp > parentTx.timestamp) {
          parentTx = candidate;
        }
      }
    }
    statusTx = parentTx ?? baseTx;
  }

  const merged = mergeBackendOrInferredOutstandingAgents(statusTx, v, item.outstandingActionByAgents);
  return renderTransactionStatus(statusTx, v, {
    watchStatus: item.status,
    actionMessage: item.action_message,
    ...(merged != null ? { outstandingActionByAgents: merged } : {}),
  });
}
```

---

## 10. Envelope-Only Status

**File:** `components/transactions/shared/shared-status.ts` — function `renderWatchedStatusWithoutTx` (lines 394-510)

Handled status display when there was no transaction payload. Covered:
- `OutstandingActionBy` (with agent pubkeys for identicons)
- `Completed` / `RAVEExecuted`
- Canceled/Rejected (from `action_message`)
- `AwaitingCoupon`
- `TransferringOut`
- `WarrantFound`
- `Unavailable`
- `ActiveAgreement`
- Fallback to `action_message` or "unknown"

Each case rendered a `<sl-tooltip>` with an `<sl-icon>` and `<span class="status-label">`.

---

## 11. Shared Render Utilities

### `renderInteractionTypeStageDirection` (shared-render.ts)

Had an optional 4th parameter `watchItemStatus?: WatchStatus`:

```typescript
export const renderInteractionTypeStageDirection = (
  tx: Transaction,
  tableType?: TableType,
  useIdenticon?: boolean,
  watchItemStatus?: WatchStatus  // <-- Watch-specific
) => {
  const { icon, label } = extractBadgeText(tx, tableType, watchItemStatus);
  // ...renders badge tag...
};
```

### `extractBadgeText` (shared-render.ts)

Had an optional 3rd parameter `watchItemStatus?: WatchStatus`:

```typescript
export const extractBadgeText = function (
  tx: Transaction,
  _tableType?: TableType,
  watchItemStatus?: WatchStatus  // <-- Watch-specific
) {
  // Watch-only: backend marks lane-bridge spend leg as TransferringOut
  if (watchItemStatus === "TransferringOut") {
    return { icon: "box-arrow-up-right", label: getCopy("transfer-out") };
  }
  // ... rest of badge logic ...
};
```

---

## 12. Helper: `resolveWatchedForkSteps`

**File:** `utils/transaction-helpers.ts` — lines 1862-1944

This function was designed for the watched modal fork chart but had **zero callers** at
time of removal. It computed step list + anchor index for flow visualization when actions
are merged into the transaction flow (no separate "Possible Actions" block).

```typescript
export function resolveWatchedForkSteps(
  tx: Transaction,
  steps: FlowStep[],
  possibleActions: PossibleFlowAction[]
): { steps: FlowStep[]; anchorIndex: number; removedStepCounts?: Record<string, number> } | null
```

Key behaviors:
- Payment at Commitment: drops Accept from step list when head tx is still Commitment
- Filters fork-overlapping steps from the tail
- Sets `altLabel` for Accept→Reject when both "send" and "reject" are possible

---

## 13. Helper: `mergeTransactionsForHistorySubrowLookup`

**File:** `utils/transaction-helpers.ts` — lines 1128-1153

This function is **generic** and was kept in the codebase (with watch-specific JSDoc removed).
It merges flat history with `related_transaction` from carriers so sub-row augmentation
can find Rejects that the history API never returned as top-level rows.

When rebuilding the watch list, pass watched items as carriers:

```typescript
const historySubrowLookupTxs = mergeTransactionsForHistorySubrowLookup(
  allHistoryItems,
  watchedResult.status === "completed"
    ? (watchedResult.value as InteractionStatusCombined[])
    : []
);
```

---

## 14. Modal Integration

### `propose-transfer.ts`

```typescript
@state() private addToWatchedItems: boolean = true;

// After counter-proposal:
if (addToWatchedItems && !_isCounterToOwnProposal) {
  fireAndForget(
    watchedItemsDB.watchItem(resultId, "transaction", getCopy("countered")),
    "watch counter"
  );
}

// After new proposal:
if (addToWatchedItems) {
  fireAndForget(
    watchedItemsDB.watchItem(res.id, "transaction", getCopy("proposal-created")),
    "watch proposal"
  );
}

// UI: sl-switch with getCopy("add-to-watched-items")
// When counter-to-own-proposal: shows getCopy("already-tracking-watched") instead
```

### `transfer-credits.ts`

```typescript
@state() addToWatchedItems = false;  // Default false, set true for "request" mode
// After create: watchedItemsDB.watchItem(res.id, "transaction", getCopy("commitment-created"))
```

### `structured-transaction.ts`

```typescript
@state() addToWatchedItems = false;
// After create: await watchedItemsDB.watchItem(res, "agreement", "A structured transaction I created")
```

### `hot-reserve-swap.ts`

```typescript
// Always auto-watch (no checkbox):
fireAndForget(
  watchedItemsDB.watchItem(res.id, "transaction", "HOT to HF Swap"),
  "watch swap commitment"
);
```

### `transfer-out.ts`

```typescript
// Always auto-watch (no checkbox):
await watchedItemsDB.watchItem(parkedSpendId, "Transfer Out", "Bridging");
```

---

## 15. CSS Styles

**File:** `components/transactions/shared/transaction-table-css.ts`

Watch-list-specific CSS selectors:

- `.transactions-table.watch-list-table` — Main table styling
- `.watch-list-table thead`, `.watch-list-table tbody td` — Column layout
- `.watch-list-table td.c4`, `.c5`, `.c_status`, `.c6` — Per-column sizing
- `.watched-status`, `.status-text-full`, `.status-text-short` — Status rendering
- `.watch-list-table td.c4 .parties` — Parties column in watched context
- Various responsive breakpoints adjusting column visibility

The CSS rules were spread across multiple locations in the file (lines 101-112,
192, 198, 303-304, 311-312, 320-321, 361, 372, 464-465, 479, 1388-1452, 1552,
1580-1587). The mobile cards used shared `.interaction-cards` rules.

---

## 16. Copy Strings

All i18n keys used by the watch list feature (from `copy/copy.ts`):

### Watch List UI Keys

| Key | en-US |
|-----|-------|
| `add-to-watched-items` | "Add to watch list?" |
| `already-tracking-watched` | "Already tracking in your watched list" |
| `watch` | "Watch" |
| `unwatch` | "Unwatch" |
| `watch-info` | "Watch Info" |
| `watched-table-title` | "Watch List" |
| `no-watched` | "No items in watch list." |
| `confirm-unwatch` | "Are you sure you want to stop watching this item?" |

### Coupon Keys

| Key | en-US |
|-----|-------|
| `awaiting coupon` | "Awaiting coupon" |
| `claim-coupon` | "Transfer Out" |
| `coupon-instructions-1` | "Click claim to open the HOT Bridge in your default browser and confirm transfer." |
| `coupon-instructions-2` | "Copy the coupon url if necessary." |
| `coupon-instructions-3` | "Select \"Dismiss\" if you have no intention of collecting these funds..." |
| `coupon-dismiss-confirm` | "Are you sure you'd like to dismiss this transfer claim?..." |
| `coupon-dismiss-title` | "Dismiss Transfer Claim" |

### Status Keys (shared but used by watch list)

| Key | en-US |
|-----|-------|
| `active-agreement` | "Active Agreement" |
| `transferring out` | "Transferring out" |
| `completed` | "Completed" |

All keys had translations for: en-US, ru-RU, it-IT, fr-FR, de-DE, es-ES, tr-TR
(some keys were English-only).

---

## 17. Claimable Items / Coupon Pipeline

The coupon feature allowed RAVE-executed transactions to issue a claim URL via the
HOT Bridge. The pipeline was:

1. **Backend:** `get_status` returns `{ RAVEExecuted: Transaction }` with
   `output.computed_values.coupons` containing a map of `{ link_hash: coupon_string }`
2. **DB Layer:** `_fetchWatchedStatuses` extracts the coupon for the relevant
   transaction by looking up its link hash in the `coupons` map, stores as
   `lastKnownCoupon` in IndexedDB, adds `coupon` field to `InteractionStatusCombined`
3. **Store:** `watched` signal delivers items with `coupon` and `couponClaimed` fields
4. **View — Action Table:** Items with `coupon && !couponClaimed` are promoted to
   `claimableItems` at the top of the Action table
5. **View — Claim Action:** Opens the coupon URL below
6. **View — Dismiss:** Calls `watchedItemsDB.markCouponClaimed(id)` to hide the item
7. **Watch Modal:** Shows full coupon section with Claim/Copy URL/Dismiss buttons

### Coupon URL Format

```
{VITE_HOT_BRIDGE_URL}/claim?c={encodeURIComponent(coupon)}
```

`VITE_HOT_BRIDGE_URL` is the HOT bridge origin the app was built or started with, `https://hot-bridge.unyt.dev` on TestNet.

---

## 18. Cross-Signal Refresh Triggers

```
transactions.secondCompleteFn ──► watchedItemsDB.invalidateNonTerminalCache()
                               ──► watched.refresh()

refreshAfterAction(opts) ──► watchedItemsDB.invalidateNonTerminalCache() [when watched requested]
                          ──► watched.refresh()                          [when watched requested]
                          ──► watchedIds.refresh()                       [when watched requested]

watchedItemsDB.watchItem()   ──► watchedIds.refresh()
                              ──► watched.refresh(id)

watchedItemsDB.unwatchItem() ──► watchedIds.refresh()
                              ──► watched.refresh()

watchedItemsDB.markCouponClaimed() ──► watchedIds.refresh()
                                    ──► watched.refresh(id)
```

---

## 19. Concurrency & Caching Invariants

These invariants governed the watch list data layer. If rebuilding, preserve them:

1. **C4:** `watchedItemsDB.cachedItems` writes happen under `_dbLock` (Phase C). Phase B only reads cache.
2. **C5 (watched-items-db):** `_cacheGen` generation counter prevents stale writes after `invalidateCache` runs during Phase B. The stale guard covers ALL Phase C writes (both `cacheWrites` and `statusUpdates`).
3. `getWatchedItems` uses phased locking: Phase A (lock) reads IndexedDB + snapshots `_cacheGen`, Phase B (free) does zome calls, Phase C (lock) skips cache writes if `_cacheGen` changed.
4. `invalidateCache` increments `_cacheGen` and deletes entries under `_dbLock`.
5. `watched.refresh()` calls after `watchItem`/`unwatchItem` happen OUTSIDE the lock (deadlock prevention).
6. `_withLock` implements a promise-chain mutex (not re-entrant).

---

## 20. File Inventory

### Files Deleted

| File | Lines | Purpose |
|------|-------|---------|
| `services/db/watched-items-db.ts` | 634 | IndexedDB class, cache, all watch CRUD |
| `components/transactions/modals/watched-item-view.ts` | 1652 | Detail modal component |
| `components/transactions/shared/watched-status.ts` | 68 | Status rendering helper |

### Files Modified (watch-specific code removed)

| File | What Was Removed |
|------|-----------------|
| `services/client/signal-store/store.ts` | `watched` + `watchedIds` signals, `secondCompleteFn` watched invalidation, `refreshAfterAction` watched accumulation/refresh |
| `components/transactions/transactions-view.ts` | ~15 `@state()` properties, claimable pipeline, watched table section (~500 lines HTML), watched modal, coupon handlers, `watchedId` from all `refreshAfterAction` calls |
| `components/transactions/history-view.ts` | `watched.get()` usage for `mergeTransactionsForHistorySubrowLookup` |
| `components/transactions/modals/transaction-view.ts` | `store.watched.get()` in `_mergeLinkedRejectsForModal` |
| `components/transactions/modals/propose-transfer.ts` | `addToWatchedItems` state, checkbox UI, `watchItem` calls |
| `components/transactions/modals/transfer-credits.ts` | `addToWatchedItems` state, checkbox UI, `watchItem` call |
| `components/transactions/modals/structured-transaction.ts` | `addToWatchedItems` state, checkbox UI, `watchItem` call |
| `components/transactions/modals/hot-reserve-swap.ts` | `watchItem` auto-watch call |
| `components/transactions/modals/transfer-out.ts` | `watchItem` auto-watch call |
| `components/transactions/shared/shared-render.ts` | `watchItemStatus` parameter from `renderInteractionTypeStageDirection` + `extractBadgeText` |
| `components/transactions/shared/shared-status.ts` | `renderWatchedStatusWithoutTx` function (~116 lines) |
| `components/transactions/shared/transaction-table-css.ts` | All `.watch-list-table`, `.watched-status`, `.watch-list-cards` CSS rules |
| `utils/transaction-helpers.ts` | `resolveWatchedForkSteps` function (83 lines) |
| `types/transactions.ts` | `InteractionStatusCombined` interface, `WatchStatus` type |
| `copy/copy.ts` | ~15 watch/coupon i18n keys |

### Zome Calls Used

| Zome | Function | Purpose |
|------|----------|---------|
| `transactor` / `alliance` | `get_status` | Fetch interaction status for a watched item |
| `transactor` / `alliance` | `get_transaction` | Fetch transaction data when `related_transaction` is empty |

---

## Appendix: Rebuilding Checklist

If rebuilding this feature:

1. Re-create `WatchedItemsDB` extending `BaseDB` with the phased locking pattern
2. Re-create `watched` and `watchedIds` signals in `store.ts` with the same config
3. Re-add `watchedId` parameter to `refreshAfterAction` with accumulation logic
4. Re-add `secondCompleteFn` watched cache invalidation
5. Re-create `InteractionStatusCombined` and `WatchStatus` types
6. Re-create the `<watched-item-view>` custom element
7. Re-create `renderWatchedStatus` and `renderWatchedStatusWithoutTx`
8. Re-add the `watchItemStatus` parameter to `extractBadgeText` / `renderInteractionTypeStageDirection`
9. Re-add the watch list table section to `transactions-view.ts` render method
10. Re-add the "Add to watch list" checkbox to creation modals
11. Re-add the claimable items pipeline if coupon feature is needed
12. Re-add CSS rules for `.watch-list-table`, `.watched-status`, etc.
13. Re-add i18n copy strings
14. Update the architecture guardrails document (Section 5, 3.1, 3.2, 7A.3, etc.)
15. Re-add `resolveWatchedForkSteps` if fork chart UI is needed
16. Ensure all async handlers have try/catch (U6 compliance)
17. Ensure all Dexie read-modify-write patterns use transactions
18. Ensure `_cacheGen` stale-write guard covers all Phase C writes
