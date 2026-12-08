import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Component tests for <watch-table-v2> (happy-dom), focused on the invariant the migration gate
 * depends on: THE TABLE SHOWS EVERY WATCHED DB ENTRY, AND UNWATCHING A ROW DELETES THAT ENTRY.
 *
 * `getMigrationReadiness()` counts every row in the watched-transactions store, while the table
 * used to render only the entries whose id resolved to a transaction — so an entry that cannot
 * resolve (an id watched on another network, or an id that was never a transaction: the DB is
 * global, keyed by app version only) blocked migration from a row the user could never see or
 * clear. These tests pin the whole loop: watch → the row exists → unwatch → the DB is empty →
 * readiness is "ready".
 *
 * Seam: the watched-transactions DB is replaced with an in-memory fake that keeps Dexie's real
 * key semantics (`delete` on an absent key is a silent no-op) — that silent no-op is exactly what
 * masked a wrong-key delete, so the fake must not be forgiving. `getMigrationReadiness` runs FOR
 * REAL against the same fake DB, so the assertion is the user's actual gate, not a mirror of it.
 */

const { getStatusMock, getTransactionMock, invalidateCacheMock, viewerKey } = vi.hoisted(() => ({
  getStatusMock: vi.fn(),
  getTransactionMock: vi.fn(),
  invalidateCacheMock: vi.fn(),
  // 39 bytes = valid holo-hash length for encodeHashToBase64
  viewerKey: new Uint8Array(39).fill(7),
}));

const { connectionServiceMock } = vi.hoisted(() => ({
  connectionServiceMock: {
    client: { myPubKey: viewerKey },
    get myPubKeyB64() {
      return this.client ? encodeHashToBase64(this.client.myPubKey) : null;
    },
    // The dashboard/no-app case for readiness: no store → zero action-list items, so the watch
    // list alone decides the gate.
    unytStore: undefined as undefined,
  },
}));

/** In-memory stand-in for the Dexie-backed watched-transactions store, with Dexie's semantics:
 *  `delete(key)` silently does nothing when the key is absent. `failDelete` makes it reject, the
 *  IndexedDB-unavailable case (blocked upgrade, quota, corrupted store). */
const { fakeWatchedDB } = vi.hoisted(() => {
  const rows = new Map<string, any>();
  return {
    fakeWatchedDB: {
      rows,
      failDelete: false,
      failRead: false,
      async watchItem(id: string, context?: string) {
        rows.set(id, { id, addedDate: rows.size + 1, ...(context ? { context } : {}) });
      },
      async unwatchItem(id: string) {
        if (this.failDelete) throw new Error("IndexedDB unavailable");
        rows.delete(id);
      },
      async isWatched(id: string) {
        return rows.has(id);
      },
      async getAllWatchedIds() {
        if (this.failRead) throw new Error("IndexedDB unavailable");
        return [...rows.values()].sort((a, b) => b.addedDate - a.addedDate);
      },
      async settleCoupon(id: string, settlement: "redeemed" | "dismissed" | "expired") {
        const e = rows.get(id);
        if (!e) return undefined;
        const { strongerSettlement } = await import("../../../../services/claim-coupons");
        e.couponStatus = strongerSettlement(e.couponStatus, settlement);
        return e.couponStatus;
      },
      async updateCouponUrl(id: string, couponUrl: string) {
        const e = rows.get(id);
        if (e) e.couponUrl = couponUrl;
      },
      async getEntry(id: string) {
        return rows.get(id);
      },
    },
  };
});

