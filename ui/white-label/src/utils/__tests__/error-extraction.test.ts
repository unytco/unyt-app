import { describe, it, expect, vi, afterEach } from "vitest";

/**
 * `extractErrorMessage` is the funnel every transaction path sends a caught error
 * through, so what it returns is what a person reads. These cover the families whose
 * message turns on whether the write may still have committed, and keep a zome error's
 * text out of the log.
 */

import { extractErrorMessage, isTimeoutError, mayHaveCommitted } from "../formatters";
import { copy, getCopy } from "../../copy/copy";
import type { Locale } from "../../copy/locale-store";
import { chcHeadMoved, headMoved } from "../../__test-utils__/holochain-errors";

describe("extractErrorMessage: source chain head moved", () => {
  it("replaces the raw conductor error with guidance a person can act on", () => {
    const extracted = extractErrorMessage(headMoved());

    expect(extracted).not.toBe(false);
    expect((extracted as [string, string])[0]).toBe(getCopy("source-chain-head-moved"));
  });

  it("keeps the conductor's own words out of the headline", () => {
    const [headline] = extractErrorMessage(headMoved()) as [string, string];

    expect(headline).not.toContain("Attempted to commit a bundle");
    expect(headline).not.toContain("ActionHash");
  });

  /**
   * The refused write itself committed nothing. An earlier attempt at the same action might
   * have: a call abandoned at the queue's 65s timeout, or one whose connection dropped under
   * it, can still be committing, and neither is reissued. So the copy gates any retry on
   * checking first, rather than instructing a blind one that could pay twice.
   */
  it("gates trying again on checking first, rather than instructing a blind retry", () => {
    const [headline] = extractErrorMessage(headMoved()) as [string, string];

    expect(headline).toContain("refused");
    expect(headline).toMatch(/check whether it went through/i);
    const check = headline.search(/check/i);
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(headline.search(/trying again/i));
  });

  /**
   * `extractErrorMessage` is shared by every write surface, not just the transaction
   * modals: `components/dev/code-template.ts`, `components/dev/agreement-view.ts`,
   * `components/admin/admin-page.ts` and `components/admin/lane-wizard` all route their
   * failures through it. A head-moved on any of those must not be described as a
   * transaction, so the one message it returns has to be true of a payment and of a
   * template save alike.
   */
  it("describes the refused write without naming a transaction", () => {
    const [headline] = extractErrorMessage(headMoved()) as [string, string];

    for (const surfaceSpecific of [/transaction/i, /payment/i, /\bpaid\b/i, /\bsent\b/i]) {
      expect(headline).not.toMatch(surfaceSpecific);
    }
  });
});

describe("extractErrorMessage: the reassurance stays scoped to a rejected write", () => {
  /**
   * A head-moved write was rejected, so nothing committed and a retry cannot double
   * up. Every error below may have committed, or may still commit, so none of them
   * may borrow that message.
   */
  const mustNotReassure: Array<[string, Error]> = [
    ["a CHC head moved, which needs a resync rather than a retry", chcHeadMoved()],
    ["a request that timed out", new Error("internal_error: Request timed out")],
    ["a zome call that stalled in the queue", new Error("Zome call stalled in queue: create_tx")],
    ["a dropped connection", new Error("Client is not connected")],
    ["a websocket that closed mid call", new Error("WebSocket closed before a response")],
  ];

  it.each(mustNotReassure)("%s does not get the head-moved message", (_label, error) => {
    const extracted = extractErrorMessage(error);
    const headline = extracted === false ? "" : extracted[0];

    expect(headline).not.toBe(getCopy("source-chain-head-moved"));
  });
});

describe("extractErrorMessage: a connection that dropped under the call", () => {
  /**
   * A write abandoned this way may already have been run by the conductor, so the
   * warning to check before trying again is the whole point of classifying it. Direct
   * mode rejects through Tauri's `invoke`, which throws bare strings and plain
   * `{ message }` objects as readily as `Error`s, and the shapes it throws are the
   * shapes the shipped desktop and Android app actually sees.
   */
  const droppedConnections: Array<[string, unknown]> = [
    ["an Error", new Error("Client is not connected")],
    ["a bare string", "Client is not connected"],
    ["a plain object carrying a message", { message: "Failed to fetch" }],
  ];

  it.each(droppedConnections)(
    "warns that the request may have gone through, given %s",
    (_label, error) => {
      const extracted = extractErrorMessage(error);

      expect(extracted).not.toBe(false);
      expect((extracted as [string, string])[0]).toBe(getCopy("connection-lost-mid-request"));
    }
  );

  it.each(droppedConnections)(
    "keeps the raw wording out of the headline, given %s",
    (_label, error) => {
      const [headline, details] = extractErrorMessage(error) as [string, string];

      expect(headline).not.toMatch(/not connected|failed to fetch/i);
      expect(details).toMatch(/not connected|Failed to fetch/i);
    }
  );
});

