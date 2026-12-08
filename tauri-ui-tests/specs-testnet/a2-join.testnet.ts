import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  assertRealBuild,
  deepClickCssInHost,
  deepClickTestid,
  deepClickText,
  deepExistsCssInHost,
  deepExistsTag,
  deepHasTestid,
  deepHasText,
  deepSetProp,
  reattachToNewestWindow,
  snap,
  waitForTag,
} from "../specs/helpers";
import {
  assertTestnetDataDir,
  captureFromSandbox,
  readHfBalance,
  readVerificationCode,
  sandboxHome,
  typeInto,
  unlockLair,
} from "./a2-helpers";

/**
 * A2 PHASE 1 — drive the REAL Unyt app to join the LIVE local-a network as a
 * fresh UI persona (email_code flow), land in the joined app shell, and capture
 * the proof artifacts: the persona's AgentPubKeyB64, the joined DNA (asserted ==
 * the fleet's local-a DNA), and the BASELINE HF (unit 0) balance read off the
 * shell — the exact read to reuse for the FINAL balance after a value move.
 *
 * Template: onboarding-join-gallery.testnet.ts (the working email_code join).
 * NOT the stale join-network.testnet.ts (old identifier + "open" auth).
 *
 * Env: UNYT_TESTNET_JOIN_CODE (required) · UNYT_TESTNET_AGENT=a2user ·
 *      UNYT_TESTNET_LAIR_PASSWORD (default testnet1234) ·
 *      UNYT_TESTNET_EXPECT_DNA (default = fleet local-a DNA) ·
 *      UNYT_UI_TEST_SHOTS (gallery dir; also where a2-capture.json lands).
 */

const JOIN_CODE = process.env.UNYT_TESTNET_JOIN_CODE || "";
const LAIR_PASSWORD = process.env.UNYT_TESTNET_LAIR_PASSWORD || "testnet1234";
const EXPECT_DNA =
  process.env.UNYT_TESTNET_EXPECT_DNA || "uhC0kqvDD-bbjEI7p3bobD7UKz0KTuzC4PGqSTAVNqj7OjNN5Dlk1";
const JOIN_EMAIL = `a2-${Date.now()}@example.com`;
const OUT_DIR = process.env.UNYT_UI_TEST_SHOTS || sandboxHome();

/** Wait for the joined in-network app shell, riding the direct-mode window
 * recreate (post_conductor_ready reopens the OS window → "no such window"). */
async function waitForAppShell(timeoutMs: number): Promise<void> {
  await browser.waitUntil(
    async () => {
      try {
        if (await deepHasTestid("unyt-app-shell")) return true;
        return false;
      } catch (e) {
        if (String((e as Error)?.message ?? e).includes("no such window")) {
          await reattachToNewestWindow();
          return false;
        }
        throw e;
      }
    },
    { timeout: timeoutMs, interval: 3_000, timeoutMsg: "joined app shell (unyt-app-shell) never rendered" }
  );
  await reattachToNewestWindow();
}

