import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * `validRecord` feeds `secondCompleteFn` in the transactions signal store, which promotes a
 * row to `Complete` and so decides whether the action table renders it. The pipeline reads
 * the answer in exactly two steps: `instanceof Error` first, then truthiness. Both are
 * pinned here, because the extern answers with a `Record` rather than the boolean the call
 * site once claimed, and converting that to a boolean may not move any row.
 */

const { enqueueZomeCallMock } = vi.hoisted(() => ({ enqueueZomeCallMock: vi.fn() }));

vi.mock("../connection-service", () => ({
  connectionService: { enqueueZomeCall: enqueueZomeCallMock },
}));

import { statusService, toAgentPresence } from "../agent-status-service";

/** What `hdk_must_get_valid_record` resolves with: a whole record, never a verdict. */
const A_RECORD = {
  signed_action: { hashed: { hash: new Uint8Array([1, 2, 3]), content: {} } },
  entry: { Present: { entry_type: "App", entry: new Uint8Array([4, 5]) } },
};

const AN_ACTION_HASH = new Uint8Array([0x84, 0x29, 0x24, 1, 2, 3]);

beforeEach(() => {
  enqueueZomeCallMock.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("validRecord: what it asks the DNA", () => {
  it("passes the action hash straight through to hdk_must_get_valid_record", async () => {
    enqueueZomeCallMock.mockResolvedValue(A_RECORD);

    await statusService.validRecord(AN_ACTION_HASH);

    expect(enqueueZomeCallMock).toHaveBeenCalledTimes(1);
    expect(enqueueZomeCallMock).toHaveBeenCalledWith({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "hdk_must_get_valid_record",
      payload: AN_ACTION_HASH,
    });
  });
});

describe("validRecord: the two steps the completeness pipeline reads", () => {
  it("reports a resolved record as a completed check that says yes", async () => {
    enqueueZomeCallMock.mockResolvedValue(A_RECORD);

    const result = await statusService.validRecord(AN_ACTION_HASH);

    expect(result).not.toBeInstanceOf(Error);
    expect(result).toBe(true);
  });

  /** A missing or invalid record makes the extern error, which is the only "no" it has. */
  it("reports a rejected call as a check that did not complete", async () => {
    enqueueZomeCallMock.mockRejectedValue(new Error("record not found"));

    const result = await statusService.validRecord(AN_ACTION_HASH);

    expect(result).toBeInstanceOf(Error);
  });

  it("wraps a rejection that was never an Error", async () => {
    enqueueZomeCallMock.mockRejectedValue("conductor went away");

    const result = await statusService.validRecord(AN_ACTION_HASH);

    expect(result).toBeInstanceOf(Error);
    expect((result as Error).message).toContain("conductor went away");
  });
});

/**
 * The guarantee that lets the boolean conversion ship: for every value the zome call can
 * produce, the answer keeps the truthiness the raw record had. `secondCompleteFn` promotes
 * a row to `Complete` on that truthiness, so no row changes what it renders. Only the
 * truthiness is pinned here; nothing in this file reaches the store that reads it.
 */
describe("validRecord: the conversion keeps every answer's truthiness", () => {
  const resolutions: [string, unknown][] = [
    ["a record", A_RECORD],
    ["an empty object", {}],
    ["null", null],
    ["undefined", undefined],
    ["an empty string", ""],
    ["zero", 0],
    ["false", false],
  ];

  it.each(resolutions)("keeps the truthiness of %s", async (_name, resolved) => {
    enqueueZomeCallMock.mockResolvedValue(resolved);

    const result = await statusService.validRecord(AN_ACTION_HASH);

    expect(result).not.toBeInstanceOf(Error);
    expect(result).toBe(!!resolved);
  });
});

describe("toAgentPresence", () => {
  it("reads a completed check either way, and anything else as unknown", () => {
    expect(toAgentPresence(true)).toBe("present");
    expect(toAgentPresence(false)).toBe("absent");
    expect(toAgentPresence(new Error("conductor is not up yet"))).toBe("unknown");
  });
});
