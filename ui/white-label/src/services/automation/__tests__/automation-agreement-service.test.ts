import { describe, it, expect, vi, beforeEach } from "vitest";

const { enqueueZomeCallMock, loadAllAgreementsMock, MY_PUBKEY } = vi.hoisted(() => ({
  enqueueZomeCallMock: vi.fn(),
  loadAllAgreementsMock: vi.fn(),
  MY_PUBKEY: new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]),
}));

vi.mock("../../client/connection-service", () => ({
  connectionService: { enqueueZomeCall: enqueueZomeCallMock },
}));

vi.mock("../../../services", () => ({
  connectionService: { enqueueZomeCall: enqueueZomeCallMock },
}));

vi.mock("../../../utils/init_script", async importOriginal => ({
  ...(await importOriginal<typeof import("../../../utils/init_script")>()),
  loadAllAgreements: loadAllAgreementsMock,
}));

import { automationAgreementService } from "../automation-agreement-service";
import { loadHotBridgeTemplate } from "../hot-bridge-agreement-data";
import { loadHf2InfraTemplate } from "../hf2infra-bridge-agreement-data";
import type { LaneConfig } from "../../../types/lane";
import type { RAVETemplate } from "../../../utils/smart_agreement_library_reader";
import {
  answering,
  bridgingAgentOf,
  bridgingAgreement,
  byId,
  callsTo,
  creditLimitAdjustment,
  oracleOf,
} from "../../../__test-utils__/zome-calls";

const EXECUTOR = "uhCAk_bridging_agent";

function role(ct_role_id: string, qualification: unknown) {
  return { ct_role_id, display_name: ct_role_id, description: ct_role_id, qualification };
}

function bridgeTemplate(
  roles = [role("bridging_agent", { Authorized: [] }), role("withdrawer", { Any: null })]
) {
  return {
    title: "_lane_bridging_unyt",
    template: { title: "_lane_bridging_unyt" },
    agreements: [
      {
        title: "Lane: blockchain bridge",
        input_rules: [],
        roles,
        executor_rules: { Any: null },
        tags: [],
      },
    ],
  } as unknown as RAVETemplate;
}

const raveTemplate = bridgeTemplate();

function unfilledTemplate() {
  const template = bridgeTemplate();
  (template.template as any).agreement_definition_input = {
    transfer_in: { source_bridging_link: "SHOULD_BE_REPLACED_WITH_LOCK_PAGE_URL" },
  };
  template.agreements[0]!.input_rules = [
    {
      name: "lock_vault_address",
      instruction: { Fixed: "SHOULD_BE_REPLACED_WITH_LOCK_VAULT_ADDRESS" },
    },
  ] as any;
  return template;
}

/** `template` with every library placeholder filled. */
function filled(template: RAVETemplate): RAVETemplate {
  return JSON.parse(
    JSON.stringify(template).replace(/SHOULD_BE_REPLACED_WITH_[A-Z0-9_]*/g, "filled")
  );
}

const NEWEST = {
  id: "uhCkk_newest",
  lane_def: {
    effective_start_date: 1,
    expiration_date: 2,
    special_agents: {
      bridging_agent: { pub_key: "uhCAk_old", address_book_data: {} },
      reserver: { pub_key: "uhCAk_reserver", address_book_data: {} },
    },
    rave_agreements: { credit_limit_adjustment: "uhCkk_cla", bridging_agreement: null },
    service_units: { "0": "uhCkk_unit" },
  },
  oracles: { pricing_oracle: "uhCAk_oracle" },
  system_rave_agreements: { compute_credit_limit: "uhCkk_ccl" },
};

beforeEach(() => {
  enqueueZomeCallMock
    .mockReset()
    .mockImplementation(async ({ fn_name }: { fn_name: string }) =>
      fn_name === "create_code_template" ? "uhCkk_ct" : "uhCkk_agreement"
    );
});

