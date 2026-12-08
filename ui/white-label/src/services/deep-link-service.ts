import { decodeHashFromBase64 } from "@holochain/client";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { sessionManager } from "./client/session-manager";
import { networkManager } from "./client/network-manager";
import { migrationModeService } from "./migration-mode-service";
import { isTauriContext } from "../utils/conts";
import { escapeRegExp } from "../utils/escape-reg-exp";
import { showToast as showPortalToast } from "../utils/toast";

type TransferMode = "pay" | "request";

interface TransferPreload {
  mode: TransferMode;
  to?: string;
  note?: string;
  transfers?: Array<{ amount: string; unit: string }>;
}

type DeepLinkIntent =
  | { kind: "open"; dnaHash: Uint8Array; raw: string }
  | { kind: "transfer"; dnaHash: Uint8Array; preload: TransferPreload; raw: string };

const SCHEME_PREFIX = `(?:${__DEEP_LINK_SCHEMES__.map(escapeRegExp).join("|")})://`;
const SCHEME_RE = new RegExp(`^${SCHEME_PREFIX}`);
const DEEP_LINK_RE = new RegExp(`^${SCHEME_PREFIX}([^/?#]+)/([^?#]+)(\\?[^#]*)?`);

/**
 * Parses URLs of the form:
 *   <scheme>://open/<dnaHashB64>
 *   <scheme>://transfer/<dnaHashB64>?mode=pay|request&to=...&amount=...&unit=...&note=...
 *
 * `amount` and `unit` may repeat for multi-transfer links; they are paired by
 * index (so the Nth amount goes with the Nth unit).
 */
export function parseDeepLink(urlStr: string): DeepLinkIntent | null {
  if (!SCHEME_RE.test(urlStr)) {
    console.warn("[DeepLink] Not one of this build's schemes:", urlStr);
    return null;
  }

  const match = urlStr.match(DEEP_LINK_RE);
  if (!match || !match[1] || !match[2]) {
    console.warn("[DeepLink] Unrecognized URL shape:", urlStr);
    return null;
  }
  const action = match[1];
  const hashB64 = match[2];
  const queryPart = match[3];

  let dnaHash: Uint8Array;
  try {
    dnaHash = decodeHashFromBase64(decodeURIComponent(hashB64));
  } catch (e) {
    console.warn("[DeepLink] Failed to decode DNA hash:", hashB64, e);
    return null;
  }

  if (action === "open") {
    return { kind: "open", dnaHash, raw: urlStr };
  }

  if (action === "transfer") {
    const query = new URLSearchParams(queryPart?.slice(1) ?? "");
    const mode = query.get("mode") as TransferMode | null;
    if (mode !== "pay" && mode !== "request") {
      console.warn("[DeepLink] transfer link is missing required mode=pay|request:", urlStr);
      return null;
    }

    const preload: TransferPreload = { mode };
    const to = query.get("to");
    if (to) preload.to = to;
    const note = query.get("note");
    if (note) preload.note = note;

    const amounts = query.getAll("amount");
    const units = query.getAll("unit");
    if (amounts.length > 0) {
      preload.transfers = amounts.map((amount, i) => ({
        amount,
        unit: units[i] ?? "",
      }));
    }

    return { kind: "transfer", dnaHash, preload, raw: urlStr };
  }

  console.warn("[DeepLink] Unknown action:", action, "in", urlStr);
  return null;
}

/** Transient warning/error toast for deep-link handling (message is escaped by
 * the shared helper, since it can carry URL-derived text). */
function showToast(message: string, variant: "warning" | "danger" | "primary" = "warning") {
  showPortalToast({ variant, icon: "exclamation-triangle", message, duration: 5000 });
}

class DeepLinkService {
  private unlisten: UnlistenFn | null = null;
  private processing = false;
  private queue: DeepLinkIntent[] = [];
  private started = false;

  /**
   * Subscribe to Tauri deep-link events. Safe to call multiple times; the
   * second call is a no-op. On non-Tauri contexts (browser/weave) this is a
   * no-op since custom-scheme URLs never reach the webview.
   */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    if (!isTauriContext()) {
      console.debug("[DeepLink] Skipping start (non-Tauri context)");
      return;
    }

