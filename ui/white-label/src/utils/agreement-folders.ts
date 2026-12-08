import type { SmartAgreement } from "../types/agreement";
import { newestVersion } from "./agreement-versions";

type Version = Pick<SmartAgreement, "tags" | "permissions" | "published_at">;

export function isExampleAgreement({ tags }: Pick<SmartAgreement, "tags">): boolean {
  return tags.some(tag => "Public" in tag && tag.Public === "example");
}

/** Every agreement but a lane, system or example one counts as public. Lane or Global permissions
 * on any version mark a lane or system agreement whatever its tags say: the DNA lets only the
 * lane's or the network's editors publish one, and an editor's later version can drop them. */
export function isPublicAgreement(versions: {
  smart_agreement: Version;
  other_versions: Version[];
}): boolean {
  const newest = newestVersion(versions);
  return (
    [versions.smart_agreement, ...versions.other_versions].every(isAuthorsOwn) &&
    newest.tags.every(tag => "Public" in tag) &&
    !isExampleAgreement(newest)
  );
}

function isAuthorsOwn({ permissions }: Version): boolean {
  const space: unknown = permissions;
  return space === "Default" || (typeof space === "object" && space !== null && "Default" in space);
}