describe("createBridgeAgreement", () => {
  it("names the bridging agent as the authorized executor, overriding the template", async () => {
    const result = await automationAgreementService.createBridgeAgreement(raveTemplate, EXECUTOR);

    const agreementCall = enqueueZomeCallMock.mock.calls
      .map(([params]) => params)
      .find(params => params.fn_name === "create_smart_agreement");

    expect(agreementCall.payload).toEqual({
      title: "Lane: blockchain bridge",
      input_rules: [],
      roles: [
        role("bridging_agent", { Authorized: [EXECUTOR] }),
        role("withdrawer", { Any: null }),
      ],
      tags: [],
      code_template_id: "uhCkk_ct",
      executor_rules: { AuthorizedExecutor: EXECUTOR },
    });
    expect(result).toEqual({ codeTemplateId: "uhCkk_ct", agreementId: "uhCkk_agreement" });
  });

  it("authorizes the bridging agent alone on a bridge patched for another network", async () => {
    await automationAgreementService.createBridgeAgreementWithPatch(raveTemplate, EXECUTOR, {
      source_bridging_agent: "uhCAk_infra",
    });

    expect(
      bridgingAgentOf(callsTo(enqueueZomeCallMock, "create_smart_agreement")[0].payload)
    ).toEqual({ Authorized: [EXECUTOR] });
  });

  it("refuses a template with no `bridging_agent` role before writing it", async () => {
    await expect(
      automationAgreementService.createBridgeAgreement(
        bridgeTemplate([role("withdrawer", { Any: null })]),
        EXECUTOR
      )
    ).rejects.toThrow('"_lane_bridging_unyt" has no "bridging_agent" role to authorize');

    expect(enqueueZomeCallMock).not.toHaveBeenCalled();
  });

  it("refuses a template the network setup has not filled, before writing it", async () => {
    await expect(
      automationAgreementService.createBridgeAgreement(unfilledTemplate(), EXECUTOR)
    ).rejects.toThrow(
      '"_lane_bridging_unyt" still holds SHOULD_BE_REPLACED_WITH_LOCK_PAGE_URL, ' +
        "SHOULD_BE_REPLACED_WITH_LOCK_VAULT_ADDRESS. " +
        "The network setup (unyt_cli progenitor holofuel setup) fills and publishes it."
    );

    expect(enqueueZomeCallMock).not.toHaveBeenCalled();
  });

  it("publishes the same template once the network setup has filled it", async () => {
    await automationAgreementService.createBridgeAgreement(filled(unfilledTemplate()), EXECUTOR);

    expect(callsTo(enqueueZomeCallMock, "create_smart_agreement")).toHaveLength(1);
  });
});

/** A network holding the credit limit adjustment `uhCkk_cla`, which answers back every
 * agreement created on it. */
function onNetwork(answers: Record<string, unknown>) {
  const network = new Map<string, unknown>([["uhCkk_cla", creditLimitAdjustment([EXECUTOR])]]);
  enqueueZomeCallMock.mockImplementation(
    answering({
      create_code_template: "uhCkk_ct",
      create_smart_agreement: (payload: any) => {
        const id = `uhCkk_agreement_${network.size}`;
        network.set(id, { id, ...payload });
        return id;
      },
      get_smart_agreement: (id: string) => network.get(id),
      ...answers,
    })
  );
}

describe("the bridge setup cards", () => {
  it.each([
    ["HOT", loadHotBridgeTemplate],
    ["HF to Infra", loadHf2InfraTemplate],
  ])(
    "publish the shipped %s bridge, filled, taking deposits only from its bridging agent",
    async (_, load) => {
      await automationAgreementService.createBridgeAgreement(filled(load()), EXECUTOR);

      const [bridge] = callsTo(enqueueZomeCallMock, "create_smart_agreement");
      expect(bridgingAgentOf(bridge.payload)).toEqual({ Authorized: [EXECUTOR] });
      expect(bridge.payload.executor_rules).toEqual({ AuthorizedExecutor: EXECUTOR });
    }
  );
});

describe("setupLaneWithNewBridge", () => {
  it("publishes one bridge, which only the bridging agent parks deposits on, and points the lane at it", async () => {
    onNetwork({ whoami: MY_PUBKEY });
    loadAllAgreementsMock.mockResolvedValue(
      new Map([["_lane_credit_limit_adjustment_unyt_Lane: credit limit adjustment", "uhCkk_cla"]])
    );
    const config = {
      unit_definitions: [],
      basic_properties: { name: "Holo Hosting" },
      definition: { duration_days: 30 },
    } as unknown as LaneConfig;

    const { agreementId } = await automationAgreementService.setupLaneWithNewBridge(
      raveTemplate,
      config,
      EXECUTOR
    );

    const published = callsTo(enqueueZomeCallMock, "create_smart_agreement");
    expect(published).toHaveLength(1);
    expect(bridgingAgentOf(published[0].payload)).toEqual({ Authorized: [EXECUTOR] });
    const lane = callsTo(enqueueZomeCallMock, "initialize_lane")[0].payload.definition;
    expect(lane.special_agents.bridging_agent.pub_key).toBe(EXECUTOR);
    expect(lane.rave_agreements.bridging_agreement).toBe(agreementId);
  });
});