vi.mock("../../../../services", () => ({ connectionService: connectionServiceMock }));
vi.mock("../../../../services/client/connection-service", () => ({
  connectionService: connectionServiceMock,
}));
vi.mock("../../../../services/components/transaction-service", () => ({
  transactionService: {
    getStatus: getStatusMock,
    getTransaction: getTransactionMock,
    invalidateTransactionCache: invalidateCacheMock,
  },
  // vi.mock replaces the whole module, so mirror the real constant's value.
  STATUS_UNSUPPORTED_TX_TYPES: new Set(["Reject", "Reclaim", "Receipt"]),
}));
vi.mock("../../../../services/db/watched-transactions-db", () => ({
  watchedTransactionsDB: fakeWatchedDB,
}));
const { shellOpenMock, tauri } = vi.hoisted(() => ({
  shellOpenMock: vi.fn(),
  tauri: { present: false },
}));
vi.mock("@tauri-apps/plugin-shell", () => ({ open: shellOpenMock }));
vi.mock("../../../../utils/conts", async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isTauriContext: () => tauri.present,
}));
// contact-label pulls in Dexie-backed DBs; leave the tag unregistered.
vi.mock("../../../contacts/contact-label", () => ({}));
// happy-dom has no canvas 2D context, so the real identicon throws in updated().
vi.mock("../../../identicon/identicon-component", () => ({}));

import { encodeHashToBase64 } from "@holochain/client";
import { couponClaimUrl } from "../../../../services/claim-coupons";
import { TransactionType, type Transaction } from "../../../../types/transactions";
import { getMigrationReadiness } from "../../../../services/migration-readiness";
import { getCopy } from "../../../../copy/copy";
import "../watch-table-v2";
import { signalBus } from "../../../../services/client/signal-bus";
import {
  HURRY_AT_MOST_MS,
  HURRY_COOLDOWN_MS,
  HURRY_EVERY_MS,
} from "../../../../services/client/signal-hurry";

const VIEWER = encodeHashToBase64(viewerKey);
const CP1 = "uhCAkCounterpartyOne";

const UNITS = [
  {
    index: 0,
    unit_type: "Unyt",
    unit_symbol: "HOT",
    unit_name: "HoloToken",
    unit_description: "",
    unit_color: "#111111",
  },
] as any;

/** The HOT bridge's coupon status route, answered in the page: `answers` maps a coupon to its
 * status, and anything else answers "unredeemed". `down` makes every request fail to connect. */
const bridge = {
  answers: new Map<string, string>(),
  down: false,
  reply: null as null | (() => Response),
};
const fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
  if (bridge.down) throw new TypeError("Load failed");
  if (bridge.reply) return bridge.reply();
  const { coupons } = JSON.parse(init.body) as { coupons: string[] };
  const results = coupons.map(c => ({
    status: bridge.answers.get(c) ?? "unredeemed",
    nonce: "1",
    expiry: null,
  }));
  return new Response(JSON.stringify({ chainId: 1, block: 1, results }), { status: 200 });
});

