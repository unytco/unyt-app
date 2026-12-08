import { describe, it, expect, vi } from "vitest";
import { maybeArg } from "../optional-arg";

describe("maybeArg", () => {
  it("spreads to a single-element tuple when given a value", () => {
    expect(maybeArg("acme-net")).toEqual(["acme-net"]);
    expect(maybeArg(0)).toEqual([0]);
    expect(maybeArg(false)).toEqual([false]);
  });

  it("spreads to an empty tuple when given undefined", () => {
    expect(maybeArg(undefined)).toEqual([]);
  });

  it("omits the argument entirely at a call site, rather than passing an explicit undefined", () => {
    const fn = vi.fn();
    function callSite(a: string, b?: string) {
      fn(a, ...maybeArg(b));
    }

    callSite("x");
    expect(fn).toHaveBeenCalledWith("x");

    callSite("x", "y");
    expect(fn).toHaveBeenCalledWith("x", "y");
  });
});