describe("setupHfBridgeWithGlobal", () => {
  it("publishes one bridge, which only the bridging agent parks deposits on, and points the definition at it", async () => {
    onNetwork({ get_latest_global_definition: NEWEST });

    const { agreementId } = await automationAgreementService.setupHfBridgeWithGlobal(
      raveTemplate,
      EXECUTOR,
      "uhCAk_infra",
      "uhC0k_infra_dna"
    );

    const published = callsTo(enqueueZomeCallMock, "create_smart_agreement");
    expect(published).toHaveLength(1);
    expect(bridgingAgentOf(published[0].payload)).toEqual({ Authorized: [EXECUTOR] });
    expect(
      callsTo(enqueueZomeCallMock, "initialize_global_definition")[0].payload.global_definition
        .lane_def.rave_agreements
    ).toEqual({ credit_limit_adjustment: "uhCkk_cla", bridging_agreement: agreementId });
  });
});

describe("updateGlobalBridging", () => {
  /** Already admits and runs under `EXECUTOR` alone, so `updateGlobalBridging` keeps it. */
  const BRIDGE = bridgingAgreement([EXECUTOR], "uhCkk_agreement", {
    AuthorizedExecutor: EXECUTOR,
  });

  function written(): any {
    return callsTo(enqueueZomeCallMock, "initialize_global_definition")[0];
  }

  /**
   * This is a read-modify-write of the global definition, so it builds on the
   * newest. Building on the one in force would rewrite settings a pending change
   * has already replaced, and the write would put that change back as it was.
   */
  it("builds its rewrite on the newest definition, never on the one in force", async () => {
    enqueueZomeCallMock.mockImplementation(
      answering({
        get_latest_global_definition: NEWEST,
        get_smart_agreement: byId(creditLimitAdjustment([EXECUTOR]), BRIDGE),
      })
    );

    await automationAgreementService.updateGlobalBridging(EXECUTOR, "uhCkk_agreement");

    const asked = enqueueZomeCallMock.mock.calls.map(([params]) => params.fn_name);
    expect(asked).toContain("get_latest_global_definition");
    expect(asked).not.toContain("get_current_global_definition");

    const write = written();
    expect(write.payload.global_definition.lane_def.special_agents.bridging_agent.pub_key).toBe(
      EXECUTOR
    );
    expect(write.payload.global_definition.lane_def.rave_agreements.bridging_agreement).toBe(
      "uhCkk_agreement"
    );
  });

  it("carries the network's HOT Reserve and recovery agent through unchanged", async () => {
    const unit_recovery = { agent: "uhCAk_recovery", agreement: "uhCkk_recovery" };
    enqueueZomeCallMock.mockImplementation(
      answering({
        get_latest_global_definition: { ...NEWEST, unit_recovery },
        get_smart_agreement: byId(creditLimitAdjustment([EXECUTOR]), BRIDGE),
      })
    );

    await automationAgreementService.updateGlobalBridging(EXECUTOR, "uhCkk_agreement");

    expect(written().payload.global_definition.lane_def.special_agents.reserver).toEqual(
      NEWEST.lane_def.special_agents.reserver
    );
    expect(written().payload.global_definition.unit_recovery).toEqual(unit_recovery);
  });

  it("points the definition at a credit limit adjustment whose only oracle is the agent it names", async () => {
    enqueueZomeCallMock.mockImplementation(
      answering({
        get_latest_global_definition: NEWEST,
        get_smart_agreement: byId(creditLimitAdjustment(["uhCAk_old"]), BRIDGE),
        create_smart_agreement: "uhCkk_pinned",
      })
    );

    await automationAgreementService.updateGlobalBridging(EXECUTOR, "uhCkk_agreement");

    const pinned = callsTo(enqueueZomeCallMock, "create_smart_agreement")[0].payload;
    expect(oracleOf(pinned)).toEqual({ Authorized: [EXECUTOR] });
    expect(pinned.code_template_id).toBe("uhCkk_ct_cla");
    expect(
      written().payload.global_definition.lane_def.rave_agreements.credit_limit_adjustment
    ).toBe("uhCkk_pinned");
  });

  it("replaces one that also admits another oracle, so that agent is the only one", async () => {
    enqueueZomeCallMock.mockImplementation(
      answering({
        get_latest_global_definition: NEWEST,
        get_smart_agreement: byId(creditLimitAdjustment([EXECUTOR, "uhCAk_other"]), BRIDGE),
        create_smart_agreement: "uhCkk_pinned",
      })
    );

    await automationAgreementService.updateGlobalBridging(EXECUTOR, "uhCkk_agreement");

    const pinned = callsTo(enqueueZomeCallMock, "create_smart_agreement")[0].payload;
    expect(oracleOf(pinned)).toEqual({ Authorized: [EXECUTOR] });
    expect(pinned.executor_rules).toBe("Any");
    expect(
      written().payload.global_definition.lane_def.rave_agreements.credit_limit_adjustment
    ).toBe("uhCkk_pinned");
  });

  it("points the definition at a copy of a bridge that admits any bridging agent", async () => {
    enqueueZomeCallMock.mockImplementation(
      answering({
        get_latest_global_definition: NEWEST,
        get_smart_agreement: byId(
          creditLimitAdjustment([EXECUTOR]),
          bridgingAgreement("Any", "uhCkk_agreement")
        ),
        create_smart_agreement: "uhCkk_pinned",
      })
    );

    await automationAgreementService.updateGlobalBridging(EXECUTOR, "uhCkk_agreement");

    const pinned = callsTo(enqueueZomeCallMock, "create_smart_agreement")[0].payload;
    expect(bridgingAgentOf(pinned)).toEqual({ Authorized: [EXECUTOR] });
    expect(pinned.code_template_id).toBe("uhCkk_ct_bridge");
    expect(written().payload.global_definition.lane_def.rave_agreements.bridging_agreement).toBe(
      "uhCkk_pinned"
    );
  });

  it("keeps a credit limit adjustment whose only oracle is already that agent", async () => {
    enqueueZomeCallMock.mockImplementation(
      answering({
        get_latest_global_definition: NEWEST,
        get_smart_agreement: byId(creditLimitAdjustment([EXECUTOR]), BRIDGE),
      })
    );

    await automationAgreementService.updateGlobalBridging(EXECUTOR, "uhCkk_agreement");

    expect(callsTo(enqueueZomeCallMock, "create_smart_agreement")[0]).toBeUndefined();
    expect(
      written().payload.global_definition.lane_def.rave_agreements.credit_limit_adjustment
    ).toBe("uhCkk_cla");
  });
});

