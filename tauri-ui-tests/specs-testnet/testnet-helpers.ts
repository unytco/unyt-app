import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  deepExistsTag,
  deepHasTestid,
  reattachToNewestWindow,
  waitForTag,
} from "../specs/helpers";
import { assertTestnetDataDir, testnetDataDir } from "./a2-helpers";

/**
 * Shared boot helper for the local-testnet rehearsal specs.
 *
 * A production-shaped build on a fresh sandbox surfaces the lair password prompt
 * (a real first-launch user SETS a password). The rehearsal sets a fixed one —
 * lair rejects an empty passphrase. The same passphrase unlocks every relaunch
 * of the same persona sandbox → silent reattach.
 *
 * Two hazards this handles:
 *  - The real conductor's `start_with_config` is slow → dispatch `unlock` ONCE,
 *    then wait patiently. Re-dispatching mid-boot corrupts the half-created
 *    keystore.
 *  - Direct-mode boot REPLACES the OS window once (boot → main), which for a
 *    long real-conductor boot lands mid-test and can leave the WebDriver session
 *    with zero windows for a beat. Every read re-attaches to the newest handle
 *    and rides out an empty-handle window.
 *
 * NOTE: run the suite under Xvfb (as CI does — `xvfb-run -a`). On a real GPU
 * display WebKitGTK tries the GBM/DMABUF path and the webview renders black;
 * under Xvfb it software-renders cleanly.
 */
export const TESTNET_LAIR_PASSWORD = "local-testnet-pw";

const hasNoWindow = (e: unknown) =>
  String((e as Error)?.message ?? e).includes("no such window");

/** deepExistsTag that survives the boot window recreate. */
async function existsResilient(tag: string): Promise<boolean> {
  try {
    return await deepExistsTag(tag);
  } catch (e) {
    if (hasNoWindow(e)) {
      await reattachToNewestWindow();
      return false;
    }
    throw e;
  }
}

/** deepHasTestid that survives the boot window recreate. */
async function testidResilient(testid: string): Promise<boolean> {
  try {
    return await deepHasTestid(testid);
  } catch (e) {
    if (hasNoWindow(e)) {
      await reattachToNewestWindow();
      return false;
    }
    throw e;
  }
}

async function dispatchUnlock(password: string): Promise<void> {
  try {
    await browser.execute((pw: string) => {
      const walk = function* (root: Document | ShadowRoot): Generator<Element> {
        for (const el of root.querySelectorAll("*")) {
          yield el;
          if ((el as HTMLElement).shadowRoot)
            yield* walk((el as HTMLElement).shadowRoot!);
        }
      };
      for (const el of walk(document)) {
        if (el.tagName.toLowerCase() === "lair-password-prompt") {
          el.dispatchEvent(
            new CustomEvent("unlock", {
              detail: { password: pw },
              bubbles: true,
              composed: true,
            }),
          );
          return;
        }
      }
    }, password);
  } catch (e) {
    if (!hasNoWindow(e)) throw e;
    await reattachToNewestWindow();
  }
}

/**
 * The boot agent key for a persona, read from the app's own rolling log
 * (`NetworkSetupRequired { agent_key: "uhCAk…" }`). This is the deterministic
 * pre-install source — the DOM `agentKey` binding is unreliable across the boot
 * window replace, and the key is needed BEFORE any install (to allow-list it).
 * `sandboxRoot` is the persona sandbox (`UNYT_TESTNET_SANDBOX` / `/tmp/ut-<agent>`);
 * the logs live under the isolated `.testnet` build's data dir (see testnetDataDir).
 */
export function readBootAgentKey(sandboxRoot: string): string {
  const logDir = path.join(assertTestnetDataDir(testnetDataDir(sandboxRoot)), "logs");
  const files = readdirSync(logDir).filter((f) => f.startsWith("unyt."));
  for (const f of files.sort().reverse()) {
    const txt = readFileSync(path.join(logDir, f), "utf8");
    const m = txt.match(/NetworkSetupRequired \{ agent_key: "(uhCAk[^"]+)"/);
    if (m) return m[1];
  }
  throw new Error(`no NetworkSetupRequired agent_key in ${logDir}`);
}

/**
 * Boot a fresh production build past the lair prompt to the first-launch
 * dashboard. All window-replace handling lives here so the caller sees a clean
 * post-boot state.
 */
export async function bootPastLairPrompt(
  password = TESTNET_LAIR_PASSWORD,
): Promise<void> {
  await browser.waitUntil(
    async () =>
      (await existsResilient("lair-password-prompt")) ||
      (await existsResilient("network-dashboard")),
    {
      timeout: 120_000,
      timeoutMsg: "neither the lair prompt nor the dashboard appeared",
    },
  );

  // Set the password: dispatch the prompt's `unlock` event exactly ONCE, then
  // wait. The real start_with_config takes many seconds and holds the prompt up
  // while it runs — re-dispatching mid-attempt starts a SECOND unlock that races
  // the half-created keystore (→ LairInvalidPassword). One dispatch, then be
  // patient.
  if (await existsResilient("lair-password-prompt")) {
    await dispatchUnlock(password);
  }

  await waitForTag("network-dashboard", 300_000);
  await reattachToNewestWindow();
  await browser.pause(1_000);
}

/**
 * Relaunch over a WARM persona sandbox (already joined) and prove SILENT
 * REATTACH: unlock the existing lair, then land on a terminal ready view — the
 * home dashboard (the joined network in the list) OR the app shell (auto-reopened
 * into it) — WITHOUT the first-launch create/join flow. The account + network
 * survived the install-over; the caller confirms it cryptographically by matching
 * the recorded DNA hash.
 *
 * Returns which terminal view rendered ("home" | "app"), so the caller can route
 * to the home dashboard for the update-notice check if the app auto-reopened.
 */
export async function reattachToReady(
  password = TESTNET_LAIR_PASSWORD,
): Promise<"home" | "app"> {
  await browser.waitUntil(
    async () =>
      (await existsResilient("lair-password-prompt")) ||
      (await testidResilient("unyt-home-dashboard")) ||
      (await testidResilient("unyt-app-shell")),
    {
      timeout: 120_000,
      timeoutMsg: "neither the lair prompt nor a ready view appeared on relaunch",
    },
  );

  // Warm lair: dispatch `unlock` ONCE (same race hazard as first launch) then be
  // patient — start_with_config re-opens the existing keystore + conductor.
  if (await existsResilient("lair-password-prompt")) {
    await dispatchUnlock(password);
  }

  // A warm, joined sandbox must NOT drop to first-launch. Wait for a terminal
  // ready view; a stuck boot or a create/join screen fails the timeout.
  await browser.waitUntil(
    async () =>
      (await testidResilient("unyt-home-dashboard")) ||
      (await testidResilient("unyt-app-shell")),
    {
      timeout: 300_000,
      interval: 2_000,
      timeoutMsg: "reattach never reached the home dashboard or app shell",
    },
  );
  await reattachToNewestWindow();
  await browser.pause(1_000);
  return (await deepHasTestid("unyt-app-shell")) ? "app" : "home";
}