describe("A2 phase 1 — fresh UI user joins local-a, captures key + DNA + baseline HF balance", () => {
  it("boots fresh → lair → paste join code → verify email+code → joined shell → capture", async () => {
    if (!JOIN_CODE) throw new Error("UNYT_TESTNET_JOIN_CODE is required");
    await assertRealBuild();

    // ── 1. First launch: unlock lair ────────────────────────────────────────
    await browser.waitUntil(
      async () => {
        try {
          return (
            (await deepExistsTag("lair-password-prompt")) || (await deepExistsTag("network-dashboard"))
          );
        } catch (e) {
          if (String((e as Error)?.message ?? e).includes("no such window")) {
            await reattachToNewestWindow();
            return false;
          }
          throw e;
        }
      },
      { timeout: 180_000, interval: 2_000, timeoutMsg: "neither lair prompt nor dashboard appeared" }
    );

    if (await deepExistsTag("lair-password-prompt")) {
      await snap("a2-lair-prompt");
      await deepSetProp("lair-password-prompt", "_showPasswordInput", true);
      await browser.pause(400);
      await unlockLair(LAIR_PASSWORD);
    }

    // ── 2. First-run home dashboard ─────────────────────────────────────────
    await waitForTag("network-dashboard", 300_000);
    await reattachToNewestWindow();
    await browser.pause(1_000);
    await snap("a2-home-dashboard");

    // ── 3. Open the Join dialog + paste the real join code ──────────────────
    if (!(await deepClickText("Join Network"))) {
      throw new Error("could not open the Join dialog (no 'Join Network' action)");
    }
    await waitForTag("network-join-dialog", 30_000);
    await browser.pause(600);
    if (!(await typeInto("network-join-dialog", "textarea", JOIN_CODE))) {
      throw new Error("could not paste the join code into the dialog textarea");
    }
    await browser.pause(700);
    await snap("a2-join-code-pasted");
    if (!(await deepClickTestid("unyt-join-submit"))) {
      throw new Error("could not click the dialog's Join submit (unyt-join-submit)");
    }

    // ── 4. Embedded joining-view: email → 6-digit code ──────────────────────
    await browser.waitUntil(
      async () => deepExistsTag("joining-view"),
      { timeout: 120_000, interval: 1_000, timeoutMsg: "the joining-view never appeared" }
    );
    await browser.waitUntil(
      async () => deepExistsCssInHost("joining-view", "input[type=email]"),
      { timeout: 60_000, interval: 1_000, timeoutMsg: "email claims form never rendered" }
    );
    await browser.pause(500);
    await snap("a2-verify-email");
    if (!(await typeInto("joining-view", "input", JOIN_EMAIL))) {
      throw new Error("could not type the email into joining-view");
    }
    await browser.pause(400);
    if (!(await deepClickCssInHost("joining-view", "button.submit-btn"))) {
      throw new Error("could not click the joining-view submit (email)");
    }

    await browser.waitUntil(
      async () => (await deepHasText("Verify your identity")) || (await deepHasText("Verification code")),
      { timeout: 90_000, interval: 1_000, timeoutMsg: "verification-code form never rendered" }
    );
    await browser.pause(500);
    await snap("a2-verify-code");

    const code = await readVerificationCode(JOIN_EMAIL);
    console.log(`[a2] verification code for ${JOIN_EMAIL}: ${code}`);
    if (!(await typeInto("joining-view", "input", code))) {
      throw new Error("could not type the verification code into joining-view");
    }
    await browser.pause(400);
    if (!(await deepClickCssInHost("joining-view", "button.submit-btn"))) {
      throw new Error("could not click the joining-view Verify button");
    }

    // ── 5. Install → boot INTO the joined network → app shell ────────────────
    await waitForAppShell(300_000);
    // A first-connect peer warm-up may be needed before the ledger/units gossip
    // in; ride it out so the baseline balance renders a concrete value.
    await browser.pause(Number(process.env.UNYT_TESTNET_WARMUP_MS) || 90_000);
    await reattachToNewestWindow();
    await snap("a2-joined-shell");

    // ── 6. Baseline HF (unit 0) balance off the joined shell ─────────────────
    const balance = await readHfBalance();
    console.log(`[a2] baseline HF balance (unit 0): dom="${balance.domValue} ${balance.domUnit}" ` +
      `store={status:${balance.storeStatus}, balance0:${balance.storeBalance0}, proposed0:${balance.storeProposed0}}`);
    await snap("a2-baseline-balance");

    // ── 7. Capture key + DNA from the persistent sandbox, and assert ─────────
    const cap = captureFromSandbox();
    assertTestnetDataDir(cap.dataDir);
    console.log(`[a2] agent key: ${cap.agentKey}`);
    console.log(`[a2] joined DNA: ${cap.dnaHash} (app id ${cap.networkAppId}) — expected ${EXPECT_DNA}`);

    const record = {
      agentPubKeyB64: cap.agentKey,
      joinedDna: cap.dnaHash,
      expectedDna: EXPECT_DNA,
      dnaMatch: cap.dnaHash === EXPECT_DNA,
      networkAppId: cap.networkAppId,
      dataDir: cap.dataDir,
      joinEmail: JOIN_EMAIL,
      baselineHfBalance: {
        domValue: balance.domValue,
        domUnit: balance.domUnit,
        storeStatus: balance.storeStatus,
        storeBalance0: balance.storeBalance0,
        storeProposed0: balance.storeProposed0,
        selector:
          "shadow-pierce to <ledger-status>; .balance-value (number) + .balance-unit (base/HF symbol). " +
          "Store: el.unytStore.ledger.get().value[0].balance['0'] (+ proposed_balance['0']).",
      },
      capturedAt: new Date().toISOString(),
    };
    mkdirSync(OUT_DIR, { recursive: true });
    writeFileSync(path.join(OUT_DIR, "a2-capture.json"), JSON.stringify(record, null, 2));
    console.log(`[a2] wrote ${path.join(OUT_DIR, "a2-capture.json")}`);

    // Proof assertions: joined the RIGHT network, as an identifiable persona.
    if (!cap.agentKey) throw new Error("no AgentPubKeyB64 captured from the boot log (join did not complete)");
    if (cap.dnaHash !== EXPECT_DNA) {
      throw new Error(`joined DNA ${cap.dnaHash} != expected local-a DNA ${EXPECT_DNA}`);
    }
    if (!(await deepHasTestid("unyt-app-shell"))) {
      throw new Error("not in the joined app shell after join");
    }
    // Baseline balance must have rendered a concrete value; expect 0 for a fresh persona.
    // Compare the RAW store value (storeBalance0), never the display text — the DOM
    // value is formatNumber()-grouped/rounded, so parseFloat on it is unreliable for a
    // non-zero balance (the reuse case for the final read).
    if (balance.domValue == null) throw new Error("ledger-status never rendered a baseline balance");
    const rawHf = balance.storeBalance0 ?? balance.domValue;
    if (Number.parseFloat(rawHf) !== 0) {
      console.warn(`[a2] NOTE: baseline HF balance is not 0 (raw="${rawHf}", dom="${balance.domValue}") for a fresh persona`);
    }
  });
});
