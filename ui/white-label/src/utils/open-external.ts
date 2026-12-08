import { isTauriContext } from "./conts";

/** Validate a link that came off the network before handing it to the OS URL opener. No host
 * allowlist, unlike `isAllowedReleaseUrl`: these are bridges a value network picks, so pinning
 * hosts would leave a bridge on a new domain unreachable until the next app release. The parser
 * strips whitespace, so open the string you validated, not one derived from it. */
export function isWebUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length === 0) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === "https:" || parsed.protocol === "http:";
}

/** Open a URL in the OS browser. In Tauri the embedded webview must hand off to
 * the shell (shell:allow-open is granted); on web, a normal new tab. */
export async function openExternal(url: string): Promise<void> {
  if (isTauriContext()) {
    const { open } = await import("@tauri-apps/plugin-shell");
    await open(url);
  } else {
    window.open(url, "_blank", "noopener");
  }
}
