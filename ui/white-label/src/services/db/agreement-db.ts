import { BaseDB } from "./base-db";
// import { Agreement } from "../agreement/agreement-service";
import { CodeTemplate } from "../../types/templates";
import { SmartAgreement, TagFilter } from "../../types/agreement";

interface Role {
  ct_role_id: string;
  display_name: string;
  description: string;
  qualificationType: "anyone" | "authorized";
  qualificationValue?: string[]; // Support both single and multiple agents
}
// Define the Agreement draft schema
export interface AgreementDraft {
  editing: string;
  id?: number;
  title: string;
  version?: string;
  codeTemplate?: CodeTemplate;
  executorSelectType: "anyone" | "authorized";
  executors?: string[]; // Array of executor public keys
  executor: string; // Keep for backward compatibility
  roles: Role[];
  inputs: Record<string, { method: string; value: string }>;
  currentStep: number;
  lastUpdated: number;
  tags: TagFilter[];
}

// Create the database class
class AgreementDatabase extends BaseDB {
  agreementDrafts: import("dexie").Table<AgreementDraft, number>;

  constructor() {
    // @ts-ignore
    const version = __APP_VERSION__ || "0.0.0";
    const dbName = `AgreementDatabase-${version}`;
    super(dbName);

    // Define the schema for the database
    this.version(1).stores({
      agreementDrafts: "++id, lastUpdated, editing",
    });

    // Define the tables
    this.agreementDrafts = this.table("agreementDrafts");
  }

  async getAllDrafts(): Promise<AgreementDraft[]> {
    // Fetch all drafts from the database
    const drafts = (await this.agreementDrafts.toArray()).reverse();
    // Debug log
    console.log("Retrieved all drafts from DB:", drafts);
    return drafts;
  }

  // Get the current draft (the one being edited)
  async getCurrentDraft(): Promise<AgreementDraft | undefined> {
    const drafts = await this.agreementDrafts.toArray();
    console.log("Drafts in DB:", drafts);
    const draft = drafts.find(d => d.editing === "true");

    if (!draft) {
      console.warn("No current draft found in the database.");
      return undefined;
    }

    // Debug log
    console.log("Current draft retrieved:", draft);
    return draft;
  }

  // Get a draft by its ID
  async getDraftById(id: number): Promise<AgreementDraft | undefined> {
    const draft = await this.agreementDrafts.get(id);
    if (!draft) {
      console.warn(`No draft found with ID: ${id}`);
      return undefined;
    }
    // Debug log
    console.log(`Draft with ID ${id} retrieved:`, draft);
    return draft;
  }

  // Get a draft by its title
  async getDraftByTitle(title: string): Promise<AgreementDraft | undefined> {
    const drafts = await this.agreementDrafts.toArray();
    console.log("Drafts in DB:", drafts);
    const draft = drafts.find(d => d.title === title);
    if (!draft) {
      console.warn(`No draft found with title: ${title}`);
      return undefined;
    }
    // Debug log
    console.log(`Draft with title "${title}" retrieved:`, draft);
    return draft;
  }

  // Finalize draft by removing the editing flag
  async finalizeDraft(): Promise<void> {
    // Finalize the draft by setting the editing flag to false
    await this.rw(this.agreementDrafts, async () => {
      const drafts = await this.agreementDrafts.toArray();
      const draft = drafts.find(d => d.editing === "true");
      if (draft) {
        await this.agreementDrafts.update(draft.id!, { editing: "false" });
        console.log("Draft finalized:", draft);
      } else {
        console.warn("No draft found to finalize.");
      }
    });
  }

  // Save or update the draft
  async saveDraft(draft: AgreementDraft): Promise<number> {
    draft.lastUpdated = Date.now();
    // Sanitize role qualificationValue arrays: filter null/empty/non-string
    // entries that may have leaked in from earlier select-contact reset events.
    // These would otherwise be persisted to IndexedDB and re-loaded on every
    // refresh, eventually breaking publish (Wasm AgentPubKey deserialize).
    if (Array.isArray(draft.roles)) {
      draft.roles = draft.roles.map(role => {
        if (Array.isArray(role.qualificationValue)) {
          return {
            ...role,
            qualificationValue: role.qualificationValue.filter(
              (a: any) => typeof a === "string" && a.length > 0
            ),
          };
        }
        return role;
      });
    }
    return this.rw(this.agreementDrafts, async () => {
      if (draft.id) {
        const id = draft.id;
        const { id: _, ...draftData } = draft;
        await this.agreementDrafts.update(id, draftData);
        return id;
      } else {
        return this.agreementDrafts.add(draft);
      }
    });
  }

  // Delete a draft by its ID
  async deleteDraft(id: number): Promise<void> {
    await this.agreementDrafts.delete(id);
    console.log(`Draft with ID ${id} deleted.`);
  }

