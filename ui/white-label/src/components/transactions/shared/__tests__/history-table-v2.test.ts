import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Component tests for <history-table-v2> (happy-dom).
 *
 * The element self-registers via `@customElement` on import; Shoelace
 * sub-components come in transitively. `transactionService` and
 * `connectionService` are mocked so the table exercises its real fetch /
 * pagination / polling / render logic without a Holochain connection.
 *
 * happy-dom limitations (honest skips, not faked):
 * - No real layout: `adjustSmartEllipsis` / scroll / column-width behavior is
 *   not assertable (scrollWidth/clientWidth are always 0), so no test covers it.
 * - Desktop vs. mobile visibility is CSS-driven (`display:none` via media
 *   queries / classes); both layouts are always in the shadow DOM. The mobile
 *   test asserts the *structural* differences the `isMobile` property actually
 *   produces, not CSS visibility.
 */

const { getHistoryMock, getStatusMock, getTransactionMock, invalidateCacheMock, viewerKey } =
  vi.hoisted(() => ({
    getHistoryMock: vi.fn(),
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
    unytStore: undefined as undefined,
  },
}));

// history-table-v2 + shared-render + utils/general import the services barrel;
// mocking it keeps the heavy boot/session/db graph out of the test entirely.
vi.mock("../../../../services", () => ({ connectionService: connectionServiceMock }));
// shared-status imports connection-service directly (not via the barrel).
vi.mock("../../../../services/client/connection-service", () => ({
  connectionService: connectionServiceMock,
}));
vi.mock("../../../../services/components/transaction-service", () => ({
  transactionService: {
    getHistory: getHistoryMock,
    getStatus: getStatusMock,
    getTransaction: getTransactionMock,
    invalidateTransactionCache: invalidateCacheMock,
  },
  // vi.mock replaces the whole module, so mirror the real constant's value.
  STATUS_UNSUPPORTED_TX_TYPES: new Set(["Reject", "Reclaim", "Receipt"]),
}));
// contact-label pulls in Dexie-backed DBs; leave the tag unregistered so it
// renders inert with its `pubkey` attribute still set.
vi.mock("../../../contacts/contact-label", () => ({}));
// happy-dom has no canvas 2D context (`canvas.getContext("2d")` → null), so the
// real identicon-component throws in updated(). The identicon is cosmetic for
// this table — leave the tag unregistered instead of faking a canvas.
vi.mock("../../../identicon/identicon-component", () => ({}));

import { encodeHashToBase64 } from "@holochain/client";
import { TransactionType, type Transaction } from "../../../../types/transactions";
import "../history-table-v2";
import { HistoryTableV2 } from "../history-table-v2";
import { signalBus } from "../../../../services/client/signal-bus";
import {
  HURRY_AT_MOST_MS,
  HURRY_COOLDOWN_MS,
  HURRY_EVERY_MS,
} from "../../../../services/client/signal-hurry";

const VIEWER = encodeHashToBase64(viewerKey);
const CP1 = "uhCAkCounterpartyOne";
const CP2 = "uhCAkCounterpartyTwo";

const UNITS = [
  {
    index: 0,
    unit_type: "Unyt",
    unit_symbol: "HOT",
    unit_name: "HoloToken",
    unit_description: "",
    unit_color: "#111111",
  },
  {
    index: 1,
    unit_type: "Unyt",
    unit_symbol: "HF",
    unit_name: "HoloFuel",
    unit_description: "",
    unit_color: "#222222",
  },
] as any;

/** µs timestamps (renderDate divides by 1000 to get ms). */
const usAgo = (ms: number) => (Date.now() - ms) * 1000;

const ledger = (balance: Record<string, string>) => ({ balance, fees_owed: {} });

function makeReceipt(opts: {
  id: string;
  amount: Record<string, string>;
  balance?: Record<string, string>;
  counterparty?: string[];
  creator?: string;
  agoMs?: number;
  fee?: Record<string, string>;
}): Transaction {
  return {
    id: opts.id,
    tx_type: TransactionType.Receipt,
    amount: opts.amount,
    fee: opts.fee ?? {},
    counterparty: opts.counterparty ?? [CP1],
    history: [],
    timestamp: usAgo(opts.agoMs ?? 60_000),
    creator: opts.creator ?? VIEWER,
    details: {
      Receipt: {
        source: { Accept: "uhCkkSourceAccept" },
        payload: "None",
        ledger: ledger(opts.balance ?? { "0": "100" }),
      },
    } as any,
  } as Transaction;
}