beforeEach(() => {
  bridge.answers.clear();
  bridge.down = false;
  bridge.reply = null;
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The coupons each status request asked about, in order. */
const askedAbout = () =>
  fetchMock.mock.calls.map(([, init]) => (JSON.parse(init.body) as { coupons: string[] }).coupons);

/** A coupon in the orchestrator's shape: signer, signature, then the signed context, whose third
 * value is the expiry in unix seconds. */
function coupon(tag: string, expiresInSeconds: number): string {
  const expiry = Math.floor(Date.now() / 1000) + expiresInSeconds;
  return ["0xsigner", `0xsig${tag}`, "1", "25", String(expiry), "2", "3", "4", "5", "6", "7"].join(
    ","
  );
}

/** µs timestamps (renderDate divides by 1000 to get ms). */
const usAgo = (ms: number) => (Date.now() - ms) * 1000;
const ledger = (balance: Record<string, string>) => ({ balance, fees_owed: {} });

function makeProposal(id: string, history: Transaction[] = []): Transaction {
  return {
    id,
    tx_type: TransactionType.Proposal,
    completeness: "Complete",
    amount: { "0": "50" },
    fee: {},
    counterparty: [CP1],
    history,
    timestamp: usAgo(120_000),
    creator: VIEWER,
    details: {
      Proposal: {
        payload: "None",
        ledger: ledger({ "0": "50" }),
        previous_proposal: null,
        global_definition: "uhCkkGd",
        lane_definitions: [],
      },
    } as any,
  } as Transaction;
}

function makeReceipt(id: string, history: Transaction[] = []): Transaction {
  return {
    id,
    tx_type: TransactionType.Receipt,
    completeness: "Complete",
    amount: { "0": "50" },
    fee: {},
    counterparty: [CP1],
    history,
    timestamp: usAgo(30_000),
    creator: VIEWER,
    details: {
      Receipt: {
        source: { Accept: "uhCkkSourceAccept" },
        payload: "None",
        ledger: ledger({ "0": "100" }),
      },
    } as any,
  } as Transaction;
}

function flush(): Promise<void> {
  return new Promise(r => setTimeout(r, 0));
}

async function mount(props: Record<string, unknown> = {}): Promise<any> {
  const el: any = document.createElement("watch-table-v2");
  el.units = UNITS;
  Object.assign(el, props);
  document.body.appendChild(el);
  await el.updateComplete;
  await flush(); // let the fetch + enrichment passes settle
  await el.updateComplete;
  await flush();
  await el.updateComplete;
  return el;
}

/** Every desktop body row the user sees, empty-state placeholder excluded. */
const rows = (el: any): HTMLElement[] =>
  Array.from(el.shadowRoot.querySelectorAll("tbody tr:not(.empty-row)"));

/** The unwatch affordance of each desktop row, in row order. */
const unwatchButtons = (el: any): HTMLElement[] =>
  Array.from(el.shadowRoot.querySelectorAll("tbody tr .unwatch-btn"));

async function clickAllUnwatch(el: any): Promise<void> {
  // Re-query between clicks: each unwatch re-reads the DB and re-renders the rows. Stops when a
  // click clears no row, so a row that refuses to go is clicked once, not ten times.
  for (let guard = 0; guard < 10; guard++) {
    const before = unwatchButtons(el).length;
    const btn = unwatchButtons(el)[0];
    if (!btn) return;
    btn.click();
    await flush();
    await el.updateComplete;
    await flush();
    await el.updateComplete;
    if (unwatchButtons(el).length >= before) return;
  }
}

/**
 * The claim link is a path from persisted data to the OS URL opener. The app builds it from its
 * `VITE_HOT_BRIDGE_URL` origin and `/claim?c=`, so it can only produce a link on that
 * origin, and the refusals below drive the store directly: they are a fence against a future
 * change that hands the URL over whole, not a live hole.
 */
describe("watch-table-v2 claim links", () => {
  const CLAIM_URL = "https://hot-bridge.unyt.dev/claim?c=abc";
  const realWindowOpen = window.open;
  let opened: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fakeWatchedDB.rows.clear();
    fakeWatchedDB.failDelete = false;
    fakeWatchedDB.failRead = false;
    getStatusMock.mockReset().mockResolvedValue({ status: { Completed: null } });
    getTransactionMock.mockReset().mockResolvedValue({ id: null });
    invalidateCacheMock.mockReset();
    opened = vi.fn(() => null);
    window.open = opened as any;
    tauri.present = false;
    shellOpenMock.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    window.open = realWindowOpen;
    document.body.innerHTML = "";
  });

  async function watchingClaim(url: string) {
    await fakeWatchedDB.watchItem("other-net-tx", "Bridging");
    await fakeWatchedDB.updateCouponUrl("other-net-tx", url);
    return mount();
  }

  it("opens a claim link that is a web address, and settles nothing", async () => {
    const el = await watchingClaim(CLAIM_URL);

    await el.claimCouponById("other-net-tx");

    expect(opened).toHaveBeenCalledWith(CLAIM_URL, "_blank", "noopener");
    expect(fakeWatchedDB.rows.get("other-net-tx").couponStatus).toBeUndefined();
  });

  it.each(["javascript:alert(1)", "file:///etc/passwd"])(
    "refuses %s, says so, and leaves the coupon unsettled",
    async url => {
      const el = await watchingClaim(url);

      await el.claimCouponById("other-net-tx");

      expect(opened).not.toHaveBeenCalled();
      expect(document.body.querySelector("sl-alert")?.innerHTML).toContain(
        getCopy("link-not-openable")
      );
      expect(fakeWatchedDB.rows.get("other-net-tx").couponStatus).toBeUndefined();
    }
  );

  /** Dismiss settles the coupon as dismissed and must never be wired to the opener. */
  it("dismisses a coupon without opening anything", async () => {
    const el = await watchingClaim(CLAIM_URL);

    await el.dismissCouponById("other-net-tx");

    expect(opened).not.toHaveBeenCalled();
    expect(shellOpenMock).not.toHaveBeenCalled();
    expect(fakeWatchedDB.rows.get("other-net-tx").couponStatus).toBe("dismissed");
  });

  it("hands the claim to the system browser in the app, and settles nothing", async () => {
    tauri.present = true;
    const el = await watchingClaim(CLAIM_URL);

    await el.claimCouponById("other-net-tx");

    expect(shellOpenMock).toHaveBeenCalledWith(CLAIM_URL);
    expect(fakeWatchedDB.rows.get("other-net-tx").couponStatus).toBeUndefined();
  });

  /** The row's own button and the action list's entry are one path now, so the guard cannot
   * be dropped from one of them. */
  it("refuses the same link from the row's claim button", async () => {
    const el = await watchingClaim("javascript:alert(1)");

    el.shadowRoot.querySelector("tr.unavailable-transaction .action-btn").click();
    await flush();

    expect(opened).not.toHaveBeenCalled();
    expect(fakeWatchedDB.rows.get("other-net-tx").couponStatus).toBeUndefined();
  });
});

