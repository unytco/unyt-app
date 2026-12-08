import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";

const { isTauriMock, written, failNext } = vi.hoisted(() => ({
  isTauriMock: vi.fn(() => false),
  written: [] as [string, string][],
  failNext: { on: false },
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: isTauriMock }));
vi.mock("@tauri-apps/plugin-log", () => {
  const writer = (level: string) => async (message: string) => {
    if (failNext.on) {
      failNext.on = false;
      throw new Error("the log command is not allowed");
    }
    written.push([level, message]);
  };
  return {
    error: writer("error"),
    warn: writer("warn"),
    info: writer("info"),
    debug: writer("debug"),
  };
});

import { forwardConsoleToLog } from "../console-to-log";

const LEVELS = ["error", "warn", "info", "log", "debug"] as const;
const originals = Object.fromEntries(LEVELS.map(level => [level, console[level]]));
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

afterAll(() => Object.assign(console, originals));

it("forwards nothing outside Tauri", () => {
  forwardConsoleToLog();
  console.info("not in Tauri");

  expect(console.info).toBe(originals["info"]);
  expect(written).toEqual([]);
});

describe("inside Tauri", () => {
  const shown = Object.fromEntries(LEVELS.map(level => [level, vi.fn()]));

  beforeAll(() => {
    Object.assign(console, shown);
    isTauriMock.mockReturnValue(true);
    forwardConsoleToLog();
  });

  beforeEach(() => {
    written.length = 0;
    for (const spy of Object.values(shown)) spy.mockClear();
  });

  it("writes each console call at its level, and still shows it", async () => {
    console.error("failed:", new Error("boom"));
    console.warn("careful", 3);
    const outcome = { network: "unyt", error: new Error("late") };
    console.info("joined", outcome);
    console.log("noisy");
    console.debug("noisier");
    await flush();

    expect(written.map(([level]) => level)).toEqual(["error", "warn", "info", "debug", "debug"]);
    expect(written[0]![1]).toMatch(/^failed: Error: boom/);
    expect(written.slice(1).map(([, line]) => line)).toEqual([
      "careful 3",
      'joined {"network":"unyt","error":{"name":"Error","message":"late"}}',
      "noisy",
      "noisier",
    ]);
    expect(shown["info"]).toHaveBeenCalledWith("joined", outcome);
  });

  it("writes uncaught errors and unhandled rejections at error", async () => {
    window.dispatchEvent(new ErrorEvent("error", { error: new TypeError("x is undefined") }));
    window.dispatchEvent(
      Object.assign(new Event("unhandledrejection"), { reason: new Error("nobody waited") })
    );
    await flush();

    expect(written.map(([level]) => level)).toEqual(["error", "error"]);
    expect(written[0]![1]).toMatch(/^Uncaught TypeError: x is undefined/);
    expect(written[1]![1]).toMatch(/^Unhandled rejection Error: nobody waited/);
  });

  it("writes one call as one line of at most 4 KB, its control characters escaped", async () => {
    console.info("first\nsecond\r\tthird\u0007");
    console.info("a" + "é".repeat(3_000));
    await flush();

    expect(written[0]![1]).toBe("first\\nsecond\\r\\tthird\\u0007");
    const cut = written[1]![1];
    expect(new TextEncoder().encode(cut).length).toBe(4_095);
    expect(cut).toBe("a" + "é".repeat(2_047));
  });

  it("drops a line it cannot write, with no console line of its own", async () => {
    failNext.on = true;
    console.info("lost");
    await flush();

    expect(written).toEqual([]);
    expect(shown["info"]).toHaveBeenCalledTimes(1);
    expect(shown["error"]).not.toHaveBeenCalled();
    expect(shown["warn"]).not.toHaveBeenCalled();
  });
});
