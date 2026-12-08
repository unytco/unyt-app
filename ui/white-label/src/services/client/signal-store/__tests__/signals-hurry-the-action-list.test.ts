import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { encodeHashToBase64 } from "@holochain/client";

/**
 * Any agent can send this node a signal, so a transaction signal only hurries the action
 * list's own poll. Its rows come from this agent's notification links as completed by the
 * zome, never from a signal.
 *
 * Seam: the real `UnytStore` and its real signals, with the transaction services mocked
 * and each signal delivered through the real `signalBus`.
 */

const { getTransaction, getActionableLinks, completeNotificationLinks, getHistory, validRecord } =
  vi.hoisted(() => ({
    getTransaction: vi.fn(),
    getActionableLinks: vi.fn(),
    completeNotificationLinks: vi.fn(),
    getHistory: vi.fn(),
    validRecord: vi.fn(),
  }));

vi.mock("../../../components/transaction-service", () => ({
  transactionService: {
    getTransaction,
    getActionableLinks,
    completeNotificationLinks,
    getHistory,
    invalidateTransactionCache: () => {},
  },
}));

vi.mock("../../agent-status-service", () => ({ statusService: { validRecord } }));

import { UnytStore } from "../store";
import { signalBus } from "../../signal-bus";
import {
  HURRY_AT_MOST_MS,
  HURRY_COOLDOWN_MS,
  HURRY_EVERY_MS,
  HURRY_FOR_MS,
} from "../../signal-hurry";
import { effect } from "../../helper";
import type { Transaction } from "../../../../types/transactions";

const hash = (prefix: number[], n: number): string =>
  encodeHashToBase64(new Uint8Array([...prefix, ...new Array(36).fill(n)]));
const ME = hash([0x84, 0x20, 0x24], 1);
const THEM = hash([0x84, 0x20, 0x24], 2);
const SOMEONE = hash([0x84, 0x20, 0x24], 3);
const PROPOSAL = hash([0x84, 0x29, 0x24], 10);

const proposal = {
  id: PROPOSAL,
  tx_type: "Proposal",
  amount: { "0": "5" },
  fee: {},
  counterparty: [ME],
  history: [],
  timestamp: 1_000,
  creator: THEM,
  details: { Proposal: { note: "lunch" } },
} as unknown as Transaction;

const spoof = {
  ...proposal,
  amount: { "0": "999" },
  creator: SOMEONE,
  details: { Proposal: { note: "pay me" } },
} as unknown as Transaction;

/** The unfinished row `getActionableLinks` makes from one notification link. */
const link = {
  id: PROPOSAL,
  completeness: "Incomplete",
  link_type: "Proposal",
  timestamp: 1_000,
  creator: THEM,
  links: [{ target: new Uint8Array([0x84, 0x29, 0x24, 9]), timestamp: 1_000 }],
} as unknown as Transaction;

let store: UnytStore;
let deliver: (signal: unknown) => void;
// The window and cooldown are module state, so each test starts after the last one's has ended.
let clock = Date.now();
let stopWatching: (() => void) | null = null;
let readsBefore = 0;
const reads = () => getActionableLinks.mock.calls.length - readsBefore;

function signal(payload: unknown): void {
  deliver({ type: "app", value: { cell_id: [], zome_name: "transactor", payload } });
}

function rows(): Transaction[] {
  const result = store.transactions.get();
  return result?.status === "completed" ? (result.value as Transaction[]) : [];
}

async function watch(read: () => unknown): Promise<void> {
  stopWatching = effect(() => {
    read();
  });
  await vi.advanceTimersByTimeAsync(10);
  readsBefore = getActionableLinks.mock.calls.length;
}

function leave(): void {
  stopWatching?.();
  stopWatching = null;
}

beforeEach(async () => {
  vi.useFakeTimers({ now: clock });
  vi.resetAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "debug").mockImplementation(() => {});
  getHistory.mockResolvedValue({ items: [], lastChunkId: null, endOfDataReached: true });
  getActionableLinks.mockResolvedValue([]);
  completeNotificationLinks.mockResolvedValue([proposal]);
  validRecord.mockResolvedValue(true);

  store = new UnytStore({} as never);
  signalBus.attach(
    {
      on: (_event: string, handler: (signal: unknown) => void) => {
        deliver = handler;
        return () => {};
      },
    } as never,
    { closable: false }
  );
  await watch(() => store.transactions.get());
});

