import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Unit tests for the progenitor's global-init wizard (happy-dom). The wizard
 * self-registers on import; we construct it directly (never connected / never
 * opened) so the library/agreement loaders that hit the conductor never run, and
 * exercise the pure pieces a fresh-network onboarding depends on: per-step
 * validation, step navigation, and the InitializeGlobalDefinition payload the
 * confirmation step dispatches.
 */

const { enqueueZomeCallMock, MY_PUBKEY } = vi.hoisted(() => ({
  enqueueZomeCallMock: vi.fn(),
  MY_PUBKEY: new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]),
}));

vi.mock("../../../services", () => ({
  connectionService: { client: { myPubKey: MY_PUBKEY }, enqueueZomeCall: enqueueZomeCallMock },
}));
vi.mock("../../../utils/platform", async importOriginal => ({
  ...(await importOriginal<object>()),
  onBackPress: (await import("../../../__test-utils__/back-press")).onBackPress,
}));

import { encodeHashToBase64 } from "@holochain/client";
import { render } from "lit";
import { GlobalInitWizard } from "../global-init-wizard";
import { invalidateAgreementCache } from "../../../utils/init_script";
import { pressBack } from "../../../__test-utils__/back-press";
import {
  answering,
  bridgingAgentOf,
  bridgingAgreement,
  byId,
  callsTo,
  creditLimitAdjustment,
  oracleOf,
} from "../../../__test-utils__/zome-calls";

// handleSubmit's guard path calls alert(); happy-dom doesn't define it.
beforeEach(() => {
  (globalThis as any).alert = vi.fn();
  invalidateAgreementCache();
  enqueueZomeCallMock
    .mockReset()
    .mockImplementation(
      answering({ get_smart_agreement: creditLimitAdjustment(["uhCAk_bridge"]) })
    );
});

function makeForm(overrides: Record<string, any> = {}): any {
  return {
    lane_def: {
      effective_start_date: 1000,
      expiration_date: 2000,
      special_agents: {
        bridging_agent: { pub_key: "uhCAk_bridge", address_book_data: {} },
        ops_accounts: [],
        service_infrastructure_account: { pub_key: "uhCAk_svc", address_book_data: {} },
      },
      rave_agreements: {
        credit_limit_adjustment: "cla",
        bridging_agreement: null,
        proof_of_service: "pos",
      },
      additional_special_agents: [],
      additional_rave_agreements: [],
    },
    oracles: { pricing_oracle: null },
    system_rave_agreements: {
      compute_credit_limit: "ccl",
      compute_transaction_fee: { agreement: "ctf", unit_fees: [] },
    },
    ...overrides,
  };
}

function submitted(w: any): CustomEvent[] {
  const events: CustomEvent[] = [];
  w.addEventListener("submit", (e: CustomEvent) => events.push(e));
  return events;
}

/** Build the wizard with formData seeded, bypassing the conductor-bound init path. */
function makeWizard(formOverrides: Record<string, any> = {}): any {
  const w: any = new GlobalInitWizard();
  w.formData = makeForm(formOverrides);
  return w;
}

describe("global-init-wizard on Android", () => {
  it("closes on back, as its close button does", () => {
    const w = makeWizard();
    const closed = vi.fn();
    w.addEventListener("close", closed);
    w.isOpen = true;
    w._back.hostUpdated(); // what Lit runs after the update that opens it

    expect(pressBack()).toBe(true);
    expect(w.isOpen).toBe(false);
    expect(closed).toHaveBeenCalledOnce();
  });
});

