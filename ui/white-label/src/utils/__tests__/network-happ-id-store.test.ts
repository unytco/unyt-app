import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  storeNetworkHappId,
  getStoredNetworkHappId,
  clearNetworkHappId,
} from "../network-happ-id-store";

describe("network-happ-id-store", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("returns undefined for an app id that was never recorded", () => {
    expect(getStoredNetworkHappId("app-unknown")).toBeUndefined();
  });

  it("round trips a happId keyed by installedAppId", () => {
    storeNetworkHappId("app-1", "acme-net");
    expect(getStoredNetworkHappId("app-1")).toBe("acme-net");
  });

  it("keeps entries for different installed apps distinct", () => {
    storeNetworkHappId("app-1", "acme-net");
    storeNetworkHappId("app-2", "beta-net");

    expect(getStoredNetworkHappId("app-1")).toBe("acme-net");
    expect(getStoredNetworkHappId("app-2")).toBe("beta-net");
  });

  it("overwrites a previously stored happId for the same app id", () => {
    storeNetworkHappId("app-1", "old-net");
    storeNetworkHappId("app-1", "new-net");

    expect(getStoredNetworkHappId("app-1")).toBe("new-net");
  });

  it("clearNetworkHappId removes only the named app id's entry", () => {
    storeNetworkHappId("app-1", "acme-net");
    storeNetworkHappId("app-2", "beta-net");

    clearNetworkHappId("app-1");

    expect(getStoredNetworkHappId("app-1")).toBeUndefined();
    expect(getStoredNetworkHappId("app-2")).toBe("beta-net");
  });

  it("clearNetworkHappId on an app id with no entry is a no-op", () => {
    expect(() => clearNetworkHappId("app-never-stored")).not.toThrow();
  });

  it("a write that throws (quota exceeded, private browsing) degrades to a warning, not a crash", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const setItemSpy = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });

    expect(() => storeNetworkHappId("app-1", "acme-net")).not.toThrow();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("Could not record app-1's happId"),
      expect.any(Error)
    );

    setItemSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it("a read that throws degrades to undefined, with a warning", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const getItemSpy = vi.spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new Error("storage disabled");
    });

    expect(getStoredNetworkHappId("app-1")).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("Could not read app-1's happId"),
      expect.any(Error)
    );

    getItemSpy.mockRestore();
    warnSpy.mockRestore();
  });
});
