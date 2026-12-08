import { describe, it, expect } from "vitest";

/**
 * `matchesParkedSpendAttempt` is what stands between a transfer out that never ran and a
 * person being told their funds left the network. The create call can time out after the
 * write landed, so the modal has only history to look in, and history is full of earlier
 * withdrawals that look exactly like this one.
 */

import {
  beginParkedSpendAttempt,
  matchesParkedSpendAttempt,
  type ParkedSpendAttempt,
} from "../transaction-helpers";
import type { Transaction } from "../../types/transactions";

const SPENDER = "uhCAkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const AGREEMENT = "uhCkkAGREEMENTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OTHER_AGREEMENT = "uhCkkAGREEMENTBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const DESTINATION = "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef";
const OTHER_DESTINATION = "0xfeedfacefeedfacefeedfacefeedfacefeedface";
const CONTRACT = "0xc0ffeec0ffeec0ffeec0ffeec0ffeec0ffeec0ff";

const STARTED_AT_MICROS = 1_757_000_000_000_000;
const ONE_SECOND = 1_000_000;

const withdrawTenToDestination = (): ParkedSpendAttempt => ({
  agreementId: AGREEMENT,
  ctRoleId: "withdrawer",
  withdrawToAddress: DESTINATION,
  amount: { "1": "10" },
  startedAtMicros: STARTED_AT_MICROS,
});

/** Overrides are loose on purpose: several cases hand the predicate a transaction that is
 * missing a field the type says is always there, which is what history actually does. */
function parkedSpend(overrides: Record<string, unknown> = {}): Transaction {
  return {
    id: "uhCkkAAAA",
    tx_type: "ParkedSpend",
    // The DNA sets a ParkedSpend's counterparty to the spender themself, so it is the same
    // on every withdrawal this agent ever made.
    counterparty: [SPENDER],
    creator: SPENDER,
    amount: { "1": "10" },
    timestamp: STARTED_AT_MICROS + ONE_SECOND,
    details: {
      ParkedSpend: {
        ea_id: AGREEMENT,
        ct_role_id: "withdrawer",
        executor: SPENDER,
        attached_payload: {
          withdraw_contract_address: CONTRACT,
          withdraw_to_address: DESTINATION,
        },
      },
    },
    ...overrides,
  } as unknown as Transaction;
}

/** Rebuilds the details block, which several cases need to vary one field of. */
function detailsWith(overrides: Record<string, unknown>) {
  return {
    ParkedSpend: {
      ea_id: AGREEMENT,
      ct_role_id: "withdrawer",
      executor: SPENDER,
      attached_payload: {
        withdraw_contract_address: CONTRACT,
        withdraw_to_address: DESTINATION,
      },
      ...overrides,
    },
  };
}

describe("matchesParkedSpendAttempt: the parked spend this attempt created", () => {
  it("matches a withdrawal that landed after the attempt started", () => {
    expect(matchesParkedSpendAttempt(parkedSpend(), withdrawTenToDestination())).toBe(true);
  });

  it("matches a withdrawal stamped in the microsecond the attempt began", () => {
    const tx = parkedSpend({ timestamp: STARTED_AT_MICROS });

    expect(matchesParkedSpendAttempt(tx, withdrawTenToDestination())).toBe(true);
  });

  it("matches an amount the DNA canonicalized on the way back", () => {
    const attempt = { ...withdrawTenToDestination(), amount: { "1": "10.50" } };

    expect(matchesParkedSpendAttempt(parkedSpend({ amount: { "1": "10.5" } }), attempt)).toBe(true);
  });

  it("matches an amount whose seventh decimal the DNA truncated away", () => {
    const attempt = { ...withdrawTenToDestination(), amount: { "1": "10.1234567" } };

    expect(matchesParkedSpendAttempt(parkedSpend({ amount: { "1": "10.123456" } }), attempt)).toBe(
      true
    );
  });

  it("matches a timestamp handed over in milliseconds", () => {
    const tx = parkedSpend({ timestamp: (STARTED_AT_MICROS + ONE_SECOND) / 1000 });

    expect(matchesParkedSpendAttempt(tx, withdrawTenToDestination())).toBe(true);
  });
});

