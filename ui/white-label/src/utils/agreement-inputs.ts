import type { InputRule, SmartAgreement } from "../types/agreement";
import type { CodeTemplate } from "../types/templates";

export type InputField = "string" | "number" | "boolean" | "json";

export const AGENT_KEY_INPUTS: ReadonlySet<string> = new Set(["receiver", "return_address"]);

/** The form takes these as invoice amount rows, never as a field of their own. */
export function isInvoiceInput(name: string): boolean {
  return name.includes("_allocations_invoice");
}

export function providedBy(rule: InputRule): string | undefined {
  const instruction: unknown = rule.instruction;
  if (typeof instruction !== "object" || instruction === null) return undefined;
  const role = (instruction as { ProvidedBy?: unknown }).ProvidedBy;
  return typeof role === "string" ? role : undefined;
}

function ownEntry(record: unknown, name: string): any {
  return typeof record === "object" &&
    record !== null &&
    Object.prototype.hasOwnProperty.call(record, name)
    ? (record as Record<string, unknown>)[name]
    : undefined;
}

export function inputType(
  agreement: Pick<SmartAgreement, "input_rules"> | undefined,
  codeTemplate: Pick<CodeTemplate, "runtime_input_signature" | "aggregate_execution"> | null,
  inputName: string
): string {
  const rule = agreement?.input_rules?.find(input => input.name === inputName);
  // The DNA takes a per link input as an object from link action hash to value, whatever
  // the signature says each value is.
  if ((rule?.instruction as unknown) === "ExecutorProvidedPerLink") return "object";
  const signature = codeTemplate?.runtime_input_signature?.properties;
  const inputDef =
    ownEntry(signature?.["consumed_inputs"]?.properties, inputName) ??
    ownEntry(signature?.["inputs"]?.properties, inputName);
  // An aggregate execution collects an array of each input, one item per link.
  if (codeTemplate?.aggregate_execution && inputDef?.type === "array") {
    return inputDef.items?.type || "string";
  }
  return inputDef?.type || "string";
}

export function inputField(type: string): InputField {
  return type === "string" || type === "number" || type === "boolean" ? type : "json";
}