function makeProposal(opts: {
  id: string;
  amount: Record<string, string>;
  creator?: string;
  counterparty?: string[];
  agoMs?: number;
  fee?: Record<string, string>;
}): Transaction {
  return {
    id: opts.id,
    tx_type: TransactionType.Proposal,
    amount: opts.amount,
    fee: opts.fee ?? {},
    counterparty: opts.counterparty ?? [CP1],
    history: [],
    timestamp: usAgo(opts.agoMs ?? 120_000),
    creator: opts.creator ?? VIEWER,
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

function makeAcceptWithProposalHistory(): Transaction {
  const childProposal = makeProposal({
    id: "tx-proposal-child",
    amount: { "0": "12" },
    creator: CP1,
    counterparty: [VIEWER],
    agoMs: 120_000,
  });
  return {
    id: "tx-accept-head",
    tx_type: TransactionType.Accept,
    amount: { "0": "12" },
    fee: {},
    counterparty: [CP1],
    history: [childProposal],
    timestamp: usAgo(30_000),
    creator: VIEWER,
    details: {
      Accept: { payload: "None", ledger: ledger({ "0": "62" }), global_definition: "uhCkkGd" },
    } as any,
  } as Transaction;
}

const page = (
  items: Transaction[],
  lastChunkId: number | null = null,
  endOfDataReached = true
) => ({
  items,
  lastChunkId,
  endOfDataReached,
});

function flush(): Promise<void> {
  return new Promise(r => setTimeout(r, 0));
}

async function mount(props: Record<string, unknown> = {}): Promise<any> {
  const el: any = document.createElement("history-table-v2");
  el.units = UNITS;
  Object.assign(el, props);
  document.body.appendChild(el);
  await el.updateComplete;
  await flush(); // let the (mocked) getHistory promise + enrich passes settle
  await el.updateComplete;
  return el;
}

const rows = (el: any): HTMLElement[] =>
  Array.from(el.shadowRoot.querySelectorAll("tr.viewable-transaction"));
const txt = (node: Element | null): string => (node?.textContent ?? "").replace(/\s+/g, " ").trim();

describe("history-table-v2 (component)", () => {
  beforeEach(() => {
    getHistoryMock.mockReset().mockResolvedValue(
      page([
        makeReceipt({
          id: "tx-credit",
          amount: { "0": "25" },
          balance: { "0": "125.5" },
          counterparty: [CP1],
          agoMs: 60_000,
        }),
        makeReceipt({
          id: "tx-debit",
          amount: { "0": "-7" },
          balance: { "0": "93" },
          counterparty: [CP2],
          agoMs: 120_000,
        }),
      ])
    );
    getStatusMock.mockReset().mockResolvedValue(null);
    getTransactionMock.mockReset().mockResolvedValue(undefined);
    invalidateCacheMock.mockReset();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  // ── 1. Initial load ─────────────────────────────────────────

  it("connectedCallback fetches history: skeleton rows while pending, data rows after resolve", async () => {
    let resolveHistory!: (v: unknown) => void;
    getHistoryMock.mockReset().mockReturnValue(new Promise(r => (resolveHistory = r)));

    const el: any = document.createElement("history-table-v2");
    el.units = UNITS;
    const loadedEvents: Event[] = [];
    el.addEventListener("history-loaded", (e: Event) => loadedEvents.push(e));
    document.body.appendChild(el);
    await el.updateComplete;

    expect(getHistoryMock).toHaveBeenCalledTimes(1);
    expect(getHistoryMock).toHaveBeenCalledWith({ per_page: 10 });
    expect(el.loading).toBe(true);
    expect(el.shadowRoot.querySelectorAll("tr.skeleton-row")).toHaveLength(3);
    expect(rows(el)).toHaveLength(0);
    // mobile cards are not rendered at all while loading
    expect(el.shadowRoot.querySelectorAll(".interaction-card")).toHaveLength(0);

    resolveHistory(page([makeReceipt({ id: "tx-credit", amount: { "0": "25" } })]));
    await flush();
    await el.updateComplete;

    expect(el.loading).toBe(false);
    expect(el.shadowRoot.querySelectorAll("tr.skeleton-row")).toHaveLength(0);
    expect(rows(el)).toHaveLength(1);
    expect(loadedEvents).toHaveLength(1);
  });

  // ── 2./3. Row content for credit + debit ────────────────────

  it("credit row renders +amount with unit symbol, counterparty, balance, Completed status and a time-ago date", async () => {
    const el = await mount();
    const [creditRow] = rows(el); // sorted by timestamp desc → credit (newer) first
    const rowText = txt(creditRow!);

    expect(rowText).toContain("+25 HOT"); // viewer is receiver → "+" sign
    expect(rowText).not.toContain("-25");
    expect(rowText).toContain("125.5"); // ledger balance from Receipt details
    expect(rowText).toContain("Payment"); // badge label for a non-trade receipt
    expect(rowText).toContain("Completed"); // Receipt head → ended → completed status
    // counterparty rendered through (inert) contact-label with the right pubkey
    const partyLabel = creditRow!.querySelector("td.c4 contact-label");
    expect(partyLabel?.getAttribute("pubkey")).toBe(CP1);
    // recent timestamp renders the time-ago path ("1m ago"), not a full date
    expect(txt(creditRow!.querySelector("td.c_time"))).toMatch(/ago/);
  });

  it("debit row renders -amount (viewer is spender) with its own counterparty", async () => {
    const el = await mount();
    const debitRow = rows(el)[1]!;
    const rowText = txt(debitRow);

    expect(rowText).toContain("-7 HOT");
    expect(rowText).toContain("93"); // balance after the spend
    expect(debitRow.querySelector("td.c4 contact-label")?.getAttribute("pubkey")).toBe(CP2);
  });

  // ── 4. Empty history ────────────────────────────────────────

  it("empty history renders the emptyMessageKey copy (default and overridden)", async () => {
    getHistoryMock.mockReset().mockResolvedValue(page([]));
    const el = await mount();

    expect(rows(el)).toHaveLength(0);
    expect(txt(el.shadowRoot.querySelector("tr.empty-row"))).toBe("No recent interactions.");
    expect(txt(el.shadowRoot.querySelector(".empty-cards-message"))).toBe(
      "No recent interactions."
    );

    el.emptyMessageKey = "no-completed-interactions";
    await el.updateComplete;
    expect(txt(el.shadowRoot.querySelector("tr.empty-row"))).toBe(
      "No interactions have been completed yet."
    );
  });

  // ── 5. filterFn ─────────────────────────────────────────────

  it("filterFn filters the display rows without refetching", async () => {
    const el = await mount({ filterFn: (tx: Transaction) => tx.id === "tx-credit" });

    expect(getHistoryMock).toHaveBeenCalledTimes(1);
    expect(rows(el)).toHaveLength(1);
    expect(txt(rows(el)[0]!)).toContain("+25 HOT");
    expect(el.allTransactions).toHaveLength(2); // filter is display-only

    el.filterFn = null;
    await el.updateComplete;
    expect(rows(el)).toHaveLength(2);
  });

  // ── 6. Pagination (loadMore is the component's affordance; the
  //       load-more button lives in the parent history-view) ───

  it("loadMore passes high_boundary=_lastChunkId, appends + dedupes the next chunk, and stops at end-of-data", async () => {
    const r = (n: number, agoMs: number) =>
      makeReceipt({ id: `tx-${n}`, amount: { "0": String(n) }, agoMs });
    const [r1, r2, r3, r4] = [r(1, 10_000), r(2, 20_000), r(3, 30_000), r(4, 40_000)];

    getHistoryMock
      .mockReset()
      .mockResolvedValueOnce(page([r1, r2, r3], 41, false))
      // second chunk re-includes r3 (boundary overlap) → must be deduped
      .mockResolvedValueOnce(page([r3, r4], null, true));

    const el = await mount({ perPage: 3 });
    expect(getHistoryMock).toHaveBeenNthCalledWith(1, { per_page: 3 });
    expect(rows(el)).toHaveLength(3);
    expect(el.endOfDataReached).toBe(false);

    await el.loadMore();
    await flush();
    await el.updateComplete;

    expect(getHistoryMock).toHaveBeenNthCalledWith(2, { per_page: 3, high_boundary: 41 });
    expect(rows(el)).toHaveLength(4); // r3 not duplicated
    expect(el.allTransactions.map((tx: Transaction) => tx.id)).toEqual([
      "tx-1",
      "tx-2",
      "tx-3",
      "tx-4",
    ]);
    expect(el.endOfDataReached).toBe(true);

    await el.loadMore(); // guard: end of data reached → no further fetch
    expect(getHistoryMock).toHaveBeenCalledTimes(2);
  });

  // ── 7. Polling ──────────────────────────────────────────────

  it("polls getHistory every POLL_MS and stops when disconnected", async () => {
    vi.useFakeTimers();
    const POLL_MS = (HistoryTableV2 as any).POLL_MS as number;
    expect(POLL_MS).toBe(3 * 60 * 1000);

    const el: any = document.createElement("history-table-v2");
    el.units = UNITS;
    document.body.appendChild(el);
    await el.updateComplete;
    await vi.advanceTimersByTimeAsync(0);
    expect(getHistoryMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(getHistoryMock).toHaveBeenCalledTimes(2);

    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1);
    el.remove(); // disconnectedCallback clears the interval
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    expect(getHistoryMock).toHaveBeenCalledTimes(2);
  });

  it("a background poll refresh preserves the loaded-more list and pagination cursor", async () => {
    const r = (n: number, agoMs: number) =>
      makeReceipt({ id: `tx-${n}`, amount: { "0": String(n) }, agoMs });
    const [r0, r1, r2, r3, r4, r5] = [
      r(0, 5_000),
      r(1, 10_000),
      r(2, 20_000),
      r(3, 30_000),
      r(4, 40_000),
      r(5, 50_000),
    ];

    getHistoryMock
      .mockReset()
      .mockResolvedValueOnce(page([r1, r2, r3], 41, false)) // initial page 1
      .mockResolvedValueOnce(page([r4, r5], null, true)); // loadMore page 2

    const el = await mount({ perPage: 3 });
    await el.loadMore();
    await flush();
    await el.updateComplete;
    expect(el.allTransactions.map((tx: Transaction) => tx.id)).toEqual([
      "tx-1",
      "tx-2",
      "tx-3",
      "tx-4",
      "tx-5",
    ]);
    expect(el.endOfDataReached).toBe(true);

    // A background poll re-fetches the first page (now with a fresh tx-0 on top).
    getHistoryMock.mockResolvedValueOnce(page([r0, r1, r2], 41, false));
    await (el as any)._pollTick();
    await flush();
    await el.updateComplete;

    // The loaded-more tail (tx-4, tx-5) survives, tx-0 is prepended, and the
    // list is NOT collapsed back to a single page.
    expect(el.allTransactions.map((tx: Transaction) => tx.id)).toEqual([
      "tx-0",
      "tx-1",
      "tx-2",
      "tx-3",
      "tx-4",
      "tx-5",
    ]);
    // The poll re-fetched only the first page, and the end-of-data cursor is
    // preserved (a poll must not reset pagination).
    expect(getHistoryMock).toHaveBeenLastCalledWith({ per_page: 3 });
    expect(el.endOfDataReached).toBe(true);
  });

  // ── 7c. What a poll pays for ────────────────────────────────
  //
  // Every eligible row a poll enriches is a real zome call through a single-flight queue,
  // and the interval outlives both service caches. Parked, ParkedSpend and RAVE rows are
  // eligible for a status read whatever supersedes them, so the settled backlog was re-read
  // in full every three minutes and grew with how much history had been loaded.

  const askedFor = (mock: typeof getStatusMock) => mock.mock.calls.map(call => call[0] as string);

  /** A Parked row, which is eligible for a status read for as long as it is loaded. */
  const parked = (id: string, agoMs: number): Transaction =>
    ({
      ...makeReceipt({ id, amount: { "0": "1" }, agoMs }),
      tx_type: TransactionType.Parked,
    }) as Transaction;

  const statusOf = (id: string, status: unknown) =>
    ({ id, status, action_message: "", related_transaction: [] }) as any;

  /** One page loaded and then a second: a poll re-reads the first, so the tail is the part
   * whose only route to a fresh status was the pass this change narrows. */
  async function mountTwoPages(first: Transaction, tail: Transaction): Promise<any> {
    getHistoryMock
      .mockReset()
      .mockResolvedValueOnce(page([first], 41, false))
      .mockResolvedValueOnce(page([tail], null, true));
    const el = await mount({ perPage: 1 });
    await el.loadMore();
    await flush();
    await el.updateComplete;
    return el;
  }

  /** A Parked row on each page, both answering `status`. Parked is the type that
   * accumulates: it stays eligible for a status read however old it gets. */
  async function twoParkedRows(status: unknown) {
    const first = parked("tx-first-page", 10_000);
    const tail = parked("tx-tail", 90_000);
    getStatusMock.mockReset().mockImplementation(async (id: string) => statusOf(id, status));
    return { first, tail, el: await mountTwoPages(first, tail) };
  }

  async function countingReads(el: any, refresh: () => Promise<void>, items: Transaction[]) {
    getTransactionMock.mockClear();
    getStatusMock.mockClear();
    getHistoryMock.mockResolvedValueOnce(page(items, 41, false));
    await refresh();
    await flush();
    await el.updateComplete;
  }

  it("a row whose status came back Completed is not asked about again", async () => {
    const { first, el } = await twoParkedRows("Completed");
    expect(askedFor(getStatusMock).sort()).toEqual(["tx-first-page", "tx-tail"]);

    await countingReads(el, () => (el as any)._pollTick(), [first]);

    // Completed is the one answer `get_status` will not give a different one to, so neither
    // row is paid for a second time, wherever in the list the poll left it.
    expect(askedFor(getStatusMock)).toEqual([]);
  });

  it("a row still waiting on someone is asked about on every tick, wherever it sits", async () => {
    // The regression this rule exists to avoid: a tail row frozen on the status it had when
    // it was last read still says "waiting on them" after the counterparty has acted.
    const { first, el } = await twoParkedRows({ OutstandingActionBy: [CP1] });

    await countingReads(el, () => (el as any)._pollTick(), [first]);

    expect(askedFor(getStatusMock).sort()).toEqual(["tx-first-page", "tx-tail"]);
  });

  it("a standalone proposal is re-read on every tick, so a late Reject still reaches it", async () => {
    // `get_transaction` is what puts a counterparty's Reject into a proposal's own history,
    // and that Reject is not a row of its own here, so nothing else can carry it in.
    const first = makeReceipt({ id: "tx-receipt", amount: { "0": "5" }, agoMs: 10_000 });
    const openProposal = makeProposal({ id: "tx-open", amount: { "0": "1" }, agoMs: 90_000 });
    getTransactionMock
      .mockReset()
      .mockImplementation(async (id: string) => ({ ...openProposal, id }));

    const el = await mountTwoPages(first, openProposal);
    expect(getTransactionMock.mock.calls.map(c => c[0])).toEqual(["tx-open"]);

    await countingReads(el, () => (el as any)._pollTick(), [first]);

    expect(getTransactionMock.mock.calls.map(c => c[0])).toEqual(["tx-open"]);
  });

  it("refreshAll asks again for every row, however much of it a poll had settled", async () => {
    const { first, tail, el } = await twoParkedRows("Completed");
    await countingReads(el, () => el.refreshAll(), [first, tail]);

    // The user asked for the truth, so nothing is taken on trust, including a row an
    // earlier pass had settled.
    expect(askedFor(getStatusMock).sort()).toEqual(["tx-first-page", "tx-tail"]);
  });

  it("a row refreshed on its own is owed its status again, wherever in the list it sits", async () => {
    // `refreshTransaction` is asked for precisely because the row moved, so what it had
    // settled at is not an answer any more.
    const { first, tail, el } = await twoParkedRows("Completed");
    getTransactionMock.mockReset().mockImplementation(async (id: string) => ({ ...tail, id }));
    await el.refreshTransaction("tx-tail");
    await flush();

    await countingReads(el, () => (el as any)._pollTick(), [first]);

    expect(askedFor(getStatusMock)).toEqual(["tx-tail"]);
  });

  it("a refreshAll whose fetch fails asks again for the rows still on screen", async () => {
    // refreshAll empties the status map before it fetches, so a failure leaves the rows
    // standing with no status. Trusting the earlier answers there would blank the column
    // until something else replaced those rows.
    const { el } = await twoParkedRows("Completed");

    getStatusMock.mockClear();
    getHistoryMock.mockRejectedValueOnce(new Error("conductor unreachable"));
    await el.refreshAll();
    await flush();
    await el.updateComplete;

    expect(el.allTransactions).toHaveLength(2);
    expect(askedFor(getStatusMock).sort()).toEqual(["tx-first-page", "tx-tail"]);
  });

  // ── 7b. Expanded row ────────────────────────────────────────

  it("clicking the expand toggle shows the stage sub-rows (and does not fire row-select); clicking again collapses", async () => {
    getHistoryMock.mockReset().mockResolvedValue(page([makeAcceptWithProposalHistory()]));
    const el = await mount();
    const selected: CustomEvent[] = [];
    el.addEventListener("row-select", (e: CustomEvent) => selected.push(e));

    const row = rows(el)[0]!;
    const toggle = row.querySelector(".inline-expand-toggle") as HTMLElement;
    expect(toggle).toBeTruthy();
    expect(el.shadowRoot.querySelector("tr.history-sub-wrapper-row")).toBeNull();

    toggle.click();
    await el.updateComplete;

    expect(el.shadowRoot.querySelector("tr.history-sub-wrapper-row")).not.toBeNull();
    const stageLabels = Array.from(el.shadowRoot.querySelectorAll(".sub-row-stage")).map(s =>
      txt(s as Element)
    );
    // chronological: the originating (positive-amount) Proposal → Request, then the Accept head
    expect(stageLabels).toEqual(["Request", "Accept"]);
    expect(selected).toHaveLength(0); // toggle click stopPropagation'd

    toggle.click();
    await el.updateComplete;
    expect(el.shadowRoot.querySelector("tr.history-sub-wrapper-row")).toBeNull();

    rows(el)[0]!.click();
    expect(selected).toHaveLength(1);
    expect(selected[0]!.detail.id).toBe("tx-accept-head");
  });

  // ── Cross-reference: superseded proposals are hidden ────────

  it("a proposal superseded by a later tx in the batch is not rendered as its own row", async () => {
    const accept = makeAcceptWithProposalHistory();
    const staleProposal = { ...accept.history[0]!, id: "tx-proposal-child" } as Transaction;
    getHistoryMock.mockReset().mockResolvedValue(page([staleProposal, accept]));

    const el = await mount();
    expect(rows(el)).toHaveLength(1);
    expect(el.allTransactions).toHaveLength(2); // hidden in display only
    expect(txt(rows(el)[0]!)).toContain("Completed"); // accept head row, superseding status
  });

  // ── Standalone proposal: enrichment + dash balance ──────────

  it("a standalone proposal triggers get_transaction + get_status enrichment and shows a dash balance", async () => {
    const proposal = makeProposal({ id: "tx-open-proposal", amount: { "0": "12" } });
    getHistoryMock.mockReset().mockResolvedValue(page([proposal]));
    getStatusMock.mockReset().mockResolvedValue({
      id: "tx-open-proposal",
      status: { OutstandingActionBy: [CP1] },
      action_message: "",
      related_transaction: [],
    });

    const el = await mount();
    await flush();
    await el.updateComplete;

    expect(getTransactionMock).toHaveBeenCalledWith("tx-open-proposal");
    expect(getStatusMock).toHaveBeenCalledWith("tx-open-proposal", TransactionType.Proposal);
    // Proposals never show a ledger balance — both balance cells render the dash
    expect(txt(rows(el)[0]!.querySelector("td.c_bal"))).toBe("—");
    expect(txt(rows(el)[0]!.querySelector("td.c2 .balance-row"))).toBe("—");
  });

  // ── 8. formatAmount: multi-unit trade + multi-unit suffix ───

  it("a multi-unit trade renders both legs (debit and credit) with a separator", async () => {
    const trade = makeReceipt({
      id: "tx-trade",
      amount: { "0": "-5", "1": "10" }, // mixed signs across units → trade
      balance: { "0": "95", "1": "110" },
    });
    getHistoryMock.mockReset().mockResolvedValue(page([trade]));

    const el = await mount();
    const amountCell = rows(el)[0]!.querySelector("td.c2 .amount.trade");
    expect(amountCell).not.toBeNull();
    const legs = Array.from(amountCell!.querySelectorAll(".amount-text")).map(s =>
      txt(s as Element)
    );
    expect(legs).toEqual(["-5 HOT", "10 HF"]); // debit leg signed, credit leg unsigned
    expect(amountCell!.querySelector("sl-icon.trade-separator")).not.toBeNull();
  });

  it("a same-sign multi-unit amount renders the first unit plus a '+1 unit' overflow suffix", async () => {
    const multi = makeReceipt({
      id: "tx-multi",
      amount: { "0": "3", "1": "4" },
      balance: { "0": "50", "1": "60" },
    });
    getHistoryMock.mockReset().mockResolvedValue(page([multi]));

    const el = await mount();
    const amountCell = rows(el)[0]!.querySelector("td.c2 .amounts-row");
    expect(txt(amountCell)).toContain("+3 HOT");
    expect(txt(amountCell)).toContain("+1 unit");
    expect(txt(amountCell)).not.toContain("HF"); // only the first non-zero unit is shown inline
  });

  // ── 9. Mobile variant ───────────────────────────────────────

  it("isMobile=true compacts the desktop parties suffix; the mobile card layout carries the row content", async () => {
    const multiParty = makeReceipt({
      id: "tx-multi-party",
      amount: { "0": "25" },
      counterparty: [CP1, CP2],
    });
    getHistoryMock.mockReset().mockResolvedValue(page([multiParty]));

    // partiesColWidth wide enough that desktop (isMobile=false) shows the pluralized word
    const el = await mount({ isMobile: false, partiesColWidth: 300 });

    const partiesCell = () => txt(rows(el)[0]!.querySelector("td.c4"));
    expect(partiesCell()).toMatch(/\+1 party/);

    // Both layouts are always rendered; CSS (not assertable in happy-dom) picks one.
    expect(el.shadowRoot.querySelector("table.transactions-table")).not.toBeNull();
    const cards = el.shadowRoot.querySelectorAll(".interaction-cards .interaction-card");
    expect(cards).toHaveLength(1);
    expect(txt(cards[0] as Element)).toContain("+25 HOT");

    el.isMobile = true;
    await el.updateComplete;
    // compact parties: the "+1" overflow count stays but the "party" word is dropped
    expect(partiesCell()).toMatch(/\+1/);
    expect(partiesCell()).not.toMatch(/party/);
  });

  // ── 10. Fees column ─────────────────────────────────────────

  it("carries a Fees column between Amounts and Balance", async () => {
    const el = await mount();

    const headers = Array.from(el.shadowRoot.querySelectorAll("thead th")).map(th =>
      txt((th as Element).querySelector(".th-text"))
    );
    expect(headers).toEqual([
      "Interaction",
      "Parties",
      "Amounts",
      "Fees",
      "Balance",
      "Status",
      "Time",
    ]);
  });

  it("every row shape carries the same column count as the header", async () => {
    const el = await mount();
    const columns = el.shadowRoot.querySelectorAll("thead th").length;

    expect(rows(el)[0]!.querySelectorAll("td")).toHaveLength(columns);

    getHistoryMock.mockReset().mockResolvedValue(page([]));
    const empty = await mount();
    expect(empty.shadowRoot.querySelector("tr.empty-row")!.querySelectorAll("td")).toHaveLength(
      columns
    );

    getHistoryMock.mockReset().mockReturnValue(new Promise(() => {}));
    const loading: any = document.createElement("history-table-v2");
    loading.units = UNITS;
    document.body.appendChild(loading);
    await loading.updateComplete;
    expect(
      loading.shadowRoot.querySelector("tr.skeleton-row")!.querySelectorAll("td")
    ).toHaveLength(columns);
  });

  it("an expanded sub-row spans every column of the row it hangs under", async () => {
    getHistoryMock.mockReset().mockResolvedValue(page([makeAcceptWithProposalHistory()]));
    const el = await mount();
    const columns = el.shadowRoot.querySelectorAll("thead th").length;

    el._toggleExpand("tx-accept-head", new Event("click"));
    await el.updateComplete;

    // Balance is hidden below 1024px, so the narrow layout spans one column fewer.
    // happy-dom matches no query, so both widths are driven rather than assumed.
    const colSpanAt = async (desktop: boolean): Promise<number> => {
      vi.stubGlobal("matchMedia", () => ({ matches: desktop }));
      el.requestUpdate();
      await el.updateComplete;
      const wrapper = el.shadowRoot.querySelector("tr.history-sub-wrapper-row td");
      return Number(wrapper!.getAttribute("colspan"));
    };

    expect(await colSpanAt(true)).toBe(columns);
    expect(await colSpanAt(false)).toBe(columns - 1);
    vi.unstubAllGlobals();
  });

  it("states the fee on the one sent unit that carries one", async () => {
    getHistoryMock.mockReset().mockResolvedValue(
      page([
        makeProposal({
          id: "tx-charged",
          amount: { "0": "-100", "1": "-50" },
          fee: { "0": "10" },
        }),
      ])
    );

    const el = await mount();

    expect(txt(rows(el)[0]!.querySelector("td.c_fee"))).toBe("10 HOT");
  });

  it("states every charged unit as an overflow count, the way Amounts does", async () => {
    getHistoryMock.mockReset().mockResolvedValue(
      page([
        makeProposal({
          id: "tx-charged-twice",
          amount: { "0": "-100", "1": "-50" },
          fee: { "0": "10", "1": "5" },
        }),
      ])
    );

    const el = await mount();

    expect(txt(rows(el)[0]!.querySelector("td.c_fee"))).toBe("10 HOT +1 unit");
  });

  it("names a charged unit the list does not hold rather than borrowing a symbol", async () => {
    getHistoryMock.mockReset().mockResolvedValue(
      page([
        makeProposal({
          id: "tx-charged-unknown-unit",
          amount: { "0": "-100" },
          fee: { "7": "10" },
        }),
      ])
    );

    const el = await mount();

    expect(txt(rows(el)[0]!.querySelector("td.c_fee"))).toBe("10 Unit 7");
  });

  // A unit's index is its identity, not its place in the list: the network's units
  // arrive keyed by index, and a lane's need not be dense or in order.
  it("resolves a unit by its index, not by where it sits in the list", async () => {
    const SPARSE = [
      {
        index: 0,
        unit_type: "Unyt",
        unit_symbol: "HOT",
        unit_name: "HoloToken",
        unit_description: "",
        unit_color: "#111111",
      },
      {
        index: 7,
        unit_type: "Unyt",
        unit_symbol: "RARE",
        unit_name: "Rare",
        unit_description: "",
        unit_color: "#333333",
      },
    ] as any;
    getHistoryMock.mockReset().mockResolvedValue(
      page([
        makeProposal({
          id: "tx-sparse-units",
          amount: { "7": "-100" },
          fee: { "7": "10" },
        }),
      ])
    );

    const el = await mount({ units: SPARSE });

    expect(txt(rows(el)[0]!.querySelector("td.c2 .amounts-row"))).toBe("-100 RARE");
    expect(txt(rows(el)[0]!.querySelector("td.c_fee"))).toBe("10 RARE");
  });

  it("marks a row that was charged nothing", async () => {
    const el = await mount();

    expect(txt(rows(el)[0]!.querySelector("td.c_fee"))).toBe("—");
  });
});

/** A payer's view of a direct spend: the payee's Accept writes nothing to the payer's chain and
 *  sends the payer no notification link, so the status of the payer's own Commitment, read again
 *  on a hurried poll, is the only way this table learns of it. */
describe("history-table-v2 on a transaction signal", () => {
  const AWAITING = { status: { OutstandingActionBy: [CP1] } };
  const ACCEPTED = { status: { Completed: null } };
  let deliver: (signal: unknown) => void;
  // The hurry's window and cooldown are module state, so each test's clock starts past the last one's.
  let clock = Date.now();

  beforeEach(() => {
    vi.useFakeTimers({ now: clock, shouldAdvanceTime: true });
    getStatusMock.mockReset();
    getTransactionMock.mockReset().mockResolvedValue(undefined);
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
    const commitment = {
      ...makeProposal({ id: "tx-commit", amount: { "0": "-12" }, creator: VIEWER }),
      tx_type: TransactionType.Commitment,
    };
    getHistoryMock.mockReset().mockResolvedValue(page([commitment]));
    getStatusMock.mockResolvedValue(AWAITING);
    const el = await mount();
    expect(el.statusMap.get("tx-commit")).toEqual(AWAITING);

    invalidateCacheMock.mockClear();
    getStatusMock.mockResolvedValue(ACCEPTED);
    signal();
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
    await el.updateComplete;

    // The service caches a status for 15s, so a read that did not drop it first sees the old one.
    const [invalidated] = invalidateCacheMock.mock.invocationCallOrder;
    const statusReads = getStatusMock.mock.invocationCallOrder;
    expect(invalidated).toBeLessThan(statusReads[statusReads.length - 1]!);

    expect(el.statusMap.get("tx-commit")).toEqual(ACCEPTED);
  });

  it("starts no hurried pass while the last one is still reading statuses", async () => {
    const commitment = {
      ...makeProposal({ id: "tx-commit", amount: { "0": "-12" }, creator: VIEWER }),
      tx_type: TransactionType.Commitment,
    };
    getHistoryMock.mockReset().mockResolvedValue(page([commitment]));
    getStatusMock.mockResolvedValue(AWAITING);
    await mount();
    const answer = heldStatus();
    const before = getHistoryMock.mock.calls.length;

    signal();
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
    expect(getHistoryMock.mock.calls.length).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(2 * HURRY_EVERY_MS);
    expect(getHistoryMock.mock.calls.length).toBe(before + 1);

    answer(ACCEPTED);
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
    expect(getHistoryMock.mock.calls.length).toBe(before + 2);
  });

  it("neither refreshes beside a load more nor drops the page it loaded", async () => {
    const r = (n: number) =>
      makeReceipt({ id: `tx-${n}`, amount: { "0": String(n) }, agoMs: n * 1_000 });
    getHistoryMock.mockReset().mockResolvedValue(page([r(1), r(2), r(3)], 41, false));
    const el = await mount({ perPage: 3 });
    let answerMore: (more: unknown) => void = () => {};
    getHistoryMock.mockImplementationOnce(() => new Promise(resolve => (answerMore = resolve)));
    const before = getHistoryMock.mock.calls.length;

    const loading = el.loadMore();
    signal();
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
    expect(getHistoryMock.mock.calls.length).toBe(before + 1);

    answerMore(page([r(4), r(5)], null, true));
    await loading;
    getHistoryMock.mockResolvedValue(page([r(0), r(1), r(2)], 41, false));
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
    await el.updateComplete;

    expect(el.allTransactions.map((tx: Transaction) => tx.id)).toEqual([
      "tx-0",
      "tx-1",
      "tx-2",
      "tx-3",
      "tx-4",
      "tx-5",
    ]);
  });

  it("lets go of the signal bus once removed", async () => {
    getHistoryMock.mockReset().mockResolvedValue(page([]));
    const listening = signalBus.handlerCount;
    const el = await mount();
    expect(signalBus.handlerCount).toBe(listening + 1);

    el.remove();

    expect(signalBus.handlerCount).toBe(listening);
  });
});
