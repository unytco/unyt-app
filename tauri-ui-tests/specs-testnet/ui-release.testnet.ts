import {
  assertRealBuild,
  deepHasTestid,
  navigateTo,
  reattachToNewestWindow,
  snap,
  waitForTag,
  waitForTestid,
} from "../specs/helpers";
import { reattachToReady } from "./testnet-helpers";
import { readTestnetNetworkMetadata } from "./a2-helpers";

/**
 * Local-testnet rehearsal, flow 2 (UI release / patch install-over): a
 * production build launched over a persona sandbox already joined (flow 1)
 * UNLOCKS the existing lair and SILENTLY REATTACHES — to the home dashboard with
 * the joined network present, or straight into the app shell — with NO
 * first-launch create/join. The recorded DNA is unchanged (same account, same
 * network). Then the home dashboard's update check surfaces the build axis from
 * the LOCAL router: "Update available" when a newer build exists on the running
 * lineage, "up to date" once this build IS that version.
 *
 * Precondition: /tmp/ut-<AGENT> is already joined (run join-network first). The
 * router answers the build axis with `has_upgrade:false` (build-axis-only
 * registry — see the runbook).
 *
 * Env: UNYT_TESTNET_AGENT · UNYT_TESTNET_EXPECT_DNA · UNYT_TESTNET_SANDBOX
 *      UNYT_TESTNET_EXPECT_UPDATE  "available" (older build, notice) |
 *                                  "uptodate"  (this IS the newest build)
 *      UNYT_TESTNET_EXPECT_VERSION the version the notice should name (e.g. 0.93.1)
 */

const AGENT = process.env.UNYT_TESTNET_AGENT || "user1";
const sandboxHome = process.env.UNYT_TESTNET_SANDBOX || `/tmp/ut-${AGENT}`;
const EXPECT_DNA = process.env.UNYT_TESTNET_EXPECT_DNA || "";
const EXPECT_UPDATE = process.env.UNYT_TESTNET_EXPECT_UPDATE || "available";
const EXPECT_VERSION = process.env.UNYT_TESTNET_EXPECT_VERSION || "";

function recordedDna(): string | undefined {
  const meta = readTestnetNetworkMetadata(sandboxHome);
  return Object.values(meta).find(e => e?.dna_hash)?.dna_hash;
}

describe(`Rehearsal flow 2 — ${AGENT} patch install-over: silent reattach + update notice`, () => {
  it("unlocks the existing lair and reattaches to the joined network (no re-join)", async () => {
    await assertRealBuild();
    // The tell: a joined sandbox goes lair-prompt → home dashboard / app shell,
    // NEVER through first-launch create/join. reattachToReady fails the timeout
    // if the create/join flow shows (account lost) instead of a ready view.
    const landed = await reattachToReady();
    console.log(`[rehearsal] ${AGENT} reattached, landed on: ${landed}`);
    await snap(`${AGENT}-20-reattached`);

    // Cryptographic proof it is the SAME network: the recorded DNA is unchanged.
    const dna = recordedDna();
    console.log(`[rehearsal] ${AGENT} reattached DNA: ${dna}`);
    if (EXPECT_DNA && dna !== EXPECT_DNA) {
      throw new Error(`reattached DNA ${dna} != ${EXPECT_DNA} — not the same network`);
    }
  });

  it(`surfaces the "${EXPECT_UPDATE}" build state from the local router`, async () => {
    // The notice + check-updates live on the app-less HOME dashboard. Route there
    // (leaves the network if auto-reopened → mode "home") and drive the manual
    // check instead of waiting out the 30-minute poll.
    await navigateTo("apps");
    await waitForTag("network-dashboard", 60_000);
    await reattachToNewestWindow();
    await waitForTestid("unyt-check-updates", 30_000);
    await browser.execute(() => {
      const walk = function* (root: Document | ShadowRoot): Generator<Element> {
        for (const el of root.querySelectorAll("*")) {
          yield el;
          if ((el as HTMLElement).shadowRoot) yield* walk((el as HTMLElement).shadowRoot!);
        }
      };
      for (const el of walk(document)) {
        if (el.getAttribute?.("data-testid") === "unyt-check-updates") {
          (el as HTMLElement).click();
          return;
        }
      }
    });

    if (EXPECT_UPDATE === "available") {
      // Older build, newer build on the lineage → the dismissible build notice.
      await waitForTestid("unyt-build-update-notice", 90_000);
      const text = await browser.execute(() => {
        const walk = function* (root: Document | ShadowRoot): Generator<Element> {
          for (const el of root.querySelectorAll("*")) {
            yield el;
            if ((el as HTMLElement).shadowRoot) yield* walk((el as HTMLElement).shadowRoot!);
          }
        };
        for (const el of walk(document))
          if (el.getAttribute?.("data-testid") === "unyt-build-update-notice")
            return (el as HTMLElement).textContent ?? "";
        return "";
      });
      console.log(`[rehearsal] ${AGENT} update notice: ${String(text).trim()}`);
      if (EXPECT_VERSION && !String(text).includes(EXPECT_VERSION)) {
        throw new Error(`update notice did not name v${EXPECT_VERSION}: "${text}"`);
      }
      await snap(`${AGENT}-21-update-available`);
    } else {
      // This build IS the newest on the lineage → "up to date", no build notice.
      await waitForTestid("unyt-update-check-notice", 90_000);
      if (await deepHasTestid("unyt-build-update-notice")) {
        throw new Error("up-to-date build still showed the update-available notice");
      }
      await snap(`${AGENT}-21-up-to-date`);
    }
  });
});
