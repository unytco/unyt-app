import type { CodeTemplate, PossibleParkedLinks } from "../types/templates";

interface ExpectedRole {
  id: string;
  parked_link_type: PossibleParkedLinks;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isSpend = (value: unknown): value is "ParkedSpendBalance" | "ParkedSpendCredit" =>
  value === "ParkedSpendBalance" || value === "ParkedSpendCredit";

function parseParkedLinkType(value: unknown): PossibleParkedLinks | undefined {
  if (isSpend(value)) return value;
  if (!isRecord(value)) return undefined;
  const [entry, ...rest] = Object.entries(value);
  if (!entry || rest.length > 0) return undefined;
  const [kind, content] = entry;
  if (kind === "ParkedData") {
    return typeof content === "boolean" ? { ParkedData: content } : undefined;
  }
  // serde also reads a spend from a single-key map whose value is null.
  return isSpend(kind) && content === null ? kind : undefined;
}

// serde reads a struct from a JSON object, or from an array of its fields in order.
function roleFields(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.length === 2 ? value : [];
  return isRecord(value) ? [value["id"], value["parked_link_type"]] : [];
}

function parseExpectedRole(value: unknown): ExpectedRole | undefined {
  const [id, kind] = roleFields(value);
  const parked_link_type = parseParkedLinkType(kind);
  return typeof id === "string" && parked_link_type ? { id, parked_link_type } : undefined;
}

/**
 * Mirrors the DNA's `CodeTemplate::role_link_type`. A template that lists roles takes a parked link
 * only under one of them, of the kind it lists.
 */
export function roleLinkType(
  codeTemplate: Pick<CodeTemplate, "agreement_definition_input">,
  ctRoleId: string
): PossibleParkedLinks | undefined {
  const items = codeTemplate.agreement_definition_input?.properties?.["expected_roles"]?.items;
  if (!Array.isArray(items)) return undefined;

  const roles: ExpectedRole[] = [];
  for (const item of items) {
    if (!isRecord(item) || !("const" in item)) continue;
    const role = parseExpectedRole(item["const"]);
    // The DNA reads a template with one malformed role as having no role list.
    if (!role) return undefined;
    roles.push(role);
  }
  return roles.find(role => role.id === ctRoleId)?.parked_link_type;
}
