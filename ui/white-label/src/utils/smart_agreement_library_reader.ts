import type { CodeTemplate, SmartAgreementInput } from "../types/templates";
import * as msgpack from "@msgpack/msgpack";

interface TemplateFiles {
  executionCode: string;
  inputSignature: any;
  outputSignature: any;
  agreementDefinitionInput: any;
  otherOptions: any;
}

export interface RAVETemplate {
  title: string;
  template: CodeTemplate;
  agreements: Omit<SmartAgreementInput, "code_template">[];
}

// Import all template files using Vite's glob imports
const agreementModules = (import.meta as any).glob(
  "../../../../smart_agreement_library/library/*/agreements/agreement_rules_*.json",
  {
    eager: true,
  }
) as Record<string, any>;
const executionModules = (import.meta as any).glob(
  "../../../../smart_agreement_library/library/*/execution_code.rhai",
  {
    eager: true,
    query: "?raw",
    import: "default",
  }
) as Record<string, string>;
const inputSignatureModules = (import.meta as any).glob(
  "../../../../smart_agreement_library/library/*/runtime_input_signature.json",
  {
    eager: true,
  }
) as Record<string, any>;
const outputSignatureModules = (import.meta as any).glob(
  "../../../../smart_agreement_library/library/*/output_signature.json",
  {
    eager: true,
  }
) as Record<string, any>;
const agreementDefinitionInputModules = (import.meta as any).glob(
  "../../../../smart_agreement_library/library/*/agreement_definition_input.json",
  {
    eager: true,
  }
) as Record<string, any>;
const otherOptionsModules = (import.meta as any).glob(
  "../../../../smart_agreement_library/library/*/other_options.json",
  {
    eager: true,
  }
) as Record<string, any>;
const rootRAVELibraryPath = "../../../../smart_agreement_library/library";

export const FEE_COLLECTION_TEMPLATE = "__system_transaction_fee_collection";

/** The library's placeholders that `parts` of a template still hold, the msgpack-encoded execution
 * code included. */
export function unfilledPlaceholders(...parts: unknown[]): string[] {
  const text = JSON.stringify(parts, (_, value) =>
    value instanceof Uint8Array ? new TextDecoder().decode(value) : value
  );
  return [...new Set(text.match(/SHOULD_BE_REPLACED_WITH_[A-Z0-9_]*/g))].sort();
}

export const CORE_PRELOAD_TEMPLATES = [
  "__system_credit_limit_computation",
  "__system_credit_limit_computation_holofuel",
  FEE_COLLECTION_TEMPLATE,
  "__system_credit_limit_adjustment",
  "_lane_credit_limit_adjustment_unyt",
  "_lane_proof_of_service",
  "_lane_bridging_unyt",
  "_lane_bridging_yf",
];

export const CONDITIONAL_TEMPLATES = {
  rideshare: ["_lane_proof_of_service_rideshare"],
};

function getTemplateFiles(dirName: string): TemplateFiles | null {
  try {
    const basePath = `${rootRAVELibraryPath}/${dirName}`;
    const executionPath = `${basePath}/execution_code.rhai`;
    const inputSignaturePath = `${basePath}/runtime_input_signature.json`;
    const outputSignaturePath = `${basePath}/output_signature.json`;
    const agreementDefinitionInputPath = `${basePath}/agreement_definition_input.json`;
    const otherOptionsPath = `${basePath}/other_options.json`;

    const executionCode = executionModules[executionPath];
    const inputSignature = inputSignatureModules[inputSignaturePath]?.default;
    const outputSignature = outputSignatureModules[outputSignaturePath]?.default;
    const agreementDefinitionInput =
      agreementDefinitionInputModules[agreementDefinitionInputPath]?.default;
    const otherOptions = otherOptionsModules[otherOptionsPath]?.default;

    if (
      !executionCode ||
      !inputSignature ||
      !outputSignature ||
      !agreementDefinitionInput ||
      !otherOptions
    ) {
      console.error(`Missing required files for template: ${dirName}`);
      return null;
    }

    return {
      executionCode,
      inputSignature,
      outputSignature,
      agreementDefinitionInput,
      otherOptions,
    };
  } catch (error) {
    console.error(`Error loading template files for ${dirName}:`, error);
    return null;
  }
}

function createCodeTemplate(dirName: string, files: TemplateFiles): CodeTemplate {
  return {
    id: "",
    // Set at publish time (like `id`); the static library record has no author yet.
    author: "",
    title: dirName,
    execution_code: msgpack.encode(files.executionCode),
    runtime_input_signature: files.inputSignature,
    output_signature: files.outputSignature,
    agreement_definition_input: files.agreementDefinitionInput,
    one_time_run: files.otherOptions.one_time_run,
    aggregate_execution: files.otherOptions.aggregate_execution,
    tags: files.otherOptions.tags,
  } as CodeTemplate;
}

function getAgreementsForTemplate(dirName: string): Omit<SmartAgreementInput, "code_template">[] {
  const agreements: Omit<SmartAgreementInput, "code_template">[] = [];
  const agreementPattern = `${rootRAVELibraryPath}/${dirName}/agreements/agreement_rules_`;

  // Find all agreement files for this template
  for (const path in agreementModules) {
    if (path.startsWith(agreementPattern)) {
      const agreementRules = agreementModules[path].default;
      if (agreementRules) {
        agreements.push(agreementRules);
      }
    }
  }

  return agreements;
}

export async function readRAVELibrary(allowList?: string[]): Promise<RAVETemplate[]> {
  const templates: RAVETemplate[] = [];
  const templateMap = new Map<
    string,
    { template: CodeTemplate; agreements: Omit<SmartAgreementInput, "code_template">[] }
  >();

  const allowSet = allowList ? new Set(allowList) : null;

  for (const executionPath in executionModules) {
    try {
      const dirName = executionPath.split("/").slice(-2)[0]!;

      if (!templateMap.has(dirName)) {
        if (dirName.includes("test")) continue;
        if (dirName.startsWith("_automation")) continue;
        if (allowSet && !allowSet.has(dirName)) continue;

        const files = getTemplateFiles(dirName);
        if (!files) continue;

        const template = createCodeTemplate(dirName, files);
        const agreements = getAgreementsForTemplate(dirName);

        templateMap.set(dirName, { template, agreements });
      }
    } catch (error) {
      console.error(`Error processing template at ${executionPath}:`, error);
    }
  }

  for (const [title, { template, agreements }] of templateMap.entries()) {
    templates.push({ title, template, agreements });
  }

  return templates;
}

/**
 * Load a single automation template by directory name from the library.
 * Unlike readRAVELibrary(), this does not filter out _automation prefixed templates.
 */
export function getAutomationTemplate(dirName: string): RAVETemplate | null {
  const files = getTemplateFiles(dirName);
  if (!files) return null;
  const template = createCodeTemplate(dirName, files);
  const agreements = getAgreementsForTemplate(dirName);
  return { title: dirName, template, agreements };
}
