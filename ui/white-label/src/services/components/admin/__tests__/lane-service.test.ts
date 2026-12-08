import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { enqueueZomeCallMock } = vi.hoisted(() => ({ enqueueZomeCallMock: vi.fn() }));

vi.mock("../../../client/connection-service", () => ({
  connectionService: { enqueueZomeCall: enqueueZomeCallMock },
}));

vi.mock("../../../index", () => ({
  connectionService: { enqueueZomeCall: enqueueZomeCallMock },
}));

import { laneService } from "../lane-service";
import { laneDB } from "../../../db/lane-db";
import type { Lane, LaneResponse } from "../../../../types/lane";
import {
  answering,
  bridgingAgentOf,
  bridgingAgreement,
  byId,
  callsTo,
  creditLimitAdjustment,
  oracleOf,
} from "../../../../__test-utils__/zome-calls";
import {
  IN_FORCE,
  PENDING,
  inForceAnswers,
  laneWithNewest,
} from "../../../../__test-utils__/lane-in-force";

const BRIDGING_AGENT = "uhCAk_hot_bridge";

const NETWORK_AGREEMENTS: Record<string, string> = {
  uhCkk_ct_cla: "uhCkk_cla",
  uhCkk_ct_bridge: "uhCkk_bridge",
  uhCkk_ct_pos: "uhCkk_network_pos",
};

function specialAgents(bridgingAgent: string) {
  return {
    bridging_agent: { pub_key: bridgingAgent, address_book_data: {} },
    ops_accounts: [],
    service_infrastructure_account: { pub_key: "uhCAk_infra", address_book_data: {} },
  };
}

function lane(
  bridging_agreement: string | null = null,
  credit_limit_adjustment: string | null = "uhCkk_cla"
): Lane & LaneResponse {
  return {
    unit_definitions: [],
    basic_properties: { name: "Holo Hosting" },
    definition: {
      origin_id: "uhCkk_lane",
      effective_start_date: 1,
      expiration_date: 2,
      special_agents: specialAgents(BRIDGING_AGENT),
      rave_agreements: {
        credit_limit_adjustment,
        bridging_agreement,
        proof_of_service: "uhCkk_pos",
      },
      additional_special_agents: [],
      additional_rave_agreements: [],
    },
  } as unknown as Lane & LaneResponse;
}

function wizardLane(): Lane {
  const draft = laneDB.createEmptyDraft();
  draft.bridgingAgent = { pubKey: BRIDGING_AGENT, addressBookData: {} };
  return laneDB.convertDraftToLane(draft);
}

/** The lane definition the last lane write wrote. */
function writtenLane(): any {
  const [created] = callsTo(enqueueZomeCallMock, "initialize_lane").slice(-1);
  const [updated] = callsTo(enqueueZomeCallMock, "update_lane_definition").slice(-1);
  return created?.payload.definition ?? updated?.payload;
}

function pinned(): any {
  return callsTo(enqueueZomeCallMock, "create_smart_agreement")[0]?.payload;
}

function pinnedBridge(): any {
  return callsTo(enqueueZomeCallMock, "create_smart_agreement").find(
    params => params.payload.code_template_id === "uhCkk_ct_bridge"
  )?.payload;
}

beforeEach(() => {
  enqueueZomeCallMock.mockReset().mockImplementation(
    answering({
      get_code_templates_lib: [
        { id: "uhCkk_ct_cla", title: "_lane_credit_limit_adjustment_unyt" },
        { id: "uhCkk_ct_bridge", title: "_lane_bridging_unyt" },
        { id: "uhCkk_ct_pos", title: "_lane_proof_of_service" },
      ],
      get_smart_agreements_for_code_template: (template: string) => [
        { id: NETWORK_AGREEMENTS[template] },
      ],
      get_smart_agreement: byId(
        creditLimitAdjustment(["uhCAk_creator"]),
        creditLimitAdjustment(["uhCAk_creator"], "uhCkk_chosen"),
        bridgingAgreement(["uhCAk_creator"]),
        bridgingAgreement("Any", "uhCkk_chosen_bridge")
      ),
      create_smart_agreement: (payload: any) => `uhCkk_copy_of_${payload.code_template_id}`,
    })
  );
});

describe("laneService: the credit limit adjustment a lane points at", () => {
  it("a new lane points at one whose only oracle is the bridging agent it names", async () => {
    await laneService.initializeLane(lane("uhCkk_bridge"));

    expect(oracleOf(pinned())).toEqual({ Authorized: [BRIDGING_AGENT] });
    expect(pinned().code_template_id).toBe("uhCkk_ct_cla");
    expect(writtenLane().rave_agreements.credit_limit_adjustment).toBe(
      "uhCkk_copy_of_uhCkk_ct_cla"
    );
  });

  it("new special agents point the lane at one whose only oracle is the new bridging agent", async () => {
    await laneService.updateLaneSpecialAgents(
      lane("uhCkk_bridge"),
      specialAgents("uhCAk_new_bridge") as never
    );

    expect(oracleOf(pinned())).toEqual({ Authorized: ["uhCAk_new_bridge"] });
    expect(writtenLane().special_agents.bridging_agent.pub_key).toBe("uhCAk_new_bridge");
    expect(writtenLane().rave_agreements.credit_limit_adjustment).toBe(
      "uhCkk_copy_of_uhCkk_ct_cla"
    );
  });

  it("a chosen adjustment is replaced by one whose only oracle is the lane's bridging agent", async () => {
    await laneService.updateLaneAgreements(lane(), {
      credit_limit_adjustment: "uhCkk_chosen",
      bridging_agreement: "uhCkk_bridge",
      proof_of_service: "uhCkk_pos",
    });

    expect(callsTo(enqueueZomeCallMock, "get_smart_agreement")[0].payload).toBe("uhCkk_chosen");
    expect(oracleOf(pinned())).toEqual({ Authorized: [BRIDGING_AGENT] });
    expect(writtenLane().rave_agreements.credit_limit_adjustment).toBe(
      "uhCkk_copy_of_uhCkk_ct_cla"
    );
  });

  it("a lane naming no bridge keeps its adjustment through an edit of its special agents", async () => {
    await laneService.updateLaneSpecialAgents(lane(), specialAgents("uhCAk_new_bridge") as never);

    expect(callsTo(enqueueZomeCallMock, "create_smart_agreement")).toHaveLength(0);
    expect(writtenLane().rave_agreements.credit_limit_adjustment).toBe("uhCkk_cla");
  });
});

