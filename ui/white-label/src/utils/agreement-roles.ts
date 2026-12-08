import type { EARole } from "../types/agreement";

/** The zome sends the unit variant `Any` as the bare string "Any", which the declared type leaves
 * out, so both shapes count. */
export function canActInRole(role: Pick<EARole, "qualification">, myKey: string): boolean {
  const qualification: unknown = role.qualification;
  if (qualification === "Any") return true;
  if (typeof qualification !== "object" || qualification === null) return false;
  if ("Any" in qualification) return true;
  const authorized = (qualification as { Authorized?: unknown }).Authorized;
  return Array.isArray(authorized) && authorized.includes(myKey);
}
