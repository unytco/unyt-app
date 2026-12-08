import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The agreement templates are the REAL ones globbed out of smart_agreement_library,
 * so the shipped `executor_rules` are what these tests override. A template whose
 * rules change is meant to fail here.
 */

const { enqueueZomeCallMock, MY_PUBKEY, library } = vi.hoisted(() => ({
  enqueueZomeCallMock: vi.fn(),
  MY_PUBKEY: new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]),
  library: { withoutRole: "", newPlaceholderOn: "", newPlaceholder: "" },
}));

vi.mock("../../services", () => ({
  connectionService: {
    client: { myPubKey: MY_PUBKEY },
    enqueueZomeCall: enqueueZomeCallMock,
  },
}));

vi.mock("../smart_agreement_library_reader", async importOriginal => {
  const actual = await importOriginal<typeof import("../smart_agreement_library_reader")>();
  return {
    ...actual,
    readRAVELibrary: async (allowList?: string[]) =>
      (await actual.readRAVELibrary(allowList)).map(template => ({
        ...template,
        agreements: template.agreements.map(agreement => ({
          ...agreement,
          roles: agreement.roles.filter(role => role.ct_role_id !== library.withoutRole),
          input_rules:
            template.title === library.newPlaceholderOn
              ? [
                  ...agreement.input_rules,
                  { name: "extra", instruction: { Fixed: library.newPlaceholder } },
                ]
              : agreement.input_rules,
        })),
      })),
  };
});

import { encodeHashToBase64 } from "@holochain/client";
import {
  agreementsForBridgingAgent,
  createAgreementFromRules,
  invalidateAgreementCache,
  loadAllAgreements,
  setupLanes,
} from "../init_script";
import type { LaneConfig } from "../../types/lane";
import {
  answering,
  bridgingAgentOf,
  bridgingAgreement,
  byId,
  callsTo,
  creditLimitAdjustment,
  oracleOf,
  qualificationOf,
} from "../../__test-utils__/zome-calls";
import {
  CORE_PRELOAD_TEMPLATES,
  readRAVELibrary,
  unfilledPlaceholders,
} from "../smart_agreement_library_reader";

const MY_PUBKEY_B64 = encodeHashToBase64(MY_PUBKEY);

/** The one agreement in `__system_transaction_fee_collection`. */
const FEE_AGREEMENT_TITLE = "Global: collect fee";

const CREDIT_ADJUSTMENT_TEMPLATES = [
  "__system_credit_limit_adjustment",
  "_lane_credit_limit_adjustment_unyt",
];
/** The agreements those two templates ship. */
const CREDIT_ADJUSTMENT_TITLES = [
  "System: credit limit adjustment",
  "Lane: credit limit adjustment",
];

const BRIDGING_TEMPLATES = ["_lane_bridging_unyt", "_lane_bridging_yf"];
/** The agreements those two templates ship. */
const BRIDGING_TITLES = ["Lane: blockchain bridge", "Lane: yolofuel network bridging"];

let created = 0;

beforeEach(() => {
  created = 0;
  library.withoutRole = "";
  library.newPlaceholderOn = "";
  library.newPlaceholder = "SHOULD_BE_REPLACED_WITH_SOMETHING_NEW";
  invalidateAgreementCache();
  enqueueZomeCallMock.mockReset().mockImplementation(async ({ fn_name }: { fn_name: string }) => {
    switch (fn_name) {
      case "get_code_templates_lib":
        return [];
      case "create_code_template":
      case "create_smart_agreement":
        return `uhCkk_${fn_name}_${created++}`;
      default:
        return null;
    }
  });
});

