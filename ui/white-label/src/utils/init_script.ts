import { encodeHashToBase64 } from "@holochain/client";
import { connectionService } from "../services";
import { TTLCache } from "../services/ttl-cache";
import type { CommonRAVEAgreements, LaneConfig } from "../types/lane";
import type { CodeTemplate, SmartAgreementInput } from "../types/templates";
import { IS_RIDESHARE_RELEASE, RIDESHARE_NETWORK_NAMES } from "./conts";
import { MICROSECONDS_PER_DAY } from "./definition-window";
import { getSelectedConfigs } from "./lane_config_loader";
import {
  readRAVELibrary,
  unfilledPlaceholders,
  CORE_PRELOAD_TEMPLATES,
  CONDITIONAL_TEMPLATES,
  FEE_COLLECTION_TEMPLATE,
  type RAVETemplate,
} from "./smart_agreement_library_reader";
import { withBridgeValues } from "../services/bridge-values";

/**
 * Setup all lanes from the selected configuration group
 * If customConfig is provided, only that config is setup
 * Otherwise, all configs from the selected group are setup
 */
export const setupLanes = async (agreementIds: Map<string, string>, customConfig?: LaneConfig) => {
  let configs: LaneConfig[];

  if (customConfig) {
    // If a custom config is provided, use only that one
    configs = [customConfig];
  } else {
    // Get all configs from the selected group
    configs = getSelectedConfigs();
    if (configs.length === 0) {
      throw new Error("No lane configuration selected. Please select a configuration first.");
    }
  }

  // console.log(`Setting up ${configs.length} lane(s)...`);

  // whoami once and pass to all lanes to avoid N whoami calls (zome returns AgentPubKey; normalize to B64)
  const meRaw = await connectionService.enqueueZomeCall({
    cap_secret: null,
    role_name: "alliance",
    zome_name: "transactor",
    fn_name: "whoami",
    payload: null,
  });
  const me: string = encodeHashToBase64(meRaw as Uint8Array);

  // Setup all lanes in parallel (each lane only reads from agreementIds, no shared mutation)
  await Promise.all(configs.map(config => setupSingleLane(agreementIds, config, me)));

  // console.log(`Successfully initialized ${configs.length} lane(s)`);
};

/**
 * Setup a single lane with the given configuration
 * (Internal function - use setupLanes for public API)
 * @param me - Agent pub key from whoami (passed from setupLanes to avoid N whoami calls)
 */
const setupSingleLane = async (
  agreementIds: Map<string, string>,
  config: LaneConfig,
  me: string
) => {
  // get with partial string match
  let lane_proof_of_service = agreementIds.get(
    "_lane_proof_of_service_Lane: Collect payments then allocate"
  );
  // console.log("lane_proof_of_service", config);
  // check if a display name if found
  let rideshareNetworkName = RIDESHARE_NETWORK_NAMES.find(name =>
    config?.displayName?.includes(name)
  );
  if (rideshareNetworkName) {
    // create a new agreement for the rideshare network
    // console.log("Creating new agreement for", rideshareNetworkName);
    lane_proof_of_service = agreementIds.get(
      `_lane_proof_of_service_rideshare_${rideshareNetworkName}: Proof of Service`
    );
  }
  const credit_limit_adjustment = agreementIds.get(
    "_lane_credit_limit_adjustment_unyt_Lane: credit limit adjustment"
  );
  const bridging_agreement = agreementIds.get("_lane_bridging_unyt_Lane: blockchain bridge");

  console.log("========================================");
  console.log("Using lane configuration:", config.displayName);
  console.log("Config ID:", config.id);
  console.log("Network Name:", config.basic_properties.name);
  console.log("Units:", config.unit_definitions.map(u => u.unit_symbol).join(", "));
  console.log("========================================");

  // Calculate expiration date based on duration_days from config
  const durationInMicroseconds = config.definition.duration_days * MICROSECONDS_PER_DAY;

  const newLanePayload = {
    unit_definitions: config.unit_definitions,
    basic_properties: {
      ...config.basic_properties,
      lane_editors: [me],
    },
    definition: {
      origin_id: "",
      definition_hash: "",
      effective_start_date: Date.now() * 1000,
      expiration_date: Date.now() * 1000 + durationInMicroseconds,
      service_units: {},
      special_agents: {
        bridging_agent: {
          pub_key: me,
          address_book_data: {},
        },
        ops_accounts: [],
        service_infrastructure_account: {
          pub_key: me,
          address_book_data: {},
        },
      },
      rave_agreements: await agreementsForBridgingAgent(
        {
          credit_limit_adjustment: credit_limit_adjustment || null,
          bridging_agreement: bridging_agreement || null,
          proof_of_service: lane_proof_of_service || "",
        },
        me
      ),
      additional_special_agents: [],
      additional_rave_agreements: [],
    },
  };
  // console.log("Initializing Lane with payload:", newLanePayload);
  // create the lane
  const result = await connectionService.enqueueZomeCall({
    cap_secret: null,
    role_name: "alliance",
    zome_name: "transactor",
    fn_name: "initialize_lane",
    payload: newLanePayload,
  });
  console.log("Lane initialized", result);
};