  // Delete all drafts
  async deleteCurrentDraft(): Promise<void> {
    await this.rw(this.agreementDrafts, async () => {
      const drafts = await this.agreementDrafts.toArray();
      const draft = drafts.find(d => d.editing === "true");
      if (draft) {
        await this.agreementDrafts.delete(draft.id!);
        console.log("Current draft deleted:", draft);
      }
    });
  }

  // todo: should use types for this
  convertAgreementToDraft(agreement: SmartAgreement): AgreementDraft {
    // Transform the agreement object into the format expected by createAgreementDraft
    console.log("Converting agreement to draft:", agreement);

    // Convert roles with proper array handling
    const roles: Role[] = agreement.roles.map((role: any) => {
      const qualificationType: Role["qualificationType"] = role.qualification?.Authorized
        ? "authorized"
        : "anyone";
      let qualificationValue: string[] | undefined = undefined;

      if (qualificationType === "authorized" && role.qualification?.Authorized) {
        qualificationValue = role.qualification.Authorized as string[]; // Authorized should be a string array
      }

      return {
        ct_role_id: String(role.ct_role_id || role.name || "Unknown Role"),
        display_name: String(role.display_name || role.ct_role_id || role.name || "Unknown Role"),
        description: String(role.description || ""),
        qualificationType,
        ...(qualificationType === "authorized" && qualificationValue ? { qualificationValue } : {}),
      };
    });

    // Convert executor rules
    let executorSelectType: AgreementDraft["executorSelectType"] = "anyone";
    let executor = "";
    let executors: string[] = [];

    // SmartAgreement.executor_rules is a discriminated union: { AuthorizedExecutor } | { Any: null } | "Any"
    if (
      typeof agreement.executor_rules === "object" &&
      agreement.executor_rules !== null &&
      "AuthorizedExecutor" in agreement.executor_rules &&
      agreement.executor_rules.AuthorizedExecutor
    ) {
      executorSelectType = "authorized";
      executor = agreement.executor_rules.AuthorizedExecutor;
      executors = [agreement.executor_rules.AuthorizedExecutor];
    }

    // We may only have code_template_id from the on-chain agreement, but CodeTemplate requires more fields.
    // Provide placeholder values so the draft object conforms to the CodeTemplate type.
    const placeholderCodeTemplate: CodeTemplate = {
      id: agreement.code_template_id,
      title: agreement.title,
      author: agreement.author,
      execution_code: new Uint8Array(),
      agreement_definition_input: {
        type: "object",
        properties: {},
        required: [],
      },
      runtime_input_signature: {
        type: "object",
        properties: {},
        required: [],
      },
      output_signature: {
        type: "object",
        properties: {},
        required: [],
      },
      one_time_run: false,
      aggregate_execution: false,
      tags: agreement.tags || [],
    };

    const draftInput = {
      codeTemplate: placeholderCodeTemplate,
      title: agreement.title,
      inputs: agreement.input_rules.reduce((acc: any, rule: any) => {
        acc[rule.name] = {
          method:
            typeof rule.instruction === "string"
              ? rule.instruction
              : Object.keys(rule.instruction)[0] || "text",
          value:
            typeof rule.instruction === "string" ? "" : Object.values(rule.instruction)[0] || "",
        };
        return acc;
      }, {}),
      roles,
      executorSelectType,
      executor,
      executors,
      currentStep: 2,
      editing: "false",
      lastUpdated: Date.now(),
      // Filter out example tags
      tags:
        agreement.tags.filter(tag => {
          const isExampleTag = Object.values(tag).includes("example");
          return !isExampleTag;
        }) || [],
    };
    console.log("Creating agreement draft with input:", draftInput);
    return draftInput;
  }

  // Create a new empty draft
  createEmptyDraft(): AgreementDraft {
    return {
      editing: "true",
      title: "Untitled",
      codeTemplate: {
        id: "",
        title: "",
        author: "",
        execution_code: new Uint8Array(),
        agreement_definition_input: {
          type: "object",
          properties: {},
          required: [],
        },
        runtime_input_signature: {
          type: "object",
          properties: {},
          required: [],
        },
        output_signature: {
          type: "object",
          properties: {},
          required: [],
        },
        one_time_run: false,
        aggregate_execution: false,
        tags: [],
      },
      currentStep: 1,
      executorSelectType: "anyone",
      executors: [],
      executor: "",
      roles: [
        {
          ct_role_id: "",
          display_name: "",
          description: "",
          qualificationType: "anyone",
          qualificationValue: [],
        },
      ],
      inputs: {},
      lastUpdated: Date.now(),
      tags: [],
    };
  }
}

// Create a singleton instance
export const agreementDB = new AgreementDatabase();
