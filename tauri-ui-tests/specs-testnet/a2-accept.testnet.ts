import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  assertRealBuild,
  deepHasText,
  navigateTo,
  reattachToNewestWindow,
  snap,
} from "../specs/helpers";
import { readHfBalance, reattachToJoinedShell, sandboxHome } from "./a2-helpers";

/**
 * A2 PHASE 2: in-app ACCEPT + verify conservation. The Phase-1 UI persona
 * (sandbox /tmp/ut-a2user) relaunches, silent-reattaches into the joined shell,
 * then ACCEPTS the incoming −500 HF commitment a credited fleet agent committed to it.
 * A direct commitment settles on accept (receiver +N at create_accept), so the
 * UI user's HF balance goes 0 → +500 with fees_owed 0, the +500 half of the
 * −500/+500 conservation proof (the sender already sits at −500).
 *
 * The accept is the REAL UI action (commitment-view modal's `.unyt-accept-action`
 * → _handleAccept → acceptTransaction → create_accept). To capture the returned
 * accept ActionHashB64 (the UI discards it; console.debug is DEV-only) we tap
 * `client.callZome` on the live AppClient (unytStore.client) — the same instance
 * connectionService.callZome funnels through — recording only the create_accept
 * result, changing nothing else.
 *
 * MODEL GATE: if the commitment never surfaces as an actionable row, the spec
 * dumps the transactions surface + snaps and fails loudly — that is a real
 * finding, not something to improvise around.
 *
 * Env: UNYT_TESTNET_AGENT=a2user · UNYT_TESTNET_LAIR_PASSWORD · UNYT_UI_TEST_SHOTS ·
 *      UNYT_TESTNET_EXPECT_HF (default 500) · UNYT_TESTNET_GOSSIP_MS (initial warm-up).
 */

const LAIR_PASSWORD = process.env.UNYT_TESTNET_LAIR_PASSWORD || "testnet1234";
const NETWORK_NAME = process.env.UNYT_TESTNET_NETWORK_NAME || "Local Testnet A";
const EXPECT_DNA =
  process.env.UNYT_TESTNET_EXPECT_DNA || "uhC0kqvDD-bbjEI7p3bobD7UKz0KTuzC4PGqSTAVNqj7OjNN5Dlk1";
const EXPECT_CREDIT = Number(process.env.UNYT_TESTNET_EXPECT_HF ?? "") || 500;
const OUT_DIR = process.env.UNYT_UI_TEST_SHOTS || sandboxHome();

/** Click the first element matching CSS `selector` anywhere in the nested-shadow DOM. */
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

/** Tap the live AppClient's callZome to record create_accept's ActionHashB64 return
 * on window.__a2AcceptHash. Idempotent; returns whether a client was found+wrapped. */
async function installAcceptTap(): Promise<boolean> {
  return browser.execute(() => {
    const walk = function* (root: Document | ShadowRoot): Generator<Element> {
      for (const el of root.querySelectorAll("*")) {
        yield el;
        if ((el as HTMLElement).shadowRoot) yield* walk((el as HTMLElement).shadowRoot!);
      }
    };
    for (const el of walk(document)) {
      const store = (el as unknown as { unytStore?: any }).unytStore;
      const client = store?.client;
      if (client && typeof client.callZome === "function") {
        if (client.__a2Wrapped) return true;
        const orig = client.callZome.bind(client);
        client.callZome = async function (params: any, ...rest: any[]) {
          const res = await orig(params, ...rest);
          try {
            if (params && params.fn_name === "create_accept") {
              (window as any).__a2AcceptHash = res;
            }
          } catch {
            /* ignore */
          }
          return res;
        };
        client.__a2Wrapped = true;
        return true;
      }
    }
    return false;
  });
}

async function readAcceptHash(): Promise<string | null> {
  return browser.execute(() => (window as any).__a2AcceptHash ?? null);
}

/** Diagnostics for the MODEL GATE: what the transactions surface actually shows. */
async function dumpTransactionsSurface(): Promise<unknown> {
  return browser.execute(() => {
    const walk = function* (root: Document | ShadowRoot): Generator<Element> {
      for (const el of root.querySelectorAll("*")) {
        yield el;
        if ((el as HTMLElement).shadowRoot) yield* walk((el as HTMLElement).shadowRoot!);
      }
    };
    const viewable: string[] = [];
    let actionListText = "";
    let historyText = "";
    let modalError = "";
    for (const el of walk(document)) {
      if (el.classList?.contains("viewable-transaction")) {
        viewable.push((el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 200));
      }
      if (el.classList?.contains("action-list-table")) {
        actionListText = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 400);
      }
      if (el.tagName?.toLowerCase() === "transactions-view") {
        historyText = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 500);
      }
      // The commitment/proposal modal renders <error-message> on an accept failure.
      if (el.tagName?.toLowerCase() === "error-message") {
        const t = (el.textContent || "").replace(/\s+/g, " ").trim();
        if (t) modalError = t.slice(0, 300);
      }
    }
    return { viewableRows: viewable, actionListText, transactionsViewText: historyText, modalError };
  });
}

