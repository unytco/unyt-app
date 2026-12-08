import { describe, it, expect } from "vitest";
import { MOCK_SCENARIOS } from "../mock-scenarios";

// The scenario registry is pure data (mock-conductor does the seeding), so it can be
// asserted directly without loading the mock backend.
describe("mock scenarios registry", () => {
  it("every scenario has a description", () => {
    for (const [name, s] of Object.entries(MOCK_SCENARIOS)) {
      expect(s.description, name).toBeTruthy();
    }
  });

  it("empty is a fresh install — no seeded state (onboarding)", () => {
    expect(MOCK_SCENARIOS["empty"]?.state).toBeUndefined();
  });

  it("network seeds a global definition (skips the wizard) with units + agreements", () => {
    const s = MOCK_SCENARIOS["network"];
    expect(s?.state?.globalDef).toBeTruthy();
    expect(s?.state?.units?.length).toBeGreaterThan(0);
    expect(s?.state?.agreements?.length).toBeGreaterThan(0);
    expect(s?.migration).toEqual({ pending: false });
  });

  it("migration-close is a populated network with a pending upgrade (close ceremony)", () => {
    const s = MOCK_SCENARIOS["migration-close"];
    expect(s?.state?.globalDef).toBeTruthy();
    expect(s?.migration).toMatchObject({ pending: true });
  });

  it("migration-open advertises a restorable predecessor (join → W8 restore)", () => {
    const s = MOCK_SCENARIOS["migration-open"];
    expect(s?.state?.globalDef).toBeTruthy();
    expect(s?.migration).toMatchObject({ predecessor: true });
  });

  it("fees charges a unit it also defines, and owes fees on it", () => {
    const state = MOCK_SCENARIOS["fees"]?.state;
    const fees = state?.globalDef?.system_rave_agreements?.compute_transaction_fee?.unit_fees;
    expect(fees?.length).toBeGreaterThan(0);
    // A fee naming a unit the network does not hold is charged on nothing, and the only
    // symptom is an estimate that never appears.
    const indexes = state?.units?.map((u: { index: number }) => u.index);
    for (const fee of fees) expect(indexes).toContain(fee.unit_index);
    expect(Object.keys(state?.ledger?.fees_owed ?? {})).toEqual([String(fees[0].unit_index)]);
  });

  it("only a '-open' scenario defers to the picker; other stateful scenarios auto-enter", () => {
    // The naming convention the Rust registry + index.ts auto-enter both key on.
    for (const [name, s] of Object.entries(MOCK_SCENARIOS)) {
      if (name.endsWith("-open")) expect(s.state, name).toBeTruthy();
    }
    expect("migration-open".endsWith("-open")).toBe(true);
    expect("migration-close".endsWith("-open")).toBe(false);
  });
});
