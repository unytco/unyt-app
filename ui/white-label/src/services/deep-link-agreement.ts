import type { AgentPubKeyB64 } from "@holochain/client";
import type { EARole, SmartAgreement } from "../types/agreement";
import type { CodeTemplate } from "../types/templates";
import type { WatchStatus } from "../types/transactions";
import { isPublicAgreement } from "../utils/agreement-folders";
import { AGENT_KEY_INPUTS, inputType, isInvoiceInput, providedBy } from "../utils/agreement-inputs";
import { canActInRole } from "../utils/agreement-roles";
import { newestVersion } from "../utils/agreement-versions";
import { isSpend, roleLinkType } from "../utils/role-link-type";
import { isHolochainAgentKey } from "../utils/validation";
import type { FilledAmount, ValueProblem } from "./deep-link-amounts";
import type { ParsedLink } from "./deep-link-grammar";

export type AgreementLink = Extract<ParsedLink, { action: "agreement-pay" | "agreement-request" }>;

/** What `get_smart_agreement_all_versions` returns for the version a link names. */
export type AgreementVersions = {
  smart_agreement: SmartAgreement;
  other_versions: SmartAgreement[];
};

export type OlderVersion = { codeTemplateChanged: boolean; executorRulesChanged: boolean };

export type AgreementPrefill = {
  /** The newest version. */
  agreement: SmartAgreement;
  role: EARole;
  rows: FilledAmount[];
  /** Keyed by input rule name. */
  inputs: Map<string, unknown>;
  olderVersion?: OlderVersion;
};

export type AgreementFill = Omit<AgreementPrefill, "rows"> | { problem: ValueProblem };

/** A one-time agreement that already ran. The DNA still accepts a parked spend or link into it. */
export function agreementHasRun(status: WatchStatus): boolean {
  return status === "Completed";
}

/** `codeTemplate` is the newest version's, and `newestStatus` is `get_status` of the newest
 * version. */
export function checkAgreementLink({
  link,
  versions,
  codeTemplate,
  myKey,
  newestStatus,
}: {
  link: AgreementLink;
  versions: AgreementVersions;
  codeTemplate: Pick<
    CodeTemplate,
    "agreement_definition_input" | "runtime_input_signature" | "aggregate_execution"
  >;
  myKey: AgentPubKeyB64;
  newestStatus: WatchStatus;
}): AgreementFill {
  const named = versions.smart_agreement;
  const agreement = newestVersion(versions);
  if (!isPublicAgreement(versions)) return problem(link.agreement, "agreement-not-public");
  if (agreementHasRun(newestStatus)) return problem(link.agreement, "already-ran");

  const role = agreement.roles.find(role => role.ct_role_id === link.role);
  if (!role) return problem(link.role, "unknown-role");
  const kind = roleLinkType(codeTemplate, role.ct_role_id);
  const fitsAction = link.action === "agreement-pay" ? isSpend(kind) : !isSpend(kind);
  if (!fitsAction) return problem(link.role, "wrong-role-kind");
  if (!canActInRole(role, myKey)) return problem(link.role, "not-your-role");

  const rules = new Map(
    agreement.input_rules
      .filter(rule => providedBy(rule) === role.ct_role_id)
      .map(rule => [rule.name, rule])
  );
  const invoice = `${role.ct_role_id}_allocations_invoice`;
  if (link.action === "agreement-request" && link.side.kind !== "empty" && !rules.has(invoice)) {
    return problem(link.side.kind === "price" ? "price" : "amount", "no-invoice-input");
  }
  rules.delete(`${role.ct_role_id}_allocations`);
  rules.delete(invoice);

  for (const [name, value] of link.inputs) {
    // Where a failed agreement pays back to stays the payer's own choice.
    if (name === "return_address") return problem(name, "input-not-linkable");
    if (!rules.has(name) || isInvoiceInput(name)) return problem(name, "not-an-input");
    const fits = AGENT_KEY_INPUTS.has(name)
      ? typeof value === "string" && isHolochainAgentKey(value)
      : fitsType(value, inputType(agreement, codeTemplate, name));
    if (!fits) return problem(name, "wrong-type");
  }

  const fill = { agreement, role, inputs: new Map(link.inputs) };
  if (named.id === agreement.id) return fill;
  return {
    ...fill,
    olderVersion: {
      codeTemplateChanged: named.code_template_id !== agreement.code_template_id,
      executorRulesChanged:
        JSON.stringify(named.executor_rules) !== JSON.stringify(agreement.executor_rules),
    },
  };
}

/** A type not named here, such as `any`, is not checked. */
function fitsType(value: unknown, type: string): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return Number.isFinite(value);
    case "integer":
      return Number.isSafeInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    case "array":
      return Array.isArray(value);
    default:
      return true;
  }
}

function problem(value: string, reason: string): { problem: ValueProblem } {
  return { problem: { value, reason } };
}
