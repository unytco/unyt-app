import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * A value the app has shown is never replaced by an empty one because a later fetch
 * failed, and a value it has never read says so rather than reading as zero. `ledger`,
 * `creditLimit` and `latestConversionSheet` each hold one value, and a failure that
 * answers with `[]` reads to the signal store as "the answer is nothing": the balance
 * went to zero while Recent History, the one signal marked `persistant`, kept showing
 * the transaction that produced it.
 *
 * Seam: the real `UnytStore` and the real signals, with the zome-call services
 * mocked. `connectionService.unytStore` is the store under test because the
 * fetchers read `boot.appReady` back off it.
 */

vi.mock("../../../components/ledger-service", () => ({
  ledgerService: {
    getLedgerStatus: vi.fn(),
    getCreditLimit: vi.fn(),
  },
}));

vi.mock("../../../components/admin/lane-service", () => ({
  laneService: {
    getAllLanes: vi.fn(async () => []),
    clearCache: vi.fn(),
  },
}));

vi.mock("../../../components/global-definition-service", () => ({
  globalDefinitionService: {
    getLatestConversionSheet: vi.fn(),
    getGlobalUnitsDetails: vi.fn(async () => []),
  },
}));

import { UnytStore } from "../store";
import { laneService } from "../../../components/admin/lane-service";
import { ledgerService, type LedgerStatus } from "../../../components/ledger-service";
import { globalDefinitionService } from "../../../components/global-definition-service";
import { connectionService } from "../../connection-service";
import { effect } from "../../helper";

const getLedgerStatus = vi.mocked(ledgerService.getLedgerStatus);
const getCreditLimit = vi.mocked(ledgerService.getCreditLimit);
const getLatestConversionSheet = vi.mocked(globalDefinitionService.getLatestConversionSheet);
const getAllLanes = vi.mocked(laneService.getAllLanes);

function ledgerWith(amount: string): LedgerStatus {
  return {
    balance: { "0": amount },
    fees_owed: {},
    proposed_balance: null,
    isLoading: false,
    error: null,
  };
}

let store: UnytStore;
let stopWatching: (() => void) | null = null;

/** Drains the signal store's promise chains and its zero-delay deferrals. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await vi.advanceTimersByTimeAsync(1);
  }
}

/** Subscribes the way a rendering component does, so the watched fetch path runs. */
function watch(read: () => unknown): void {
  stopWatching = effect(() => {
    read();
  });
}

function valueOf(result: { status: string; value?: unknown } | undefined): unknown {
  return result?.status === "completed" ? result.value : undefined;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  store = new UnytStore({} as never);
  connectionService.unytStore = store;
  store.boot.set({ ...store.boot.get(), appReady: true });
});

afterEach(() => {
  stopWatching?.();
  stopWatching = null;
  connectionService.unytStore = undefined;
  vi.useRealTimers();
});