describe("loadAllAgreements: the fee collection agreement's executor", () => {
  it("names the network's creator as the authorized executor", async () => {
    await loadAllAgreements();

    const feeAgreement = callsTo(enqueueZomeCallMock, "create_smart_agreement").find(
      params => params.payload.title === FEE_AGREEMENT_TITLE
    );

    expect(feeAgreement).toBeDefined();
    expect(feeAgreement.payload.executor_rules).toEqual({ AuthorizedExecutor: MY_PUBKEY_B64 });
  });

  it("overrides the `Any` the shipped template carries", async () => {
    const { getAutomationTemplate } = await import("../smart_agreement_library_reader");
    const shipped = getAutomationTemplate("__system_transaction_fee_collection");

    expect(shipped?.agreements[0]).toMatchObject({
      title: FEE_AGREEMENT_TITLE,
      executor_rules: { Any: null },
    });
  });

  it("leaves every other agreement's own executor rules alone", async () => {
    await loadAllAgreements();

    const others = callsTo(enqueueZomeCallMock, "create_smart_agreement").filter(
      params => params.payload.title !== FEE_AGREEMENT_TITLE
    );

    expect(others.length).toBeGreaterThan(0);
    for (const params of others) {
      expect(params.payload.executor_rules).toEqual({ Any: null });
    }
  });
});

describe("loadAllAgreements: the templates a new network starts with", () => {
  it("publishes every core template, the Holofuel credit check among them", async () => {
    await loadAllAgreements();

    expect(
      callsTo(enqueueZomeCallMock, "create_code_template")
        .map(params => params.payload.title)
        .sort()
    ).toEqual([...CORE_PRELOAD_TEMPLATES].sort());
    expect(
      callsTo(enqueueZomeCallMock, "create_smart_agreement").map(params => params.payload.title)
    ).toContain("Global: credit check (HoloFuel)");
  });
});

describe("loadAllAgreements: the roles the bridging agent parks deposits as", () => {
  function published(title: string): any {
    const agreement = callsTo(enqueueZomeCallMock, "create_smart_agreement").find(
      params => params.payload.title === title
    );
    expect(agreement, title).toBeDefined();
    return agreement.payload;
  }

  it("authorizes only the network's creator, its default bridging agent", async () => {
    const depositRoles = (await readRAVELibrary(CORE_PRELOAD_TEMPLATES)).flatMap(({ agreements }) =>
      agreements.flatMap(({ title, roles }) =>
        roles
          .filter(({ ct_role_id }) => ["oracle", "bridging_agent"].includes(ct_role_id))
          .map(({ ct_role_id }) => [title, ct_role_id] as const)
      )
    );
    await loadAllAgreements();

    expect(depositRoles.map(([title]) => title).sort()).toEqual(
      [...CREDIT_ADJUSTMENT_TITLES, ...BRIDGING_TITLES].sort()
    );
    for (const [title, role] of depositRoles) {
      expect(qualificationOf(published(title), role), title).toEqual({
        Authorized: [MY_PUBKEY_B64],
      });
    }
  });

  it("leaves every other agreement's roles as its template ships them", async () => {
    const shippedRoles = new Map(
      (await readRAVELibrary(CORE_PRELOAD_TEMPLATES))
        .flatMap(({ agreements }) => agreements)
        .map(agreement => [agreement.title, structuredClone(agreement.roles)])
    );
    await loadAllAgreements();

    const others = callsTo(enqueueZomeCallMock, "create_smart_agreement").filter(
      params => ![...CREDIT_ADJUSTMENT_TITLES, ...BRIDGING_TITLES].includes(params.payload.title)
    );

    expect(others.length).toBeGreaterThan(0);
    for (const params of others) {
      expect(params.payload.roles, params.payload.title).toEqual(
        shippedRoles.get(params.payload.title)
      );
    }
  });

  it.each([
    ["oracle", CREDIT_ADJUSTMENT_TEMPLATES],
    ["bridging_agent", BRIDGING_TEMPLATES],
  ])("refuses a template with no `%s` role before writing it", async (role, templates) => {
    library.withoutRole = role;

    await expect(loadAllAgreements()).rejects.toThrow(
      new RegExp(`"(${templates.join("|")})" has no "${role}" role to authorize`)
    );

    const written = callsTo(enqueueZomeCallMock, "create_code_template").map(
      params => params.payload.title
    );
    expect(written.some(title => templates.includes(title))).toBe(false);
  });
});

const copyOf = (payload: any) => `uhCkk_copy_of_${payload.code_template_id}`;

