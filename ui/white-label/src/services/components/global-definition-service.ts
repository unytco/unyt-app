import { connectionService } from "../client/connection-service";
import type { ConversionSheetExt } from "../../types/conversion";
import type { UnitDetail } from "../../types/lane";
import type {
  GlobalDefinitionInput,
  InitializeGlobalDefinition,
  MigrationConfigInput,
  NewUnit,
} from "../../types/global";
import { normalizeOptionalHash } from "../../utils/normalizeOptionalHash";
import { retryOnDHTPropagation } from "../dht-retry";
import { TTLCache } from "../ttl-cache";

const GLOBAL_DEF_KEY = "__global_def__";

/**
 * Service to handle global definitions which are required for transactions
 */
export class GlobalDefinitionService {
  private _cache = new TTLCache<any>(60_000);

  /**
   * Get the current global definition.
   * Results are cached for 60s to reduce redundant zome calls.
   * When local=true, bypasses cache and uses DHT-local GetStrategy.
   */
  async getCurrentGlobalDefinition(local = false): Promise<any> {
    if (!local) {
      const cached = this._cache.get(GLOBAL_DEF_KEY);
      if (cached) return cached;
      const existing = this._cache.getInFlight(GLOBAL_DEF_KEY);
      if (existing) return existing;
    }

    const gen = this._cache.gen;
    const promise = connectionService
      .enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_current_global_definition",
        payload: local ? "Local" : null,
      })
      .then((result: any) => {
        if (!local) {
          this._cache.set(GLOBAL_DEF_KEY, result, gen);
        }
        return result;
      })
      .finally(() => {
        if (!local) {
          this._cache.deleteInFlight(GLOBAL_DEF_KEY);
        }
      });
    if (!local) {
      this._cache.setInFlight(GLOBAL_DEF_KEY, promise);
    }
    return promise;
  }

  /**
   * The newest global definition, pending or not: what an edit builds on and
   * what the next write replaces. Different from the current one whenever an
   * edit is waiting for the boundary, and editing the current one would revert
   * that edit. Uncached, because an editor must not open on a stale one.
   */
  async getLatestGlobalDefinition(): Promise<any> {
    return connectionService.enqueueZomeCall({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "get_latest_global_definition",
      payload: null,
    });
  }

  /** Invalidate the global definition cache (e.g. after initialize). */
  invalidateGlobalDefCache(): void {
    this._cache.invalidate();
  }

  /** Clear all caches (used on network switch to prevent stale cross-network data). */
  clearCache(): void {
    this._cache.invalidate();
  }

  /**
   * Initialize or update the global definition
   * @param globalDef - The global definition input
   * @param newUnitDefinitions - Optional array of new unit definitions to create
   */
  async initializeGlobalDefinition(
    globalDef: GlobalDefinitionInput,
    newUnitDefinitions: NewUnit[] = [],
    migration?: MigrationConfigInput
  ): Promise<any> {
    try {
      const { service_units, ...laneDef } = globalDef.lane_def as any;

      // Backend expects Option<ActionHashB64> for bridging agreement.
      // Never send "" (empty string) — normalize to null instead.
      if (laneDef?.rave_agreements) {
        laneDef.rave_agreements.bridging_agreement = normalizeOptionalHash(
          laneDef.rave_agreements.bridging_agreement
        );
      }

      const payload: InitializeGlobalDefinition = {
        global_definition: {
          lane_def: laneDef,
          oracles: globalDef.oracles,
          system_rave_agreements: globalDef.system_rave_agreements,
          unit_recovery: globalDef.unit_recovery,
        },
        new_unit_definitions: newUnitDefinitions,
        // The migration-config override the extern reads at TOP LEVEL — present only when a
        // wizard save set it; absent otherwise so the extern preserves the existing config.
        ...(migration ? { migration } : {}),
      };
      const result = await retryOnDHTPropagation(
        () =>
          connectionService.enqueueZomeCall({
            cap_secret: null,
            role_name: "alliance",
            zome_name: "transactor",
            fn_name: "initialize_global_definition",
            payload,
          }),
        "initializeGlobalDefinition"
      );
      this.invalidateGlobalDefCache();
      return result;
    } catch (error) {
      // console.error("Error initializing global definition:", error);
      throw error;
    }
  }

  /**
   * Get the global units details
   */
  async getGlobalUnitsDetails(): Promise<UnitDetail[]> {
    try {
      const result = await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_global_units_details",
        payload: null,
      });
      return result;
    } catch (error) {
      // console.error("Error getting global units details:", error);
      throw error;
    }
  }

  /**
   * Get the latest conversion sheet (for reference-unit estimated value in trade modal).
   * Returns null when no sheet exists or on error.
   */
  async getLatestConversionSheet(local = false): Promise<ConversionSheetExt | null> {
    try {
      const result = await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_latest_conversion_sheet",
        payload: local ? "Local" : null,
      });
      return result as ConversionSheetExt;
    } catch (error) {
      return null;
    }
  }
}

// Create a singleton instance
export const globalDefinitionService = new GlobalDefinitionService();