describe("ledger", () => {
  it("keeps the balance it has shown when a later fetch fails", async () => {
    const shown = ledgerWith("42");
    getLedgerStatus.mockResolvedValueOnce(shown);
    watch(() => store.ledger.get());
    await settle();
    expect(valueOf(store.ledger.get())).toEqual([shown]);

    getLedgerStatus.mockRejectedValueOnce(new Error("conductor unreachable"));
    await store.ledger.refresh();
    await settle();

    expect(getLedgerStatus).toHaveBeenCalledTimes(2);
    expect(valueOf(store.ledger.get())).toEqual([shown]);
  });

  it("keeps the balance it has shown when a failed refresh has no subscriber", async () => {
    const shown = ledgerWith("42");
    getLedgerStatus.mockResolvedValueOnce(shown);
    await store.ledger.refresh();
    await settle();
    expect(valueOf(store.ledger.get())).toEqual([shown]);

    getLedgerStatus.mockRejectedValueOnce(new Error("conductor unreachable"));
    await store.ledger.refresh();
    await settle();

    expect(getLedgerStatus).toHaveBeenCalledTimes(2);
    expect(valueOf(store.ledger.get())).toEqual([shown]);
  });

  it("keeps the balance it has shown when a refresh runs before the app is ready", async () => {
    const shown = ledgerWith("42");
    getLedgerStatus.mockResolvedValueOnce(shown);
    watch(() => store.ledger.get());
    await settle();
    expect(valueOf(store.ledger.get())).toEqual([shown]);

    store.boot.set({ ...store.boot.get(), appReady: false });
    await store.ledger.refresh();
    await settle();

    expect(getLedgerStatus).toHaveBeenCalledTimes(1);
    expect(valueOf(store.ledger.get())).toEqual([shown]);
  });

  it("shows the new balance when a later fetch succeeds", async () => {
    getLedgerStatus.mockResolvedValueOnce(ledgerWith("42"));
    watch(() => store.ledger.get());
    await settle();

    const moved = ledgerWith("58");
    getLedgerStatus.mockResolvedValueOnce(moved);
    await store.ledger.refresh();
    await settle();

    expect(valueOf(store.ledger.get())).toEqual([moved]);
  });

  it("stays unanswered rather than reading as zero when it has never fetched one", async () => {
    getLedgerStatus.mockRejectedValueOnce(new Error("conductor unreachable"));
    watch(() => store.ledger.get());
    await settle();

    expect(store.ledger.get()?.status).toBe("pending");
  });

  it("keeps retrying a balance it has never been able to read", async () => {
    getLedgerStatus.mockRejectedValue(new Error("conductor unreachable"));
    watch(() => store.ledger.get());
    await settle();
    expect(getLedgerStatus).toHaveBeenCalledTimes(1);

    // The delays widen to 15s, 30s and then 60s, and stay there rather than stopping.
    await vi.advanceTimersByTimeAsync(200_000);

    expect(getLedgerStatus.mock.calls.length).toBeGreaterThan(4);
  });

  it("keeps retrying after a teardown clears the current store", async () => {
    getLedgerStatus.mockRejectedValue(new Error("conductor unreachable"));
    watch(() => store.ledger.get());
    await settle();
    expect(getLedgerStatus).toHaveBeenCalledTimes(1);

    // `connectionService.teardown()` nulls this while a retry is pending.
    connectionService.unytStore = undefined;
    await vi.advanceTimersByTimeAsync(200_000);

    expect(getLedgerStatus.mock.calls.length).toBeGreaterThan(1);
  });

  it("reads the balance on its own once the app becomes ready", async () => {
    const shown = ledgerWith("42");
    getLedgerStatus.mockResolvedValue(shown);
    store.boot.set({ ...store.boot.get(), appReady: false });
    watch(() => store.ledger.get());
    await settle();
    expect(getLedgerStatus).not.toHaveBeenCalled();

    store.boot.set({ ...store.boot.get(), appReady: true });
    await vi.advanceTimersByTimeAsync(20_000);

    expect(valueOf(store.ledger.get())).toEqual([shown]);
  });

  it("reads a balance again once a fetch that answered nothing starts answering", async () => {
    getLedgerStatus.mockResolvedValueOnce(undefined as never);
    watch(() => store.ledger.get());
    await settle();
    expect(valueOf(store.ledger.get())).toBeUndefined();

    const shown = ledgerWith("42");
    getLedgerStatus.mockResolvedValue(shown);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(valueOf(store.ledger.get())).toEqual([shown]);
  });

  it("stops retrying once a balance is read", async () => {
    getLedgerStatus.mockRejectedValueOnce(new Error("conductor unreachable"));
    watch(() => store.ledger.get());
    await settle();
    expect(getLedgerStatus).toHaveBeenCalledTimes(1);

    getLedgerStatus.mockResolvedValue(ledgerWith("42"));
    await store.ledger.refresh();
    await settle();
    expect(getLedgerStatus).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(60_000);

    expect(getLedgerStatus).toHaveBeenCalledTimes(2);
  });

  it("holds one retry however many refreshes fail while it waits", async () => {
    getLedgerStatus.mockRejectedValue(new Error("conductor unreachable"));
    watch(() => store.ledger.get());
    await settle();

    await store.ledger.refresh();
    await store.ledger.refresh();
    await settle();
    expect(getLedgerStatus).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(600_000);

    // One chain widens to a call a minute, so ten minutes of it is eleven retries on top
    // of the three failures. A chain per failed refresh is three times that.
    expect(getLedgerStatus.mock.calls.length).toBeLessThan(20);
  });
});