describe("loadAllAgreements: the blockchain bridge a new network publishes", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** The `_lane_bridging_unyt` template and its agreement, as published. */
  function laneBridge() {
    const template = callsTo(enqueueZomeCallMock, "create_code_template").find(
      params => params.payload.title === "_lane_bridging_unyt"
    ).payload;
    const agreement = callsTo(enqueueZomeCallMock, "create_smart_agreement").find(
      params => params.payload.title === "Lane: blockchain bridge"
    ).payload;
    const ui = template.agreement_definition_input.properties.ui_properties.properties;
    const vault = agreement.input_rules.find((rule: any) => rule.name === "lock_vault_address");
    return { template, agreement, ui, vault: vault.instruction.Fixed };
  }

  it("names the TestNet bridge in a build that names none", async () => {
    await loadAllAgreements();

    const { template, agreement, ui, vault } = laneBridge();
    expect(vault).toBe("0xf9ca23d23e92c3d7bd08afced901df2ddb173937");
    expect(ui.transfer_out).toMatchObject({
      description: "This is used to transfer Mirror HOT into the Base Sepolia Blockchain (TestNet)",
      network_name: "Base Sepolia Blockchain (TestNet)",
      contract_address: vault,
      bridging_unit: { name: "Mock Hot Token", symbol: "HOT" },
    });
    expect(ui.transfer_in).toMatchObject({
      description: "This is used to request HOT from the Base Sepolia Blockchain (TestNet)",
      network_name: "Base Sepolia Blockchain (TestNet)",
      source_bridging_link: "https://hot-bridge.unyt.dev/lock",
      bridging_unit: { name: "Mock Hot Token", symbol: "HOT" },
    });
    expect(unfilledPlaceholders(template, agreement)).toEqual([]);
  });

  it("names the bridge a build names: MainNet's", async () => {
    const mainnetVault = "0x1111111111111111111111111111111111111111";
    vi.stubEnv("VITE_HOT_BRIDGE_URL", "https://bridge.mainnet.example");
    vi.stubEnv("VITE_HOT_LOCK_VAULT", mainnetVault);
    vi.stubEnv("VITE_ETH_NETWORK", "mainnet");

    await loadAllAgreements();

    const { template, agreement, ui, vault } = laneBridge();
    expect(vault).toBe(mainnetVault);
    expect(ui.transfer_out).toMatchObject({
      description: "This is used to transfer Mirror HOT into Ethereum",
      network_name: "Ethereum",
      contract_address: mainnetVault,
      bridging_unit: { name: "Holo Token" },
    });
    expect(ui.transfer_in).toMatchObject({
      description: "This is used to request HOT from Ethereum",
      network_name: "Ethereum",
      source_bridging_link: "https://bridge.mainnet.example/lock",
      bridging_unit: { name: "Holo Token" },
    });
    expect(unfilledPlaceholders(template, agreement)).toEqual([]);
  });

  it("publishes nothing when a template holds a placeholder the build has no value for", async () => {
    library.newPlaceholderOn = "_lane_bridging_unyt";

    await expect(loadAllAgreements()).rejects.toThrow(
      '"_lane_bridging_unyt" still holds SHOULD_BE_REPLACED_WITH_SOMETHING_NEW, which this build ' +
        "has no value for"
    );
    expect(callsTo(enqueueZomeCallMock, "create_code_template")).toEqual([]);
    expect(callsTo(enqueueZomeCallMock, "create_smart_agreement")).toEqual([]);
  });

  it("publishes the Holofuel credit check with its special agent unfilled, and no other", async () => {
    await loadAllAgreements();
    const published = callsTo(enqueueZomeCallMock, "create_smart_agreement").map(
      ({ payload }: any) => payload
    );
    const unfilled = published.filter((agreement: unknown) =>
      JSON.stringify(agreement).includes("SHOULD_BE_REPLACED_WITH_")
    );
    expect(unfilled.map((agreement: any) => agreement.title)).toEqual([
      expect.stringContaining("HoloFuel"),
    ]);
    expect(unfilledPlaceholders(unfilled)).toEqual([
      "SHOULD_BE_REPLACED_WITH_SPECIAL_AGENT_PUBKEY",
    ]);
  });

  it("refuses the special agent placeholder in any template but the Holofuel credit check", async () => {
    library.newPlaceholderOn = "_lane_bridging_unyt";
    library.newPlaceholder = "SHOULD_BE_REPLACED_WITH_SPECIAL_AGENT_PUBKEY";

    await expect(loadAllAgreements()).rejects.toThrow(
      '"_lane_bridging_unyt" still holds SHOULD_BE_REPLACED_WITH_SPECIAL_AGENT_PUBKEY'
    );
  });
});

