import { describe, it, expect } from "vitest";
import {
  isZomeCallEligible,
  ENFORCED_BOOT_FNS,
  WIZARD_ONLY_BYPASS_FNS,
  UNCONDITIONAL_BYPASS_FNS,
} from "../connection-service";

// Build the eligibility sets from the REAL production lists (not local toy copies), so the
// tests below exercise the actual boot-queue config and the membership check pins C06.
const UNCONDITIONAL_BYPASS = new Set(UNCONDITIONAL_BYPASS_FNS);
const WIZARD_ONLY_BYPASS = new Set(WIZARD_ONLY_BYPASS_FNS);
const ENFORCED = ENFORCED_BOOT_FNS;

function ctx(over: Partial<Parameters<typeof isZomeCallEligible>[1]> = {}) {
  return {
    wizardActive: false,
    enforcedComplete: false,
    triedFns: new Set<string>(),
    wizardBypass: UNCONDITIONAL_BYPASS,
    wizardOnlyBypass: WIZARD_ONLY_BYPASS,
    enforced: ENFORCED,
    ...over,
  };
}

describe("isZomeCallEligible — boot-queue dispatch", () => {
  it("REGRESSION (C06 membership): get_code_templates_lib is WIZARD-ONLY bypass, never unconditional bypass", () => {
    // The C06 deadlock was get_code_templates_lib gated behind the trio; the pre-C06 bug it
    // replaced was it UNCONDITIONALLY bypassing (preempting the dashboard ledger). It must be
    // in exactly the wizard-only list. Moving it either way re-introduces one of those bugs.
    expect(WIZARD_ONLY_BYPASS.has("get_code_templates_lib")).toBe(true);
    expect(UNCONDITIONAL_BYPASS.has("get_code_templates_lib")).toBe(false);
    expect(WIZARD_ONLY_BYPASS.has("get_smart_agreements_for_code_template")).toBe(true);
    expect(UNCONDITIONAL_BYPASS.has("get_smart_agreements_for_code_template")).toBe(false);
    // The trio itself must never be in a bypass list, or the gate is meaningless.
    for (const fn of ENFORCED) {
      expect(WIZARD_ONLY_BYPASS.has(fn), fn).toBe(false);
    }
  });

  it("REGRESSION (deadlock condition): the wizard's first template read is BLOCKED while the wizard is closed and the trio is incomplete", () => {
    expect(isZomeCallEligible("get_code_templates_lib", ctx())).toBe(false);
  });

  it("FIX: while the wizard is open, its template reads dispatch WITHOUT waiting for the trio", () => {
    expect(isZomeCallEligible("get_code_templates_lib", ctx({ wizardActive: true }))).toBe(true);
    expect(
      isZomeCallEligible("get_smart_agreements_for_code_template", ctx({ wizardActive: true }))
    ).toBe(true);
  });

  it("the template bypass is scoped to the wizard — a NON-template read stays gated even while the wizard is open (C06's ledger ordering, unchanged)", () => {
    expect(isZomeCallEligible("get_transaction_history", ctx({ wizardActive: true }))).toBe(false);
  });

  it("unconditional-bypass calls always dispatch, wizard open or not", () => {
    // The prototype's lane setup is part of standing a network up.
    expect(isZomeCallEligible("initialize_lane", ctx())).toBe(true);
    expect(isZomeCallEligible("get_current_global_definition", ctx())).toBe(true);
    expect(isZomeCallEligible("initialize_global_definition", ctx({ wizardActive: true }))).toBe(
      true
    );
    // The same read for a write rather than a spend: the init wizard opens its
    // edit on the newest definition, and gating that behind a trio onboarding
    // never completes stalls the wizard exactly as the template reads did.
    expect(isZomeCallEligible("get_latest_global_definition", ctx({ wizardActive: true }))).toBe(
      true
    );
  });

  it("enforced calls dispatch in order — a later member waits for its predecessors", () => {
    expect(isZomeCallEligible("whoami", ctx())).toBe(true); // first, no predecessors
    expect(isZomeCallEligible("get_ledger", ctx())).toBe(false); // predecessors not tried yet
    expect(
      isZomeCallEligible(
        "get_ledger",
        ctx({ triedFns: new Set(["whoami", "get_smart_agreement"]) })
      )
    ).toBe(true);
  });

  it("once the trio is complete, every call is eligible", () => {
    expect(isZomeCallEligible("get_code_templates_lib", ctx({ enforcedComplete: true }))).toBe(
      true
    );
    expect(isZomeCallEligible("get_transaction_history", ctx({ enforcedComplete: true }))).toBe(
      true
    );
  });
});
