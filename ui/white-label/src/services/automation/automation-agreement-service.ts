/**
 * Reusable service for creating bridge agreements and updating global definitions
 * from the automation tab. Designed to work with any bridge type by accepting
 * a RAVETemplate loaded from the smart_agreement_library.
 */

import { encodeHashToBase64 } from "@holochain/client";
import { connectionService } from "../client/connection-service";
import { globalDefinitionService } from "../components/global-definition-service";
import { normalizeOptionalHash } from "../../utils/normalizeOptionalHash";
import {
  unfilledPlaceholders,
  type RAVETemplate,
} from "../../utils/smart_agreement_library_reader";
import type { LaneConfig } from "../../types/lane";
import type { InitializeGlobalDefinition } from "../../types/global";
import {
  agreementsForBridgingAgent,
  authorizeRole,
  createAgreementFromRules,
  loadAllAgreements,
} from "../../utils/init_script";

export interface CreateBridgeResult {
  codeTemplateId: string;
  agreementId: string;
}

export interface DefinitionOverrides {
  source_bridging_agent?: string;
  source_dna_hash?: string;
}

class AutomationAgreementService {
  async createBridgeAgreement(
    raveTemplate: RAVETemplate,
    bridgingAgentKey: string
  ): Promise<CreateBridgeResult> {
    return this.createBridgeAgreementWithPatch(raveTemplate, bridgingAgentKey, {});
  }

  /**
   * Makes `agentKey` the newest global definition's bridging agent, with `agreementId` as its
   * bridge, through `agreementsForBridgingAgent`. The newest rather than the one in force,
   * because an edit built on the one in force writes a pending change back out.
   */
  async updateGlobalBridging(agentKey: string, agreementId: string): Promise<void> {
    const newestGlobal = await globalDefinitionService.getLatestGlobalDefinition();
    if (!newestGlobal) {
      throw new Error("No global definition found. Initialize global settings first.");
    }

    const { id: _id, ...globalDefInput } = newestGlobal;
    const { service_units: _su, ...laneDef } = globalDefInput.lane_def;

    laneDef.special_agents = {
      ...laneDef.special_agents,
      bridging_agent: {
        pub_key: agentKey,
        address_book_data: {},
      },
    };

    laneDef.rave_agreements = await agreementsForBridgingAgent(
      { ...laneDef.rave_agreements, bridging_agreement: normalizeOptionalHash(agreementId) },
      agentKey
    );

    const payload: InitializeGlobalDefinition = {
      global_definition: {
        lane_def: laneDef,
        oracles: globalDefInput.oracles,
        system_rave_agreements: globalDefInput.system_rave_agreements,
        unit_recovery: globalDefInput.unit_recovery,
      },
      new_unit_definitions: [],
    };

    await connectionService.enqueueZomeCall({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "initialize_global_definition",
      payload,
    });

    globalDefinitionService.invalidateGlobalDefCache();
    console.log("[AutomationService] Global definition updated with bridging agent and agreement");
  }

  /**
   * Convenience method: create bridge agreement then update global definition.
   */
  async setupBridge(
    raveTemplate: RAVETemplate,
    executorAgentKey: string
  ): Promise<CreateBridgeResult> {
    const result = await this.createBridgeAgreement(raveTemplate, executorAgentKey);
    await this.updateGlobalBridging(executorAgentKey, result.agreementId);
    return result;
  }

  /**
   * Create a code template and smart agreement for a bridge, patching
   * the template's agreement_definition_input with runtime overrides
   * (e.g. source_bridging_agent, source_dna_hash for HF-to-Infra).
   */
  async createBridgeAgreementWithPatch(
    raveTemplate: RAVETemplate,
    bridgingAgentKey: string,
    overrides: DefinitionOverrides
  ): Promise<CreateBridgeResult> {
    const unfilled = unfilledPlaceholders(raveTemplate.template, raveTemplate.agreements);
    if (unfilled.length > 0) {
      throw new Error(
        `"${raveTemplate.title}" still holds ${unfilled.join(", ")}. ` +
          "The network setup (unyt_cli progenitor holofuel setup) fills and publishes it."
      );
    }
    const agreementRules = raveTemplate.agreements[0];
    if (!agreementRules) {
      throw new Error(`No agreement rules found in template "${raveTemplate.title}"`);
    }
    const roles = authorizeRole(
      agreementRules.roles,
      "bridging_agent",
      bridgingAgentKey,
      raveTemplate.title
    );

    const patchedTemplate = structuredClone(raveTemplate.template);

    const uiProps = patchedTemplate.agreement_definition_input?.properties?.["ui_properties"];
    const transferIn = uiProps?.properties?.["transfer_in"];
    if (transferIn) {
      if (overrides.source_bridging_agent) {
        transferIn["source_bridging_agent"] = overrides.source_bridging_agent;
      }
      if (overrides.source_dna_hash) {
        transferIn["source_dna_hash"] = overrides.source_dna_hash;
      }
    }

    const codeTemplateId: string = await connectionService.enqueueZomeCall({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "create_code_template",
      payload: patchedTemplate,
    });

    console.log("[AutomationService] Created code template:", codeTemplateId);

    const agreementId = await createAgreementFromRules(
      { ...agreementRules, roles },
      codeTemplateId,
      bridgingAgentKey
    );

    console.log("[AutomationService] Created smart agreement:", agreementId);

    return { codeTemplateId, agreementId };
  }

