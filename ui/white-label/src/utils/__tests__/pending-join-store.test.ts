import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  recordPendingJoin,
  clearPendingJoin,
  readPendingJoin,
  readResumableJoin,
} from "../pending-join-store";
import { encodeNetworkJoiningInfo } from "../network-joining-info";

const STORAGE_KEY = "unyt-pending-join";

function readRaw(): unknown {
  const raw = localStorage.getItem(STORAGE_KEY);
  return raw ? JSON.parse(raw) : null;
}

describe("pending-join-store", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("records nothing until recordPendingJoin is called", () => {
    expect(readRaw()).toBeNull();
  });

  it("round trips the agent-key-to-network association", () => {
    recordPendingJoin({
      agentKey: "uhCAk_agent",
      joiningServiceUrl: "https://join.example",
      happId: "acme-net",
    });

    expect(readRaw()).toEqual({
      agentKey: "uhCAk_agent",
      joiningServiceUrl: "https://join.example",
      happId: "acme-net",
    });
  });

  it("round trips with no happId (the static network)", () => {
    recordPendingJoin({ agentKey: "uhCAk_agent", joiningServiceUrl: "https://join.example" });

    expect(readRaw()).toEqual({
      agentKey: "uhCAk_agent",
      joiningServiceUrl: "https://join.example",
    });
  });

  it("a later record replaces an earlier one", () => {
    recordPendingJoin({ agentKey: "uhCAk_a", joiningServiceUrl: "https://a.example" });
    recordPendingJoin({ agentKey: "uhCAk_b", joiningServiceUrl: "https://b.example" });

    expect(readRaw()).toEqual({ agentKey: "uhCAk_b", joiningServiceUrl: "https://b.example" });
  });

  it("clearPendingJoin removes the record", () => {
    recordPendingJoin({ agentKey: "uhCAk_a", joiningServiceUrl: "https://a.example" });
    clearPendingJoin();

    expect(readRaw()).toBeNull();
  });

  it("a write that throws (quota exceeded, private browsing) degrades to a warning, not a crash", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const setItemSpy = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });

    expect(() =>
      recordPendingJoin({ agentKey: "uhCAk_a", joiningServiceUrl: "https://a.example" })
    ).not.toThrow();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("Could not record the pending join"),
      expect.any(Error)
    );

    setItemSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it("reads back everything a resumable join records", () => {
    const pending = {
      agentKey: "uhCAk_a",
      joiningServiceUrl: "https://a.example",
      happId: "acme-net",
      joiningCode: "CODE",
      email: "jo@example.com",
      migration: {
        package: { payload: {}, notary_signatures: [], close_action: "c" },
        fromDnaB64: "uhC0k_old",
        toDnaB64: "uhC0k_new",
      },
    };
    recordPendingJoin(pending);

    expect(readPendingJoin()).toEqual(pending);
  });

  it.each([
    "not json",
    JSON.stringify({ agentKey: "uhCAk_a" }),
    JSON.stringify({ agentKey: "uhCAk_a", joiningServiceUrl: "https://a.example", email: 7 }),
  ])("an unreadable record (%s) reads as none and is cleared", raw => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    localStorage.setItem(STORAGE_KEY, raw);

    expect(readPendingJoin()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    warnSpy.mockRestore();
  });
});

describe("readResumableJoin", () => {
  afterEach(() => vi.restoreAllMocks());

  const joiningCode = encodeNetworkJoiningInfo({
    originalDnaHash: new Uint8Array(39).fill(9),
    name: "test-net",
    networkSeed: "seed-x",
    properties: {},
  });
  const pending = { agentKey: "uhCAk_a", joiningServiceUrl: "https://a.example", joiningCode };

  it.each([
    ["a record whose network is not installed is resumed", pending, false, true, true],
    ["a record whose network is installed is cleared", pending, true, false, false],
    [
      "a record whose code does not decode is cleared",
      { ...pending, joiningCode: "x" },
      false,
      false,
      false,
    ],
    [
      "a record with no joining code is left for its writer",
      { agentKey: "uhCAk_a", joiningServiceUrl: "https://a.example", happId: "acme-net" },
      false,
      false,
      true,
    ],
  ])("%s", (_name, record, installed, resumed, kept) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    localStorage.clear();
    recordPendingJoin(record);

    const resumable = readResumableJoin(() => installed);

    expect(resumable?.decoded.name).toBe(resumed ? "test-net" : undefined);
    expect(readRaw() !== null).toBe(kept);
  });
});
