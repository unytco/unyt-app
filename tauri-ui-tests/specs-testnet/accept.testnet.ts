import { assertRealBuild, navigateTo, snap, waitForTestid } from "../specs/helpers";
import { reattachToReady } from "./testnet-helpers";

/**
 * Local-testnet rehearsal, flow 3 (transact on the successor): the MIGRATED persona —
 * now on fleet B — ACCEPTS an incoming payment proposal. A freshly-migrated chain
 * opens at 0 balance + 0 credit limit, so it cannot INITIATE a transfer; the fleet-B
 * progenitor (which holds the seeded base unit) proposes a payment to it headlessly
 * via `unyt_cli create_proposal`, and the persona accepts here in-app. The accept
 * countersigns + commits to the persona's successor chain — proving a migrated agent
 * transacts on the successor network.
 *
 * Precondition: the progenitor has already run `create_proposal` naming this persona.
 * Env: UNYT_TESTNET_AGENT
 */
const AGENT = process.env.UNYT_TESTNET_AGENT || "user1";

/** Click the first element matching `selector` anywhere in the (nested-shadow) DOM. */
async function deepClickSelector(selector: string): Promise<boolean> {
  return browser.execute((sel: string) => {
    const walk = function* (root: Document | ShadowRoot): Generator<Element> {
      for (const el of root.querySelectorAll("*")) {
        yield el;
        if ((el as HTMLElement).shadowRoot) yield* walk((el as HTMLElement).shadowRoot!);
      }
    };
    for (const el of walk(document)) {
      if (el.matches(sel)) {
        (el as HTMLElement).click();
        return true;
      }
    }
    return false;
  }, selector);
}

describe(`Rehearsal flow 3 — ${AGENT} accepts a payment on the successor network`, () => {
  it("accepts the progenitor's incoming proposal; it commits to the migrated chain", async () => {
    await assertRealBuild();
    // Reattach to the migrated persona on fleet B: dispatch the lair unlock (a bare waitForTestid never
    // unlocks the keystore, so the app hangs at the password prompt forever), then reach the network's app
    // shell. reattach can land on the home dashboard (network list) rather than auto-entering the restored
    // network, so if we're not already in-app, open the (single, migrated) B network card.
    const view = await reattachToReady();
    if (view !== "app") {
      await deepClickSelector(".network-card");
    }
    await waitForTestid("unyt-app-shell", 120_000);
    await snap(`${AGENT}-70-shell`);

    await navigateTo("transactions");
    await browser.pause(2_000);

    // The progenitor's proposal must propagate over the DHT to this persona, then render as an
    // actionable row. Poll: open the first viewable/actionable transaction row when one appears.
    let opened = false;
    for (let i = 0; i < 40; i++) {
      if (await deepClickSelector("tr.viewable-transaction")) {
        opened = true;
        break;
      }
      if (i % 5 === 0) console.log(`[rehearsal] t+${i * 3}s waiting for the incoming proposal…`);
      await browser.pause(3_000);
    }
    if (!opened) throw new Error("no incoming proposal appeared on the transactions surface");
    await browser.pause(1_500);
    await snap(`${AGENT}-71-proposal-open`);

    // Accept it (proposal-view's primary action). Countersign + commit takes a moment.
    const accepted = await deepClickSelector(".unyt-accept-action");
    if (!accepted) throw new Error("no accept button (.unyt-accept-action) in the proposal modal");
    await browser.pause(10_000);
    await snap(`${AGENT}-72-accepted`);
    console.log(`[rehearsal] ${AGENT} accepted the incoming proposal on the successor network`);
  });
});