describe("matchesParkedSpendAttempt: a parked spend this attempt did not create", () => {
  /** The defect this predicate exists for. Searching history for any ParkedSpend at all
   * reported this earlier withdrawal as proof that the timed-out one had landed. */
  it("rejects an identical earlier withdrawal to the same address", () => {
    const earlier = parkedSpend({
      id: "uhCkkEARLIER",
      timestamp: STARTED_AT_MICROS - ONE_SECOND,
    });

    expect(matchesParkedSpendAttempt(earlier, withdrawTenToDestination())).toBe(false);
  });

  it("rejects a withdrawal parked one microsecond before the attempt began", () => {
    const racing = parkedSpend({ timestamp: STARTED_AT_MICROS - 1 });

    expect(matchesParkedSpendAttempt(racing, withdrawTenToDestination())).toBe(false);
  });

  it("rejects a later withdrawal sent to a different address", () => {
    const elsewhere = parkedSpend({
      details: detailsWith({
        attached_payload: {
          withdraw_contract_address: CONTRACT,
          withdraw_to_address: OTHER_DESTINATION,
        },
      }),
    });

    expect(matchesParkedSpendAttempt(elsewhere, withdrawTenToDestination())).toBe(false);
  });

  it("rejects a withdrawal parked against a different bridging agreement", () => {
    const otherNetwork = parkedSpend({ details: detailsWith({ ea_id: OTHER_AGREEMENT }) });

    expect(matchesParkedSpendAttempt(otherNetwork, withdrawTenToDestination())).toBe(false);
  });

  it("rejects a spend parked in a different role on the same agreement", () => {
    const otherRole = parkedSpend({ details: detailsWith({ ct_role_id: "spender" }) });

    expect(matchesParkedSpendAttempt(otherRole, withdrawTenToDestination())).toBe(false);
  });

  it("rejects a later withdrawal of a different amount", () => {
    expect(
      matchesParkedSpendAttempt(parkedSpend({ amount: { "1": "25" } }), withdrawTenToDestination())
    ).toBe(false);
  });

  it("rejects an amount of the opposite sign", () => {
    expect(
      matchesParkedSpendAttempt(parkedSpend({ amount: { "1": "-10" } }), withdrawTenToDestination())
    ).toBe(false);
  });

  /** The grid is six decimals, so the smallest real difference must still separate them. */
  it("rejects an amount one stored unit away", () => {
    const attempt = { ...withdrawTenToDestination(), amount: { "1": "10.000001" } };

    expect(matchesParkedSpendAttempt(parkedSpend(), attempt)).toBe(false);
  });

  it("rejects the same amount recorded against a different unit", () => {
    expect(
      matchesParkedSpendAttempt(parkedSpend({ amount: { "2": "10" } }), withdrawTenToDestination())
    ).toBe(false);
  });

  it("rejects a multi-unit withdrawal that merely contains the attempt's unit", () => {
    const superset = parkedSpend({ amount: { "1": "10", "2": "5" } });

    expect(matchesParkedSpendAttempt(superset, withdrawTenToDestination())).toBe(false);
  });

  it("rejects the Parked invoice a withdrawal is answered with", () => {
    const parked = parkedSpend({
      tx_type: "Parked",
      details: {
        Parked: {
          ea_id: AGREEMENT,
          ct_role_id: "withdrawer",
          attached_payload: {
            withdraw_contract_address: CONTRACT,
            withdraw_to_address: DESTINATION,
          },
        },
      },
    });

    expect(matchesParkedSpendAttempt(parked, withdrawTenToDestination())).toBe(false);
  });

  /** The type and the details are two separate fields, and history hands over shapes where
   * they do not agree. Reading only the type would take this for a parked spend. */
  it("rejects a transaction whose type disagrees with the details it carries", () => {
    const mislabelled = parkedSpend({
      details: { Parked: { ea_id: AGREEMENT, ct_role_id: "withdrawer" } },
    });

    expect(matchesParkedSpendAttempt(mislabelled, withdrawTenToDestination())).toBe(false);
  });

  it("rejects a transaction whose details never arrived", () => {
    expect(
      matchesParkedSpendAttempt(parkedSpend({ details: undefined }), withdrawTenToDestination())
    ).toBe(false);
  });

  it("rejects a transaction carrying no timestamp", () => {
    expect(
      matchesParkedSpendAttempt(parkedSpend({ timestamp: undefined }), withdrawTenToDestination())
    ).toBe(false);
  });

  it("rejects a transaction carrying no amount", () => {
    expect(
      matchesParkedSpendAttempt(parkedSpend({ amount: undefined }), withdrawTenToDestination())
    ).toBe(false);
  });

  /** The payload is an opaque JSON value the DNA never inspects, so every shape it can come
   * back as has to fail closed rather than throw. */
  it("rejects a payload that carries no usable destination", () => {
    for (const attached_payload of [
      undefined,
      null,
      "not an object",
      42,
      {},
      { withdraw_to_address: null },
      { withdraw_to_address: 42 },
      { withdraw_contract_address: CONTRACT },
    ]) {
      const tx = parkedSpend({ details: detailsWith({ attached_payload }) });

      expect(matchesParkedSpendAttempt(tx, withdrawTenToDestination())).toBe(false);
    }
  });

  /** Two empty amounts are equal, which is why emptiness is refused before they are ever
   * compared. */
  it("rejects everything when the attempt itself carries no amount", () => {
    const unidentifiable = { ...withdrawTenToDestination(), amount: {} };

    expect(matchesParkedSpendAttempt(parkedSpend(), unidentifiable)).toBe(false);
    expect(matchesParkedSpendAttempt(parkedSpend({ amount: {} }), unidentifiable)).toBe(false);
  });

  it("rejects everything when the attempt names no agreement, role or destination", () => {
    for (const missing of [
      { agreementId: "" },
      { ctRoleId: "" },
      { withdrawToAddress: "" },
    ] as Partial<ParkedSpendAttempt>[]) {
      const unidentifiable = { ...withdrawTenToDestination(), ...missing };

      expect(matchesParkedSpendAttempt(parkedSpend(), unidentifiable)).toBe(false);
    }
  });

  it("rejects a withdrawal whose stored destination is blank", () => {
    const tx = parkedSpend({
      details: detailsWith({
        attached_payload: { withdraw_contract_address: CONTRACT, withdraw_to_address: "" },
      }),
    });

    expect(matchesParkedSpendAttempt(tx, withdrawTenToDestination())).toBe(false);
  });

  /** History arrives as JSON, and `inStoredUnits` only reads strings, so a number would
   * make a correct withdrawal report unverified. It fails closed, which is the safe way
   * round, but it is the one shape that would stop the feature ever confirming. */
  it("rejects an amount that arrived as a number rather than a string", () => {
    expect(
      matchesParkedSpendAttempt(
        parkedSpend({ amount: { "0": 10 } as unknown as Record<string, string> }),
        { ...withdrawTenToDestination(), amount: { "0": "10" } }
      )
    ).toBe(false);
  });

  /** The coercion has to apply to both sides, not just rescue the matching case. */
  it("rejects an earlier withdrawal whose timestamp arrived in milliseconds", () => {
    const earlier = parkedSpend({ timestamp: (STARTED_AT_MICROS - ONE_SECOND) / 1000 });

    expect(matchesParkedSpendAttempt(earlier, withdrawTenToDestination())).toBe(false);
  });
});

