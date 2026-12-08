import { AppClient } from "@holochain/client";
import * as msgpack from "@msgpack/msgpack";
import { TagFilter } from "../../types/templates";
import { parseOrRaw, updateVersion } from "../../utils/formatters";
import { CodeTemplate } from "../../types/templates";
import { connectionService } from "../client/connection-service";
import { retryOnDHTPropagation } from "../dht-retry";
import { TTLCache } from "../ttl-cache";

export interface CodeTemplateInput {
  title: string;
  version: string;
  tags: TagFilter[];
  one_time_run: boolean;
  aggregate_execution: boolean;
  agreement_definition_input: string;
  runtime_input_signature: string;
  execution_code: string;
  output_signature: string;
}

export class CodeTemplateService {
  private _cache = new TTLCache<any>(30_000, 100);
  private _simpleCache = new TTLCache<any>(30_000, 100);

  constructor() {
    console.log("TransactionService constructed");
  }

  invalidateCodeTemplateCache(hash?: string): void {
    this._cache.invalidate(hash ? `template:${hash}` : undefined);
    this._simpleCache.invalidate(hash ? `simple:${hash}` : undefined);
  }

  /** Clear all caches (used on network switch to prevent stale cross-network data). */
  clearCache(): void {
    this._cache.invalidate();
    this._simpleCache.invalidate();
  }

  async createCodeTemplate(input: CodeTemplateInput) {
    console.log("Creating code template with input:", input);

    // Don't allow private tags
    input.tags = input?.tags?.filter(tag => !Object.keys(tag)?.includes("Private"));

    const payload = {
      title: input.title,
      tags: input.tags || [],
      one_time_run: input.one_time_run,
      aggregate_execution: input.aggregate_execution,
      agreement_definition_input: parseOrRaw(input.agreement_definition_input),
      runtime_input_signature: parseOrRaw(input.runtime_input_signature),
      execution_code: msgpack.encode(input.execution_code),
      output_signature: parseOrRaw(input.output_signature),
    };

    console.log("Creating code template with payload:", payload);

    try {
      const result = await retryOnDHTPropagation(
        () =>
          connectionService.enqueueZomeCall({
            cap_secret: null,
            role_name: "alliance",
            zome_name: "transactor",
            fn_name: "create_code_template",
            payload,
          }),
        "createCodeTemplate"
      );
      console.log("Code template created successfully:", result);
      this.invalidateCodeTemplateCache();
      return result;
    } catch (e: any) {
      console.error("Error creating code template:", e);
      throw e;
    }
  }

  async updateCodeTemplate(
    previous_code_template_hash: string,
    updated_code_template: CodeTemplateInput
  ) {
    console.log(
      "Updating code template with previous hash:",
      previous_code_template_hash,
      "and updated template:",
      updated_code_template
    );

    // Don't allow private tags
    updated_code_template.tags = updated_code_template.tags.filter(
      tag => !Object.keys(tag).includes("Private")
    );

    console.log(
      "Updating code template with previous hash:",
      previous_code_template_hash,
      "and updated template:",
      updated_code_template
    );

    const payload = {
      previous_code_template_hash,
      updated_code_template: {
        title: updated_code_template.title,
        version: updateVersion(updated_code_template.version),
        tags: updated_code_template.tags || [],
        one_time_run: updated_code_template.one_time_run,
        aggregate_execution: updated_code_template.aggregate_execution,
        agreement_definition_input: parseOrRaw(updated_code_template.agreement_definition_input),
        runtime_input_signature: parseOrRaw(updated_code_template.runtime_input_signature),
        execution_code: msgpack.encode(updated_code_template.execution_code),
        output_signature: parseOrRaw(updated_code_template.output_signature),
      },
    };

    console.log("Updating code template with payload:", payload);

    try {
      const result = await retryOnDHTPropagation(
        () =>
          connectionService.enqueueZomeCall({
            cap_secret: null,
            role_name: "alliance",
            zome_name: "transactor",
            fn_name: "update_code_template",
            payload,
          }),
        "updateCodeTemplate"
      );
      this.invalidateCodeTemplateCache();
      return result;
    } catch (e: any) {
      console.error("Error updating code template:", e);
      throw e;
    }
  }

  async getCodeTemplate(hash: string) {
    const key = `template:${hash}`;
    const cached = this._cache.get(key);
    if (cached) return cached;
    const existing = this._cache.getInFlight(key);
    if (existing) return existing;
    const gen = this._cache.gen;
    const promise = (async () => {
      try {
        const result = await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "get_code_template_all_versions",
          payload: hash,
        });
        this._cache.set(key, result, gen);
        return result;
      } catch (e: any) {
        console.error("Error retrieving code template:", e);
        throw e;
      }
    })().finally(() => {
      this._cache.deleteInFlight(key);
    });
    this._cache.setInFlight(key, promise);
    return promise;
  }

  async getCodeTemplateSimple(hash: string) {
    const key = `simple:${hash}`;
    const cached = this._simpleCache.get(key);
    if (cached) return cached;
    const existing = this._simpleCache.getInFlight(key);
    if (existing) return existing;
    const gen = this._simpleCache.gen;
    const promise = (async () => {
      try {
        const result = await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "get_code_template",
          payload: hash,
        });
        this._simpleCache.set(key, result, gen);
        return result;
      } catch (e: any) {
        console.error("Error retrieving code template (simple):", e);
        throw e;
      }
    })().finally(() => {
      this._simpleCache.deleteInFlight(key);
    });
    this._simpleCache.setInFlight(key, promise);
    return promise;
  }

  async getAllLatestCodeTemplates() {
    try {
      const result = await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_code_templates_lib",
        payload: null,
      });
      return result;
    } catch (e: any) {
      console.error("Error retrieving all latest code templates:", e);
      throw e;
    }
  }

  async getCodeTemplatesByFolder(folder: string, local: boolean = false) {
    try {
      if (folder == "Private") {
        const result = await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "get_my_code_templates",
          payload: null,
        });
        const filteredResult = result.filter(
          (template: CodeTemplate[]) => template[0]?.tags.length == 0
        );
        console.log(`Retrieved code templates for folder ${folder}:`, filteredResult);
        return filteredResult;
      } else {
        const result = await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "get_code_templates_by_folder",
          payload: { input: folder, local },
        });
        return result;
      }
    } catch (e: any) {
      console.error(`Error retrieving code templates for folder ${folder}:`, e);
      throw e;
    }
  }

  async getAllCodeTemplates() {
    try {
      const result = await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_code_templates_lib_all",
        payload: null,
      });
      return result;
    } catch (e: any) {
      console.error("Error retrieving code templates:", e);
      throw e;
    }
  }
}

export const codeTemplateService = new CodeTemplateService();
