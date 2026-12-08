import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The unit registry is cached on the device so the app can paint units before the network
 * answers. One device joins several value networks on one app version, so a cache keyed by
 * version alone is one entry every network overwrites, and the next network to read it shows
 * the previous one's units. Keying it by network and version together is what lets a failed
 * fetch hold the registry on screen instead of emptying it.
 *
 * Seam: the real `UnytStore` and the real `globalUnits` signal, with the zome call and the
 * accessor that names the open value network mocked.
 */

vi.mock("../../../components/global-definition-service", () => ({
  globalDefinitionService: {
    getGlobalUnitsDetails: vi.fn(),
    getLatestConversionSheet: vi.fn(async () => null),
  },
}));

vi.mock("../../current-value-network", () => ({
  valueNetworkNow: vi.fn(),
}));

import { UnytStore } from "../store";
import { globalDefinitionService } from "../../../components/global-definition-service";
import { valueNetworkNow } from "../../current-value-network";
import { connectionService } from "../../connection-service";
import { effect } from "../../helper";
import type { UnitDetail } from "../../../../types/lane";

const getGlobalUnitsDetails = vi.mocked(globalDefinitionService.getGlobalUnitsDetails);
const openValueNetwork = vi.mocked(valueNetworkNow);

const NETWORK_A = "uhC0kAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const NETWORK_B = "uhC0kBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

const unit = (index: number, symbol: string) => ({ index, unit_symbol: symbol }) as never;

let store: UnytStore;
let stopWatching: (() => void) | null = null;

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(1);
}

function watchUnits(): void {
  stopWatching = effect(() => {
    store.globalUnits.get();
  });
}

function unitsShown(): unknown {
  const result = store.globalUnits.get();
  return result?.status === "completed" ? result.value : undefined;
}

/** A fresh store, as a relaunch or a switch into another network gets. */
function relaunch(): void {
  stopWatching?.();
  stopWatching = null;
  store = new UnytStore({} as never);
  connectionService.unytStore = store;
  store.boot.set({ ...store.boot.get(), appReady: true });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  localStorage.clear();
  openValueNetwork.mockReturnValue(NETWORK_A);
  relaunch();
});

afterEach(() => {
  stopWatching?.();
  stopWatching = null;
  connectionService.unytStore = undefined;
  localStorage.clear();
  vi.useRealTimers();
});

