import { describe, it, expect } from "vitest";

/**
 * `matchesTransactionAttempt` is what stands between a write that never ran and a person
 * being told their payment went through. A modal whose create call fails without an id has
 * only history to look in, and history is full of earlier payments to the same person.
 */

import {
  beginTransactionAttempt,
  matchesTransactionAttempt,
  type TransactionAttempt,
} from "../transaction-helpers";
import { TransactionType, type Transaction } from "../../types/transactions";

const ALICE = "uhCAkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const BOB = "uhCAkBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

const STARTED_AT_MICROS = 1_757_000_000_000_000;
const ONE_SECOND = 1_000_000;

const payAliceTen = (): TransactionAttempt => ({
  txType: TransactionType.Commitment,
  counterparty: ALICE,
  amount: { "1": "-10" },
  startedAtMicros: STARTED_AT_MICROS,
});

/** Overrides are loose on purpose: several cases hand the predicate a transaction that is
 * missing a field the type says is always there, which is what history actually does. */
function transaction(overrides: Record<string, unknown> = {}): Transaction {
  return {
    id: "uhCkkAAAA",
    tx_type: "Commitment",
    counterparty: [ALICE],
    amount: { "1": "-10" },
    timestamp: STARTED_AT_MICROS + ONE_SECOND,
    details: { Commitment: { proposal_hash: null } },
    ...overrides,
  } as unknown as Transaction;
}

describe("matchesTransactionAttempt: the transaction this attempt created", () => {
  it("matches a write that landed after the attempt started", () => {
    expect(matchesTransactionAttempt(transaction(), payAliceTen())).toBe(true);
  });

  it("matches an amount the DNA canonicalized on the way back", () => {
    const attempt = { ...payAliceTen(), amount: { "1": "-10.50" } };

    expect(matchesTransactionAttempt(transaction({ amount: { "1": "-10.5" } }), attempt)).toBe(
      true
    );
  });

  /** `getSignedAmountObject` sums two rows of one unit in floats, so 0.1 + 0.2 is sent as
   * "0.30000000000000004" and comes back off the DNA's six-decimal grid as "0.3". */
  it("matches an amount the caller assembled with float noise", () => {
    const attempt = { ...payAliceTen(), amount: { "1": String(0.1 + 0.2) } };

    expect(matchesTransactionAttempt(transaction({ amount: { "1": "0.3" } }), attempt)).toBe(true);
  });

  it("matches an amount whose seventh decimal the DNA truncated away", () => {
    const attempt = { ...payAliceTen(), amount: { "1": "-10.1234567" } };

    expect(matchesTransactionAttempt(transaction({ amount: { "1": "-10.123456" } }), attempt)).toBe(
      true
    );
  });

  it("matches a write stamped in the microsecond the attempt began", () => {
    const tx = transaction({ timestamp: STARTED_AT_MICROS });

    expect(matchesTransactionAttempt(tx, payAliceTen())).toBe(true);
  });

  it("matches a counterparty list holding others besides the one paid", () => {
    const tx = transaction({ counterparty: [BOB, ALICE] });

    expect(matchesTransactionAttempt(tx, payAliceTen())).toBe(true);
  });

  it("matches a timestamp handed over in milliseconds", () => {
    const tx = transaction({ timestamp: (STARTED_AT_MICROS + ONE_SECOND) / 1000 });

    expect(matchesTransactionAttempt(tx, payAliceTen())).toBe(true);
  });
});

