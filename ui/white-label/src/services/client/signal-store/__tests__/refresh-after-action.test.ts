import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * `refreshAfterAction` is what reloads the balance, the credit limit and Recent
 * History once an action has been taken. It batched that work into the next
 * animation frame, and a hidden page fires none: accept a transfer, switch away
 * from the app, and nothing threw and nothing ran. A frame and a timer of the
 * same length now race, so the batch lands either way.
 *
 * Seam: the real `UnytStore` with its refreshes spied on. `requestAnimationFrame`
 * is replaced by a queue the test releases by hand, which is how a page that is
 * rendering, and a page that is hidden, differ.
 */

import { UnytStore } from "../store";

let store: UnytStore;
let frameCallbacks: Map<number, () => void>;
let nextFrameHandle: number;
let realRequestAnimationFrame: typeof globalThis.requestAnimationFrame;
let realCancelAnimationFrame: typeof globalThis.cancelAnimationFrame;

/** Runs the frames a visible page would have run. A hidden page never calls this. */
function paintFrame(): void {
  const due = Array.from(frameCallbacks.values());
  frameCallbacks.clear();
  for (const cb of due) cb();
}

function refreshCounts(): { history: number; ledger: number; creditLimit: number } {
  return {
    history: vi.mocked(store.history.refresh).mock.calls.length,
    ledger: vi.mocked(store.ledger.refresh).mock.calls.length,
    creditLimit: vi.mocked(store.creditLimit.refresh).mock.calls.length,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  frameCallbacks = new Map();
  nextFrameHandle = 1;
  realRequestAnimationFrame = globalThis.requestAnimationFrame;
  realCancelAnimationFrame = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = ((cb: () => void) => {
    const handle = nextFrameHandle++;
    frameCallbacks.set(handle, cb);
    return handle;
  }) as unknown as typeof globalThis.requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((handle: number) => {
    frameCallbacks.delete(handle);
  }) as typeof globalThis.cancelAnimationFrame;

  store = new UnytStore({} as never);
  vi.spyOn(store.history, "refresh").mockResolvedValue(undefined);
  vi.spyOn(store.ledger, "refresh").mockResolvedValue(undefined);
  vi.spyOn(store.creditLimit, "refresh").mockResolvedValue(undefined);
  vi.spyOn(store.transactions, "refresh").mockResolvedValue(undefined);
});

afterEach(() => {
  globalThis.requestAnimationFrame = realRequestAnimationFrame;
  globalThis.cancelAnimationFrame = realCancelAnimationFrame;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("refreshAfterAction", () => {
  it("refreshes the balance while the page is hidden and no frame ever fires", async () => {
    store.refreshAfterAction();
    expect(refreshCounts()).toEqual({ history: 0, ledger: 0, creditLimit: 0 });

    await vi.advanceTimersByTimeAsync(16);

    expect(refreshCounts()).toEqual({ history: 1, ledger: 1, creditLimit: 1 });
  });

  it("refreshes on the frame while the page is rendering", async () => {
    store.refreshAfterAction();
    paintFrame();

    expect(refreshCounts()).toEqual({ history: 1, ledger: 1, creditLimit: 1 });
  });

  it("refreshes once when the frame fires, not again when the timer comes due", async () => {
    store.refreshAfterAction();
    paintFrame();
    await vi.advanceTimersByTimeAsync(100);

    expect(refreshCounts()).toEqual({ history: 1, ledger: 1, creditLimit: 1 });
  });

  it("refreshes once when the timer fires, not again on the frame that follows", async () => {
    store.refreshAfterAction();
    await vi.advanceTimersByTimeAsync(16);
    paintFrame();

    expect(refreshCounts()).toEqual({ history: 1, ledger: 1, creditLimit: 1 });
  });

  it("runs the follow-up for an action taken mid refresh, still with no frame", async () => {
    let releaseLedger: () => void = () => {};
    vi.mocked(store.ledger.refresh).mockReturnValueOnce(
      new Promise<void>(resolve => {
        releaseLedger = resolve;
      })
    );

    store.refreshAfterAction();
    await vi.advanceTimersByTimeAsync(16);
    expect(refreshCounts()).toEqual({ history: 1, ledger: 1, creditLimit: 1 });

    store.refreshAfterAction({ includeTransactions: true });
    releaseLedger();
    await vi.advanceTimersByTimeAsync(16);

    expect(refreshCounts()).toEqual({ history: 2, ledger: 2, creditLimit: 2 });
    expect(vi.mocked(store.transactions.refresh)).toHaveBeenCalledTimes(1);
  });

  it("names the refreshes that did not land, since a refresh resolves either way", async () => {
    vi.spyOn(store.ledger, "lastCallSuccessful").mockReturnValue(false);
    const reported = vi.spyOn(console, "error").mockImplementation(() => {});

    store.refreshAfterAction();
    await vi.advanceTimersByTimeAsync(16);

    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported.mock.calls[0]![0]).toContain("ledger");
  });

  it("says nothing when every refresh lands", async () => {
    const reported = vi.spyOn(console, "error").mockImplementation(() => {});

    store.refreshAfterAction();
    await vi.advanceTimersByTimeAsync(16);

    expect(reported).not.toHaveBeenCalled();
  });

  it("coalesces a burst of actions into one refresh", async () => {
    store.refreshAfterAction();
    store.refreshAfterAction();
    store.refreshAfterAction({ includeTransactions: true });

    await vi.advanceTimersByTimeAsync(16);

    expect(refreshCounts()).toEqual({ history: 1, ledger: 1, creditLimit: 1 });
    expect(vi.mocked(store.transactions.refresh)).toHaveBeenCalledTimes(1);
  });
});
