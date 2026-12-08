import { AppClient, encodeHashToBase64 } from "@holochain/client";
import type { SmartAgreement } from "../types/agreement";
import { getCopy } from "../copy/copy";

export interface AvailableInteraction {
  role: any;
  displayName: string;
  isExecutor?: boolean;
}

/**
 * Checks for available interactions the current agent can perform on an agreement
 * @param agreement The smart agreement to check
 * @param client The Holochain client
 * @param excludeRoleId Optional role ID to exclude from results (e.g., the role that just failed)
 * @returns Array of available interactions
 */
export function checkAvailableInteractions(
  agreement: SmartAgreement,
  client: AppClient,
  excludeRoleId?: string
): AvailableInteraction[] {
  const availableInteractions: AvailableInteraction[] = [];
  const myPubKey = encodeHashToBase64(client.myPubKey);

  // Check if agreement is already fulfilled
  if (agreement.fulfilled) {
    return [];
  }

  // Check executor rules. `executor_rules` is `"Any" | { AuthorizedExecutor }`, so
  // discriminate the string variant before using `in` (which throws on a primitive).
  const rules = agreement.executor_rules;
  const canExecute =
    rules === "Any" || ("AuthorizedExecutor" in rules && rules.AuthorizedExecutor === myPubKey);

  if (canExecute && excludeRoleId !== "executor") {
    availableInteractions.push({
      role: "executor",
      displayName: getCopy("execute"),
      isExecutor: true,
    });
  }

  // Check all roles
  const roles = agreement.roles || [];
  roles.forEach((role: any) => {
    const isAuthorized =
      "Any" in role.qualification ||
      ("Authorized" in role.qualification && role.qualification.Authorized?.includes(myPubKey));

    if (isAuthorized && role.ct_role_id !== excludeRoleId) {
      availableInteractions.push({
        role: role,
        displayName: role.display_name || role.ct_role_id,
        isExecutor: false,
      });
    }
  });

  return availableInteractions;
}

/**
 * Checks if a runtime error should trigger the interaction modal
 * @param error The error object
 * @returns true if the error is a runtime error that might benefit from alternative interactions
 */
export function shouldShowInteractionModal(error: any): boolean {
  if (!(error instanceof Error)) return false;
  return error.message.includes("ErrorRuntime");
}