describe("global-init-wizard validateCurrentStep", () => {
  it("passes non-validated steps (dates, library, confirmation)", () => {
    const w = makeWizard();
    for (const step of ["library", "dates", "system-agreements", "lane-raves", "confirmation"]) {
      w.currentStep = step;
      expect(w.validateCurrentStep()).toBe(true);
    }
  });

  it("units: rejects a unit missing symbol or name, accepts a complete one", () => {
    const w = makeWizard();
    w.currentStep = "units";

    w.newUnitDefinitions = [{ unit_symbol: "", unit_name: "Fuel" }];
    expect(w.validateCurrentStep()).toBe(false);
    expect(w.validationErrors.get("unit-symbol-0")).toMatch(/required/i);

    w.newUnitDefinitions = [{ unit_symbol: "ZF", unit_name: "" }];
    expect(w.validateCurrentStep()).toBe(false);
    expect(w.validationErrors.get("unit-name-0")).toMatch(/required/i);

    w.newUnitDefinitions = [{ unit_symbol: "ZF", unit_name: "Fuel" }];
    expect(w.validateCurrentStep()).toBe(true);
    expect(w.validationErrors.size).toBe(0);
  });

  it("special-agents: rejects an empty ops-account selection", () => {
    const w = makeWizard();
    w.currentStep = "special-agents";

    w.formData.lane_def.special_agents.ops_accounts = [{ pub_key: "", address_book_data: {} }];
    expect(w.validateCurrentStep()).toBe(false);
    expect(w.validationErrors.get("ops-account-0")).toMatch(/select an agent/i);

    w.formData.lane_def.special_agents.ops_accounts = [
      { pub_key: "uhCAk_ops", address_book_data: {} },
    ];
    expect(w.validateCurrentStep()).toBe(true);
  });

  it("additional: rejects empty additional special-agents and rave-agreements", () => {
    const w = makeWizard();
    w.currentStep = "additional";

    w.formData.lane_def.additional_special_agents = [{ pub_key: "", address_book_data: {} }];
    w.formData.lane_def.additional_rave_agreements = [""];
    expect(w.validateCurrentStep()).toBe(false);
    expect(w.validationErrors.get("additional-special-agent-0")).toMatch(/select an agent/i);
    expect(w.validationErrors.get("additional-rave-0")).toMatch(/select an agreement/i);
  });

  it("returns false when there is no form data yet", () => {
    const w: any = new GlobalInitWizard();
    w.formData = null;
    w.currentStep = "units";
    expect(w.validateCurrentStep()).toBe(false);
  });
});

describe("global-init-wizard navigation", () => {
  it("nextStep advances on valid data and clears step errors", () => {
    const w = makeWizard();
    w.currentStep = "units";
    w.newUnitDefinitions = [{ unit_symbol: "ZF", unit_name: "Fuel" }];
    w.nextStep();
    expect(w.currentStep).toBe("dates");
  });

  it("nextStep holds on the current step when validation fails", () => {
    const w = makeWizard();
    w.currentStep = "units";
    w.newUnitDefinitions = [{ unit_symbol: "", unit_name: "" }];
    w.nextStep();
    expect(w.currentStep).toBe("units");
  });

  it("prevStep walks back and clamps at the first step", () => {
    const w = makeWizard();
    w.currentStep = "dates";
    w.prevStep();
    expect(w.currentStep).toBe("units");
    w.currentStep = "library";
    w.prevStep();
    expect(w.currentStep).toBe("library");
  });
});

describe("global-init-wizard handleSubmit", () => {
  it("dispatches submit with the flat InitializeGlobalDefinition payload", async () => {
    const w = makeWizard();
    w.newUnitDefinitions = [{ unit_symbol: "ZF", unit_name: "Fuel" }];

    const events: CustomEvent[] = [];
    w.addEventListener("submit", (e: CustomEvent) => events.push(e));

    await w.handleSubmit();

    expect(events).toHaveLength(1);
    const detail = events[0]!.detail;
    // Deep-assert the FULL payload structure by value — independent of the seeded
    // reference — so a handleSubmit that drops a field (e.g. compute_transaction_fee)
    // or mangles nesting fails here instead of slipping through a reference/echo check.
    expect(detail).toEqual({
      global_definition: {
        lane_def: {
          effective_start_date: 1000,
          expiration_date: 2000,
          special_agents: {
            bridging_agent: { pub_key: "uhCAk_bridge", address_book_data: {} },
            ops_accounts: [],
            service_infrastructure_account: { pub_key: "uhCAk_svc", address_book_data: {} },
          },
          rave_agreements: {
            credit_limit_adjustment: "cla",
            bridging_agreement: null,
            proof_of_service: "pos",
          },
          additional_special_agents: [],
          additional_rave_agreements: [],
        },
        oracles: { pricing_oracle: null },
        system_rave_agreements: {
          compute_credit_limit: "ccl",
          compute_transaction_fee: { agreement: "ctf", unit_fees: [] },
        },
      },
      new_unit_definitions: [{ definition: { unit_symbol: "ZF", unit_name: "Fuel" }, fee: null }],
    });
    expect(events[0]!.composed).toBe(true);
  });

  it("blocks submit and alerts when a mandatory system agreement is missing", async () => {
    const w = makeWizard({
      system_rave_agreements: {
        compute_credit_limit: "",
        compute_transaction_fee: { agreement: "", unit_fees: [] },
      },
    });

    const events: CustomEvent[] = [];
    w.addEventListener("submit", (e: CustomEvent) => events.push(e));

    await w.handleSubmit();

    expect(events).toHaveLength(0);
    expect((globalThis as any).alert).toHaveBeenCalledTimes(1);
  });

  it("an edit submits the HOT Reserve and recovery agent of the definition it was opened on, unchanged", async () => {
    const reserver = { pub_key: "uhCAk_reserver", address_book_data: {} };
    const unit_recovery = { agent: "uhCAk_recovery", agreement: "uhCkk_recovery" };
    const opened = makeForm({ unit_recovery });
    opened.lane_def.special_agents.reserver = reserver;
    const w: any = new GlobalInitWizard();
    w.formData = w.convertGlobalToInput({ id: "uhCkk_gd", ...opened });

    const events: CustomEvent[] = [];
    w.addEventListener("submit", (e: CustomEvent) => events.push(e));
    await w.handleSubmit();

    const written = events[0]!.detail.global_definition;
    expect(written.lane_def.special_agents.reserver).toEqual(reserver);
    expect(written.unit_recovery).toEqual(unit_recovery);
  });

  it("defaults a null oracles block to { pricing_oracle: null }", async () => {
    const w = makeWizard({ oracles: null });

    const events: CustomEvent[] = [];
    w.addEventListener("submit", (e: CustomEvent) => events.push(e));

    await w.handleSubmit();

    expect(events).toHaveLength(1);
    expect(events[0]!.detail.global_definition.oracles).toEqual({ pricing_oracle: null });
  });
});