describe("the cached unit registry", () => {
  it("does not show one value network the units cached by another", async () => {
    const inA = [unit(0, "HF")];
    getGlobalUnitsDetails.mockResolvedValue(inA as never);
    watchUnits();
    await settle();
    expect(unitsShown()).toEqual(inA);

    // Joining a second network, whose own fetch has not answered yet.
    openValueNetwork.mockReturnValue(NETWORK_B);
    getGlobalUnitsDetails.mockImplementation(() => new Promise(() => {}));
    relaunch();
    watchUnits();
    await settle();

    expect(unitsShown()).toEqual([]);
  });

  it("keeps each value network's units under its own key", async () => {
    getGlobalUnitsDetails.mockResolvedValue([unit(0, "HF")] as never);
    watchUnits();
    await settle();

    openValueNetwork.mockReturnValue(NETWORK_B);
    getGlobalUnitsDetails.mockResolvedValue([unit(0, "ZF"), unit(1, "SEEDS")] as never);
    relaunch();
    watchUnits();
    await settle();

    const cached = Object.keys(localStorage).filter(k => k.startsWith("unit_registry_"));
    expect(cached).toHaveLength(2);
  });

  it("names both the network and the app version in the key", async () => {
    getGlobalUnitsDetails.mockResolvedValue([unit(0, "HF")] as never);
    watchUnits();
    await settle();

    // `__APP_VERSION__` is baked in at build, so the version segment is pinned by shape
    // rather than by value: what matters is that the key carries an axis beyond the
    // network, because one network is read by successive app versions whose cached
    // `UnitDetail` shape can differ.
    const keys = Object.keys(localStorage);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(new RegExp(`^unit_registry_${NETWORK_A}_.+$`));
  });

  it("shows the units cached for this network without waiting for the fetch", async () => {
    const inA = [unit(0, "HF")];
    getGlobalUnitsDetails.mockResolvedValue(inA as never);
    watchUnits();
    await settle();

    getGlobalUnitsDetails.mockImplementation(() => new Promise(() => {}));
    relaunch();
    watchUnits();
    await settle();

    expect(unitsShown()).toEqual(inA);
  });

  it("files units under the network that was open when they were asked for", async () => {
    let answerA: (units: UnitDetail[]) => void = () => {};
    getGlobalUnitsDetails.mockImplementation(
      () =>
        new Promise(resolve => {
          answerA = resolve;
        })
    );
    watchUnits();
    await settle();

    // The user switches while network A's fetch is still out.
    openValueNetwork.mockReturnValue(NETWORK_B);
    answerA([unit(0, "HF-FROM-A")]);
    await settle();

    const underB = Object.keys(localStorage).find(k => k.startsWith(`unit_registry_${NETWORK_B}`));
    expect(underB).toBeUndefined();
    const underA = Object.keys(localStorage).find(k => k.startsWith(`unit_registry_${NETWORK_A}`));
    expect(underA).toBeDefined();
    expect(localStorage.getItem(underA!)).toContain("HF-FROM-A");
  });

  it("drops a cache left by an earlier app version", async () => {
    localStorage.setItem(
      `unit_registry_${NETWORK_A}_0.0.0-ancient`,
      JSON.stringify([unit(0, "OLD")])
    );
    getGlobalUnitsDetails.mockImplementation(() => new Promise(() => {}));

    watchUnits();
    await settle();

    expect(unitsShown()).toEqual([]);
    expect(Object.keys(localStorage)).toEqual([]);
  });

  it("shows the units it fetched even when they cannot be cached", async () => {
    const fetched = [unit(0, "HF")];
    getGlobalUnitsDetails.mockResolvedValue(fetched as never);
    const setItem = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });

    watchUnits();
    await settle();
    setItem.mockRestore();

    expect(unitsShown()).toEqual(fetched);
  });

  it("shows no units rather than failing when the cache cannot be read", async () => {
    getGlobalUnitsDetails.mockImplementation(() => new Promise(() => {}));
    const getItem = vi.spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new Error("storage is not available");
    });

    watchUnits();
    await settle();
    getItem.mockRestore();

    expect(unitsShown()).toEqual([]);
  });

  it("ignores a cached entry that is not a list of units", async () => {
    openValueNetwork.mockReturnValue(NETWORK_A);
    getGlobalUnitsDetails.mockResolvedValue([unit(0, "HF")] as never);
    watchUnits();
    await settle();
    const key = Object.keys(localStorage).find(k => k.startsWith("unit_registry_"))!;

    localStorage.setItem(key, JSON.stringify({ not: "a list" }));
    getGlobalUnitsDetails.mockImplementation(() => new Promise(() => {}));
    relaunch();
    watchUnits();
    await settle();

    expect(unitsShown()).toEqual([]);
  });

  it("discards an entry cached before the key named a network", async () => {
    localStorage.setItem("local_units_0.0.0", JSON.stringify([unit(0, "FROM-SOME-NETWORK")]));
    getGlobalUnitsDetails.mockImplementation(() => new Promise(() => {}));

    watchUnits();
    await settle();

    expect(unitsShown()).toEqual([]);
    expect(Object.keys(localStorage).filter(k => k.startsWith("local_units_"))).toEqual([]);
  });

  it("reads no cache while the device has not said which network is open", async () => {
    getGlobalUnitsDetails.mockResolvedValue([unit(0, "HF")] as never);
    watchUnits();
    await settle();

    openValueNetwork.mockReturnValue(undefined);
    getGlobalUnitsDetails.mockImplementation(() => new Promise(() => {}));
    relaunch();
    watchUnits();
    await settle();

    expect(unitsShown()).toEqual([]);
  });

  it("writes no cache while the device has not said which network is open", async () => {
    openValueNetwork.mockReturnValue(undefined);
    getGlobalUnitsDetails.mockResolvedValue([unit(0, "HF")] as never);

    watchUnits();
    await settle();

    // Any key at all: a cache written under a network the device cannot name is the bug.
    expect(Object.keys(localStorage)).toEqual([]);
  });
});

describe("the unit registry on screen", () => {
  it("survives a fetch that fails after the units were shown", async () => {
    const shown = [unit(0, "HF"), unit(1, "SEEDS")];
    getGlobalUnitsDetails.mockResolvedValueOnce(shown as never);
    watchUnits();
    await settle();
    expect(unitsShown()).toEqual(shown);

    getGlobalUnitsDetails.mockRejectedValueOnce(new Error("conductor unreachable"));
    await store.globalUnits.refresh();
    await settle();

    expect(getGlobalUnitsDetails).toHaveBeenCalledTimes(2);
    expect(unitsShown()).toEqual(shown);
  });

  it("survives a refresh that runs before the app is ready", async () => {
    const shown = [unit(0, "HF")];
    getGlobalUnitsDetails.mockResolvedValueOnce(shown as never);
    watchUnits();
    await settle();
    expect(unitsShown()).toEqual(shown);

    store.boot.set({ ...store.boot.get(), appReady: false });
    await store.globalUnits.refresh();
    await settle();

    expect(getGlobalUnitsDetails).toHaveBeenCalledTimes(1);
    expect(unitsShown()).toEqual(shown);
  });

  it("shows a unit the network has added since", async () => {
    getGlobalUnitsDetails.mockResolvedValueOnce([unit(0, "HF")] as never);
    watchUnits();
    await settle();

    const grown = [unit(0, "HF"), unit(1, "SEEDS")];
    getGlobalUnitsDetails.mockResolvedValueOnce(grown as never);
    await store.globalUnits.refresh();
    await settle();

    expect(unitsShown()).toEqual(grown);
  });

  it("shows a unit the network has redefined in place", async () => {
    getGlobalUnitsDetails.mockResolvedValueOnce([unit(0, "HF")] as never);
    watchUnits();
    await settle();

    const renamed = [unit(0, "HOLOFUEL")];
    getGlobalUnitsDetails.mockResolvedValueOnce(renamed as never);
    await store.globalUnits.refresh();
    await settle();

    expect(unitsShown()).toEqual(renamed);
  });
});
