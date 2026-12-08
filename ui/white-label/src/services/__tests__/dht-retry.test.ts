import { describe, it, expect, vi } from "vitest";
import { isDHTPropagationError, retryOnDHTPropagation } from "../dht-retry";
import { extractErrorMessage } from "../../utils/formatters";
import { getCopy } from "../../copy/copy";
import { chcHeadMoved, headMoved } from "../../__test-utils__/holochain-errors";

describe("isDHTPropagationError", () => {
  it("matches a transient DHT message on an Error instance", () => {
    expect(isDHTPropagationError(new Error("Link does not exist"))).toBe(true);
    expect(
      isDHTPropagationError(new Error("the commit could not be completed but may be retried"))
    ).toBe(true);
    expect(isDHTPropagationError(new Error("Mandatory record is missing from the DHT"))).toBe(true);
  });

  it("matches a transient DHT message thrown as a bare string", () => {
    // Holochain/Tauri errors are not always Error instances — a bare string
    // carrying the same text must still be recognised as retryable.
    expect(isDHTPropagationError("Link does not exist")).toBe(true);
  });

  it("matches a transient DHT message on a plain object with a message field", () => {
    expect(isDHTPropagationError({ message: "Mandatory record is missing" })).toBe(true);
  });

  it("does not match unrelated errors regardless of shape", () => {
    expect(isDHTPropagationError(new Error("permission denied"))).toBe(false);
    expect(isDHTPropagationError("permission denied")).toBe(false);
    expect(isDHTPropagationError({ message: "permission denied" })).toBe(false);
    expect(isDHTPropagationError({ code: 500 })).toBe(false);
    expect(isDHTPropagationError(null)).toBe(false);
    expect(isDHTPropagationError(undefined)).toBe(false);
    expect(isDHTPropagationError(42)).toBe(false);
  });
});

/**
 * A head-moved is the one write failure that has to land on opposite sides of these two
 * classifiers: the user is told about it, and the client never reissues it. The head
 * moved because another write went in first, and from here there is no telling whether
 * that write was an earlier attempt at this same action.
 */
describe("a source chain head-moved is classified for the message, never for a retry", () => {
  it("reaches the user as the head-moved message", () => {
    const [headline] = extractErrorMessage(headMoved()) as [string, string];

    expect(headline).toBe(getCopy("source-chain-head-moved"));
  });

  it("is not a retryable DHT propagation error", () => {
    expect(isDHTPropagationError(headMoved())).toBe(false);
  });

  /** The near miss the narrower matcher exists for: loosening either classifier to
   * "head has moved" would make this one retryable too, and it needs the chain resynced
   * with the chain head coordinator rather than another attempt. */
  it("does not make a CHC head moved retryable either", async () => {
    expect(isDHTPropagationError(chcHeadMoved())).toBe(false);

    const action = vi.fn(async () => {
      throw chcHeadMoved();
    });
    await expect(retryOnDHTPropagation(action, "transfer out")).rejects.toThrow(/CHC/);
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("runs the action once and rethrows, rather than reissuing the write", async () => {
    const action = vi.fn(async () => {
      throw headMoved();
    });

    await expect(retryOnDHTPropagation(action, "transfer out")).rejects.toThrow(
      /source chain head has moved/
    );
    expect(action).toHaveBeenCalledTimes(1);
  });
});