describe("global-init-wizard handleSubmit: the agreements its bridging agent parks deposits on", () => {
  it("points the definition at one whose only oracle is the bridging agent it names", async () => {
    enqueueZomeCallMock.mockImplementation(
      answering({
        get_smart_agreement: byId(
          creditLimitAdjustment(["uhCAk_creator"], "cla"),
          bridgingAgreement(["uhCAk_bridge"], "bridge", "Any")
        ),
        create_smart_agreement: "uhCkk_pinned",
      })
    );
    const w = makeWizard();
    w.formData.lane_def.rave_agreements.bridging_agreement = "bridge";
    const events = submitted(w);

    await w.handleSubmit();

    const pinned = callsTo(enqueueZomeCallMock, "create_smart_agreement")[0].payload;
    expect(oracleOf(pinned)).toEqual({ Authorized: ["uhCAk_bridge"] });
    expect(pinned).toEqual({
      title: "Lane: credit limit adjustment",
      code_template_id: "uhCkk_ct_cla",
      input_rules: [{ name: "unyt_index", instruction: { Fixed: "1" } }],
      executor_rules: "Any",
      roles: [expect.objectContaining({ ct_role_id: "oracle" })],
      tags: [{ Lane: "credit-adjustment" }],
      permissions: { Lane: null },
    });
    expect(
      events[0]!.detail.global_definition.lane_def.rave_agreements.credit_limit_adjustment
    ).toBe("uhCkk_pinned");
  });

  it("keeps one whose only oracle is already that agent, so an edit does not replace it", async () => {
    enqueueZomeCallMock.mockImplementation(
      answering({
        get_smart_agreement: byId(
          creditLimitAdjustment(["uhCAk_bridge"], "cla"),
          bridgingAgreement(["uhCAk_bridge"], "bridge", "Any")
        ),
      })
    );
    const w = makeWizard();
    w.formData.lane_def.rave_agreements.bridging_agreement = "bridge";
    const events = submitted(w);

    await w.handleSubmit();

    expect(callsTo(enqueueZomeCallMock, "create_smart_agreement")).toHaveLength(0);
    expect(
      events[0]!.detail.global_definition.lane_def.rave_agreements.credit_limit_adjustment
    ).toBe("cla");
  });

  it("points the definition at a bridge whose only bridging agent is the one it names", async () => {
    enqueueZomeCallMock.mockImplementation(
      answering({
        get_smart_agreement: byId(
          creditLimitAdjustment(["uhCAk_bridge"], "cla"),
          bridgingAgreement(["uhCAk_creator"], "bridge")
        ),
        create_smart_agreement: "uhCkk_pinned",
      })
    );
    const w = makeWizard();
    w.formData.lane_def.rave_agreements.bridging_agreement = "bridge";
    const events = submitted(w);

    await w.handleSubmit();

    const [copy, ...others] = callsTo(enqueueZomeCallMock, "create_smart_agreement");
    expect(others).toHaveLength(0);
    expect(bridgingAgentOf(copy.payload)).toEqual({ Authorized: ["uhCAk_bridge"] });
    expect(events[0]!.detail.global_definition.lane_def.rave_agreements).toEqual({
      credit_limit_adjustment: "cla",
      bridging_agreement: "uhCkk_pinned",
      proof_of_service: "pos",
    });
  });

  it("keeps the adjustment of a definition naming no bridge, whoever its oracle admits", async () => {
    enqueueZomeCallMock.mockImplementation(
      answering({ get_smart_agreement: creditLimitAdjustment([], "cla") })
    );
    const w = makeWizard();
    const events = submitted(w);

    await w.handleSubmit();

    expect(callsTo(enqueueZomeCallMock, "get_smart_agreement")).toHaveLength(0);
    expect(callsTo(enqueueZomeCallMock, "create_smart_agreement")).toHaveLength(0);
    expect(
      events[0]!.detail.global_definition.lane_def.rave_agreements.credit_limit_adjustment
    ).toBe("cla");
  });

  it("submits no adjustment for a definition naming none, and publishes nothing for it", async () => {
    const w = makeWizard();
    w.formData.lane_def.rave_agreements.credit_limit_adjustment = null;
    const events = submitted(w);

    await w.handleSubmit();

    expect(callsTo(enqueueZomeCallMock, "get_smart_agreement")).toHaveLength(0);
    expect(callsTo(enqueueZomeCallMock, "create_smart_agreement")).toHaveLength(0);
    expect(
      events[0]!.detail.global_definition.lane_def.rave_agreements.credit_limit_adjustment
    ).toBeNull();
  });

  it("alerts and submits nothing when the adjustment cannot be read", async () => {
    enqueueZomeCallMock.mockImplementation(
      answering({ get_smart_agreement: new Error("agreement not found") })
    );
    const w = makeWizard();
    w.formData.lane_def.rave_agreements.bridging_agreement = "bridge";
    const events = submitted(w);

    await w.handleSubmit();

    expect(events).toHaveLength(0);
    expect((globalThis as any).alert).toHaveBeenCalledWith(
      expect.stringContaining("agreement not found")
    );
  });
});