describe("matchesTransactionAttempt: a transaction this attempt did not create", () => {
  /** The defect this predicate exists for. Only the start time separates the two. */
  it("rejects an identical earlier payment to the same counterparty", () => {
    const earlier = transaction({ id: "uhCkkEARLIER", timestamp: STARTED_AT_MICROS - ONE_SECOND });

    expect(matchesTransactionAttempt(earlier, payAliceTen())).toBe(false);
  });

  it("rejects a payment committed one microsecond before the attempt began", () => {
    const racing = transaction({ timestamp: STARTED_AT_MICROS - 1 });

    expect(matchesTransactionAttempt(racing, payAliceTen())).toBe(false);
  });

  it("rejects a later payment of a different amount", () => {
    const other = transaction({ amount: { "1": "-25" } });

    expect(matchesTransactionAttempt(other, payAliceTen())).toBe(false);
  });

  it("rejects an amount of the opposite sign", () => {
    const flipped = transaction({ amount: { "1": "10" } });

    expect(matchesTransactionAttempt(flipped, payAliceTen())).toBe(false);
  });

  it("rejects a payment to somebody else", () => {
    const other = transaction({ counterparty: [BOB] });

    expect(matchesTransactionAttempt(other, payAliceTen())).toBe(false);
  });

  it("rejects a transaction with no counterparty at all", () => {
    expect(matchesTransactionAttempt(transaction({ counterparty: [] }), payAliceTen())).toBe(false);
  });

  it("rejects the wrong transaction type", () => {
    const proposal = transaction({
      tx_type: "Proposal",
      details: { Proposal: { previous_proposal: null } },
    });

    expect(matchesTransactionAttempt(proposal, payAliceTen())).toBe(false);
  });

  /** The type and the details are two separate fields, and history hands over shapes where
   * they do not agree. Reading only the details would take this for a payment. */
  it("rejects a transaction whose type disagrees with the details it carries", () => {
    const mislabelled = transaction({ tx_type: "Accept" });

    expect(matchesTransactionAttempt(mislabelled, payAliceTen())).toBe(false);
  });

  /** Accepting Alice's request for 10 writes a Commitment to Alice of -10. */
  it("rejects the Commitment written by accepting that counterparty's request", () => {
    const acceptedHerRequest = transaction({
      details: { Commitment: { proposal_hash: "uhCkkTHEPROPOSAL" } },
    });

    expect(matchesTransactionAttempt(acceptedHerRequest, payAliceTen())).toBe(false);
  });

  it("rejects a counter proposal when a fresh request is what was attempted", () => {
    const requestAliceTen: TransactionAttempt = {
      ...payAliceTen(),
      txType: TransactionType.Proposal,
    };
    const counter = transaction({
      tx_type: "Proposal",
      details: { Proposal: { previous_proposal: "uhCkkTHEIRPROPOSAL" } },
    });

    expect(matchesTransactionAttempt(counter, requestAliceTen)).toBe(false);
  });

  it("rejects a transaction whose details never arrived", () => {
    expect(matchesTransactionAttempt(transaction({ details: undefined }), payAliceTen())).toBe(
      false
    );
  });

  it("rejects a transaction whose counterparty never arrived", () => {
    expect(matchesTransactionAttempt(transaction({ counterparty: undefined }), payAliceTen())).toBe(
      false
    );
  });

  /** `Number` reads "" as zero and two infinities as equal, so neither may pass for one. */
  it("rejects amounts that are not finite numbers", () => {
    for (const value of ["Infinity", "-Infinity", "nonsense", ""]) {
      const attempt = { ...payAliceTen(), amount: { "1": value } };

      expect(matchesTransactionAttempt(transaction({ amount: { "1": value } }), attempt)).toBe(
        false
      );
    }
  });

  it("rejects a multi-unit transfer that merely contains the attempt's unit", () => {
    const superset = transaction({ amount: { "1": "-10", "2": "-5" } });

    expect(matchesTransactionAttempt(superset, payAliceTen())).toBe(false);
  });

  it("rejects a transfer missing one of the attempt's units", () => {
    const attempt = { ...payAliceTen(), amount: { "1": "-10", "2": "-5" } };

    expect(matchesTransactionAttempt(transaction({ amount: { "1": "-10" } }), attempt)).toBe(false);
  });

  /** Counting the units is not comparing them: every unit has to carry its own amount. */
  it("rejects a transfer of the right shape with one unit's amount changed", () => {
    const attempt = { ...payAliceTen(), amount: { "1": "-10", "2": "-5" } };
    const wrong = transaction({ amount: { "1": "-10", "2": "-99" } });

    expect(matchesTransactionAttempt(wrong, attempt)).toBe(false);
  });

  /** The grid is six decimals, so the smallest real difference must still separate them. */
  it("rejects an amount one stored unit away", () => {
    const attempt = { ...payAliceTen(), amount: { "1": "-10.000001" } };

    expect(matchesTransactionAttempt(transaction({ amount: { "1": "-10" } }), attempt)).toBe(false);
  });

  it("rejects the same amount recorded against a different unit", () => {
    expect(matchesTransactionAttempt(transaction({ amount: { "2": "-10" } }), payAliceTen())).toBe(
      false
    );
  });

  it("rejects a transaction carrying no timestamp", () => {
    const undated = transaction({ timestamp: undefined });

    expect(matchesTransactionAttempt(undated, payAliceTen())).toBe(false);
  });

  it("rejects a transaction carrying no amount", () => {
    const amountless = transaction({ amount: undefined });

    expect(matchesTransactionAttempt(amountless, payAliceTen())).toBe(false);
  });

  /** Two empty amounts are equal, which is why emptiness is refused before they are ever
   * compared. */
  it("rejects everything when the attempt itself carries no amount", () => {
    const unidentifiable = { ...payAliceTen(), amount: {} };

    expect(matchesTransactionAttempt(transaction(), unidentifiable)).toBe(false);
    expect(matchesTransactionAttempt(transaction({ amount: {} }), unidentifiable)).toBe(false);
  });

  it("rejects everything when the attempt names no counterparty", () => {
    const unaddressed = { ...payAliceTen(), counterparty: "" };

    expect(matchesTransactionAttempt(transaction(), unaddressed)).toBe(false);
    expect(matchesTransactionAttempt(transaction({ counterparty: [""] }), unaddressed)).toBe(false);
  });
});

