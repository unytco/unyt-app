import type {
  CreateAgreementParams,
  EARole,
  ExecutorRules,
  InputRule,
  Instruction,
  RoleQualification,
} from "../../../types/agreement";
import { connectionService } from "../../client/connection-service";
import { updateVersion } from "../../../utils/formatters";
import { AgreementDraft } from "../../db/agreement-db";
import { TagFilter } from "../../../types/templates";
import { retryOnDHTPropagation } from "../../dht-retry";
import { TTLCache } from "../../ttl-cache";
import { HoloHashB64 } from "@holochain/client";

export interface WatchedAgreement {
  id: string;
  lastUsed: number;
}

export class AgreementService {
  private _simpleCache = new TTLCache<any>(30_000, 100);
  private _allVersionsCache = new TTLCache<any>(30_000, 100);

  constructor() {}

  determineInstructionType = (instruction: Instruction): string => {
    return Object.keys(instruction)?.[0] || "ExecutorProvided";
  };

  extractInstructionValue = (instruction: Instruction): any => {
    const values = Object.values(instruction);
    return values && values.length > 0 ? values[0] : null;
  };

  /**
   * Converts input rules from draft format to smart agreement format
   * @param draftInputs - Object with input names as keys and {method, value} as values
   * @returns Array of input rules with name and instruction properties
   */
  convertInputRules(
    draftInputs: Record<string, { method: string; value: string }>
  ): Array<InputRule> {
    const output: InputRule[] = Object.entries(draftInputs).map(([name, rule]) => {
      let instruction: Instruction;

      switch (rule.method) {
        case "ProvidedBy":
          instruction = { ProvidedBy: String(rule.value) };
          break;
        case "ProvidedByRole":
          instruction = { ProvidedBy: String(rule.value) };
          break;
        case "ExecutorProvided":
          instruction = { ExecutorProvided: null };
          break;
        case "ExecutorProvidedPerLink":
          instruction = { ExecutorProvidedPerLink: null };
          break;
        case "Fixed":
          instruction = { Fixed: rule.value };
          break;
        case "Custom":
          instruction = { Custom: rule.value };
          break;
        case "Query":
          instruction = { Query: rule.value };
          break;
        default:
          instruction = { ExecutorProvided: null };
      }

      return {
        name,
        instruction,
      };
    });

    return output;
  }

  /**
   * Converts roles from draft format to smart agreement format
   * @param draftRoles - Array of roles with qualificationType property
   * @returns Array of roles with qualification property in the correct format
   */
  convertRoles(draftRoles: any[]): Array<EARole> {
    return draftRoles.map(role => {
      let qualification: RoleQualification;
      switch (role.qualificationType?.toLowerCase()) {
        case "anyone":
        case "any":
          qualification = { Any: null };
          break;
        case "authorized":
          // Handle both array and single string qualificationValue.
          // Filter out null/empty/non-string entries — older drafts may have
          // a stale `null` from the select-contact reset dance, and the
          // Wasm zome's AuthorizedExecutor type cannot deserialize a null
          // pubkey (39-byte AgentPubKey expected), causing a Wasm
          // RuntimeError on publish.
          let agents: string[] = [];
          if (Array.isArray(role.qualificationValue)) {
            agents = role.qualificationValue.filter(
              (a: any) => typeof a === "string" && a.length > 0
            );
          } else if (typeof role.qualificationValue === "string" && role.qualificationValue) {
            agents = [role.qualificationValue];
          }
          qualification = { Authorized: agents };
          break;
        default:
          // Fallback for unknown qualification types
          qualification = { KYC: null };
      }

      return {
        ct_role_id: role.ct_role_id,
        display_name: role.display_name || role.ct_role_id,
        description: role.description,
        qualification,
      };
    });
  }