describe("global-init-wizard lane RAVEs step", () => {
  it("offers (None) for the adjustment, and choosing it leaves the definition naming none", () => {
    const w = makeWizard();
    const step = document.createElement("div");
    render(w.renderLaneRavesStep(), step);
    const adjustment = step.querySelector("sl-select") as any;
    expect(adjustment.querySelector('sl-option[value=""]')?.textContent).toBe("(None)");

    adjustment.value = "";
    adjustment.dispatchEvent(new Event("sl-change"));

    expect(w.formData.lane_def.rave_agreements.credit_limit_adjustment).toBeNull();
  });
});

describe("global-init-wizard opening on a loaded library", () => {
  it("says so when the rest of the library fails to load, and offers to load it again", async () => {
    enqueueZomeCallMock.mockImplementation(
      answering({
        get_code_templates_lib: [{ id: "uhCkk_ccl", title: "__system_credit_limit_computation" }],
        create_code_template: new Error("template refused"),
      })
    );
    const w: any = new GlobalInitWizard();

    await w.initializeWizard();

    expect((globalThis as any).alert).toHaveBeenCalledWith(
      expect.stringContaining("template refused")
    );
    expect(w.libraryLoaded).toBe(false);
  });
});

describe("global-init-wizard on a new network", () => {
  it("submits its defaults naming the library's own adjustment and bridge, and its creator as bridging agent", async () => {
    const network = new Map<string, any>();
    enqueueZomeCallMock.mockImplementation(
      answering({
        whoami: MY_PUBKEY,
        get_code_templates_lib: [],
        create_code_template: (template: any) => `uhCkk_ct_${template.title}`,
        create_smart_agreement: (payload: any) => {
          const id = `uhCkk_${network.size}`;
          network.set(id, { id, ...payload });
          return id;
        },
        get_smart_agreement: (id: string) => network.get(id),
      })
    );
    const w: any = new GlobalInitWizard();
    w.formData = await w.getDefaultGlobal();
    const loaded = (title: string) =>
      [...network.values()].find(agreement => agreement.title === title)?.id;
    const libraryLoad = network.size;
    const events = submitted(w);

    await w.handleSubmit();

    expect(libraryLoad).toBeGreaterThan(0);
    expect(network.size).toBe(libraryLoad);
    const { lane_def, system_rave_agreements, unit_recovery } = events[0]!.detail.global_definition;
    expect(lane_def.special_agents.bridging_agent.pub_key).toBe(encodeHashToBase64(MY_PUBKEY));
    expect(lane_def.rave_agreements).toEqual({
      credit_limit_adjustment: loaded("System: credit limit adjustment"),
      bridging_agreement: loaded("Lane: yolofuel network bridging"),
      proof_of_service: loaded("Lane: Collect payments then allocate"),
    });
    expect(system_rave_agreements.compute_transaction_fee.unit_fees).toEqual([]);
    expect(lane_def.special_agents.reserver).toBeUndefined();
    expect(unit_recovery).toBeNull();
  });
});

