import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  assertRealBuild,
  deepClickCssInHost,
  deepClickText,
  deepGetProp,
  deepHasTestid,
  deepHasText,
  deepSetProp,
  snap,
  waitForTag,
} from "../specs/helpers";
import { bootPastLairPrompt, readBootAgentKey } from "./testnet-helpers";
import { readTestnetNetworkMetadata, testnetDir } from "./a2-helpers";

/**
 * Local-testnet rehearsal, flow 1 (join): a production-shaped build joins the
 * LOCAL fleet's network through the LOCAL joining service, exactly as a user
 * would — the create/join dialog with the release pack's seed + progenitor and
 * the local joining URL. The spec allow-lists its own freshly-minted agent key
 * mid-flow (the operator step the spec performs itself), then proves the app
 * landed on the FLEET's network by comparing the recorded DNA hash with the
 * fleet's deploy-result.
 *
 * Env: UNYT_TESTNET_NETWORK_NAME · UNYT_TESTNET_SEED · UNYT_TESTNET_PROGENITOR
 *      UNYT_TESTNET_JOINING_URL · UNYT_TESTNET_EXPECT_DNA · UNYT_TESTNET_AGENT
 *      UNYT_TESTNET_JOINING_LABEL (allow-list target instance, default "a")
 *      UNYT_TESTNET_DIR · UNYT_TESTNET_JOINING_SH (the local testnet's joining.sh)
 */

const stateDir = testnetDir();
const joiningSh = process.env.UNYT_TESTNET_JOINING_SH || "";
if (!existsSync(joiningSh))
  throw new Error(
    `UNYT_TESTNET_JOINING_SH must name the local testnet's joining.sh, not "${joiningSh}"`,
  );

const AGENT = process.env.UNYT_TESTNET_AGENT || "user1";
// The app sandbox is a SHORT /tmp path (unix-socket limit — see wdio.testnet.conf.ts).
const sandboxHome = process.env.UNYT_TESTNET_SANDBOX || `/tmp/ut-${AGENT}`;
const NETWORK_NAME = process.env.UNYT_TESTNET_NETWORK_NAME || "Local Testnet A";
const SEED = process.env.UNYT_TESTNET_SEED || "";
const PROGENITOR = process.env.UNYT_TESTNET_PROGENITOR || "";
// The base ONLY — the app appends `/v1/info`, `/v1/join`, … itself. Passing a
// `/v1` suffix doubles it to `/v1/v1/info` → 404.
const JOINING_URL =
  process.env.UNYT_TESTNET_JOINING_URL || "http://127.0.0.1:3000";
const EXPECT_DNA = process.env.UNYT_TESTNET_EXPECT_DNA || "";
const JOINING_LABEL = process.env.UNYT_TESTNET_JOINING_LABEL || "a";

describe(`Rehearsal flow 1 — ${AGENT} joins the local fleet network`, () => {
  it("boots fresh, allow-lists its key, joins via the local joining service, lands on the fleet DNA", async () => {
    if (!SEED || !PROGENITOR)
      throw new Error("UNYT_TESTNET_SEED / UNYT_TESTNET_PROGENITOR required");

    // 1) Fresh production-shaped boot → set the lair password → the first-launch
    //    dashboard (no networks yet → the join page, never the home dashboard).
    //    bootPastLairPrompt returns the agent key read off the dashboard,
    //    resilient to the one-time boot window replace.
    await assertRealBuild();
    await bootPastLairPrompt();
    await snap(`${AGENT}-01-first-launch`);

    // 2) Capture the fresh agent key (from the boot status in the app log) and
    //    allow-list it on the local joining instance (the operator step).
    const agentKey = readBootAgentKey(sandboxHome);
    if (!agentKey.startsWith("uhCAk"))
      throw new Error(`unexpected agent key: ${agentKey}`);
    writeFileSync(path.join(stateDir, `agent-${AGENT}.key`), agentKey);
    execFileSync(
      "bash",
      [joiningSh, "add-allowlist", JOINING_LABEL, agentKey],
      {
        stdio: "inherit",
      },
    );

    // 3) Accept the fresh key, reveal + open the Create/Join dialog (the same
    //    dialog joins an existing network when given its seed + properties).
    await deepClickText("Continue");
    await browser.pause(800);
    await deepSetProp("network-dashboard", "_showCreateButton", true);
    await browser.pause(300);
    expect(await deepClickText("Create Network")).toBe(true);
    await waitForTag("network-create-dialog");

    // 4) Admin unlock (the real operator chord; prop fallback if focus missed).
    await browser.keys(["Control", "Shift", "l"]);
    await browser.pause(500);
    if (await deepHasText("Feature Coming Soon")) {
      await deepSetProp("network-create-dialog", "_unlocked", true);
      await browser.pause(300);
    }

    // 5) The join parameters: the release pack's seed + progenitor, the LOCAL
    //    joining service URL. Same DNA modifiers ⇒ same network as the fleet.
    await deepSetProp("network-create-dialog", "_name", NETWORK_NAME);
    await deepSetProp("network-create-dialog", "_networkSeed", SEED);
    await deepSetProp("network-create-dialog", "_progenitorPubkey", PROGENITOR);
    await deepSetProp(
      "network-create-dialog",
      "_joiningServiceUrl",
      JOINING_URL,
    );
    await browser.pause(200);
    await snap(`${AGENT}-02-dialog-filled`);

    // 5b) Submit → _handleCreate → checkJoiningAuth → installApp. The local
    //     joining instance for a rehearsal uses "open" auth (see the runbook:
    //     the create dialog's non-interactive path can complete "open" and
    //     "waiting_approval" but NOT an agent_allow_list challenge, which only
    //     the joining-view signs — an app finding flagged to the architect). The
    //     provision still carries a membrane proof the DNA accepts at genesis.
    expect(
      await deepClickCssInHost("network-create-dialog", "button.btn.primary"),
    ).toBe(true);

    // 6) Join flow → install → boot into the network. A non-progenitor agent on a
    //    GD-initialized network lands in the app shell. Fail fast on a dialog error.
    await browser.waitUntil(
      async () => {
        if (await deepHasTestid("unyt-app-shell")) return true;
        const err = await deepGetProp("network-create-dialog", "_error").catch(
          () => null,
        );
        if (typeof err === "string" && err)
          throw new Error(`join failed: ${err}`);
        return false;
      },
      {
        timeout: 600_000,
        interval: 3_000,
        timeoutMsg: "app shell never rendered after join",
      },
    );
    await snap(`${AGENT}-03-in-network`);

    // 7) The proof: the install recorded the DNA hash in network_metadata — it must
    //    equal the fleet's deploy-result DNA (readTestnetNetworkMetadata reads the
    //    isolated .testnet root and asserts it loudly).
    const meta = readTestnetNetworkMetadata(sandboxHome);
    const entries = Object.values(meta);
    const dna = entries.find((e) => e?.dna_hash)?.dna_hash;
    console.log(`[rehearsal] ${AGENT} joined DNA: ${dna}`);
    if (EXPECT_DNA && dna !== EXPECT_DNA) {
      throw new Error(
        `app DNA ${dna} != fleet DNA ${EXPECT_DNA} — the app is NOT on the fleet's network`,
      );
    }
  });
});
