import type { UnitFee } from "../types/global";

export function unitFee(overrides: Partial<UnitFee> = {}): UnitFee {
  return {
    unit_definition: "uhCkk_unit",
    unit_index: 0,
    spender_pay_percent: { numerator: 1, denominator: 100 },
    fee_cap: null,
    fee_trigger: "100",
    exempt_agents: [],
    ...overrides,
  };
}