describe("laneService: the bridge a lane points at", () => {
  const LANE_COPIES = {
    credit_limit_adjustment: "uhCkk_copy_of_uhCkk_ct_cla",
    bridging_agreement: "uhCkk_copy_of_uhCkk_ct_bridge",
  };

  it("a new lane points at one only the bridging agent it names parks deposits on", async () => {
    await laneService.initializeLane(wizardLane());

    expect(bridgingAgentOf(pinnedBridge())).toEqual({ Authorized: [BRIDGING_AGENT] });
    expect(writtenLane().rave_agreements).toEqual({
      ...LANE_COPIES,
      proof_of_service: "uhCkk_network_pos",
    });
  });

  it("new special agents point the lane at one only the new bridging agent parks deposits on", async () => {
    await laneService.updateLaneSpecialAgents(
      lane("uhCkk_bridge"),
      specialAgents("uhCAk_new_bridge") as never
    );

    expect(bridgingAgentOf(pinnedBridge())).toEqual({ Authorized: ["uhCAk_new_bridge"] });
    expect(writtenLane().rave_agreements).toMatchObject(LANE_COPIES);
  });

  it("a chosen bridge is replaced by one only the lane's bridging agent parks deposits on", async () => {
    await laneService.updateLaneAgreements(lane(), {
      credit_limit_adjustment: "uhCkk_cla",
      bridging_agreement: "uhCkk_chosen_bridge",
      proof_of_service: "uhCkk_pos",
    });

    expect(bridgingAgentOf(pinnedBridge())).toEqual({ Authorized: [BRIDGING_AGENT] });
    expect(writtenLane().rave_agreements).toMatchObject(LANE_COPIES);
  });
});

describe("laneService: the window a lane from the wizard is written with", () => {
  const NOW_MS = 1_793_491_200_000;

  afterEach(() => vi.restoreAllMocks());

  it("runs thirty days from when it is made", async () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW_MS);

    await laneService.initializeLane(wizardLane());

    expect(writtenLane().effective_start_date).toBe(NOW_MS * 1000);
    expect(writtenLane().expiration_date).toBe(NOW_MS * 1000 + 2_592_000_000_000);
  });
});

describe("laneService: a lane naming no credit limit adjustment or bridge", () => {
  const NEITHER = {
    credit_limit_adjustment: null,
    bridging_agreement: null,
    proof_of_service: "uhCkk_pos",
  };

  it("creating it publishes no copy and still names neither", async () => {
    await laneService.initializeLane(lane(null, null));

    expect(callsTo(enqueueZomeCallMock, "get_smart_agreement")).toHaveLength(0);
    expect(callsTo(enqueueZomeCallMock, "create_smart_agreement")).toHaveLength(0);
    expect(writtenLane().rave_agreements).toEqual(NEITHER);
  });

  it("an edit of its special agents publishes no copy and still names neither", async () => {
    await laneService.updateLaneSpecialAgents(
      lane(null, null),
      specialAgents("uhCAk_new_bridge") as never
    );

    expect(callsTo(enqueueZomeCallMock, "get_smart_agreement")).toHaveLength(0);
    expect(callsTo(enqueueZomeCallMock, "create_smart_agreement")).toHaveLength(0);
    expect(writtenLane().rave_agreements).toEqual(NEITHER);
  });

  it("an edit of its agreements that keeps neither publishes no copy", async () => {
    await laneService.updateLaneAgreements(lane(null, null), NEITHER);

    expect(callsTo(enqueueZomeCallMock, "get_smart_agreement")).toHaveLength(0);
    expect(callsTo(enqueueZomeCallMock, "create_smart_agreement")).toHaveLength(0);
    expect(writtenLane().rave_agreements).toEqual(NEITHER);
  });
});

describe("laneService: units a lane gains", () => {
  it("adds units through add_global_units, naming the lane", async () => {
    await laneService.addUnitsToLane("uhCkk_lane", []);

    expect(callsTo(enqueueZomeCallMock, "add_global_units")[0].payload).toEqual({
      lane_origin_id: "uhCkk_lane",
      unit_definitions: [],
    });
  });
});

describe("laneService: a lane's settings in force", () => {
  it("refuses a version whose record holds no content, rather than reading it as none", async () => {
    const answers = inForceAnswers({ [PENDING]: IN_FORCE });
    enqueueZomeCallMock.mockImplementation(
      answering({
        ...answers,
        hdk_must_get_valid_record: (hash: Uint8Array) => ({
          ...answers.hdk_must_get_valid_record(hash),
          entry: { NotStored: null },
        }),
      })
    );

    await expect(laneService.laneInForce(laneWithNewest(PENDING))).rejects.toThrow(
      /holds no content/
    );
  });
});
