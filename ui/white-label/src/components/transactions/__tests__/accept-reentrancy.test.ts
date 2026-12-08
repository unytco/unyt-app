import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Accept and Reject each disabled themselves only while the OTHER operation ran.
 * Shoelace's button honours `disabled` alone: `loading` adds a spinner and a
 * `cursor: wait` and does not block a click. So the accept control stayed live
 * through its own operation, and a second click vanished into an early return.
 */

const { createAcceptMock, acceptTransactionMock, receiptMock, connState } = vi.hoisted(() => ({
  createAcceptMock: vi.fn(),
  acceptTransactionMock: vi.fn(),
  receiptMock: vi.fn(),
  connState: { myPubKeyB64: "uhCAk_me" as string | null },
}));

vi.mock("../../../services/components/transaction-service", () => ({
  transactionService: {
    create_accept: createAcceptMock,
    acceptTransaction: acceptTransactionMock,
    receipt: receiptMock,
    invalidateTransactionCache: vi.fn(),
    clearCache: vi.fn(),
  },
  STATUS_UNSUPPORTED_TX_TYPES: new Set(["Reject", "Reclaim", "Receipt"]),
}));

vi.mock("../../../services/migration-mode-service", () => ({
  migrationModeService: {
    guardAction: vi.fn(() => false),
    state: { get: () => ({ locked: false, allClosed: false, closedAppIds: [] }) },
  },
}));

vi.mock("../../../services/client/connection-service", () => ({
  ConnectionService: class {},
  connectionService: {
    client: { myPubKey: new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]) },
    get myPubKeyB64() {
      return connState.myPubKeyB64;
    },
    get unytStore() {
      return store;
    },
    connectionHealth: { get: () => "connected" },
  },
}));

import "../transactions-view";
import type { Transaction } from "../../../types/transactions";

/** The store is read for a long tail of signals; every one that is not named
 * below answers "completed, nothing". */
const namedSignals: Record<string, unknown> = {};
const store: any = new Proxy(
  {
    refreshAfterAction: vi.fn(),
  },
  {
    get(target: any, prop: string) {
      if (prop in target) return target[prop];
      return (namedSignals[prop] ??= {
        get: () => ({ status: "completed", value: [] }),
        refresh: async () => {},
      });
    },
  }
);

const COMMITMENT: Transaction = {
  id: "uhCkk_commitment",
  creator: "uhCAk_them",
  completeness: "Complete",
  tx_type: "Commitment",
  details: { Commitment: {} },
  amount: { "1": "10" },
  history: [],
} as unknown as Transaction;

function makeView(): any {
  const el: any = document.createElement("transactions-view");
  el._autoCompleteEnabled = false;
  return el;
}

/** The success path sleeps a second before it refreshes the list. */
const settle = () => vi.advanceTimersByTimeAsync(1100);

beforeEach(() => {
  vi.useFakeTimers();
  createAcceptMock.mockReset();
  acceptTransactionMock.mockReset();
  receiptMock.mockReset();
  connState.myPubKeyB64 = "uhCAk_me";
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("accepting a commitment is not re-entrant", () => {
  it("three rapid clicks make exactly one create_accept", async () => {
    let release: (value: string) => void = () => {};
    createAcceptMock.mockImplementation(() => new Promise<string>(res => (release = res)));
    const el = makeView();

    const clicks = [
      el.handleAccept(COMMITMENT),
      el.handleAccept(COMMITMENT),
      el.handleAccept(COMMITMENT),
    ];
    await Promise.resolve();

    expect(createAcceptMock).toHaveBeenCalledTimes(1);
    expect(el._busy).toBe(true);

    release("uhCkk_accept");
    await settle();
    await Promise.all(clicks);
    expect(createAcceptMock).toHaveBeenCalledTimes(1);
  });

  it("reports the control busy from the click until the call settles", async () => {
    let release: (value: string) => void = () => {};
    createAcceptMock.mockImplementation(() => new Promise<string>(res => (release = res)));
    const el = makeView();

    expect(el._busy).toBe(false);
    const accepting = el.handleAccept(COMMITMENT);
    expect(el._busy).toBe(true);

    release("uhCkk_accept");
    await settle();
    await accepting;
    expect(el._busy).toBe(false);
  });

  it("says an action is already running instead of doing nothing", async () => {
    let release: (value: string) => void = () => {};
    createAcceptMock.mockImplementation(() => new Promise<string>(res => (release = res)));
    const el = makeView();

    const first = el.handleAccept(COMMITMENT);
    await el.handleAccept(COMMITMENT);

    expect(el._toastMessage?.[0]).toBeTruthy();
    expect(el._toastMessage?.[0]).not.toBe("---");

    release("uhCkk_accept");
    await settle();
    await first;
  });

  it("tells the user an accept that was already made is already handled", async () => {
    createAcceptMock.mockRejectedValue(new Error("Link does not exist"));
    const el = makeView();

    const accepted = await el.handleAccept(COMMITMENT);

    expect(accepted).toBe(false);
    expect(el._toastMessage?.[0]).toBeTruthy();
    expect(el._toastMessage?.[0]).not.toBe("---");
    expect(el._toastMessageVariant).toBe("warning");
    expect(store.refreshAfterAction).toHaveBeenCalledWith(
      expect.objectContaining({ removeTransactionId: COMMITMENT.id })
    );
  });

  // The modal's Accept dispatches an event the view answers with
  // handleAcceptTransaction, not handleAccept, so the message has to come from the
  // branch they share.
  it("says the same from the modal's accept, which is a different handler", async () => {
    acceptTransactionMock.mockRejectedValue(new Error("Link does not exist"));
    const el = makeView();

    const accepted = await el.handleAcceptTransaction(COMMITMENT);

    expect(accepted).toBe(false);
    expect(el._toastMessage?.[0]).toBeTruthy();
    expect(el._toastMessage?.[0]).not.toBe("---");
    expect(el._toastMessageVariant).toBe("warning");
  });

  it("says nothing when a background auto-complete is the one refused", async () => {
    receiptMock.mockRejectedValue(new Error("Link does not exist"));
    const el = makeView();
    el._processingId = "another-tx";

    const done = await el.handleReceipt(COMMITMENT, true);

    expect(done).toBe(false);
    expect(el._toastMessage).toBeNull();
  });
});