function getPreloadList(): string[] {
  const list = [...CORE_PRELOAD_TEMPLATES];
  if (IS_RIDESHARE_RELEASE()) {
    list.push(...CONDITIONAL_TEMPLATES.rideshare);
  }
  return list;
}

const AGREEMENT_CACHE_KEY = "all";
const AGREEMENT_CACHE_TTL_MS = 30_000;

const _agreementCache = new TTLCache<Map<string, string>>(AGREEMENT_CACHE_TTL_MS, 1);

export function invalidateAgreementCache(): void {
  _agreementCache.invalidate();
}

export const loadAllAgreements = async (
  existingLibrary?: CodeTemplate[]
): Promise<Map<string, string>> => {
  const cached = _agreementCache.get(AGREEMENT_CACHE_KEY);
  if (cached) return new Map(cached);

  const existing = _agreementCache.getInFlight(AGREEMENT_CACHE_KEY);
  if (existing) return existing.then(r => new Map(r));

  const gen = _agreementCache.gen;
  const promise = (async () => {
    const agreementIds = new Map<string, string>();

    const library: CodeTemplate[] =
      existingLibrary ??
      (await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_code_templates_lib",
        payload: null,
      }));

    console.debug("Got library:", library);
    const raveTemplates = (await readRAVELibrary(getPreloadList())).map(withBridgeValues);

    // Create template configs from the rave library templates
    const templates: TemplateConfig[] = raveTemplates.map(
      ({ title, template, agreements }: RAVETemplate) => ({
        check: async (lib: CodeTemplate[]) => {
          const existingTemplate = lib.find(t => t.title === title);
          if (existingTemplate) {
            // console.log(`Checking template: ${title}`);
            // Get smart agreements for this code template
            const smartAgreements = await connectionService.enqueueZomeCall({
              cap_secret: null,
              role_name: "alliance",
              zome_name: "transactor",
              fn_name: "get_smart_agreements_for_code_template",
              payload: existingTemplate.id,
            });
            if (smartAgreements && smartAgreements.length > 0) {
              smartAgreements.forEach((agreement: any) => {
                const combinedKey = `${title}_${agreement.title}`;
                agreementIds.set(combinedKey, agreement.id);
                // console.log(`Stored agreement: ${combinedKey} -> ${agreement.id}`);
              });
              // Keep first agreement with just template title for backward compatibility
              agreementIds.set(title, smartAgreements[0].id);
            }
            return true;
          }
          return false;
        },
        template,
        agreements,
        setIds: (ids: Array<{ title: string; id: string }>) => {
          ids.forEach(({ title: agreementTitle, id }) => {
            const combinedKey = `${title}_${agreementTitle}`;
            agreementIds.set(combinedKey, id);
            // console.log(`Stored agreement: ${combinedKey} -> ${id}`);
          });
          // Keep first agreement with just template title for backward compatibility
          const firstAgreement = ids[0];
          if (firstAgreement) {
            agreementIds.set(title, firstAgreement.id);
          }
        },
      })
    );

    // Run all "check" calls in parallel (get_smart_agreements_for_code_template per existing template)
    const checkResults = await Promise.all(
      templates.map(async ({ check, template, agreements, setIds }) => ({
        existed: await check(library),
        template,
        agreements,
        setIds,
      }))
    );

    const unfillable = checkResults.flatMap(({ existed, template, agreements }) => {
      const unfilled = unfilledPlaceholders(template, agreements).filter(
        placeholder => !PUBLISHED_UNFILLED.get(template.title)?.includes(placeholder)
      );
      return existed || unfilled.length === 0
        ? []
        : [`"${template.title}" still holds ${unfilled.join(", ")}`];
    });
    if (unfillable.length > 0) {
      throw new Error(`${unfillable.join("; ")}, which this build has no value for`);
    }

    // Create missing templates/agreements sequentially (each create has internal ordering)
    for (const { existed, template, agreements, setIds } of checkResults) {
      if (!existed) {
        const createdAgreements = await createTemplateAndAgreement(template, agreements);
        setIds(createdAgreements);
      }
    }

    _agreementCache.set(AGREEMENT_CACHE_KEY, agreementIds, gen);
    return agreementIds;
  })();

  _agreementCache.setInFlight(AGREEMENT_CACHE_KEY, promise);
  try {
    return await promise;
  } finally {
    _agreementCache.deleteInFlight(AGREEMENT_CACHE_KEY);
  }
};

