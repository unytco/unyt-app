import { assertRealBuild, reattachToNewestWindow, snap } from "../specs/helpers";
import {
  assertTestnetDataDir,
  captureFromSandbox,
  readHfBalance,
  reattachToJoinedShell,
  sandboxHome,
} from "./a2-helpers";

/**
 * A2 PHASE 1 — SILENT REATTACH. Relaunch the app over the SAME persistent
 * persona sandbox (UNYT_TESTNET_AGENT=a2user → /tmp/ut-a2user) after the join
 * run, unlock lair with the same password, and prove the joined network
 * PERSISTED — NO re-join / network-setup screens.
 *
 * On relaunch the runtime boots to `Ready` (networks present) with viewMode
 * "home", so it lands on the JOINED HOME DASHBOARD (unyt-home-dashboard) showing
 * the persisted network card — it does NOT auto-enter the network's shell
 * (app-element.ts:1622 gates unyt-app-shell on viewMode !== "home"). The proof
 * of a silent reattach is therefore: that joined card is present (not a
 * first-launch join prompt); clicking it enters the network → unyt-app-shell,
 * where the HF balance re-reads through the same <ledger-status> selector. That
 * whole landing is reattachToJoinedShell() (shared with a2-accept).
 *
 * Run as a SEPARATE wdio invocation from a2-join (a new session = a real
 * relaunch), same UNYT_TESTNET_AGENT so the sandbox/keystore is reused.
 *
 * Env: UNYT_TESTNET_AGENT=a2user · UNYT_TESTNET_LAIR_PASSWORD (default testnet1234) ·
 *      UNYT_TESTNET_NETWORK_NAME (default "Local Testnet A") ·
 *      UNYT_TESTNET_EXPECT_DNA (default = fleet local-a DNA) · UNYT_UI_TEST_SHOTS.
 */

const LAIR_PASSWORD = process.env.UNYT_TESTNET_LAIR_PASSWORD || "testnet1234";
const NETWORK_NAME = process.env.UNYT_TESTNET_NETWORK_NAME || "Local Testnet A";
const EXPECT_DNA =
  process.env.UNYT_TESTNET_EXPECT_DNA || "uhC0kqvDD-bbjEI7p3bobD7UKz0KTuzC4PGqSTAVNqj7OjNN5Dlk1";

describe("A2 phase 1 — silent reattach (relaunch over the joined sandbox)", () => {
  it("relaunches → lair unlock → joined dashboard (no re-join) → enter → shell + balance", async () => {
    await assertRealBuild();
    console.log(`[a2-reattach] sandbox: ${sandboxHome()}`);

    await reattachToJoinedShell({
      password: LAIR_PASSWORD,
      networkName: NETWORK_NAME,
      expectDna: EXPECT_DNA,
      snapPrefix: "a2-reattach",
    });

    await browser.pause(Number(process.env.UNYT_TESTNET_WARMUP_MS ?? "") || 30_000);
    await reattachToNewestWindow();
    await snap("a2-reattach-joined-shell");

    // Persistence + reusable-selector confirmation.
    const cap = captureFromSandbox();
    assertTestnetDataDir(cap.dataDir);
    console.log(`[a2-reattach] persisted DNA: ${cap.dnaHash} (expected ${EXPECT_DNA})`);
    if (cap.dnaHash !== EXPECT_DNA) {
      throw new Error(`reattach: persisted DNA ${cap.dnaHash} != expected ${EXPECT_DNA}`);
    }

    const balance = await readHfBalance();
    console.log(
      `[a2-reattach] HF balance (unit 0) after reattach: dom="${balance.domValue} ${balance.domUnit}" ` +
        `store={status:${balance.storeStatus}, balance0:${balance.storeBalance0}, fees_owed:${JSON.stringify(balance.storeFeesOwed)}}`
    );
    if (balance.domValue == null) throw new Error("reattach: ledger-status never rendered a balance");
  });
});