describe("extractErrorMessage: a zome call the queue gave up on", () => {
  const timedOut = () => new Error("Zome call timeout: create_proposal");
  const stalled = () => new Error("Zome call stalled in queue: create_commitment");

  it("gives a dispatched call that timed out the timed-out copy", () => {
    const extracted = extractErrorMessage(timedOut());

    expect(extracted).not.toBe(false);
    expect((extracted as [string, string])[0]).toBe(getCopy("request-timed-out"));
  });

  it("gives a call that never left the queue its own copy", () => {
    const extracted = extractErrorMessage(stalled());

    expect(extracted).not.toBe(false);
    expect((extracted as [string, string])[0]).toBe(getCopy("request-not-sent"));
  });

  /** The one branch this replaced would show up as the two reading identically. */
  it("answers the two with different copy, in every locale", () => {
    const locales = Object.keys(copy["request-timed-out"]!) as Locale[];
    expect(locales).toHaveLength(8);

    for (const locale of locales) {
      expect(copy["request-not-sent"]?.[locale]).toBeTruthy();
      expect(copy["request-not-sent"]?.[locale]).not.toBe(copy["request-timed-out"]?.[locale]);
    }

    const [afterTimeout] = extractErrorMessage(timedOut()) as [string, string];
    const [afterStall] = extractErrorMessage(stalled()) as [string, string];
    expect(afterTimeout).not.toBe(afterStall);
  });

  it("gates a retry after a timeout and clears one after a stall", () => {
    expect(getCopy("request-timed-out", "en-US")).toMatch(/check whether it went through/i);

    const afterStall = getCopy("request-not-sent", "en-US");
    expect(afterStall).toMatch(/nothing happened/i);
    expect(afterStall).toMatch(/safe to try again/i);
    expect(afterStall).not.toMatch(/check (whether|before)/i);
  });

  /** Three things raise a stall: a queue that stayed busy, one a reconnect paused, and
   * promises orphaned by teardown. Copy naming any single one of them lies about the
   * other two, so it names none. */
  it("blames no cause for the stall, in every locale", () => {
    for (const locale of Object.keys(copy["request-not-sent"]!) as Locale[]) {
      const afterStall = copy["request-not-sent"]![locale]!;

      for (const cause of [
        /busy/i,
        /beschäftigt/i,
        /occupé/i,
        /impegnat/i,
        /ocupad/i,
        /занят/i,
        /meşgul/i,
        /bezig/i,
      ]) {
        expect(afterStall).not.toMatch(cause);
      }
    }
  });

  /** The seven translations are machine-written, so what pins them is the promise they carry
   * rather than their wording. Reversed advice in one language is invisible otherwise. */
  it("clears the retry and asks for no check, in every locale", () => {
    const safe = /safe|güvenli|sicurezza|sans risque|sin riesgo|спокойно|bedenkenlos|veilig/i;
    const checkFirst = /check|kontrol|verific|controll|vérifi|prüf|comprob|провер|controle/i;

    for (const locale of Object.keys(copy["request-not-sent"]!) as Locale[]) {
      const afterStall = copy["request-not-sent"]![locale]!;

      expect(afterStall).toMatch(safe);
      expect(afterStall).not.toMatch(checkFirst);
    }
  });

  it("stops telling either of them to refresh", () => {
    for (const error of [timedOut(), stalled()]) {
      const [headline] = extractErrorMessage(error) as [string, string];

      expect(headline).not.toMatch(/refresh/i);
      expect(headline).not.toMatch(/zome call/i);
    }
  });

  it("keeps the raw wording out of the headline and in the details", () => {
    const [headline, details] = extractErrorMessage(stalled()) as [string, string];

    expect(headline).not.toMatch(/stalled in queue/i);
    expect(details).toContain("Zome call stalled in queue: create_commitment");
  });
});

/**
 * The copy split above is only reached because two predicates answer differently.
 * Collapsing one into the other would leave the migration open retry silently no longer
 * retrying a stalled init.
 */
describe("the two questions a queue failure raises", () => {
  const stall = new Error("Zome call stalled in queue: create_commitment");
  const queueTimeout = new Error("Zome call timeout: create_commitment");
  /** What @holochain/client raises, capitalised. */
  const clientTimeout = new Error("Request timed out in 60000 ms: call_zome");

  it("asks whether the write may have landed, and answers no for a stall", () => {
    expect(mayHaveCommitted(queueTimeout)).toBe(true);
    expect(mayHaveCommitted(clientTimeout)).toBe(true);
    expect(mayHaveCommitted(stall)).toBe(false);
  });

  it("still answers yes to retrying a stall, which the migration open relies on", () => {
    expect(isTimeoutError(stall)).toBe(true);
    expect(isTimeoutError(queueTimeout)).toBe(true);
    expect(isTimeoutError(clientTimeout)).toBe(true);
  });

  it("reads a message off every shape a thrown value arrives as", () => {
    expect(mayHaveCommitted("Request timed out in 60000 ms: call_zome")).toBe(true);
    expect(mayHaveCommitted({ message: "Zome call timeout: x" })).toBe(true);
    expect(mayHaveCommitted("Zome call stalled in queue: x")).toBe(false);
  });

  it("answers instead of throwing for a value carrying no message", () => {
    for (const thrown of [null, undefined, {}, 42, { message: 7 }]) {
      expect(mayHaveCommitted(thrown)).toBe(false);
    }
    const lying = new Error("x");
    (lying as unknown as { message: unknown }).message = 7;
    expect(mayHaveCommitted(lying)).toBe(false);
  });

  it("leaves a dropped connection out", () => {
    expect(mayHaveCommitted(new Error("Lost the connection to the conductor"))).toBe(false);
  });
});

describe("extractErrorMessage: the log", () => {
  afterEach(() => vi.restoreAllMocks());

  /** A zome error can carry a value from an app link, such as a memo. */
  it.each([
    [
      "guest",
      'WasmError { error: Guest("Memo MARKERxq7 is too long") }',
      "Memo MARKERxq7 is too long",
    ],
    ["host", 'error: Host("Memo MARKERxq7 is too long")', getCopy("wasm-host-error")],
  ])("keeps the text of a %s error out of the log", (_kind, message, expected) => {
    const logged: unknown[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => void logged.push(...args));
    }

    const [headline] = extractErrorMessage(new Error(message)) as [string, string];

    expect(headline).toBe(expected);
    expect(logged.map(String).filter(line => line.includes("MARKERxq7"))).toEqual([]);
  });
});
