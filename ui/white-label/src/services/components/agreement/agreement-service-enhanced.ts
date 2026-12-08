// Enhanced Agreement Service with Stricter Types
// This is a refactored version of the original agreement service with improved type safety

import { connectionService } from "../../client/connection-service";
import { updateVersion } from "../../../utils/formatters";

// Stricter type definitions
export type InstructionType =
  | "ProvidedBy"
  | "ProvidedByRole"
  | "ExecutorProvided"
  | "Fixed"
  | "Query"
  | "Custom";

export type QualificationType = "anyone" | "authorized" | "kyc";

export interface DraftInputRule {
  readonly method: InstructionType;
  readonly value: unknown;
}

export type DraftInputRules = Record<string, DraftInputRule>;

export interface DraftRole {
  readonly ct_role_id: string;
  readonly display_name: string;
  readonly description: string;
  readonly qualificationType: QualificationType;
  readonly qualificationValue?: readonly string[];
}

export interface InputRule {
  readonly name: string;
  readonly instruction: Record<string, unknown>;
}

export interface RoleQualification {
  readonly Any?: null;
  readonly Authorized?: readonly string[];
  readonly KYC?: null;
}

export interface SmartAgreementRole {
  readonly ct_role_id: string;
  readonly display_name: string;
  readonly description: string;
  readonly qualification: RoleQualification;
}

export interface CreateAgreementParams {
  readonly title: string;
  readonly description?: string;
  readonly code_template_id: string;
  readonly input_rules: readonly InputRule[];
  readonly roles: readonly SmartAgreementRole[];
  readonly one_time_run: boolean;
  readonly aggregate_execution: boolean;
  readonly tags?: readonly unknown[];
}

export interface Tag {
  Public?: string;
  System?: string;
  Lane?: string;
}

export interface WatchedAgreement {
  readonly id: string;
  readonly lastUsed: number;
}

// Type guards
export function isValidInstructionType(value: string): value is InstructionType {
  return ["ProvidedBy", "ProvidedByRole", "ExecutorProvided", "Fixed", "Query", "Custom"].includes(
    value
  );
}

export function isValidQualificationType(value: string): value is QualificationType {
  return ["anyone", "authorized", "kyc"].includes(value);
}

export class AgreementService {
  constructor() {}

  /**
   * Safely determines the instruction type from an unknown instruction object
   */
  determineInstructionType = (instruction: unknown): InstructionType => {
    if (!instruction || typeof instruction !== "object") {
      return "ExecutorProvided";
    }

    const instructionObj = instruction as Record<string, unknown>;

    if ("ProvidedBy" in instructionObj) return "ProvidedBy";
    if ("ProvidedByRole" in instructionObj) return "ProvidedByRole";
    if ("ExecutorProvided" in instructionObj) return "ExecutorProvided";
    if ("Fixed" in instructionObj) return "Fixed";
    if ("Query" in instructionObj) return "Query";
    if ("Custom" in instructionObj) return "Custom";

    return "ExecutorProvided";
  };

  /**
   * Safely extracts the instruction value from an unknown instruction object
   */
  extractInstructionValue = (instruction: unknown): unknown => {
    if (!instruction || typeof instruction !== "object") {
      return null;
    }

    const instructionObj = instruction as Record<string, unknown>;

    if ("ProvidedBy" in instructionObj) return instructionObj["ProvidedBy"];
    if ("ProvidedByRole" in instructionObj) return instructionObj["ProvidedByRole"];
    if ("Fixed" in instructionObj) return JSON.stringify(instructionObj["Fixed"]);
    if ("Query" in instructionObj) return JSON.stringify(instructionObj["Query"]);
    if ("Custom" in instructionObj) return instructionObj["Custom"];

    return null;
  };

  /**
   * Converts input rules from draft format to smart agreement format with type safety
   */
  convertInputRules(draftInputs: DraftInputRules): InputRule[] {
    const inputRules: InputRule[] = [];

    for (const [name, rule] of Object.entries(draftInputs)) {
      if (!rule || typeof rule !== "object") {
        throw new Error(`Invalid rule for input "${name}"`);
      }

      if (!isValidInstructionType(rule.method)) {
        throw new Error(`Invalid instruction type "${rule.method}" for input "${name}"`);
      }

      let instruction: Record<string, unknown>;

      switch (rule.method) {
        case "ProvidedByRole":
          instruction = { ProvidedByRole: rule.value };
          break;
        case "ExecutorProvided":
          instruction = { ExecutorProvided: null };
          break;
        case "Fixed":
          instruction = { Fixed: rule.value };
          break;
        case "Custom":
          instruction = { Custom: rule.value };
          break;
        case "ProvidedBy":
          instruction = { ProvidedBy: rule.value };
          break;
        case "Query":
          instruction = { Query: rule.value };
          break;
        default:
          // This should never happen due to type checking, but included for safety
          instruction = { [rule.method]: rule.value };
      }

      inputRules.push({
        name,
        instruction,
      });
    }

    return inputRules;
  }

  /**
   * Converts roles from draft format to smart agreement format with type safety
   */
  convertRoles(draftRoles: readonly DraftRole[]): SmartAgreementRole[] {
    const roles: SmartAgreementRole[] = [];

    for (const role of draftRoles) {
      if (!role || typeof role !== "object") {
        throw new Error("Invalid role object");
      }

      if (!role.ct_role_id || !role.display_name) {
        throw new Error(`Missing required role fields for role: ${JSON.stringify(role)}`);
      }

      if (!isValidQualificationType(role.qualificationType)) {
        throw new Error(
          `Invalid qualification type "${role.qualificationType}" for role "${role.ct_role_id}"`
        );
      }

      let qualification: RoleQualification;

      switch (role.qualificationType) {
        case "anyone":
          qualification = { Any: null };
          break;
        case "authorized":
          if (!role.qualificationValue || !Array.isArray(role.qualificationValue)) {
            throw new Error(
              `Authorized role "${role.ct_role_id}" must have qualificationValue as array`
            );
          }
          qualification = { Authorized: role.qualificationValue };
          break;
        case "kyc":
          qualification = { KYC: null };
          break;
        default:
          throw new Error(`Unsupported qualification type: ${role.qualificationType}`);
      }

      roles.push({
        ct_role_id: role.ct_role_id,
        display_name: role.display_name,
        description: role.description || "",
        qualification,
      });
    }

    return roles;
  }

  /**
   * Creates a smart agreement with type-safe parameters
   */
  async createAgreement(params: CreateAgreementParams): Promise<string> {
    // Validate parameters
    if (!params.title?.trim()) {
      throw new Error("Agreement title is required");
    }

    if (!params.code_template_id?.trim()) {
      throw new Error("Code template ID is required");
    }

    if (!params.roles || params.roles.length === 0) {
      throw new Error("At least one role is required");
    }

    // Create the agreement payload
    const agreementPayload = {
      title: params.title.trim(),
      description: params.description?.trim() || "",
      code_template: params.code_template_id,
      input_rules: params.input_rules,
      roles: params.roles,
      one_time_run: params.one_time_run,
      aggregate_execution: params.aggregate_execution,
      tags: params.tags || [],
    };

    // Call the Holochain service
    const result = await connectionService.enqueueZomeCall({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "create_smart_agreement",
      payload: agreementPayload,
    });

    if (typeof result === "string") {
      return updateVersion(result);
    }

    throw new Error(`Invalid response format from Holochain: ${JSON.stringify(result)}`);
  }
}

// Export singleton instance
export const agreementService = new AgreementService();
