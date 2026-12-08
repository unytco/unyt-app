import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Unit tests for the migration gate's readiness logic. The heavy transaction/store import graph is
 * mocked light so this tests migration-readiness's OWN logic — the action count, the watch-list
 * completeness split, the claimable-coupon detection, and the three-case classification. The real
 * `getPossibleActionsForTransaction` is its own util with its own tests; here it's a controllable
 * predicate (`tx.__actionable`), and watched txs resolve through a stubbed `getTransaction`.
 */

const { storeHolder, watchedHolder, myKeyHolder, txByIdHolder } = vi.hoisted(() => ({
  storeHolder: { current: undefined as unknown },
  watchedHolder: { current: [] as unknown[] },
  myKeyHolder: { current: null as string | null },
  txByIdHolder: { current: {} as Record<string, unknown> },
}));

vi.mock("../../utils/transaction-helpers", () => ({
  getPossibleActionsForTransaction: (tx: { __actionable?: boolean }) =>
    tx.__actionable ? [{ actionId: "x" }] : [],
}));
vi.mock("../../utils/general", () => ({ determineRole: () => null }));
vi.mock("../client/connection-service", () => ({
  connectionService: {
    get unytStore() {
      return storeHolder.current;
    },
    get myPubKeyB64() {
      return myKeyHolder.current;
    },
  },
}));
vi.mock("../db/watched-transactions-db", () => ({
  watchedTransactionsDB: { getAllWatchedIds: async () => watchedHolder.current },
}));
vi.mock("../components/transaction-service", () => ({
  transactionService: {
    getTransaction: async (id: string) => txByIdHolder.current[id] ?? { id: null },
  },
}));

import { countActionableItems, getMigrationReadiness } from "../migration-readiness";

type Tx = { id: string; completeness?: string; __actionable?: boolean };
type Wr = {
  id: string;
  mirroring_agent_address: string;
  amount: Record<string, string>;
  contract_address: string;
  status: string;
};
type Watched = {
  id: string;
  addedDate: number;
  couponUrl?: string;
  couponStatus?: "redeemed" | "dismissed" | "expired";
};

const tx = (id: string, actionable: boolean, completeness = "Complete"): Tx => ({
  id,
  completeness,
  __actionable: actionable,
});
const wr = (id: string, status: string): Wr => ({
  id,
  mirroring_agent_address: "addr",
  amount: { "0": "5" },
  contract_address: "c",
  status,
});
const store = (txs: Tx[], wrs: Wr[]) =>
  ({
    transactions: { get: () => ({ status: "completed", value: txs }) },
    transferInRequests: { get: () => ({ status: "completed", value: wrs }) },
  }) as never;

/** Seed the store, watched entries, watched-tx completeness map, and pubkey for a readiness call. */
function setup(opts: {
  storeTxs?: Tx[];
  storeWrs?: Wr[];
  watched?: Watched[];
  watchedTx?: Record<string, { id: string; completeness: string }>;
}) {
  storeHolder.current = store(opts.storeTxs ?? [], opts.storeWrs ?? []);
  watchedHolder.current = opts.watched ?? [];
  txByIdHolder.current = opts.watchedTx ?? {};
  myKeyHolder.current = "me";
}

describe("countActionableItems", () => {
  it("counts Complete actionable transactions + pending transfer-ins; ignores the rest", () => {
    const s = store(
      [tx("p1", true), tx("t1", false), tx("p2", true, "Incomplete")],
      [wr("w1", "pending"), wr("w2", "completed")]
    );
    expect(countActionableItems(s, "me")).toBe(2);
    expect(countActionableItems(undefined, "me")).toBe(0);
  });
});

describe("getMigrationReadiness — three-case classification", () => {
  afterEach(() => {
    storeHolder.current = undefined;
    watchedHolder.current = [];
    txByIdHolder.current = {};
    myKeyHolder.current = null;
  });

  it("READY when the Action List is empty and the Watch List is empty", async () => {
    setup({});
    expect(await getMigrationReadiness()).toMatchObject({ status: "ready", actionCount: 0 });
  });

  it("UNRESOLVED when the Action List has an actionable transaction", async () => {
    setup({ storeTxs: [tx("p1", true)] });
    expect((await getMigrationReadiness()).status).toBe("unresolved");
  });

  it("UNRESOLVED when there's a pending transfer-in request", async () => {
    setup({ storeWrs: [wr("w1", "pending")] });
    expect((await getMigrationReadiness()).status).toBe("unresolved");
  });

  it("UNRESOLVED when the Watch List has an INCOMPLETE item", async () => {
    setup({
      watched: [{ id: "w1", addedDate: 1 }],
      watchedTx: { w1: { id: "w1", completeness: "Incomplete" } },
    });
    const r = await getMigrationReadiness();
    expect(r.status).toBe("unresolved");
    expect(r.watchIncompleteCount).toBe(1);
  });

  it("UNRESOLVED when the Watch List can't resolve an item (conservative)", async () => {
    // getTransaction returns { id: null } (not found) → treated as still-pending.
    setup({ watched: [{ id: "w-missing", addedDate: 1 }], watchedTx: {} });
    expect((await getMigrationReadiness()).status).toBe("unresolved");
  });

  it("UNRESOLVED when a COMPLETE watched item still has an unclaimed coupon (claimable)", async () => {
    // The key claimables case: a completed watch item with an unclaimed coupon is an unresolved
    // ACTION item — it must NOT be classified as safe-to-clear.
    setup({
      watched: [{ id: "w1", addedDate: 1, couponUrl: "https://claim" }],
      watchedTx: { w1: { id: "w1", completeness: "Complete" } },
    });
    const r = await getMigrationReadiness();
    expect(r.status).toBe("unresolved");
    expect(r.watchIncompleteCount).toBe(0); // the item IS complete — it's the coupon that blocks
    expect(r.actionCount).toBe(1); // the claimable
  });

  it("CLEAR-WATCH when the Watch List holds only completed items (no coupons, no actions)", async () => {
    setup({
      watched: [
        { id: "w1", addedDate: 1 },
        { id: "w2", addedDate: 2, couponUrl: "https://claim", couponStatus: "dismissed" },
        { id: "w3", addedDate: 3, couponUrl: "https://claim", couponStatus: "redeemed" },
      ],
      watchedTx: {
        w1: { id: "w1", completeness: "Complete" },
        w2: { id: "w2", completeness: "Complete" },
        w3: { id: "w3", completeness: "Complete" },
      },
    });
    expect((await getMigrationReadiness()).status).toBe("clear-watch");
  });

  /** An expired coupon stays in the Action List until it is dismissed, so it still blocks. */
  it("UNRESOLVED while an expired coupon has not been dismissed", async () => {
    setup({
      watched: [{ id: "w1", addedDate: 1, couponUrl: "https://claim", couponStatus: "expired" }],
      watchedTx: { w1: { id: "w1", completeness: "Complete" } },
    });
    const r = await getMigrationReadiness();
    expect(r.status).toBe("unresolved");
    expect(r.actionCount).toBe(1);
  });
});
