import { connectionService } from "./client/connection-service";
import { watchedTransactionsDB, type WatchedTransactionEntry } from "./db/watched-transactions-db";
import { isCouponSettled } from "./claim-coupons";
import { transactionService } from "./components/transaction-service";
import { determineRole } from "../utils/general";
import { getPossibleActionsForTransaction } from "../utils/transaction-helpers";
import type { Transaction } from "../types/transactions";
import type { TransferInRequest } from "./db/transfer-in-requests-db";

/**
 * Migration readiness — the close ceremony may begin only when the user has nothing left needing
 * their attention, distinguishing UNRESOLVED items (real pending work — never offer to clear them)
 * from COMPLETED watch items (safe housekeeping). Computed from the GLOBAL stores + the watched-tx
 * DB (not the transactions-view), because the banner → modal → Start-migration funnel fires from the
 * shell — including the home dashboard, where that view isn't mounted.
 *
 * Three outcomes, in precedence order:
 *   - "unresolved"  — the Action List is non-empty, OR the Watch List has any INCOMPLETE item →
 *     block; the user resolves what is genuinely in progress and unwatches the rest.
 *   - "clear-watch" — the Action List is empty and the Watch List holds ONLY completed items →
 *     block; safe housekeeping the user clears themselves.
 *   - "ready"       — both lists clear → proceed.
 *
 * The Action List mirrors the view's `allActionableItems`: actionable transactions + pending
 * transfer-in requests + CLAIMABLE COUPONS. Claimables are counted here (not omitted) because a
 * coupon is separate from a transaction's chain completeness: a COMPLETE watched tx can still carry
 * an unclaimed coupon, which is an unresolved action — so it must land in "unresolved", not
 * "clear-watch". A claimable is a watched DB entry with a persisted coupon that no redemption or
 * dismissal has settled, an expired one included — the same state the watch table's coupon map
 * hydrates from.
 */

/** The slice of the store this reads — structural so the gate is unit-testable with a fake store. */
interface ActionStoreLike {
  transactions: { get(): { status: string; value?: unknown } };
  transferInRequests: { get(): { status: string; value?: unknown } };
}

export type MigrationReadinessStatus = "ready" | "unresolved" | "clear-watch";

export interface MigrationReadiness {
  status: MigrationReadinessStatus;
  /** Action-list items: actionable transactions + pending transfer-ins + unsettled coupons. Used as
   * "> 0"; a claimable that is also a store-actionable tx may be double-counted (the gate is unaffected). */
  actionCount: number;
  watchTotal: number;
  /** Watched items that are still pending — resolved tx not `Complete`, or unresolvable. */
  watchIncompleteCount: number;
}

/** Count the store's action-list items: Complete transactions with at least one possible action
 * (the same predicate the view filters by) + valid pending transfer-in requests. */
export function countActionableItems(
  store: ActionStoreLike | undefined,
  myPubKeyB64: string | undefined
): number {
  if (!store) return 0;

  const txResult = store.transactions.get();
  const txs: Transaction[] =
    txResult.status === "completed" ? (txResult.value as Transaction[]) : [];
  const actionableTx = txs.filter(
    tx =>
      tx.completeness === "Complete" &&
      getPossibleActionsForTransaction(tx, myPubKeyB64, determineRole(tx)).length > 0
  ).length;

  const wrResult = store.transferInRequests.get();
  const transferIns =
    wrResult.status === "completed"
      ? (wrResult.value as TransferInRequest[]).filter(
          wr =>
            wr &&
            wr.id &&
            wr.mirroring_agent_address &&
            wr.amount &&
            wr.contract_address &&
            wr.status === "pending"
        ).length
      : 0;

  return actionableTx + transferIns;
}

/** Resolve each watched id to its transaction (as the watch table does, via `getTransaction`) and
 * split the watch list into: still-pending (not `Complete`, or unresolvable) and claimable
 * (unsettled coupon). */
async function resolveWatch(
  entries: WatchedTransactionEntry[]
): Promise<{ incomplete: number; claimable: number }> {
  const claimable = entries.filter(e => e.couponUrl && !isCouponSettled(e.couponStatus)).length;
  const txs = await Promise.all(
    entries.map(e =>
      transactionService
        .getTransaction(e.id)
        .then(tx => (tx && tx.id != null ? tx : null))
        .catch(() => null)
    )
  );
  // Conservative: an unresolvable watched item (null) counts as still-pending — never treat an item
  // we can't confirm is done as safe-to-clear.
  const incomplete = txs.filter(tx => !tx || tx.completeness !== "Complete").length;
  return { incomplete, claimable };
}

/** Resolve the migration gate: reads the global action store + the watched-tx DB and classifies the
 * user's state. Async because the Watch List lives in IndexedDB and each watched tx is resolved. */
export async function getMigrationReadiness(): Promise<MigrationReadiness> {
  const entries = await watchedTransactionsDB.getAllWatchedIds();
  const watchTotal = entries.length;
  const storeActions = countActionableItems(
    connectionService.unytStore,
    connectionService.myPubKeyB64 ?? undefined
  );

  let watchIncompleteCount = 0;
  let claimable = 0;
  if (watchTotal > 0) {
    ({ incomplete: watchIncompleteCount, claimable } = await resolveWatch(entries));
  }
  const actionCount = storeActions + claimable;

  let status: MigrationReadinessStatus;
  if (actionCount > 0 || watchIncompleteCount > 0) {
    status = "unresolved";
  } else if (watchTotal > 0) {
    status = "clear-watch";
  } else {
    status = "ready";
  }

  return { status, actionCount, watchTotal, watchIncompleteCount };
}
