import { BaseDB } from "./base-db";
import { strongerSettlement, type CouponSettlement } from "../claim-coupons";

export interface WatchedTransactionEntry {
  id: string;
  addedDate: number;
  context?: string;
  /** Kept once known, whatever becomes of the coupon, so it can always be copied again. */
  couponUrl?: string;
  couponStatus?: CouponSettlement;
}

class WatchedTransactionsDB extends BaseDB {
  watchedTransactions: import("dexie").Table<WatchedTransactionEntry, string>;

  constructor() {
    // @ts-ignore
    const version = __APP_VERSION__ || "0.0.0";
    const dbName = `WatchedTransactionsDB-${version}`;
    super(dbName);

    this.version(1).stores({
      watchedTransactions: "&id, addedDate",
    });
    this.version(2).stores({
      watchedTransactions: "&id, addedDate",
    });
    // Builds before coupons settled by their redemption opened this store at version 2, so the
    // carry-over needs a version of its own. Their couponClaimed meant the user had pressed Claim
    // or Dismiss, which cleared the coupon, so it carries over as dismissed. Interaction Details
    // still asks the HOT bridge about a dismissed coupon, so one that was redeemed turns redeemed.
    this.version(3)
      .stores({
        watchedTransactions: "&id, addedDate",
      })
      .upgrade(tx =>
        tx
          .table("watchedTransactions")
          .toCollection()
          .modify((entry: WatchedTransactionEntry & { couponClaimed?: boolean }) => {
            if (!("couponClaimed" in entry)) return;
            if (entry.couponClaimed === true) {
              entry.couponStatus = strongerSettlement(entry.couponStatus, "dismissed");
            }
            delete entry.couponClaimed;
          })
      );
    this.watchedTransactions = this.table("watchedTransactions");
  }

  async watchItem(id: string, context?: string): Promise<void> {
    await this.watchedTransactions.put({
      id,
      addedDate: Date.now(),
      ...(context !== undefined ? { context } : {}),
    });
    const count = await this.watchedTransactions.count();
    if (count > 5) {
      document.dispatchEvent(
        new CustomEvent("watch-list-threshold-exceeded", { detail: { count } })
      );
    }
  }

  async unwatchItem(id: string): Promise<void> {
    await this.watchedTransactions.delete(id);
  }

  async isWatched(id: string): Promise<boolean> {
    return (await this.watchedTransactions.get(id)) != null;
  }

  async getAllWatchedIds(): Promise<WatchedTransactionEntry[]> {
    return this.watchedTransactions.orderBy("addedDate").reverse().toArray();
  }

  /** Record what became of the entry's coupon, unless something stronger is recorded already.
   * Answers what the entry holds afterwards, or undefined when nothing watches `id`. */
  async settleCoupon(
    id: string,
    settlement: CouponSettlement
  ): Promise<CouponSettlement | undefined> {
    return this.rw(this.watchedTransactions, async () => {
      const entry = await this.watchedTransactions.get(id);
      if (!entry) return undefined;
      const kept = strongerSettlement(entry.couponStatus, settlement);
      if (kept !== entry.couponStatus) {
        await this.watchedTransactions.update(id, { couponStatus: kept });
      }
      return kept;
    });
  }

  async updateCouponUrl(id: string, couponUrl: string): Promise<void> {
    await this.watchedTransactions.update(id, { couponUrl });
  }

  async getEntry(id: string): Promise<WatchedTransactionEntry | undefined> {
    return this.watchedTransactions.get(id);
  }
}

export const watchedTransactionsDB = new WatchedTransactionsDB();