    try {
      const { listen } = await import("@tauri-apps/api/event");
      this.unlisten = await listen<string>("unyt://deep-link", event => {
        this.handleUrl(event.payload);
      });
      console.info("[DeepLink] Listening for unyt://deep-link events");
    } catch (e) {
      console.error("[DeepLink] Failed to attach Tauri event listener:", e);
    }
  }

  stop(): void {
    this.unlisten?.();
    this.unlisten = null;
    this.started = false;
  }

  /**
   * Programmatic entrypoint -- mostly used by tests and by the
   * single-instance argv fallback path.
   */
  handleUrl(urlStr: string): void {
    const intent = parseDeepLink(urlStr);
    if (!intent) {
      showToast(`Invalid link: ${urlStr}`, "danger");
      return;
    }
    this.queue.push(intent);
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    try {
      while (this.queue.length > 0) {
        const intent = this.queue.shift()!;
        try {
          await this.apply(intent);
        } catch (e) {
          console.error("[DeepLink] Failed to apply intent:", intent, e);
        }
      }
    } finally {
      this.processing = false;
    }
  }

  private async apply(intent: DeepLinkIntent): Promise<void> {
    // Make sure the network list is populated before looking up a match.
    if (networkManager.networks.get().length === 0) {
      await networkManager.refreshNetworks();
    }

    const network = networkManager.findByDnaHash(intent.dnaHash);
    if (!network) {
      console.warn("[DeepLink] Network not installed for intent:", intent);
      showToast("Network not installed. Ask the network admin for a join link.", "warning");
      return;
    }

    // A network can still be transiently `enabled=false` (e.g. mid-uninstall, or
    // the conductor disabled the app on error) — there is no longer a user-facing
    // enable action, so just report it as currently unavailable.
    if (!network.enabled) {
      showToast(`Network \"${network.displayName}\" is currently unavailable.`, "warning");
      return;
    }

    // Transfer links are a chain mutation entry point — blocked in migration
    // mode before any session switching. Plain "open" links keep working
    // (browsing stays available while locked).
    if (intent.kind === "transfer" && migrationModeService.guardAction()) return;

    // Wait for any in-progress session operation (cold boot, switch, etc.) to
    // settle before asking sessionManager to switch networks.
    await waitForStableLifecycle();

    const alreadyOn =
      sessionManager.currentAppId.get() === network.installedAppId &&
      sessionManager.mode.get() === "app";

    if (!alreadyOn) {
      try {
        await sessionManager.switchTo(network.installedAppId);
      } catch (e) {
        console.error("[DeepLink] switchTo failed:", e);
        showToast(`Could not open network \"${network.displayName}\".`, "danger");
        return;
      }
    }

    if (intent.kind === "open") {
      navigateTo("/");
      return;
    }

    // transfer intent: navigate to the transactions view, then let it pick up
    // the preload via a window event. Small RAF wait so the view mounts.
    navigateTo("/transactions");
    await nextFrame();
    await nextFrame();

    window.dispatchEvent(
      new CustomEvent("unyt-open-transfer", {
        detail: intent.preload,
      })
    );
  }
}

/**
 * Resolves once `sessionManager.lifecycle` is not in a busy state. Used before
 * calling `switchTo` so a deep link arriving mid-boot waits for the cold start
 * to finish rather than getting ignored by the concurrency guard.
 */
function waitForStableLifecycle(timeoutMs = 30_000): Promise<void> {
  return new Promise(resolve => {
    const isBusy = () => {
      const l = sessionManager.lifecycle.get();
      return l === "switching" || l === "connecting" || l === "booting";
    };
    if (!isBusy()) {
      resolve();
      return;
    }
    const started = Date.now();
    const tick = () => {
      if (!isBusy()) {
        resolve();
        return;
      }
      if (Date.now() - started > timeoutMs) {
        console.warn("[DeepLink] waitForStableLifecycle timed out, proceeding anyway");
        resolve();
        return;
      }
      setTimeout(tick, 150);
    };
    setTimeout(tick, 150);
  });
}

function navigateTo(path: string): void {
  // The app uses page.js in hashbang mode; #! prefix keeps things consistent
  // whether or not the history API is available.
  if (window.location.hash !== `#!${path}`) {
    window.location.hash = `#!${path}`;
  }
}

function nextFrame(): Promise<void> {
  return new Promise(resolve => requestAnimationFrame(() => resolve()));
}

export const deepLinkService = new DeepLinkService();
