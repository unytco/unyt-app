import { BaseDB } from "./base-db";
import { TagFilter } from "../../types/agreement";

// Define the Lane draft schema
export interface ExCodeDraft {
  id?: number; // Auto-generated numeric ID for Dexie
  title: string;
  /** Local draft only; not sent to zome in create/update until backend supports it */
  description?: string;
  tags: TagFilter[];
  one_time_run: boolean;
  aggregate_execution: boolean;
  agreement_definition_input: string;
  runtime_input_signature: string;
  execution_code: ArrayLike<number> | BufferSource;
  output_signature: string;
  lastUpdated?: number;
}

// Create the database class
class ExCodeDatabase extends BaseDB {
  exCodeDrafts: import("dexie").Table<ExCodeDraft, number>;

  constructor() {
    // @ts-ignore
    const version = __APP_VERSION__ || "0.0.0";
    const dbName = `ExCodeDatabase-${version}`;
    super(dbName);

    // Define the schema for the database
    this.version(1).stores({
      exCodeDrafts:
        "++id, title, execution_code, agreement_definition_input, runtime_input_signature, output_signature, lastUpdated",
    });

    // Define the tables
    this.exCodeDrafts = this.table("exCodeDrafts");
  }

  // Get a draft by ID
  async getDraftById(id: number | string): Promise<ExCodeDraft | undefined> {
    const numericId = typeof id === "number" ? id : parseInt(id, 10);
    if (isNaN(numericId)) {
      console.warn(`Invalid ID format: ${id}`);
      return undefined;
    }
    const draft = await this.exCodeDrafts.get(numericId);
    if (!draft) {
      console.warn(`No draft found with ID: ${id}`);
      return undefined;
    }
    // Debug log
    console.log(`Draft with ID ${id} retrieved:`, draft);
    return draft;
  }

  // Get a draft by title
  async getDraftByTitle(title: string): Promise<ExCodeDraft | undefined> {
    return this.exCodeDrafts.where("title").equals(title).first();
  }

  // Create a new draft
  async createDraft(draft: ExCodeDraft): Promise<string> {
    draft.lastUpdated = Date.now();
    const id = await this.exCodeDrafts.add(draft);
    console.log("Draft created with ID:", id);
    return id.toString();
  }

  // Update an existing draft
  async updateDraft(id: string, draft: ExCodeDraft): Promise<string> {
    draft.lastUpdated = Date.now();
    return this.rw(this.exCodeDrafts, async () => {
      const existing = await this.getDraftById(id);
      if (!existing) {
        throw new Error(`No draft found with ID "${id}" to update.`);
      }
      const numericId = parseInt(id, 10);
      draft.id = numericId;
      await this.exCodeDrafts.put(draft);
      console.log("Draft updated with ID:", id);
      return id;
    });
  }

  // Delete a specific draft by ID
  async deleteDraft(id: string): Promise<void> {
    const numericId = parseInt(id, 10);
    await this.exCodeDrafts.delete(numericId);
    console.log("Draft deleted with ID:", id);
  }

  // Get all drafts ordered by lastUpdated descending
  async getDrafts(): Promise<ExCodeDraft[]> {
    return this.exCodeDrafts.orderBy("lastUpdated").reverse().toArray();
  }

  // Create a new empty draft
  createEmptyDraft(): ExCodeDraft {
    return {
      title: "",
      tags: [],
      one_time_run: false,
      aggregate_execution: false,
      execution_code: new Uint8Array(),
      agreement_definition_input: "",
      runtime_input_signature: "",
      output_signature: "",
      lastUpdated: Date.now(),
    };
  }
}

// Create a singleton instance
export const exCodeDatabase = new ExCodeDatabase();