describe("setupLanes: the lane's credit limit adjustment and bridge", () => {
  it("points the lane at ones only this agent, the bridging agent it names, parks deposits on", async () => {
    enqueueZomeCallMock.mockImplementation(
      answering({
        whoami: MY_PUBKEY,
        get_smart_agreement: byId(
          creditLimitAdjustment(["uhCAk_hot_bridge"]),
          bridgingAgreement(["uhCAk_hot_bridge"])
        ),
        create_smart_agreement: copyOf,
      })
    );
    const config = {
      id: "holo-hosting",
      displayName: "Holo Hosting",
      basic_properties: { name: "Holo Hosting" },
      unit_definitions: [],
      definition: { duration_days: 30 },
    } as unknown as LaneConfig;

    await setupLanes(
      new Map([
        ["_lane_credit_limit_adjustment_unyt_Lane: credit limit adjustment", "uhCkk_cla"],
        ["_lane_bridging_unyt_Lane: blockchain bridge", "uhCkk_bridge"],
      ]),
      config
    );

    const lane = callsTo(enqueueZomeCallMock, "initialize_lane")[0].payload.definition;
    expect(lane.special_agents.bridging_agent.pub_key).toBe(MY_PUBKEY_B64);
    const [adjustment, bridge] = callsTo(enqueueZomeCallMock, "create_smart_agreement").map(
      params => params.payload
    );
    expect(oracleOf(adjustment)).toEqual({ Authorized: [MY_PUBKEY_B64] });
    expect(bridgingAgentOf(bridge)).toEqual({ Authorized: [MY_PUBKEY_B64] });
    expect(lane.rave_agreements).toEqual({
      credit_limit_adjustment: "uhCkk_copy_of_uhCkk_ct_cla",
      bridging_agreement: "uhCkk_copy_of_uhCkk_ct_bridge",
      proof_of_service: "",
    });
  });
});