/**
 * The watch list asks the HOT bridge about every coupon it holds that nothing has settled, when it
 * mounts and on its regular poll, and records on the watch entry what the bridge reports.
 */
describe("watch-table-v2 — coupons settle by their redemption on Ethereum", () => {
  const TX = "tx-transfer-out";

  beforeEach(() => {
    fakeWatchedDB.rows.clear();
    fakeWatchedDB.failDelete = false;
    fakeWatchedDB.failRead = false;
    getStatusMock.mockReset().mockResolvedValue({ status: { Completed: null } });
    getTransactionMock.mockReset().mockImplementation(async (id: string) => makeReceipt(id));
    invalidateCacheMock.mockReset();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  async function watch(id: string, c: string, couponStatus?: string) {
    await fakeWatchedDB.watchItem(id, "Transfer out");
    await fakeWatchedDB.updateCouponUrl(id, couponClaimUrl(c));
    if (couponStatus) fakeWatchedDB.rows.get(id).couponStatus = couponStatus;
  }

  /** Mounted, with the first status check answered and recorded. */
  async function mounted(): Promise<any> {
    const el = await mount();
    await vi.waitFor(() => expect(el._couponCheckInFlight).toBe(false));
    await flush();
    await el.updateComplete;
    return el;
  }

  /** The regular poll, as when the user comes back to the window. */
  async function poll(el: any): Promise<void> {
    const asked = fetchMock.mock.calls.length;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(asked));
    await vi.waitFor(() => expect(el._couponCheckInFlight).toBe(false));
    await flush();
    await el.updateComplete;
  }

  const claimButton = (el: any) => el.shadowRoot.querySelector("tbody tr .action-btn");

  it("keeps a coupon the bridge says is unredeemed in the Action List, with Claim offered", async () => {
    const c = coupon("a", 86_400);
    await watch(TX, c);

    const el = await mounted();

    expect(askedAbout()).toEqual([[c]]);
    expect(el.claimableItems).toMatchObject([{ couponUrl: couponClaimUrl(c), expired: false }]);
    expect(claimButton(el)).toBeTruthy();
  });

  it("takes a redeemed coupon off the Action List at once, and keeps it in the watch list", async () => {
    const c = coupon("a", 86_400);
    await watch(TX, c);
    const el = await mounted();
    expect(el.claimableItems).toHaveLength(1);

    bridge.answers.set(c, "redeemed");
    await poll(el);

    expect(el.claimableItems).toEqual([]);
    expect(rows(el)).toHaveLength(1);
    expect(claimButton(el)).toBeNull();
    expect(fakeWatchedDB.rows.get(TX)).toMatchObject({
      couponStatus: "redeemed",
      couponUrl: couponClaimUrl(c),
    });
  });

  it("counts a redemption over the coupon's expiry", async () => {
    const c = coupon("a", -3600);
    await watch(TX, c);
    bridge.answers.set(c, "redeemed");

    const el = await mounted();

    expect(el.claimableItems).toEqual([]);
    expect(fakeWatchedDB.rows.get(TX).couponStatus).toBe("redeemed");
  });

  /** The expiry is read from the coupon itself, so it shows while the bridge is unreachable. */
  it("keeps an expired coupon in the Action List marked expired, with Claim withdrawn", async () => {
    const c = coupon("a", -3600);
    await watch(TX, c);
    bridge.down = true;

    const el = await mounted();

    expect(el.claimableItems).toMatchObject([{ expired: true }]);
    expect(claimButton(el)).toBeNull();
    expect(fakeWatchedDB.rows.get(TX).couponStatus).toBeUndefined();
  });

  it("records an expiry the bridge reports, and does not ask about that coupon again", async () => {
    const live = coupon("live", 86_400);
    const lapsed = coupon("lapsed", -3600);
    await watch(TX, live);
    await watch("tx-lapsed", lapsed);
    bridge.answers.set(lapsed, "expired");
    const el = await mounted();
    expect(fakeWatchedDB.rows.get("tx-lapsed").couponStatus).toBe("expired");

    await poll(el);

    expect(askedAbout()).toEqual([expect.arrayContaining([live, lapsed]), [live]]);
    expect(el.claimableItems.find((ci: any) => ci.transaction.id === "tx-lapsed")).toMatchObject({
      expired: true,
    });
  });

  it("asks only about the coupons that nothing has settled", async () => {
    const open = coupon("open", 86_400);
    await watch(TX, open);
    await watch("tx-dismissed", coupon("dismissed", 86_400), "dismissed");
    await watch("tx-redeemed", coupon("redeemed", 86_400), "redeemed");
    await watch("tx-expired", coupon("expired", -3600), "expired");

    await mounted();

    expect(askedAbout()).toEqual([[open]]);
  });

  it.each([
    ["answers 502", () => (bridge.reply = () => new Response('{"error":"rpc"}', { status: 502 }))],
    ["cannot be reached", () => (bridge.down = true)],
  ])("changes nothing when the bridge %s, and asks again on the next poll", async (_, fail) => {
    const c = coupon("a", 86_400);
    await watch(TX, c);
    bridge.answers.set(c, "redeemed");
    fail();

    const el = await mounted();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(el.claimableItems).toMatchObject([{ expired: false }]);
    expect(fakeWatchedDB.rows.get(TX).couponStatus).toBeUndefined();

    bridge.reply = null;
    bridge.down = false;
    await poll(el);

    expect(el.claimableItems).toEqual([]);
    expect(fakeWatchedDB.rows.get(TX).couponStatus).toBe("redeemed");
  });

  it("takes a dismissed coupon off the Action List at once, without waiting for a poll", async () => {
    await watch(TX, coupon("a", 86_400));
    const el = await mounted();
    const asked = fetchMock.mock.calls.length;

    await el.dismissCouponById(TX);

    expect(el.claimableItems).toEqual([]);
    expect(rows(el)).toHaveLength(1);
    expect(fetchMock.mock.calls.length).toBe(asked);
  });

  /** Interaction Details records a settlement itself, then has the list re-read the store. */
  it("shows a settlement written elsewhere once asked to re-read", async () => {
    await watch(TX, coupon("a", 86_400));
    const el = await mounted();

    fakeWatchedDB.rows.get(TX).couponStatus = "dismissed";
    await el.reloadCoupons();

    expect(el.claimableItems).toEqual([]);
  });
});

describe("watch-table-v2 — every watched entry is visible and clearable", () => {
  beforeEach(() => {
    fakeWatchedDB.rows.clear();
    fakeWatchedDB.failDelete = false;
    fakeWatchedDB.failRead = false;
    getStatusMock.mockReset().mockResolvedValue({ status: { Completed: null } });
    getTransactionMock.mockReset();
    invalidateCacheMock.mockReset();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("renders a row for an entry whose id cannot be resolved to a transaction", async () => {
    // A watched id from another network never resolves on this one — `get_transaction` errors or
    // answers `{ id: null }` — and the store is shared across networks.
    await fakeWatchedDB.watchItem("tx-real", "Proposal created");
    await fakeWatchedDB.watchItem("other-net-tx", "Bridging");
    getTransactionMock.mockImplementation(async (id: string) =>
      id === "tx-real" ? makeProposal("tx-real") : { id: null }
    );

    const el = await mount();

    expect(rows(el)).toHaveLength(2);
    expect(unwatchButtons(el)).toHaveLength(2);
    expect(el.watchedCount).toBe(2);
    // Says only what is true — the details can't be read — and never urges the user to clear it:
    // an id may be unresolvable because the conductor is booting, not because the item is gone.
    const unavailable = el.shadowRoot.querySelector("tr.unavailable-transaction")!;
    expect(unavailable.textContent).toContain(getCopy("watch-unavailable"));
    expect(el.shadowRoot.querySelectorAll(".interaction-card")).toHaveLength(2); // mobile layout too
  });

  it("a row whose transaction can't be read still offers its coupon", async () => {
    // The blocking case with a real prize attached: readiness counts an unclaimed coupon on ANY
    // watched entry, so an unresolvable one holding a HOT claim must keep that action reachable.
    await fakeWatchedDB.watchItem("other-net-tx", "Bridging");
    await fakeWatchedDB.updateCouponUrl("other-net-tx", "https://hot-bridge.unyt.dev/claim?c=abc");
    getTransactionMock.mockResolvedValue({ id: null });

    const el = await mount();

    const row = el.shadowRoot.querySelector("tr.unavailable-transaction")!;
    expect(row.querySelector(".action-btn")).toBeTruthy();
    expect(row.querySelector(".unwatch-btn")).toBeTruthy();
  });

  it("a watch-list read failure on first load leaves no stale rows behind", async () => {
    await fakeWatchedDB.watchItem("other-net-tx", "Bridging");
    fakeWatchedDB.failRead = true;
    getTransactionMock.mockResolvedValue({ id: null });

    const el = await mount();

    expect(rows(el)).toHaveLength(0);
    expect(el.watchedCount).toBe(0);
  });

  it("clearing every row empties the DB and releases the migration gate", async () => {
    await fakeWatchedDB.watchItem("tx-real", "Proposal created");
    await fakeWatchedDB.watchItem("agreement-1", "A structured transaction I created");
    getTransactionMock.mockImplementation(async (id: string) =>
      id === "tx-real" ? makeProposal("tx-real") : { id: null }
    );

    // The blocked state the user reports: an unresolvable entry counts as still-pending.
    expect((await getMigrationReadiness()).status).toBe("unresolved");

    const el = await mount();
    await clickAllUnwatch(el);

    expect(await fakeWatchedDB.getAllWatchedIds()).toEqual([]);
    expect(rows(el)).toHaveLength(0);
    expect((await getMigrationReadiness()).status).toBe("ready");
  });

  it("a failed delete keeps the row — and keeps the gate honest about it", async () => {
    // The originally reported shape: "I unwatched it and migration is still blocked". The row must
    // NOT disappear over a delete that didn't land, or the DB and the screen part ways again.
    await fakeWatchedDB.watchItem("tx-real", "Proposal created");
    getTransactionMock.mockResolvedValue(makeProposal("tx-real"));
    fakeWatchedDB.failDelete = true;

    const el = await mount();
    await clickAllUnwatch(el);

    expect(rows(el)).toHaveLength(1);
    expect(el.watchedCount).toBe(1);
    expect(await fakeWatchedDB.getAllWatchedIds()).toHaveLength(1);
    expect((await getMigrationReadiness()).status).toBe("clear-watch");
    // …and the user is told, rather than left clicking a button that quietly refuses.
    expect(document.querySelector("sl-alert")?.textContent).toContain(getCopy("unwatch-failed"));
  });

  it("unwatch deletes the STORED key, not the id the row happens to display", async () => {
    // Rows are derived objects (enrichment rewrites a watched Proposal into the transaction that
    // superseded it, keeping the watched id). This pins the contract the mapping exists for: even
    // if a row's displayed id diverged from the key it was loaded under, the delete follows the
    // key — a Dexie delete on any other id is a silent no-op that leaves the entry blocking.
    await fakeWatchedDB.watchItem("tx-proposal", "Proposal created");
    getTransactionMock.mockResolvedValue(makeReceipt("tx-superseding-receipt"));

    const el = await mount();
    expect(rows(el)).toHaveLength(1);

    await clickAllUnwatch(el);

    expect(await fakeWatchedDB.getAllWatchedIds()).toEqual([]);
    expect((await getMigrationReadiness()).status).toBe("ready");
  });

  it("a watched Proposal shown as its superseding transaction still unwatches cleanly", async () => {
    const proposal = makeProposal("tx-proposal");
    await fakeWatchedDB.watchItem("tx-proposal", "Proposal created");
    getTransactionMock.mockImplementation(async (id: string) =>
      id === "tx-proposal" ? proposal : { id: null }
    );

    const el = await mount({ historyTransactions: [makeReceipt("tx-receipt", [proposal])] });
    expect(rows(el)).toHaveLength(1);

    await clickAllUnwatch(el);

    expect(await fakeWatchedDB.getAllWatchedIds()).toEqual([]);
    expect((await getMigrationReadiness()).status).toBe("ready");
  });

  it("a resolvable, completed watch list still reports 'clear-watch' until the user clears it", async () => {
    await fakeWatchedDB.watchItem("tx-real", "Proposal created");
    getTransactionMock.mockResolvedValue(makeProposal("tx-real"));

    expect((await getMigrationReadiness()).status).toBe("clear-watch");

    const el = await mount();
    await clickAllUnwatch(el);

    expect(await fakeWatchedDB.getAllWatchedIds()).toEqual([]);
    expect((await getMigrationReadiness()).status).toBe("ready");
  });
});

/** A payer's view of a direct spend: the payee's Accept writes nothing to the payer's chain and
 *  sends the payer no notification link, so the status of the payer's own Commitment, read again
 *  on a hurried poll, is the only way this table learns of it. */
describe("watch-table-v2 on a transaction signal", () => {
  const AWAITING = { status: { OutstandingActionBy: [CP1] } };
  const ACCEPTED = { status: { Completed: null } };
  let deliver: (signal: unknown) => void;
  // The hurry's window and cooldown are module state, so each test's clock starts past the last one's.
  let clock = Date.now();

  beforeEach(() => {
    vi.useFakeTimers({ now: clock, shouldAdvanceTime: true });
    fakeWatchedDB.rows.clear();
    getStatusMock.mockReset();
    getTransactionMock.mockReset();
    invalidateCacheMock.mockReset();
    signalBus.attach(
      {
        on: (_event: string, handler: (signal: unknown) => void) => {
          deliver = handler;
          return () => {};
        },
      } as never,
      { closable: false }
    );
  });

  afterEach(async () => {
    document.body.innerHTML = "";
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
    signalBus.reset();
    clock = Date.now() + HURRY_AT_MOST_MS + HURRY_COOLDOWN_MS;
    vi.useRealTimers();
  });

  const signal = () =>
    deliver({ type: "app", value: { zome_name: "transactor", payload: { id: "anything" } } });

  /** A status read that answers only when the test says so. */
  function heldStatus(): (status: unknown) => void {
    let answer: (status: unknown) => void = () => {};
    getStatusMock.mockImplementation(() => new Promise(resolve => (answer = resolve)));
    return status => answer(status);
  }

  it("re-reads the status within seconds, so the payer sees the payee accept", async () => {
    await fakeWatchedDB.watchItem("tx-commit", "Commitment created");
    getTransactionMock.mockResolvedValue({
      ...makeProposal("tx-commit"),
      tx_type: TransactionType.Commitment,
    });
    getStatusMock.mockResolvedValue(AWAITING);
    const el = await mount();
    expect(el._statusMap.get("tx-commit")).toEqual(AWAITING);

    invalidateCacheMock.mockClear();
    getStatusMock.mockResolvedValue(ACCEPTED);
    signal();
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
    await el.updateComplete;

    // The service caches a status for 15s, so a read that did not drop it first sees the old one.
    const [invalidated] = invalidateCacheMock.mock.invocationCallOrder;
    const statusReads = getStatusMock.mock.invocationCallOrder;
    expect(invalidated).toBeLessThan(statusReads[statusReads.length - 1]!);

    expect(el._statusMap.get("tx-commit")).toEqual(ACCEPTED);
  });

  it("starts no hurried pass while the last one is still reading statuses", async () => {
    await fakeWatchedDB.watchItem("tx-commit", "Commitment created");
    getTransactionMock.mockResolvedValue({
      ...makeProposal("tx-commit"),
      tx_type: TransactionType.Commitment,
    });
    getStatusMock.mockResolvedValue(AWAITING);
    await mount();
    const answer = heldStatus();
    const before = getTransactionMock.mock.calls.length;

    signal();
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
    expect(getTransactionMock.mock.calls.length).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(2 * HURRY_EVERY_MS);
    expect(getTransactionMock.mock.calls.length).toBe(before + 1);

    answer(ACCEPTED);
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
    expect(getTransactionMock.mock.calls.length).toBe(before + 2);
  });

  /** A transaction signal says nothing about Ethereum, so only the regular poll asks the bridge. */
  it("does not ask the HOT bridge on a hurried pass", async () => {
    await fakeWatchedDB.watchItem("tx-commit", "Commitment created");
    await fakeWatchedDB.updateCouponUrl("tx-commit", couponClaimUrl(coupon("a", 86_400)));
    getTransactionMock.mockResolvedValue(makeProposal("tx-commit"));
    getStatusMock.mockResolvedValue(AWAITING);
    await mount();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const reads = getTransactionMock.mock.calls.length;

    signal();
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);

    expect(getTransactionMock.mock.calls.length).toBeGreaterThan(reads);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("lets go of the signal bus once removed", async () => {
    await fakeWatchedDB.watchItem("tx-commit", "Commitment created");
    getTransactionMock.mockResolvedValue(makeProposal("tx-commit"));
    getStatusMock.mockResolvedValue(AWAITING);
    const listening = signalBus.handlerCount;
    const el = await mount();
    expect(signalBus.handlerCount).toBe(listening + 1);

    el.remove();

    expect(signalBus.handlerCount).toBe(listening);
  });
});
