import { invoke } from "@tauri-apps/api/core";
import { fillCopy } from "../copy/copy";
import { BACKEND_COMMANDS, commandErrorKind } from "../types/runtime";
import { openExternal } from "../utils/open-external";
import { versionFromReleaseUrl, type BuildInfo } from "./migration-update-service";

// Kept out of migration-update-service so detection has no invoke dependency.

/** "working" while the app installs the update and relaunches into it. "refused" when the update
 * failed its checks, which never sends the user to install it by hand. "opened-page" when the
 * install failed and we opened the release page instead, and "failed" when there was no page to
 * open. */
export type InAppUpdateOutcome = "working" | "opened-page" | "refused" | "failed";

export interface InAppUpdateAttempt {
  version: string;
  outcome: InAppUpdateOutcome;
}

export function outcomeFor(
  attempt: InAppUpdateAttempt | null,
  build: BuildInfo
): InAppUpdateOutcome | null {
  return attempt?.version === build.version ? attempt.outcome : null;
}

export function outcomeText(outcome: InAppUpdateOutcome | null, version: string): string | null {
  const values = { version: `v${version}` };
  switch (outcome) {
    case "opened-page":
      return fillCopy("update-modal-opened-release-page", values);
    case "refused":
      return fillCopy("update-refused", values);
    case "failed":
      return fillCopy("update-failed", values);
    default:
      return null;
  }
}

/** Only that version's tag page on the allowlist, so a router cannot point the browser at some other
 * release or straight at a download. */
async function openReleasePage(build: BuildInfo): Promise<boolean> {
  if (!build.release_url || versionFromReleaseUrl(build.release_url) !== build.version) {
    console.warn(`no release page for v${build.version} at ${build.release_url ?? "no URL"}`);
    return false;
  }
  try {
    await openExternal(build.release_url);
    return true;
  } catch (e) {
    console.error("could not open the release page:", e);
    return false;
  }
}

async function attempt(build: BuildInfo, invokeImpl: typeof invoke): Promise<InAppUpdateOutcome> {
  try {
    await invokeImpl(BACKEND_COMMANDS.INSTALL_UPDATE, { version: build.version });
    return "working";
  } catch (e) {
    console.warn("in-app update failed:", e);
    if (commandErrorKind(e) === "refused") return "refused";
    return (await openReleasePage(build)) ? "opened-page" : "failed";
  }
}

let pending: Promise<InAppUpdateAttempt> | null = null;

/** Ask the app to install `build.version`. Success relaunches the app, so the call never settles.
 * Every surface that offers an update shares the one attempt in flight. User-initiated only.
 *
 * `invokeImpl` is injectable so the action is unit-testable without a Tauri backend. */
export function runInAppUpdate(
  build: BuildInfo,
  invokeImpl: typeof invoke = invoke
): Promise<InAppUpdateAttempt> {
  pending ??= attempt(build, invokeImpl)
    .then(outcome => ({ version: build.version, outcome }))
    .finally(() => {
      pending = null;
    });
  return pending;
}