describe("createLane", () => {
  const config = {
    unit_definitions: [],
    basic_properties: { name: "Holo Hosting" },
    definition: { duration_days: 30 },
  } as unknown as LaneConfig;
  const libraryIds = new Map([
    ["_lane_credit_limit_adjustment_unyt_Lane: credit limit adjustment", "uhCkk_cla"],
  ]);

  it("points the lane at a credit limit adjustment and bridge only the bridging agent it names parks deposits on", async () => {
    enqueueZomeCallMock.mockImplementation(
      answering({
        whoami: MY_PUBKEY,
        get_smart_agreement: byId(
          creditLimitAdjustment(["uhCAk_creator"]),
          bridgingAgreement(["uhCAk_creator"])
        ),
        create_smart_agreement: (payload: any) => `uhCkk_copy_of_${payload.code_template_id}`,
      })
    );

    await automationAgreementService.createLane(config, EXECUTOR, "uhCkk_bridge", libraryIds);

    const [adjustment, bridge] = callsTo(enqueueZomeCallMock, "create_smart_agreement").map(
      params => params.payload
    );
    expect(oracleOf(adjustment)).toEqual({ Authorized: [EXECUTOR] });
    expect(bridgingAgentOf(bridge)).toEqual({ Authorized: [EXECUTOR] });
    const lane = callsTo(enqueueZomeCallMock, "initialize_lane")[0].payload.definition;
    expect(lane.special_agents.bridging_agent.pub_key).toBe(EXECUTOR);
    expect(lane.rave_agreements).toEqual({
      credit_limit_adjustment: "uhCkk_copy_of_uhCkk_ct_cla",
      bridging_agreement: "uhCkk_copy_of_uhCkk_ct_bridge",
      proof_of_service: "",
    });
  });
});