  convertDraftToAgreement(draft: AgreementDraft): CreateAgreementParams {
    // Convert executor rules based on the type and available data
    let executor_rules: ExecutorRules;
    if (draft.executorSelectType === "anyone") {
      executor_rules = { Any: null };
    } else if (draft.executorSelectType === "authorized") {
      if (draft.executor) {
        executor_rules = { AuthorizedExecutor: draft.executor };
      } else {
        // No executor specified, default to Any
        executor_rules = { Any: null };
      }
    } else {
      executor_rules = { Any: null };
    }

    // Don't allow private tags
    //@ts-ignore
    draft.tags = (draft.tags || []).filter((tag: TagFilter) => !tag["Private"]);

    // Transform the draft object into the format expected by createAgreement
    console.log("Draft inputs before conversion:", draft.inputs);
    console.log("Draft roles before conversion:", draft.roles);

    if (!draft.codeTemplate?.id) {
      console.error("Draft is missing code template ID:", draft);
      throw new Error("Code template ID is missing in the draft.");
    }

    // Auto-fill any input declared by the template's runtime_input_signature that
    // the user never explicitly configured. The on-chain validator requires an
    // input_rules entry for every input in the template's signature, so we default
    // unconfigured ones to ExecutorProvided.
    const filledInputs = this.fillMissingInputsFromTemplate(draft.inputs || {}, draft.codeTemplate);

    const agreementInput = {
      code_template_id: draft.codeTemplate?.id,
      title: draft.title,
      input_rules: this.convertInputRules(filledInputs),
      roles: this.convertRoles(draft.roles),
      executor_rules,
      version: draft.version || "0.0.0",
      one_time_run: false,
      aggregate_execution: true, // shouldAggregate, // todo: this is not working
      tags: draft.tags || [],
    };

    console.log("Creating agreement with input:", agreementInput);

    return agreementInput;
  }

  /**
   * Returns a copy of `draftInputs` with default `{ method: "ExecutorProvided", value: null }`
   * entries inserted for any input declared in the template's runtime_input_signature
   * (under `properties.consumed_inputs.properties` or `properties.inputs.properties`)
   * that is not already present.
   */
  private fillMissingInputsFromTemplate(
    draftInputs: Record<string, { method: string; value: any }>,
    template: { runtime_input_signature?: unknown } | undefined
  ): Record<string, { method: string; value: any }> {
    const out: Record<string, { method: string; value: any }> = { ...draftInputs };
    const sig = template?.runtime_input_signature;
    if (!sig) return out;
    let parsed: any;
    try {
      parsed = typeof sig === "string" ? JSON.parse(sig) : sig;
    } catch {
      return out;
    }
    const consumed = parsed?.properties?.consumed_inputs?.properties || {};
    const unconsumed = parsed?.properties?.inputs?.properties || {};
    const allKeys = [...Object.keys(consumed), ...Object.keys(unconsumed)];
    for (const key of allKeys) {
      const existing = out[key];
      if (!existing || !existing.method) {
        out[key] = { method: "ExecutorProvided", value: null };
      }
    }
    return out;
  }

  async createAgreement(input: CreateAgreementParams) {
    try {
      const payload = {
        title: input.title,
        code_template_id: input.code_template_id,
        input_rules: input.input_rules,
        roles: input.roles,
        executor_rules: input.executor_rules,
        one_time_run: input.one_time_run,
        aggregate_execution: input.aggregate_execution,
        tags: input.tags || [],
      };

      console.log("Creating agreement with payload -1:", payload);
      let result = await retryOnDHTPropagation(
        () =>
          connectionService.enqueueZomeCall({
            cap_secret: null,
            role_name: "alliance",
            zome_name: "transactor",
            fn_name: "create_smart_agreement",
            payload: payload,
          }),
        "createAgreement"
      );

      console.log("Successfully created agreement:", result);

      return result;
    } catch (e: any) {
      console.error("Error creating agreement:", e);
      throw e;
    }
  }