describe("agreementsForBridgingAgent", () => {
  const AGENT = "uhCAk_hot_bridge";
  const named = (bridging_agreement: string | null) => ({
    credit_limit_adjustment: "uhCkk_cla",
    bridging_agreement,
    proof_of_service: "uhCkk_pos",
  });
  function onNetwork(bridge: ReturnType<typeof bridgingAgreement>) {
    enqueueZomeCallMock.mockImplementation(
      answering({
        get_smart_agreement: byId(creditLimitAdjustment([AGENT]), bridge),
        create_smart_agreement: copyOf,
      })
    );
  }

  it.each([["Any" as const], [[]], [["uhCAk_other"]], [[AGENT, "uhCAk_other"]]])(
    "replaces a bridge whose bridging_agent is %j with a copy only that agent parks deposits on and runs",
    async bridgingAgent => {
      onNetwork(bridgingAgreement(bridgingAgent, "uhCkk_bridge", { AuthorizedExecutor: AGENT }));

      const agreements = await agreementsForBridgingAgent(named("uhCkk_bridge"), AGENT);

      const [copy, ...others] = callsTo(enqueueZomeCallMock, "create_smart_agreement");
      expect(others).toHaveLength(0);
      expect(copy.payload).toEqual({
        title: "Lane: blockchain bridge (HOT Token)",
        code_template_id: "uhCkk_ct_bridge",
        input_rules: [{ name: "cool_down_period", instruction: { Fixed: "2" } }],
        executor_rules: { AuthorizedExecutor: AGENT },
        roles: [
          expect.objectContaining({
            ct_role_id: "bridging_agent",
            qualification: { Authorized: [AGENT] },
          }),
          expect.objectContaining({ ct_role_id: "withdrawer", qualification: "Any" }),
        ],
        tags: [{ Lane: "bridging" }],
        permissions: { Lane: null },
      });
      expect(agreements).toEqual({
        credit_limit_adjustment: "uhCkk_cla",
        bridging_agreement: "uhCkk_copy_of_uhCkk_ct_bridge",
        proof_of_service: "uhCkk_pos",
      });
    }
  );

  it.each([
    ["that agent", { AuthorizedExecutor: AGENT }],
    ["anyone", "Any"],
  ])(
    "keeps a bridge whose only bridging agent is already that agent, run by %s",
    async (_, executor) => {
      onNetwork(bridgingAgreement([AGENT], "uhCkk_bridge", executor));

      expect(await agreementsForBridgingAgent(named("uhCkk_bridge"), AGENT)).toEqual(
        named("uhCkk_bridge")
      );
      expect(callsTo(enqueueZomeCallMock, "create_smart_agreement")).toHaveLength(0);
    }
  );

  it("replaces a bridge only that agent parks deposits on but another runs", async () => {
    onNetwork(bridgingAgreement([AGENT]));

    await agreementsForBridgingAgent(named("uhCkk_bridge"), AGENT);

    const [copy] = callsTo(enqueueZomeCallMock, "create_smart_agreement");
    expect(copy.payload.executor_rules).toEqual({ AuthorizedExecutor: AGENT });
    expect(bridgingAgentOf(copy.payload)).toEqual({ Authorized: [AGENT] });
  });

  it("leaves a copied bridge anyone may run open to anyone", async () => {
    onNetwork(bridgingAgreement(["uhCAk_other"], "uhCkk_bridge", "Any"));

    await agreementsForBridgingAgent(named("uhCkk_bridge"), AGENT);

    expect(callsTo(enqueueZomeCallMock, "create_smart_agreement")[0].payload.executor_rules).toBe(
      "Any"
    );
  });

  it("refuses a bridge with no `bridging_agent` role before publishing anything", async () => {
    const bridge = bridgingAgreement([AGENT]);
    enqueueZomeCallMock.mockImplementation(
      answering({
        get_smart_agreement: byId(creditLimitAdjustment(["uhCAk_other"]), {
          ...bridge,
          roles: bridge.roles.filter(role => role.ct_role_id !== "bridging_agent"),
        }),
        create_smart_agreement: copyOf,
      })
    );

    await expect(agreementsForBridgingAgent(named("uhCkk_bridge"), AGENT)).rejects.toThrow(
      '"Lane: blockchain bridge (HOT Token)" has no "bridging_agent" role to authorize'
    );
    expect(callsTo(enqueueZomeCallMock, "create_smart_agreement")).toHaveLength(0);
  });

  it.each([
    ["null", named(null)],
    ["an empty hash", named("")],
    ["nothing", { credit_limit_adjustment: "uhCkk_cla", proof_of_service: "uhCkk_pos" }],
  ])(
    "keeps the adjustment as it is, whoever its oracle admits, for a definition naming %s for its bridge",
    async (_, agreements) => {
      const agreed = await agreementsForBridgingAgent(agreements, AGENT);

      expect(agreed.credit_limit_adjustment).toBe("uhCkk_cla");
      expect(agreed.bridging_agreement).toBeNull();
      expect(enqueueZomeCallMock).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["null", { ...named("uhCkk_bridge"), credit_limit_adjustment: null }],
    ["an empty hash", { ...named("uhCkk_bridge"), credit_limit_adjustment: "" }],
    ["nothing", { bridging_agreement: "uhCkk_bridge", proof_of_service: "uhCkk_pos" }],
  ])("refuses a bridge whose definition names %s for its adjustment", async (_, agreements) => {
    await expect(agreementsForBridgingAgent(agreements, AGENT)).rejects.toThrow(
      "A bridge needs a credit limit adjustment"
    );
    expect(enqueueZomeCallMock).not.toHaveBeenCalled();
  });

  it("reads and publishes nothing for a definition naming neither", async () => {
    const neither = {
      credit_limit_adjustment: null,
      bridging_agreement: null,
      proof_of_service: "uhCkk_pos",
    };

    expect(await agreementsForBridgingAgent(neither, AGENT)).toEqual(neither);
    expect(enqueueZomeCallMock).not.toHaveBeenCalled();
  });
});

describe("createAgreementFromRules", () => {
  it("refuses an empty executor rather than falling back to the template's rules", async () => {
    await expect(createAgreementFromRules({ title: "x" } as never, "uhCkk_ct", "")).rejects.toThrow(
      "empty authorized executor"
    );

    expect(callsTo(enqueueZomeCallMock, "create_smart_agreement")).toHaveLength(0);
  });
});
