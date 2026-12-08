import { ActionHash, AgentPubKey } from "@holochain/client";
import { connectionService } from "./connection-service";

/**
 * What a presence check concluded. `unknown` is not evidence either way: the
 * network could not answer, so the agent may well be there.
 */
export type AgentPresence = "present" | "absent" | "unknown";

/**
 * Narrow a presence lookup to what it actually established. `agentDataPresent`
 * returns its failure as an `Error` value rather than throwing, so a caller that
 * only tests for `true` reports every unreachable conductor as a missing agent.
 *
 * Anything that is not literally `true` or `false` is an incomplete check, which also
 * covers a zome answering with something other than the boolean its call site asserts.
 */
export function toAgentPresence(result: boolean | Error): AgentPresence {
  if (result === true) return "present";
  if (result === false) return "absent";
  return "unknown";
}

/**
 * Service for handling ledger-related operations
 */
export class StatusService {
  /**
   * Asks the value network whether it holds this agent. Reports a failed lookup as an
   * `Error` value, which `toAgentPresence` reads as a check that did not complete.
   */
  async agentDataPresent(id: AgentPubKey): Promise<boolean | Error> {
    try {
      const agentExists: boolean = await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "check_agent_exists",
        payload: id,
      });
      return agentExists;
    } catch (error) {
      console.warn("check_agent_exists did not complete:", error);
      return error instanceof Error
        ? error
        : new Error("check_agent_exists did not complete: " + String(error));
    }
  }

  /**
   * Whether the network holds a valid record at this action hash.
   *
   * `hdk_must_get_valid_record(input: ActionHash) -> ExternResult<Record>`
   * (`dnas/alliance/zomes/coordinator/transactor/src/externs/helper.rs:65`) errors when the
   * record is missing or invalid, so the call resolving is itself the "yes". Hence the
   * conversion here.
   *
   * `ActionHash` and `AgentPubKey` are both `Uint8Array` aliases, so this signature is the
   * only thing that can say which one a caller owes.
   */
  async validRecord(actionHash: ActionHash): Promise<boolean | Error> {
    try {
      const record: unknown = await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "hdk_must_get_valid_record",
        payload: actionHash,
      });
      return !!record;
    } catch (error) {
      console.warn("Error validating record:", error);
      return error instanceof Error
        ? error
        : new Error("Failed to validate record: " + String(error));
    }
  }
}

// Create a singleton instance
export const statusService = new StatusService();
