// The watch list against a REAL Dexie and a real IndexedDB, since what a coupon's watch entry
// keeps is decided inside one of its transactions.

import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { watchedTransactionsDB } from "../watched-transactions-db";

const CLAIM_URL = "https://hot-bridge.unyt.dev/claim?c=abc";

async function watchingCoupon(id = "tx") {
  await watchedTransactionsDB.watchItem(id, "Transfer out");
  await watchedTransactionsDB.updateCouponUrl(id, CLAIM_URL);
}

describe("settling a watched coupon", () => {
  beforeEach(async () => {
    await watchedTransactionsDB.watchedTransactions.clear();
  });

  it("records what became of it, and keeps its claim URL", async () => {
    await watchingCoupon();

    expect(await watchedTransactionsDB.settleCoupon("tx", "redeemed")).toBe("redeemed");

    expect(await watchedTransactionsDB.getEntry("tx")).toMatchObject({
      couponUrl: CLAIM_URL,
      couponStatus: "redeemed",
    });
  });

  /** A late expiry answer must not bring back a coupon the user has cleared. */
  it("keeps a dismissal over a later expiry", async () => {
    await watchingCoupon();
    await watchedTransactionsDB.settleCoupon("tx", "dismissed");

    expect(await watchedTransactionsDB.settleCoupon("tx", "expired")).toBe("dismissed");
    expect((await watchedTransactionsDB.getEntry("tx"))?.couponStatus).toBe("dismissed");
  });

  it("lets a redemption replace a dismissal or an expiry", async () => {
    await watchingCoupon("dismissed");
    await watchingCoupon("expired");
    await watchedTransactionsDB.settleCoupon("dismissed", "dismissed");
    await watchedTransactionsDB.settleCoupon("expired", "expired");

    await watchedTransactionsDB.settleCoupon("dismissed", "redeemed");
    await watchedTransactionsDB.settleCoupon("expired", "redeemed");

    expect((await watchedTransactionsDB.getEntry("dismissed"))?.couponStatus).toBe("redeemed");
    expect((await watchedTransactionsDB.getEntry("expired"))?.couponStatus).toBe("redeemed");
  });

  it("lets a dismissal clear an expired coupon", async () => {
    await watchingCoupon();
    await watchedTransactionsDB.settleCoupon("tx", "expired");

    expect(await watchedTransactionsDB.settleCoupon("tx", "dismissed")).toBe("dismissed");
  });

  it("records nothing, and says so, when nothing watches the transaction", async () => {
    expect(await watchedTransactionsDB.settleCoupon("unwatched", "dismissed")).toBeUndefined();
    expect(await watchedTransactionsDB.getEntry("unwatched")).toBeUndefined();
  });
});