  async updateAgreement(previous_smart_agreement_hash: HoloHashB64, updated_agreement: any) {
    const payload = {
      previous_smart_agreement_hash,
      updated_smart_agreement: {
        title: updated_agreement.title,
        version: updateVersion(updated_agreement.version),
        code_template_id: updated_agreement.code_template_id,
        input_rules: updated_agreement.input_rules,
        roles: updated_agreement.roles,
        executor_rules: updated_agreement.executor_rules,
        one_time_run: updated_agreement.one_time_run,
        aggregate_execution: updated_agreement.aggregate_execution,
        tags: updated_agreement.tags || [],
      },
    };
    console.log("Updating agreement with payload:", payload);
    try {
      const result = await retryOnDHTPropagation(
        () =>
          connectionService.enqueueZomeCall({
            cap_secret: null,
            role_name: "alliance",
            zome_name: "transactor",
            fn_name: "update_smart_agreement",
            payload,
          }),
        "updateAgreement"
      );
      this.invalidateAgreementSimpleCache(previous_smart_agreement_hash);
      this.invalidateAgreementAllVersionsCache(previous_smart_agreement_hash);
      console.log("Agreement updated successfully:", result);
      return result;
    } catch (e: any) {
      console.error("Error updating agreement:", e);
      throw e;
    }
  }

  async getAgreement(hash: HoloHashB64) {
    const cached = this._allVersionsCache.get(hash);
    if (cached) return cached;
    const existing = this._allVersionsCache.getInFlight(hash);
    if (existing) return existing;
    const gen = this._allVersionsCache.gen;
    const promise = connectionService
      .enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_smart_agreement_all_versions",
        payload: hash,
      })
      .then((data: any) => {
        this._allVersionsCache.set(hash, data, gen);
        return data;
      })
      .finally(() => {
        this._allVersionsCache.deleteInFlight(hash);
      });
    this._allVersionsCache.setInFlight(hash, promise);
    return promise;
  }

  async getAgreementSimple(hash: HoloHashB64) {
    const cached = this._simpleCache.get(hash);
    if (cached) return cached;
    const existing = this._simpleCache.getInFlight(hash);
    if (existing) return existing;
    const gen = this._simpleCache.gen;
    const promise = connectionService
      .enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_smart_agreement",
        payload: hash,
      })
      .then((data: any) => {
        this._simpleCache.set(hash, data, gen);
        return data;
      })
      .finally(() => {
        this._simpleCache.deleteInFlight(hash);
      });
    this._simpleCache.setInFlight(hash, promise);
    return promise;
  }

  /** Invalidate getAgreementSimple cache for one hash or all. */
  invalidateAgreementSimpleCache(hash?: HoloHashB64): void {
    this._simpleCache.invalidate(hash ?? undefined);
  }

  /** Invalidate getAgreement (all_versions) cache for one hash or all. */
  invalidateAgreementAllVersionsCache(hash?: HoloHashB64): void {
    this._allVersionsCache.invalidate(hash ?? undefined);
  }

  /** Clear all caches (used on network switch to prevent stale cross-network data). */
  clearCache(): void {
    this._simpleCache.invalidate();
    this._allVersionsCache.invalidate();
  }

  async getAgreementsByTag(tag: TagFilter) {
    return await connectionService.enqueueZomeCall({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "search_smart_agreement",
      payload: {
        input: {
          Public: tag,
        },
      },
    });
  }

  async getAgreements(folder: "Public" | "System" | "Lane" | "Private", local: boolean = false) {
    // console.log("Fetching agreements for folder:", folder);
    if (folder == "Private") {
      return await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_all_my_smart_agreements",
        payload: null,
      });
    } else {
      return await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_all_smart_agreements",
        payload: { input: folder, local },
      });
    }
  }

  async executeRave(ea_id: string, executor_inputs: any, amount?: Record<string, string>) {
    console.log("Executing rave agreement with ID:", ea_id);
    try {
      // Use transactionService.executeRave which handles global_definition and lane_definitions
      const { transactionService } = await import("../transaction-service");
      const result = await transactionService.executeRave(
        ea_id,
        executor_inputs || {},
        [], // links - empty for simple execute calls
        amount // amount - will be used to extract lane_definitions
      );
      console.log("Agreement executed successfully:", result);
      return result;
    } catch (e: any) {
      console.error("Error executing rave agreement:", e);
      throw e;
    }
  }
}

export const agreementService = new AgreementService();
