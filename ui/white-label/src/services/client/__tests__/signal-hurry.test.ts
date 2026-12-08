import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * A transaction signal is only a "hurry up": every registered poll runs every few seconds
 * until the window after the latest signal closes, then only on its own interval. Nothing a
 * signal carries reaches a poll, and a stranger's stream of signals hurries for at most a
 * capped window followed by a cooldown.
 *
 * Seam: the real `signalBus`, fed by a stand-in client, with the transaction service's cache
 * mocked.
 */

const { invalidateTransactionCache } = vi.hoisted(() => ({
  invalidateTransactionCache: vi.fn(),
}));

vi.mock("../../components/transaction-service", () => ({
  transactionService: { invalidateTransactionCache },
}));

import {
  HURRY_AT_MOST_MS,
  HURRY_COOLDOWN_MS,
  HURRY_EVERY_MS,
  HURRY_FOR_MS,
  hurryOnSignal,
} from "../signal-hurry";
import { signalBus } from "../signal-bus";

let deliver: (signal: unknown) => void;
// The window and cooldown are module state, so each test starts after the last one's has ended.
let clock = Date.now();
let unregister: Array<() => void>;

function signal(payload: unknown, zome_name = "transactor"): void {
  deliver({ type: "app", value: { cell_id: [], zome_name, payload } });
}

function register(poll: () => unknown): void {
  unregister.push(hurryOnSignal(poll));
}

beforeEach(() => {
  vi.useFakeTimers({ now: clock });
  invalidateTransactionCache.mockClear();
  unregister = [];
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
  unregister.forEach(stop => stop());
  await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
  signalBus.reset();
  clock = Date.now() + HURRY_AT_MOST_MS + HURRY_COOLDOWN_MS;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("hurryOnSignal", () => {
  it("runs a poll every 3s for 30s after a signal, then leaves it to its own interval", async () => {
    const poll = vi.fn();
    register(poll);

    signal({ id: "any" });
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS - 100);
    expect(poll).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(100);
    expect(poll).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(HURRY_FOR_MS);
    expect(poll).toHaveBeenCalledTimes(HURRY_FOR_MS / HURRY_EVERY_MS);
    await vi.advanceTimersByTimeAsync(10 * HURRY_FOR_MS);
    expect(poll).toHaveBeenCalledTimes(HURRY_FOR_MS / HURRY_EVERY_MS);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("extends the window from the latest signal", async () => {
    const poll = vi.fn();
    register(poll);

    signal({});
    await vi.advanceTimersByTimeAsync(21_000);
    signal({});
    await vi.advanceTimersByTimeAsync(10 * HURRY_FOR_MS);

    expect(poll).toHaveBeenCalledTimes(17);
  });

  it("runs each poll once per tick however many signals arrive", async () => {
    const first = vi.fn();
    const second = vi.fn();
    register(first);
    register(second);

    for (let i = 0; i < 50; i++) signal({ id: `spam-${i}` });
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("never hands a poll anything from the signal", async () => {
    const poll = vi.fn();
    register(poll);

    signal({ id: "uhCkk", amount: { "0": "999" }, creator: "uhCAk" });
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);

    expect(poll.mock.calls).toEqual([[]]);
  });

  it("does not start a poll again while its last run is still going", async () => {
    const poll = vi.fn(() => new Promise(() => {}));
    register(poll);

    signal({});
    await vi.advanceTimersByTimeAsync(HURRY_FOR_MS);

    expect(poll).toHaveBeenCalledTimes(1);
  });

  it("ignores a transfer-in request and any other zome's signal", async () => {
    const poll = vi.fn();
    register(poll);

    signal({ type: "transfer_in_request", id: "req" });
    signal({ id: "any" }, "profiles");
    await vi.advanceTimersByTimeAsync(HURRY_FOR_MS);

    expect(poll).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("hurries a poll that registers while the window is still open", async () => {
    register(vi.fn());
    signal({});
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
    unregister.pop()!();
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
    expect(vi.getTimerCount()).toBe(0);

    const returned = vi.fn();
    register(returned);
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);

    expect(returned).toHaveBeenCalledTimes(1);
  });

  it("hurries for at most 60s of every 3 minutes under a signal every 29s", async () => {
    const poll = vi.fn();
    register(poll);
    const every29s = setInterval(() => signal({}), 29_000);

    signal({});
    await vi.advanceTimersByTimeAsync(HURRY_AT_MOST_MS);
    expect(poll).toHaveBeenCalledTimes(20);
    await vi.advanceTimersByTimeAsync(HURRY_COOLDOWN_MS);
    expect(poll).toHaveBeenCalledTimes(20);
    await vi.advanceTimersByTimeAsync(300_000 - HURRY_AT_MOST_MS - HURRY_COOLDOWN_MS);
    clearInterval(every29s);

    expect(poll).toHaveBeenCalledTimes(40);
  });

  it("drops the transaction caches once per tick, before any poll reads", async () => {
    const first = vi.fn();
    register(first);
    register(vi.fn());

    signal({});
    await vi.advanceTimersByTimeAsync(2 * HURRY_EVERY_MS);

    expect(invalidateTransactionCache).toHaveBeenCalledTimes(2);
    expect(invalidateTransactionCache.mock.invocationCallOrder[0]).toBeLessThan(
      first.mock.invocationCallOrder[0]!
    );
  });

  it("runs nothing while the page is hidden", async () => {
    let hidden = true;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    const poll = vi.fn();
    register(poll);

    try {
      signal({});
      await vi.advanceTimersByTimeAsync(2 * HURRY_EVERY_MS);
      expect(poll).not.toHaveBeenCalled();
      expect(invalidateTransactionCache).not.toHaveBeenCalled();

      hidden = false;
      await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
      expect(poll).toHaveBeenCalledTimes(1);
    } finally {
      delete (document as { hidden?: boolean }).hidden;
    }
  });

  it("keeps ticking, and runs the other polls, when one throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = vi.fn(() => {
      throw new Error("a bug in one table");
    });
    const healthy = vi.fn();
    register(failing);
    register(healthy);

    signal({});
    await vi.advanceTimersByTimeAsync(3 * HURRY_EVERY_MS);

    expect(failing).toHaveBeenCalledTimes(3);
    expect(healthy).toHaveBeenCalledTimes(3);
  });

  it("listens on the bus once however many polls register, and lets go with the last", async () => {
    const listening = signalBus.handlerCount;
    register(vi.fn());
    register(vi.fn());
    expect(signalBus.handlerCount).toBe(listening + 1);

    unregister.pop()!();
    expect(signalBus.handlerCount).toBe(listening + 1);
    unregister.pop()!();
    expect(signalBus.handlerCount).toBe(listening);
  });

  it("stops running a poll once it leaves, and stops ticking when none are left", async () => {
    const poll = vi.fn();
    register(poll);

    signal({});
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);
    unregister.pop()!();
    await vi.advanceTimersByTimeAsync(HURRY_EVERY_MS);

    expect(poll).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
