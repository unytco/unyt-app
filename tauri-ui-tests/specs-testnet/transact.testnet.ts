import { readFileSync } from "node:fs";
import path from "node:path";
import {
  assertRealBuild,
  deepCallMethod,
  deepClickText,
  deepExistsTag,
  deepGetProp,
  deepSetProp,
  deepTestids,
  navigateTo,
  snap,
  waitForTestid,
} from "../specs/helpers";
import { testnetDir } from "./a2-helpers";

/**
 * Local-testnet rehearsal, flow 1 (transact): the sending persona relaunches
 * over its persistent sandbox (silent reattach to the installed network), pays
 * the other persona through the real transfer modal, and the spec records the
 * outcome. Run once with UNYT_TESTNET_AGENT=user1 (sender: proposes the pay)
 * and the ledgers are then checked on the receiving persona's next launch —
 * RAVE transfers are propose → accept, so personas act sequentially.
 *
 * Env: UNYT_TESTNET_AGENT · UNYT_TESTNET_PAY_TO (counterparty agent key) ·
 *      UNYT_TESTNET_PAY_AMOUNT (default "5") · UNYT_TESTNET_DIR (when PAY_TO is unset)
 */

const AGENT = process.env.UNYT_TESTNET_AGENT || "user1";
const PAY_TO =
  process.env.UNYT_TESTNET_PAY_TO ||
  readFileSync(
    path.join(
      testnetDir(),
      `agent-${process.env.UNYT_TESTNET_PAY_TO_AGENT || "user2"}.key`,
    ),
    "utf8",
  ).trim();
const AMOUNT = process.env.UNYT_TESTNET_PAY_AMOUNT || "5";

describe(`Rehearsal flow 1 — ${AGENT} pays ${AMOUNT} to a counterparty`, () => {
  it("reattaches to the installed network and submits a transfer", async () => {
    await assertRealBuild();
    // Relaunch over the persistent sandbox: no setup screens — straight into
    // the shell (the silent-reattach property flow 2 also relies on).
    await waitForTestid("unyt-app-shell", 600_000);
    await snap(`${AGENT}-10-reattached`);

    // Reach the transactions surface, then the transfer (pay) modal.
    await navigateTo("transactions");
    await browser.pause(1500);
    if (!(await deepExistsTag("transfer-credits"))) {
      // Try the visible affordances; dump the live testids if the UI shape
      // differs so the failure teaches the real selector.
      const clicked =
        (await deepClickText("Pay")) ||
        (await deepClickText("Send")) ||
        (await deepClickText("New Transaction"));
      if (!clicked) {
        console.log("[rehearsal] testids:", await deepTestids());
        throw new Error(
          "no Pay/Send affordance found on the transactions surface",
        );
      }
      await browser.pause(800);
    }

    // Fill the modal by its own state (the suite's prop-driven pattern) and
    // submit through its handler so validation runs exactly as a click would.
    await deepSetProp("transfer-credits", "isOpen", true);
    await browser.pause(400);
    await deepSetProp("transfer-credits", "counterparty", PAY_TO);
    const transfers = await deepGetProp("transfer-credits", "transfers");
    if (!Array.isArray(transfers) || transfers.length === 0) {
      throw new Error(
        `transfer-credits.transfers unexpected: ${JSON.stringify(transfers)}`,
      );
    }
    transfers[0] = { ...transfers[0], amount: AMOUNT };
    await deepSetProp("transfer-credits", "transfers", transfers);
    await browser.pause(300);
    await snap(`${AGENT}-11-transfer-filled`);

    const submitted =
      (await deepCallMethod("transfer-credits", "_handleSubmit")) !==
        undefined ||
      (await deepClickText("Confirm")) ||
      (await deepClickText("Pay"));
    if (!submitted) throw new Error("could not submit the transfer");

    // The submit lands a proposal on chain; give the zome round-trip a moment
    // and capture the resulting state for the record.
    await browser.pause(8000);
    await snap(`${AGENT}-12-transfer-submitted`);
    console.log("[rehearsal] transfer submitted:", AMOUNT, "→", PAY_TO);
  });
});