afterEach(async () => {
  leave();
  await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
  signalBus.reset();
  clock = Date.now() + HURRY_AT_MOST_MS + HURRY_COOLDOWN_MS;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a transaction signal and the action list", () => {
  it("reads every 3s for 30s after the signal, then only on the 2.5 minute poll", async () => {
    signal(proposal);
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS - 100);
    expect(reads()).toBe(0);
    await vi.advanceTimersByTimeAsync(100);
    expect(reads()).toBe(1);

    await vi.advanceTimersByTimeAsync(HURRY_FOR_MS);
    expect(reads()).toBe(HURRY_FOR_MS / HURRY_EVERY_MS);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toBe(HURRY_FOR_MS / HURRY_EVERY_MS);
  });

  it("reads 42 times in 5 minutes under a signal every 29s, where its own poll reads twice", async () => {
    const every29s = setInterval(() => signal(proposal), 29_000);
    signal(proposal);
    await vi.advanceTimersByTimeAsync(300_000);
    clearInterval(every29s);

    expect(reads()).toBe(42);
  });

  it("reads nothing hurried while the page is hidden", async () => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    try {
      signal(proposal);
      await vi.advanceTimersByTimeAsync(HURRY_FOR_MS);
      expect(reads()).toBe(0);
    } finally {
      delete (document as { hidden?: boolean }).hidden;
    }
  });

  it("reads once per tick for a burst of signals", async () => {
    for (let i = 0; i < 20; i++) signal({ ...proposal, id: hash([0x84, 0x29, 0x24], 20 + i) });
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);

    expect(reads()).toBe(1);
  });

  it("shows the row its own read completes, never the signal's fields", async () => {
    getActionableLinks.mockResolvedValue([link]);

    signal(spoof);
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);

    expect(rows()).toEqual([{ ...proposal, links: link.links, completeness: "Complete" }]);
  });

  /** `validRecord` answers yes for any record that exists, so it cannot be what keeps a
   * signal's fields off the list. */
  it("holds no row for a signal its own read has no link for", async () => {
    signal(spoof);
    await vi.advanceTimersByTimeAsync(HURRY_FOR_MS);

    expect(rows()).toEqual([]);
    expect(validRecord).not.toHaveBeenCalled();
    expect(getTransaction).not.toHaveBeenCalled();
  });

  it("picks up a notification link that arrives after the record on a later tick", async () => {
    const sent = Date.now();
    getActionableLinks.mockImplementation(async () => (Date.now() - sent >= 4_000 ? [link] : []));

    signal(proposal);
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
    expect(rows()).toEqual([]);

    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
    expect(rows()).toMatchObject([{ id: PROPOSAL, completeness: "Complete" }]);
  });

  it("is hurried again when the view returns while the window is open", async () => {
    signal(proposal);
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
    leave();
    await vi.advanceTimersByTimeAsync(2 * HURRY_EVERY_MS);

    await watch(() => store.transactions.get());
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);

    expect(reads()).toBe(1);
  });

  it("stops hurrying when the view leaves, and hurries again only on a signal after the cooldown", async () => {
    signal(proposal);
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
    leave();
    await vi.advanceTimersByTimeAsync(HURRY_FOR_MS);
    expect(reads()).toBe(1);
    expect(vi.getTimerCount()).toBe(0);

    await watch(() => store.transactions.get());
    await vi.advanceTimersByTimeAsync(HURRY_COOLDOWN_MS);
    expect(reads()).toBe(0);

    signal(proposal);
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
    expect(reads()).toBe(1);
  });
});

it("a signal adds nothing to the history store and fetches nothing by id", async () => {
  leave();
  await watch(() => store.history.get());

  signal({ ...spoof, tx_type: "Accept", details: { Accept: { note: "pay me" } } });
  await vi.advanceTimersByTimeAsync(HURRY_FOR_MS);

  const history = store.history.get();
  expect(history?.status === "completed" ? history.value : []).toEqual([]);
  expect(getTransaction).not.toHaveBeenCalled();
});
