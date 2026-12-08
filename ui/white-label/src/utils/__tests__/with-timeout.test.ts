import { describe, it, expect, vi, afterEach } from "vitest";
import { withTimeout } from "../with-timeout";

afterEach(() => {
  vi.useRealTimers();
});

describe("withTimeout", () => {
  it("resolves with the value when the promise settles before the bound", async () => {
    await expect(withTimeout(Promise.resolve(42), 1000, "op")).resolves.toBe(42);
  });

  it("rejects with a labelled timeout error when the promise hangs past the bound", async () => {
    vi.useFakeTimers();
    const hang = new Promise<never>(() => {}); // never settles
    const raced = withTimeout(hang, 5000, "retry_network_setup");
    const assertion = expect(raced).rejects.toThrow("retry_network_setup timed out");
    await vi.advanceTimersByTimeAsync(5000);
    await assertion;
  });

  it("propagates the promise's own rejection instead of masking it", async () => {
    await expect(withTimeout(Promise.reject(new Error("boom")), 1000, "op")).rejects.toThrow(
      "boom"
    );
  });

  it("clears the timer once the promise settles (a fast answer leaks no pending timeout)", async () => {
    vi.useFakeTimers();
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");
    await withTimeout(Promise.resolve("ok"), 1000, "op");
    expect(clearSpy).toHaveBeenCalled();
    clearSpy.mockRestore();
  });
});