describe("global-init-wizard migration step (progenitor)", () => {
  const validMig = () => ({
    closing_notaries: ["uhCAk_n1", "uhCAk_n2"],
    closing_threshold: 2,
    upgrade_targets: ["uhC0k_t1"],
    opening_predecessors: [{ dna_hash: "uhC0k_s1", notaries: ["uhCAk_s1n"], threshold: 1 }],
  });

  it("the step is progenitor-only (steps gating — AC 5)", () => {
    const nonProgenitor: any = new GlobalInitWizard();
    expect(nonProgenitor.steps).not.toContain("migration");
    const progenitor: any = new GlobalInitWizard();
    progenitor.isProgenitorContext = true;
    expect(progenitor.steps).toContain("migration");
  });

  it("validateCurrentStep accepts a well-formed config and passes when none is set", () => {
    const w = makeWizard({ migration: validMig() });
    w.currentStep = "migration";
    expect(w.validateCurrentStep()).toBe(true);
    expect(w.validationErrors.size).toBe(0);

    // No migration config set → the existing on-chain config is left untouched (valid).
    const blank = makeWizard();
    blank.currentStep = "migration";
    expect(blank.validateCurrentStep()).toBe(true);
  });

  it("validateCurrentStep rejects each invalid MigrationConfig shape (AC 1)", () => {
    const w = makeWizard();
    w.currentStep = "migration";

    w.formData.migration = { ...validMig(), closing_threshold: 3 }; // threshold > list size
    expect(w.validateCurrentStep()).toBe(false);
    expect(w.validationErrors.has("migration-closing")).toBe(true);

    w.formData.migration = { ...validMig(), closing_threshold: 0 }; // non-empty list, M=0
    expect(w.validateCurrentStep()).toBe(false);
    expect(w.validationErrors.has("migration-closing")).toBe(true);

    w.formData.migration = { ...validMig(), upgrade_targets: ["uhC0k_t1", "uhC0k_t1"] }; // dup target
    expect(w.validateCurrentStep()).toBe(false);
    expect(w.validationErrors.has("migration-targets-dup")).toBe(true);

    w.formData.migration = {
      ...validMig(),
      opening_predecessors: [
        { dna_hash: "uhC0k_s1", notaries: ["uhCAk_a"], threshold: 1 },
        { dna_hash: "uhC0k_s1", notaries: ["uhCAk_b"], threshold: 1 }, // duplicate predecessor DNA
      ],
    };
    expect(w.validateCurrentStep()).toBe(false);
    expect(w.validationErrors.has("migration-pred-dup")).toBe(true);

    w.formData.migration = {
      ...validMig(),
      opening_predecessors: [{ dna_hash: "uhC0k_s2", notaries: ["uhCAk_a"], threshold: 2 }], // M > notaries
    };
    expect(w.validateCurrentStep()).toBe(false);
    expect(w.validationErrors.has("migration-pred-threshold-0")).toBe(true);
  });

  it("validateCurrentStep rejects blank or duplicate hashes (every blank/dup branch fires)", () => {
    const w = makeWizard();
    w.currentStep = "migration";

    w.formData.migration = { ...validMig(), closing_notaries: ["uhCAk_n1", "  "] }; // blank key
    expect(w.validateCurrentStep()).toBe(false);
    expect(w.validationErrors.has("migration-closing-keys")).toBe(true);

    w.formData.migration = { ...validMig(), closing_notaries: ["uhCAk_d", "uhCAk_d"] }; // dup key
    expect(w.validateCurrentStep()).toBe(false);
    expect(w.validationErrors.has("migration-closing-dup")).toBe(true);

    w.formData.migration = { ...validMig(), upgrade_targets: [""] }; // blank target
    expect(w.validateCurrentStep()).toBe(false);
    expect(w.validationErrors.has("migration-targets-blank")).toBe(true);

    w.formData.migration = {
      ...validMig(),
      opening_predecessors: [{ dna_hash: " ", notaries: ["uhCAk_a"], threshold: 1 }], // blank DNA
    };
    expect(w.validateCurrentStep()).toBe(false);
    expect(w.validationErrors.has("migration-pred-blank")).toBe(true);

    w.formData.migration = {
      ...validMig(),
      opening_predecessors: [{ dna_hash: "uhC0k_sx", notaries: [""], threshold: 1 }], // blank notary
    };
    expect(w.validateCurrentStep()).toBe(false);
    expect(w.validationErrors.has("migration-pred-keys-0")).toBe(true);

    w.formData.migration = {
      ...validMig(),
      opening_predecessors: [
        { dna_hash: "uhC0k_sx", notaries: ["uhCAk_d", "uhCAk_d"], threshold: 1 },
      ], // dup notary
    };
    expect(w.validateCurrentStep()).toBe(false);
    expect(w.validationErrors.has("migration-pred-keys-dup-0")).toBe(true);
  });

  it("handleSubmit carries the migration config at the TOP LEVEL when set (AC 2)", async () => {
    const w = makeWizard({ migration: validMig() });
    w.isProgenitorContext = true;
    const events: CustomEvent[] = [];
    w.addEventListener("submit", (e: CustomEvent) => events.push(e));
    await w.handleSubmit();
    expect(events).toHaveLength(1);
    expect(events[0]!.detail.migration).toEqual(validMig());
    // TOP-LEVEL, never nested in global_definition (the extern reads it at top level).
    expect(events[0]!.detail.global_definition.migration).toBeUndefined();
  });

  it("handleSubmit OMITS migration for a non-progenitor even when formData carries it (preserve-when-absent)", async () => {
    // A non-progenitor edit round-trips an existing config into formData.migration, but the
    // step is hidden and never validated — re-emitting it would bypass the extern's
    // preserve-when-absent contract, so the emit is gated on the progenitor context.
    const w = makeWizard({ migration: validMig() });
    w.isProgenitorContext = false;
    const events: CustomEvent[] = [];
    w.addEventListener("submit", (e: CustomEvent) => events.push(e));
    await w.handleSubmit();
    expect(events).toHaveLength(1);
    expect("migration" in events[0]!.detail).toBe(false);
  });

  it("opens a definition read with raw hashes, passes the migration step and submits them as b64", async () => {
    const key = (n: number) => new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(n)]);
    const dna = (n: number) => new Uint8Array([0x84, 0x2d, 0x24, ...Array(36).fill(n)]);
    // The DNA answers the oracle and every migration hash as bytes.
    const read = {
      id: "uhCkk_gd",
      ...makeForm({ oracles: { pricing_oracle: key(9) } }),
      migration: {
        closing_notaries: [key(1), key(2)],
        closing_threshold: 2,
        upgrade_targets: [dna(3)],
        opening_predecessors: [{ dna_hash: dna(4), notaries: [key(5)], threshold: 1 }],
      },
    };
    const w: any = new GlobalInitWizard();
    w.isProgenitorContext = true;
    w.formData = w.convertGlobalToInput(read);

    w.currentStep = "migration";
    const step = document.createElement("div");
    render(w.renderMigrationStep(), step);
    expect(w.validateCurrentStep()).toBe(true);
    render(w.renderConfirmationStep(), step);
    const events = submitted(w);
    await w.handleSubmit();

    expect(events[0]!.detail.migration).toEqual({
      closing_notaries: [encodeHashToBase64(key(1)), encodeHashToBase64(key(2))],
      closing_threshold: 2,
      upgrade_targets: [encodeHashToBase64(dna(3))],
      opening_predecessors: [
        {
          dna_hash: encodeHashToBase64(dna(4)),
          notaries: [encodeHashToBase64(key(5))],
          threshold: 1,
        },
      ],
    });
    expect(events[0]!.detail.global_definition.oracles).toEqual({
      pricing_oracle: encodeHashToBase64(key(9)),
    });
  });

  it("handleSubmit omits migration entirely when none is set (extern preserves the existing config)", async () => {
    const w = makeWizard();
    const events: CustomEvent[] = [];
    w.addEventListener("submit", (e: CustomEvent) => events.push(e));
    await w.handleSubmit();
    expect(events).toHaveLength(1);
    expect("migration" in events[0]!.detail).toBe(false);
  });
});