interface TemplateConfig {
  check: (lib: any[]) => Promise<boolean>;
  template: CodeTemplate;
  agreements: Omit<SmartAgreementInput, "code_template">[];
  setIds: (ids: Array<{ title: string; id: string }>) => void;
}

/** `executorAgentKey` fixes the `AuthorizedExecutor`, which is settled when the
 * agreement is created and never afterwards. Without one the template's own
 * `executor_rules` stand. */
export async function createAgreementFromRules(
  agreementRules: Omit<SmartAgreementInput, "code_template">,
  codeTemplateId: string,
  executorAgentKey?: string
): Promise<string> {
  assertNamedExecutor(executorAgentKey);
  return connectionService.enqueueZomeCall({
    cap_secret: null,
    role_name: "alliance",
    zome_name: "transactor",
    fn_name: "create_smart_agreement",
    payload: {
      ...agreementRules,
      code_template_id: codeTemplateId,
      ...(executorAgentKey ? { executor_rules: { AuthorizedExecutor: executorAgentKey } } : {}),
    },
  });
}

function assertNamedExecutor(executorAgentKey: string | undefined) {
  if (executorAgentKey !== undefined && executorAgentKey.trim() === "") {
    throw new Error("An agreement cannot be created with an empty authorized executor");
  }
}

export function authorizeRole(
  roles: SmartAgreementInput["roles"],
  roleId: string,
  agentKey: string,
  owner: string
): SmartAgreementInput["roles"] {
  if (!roles.some(role => role.ct_role_id === roleId)) {
    throw new Error(`"${owner}" has no "${roleId}" role to authorize`);
  }
  return roles.map(role =>
    role.ct_role_id === roleId ? { ...role, qualification: { Authorized: [agentKey] } } : role
  );
}

/** Reads `agreementId` now, and answers how a definition names it: as it is when `roleId`
 * admits the bridging agent alone and any executor it names is that agent, or by publishing a
 * copy that does. */
async function pinToBridgingAgent(
  agreementId: string,
  roleId: string,
  bridgingAgentKey: string
): Promise<() => Promise<string>> {
  const current: SmartAgreementInput = await connectionService.enqueueZomeCall({
    cap_secret: null,
    role_name: "alliance",
    zome_name: "transactor",
    fn_name: "get_smart_agreement",
    payload: agreementId,
  });
  const { title, code_template_id, input_rules, executor_rules, roles, tags, permissions } =
    current;
  const authorized = roles.find(role => role.ct_role_id === roleId)?.qualification?.["Authorized"];
  const executor =
    typeof executor_rules === "object" ? executor_rules?.AuthorizedExecutor : undefined;
  if (
    authorized?.length === 1 &&
    authorized[0] === bridgingAgentKey &&
    (executor === undefined || executor === bridgingAgentKey)
  ) {
    return async () => agreementId;
  }
  const copy = {
    title,
    code_template_id,
    input_rules,
    executor_rules,
    roles: authorizeRole(roles, roleId, bridgingAgentKey, title),
    tags,
    permissions,
  };
  return () =>
    createAgreementFromRules(
      copy,
      code_template_id,
      executor === undefined ? undefined : bridgingAgentKey
    );
}

