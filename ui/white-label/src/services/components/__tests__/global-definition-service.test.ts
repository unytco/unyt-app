import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Unit tests for GlobalDefinitionService — the zome boundary the progenitor's
 * global-init wizard submits through. Mocks only the connection layer; the
 * payload-shaping (service_units strip, bridging_agreement "" → null normalize),
 * the alliance/transactor/initialize_global_definition call, the 60s read cache,
 * and the local-vs-DHT GetStrategy are exercised for real.
 */

vi.mock("../../client/connection-service", () => ({
  connectionService: { enqueueZomeCall: vi.fn() },
}));

import { connectionService } from "../../client/connection-service";
import { GlobalDefinitionService } from "../global-definition-service";
import type { NewUnit } from "../../../types/global";
import type { GlobalUnit } from "../../../types/lane";

const enqueueZomeCall = connectionService.enqueueZomeCall as ReturnType<typeof vi.fn>;

/** A minimal-but-complete GlobalDefinitionInput (shape mirrors the wizard's getDefaultGlobal). */
function makeInput(overrides: Record<string, any> = {}): any {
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
        bridging_agreement: "",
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

describe("GlobalDefinitionService.initializeGlobalDefinition", () => {
  beforeEach(() => enqueueZomeCall.mockReset());

  it("calls alliance/transactor initialize_global_definition with the assembled payload", async () => {
    enqueueZomeCall.mockResolvedValueOnce("ok");
    const svc = new GlobalDefinitionService();
    const units: NewUnit[] = [
      { definition: { unit_symbol: "ZF", unit_name: "Fuel" } as GlobalUnit, fee: null },
    ];

    const result = await svc.initializeGlobalDefinition(makeInput(), units);

    expect(result).toBe("ok");
    expect(enqueueZomeCall).toHaveBeenCalledTimes(1);
    const arg = enqueueZomeCall.mock.calls[0]![0];
    expect(arg.cap_secret).toBeNull();
    expect(arg.role_name).toBe("alliance");
    expect(arg.zome_name).toBe("transactor");
    expect(arg.fn_name).toBe("initialize_global_definition");
    // Payload is the flat { global_definition, new_unit_definitions } the extern expects.
    expect(arg.payload.new_unit_definitions).toEqual(units);
    expect(arg.payload.global_definition.system_rave_agreements.compute_credit_limit).toBe("ccl");
    expect(arg.payload.global_definition.oracles).toEqual({ pricing_oracle: null });
  });

  it("places the migration override at the TOP LEVEL only when set (the extern reads it there)", async () => {
    enqueueZomeCall.mockResolvedValueOnce("ok");
    const svc = new GlobalDefinitionService();
    const migration = {
      closing_notaries: ["uhCAk_n1"],
      closing_threshold: 1,
      upgrade_targets: ["uhC0k_t1"],
      opening_predecessors: [{ dna_hash: "uhC0k_s1", notaries: ["uhCAk_s1n"], threshold: 1 }],
    };

    await svc.initializeGlobalDefinition(makeInput(), [], migration as any);

    const payload = enqueueZomeCall.mock.calls[0]![0].payload;
    expect(payload.migration).toEqual(migration);
    expect(payload.global_definition.migration).toBeUndefined(); // never nested in global_definition
  });

  it("omits migration entirely when no override is passed (extern preserves the existing config)", async () => {
    enqueueZomeCall.mockResolvedValueOnce("ok");
    const svc = new GlobalDefinitionService();

    await svc.initializeGlobalDefinition(makeInput(), []);

    expect("migration" in enqueueZomeCall.mock.calls[0]![0].payload).toBe(false);
  });

  it("carries the definition's HOT Reserve and recovery agent through unchanged", async () => {
    enqueueZomeCall.mockResolvedValueOnce("ok");
    const svc = new GlobalDefinitionService();
    const input = makeInput();
    const reserver = { pub_key: "uhCAk_reserver", address_book_data: {} };
    input.lane_def.special_agents.reserver = reserver;
    input.unit_recovery = { agent: "uhCAk_recovery", agreement: "uhCkk_recovery" };

    await svc.initializeGlobalDefinition(input, []);

    const written = enqueueZomeCall.mock.calls[0]![0].payload.global_definition;
    expect(written.lane_def.special_agents.reserver).toEqual(reserver);
    expect(written.unit_recovery).toEqual(input.unit_recovery);
  });

  it('normalizes an empty bridging_agreement to null (never sends "")', async () => {
    enqueueZomeCall.mockResolvedValueOnce("ok");
    const svc = new GlobalDefinitionService();

    await svc.initializeGlobalDefinition(makeInput(), []);

    const laneDef = enqueueZomeCall.mock.calls[0]![0].payload.global_definition.lane_def;
    expect(laneDef.rave_agreements.bridging_agreement).toBeNull();
  });

  it("keeps a real bridging_agreement hash untouched", async () => {
    enqueueZomeCall.mockResolvedValueOnce("ok");
    const svc = new GlobalDefinitionService();
    const input = makeInput();
    input.lane_def.rave_agreements.bridging_agreement = "uhCkk_bridging";

    await svc.initializeGlobalDefinition(input, []);

    const laneDef = enqueueZomeCall.mock.calls[0]![0].payload.global_definition.lane_def;
    expect(laneDef.rave_agreements.bridging_agreement).toBe("uhCkk_bridging");
  });

  it("strips the UI-only service_units field out of lane_def before sending", async () => {
    enqueueZomeCall.mockResolvedValueOnce("ok");
    const svc = new GlobalDefinitionService();
    const input = makeInput();
    input.lane_def.service_units = [{ unit_symbol: "ZF" }];

    await svc.initializeGlobalDefinition(input, []);

    const laneDef = enqueueZomeCall.mock.calls[0]![0].payload.global_definition.lane_def;
    expect("service_units" in laneDef).toBe(false);
  });

  it("propagates a zome-call rejection to the caller", async () => {
    enqueueZomeCall.mockRejectedValueOnce(new Error("boom"));
    const svc = new GlobalDefinitionService();
    await expect(svc.initializeGlobalDefinition(makeInput(), [])).rejects.toThrow("boom");
  });
});

describe("GlobalDefinitionService.getCurrentGlobalDefinition", () => {
  beforeEach(() => enqueueZomeCall.mockReset());

  it("caches the result for repeated reads (one zome call), keyed off the network GetStrategy", async () => {
    enqueueZomeCall.mockResolvedValue({ def: 1 });
    const svc = new GlobalDefinitionService();

    const a = await svc.getCurrentGlobalDefinition();
    const b = await svc.getCurrentGlobalDefinition();

    expect(a).toEqual({ def: 1 });
    expect(b).toEqual({ def: 1 });
    expect(enqueueZomeCall).toHaveBeenCalledTimes(1);
    expect(enqueueZomeCall.mock.calls[0]![0]).toMatchObject({
      fn_name: "get_current_global_definition",
      payload: null,
    });
  });

  it("re-fetches after the cache is invalidated (e.g. post-initialize)", async () => {
    enqueueZomeCall.mockResolvedValue({ def: 1 });
    const svc = new GlobalDefinitionService();

    await svc.getCurrentGlobalDefinition();
    svc.invalidateGlobalDefCache();
    await svc.getCurrentGlobalDefinition();

    expect(enqueueZomeCall).toHaveBeenCalledTimes(2);
  });

  it("local=true bypasses the cache and requests the DHT-local GetStrategy", async () => {
    enqueueZomeCall.mockResolvedValue({ def: 1 });
    const svc = new GlobalDefinitionService();

    await svc.getCurrentGlobalDefinition(true);
    await svc.getCurrentGlobalDefinition(true);

    expect(enqueueZomeCall).toHaveBeenCalledTimes(2);
    expect(enqueueZomeCall.mock.calls[0]![0].payload).toBe("Local");
  });
});