/** The one mistake that fails in the dangerous direction: milliseconds sit below every
 * timestamp ever written, turning the guard into a pass for everything. */
describe("matchesParkedSpendAttempt: a start time that could disable the guard", () => {
  it("still rejects an earlier withdrawal when the start time arrived in milliseconds", () => {
    const inMillis = { ...withdrawTenToDestination(), startedAtMicros: STARTED_AT_MICROS / 1000 };
    const earlier = parkedSpend({ timestamp: STARTED_AT_MICROS - ONE_SECOND });

    expect(matchesParkedSpendAttempt(earlier, inMillis)).toBe(false);
    expect(matchesParkedSpendAttempt(parkedSpend(), inMillis)).toBe(true);
  });

  it("matches nothing when the start time is zero or nonsense", () => {
    for (const startedAtMicros of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 12345]) {
      const broken = { ...withdrawTenToDestination(), startedAtMicros };

      expect(matchesParkedSpendAttempt(parkedSpend(), broken)).toBe(false);
    }
  });
});

describe("beginParkedSpendAttempt", () => {
  it("captures the start time in microseconds, not the milliseconds Date.now gives", () => {
    const before = Date.now() * 1000;
    const attempt = beginParkedSpendAttempt(AGREEMENT, "withdrawer", DESTINATION, { "1": "10" });

    expect(attempt).toBeDefined();
    expect(attempt!.startedAtMicros).toBeGreaterThanOrEqual(before);
    expect(attempt!.startedAtMicros).toBeLessThanOrEqual(Date.now() * 1000);
  });

  it("opens an attempt that matches a withdrawal parked after it", () => {
    const attempt = beginParkedSpendAttempt(AGREEMENT, "withdrawer", DESTINATION, { "1": "10" });
    const written = parkedSpend({ timestamp: Date.now() * 1000 + ONE_SECOND });

    expect(matchesParkedSpendAttempt(written, attempt!)).toBe(true);
  });

  it("opens nothing that identifies nothing", () => {
    expect(beginParkedSpendAttempt("", "withdrawer", DESTINATION, { "1": "10" })).toBeUndefined();
    expect(beginParkedSpendAttempt(AGREEMENT, "", DESTINATION, { "1": "10" })).toBeUndefined();
    expect(beginParkedSpendAttempt(AGREEMENT, "withdrawer", "", { "1": "10" })).toBeUndefined();
    expect(beginParkedSpendAttempt(AGREEMENT, "withdrawer", DESTINATION, {})).toBeUndefined();
  });
});
