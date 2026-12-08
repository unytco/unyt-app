import { describe, it, expect, vi, beforeEach } from "vitest";

const getCurrentGlobalDefinition = vi.fn();

vi.mock("../../components/global-definition-service", () => ({
  globalDefinitionService: {
    getCurrentGlobalDefinition: (local?: boolean) => getCurrentGlobalDefinition(local),
  },
}));

const { connectionService } = await import("../connection-service");

/**
 * `checkLocalGlobalDefinition` is the read the progenitor's setup decision hangs on, and
 * its whole value is that it answers in three states rather than two. The DNA signals
 * "no definition in effect" by THROWING, and a call also throws when it never ran (no
 * alliance cell on a freshly created network, a dropped socket) — so collapsing throws
 * into "absent" would report an unanswered read as "you have not created it" and flash
 * the setup wizard at a progenitor whose definition is sitting on their own chain.
 */
describe("connectionService.checkLocalGlobalDefinition", () => {
  // Block body, NOT a concise arrow: mockReset() returns the mock, and a function
  // returned from beforeEach is taken as a teardown hook — vitest would then CALL the
  // mock after each test, firing the rejecting implementation with nothing awaiting it.
  beforeEach(() => {
    getCurrentGlobalDefinition.mockReset();
  });

  /** Reject lazily, at call time. `mockRejectedValue` builds the rejected promise up
   * front, and any run that doesn't consume it surfaces as an unhandled rejection. */
  const rejectWith = (err: Error) =>
    getCurrentGlobalDefinition.mockImplementation(() => Promise.reject(err));

  it("reads from this agent's own store — never the network", async () => {
    getCurrentGlobalDefinition.mockResolvedValue({ id: "gd" });
    await connectionService.checkLocalGlobalDefinition();
    // `true` is the Local GetStrategy. A network fallback here would reintroduce the
    // ambiguity the tri-state exists to remove.
    expect(getCurrentGlobalDefinition).toHaveBeenCalledTimes(1);
    expect(getCurrentGlobalDefinition).toHaveBeenCalledWith(true);
  });

  it("returns the definition when it is in this agent's store", async () => {
    getCurrentGlobalDefinition.mockResolvedValue({ id: "gd" });
    expect(await connectionService.checkLocalGlobalDefinition()).toEqual({ id: "gd" });
  });

  it("returns null on the DNA's absence contract — a definitive 'not created'", async () => {
    rejectWith(new Error("No Global Definition found for current timestamp"));
    expect(await connectionService.checkLocalGlobalDefinition()).toBeNull();
  });

  it("returns null when the extern resolves empty", async () => {
    getCurrentGlobalDefinition.mockResolvedValue(null);
    expect(await connectionService.checkLocalGlobalDefinition()).toBeNull();
  });

  it("returns undefined when the read could not answer — NOT null", async () => {
    // The regression this pins: a cell that isn't up yet, or a dead socket, must not be
    // read as "this agent has no definition". Only the DNA's own absence wording may be.
    for (const err of [
      new Error("Cell not found for this app"),
      new Error("zome call timeout"),
      new Error("websocket closed"),
    ]) {
      rejectWith(err);
      expect(await connectionService.checkLocalGlobalDefinition()).toBeUndefined();
    }
  });

  it("returns undefined for a too-early install — the cell never opened", async () => {
    // A failed `init` (no successor definition in effect yet) makes EVERY call on the cell
    // reject, so this read never ran: unanswerable, not absent. The DNA nests the plain
    // absence wording INSIDE that error, so a classifier that tests absence first reads it
    // as "you have not created it" and offers setup on a network that already has one.
    rejectWith(
      new Error(
        "Could not resolve a successor GlobalDefinition at init; No Global Definition found " +
          "for current timestamp; a too-early install retries once one is in effect"
      )
    );
    expect(await connectionService.checkLocalGlobalDefinition()).toBeUndefined();
  });
});
