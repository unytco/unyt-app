import {
  decodeHashFromBase64,
  encodeHashToBase64,
  type ActionHash,
  type Record as HolochainRecord,
} from "@holochain/client";
import { decode } from "@msgpack/msgpack";
import type {
  CommonRAVEAgreements,
  GlobalUnit,
  Lane,
  LaneBasicPropertiesExt,
  LaneDefinition,
  LaneResponse,
  SpecialAgents,
} from "../../../types/lane";
import { connectionService } from "../../client/connection-service";
import { RAVEAgreementService } from "../agreement/rave-agreement-service";
import { agreementsForBridgingAgent } from "../../../utils/init_script";
import { retryOnDHTPropagation } from "../../dht-retry";
import { TTLCache } from "../../ttl-cache";

class LaneService {
  private _cache = new TTLCache<LaneResponse[]>(60_000);

  /**
   * Get all lanes from the network.
   * Results are cached for 60 seconds. Pass `forceRefresh: true` to bypass the cache.
   */
  async getAllLanes(local = false, forceRefresh = false): Promise<LaneResponse[]> {
    const key = local ? "local" : "network";
    if (!forceRefresh) {
      const cached = this._cache.get(key);
      if (cached) return cached;
      const existing = this._cache.getInFlight(key);
      if (existing) return existing;
    }

    const gen = this._cache.gen;
    const promise = connectionService
      .enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_all_lane",
        payload: local ? "Local" : "Network",
      })
      .then((result: LaneResponse[]) => {
        this._cache.set(key, result, gen);
        return result;
      })
      .catch((error: any) => {
        console.error("Error fetching Lanes:", error);
        throw error;
      })
      .finally(() => {
        this._cache.deleteInFlight(key);
      });
    this._cache.setInFlight(key, promise);
    return promise;
  }

  /**
   * The lane with its definition in force, or null while no version is in force yet.
   * `get_all_lane` answers with each lane's newest definition, which is the pending one
   * while an edit waits for its boundary, and a spend citing a pending definition is
   * refused. Which version is in force is the DNA's to answer.
   */
  async laneInForce(lane: LaneResponse): Promise<LaneResponse | null> {
    const newest = lane.definition?.definition_hash;
    if (!newest) return null;
    const [inForce] = (await connectionService.enqueueZomeCall({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "get_lane_definitions_in_force",
      payload: [decodeHashFromBase64(newest)],
    })) as ActionHash[];
    if (!inForce) return null;
    const definitionHash = encodeHashToBase64(inForce);
    if (definitionHash === newest) return lane;
    const content = await this.definitionContent(inForce);
    return {
      ...lane,
      definition: {
        ...content,
        origin_id: lane.definition.origin_id,
        definition_hash: definitionHash,
      },
    };
  }

  /** What one version of a lane definition says. Its entry carries neither the lane's id
   * nor its own hash. */
  private async definitionContent(
    hash: ActionHash
  ): Promise<Omit<LaneDefinition, "origin_id" | "definition_hash">> {
    const record: HolochainRecord = await connectionService.enqueueZomeCall({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "hdk_must_get_valid_record",
      payload: hash,
    });
    const entry = "Present" in record.entry ? record.entry.Present : null;
    if (entry?.entry_type !== "App") {
      throw new Error(`Lane definition ${encodeHashToBase64(hash)} holds no content to read`);
    }
    return decode(entry.entry) as Omit<LaneDefinition, "origin_id" | "definition_hash">;
  }

  /**
   * Invalidate the lane cache (call after lane mutations)
   */
  invalidateLaneCache(): void {
    this._cache.invalidate();
  }

  /** Clear all caches (used on network switch to prevent stale cross-network data). */
  clearCache(): void {
    this._cache.invalidate();
  }

  async initializeLane(lane: Lane): Promise<string> {
    try {
      if (import.meta.env.DEV) console.debug("Raw lane input:", JSON.stringify(lane, null, 2));
      if (import.meta.env.DEV)
        console.debug(
          "RAVE agreements input:",
          JSON.stringify(lane.definition.rave_agreements, null, 2)
        );

      const raveService = new RAVEAgreementService();
      const raveAgreements = await raveService.getCommonRAVEAgreements();
      lane.definition.rave_agreements = await agreementsForBridgingAgent(
        { ...raveAgreements, ...lane.definition.rave_agreements },
        lane.definition.special_agents.bridging_agent.pub_key
      );

      let lanePayload = {
        unit_definitions: lane.unit_definitions,
        basic_properties: {
          ...lane.basic_properties,
        },
        definition: {
          ...lane.definition,
        },
      };

      if (import.meta.env.DEV)
        console.debug("Sending lane payload:", JSON.stringify(lanePayload, null, 2));

      const result = await retryOnDHTPropagation(
        () =>
          connectionService.enqueueZomeCall({
            cap_secret: null,
            role_name: "alliance",
            zome_name: "transactor",
            fn_name: "initialize_lane",
            payload: lanePayload,
          }),
        "initializeLane"
      );

      if (import.meta.env.DEV)
        console.debug("Lane initialization result:", JSON.stringify(result, null, 2));

      this.invalidateLaneCache();
      return result;
    } catch (error: any) {
      console.error("Error initializing Lane:", error);
      throw error;
    }
  }

  /**
   * Update a lane's basic properties
   */
  async updateLaneDefinition(definition: LaneBasicPropertiesExt): Promise<string> {
    try {
      const res = await retryOnDHTPropagation(
        () =>
          connectionService.enqueueZomeCall({
            cap_secret: null,
            role_name: "alliance",
            zome_name: "transactor",
            fn_name: "update_lane_basic_properties",
            payload: definition,
          }),
        "updateLaneDefinition"
      );
      if (import.meta.env.DEV) console.debug("Lane definition updated:", JSON.stringify(res));
      this.invalidateLaneCache();
      return "Lane definition updated successfully";
    } catch (error: any) {
      console.error("Error updating Lane properties:", error);
      throw error;
    }
  }

  /**
   * Add units to a lane
   */
  async addUnitsToLane(laneId: string, units: GlobalUnit[]): Promise<string> {
    try {
      const payload = {
        lane_origin_id: laneId,
        unit_definitions: units,
      };
      if (import.meta.env.DEV)
        console.debug("Adding units to Lane:", JSON.stringify(payload, null, 2));
      const response = await retryOnDHTPropagation(
        () =>
          connectionService.enqueueZomeCall({
            cap_secret: null,
            role_name: "alliance",
            zome_name: "transactor",
            fn_name: "add_global_units",
            payload,
          }),
        "addUnitsToLane"
      );
      console.log("Units added to Lane:", response);
      this.invalidateLaneCache();
      return "Units added successfully";
    } catch (error: any) {
      console.error("Error adding units to Lane:", error);
      throw error;
    }
  }

  /**
   * Update units to a lane
   */
  async updateUnit(unit: GlobalUnit): Promise<string> {
    try {
      if (import.meta.env.DEV)
        console.debug("Updating units in Lane:", JSON.stringify(unit, null, 2));
      const response = await retryOnDHTPropagation(
        () =>
          connectionService.enqueueZomeCall({
            cap_secret: null,
            role_name: "alliance",
            zome_name: "transactor",
            fn_name: "update_unit_def",
            payload: unit,
          }),
        "updateUnit"
      );
      console.log("Units updated in Lane:", response);
      this.invalidateLaneCache();
      return "Units updated successfully";
    } catch (error: any) {
      console.error("Error updating units in Lane:", error);
      throw error;
    }
  }
  /**
   * Update a lane's RAVE agreements.
   * Preserves all other definition fields and only changes rave_agreements.
   */
  async updateLaneAgreements(
    lane: LaneResponse,
    updatedAgreements: CommonRAVEAgreements
  ): Promise<string> {
    try {
      const def = lane.definition;
      const payload = {
        origin_id: def.origin_id,
        effective_start_date: def.effective_start_date,
        expiration_date: def.expiration_date,
        rave_agreements: await agreementsForBridgingAgent(
          updatedAgreements,
          def.special_agents.bridging_agent.pub_key
        ),
        special_agents: def.special_agents,
        additional_rave_agreements: def.additional_rave_agreements || [],
        additional_special_agents: def.additional_special_agents || [],
        service_units: def.service_units || {},
      };

      if (import.meta.env.DEV)
        console.debug("Updating lane agreements:", JSON.stringify(payload, null, 2));

      const res = await retryOnDHTPropagation(
        () =>
          connectionService.enqueueZomeCall({
            cap_secret: null,
            role_name: "alliance",
            zome_name: "transactor",
            fn_name: "update_lane_definition",
            payload,
          }),
        "updateLaneAgreements"
      );

      if (import.meta.env.DEV) console.debug("Lane agreements updated:", JSON.stringify(res));
      this.invalidateLaneCache();
      return "Lane agreements updated successfully";
    } catch (error: any) {
      console.error("Error updating lane agreements:", error);
      throw error;
    }
  }

  /**
   * Update a lane's special agents.
   * Preserves all other definition fields and only changes special_agents.
   */
  async updateLaneSpecialAgents(
    lane: LaneResponse,
    updatedSpecialAgents: SpecialAgents
  ): Promise<string> {
    try {
      const def = lane.definition;
      const payload = {
        origin_id: def.origin_id,
        effective_start_date: def.effective_start_date,
        expiration_date: def.expiration_date,
        rave_agreements: await agreementsForBridgingAgent(
          def.rave_agreements,
          updatedSpecialAgents.bridging_agent.pub_key
        ),
        special_agents: updatedSpecialAgents,
        additional_rave_agreements: def.additional_rave_agreements || [],
        additional_special_agents: def.additional_special_agents || [],
        service_units: def.service_units || {},
      };

      if (import.meta.env.DEV)
        console.debug("Updating lane special agents:", JSON.stringify(payload, null, 2));

      const res = await retryOnDHTPropagation(
        () =>
          connectionService.enqueueZomeCall({
            cap_secret: null,
            role_name: "alliance",
            zome_name: "transactor",
            fn_name: "update_lane_definition",
            payload,
          }),
        "updateLaneSpecialAgents"
      );

      if (import.meta.env.DEV) console.debug("Lane special agents updated:", JSON.stringify(res));
      this.invalidateLaneCache();
      return "Lane special agents updated successfully";
    } catch (error: any) {
      console.error("Error updating lane special agents:", error);
      throw error;
    }
  }
}

// Re-export lane domain types so `src/services/index.ts` can re-export them.
export type {
  Lane,
  LaneBasicProperties,
  LaneDefinition,
  CommonRAVEAgreements,
  LaneResponse,
  SpecialAgents,
} from "../../../types/lane";

export const laneService = new LaneService();
