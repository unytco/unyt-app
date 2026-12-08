// A watch list written by a build before coupons settled by their redemption, opened by this one
// over a REAL Dexie and IndexedDB. Those builds recorded a cleared coupon as couponClaimed and
// opened the store at version 2 (version 1 before that). The watch table and the migration gate
// run for real on the upgraded store; only the conductor reads under them are stubbed.

import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Dexie from "dexie";

const { getTransactionMock, connectionServiceMock } = vi.hoisted(() => ({
  getTransactionMock: vi.fn(),
  connectionServiceMock: { client: null, myPubKeyB64: null, unytStore: undefined },
}));

vi.mock("../../index", () => ({ connectionService: connectionServiceMock }));
vi.mock("../../client/connection-service", () => ({ connectionService: connectionServiceMock }));
vi.mock("../../components/transaction-service", () => ({
  transactionService: {
    getTransaction: getTransactionMock,
    getStatus: vi.fn().mockResolvedValue({ status: "Completed" }),
    invalidateTransactionCache: vi.fn(),
  },
  // vi.mock replaces the whole module, so mirror the real constant's value.
  STATUS_UNSUPPORTED_TX_TYPES: new Set(["Reject", "Reclaim", "Receipt"]),
}));
// contact-label pulls in Dexie-backed DBs, and happy-dom has no canvas for the identicon.
vi.mock("../../../components/contacts/contact-label", () => ({}));
vi.mock("../../../components/identicon/identicon-component", () => ({}));

import { watchedTransactionsDB } from "../watched-transactions-db";
import { getMigrationReadiness } from "../../migration-readiness";
import "../../../components/transactions/shared/watch-table-v2";

const CLEARED = "uhCkk_cleared_coupon";
const OPEN = "uhCkk_open_coupon";
const urlOf = (id: string) => `https://hot-bridge.unyt.dev/claim?c=${id}`;

/** A completed transfer out, so only its coupon can hold the migration gate. */
function receipt(id: string) {
  return {
    id,
    tx_type: "Receipt",
    completeness: "Complete",
    amount: { "1": "-25" },
    fee: {},
    counterparty: ["uhCAk_bridge"],
    history: [],
    timestamp: Date.now() * 1000,
    creator: "uhCAk_me",
    details: { Receipt: { source: { Accept: "uhCkk_accept" }, payload: "None", ledger: {} } },
  };
}

/** The store as an older build left it, at the schema version that build declared. */
async function legacyStore(version: number) {
  const legacy = new Dexie(watchedTransactionsDB.name);
  legacy.version(version).stores({ watchedTransactions: "&id, addedDate" });
  await legacy.table("watchedTransactions").bulkPut([
    {
      id: CLEARED,
      addedDate: 1,
      context: "Transfer out",
      couponUrl: urlOf(CLEARED),
      couponClaimed: true,
    },
    { id: OPEN, addedDate: 2, context: "Transfer out", couponUrl: urlOf(OPEN) },
  ]);
  legacy.close();
}

beforeEach(async () => {
  // Closed so the next read reopens it, which is when Dexie runs the upgrade.
  watchedTransactionsDB.close({ disableAutoOpen: false });
  await Dexie.delete(watchedTransactionsDB.name);
  getTransactionMock.mockReset().mockImplementation(async (id: string) => receipt(id));
  // The watch table asks the HOT bridge about coupons on mount; it answers that nothing is redeemed.
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const { coupons } = JSON.parse(init.body as string) as { coupons: string[] };
      return new Response(
        JSON.stringify({ results: coupons.map(() => ({ status: "unredeemed" })) })
      );
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe.each([1, 2])("a watch list left at version %i", version => {
  it("carries a coupon recorded as claimed over as dismissed, with its claim URL", async () => {
    await legacyStore(version);

    await watchedTransactionsDB.open();

    expect(await watchedTransactionsDB.getEntry(CLEARED)).toEqual({
      id: CLEARED,
      addedDate: 1,
      context: "Transfer out",
      couponUrl: urlOf(CLEARED),
      couponStatus: "dismissed",
    });
    expect(await watchedTransactionsDB.getEntry(OPEN)).toEqual({
      id: OPEN,
      addedDate: 2,
      context: "Transfer out",
      couponUrl: urlOf(OPEN),
    });
  });

  it("keeps the cleared coupon off the Action List, and leaves the open one on it", async () => {
    await legacyStore(version);

    const table: any = document.createElement("watch-table-v2");
    document.body.appendChild(table);
    await vi.waitFor(() => expect(table._watchedTransactions).toHaveLength(2));
    await vi.waitFor(() => expect(table._couponCheckInFlight).toBe(false));

    expect(table.claimableItems.map((item: any) => item.transaction.id)).toEqual([OPEN]);
  });

  it("counts the cleared coupon as settled at the migration gate", async () => {
    await legacyStore(version);

    expect(await getMigrationReadiness()).toMatchObject({ status: "unresolved", actionCount: 1 });

    await watchedTransactionsDB.watchedTransactions.delete(OPEN);

    expect(await getMigrationReadiness()).toMatchObject({ status: "clear-watch", actionCount: 0 });
  });
});