/** The one mistake that fails in the dangerous direction: milliseconds sit below every
 * timestamp ever written, turning the guard into a pass for everything. */
describe("matchesTransactionAttempt: a start time that could disable the guard", () => {
  it("still rejects an earlier payment when the start time arrived in milliseconds", () => {
    const inMillis = { ...payAliceTen(), startedAtMicros: STARTED_AT_MICROS / 1000 };
    const earlier = transaction({ timestamp: STARTED_AT_MICROS - ONE_SECOND });

    expect(matchesTransactionAttempt(earlier, inMillis)).toBe(false);
    expect(matchesTransactionAttempt(transaction(), inMillis)).toBe(true);
  });

  it("matches nothing when the start time is zero or nonsense", () => {
    for (const startedAtMicros of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 12345]) {
      const broken = { ...payAliceTen(), startedAtMicros };

      expect(matchesTransactionAttempt(transaction(), broken)).toBe(false);
    }
  });
});

describe("beginTransactionAttempt", () => {
  it("captures the start time in microseconds, not the milliseconds Date.now gives", () => {
    const before = Date.now() * 1000;
    const attempt = beginTransactionAttempt(TransactionType.Commitment, ALICE, { "1": "-10" });

    expect(attempt).toBeDefined();
    expect(attempt!.startedAtMicros).toBeGreaterThanOrEqual(before);
    expect(attempt!.startedAtMicros).toBeLessThanOrEqual(Date.now() * 1000);
  });

  it("opens an attempt that matches a transaction written after it", () => {
    const attempt = beginTransactionAttempt(TransactionType.Commitment, ALICE, { "1": "-10" });
    const written = transaction({ timestamp: Date.now() * 1000 + ONE_SECOND });

    expect(matchesTransactionAttempt(written, attempt!)).toBe(true);
  });

  it("opens nothing that identifies nothing", () => {
    expect(beginTransactionAttempt(TransactionType.Commitment, ALICE, {})).toBeUndefined();
    expect(beginTransactionAttempt(TransactionType.Commitment, "", { "1": "-10" })).toBeUndefined();
  });
});