  /**
   * Create a lane (network).
   * Matches the payload structure from init_script.ts setupSingleLane.
   */
  async createLane(
    config: LaneConfig,
    bridgingAgentKey: string,
    bridgingAgreementId: string | null,
    raveAgreementIds: Map<string, string>
  ): Promise<string> {
    const meRaw = await connectionService.enqueueZomeCall({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "whoami",
      payload: null,
    });
    const me: string = encodeHashToBase64(meRaw as Uint8Array);

    const raveAgreements = await agreementsForBridgingAgent(
      {
        credit_limit_adjustment:
          raveAgreementIds.get(
            "_lane_credit_limit_adjustment_unyt_Lane: credit limit adjustment"
          ) ?? "",
        bridging_agreement: normalizeOptionalHash(bridgingAgreementId),
        proof_of_service:
          raveAgreementIds.get("_lane_proof_of_service_Lane: Collect payments then allocate") ?? "",
      },
      bridgingAgentKey
    );

    const durationMicroseconds = config.definition.duration_days * 24 * 60 * 60 * 1000 * 1000;

    const payload = {
      unit_definitions: config.unit_definitions,
      basic_properties: {
        ...config.basic_properties,
        lane_editors: [me],
      },
      definition: {
        origin_id: "",
        definition_hash: "",
        effective_start_date: Date.now() * 1000,
        expiration_date: Date.now() * 1000 + durationMicroseconds,
        service_units: {},
        special_agents: {
          bridging_agent: {
            pub_key: bridgingAgentKey,
            address_book_data: {},
          },
          ops_accounts: [],
          service_infrastructure_account: {
            pub_key: me,
            address_book_data: {},
          },
        },
        rave_agreements: raveAgreements,
        additional_special_agents: [],
        additional_rave_agreements: [],
      },
    };

    const result = await connectionService.enqueueZomeCall({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "initialize_lane",
      payload,
    });

    console.log("[AutomationService] Lane created:", result);
    return result as string;
  }

  /**
   * Full HF-to-Infra bridge setup:
   * 1. Patch the template with infra agent/DNA overrides
   * 2. Create the bridge agreement with HF agent as executor
   * 3. Load existing RAVE agreements for the lane
   * 4. Create the Holo Hosting lane with the bridge agreement
   */
  async setupHf2InfraBridge(
    raveTemplate: RAVETemplate,
    laneConfig: LaneConfig,
    hfAgentKey: string,
    infraAgentKey: string,
    infraDnaHash: string
  ): Promise<CreateBridgeResult> {
    const bridgeResult = await this.createBridgeAgreementWithPatch(raveTemplate, hfAgentKey, {
      source_bridging_agent: infraAgentKey,
      source_dna_hash: infraDnaHash,
    });

    const raveAgreementIds = await loadAllAgreements();

    await this.createLane(laneConfig, hfAgentKey, bridgeResult.agreementId, raveAgreementIds);

    return bridgeResult;
  }

  /**
   * HF bridge setup that patches the template and updates the global definition
   * (without creating a lane).
   */
  async setupHfBridgeWithGlobal(
    raveTemplate: RAVETemplate,
    hfAgentKey: string,
    infraAgentKey: string,
    infraDnaHash: string
  ): Promise<CreateBridgeResult> {
    const result = await this.createBridgeAgreementWithPatch(raveTemplate, hfAgentKey, {
      source_bridging_agent: infraAgentKey,
      source_dna_hash: infraDnaHash,
    });
    await this.updateGlobalBridging(hfAgentKey, result.agreementId);
    return result;
  }

  /**
   * Create a new bridge agreement (no patching) and then create a lane that
   * references it as the bridging_agreement.
   */
  async setupLaneWithNewBridge(
    raveTemplate: RAVETemplate,
    laneConfig: LaneConfig,
    bridgingAgentKey: string
  ): Promise<CreateBridgeResult> {
    const bridgeResult = await this.createBridgeAgreement(raveTemplate, bridgingAgentKey);
    const raveAgreementIds = await loadAllAgreements();
    await this.createLane(laneConfig, bridgingAgentKey, bridgeResult.agreementId, raveAgreementIds);
    return bridgeResult;
  }
}

export const automationAgreementService = new AutomationAgreementService();