describe("A2 phase 2 — UI user accepts the incoming commitment; balance → +500", () => {
  it("reattach → transactions → accept the incoming commitment → verify +500 / fees_owed 0", async () => {
    await assertRealBuild();
    console.log(`[a2-accept] sandbox: ${sandboxHome()}`);

    // ── 1. Reattach into the joined shell ────────────────────────────────────
    await reattachToJoinedShell({
      password: LAIR_PASSWORD,
      networkName: NETWORK_NAME,
      expectDna: EXPECT_DNA,
      snapPrefix: "a2-accept",
    });
    // Let the incoming commitment (+ its actionable link) gossip in from its sender.
    await browser.pause(Number(process.env.UNYT_TESTNET_GOSSIP_MS ?? "") || 60_000);
    await reattachToNewestWindow();
    await snap("a2-accept-shell");

    // ── 2. Pre-accept balance (expect 0) ────────────────────────────────────
    const pre = await readHfBalance();
    console.log(
      `[a2-accept] PRE-accept: dom="${pre.domValue} ${pre.domUnit}" balance0=${pre.storeBalance0} ` +
        `fees_owed=${JSON.stringify(pre.storeFeesOwed)}`
    );

    // ── 3. Transactions surface → find the actionable incoming commitment ────
    await navigateTo("transactions");
    await browser.pause(2_000);
    await reattachToNewestWindow();
    await snap("a2-accept-transactions");

    let opened = false;
    for (let i = 0; i < 60; i++) {
      if (await deepClickSelector("tr.viewable-transaction")) {
        opened = true;
        break;
      }
      if (i % 5 === 0) console.log(`[a2-accept] t+${i * 3}s waiting for the incoming commitment…`);
      await browser.pause(3_000);
      await reattachToNewestWindow();
    }
    if (!opened) {
      const dump = await dumpTransactionsSurface();
      console.log(`[a2-accept] MODEL GATE — no actionable commitment. Surface: ${JSON.stringify(dump)}`);
      await snap("a2-accept-MODELGATE-no-commitment");
      throw new Error(
        "MODEL GATE: the incoming commitment never surfaced as an actionable row. " +
          `Transactions surface dump: ${JSON.stringify(dump)}`
      );
    }
    await browser.pause(1_500);
    await snap("a2-accept-commitment-open");

    // ── 4. Accept it in-app (the real modal action) ─────────────────────────
    // Install the callZome tap NOW (modal open, client settled), NOT earlier:
    // connection-service reconnects a fresh AppClient via this.connect()→this.client
    // after the boot/window recreate and rebuilds unytStore with it, so a tap installed
    // before navigation can sit on a stale client and miss create_accept (observed as a
    // null capture). Wrapping el.unytStore.client here binds the CURRENT client the accept
    // actually funnels through. (A fully reconnect-proof capture — reading the settled
    // Receipt's source.Accept from the store — is a noted follow-up; balance conservation
    // is the hard proof either way.)
    console.log(`[a2-accept] callZome tap installed (pre-accept): ${await installAcceptTap()}`);
    if (!(await deepClickSelector(".unyt-accept-action"))) {
      throw new Error("no accept button (.unyt-accept-action) in the commitment modal");
    }
    let acceptHash: string | null = null;
    await browser
      .waitUntil(
        async () => {
          acceptHash = await readAcceptHash();
          return acceptHash != null;
        },
        { timeout: 90_000, interval: 1_000, timeoutMsg: "create_accept return not captured by the tap" }
      )
      .catch(() => {
        /* best-effort capture; balance conservation is the hard proof */
      });
    console.log(`[a2-accept] accept ActionHashB64: ${acceptHash}`);
    await browser.pause(5_000);
    await reattachToNewestWindow();
    await snap("a2-accept-accepted");

    // ── 5. Poll the ledger until the credit settles to +EXPECT_CREDIT ───────
    let post = pre;
    let reached = false;
    try {
      await browser.waitUntil(
        async () => {
          post = await readHfBalance();
          return post.storeBalance0 != null && Number.parseFloat(post.storeBalance0) === EXPECT_CREDIT;
        },
        {
          timeout: 180_000,
          interval: 3_000,
          timeoutMsg: `HF balance never reached +${EXPECT_CREDIT}`,
        }
      );
      reached = true;
    } catch {
      post = await readHfBalance();
    }
    await reattachToNewestWindow();
    await snap("a2-accept-balance");
    console.log(
      `[a2-accept] POST-accept: dom="${post.domValue} ${post.domUnit}" balance0=${post.storeBalance0} ` +
        `fees_owed=${JSON.stringify(post.storeFeesOwed)} proposed0=${post.storeProposed0}`
    );

    // ── 6. Record + verify ──────────────────────────────────────────────────
    const record = {
      uiUser: "uhCAkUAi9PaddkEN--u8JkZGpk1UwPz2mSw3AbvF9j2t80pQkd5yg",
      acceptActionHashB64: acceptHash,
      preBalanceHf: pre.storeBalance0,
      postBalanceHf: post.storeBalance0,
      postBalanceDom: post.domValue,
      postUnit: post.domUnit,
      feesOwed: post.storeFeesOwed,
      proposedBalanceHf: post.storeProposed0,
      expectedCredit: EXPECT_CREDIT,
      creditReached: reached,
      capturedAt: new Date().toISOString(),
    };
    mkdirSync(OUT_DIR, { recursive: true });
    writeFileSync(path.join(OUT_DIR, "a2-accept-capture.json"), JSON.stringify(record, null, 2));
    console.log(`[a2-accept] wrote ${path.join(OUT_DIR, "a2-accept-capture.json")}`);

    if (!reached) {
      const dump = await dumpTransactionsSurface();
      const followOn = await deepHasText("Receipt");
      throw new Error(
        `HF balance did not settle to +${EXPECT_CREDIT} (last balance0=${post.storeBalance0}). ` +
          `Receipt/finalize actionable present? deepHasText(Receipt)=${followOn}. Surface: ${JSON.stringify(dump)}`
      );
    }
    if (Object.keys(post.storeFeesOwed ?? {}).length !== 0) {
      throw new Error(
        `fees_owed is not empty after accept (got ${JSON.stringify(post.storeFeesOwed)})`
      );
    }
  });
});