/**
 * The bridging agent parks every deposit proof on each agreement the definition names, as the
 * adjustment's `oracle` and the bridge's `bridging_agent`, and runs it. So each admits that
 * agent alone, and names it as executor when it names one. An agreement that already does is
 * kept, since a copy starts with no previous run to add deposits to. With no bridge nothing is
 * parked, so the adjustment is kept as it is: a reserver's total rides on that instance.
 */
export async function agreementsForBridgingAgent(
  agreements: CommonRAVEAgreements,
  bridgingAgentKey: string
): Promise<CommonRAVEAgreements> {
  const { credit_limit_adjustment, bridging_agreement } = agreements;
  if (!bridging_agreement) {
    return {
      ...agreements,
      credit_limit_adjustment: credit_limit_adjustment || null,
      bridging_agreement: null,
    };
  }
  if (!credit_limit_adjustment) {
    throw new Error("A bridge needs a credit limit adjustment to raise credit for its deposits");
  }
  // Both are read and checked before either copy is published.
  const adjustment = await pinToBridgingAgent(credit_limit_adjustment, "oracle", bridgingAgentKey);
  const bridge = await pinToBridgingAgent(bridging_agreement, "bridging_agent", bridgingAgentKey);
  return {
    ...agreements,
    credit_limit_adjustment: await adjustment(),
    bridging_agreement: await bridge(),
  };
}

const BRIDGING_AGENT_ROLES = new Map([
  ["__system_credit_limit_adjustment", "oracle"],
  ["_lane_credit_limit_adjustment_unyt", "oracle"],
  ["_lane_bridging_unyt", "bridging_agent"],
  ["_lane_bridging_yf", "bridging_agent"],
]);

/** A network the app sets up computes credit with `__system_credit_limit_computation` by default.
 * `unyt_cli`'s HoloFuel setup creates its own Holofuel credit check with the special agents filled,
 * so the app's copy stays unfilled. */
const PUBLISHED_UNFILLED = new Map([
  ["__system_credit_limit_computation_holofuel", ["SHOULD_BE_REPLACED_WITH_SPECIAL_AGENT_PUBKEY"]],
]);

async function createTemplateAndAgreement(
  template: CodeTemplate,
  agreementConfigs: Omit<SmartAgreementInput, "code_template">[]
): Promise<Array<{ title: string; id: string }>> {
  const me = encodeHashToBase64(connectionService.client!.myPubKey);
  // The shipped fee collection template carries `executor_rules: Any`, which names no
  // collector, and the DNA refuses that network's first fee configuration.
  const executorAgentKey = template.title === FEE_COLLECTION_TEMPLATE ? me : undefined;
  // The creator is a new network's bridging agent until a definition names another along with a
  // bridge, which agreementsForBridgingAgent then publishes agreements for.
  const bridgingAgentRole = BRIDGING_AGENT_ROLES.get(template.title);
  // Settled before the template is written: loadAllAgreements never adds agreements to a
  // template that is already on the network.
  const agreementRules = agreementConfigs.map(agreementConfig =>
    bridgingAgentRole
      ? {
          ...agreementConfig,
          roles: authorizeRole(agreementConfig.roles, bridgingAgentRole, me, template.title),
        }
      : agreementConfig
  );

  const code_template_id = await connectionService.enqueueZomeCall({
    cap_secret: null,
    role_name: "alliance",
    zome_name: "transactor",
    fn_name: "create_code_template",
    payload: {
      ...template,
    },
  });

  // console.log("Created code template:", code_template_id);

  const agreements = [];
  for (const agreementConfig of agreementRules) {
    // console.log("Creating agreement:", agreementConfig.title);

    // check if the agreement config has a service_agent_address in the input_rules and replace the instruction
    // with { "Fixed": "client.id" }
    agreementConfig.input_rules = agreementConfig.input_rules.map(rule => {
      if (rule.name === "service_agent_address") {
        return {
          ...rule,
          instruction: { Fixed: me },
        };
      }
      return rule;
    });

    const agreementId = await createAgreementFromRules(
      agreementConfig,
      code_template_id,
      executorAgentKey
    );
    agreements.push({ title: agreementConfig.title, id: agreementId });
  }

  return agreements;
}
