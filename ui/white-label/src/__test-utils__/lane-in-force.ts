import { decodeHashFromBase64, encodeHashToBase64 } from "@holochain/client";
import { encode } from "@msgpack/msgpack";
import type { LaneResponse } from "../types/lane";

/** One lane with two versions of its definition: the one in force, and a pending edit
 * that replaces it at its boundary. Each version names its own bridge and bridging agent. */

const actionHash = (fill: number) =>
  encodeHashToBase64(new Uint8Array([0x84, 0x29, 0x24, ...Array(36).fill(fill)]));

export const LANE_ID = actionHash(1);
export const IN_FORCE = actionHash(2);
export const PENDING = actionHash(3);
export const IN_FORCE_AGREEMENT = "uhCkk_bridge_in_force";
export const PENDING_AGREEMENT = "uhCkk_bridge_pending";
export const IN_FORCE_AGENT = "uhCAk_bridge_in_force";
export const PENDING_AGENT = "uhCAk_bridge_pending";

/** A version's content as its entry holds it, which carries neither the lane's id nor
 * the version's own hash. */
function content(agreement: string, agent: string, start: number) {
  return {
    effective_start_date: start,
    expiration_date: start + 1_000,
    special_agents: {
      bridging_agent: { pub_key: agent, address_book_data: {} },
      ops_accounts: [],
      service_infrastructure_account: null,
      unit_issuers: {},
    },
    rave_agreements: {
      credit_limit_adjustment: null,
      bridging_agreement: agreement,
      proof_of_service: "uhCkk_pos",
    },
    additional_special_agents: [],
    additional_rave_agreements: [],
    service_units: { "1": "uhCkk_hot_unit" },
  };
}

const CONTENT: Record<string, ReturnType<typeof content>> = {
  [IN_FORCE]: content(IN_FORCE_AGREEMENT, IN_FORCE_AGENT, 1_000),
  [PENDING]: content(PENDING_AGREEMENT, PENDING_AGENT, 2_000),
};

/** The lane as `get_all_lane` answers it, with `newest` as its newest definition. */
export function laneWithNewest(newest: string): LaneResponse {
  return {
    basic_properties: {
      id: LANE_ID,
      name: "HOT lane",
      abbreviation: "HOT",
      description: "",
      url: "",
      theme: "",
      lane_editors: [],
    },
    definition: { origin_id: LANE_ID, definition_hash: newest, ...CONTENT[newest] },
  } as unknown as LaneResponse;
}

/** `get_lane_definitions_in_force`, answering each newest hash with the version `inForce`
 * maps it to and leaving out one it does not map, and `hdk_must_get_valid_record` for
 * either version. */
export function inForceAnswers(inForce: Record<string, string>) {
  return {
    get_lane_definitions_in_force: (newest: Uint8Array[]) =>
      newest
        .map(hash => inForce[encodeHashToBase64(hash)])
        .filter((hash): hash is string => hash !== undefined)
        .map(hash => decodeHashFromBase64(hash)),
    hdk_must_get_valid_record: (hash: Uint8Array) => {
      const version = CONTENT[encodeHashToBase64(hash)];
      if (!version) throw new Error(`no record at ${encodeHashToBase64(hash)}`);
      return {
        signed_action: { hashed: { hash, content: {} }, signature: new Uint8Array(64) },
        entry: { Present: { entry_type: "App", entry: encode(version) } },
      };
    },
  };
}