describe("credit limit", () => {
  it("keeps the limit it has shown when a later fetch fails", async () => {
    const shown = { "0": "100" };
    getCreditLimit.mockResolvedValueOnce(shown);
    watch(() => store.creditLimit.get());
    await settle();
    expect(valueOf(store.creditLimit.get())).toEqual([shown]);

    getCreditLimit.mockRejectedValueOnce(new Error("conductor unreachable"));
    await store.creditLimit.refresh();
    await settle();

    expect(getCreditLimit).toHaveBeenCalledTimes(2);
    expect(valueOf(store.creditLimit.get())).toEqual([shown]);
  });

  it("shows the new limit when a later fetch succeeds", async () => {
    getCreditLimit.mockResolvedValueOnce({ "0": "100" });
    watch(() => store.creditLimit.get());
    await settle();

    const raised = { "0": "250" };
    getCreditLimit.mockResolvedValueOnce(raised);
    await store.creditLimit.refresh();
    await settle();

    expect(valueOf(store.creditLimit.get())).toEqual([raised]);
  });

  it("keeps the limit it has shown when a refresh runs before the app is ready", async () => {
    const shown = { "0": "100" };
    getCreditLimit.mockResolvedValueOnce(shown);
    watch(() => store.creditLimit.get());
    await settle();
    expect(valueOf(store.creditLimit.get())).toEqual([shown]);

    store.boot.set({ ...store.boot.get(), appReady: false });
    await store.creditLimit.refresh();
    await settle();

    expect(getCreditLimit).toHaveBeenCalledTimes(1);
    expect(valueOf(store.creditLimit.get())).toEqual([shown]);
  });
});

describe("latest conversion sheet", () => {
  it("keeps the sheet it has shown when a later read comes back empty", async () => {
    const shown = { entry: { reference_unit: "USD" } } as never;
    getLatestConversionSheet.mockResolvedValue(shown);
    watch(() => store.latestConversionSheet.get());
    await settle();
    expect(valueOf(store.latestConversionSheet.get())).toEqual([shown]);

    getLatestConversionSheet.mockResolvedValue(null);
    await store.latestConversionSheet.refresh();
    await settle();

    expect(getLatestConversionSheet).toHaveBeenCalledTimes(3);
    expect(valueOf(store.latestConversionSheet.get())).toEqual([shown]);
  });

  it("shows the new sheet when a later read returns one", async () => {
    getLatestConversionSheet.mockResolvedValue({ entry: { reference_unit: "USD" } } as never);
    watch(() => store.latestConversionSheet.get());
    await settle();

    const repriced = { entry: { reference_unit: "EUR" } } as never;
    getLatestConversionSheet.mockResolvedValue(repriced);
    await store.latestConversionSheet.refresh();
    await settle();

    expect(valueOf(store.latestConversionSheet.get())).toEqual([repriced]);
  });
});

describe("lanes", () => {
  const lane = (id: string) => ({ basic_properties: { id, name: id } }) as never;

  it("keeps the lanes it has shown when a later read fails", async () => {
    // The one signal here whose fetcher used to throw rather than answer with an
    // Error. `refresh()` turns a thrown fetch into `status: "error"`, and every
    // reader takes anything but `completed` as an empty list: the transfer
    // picker offers no lanes and every lane-scoped row loses its label. The
    // reconnect refetch runs this read seconds after a drop, when the conductor
    // is least likely to answer.
    getAllLanes.mockResolvedValue([lane("lane-1")]);
    watch(() => store.lanes.get());
    await settle();
    expect(valueOf(store.lanes.get())).toHaveLength(1);

    getAllLanes.mockRejectedValue(new Error("conductor gone"));
    await store.lanes.refresh();
    await settle();

    expect(store.lanes.get().status).toBe("completed");
    expect(valueOf(store.lanes.get())).toHaveLength(1);
  });
});
