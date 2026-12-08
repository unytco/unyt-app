import { describe, it, expect } from "vitest";
import { describeThrown, extractErrorMessage, toUserError } from "../formatters";

/**
 * `Error.message` and `Error.stack` are non-enumerable, so `JSON.stringify(new
 * Error("anything"))` is exactly "{}". Every detail line and every copied error
 * report went through that. These pin the replacement.
 */

/** One message per branch family of extractErrorMessage, keyed by the branch it lands in. */
const BRANCHES: Record<string, string> = {
  "accepting tx": "Error while accepting tx: something gave way",
  "no executors": "No executors available for fee collection",
  "mandatory record": "A mandatory record is missing, DHT hash: uhCkk_x",
  "commit not completed":
    "Source chain error: The commit could not be completed but may be retried",
  "accepting file": "Error accepting transaction: file: whatever.rs",
  "request timed out": "Request timed out after 60s",
  "no global definition": "No global definition found",
  "cannot transfer from credit": "Cannot transfer from credit balance",
  "zome call timeout": "Zome call timeout: get_ledger",
  "zome call stalled": "Zome call stalled in queue: create_commitment",
  "already executed": "RAVE smart_agreement is already executed",
  "rhai variable not found":
    'Rhai Engine Execution Error: ErrorVariableNotFound(\\"receiver\\", 11:3)',
  "rhai runtime": 'Rhai Engine Execution Error: ErrorRuntime(\\"Invoice not paid\\", 78:5)',
  "rhai other": "Rhai Engine Execution Error: something else }",
  "rave input": "Validation failed while committing: RAVE input RAVEInput",
  "invalid source": "Validation failed while committing: invalid source",
  "already accepted": "This one was already accepted",
  deserialize: "Deserialize(bad bytes)",
  guest: 'Guest(\\"the guest said no\\")',
  wasm: "WasmError { file: x.rs }",
  host: 'Host(\\"the host said no\\")',
  unmatched: "a message that matches no branch at all",
};

describe("extractErrorMessage details", () => {
  it("carries the thrown message rather than an empty object", () => {
    const [message, details] = extractErrorMessage(new Error("boom")) as [string, string];
    expect(details).toContain("boom");
    expect(details).not.toBe("{}");
    expect(message).toBe("boom");
  });

  it.each(Object.entries(BRANCHES))("branch %s reports what was thrown", (_branch, thrown) => {
    const result = extractErrorMessage(new Error(thrown)) as [string, string];
    expect(result).not.toBe(false);
    const [message, details] = result;
    expect(message).toBeTruthy();
    expect(details).not.toBe("{}");
    expect(details).toContain(thrown);
  });

  // The credit-limit branch is the one that never called JSON.stringify: it returns
  // copy in both slots. This pins that the copy keys exist, not the serializer.
  it("the one branch with its own copy for both slots still says something", () => {
    const [message, details] = extractErrorMessage(new Error("Amount exceeds credit limit")) as [
      string,
      string,
    ];
    expect(message).toBeTruthy();
    expect(details).toBeTruthy();
    expect(details).not.toBe("{}");
  });

  it("refuses anything that is not an Error", () => {
    expect(extractErrorMessage("a bare string")).toBe(false);
    expect(extractErrorMessage(undefined)).toBe(false);
  });

  it("toUserError falls back without losing the value", () => {
    const [message, details] = toUserError("a bare string");
    expect(message).toBeTruthy();
    expect(details).toContain("a bare string");
  });
});

describe("describeThrown", () => {
  it("captures name, message and stack", () => {
    const described = describeThrown(new TypeError("wrong shape"));
    expect(described).toContain("TypeError");
    expect(described).toContain("wrong shape");
    expect(described).toMatch(/\n/);
  });

  it("captures the properties hung on an error", () => {
    const error = Object.assign(new Error("zome failed"), { fn_name: "create_accept", code: 7 });
    const described = describeThrown(error);
    expect(described).toContain("zome failed");
    expect(described).toContain("create_accept");
    expect(described).toContain("7");
  });

  it("does not repeat the name and message of the client library's error", () => {
    // @holochain/client's HolochainError assigns name and message in its
    // constructor, so unlike a plain Error they are OWN ENUMERABLE properties.
    class HolochainError extends Error {
      constructor(name: string, message: string) {
        super();
        this.name = name;
        this.message = message;
      }
    }
    const described = describeThrown(
      new HolochainError("internal_error", "Source chain error: no capability")
    );

    expect(described).toContain("internal_error: Source chain error: no capability");
    expect(described).not.toContain('"message"');
    expect(described).not.toContain('"name"');
  });

  it("reads a plain object thrown across the Tauri boundary", () => {
    expect(describeThrown({ name: "internal_error", message: "Source chain error" })).toBe(
      "internal_error: Source chain error"
    );
    expect(describeThrown({ code: 42 })).toBe('{"code":42}');
  });

  it("says nothing when there is nothing to say", () => {
    expect(describeThrown(null)).toBe("");
    expect(describeThrown(undefined)).toBe("");
    expect(describeThrown({})).toBe("");
  });

  it("renders primitives as themselves", () => {
    expect(describeThrown("plain string")).toBe("plain string");
    expect(describeThrown(404)).toBe("404");
  });

  it("does not throw on a value JSON cannot serialize", () => {
    const cyclic: Record<string, unknown> = { detail: "loop" };
    cyclic["self"] = cyclic;
    expect(describeThrown(cyclic)).toContain("loop");
    expect(describeThrown({ big: 10n })).toContain("10");
  });
});
