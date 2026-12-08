import {
  assertRealBuild,
  deepClickTestid,
  deepSetProp,
  snap,
  waitForTestid,
} from "../specs/helpers";
import { bootPastLairPrompt } from "./testnet-helpers";
import { readTestnetNetworkMetadata } from "./a2-helpers";

/**
 * Local-testnet rehearsal, flow 3 — IN-APP migration ceremony, part B (OPEN on
 * the successor via the join dialog's W8 restore). After the predecessor chain
 * closed on fleet A (migrate-close), the migrating persona JOINS fleet B; the
 * join dialog detects the close record (`/v1/migrate`), offers "restore", and
 * installs the successor cell carrying the migration package as `init_properties`
 * — opening the migrated chain on B with the SAME agent key. Proves: successor
 * opens migrated, and the recorded DNA is fleet B's.
 *
 * Precondition: part A (close) actually committed on this sandbox (chain closed).
 * Depends on delta D6 being resolved (a real notary must have approved the closing
 * summary, and must attest the close for the open). Fleet B up; its joining service on :3001; the router's
 * migration-options B→[A] populated.
 *
 * Env: UNYT_TESTNET_AGENT · UNYT_TESTNET_JOIN_CODE_B (base64 joining code for B)
 *      UNYT_TESTNET_EXPECT_DNA_B
 */

const AGENT = process.env.UNYT_TESTNET_AGENT || "user1";
const sandboxHome = process.env.UNYT_TESTNET_SANDBOX || `/tmp/ut-${AGENT}`;
const JOIN_CODE_B = process.env.UNYT_TESTNET_JOIN_CODE_B || "";
const EXPECT_DNA_B = process.env.UNYT_TESTNET_EXPECT_DNA_B || "";

describe(`Rehearsal flow 3B — ${AGENT} in-app OPEN on fleet B (W8 restore)`, () => {
  it("joins fleet B, restores the closed account, and opens the migrated chain", async () => {
    if (!JOIN_CODE_B) throw new Error("UNYT_TESTNET_JOIN_CODE_B required");
    await assertRealBuild();
    // FRESH successor (v0.94) install: boot to the first-launch screen — NOT reattachToReady, which is
    // for an already-joined home/app view. carry_forward_identity brings the CLOSING agent's key from the
    // predecessor lineage's lair. This install is UNLOCKED — the migration-mode lock lives only on the
    // closing predecessor install, never on a fresh
    // successor (version-migration/unyt-ui.md). Confirm the carried identity to reach the create/join
    // screen, then open the join dialog on the successor network.
    await bootPastLairPrompt();
    await deepSetProp("network-dashboard", "_identityConfirmed", true);

    // Open the join dialog and paste fleet B's joining code (set the textarea value + dispatch input so
    // the dialog decodes it).
    await deepSetProp("network-dashboard", "_showJoinDialog", true);
    await waitForTestid("unyt-join-submit", 30_000).catch(() => {});
    await browser.execute((code: string) => {
      const walk = function* (root: Document | ShadowRoot): Generator<Element> {
        for (const el of root.querySelectorAll("*")) {
          yield el;
          if ((el as HTMLElement).shadowRoot) yield* walk((el as HTMLElement).shadowRoot!);
        }
      };
      for (const el of walk(document)) {
        if (el.tagName.toLowerCase() === "textarea") {
          const ta = el as HTMLTextAreaElement;
          ta.value = code;
          ta.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
          return;
        }
      }
    }, JOIN_CODE_B);
    await browser.pause(1_000);
    await snap(`${AGENT}-34-join-code-pasted`);

    // Submit → the dialog's migration check queries /v1/migrate for this DNA +
    // agent key. A close record → the W8 "restore" card.
    expect(await deepClickTestid("unyt-join-submit")).toBe(true);
    // VERIFY the actual outcome (don't assume the app's fetch behaves like a curl): log the dialog's
    // real state each tick — `_migration` is checking|restore|fork|proceed, plus the fork notice + the
    // DNA it queried — so a failure shows WHICH branch it took and why.
    let found = false;
    for (let i = 0; i < 60; i++) {
      const st = await browser
        .execute(() => {
          const walk = function* (root: Document | ShadowRoot): Generator<Element> {
            for (const el of root.querySelectorAll("*")) {
              yield el;
              if ((el as HTMLElement).shadowRoot) yield* walk((el as HTMLElement).shadowRoot!);
            }
          };
          let dialog: unknown = null;
          let card = false;
          for (const el of walk(document)) {
            const tag = el.tagName?.toLowerCase();
            if (tag === "network-join-dialog") {
              const e = el as unknown as Record<string, unknown>;
              dialog = {
                migration: e._migration,
                fork: e._forkNotice,
                err: e._error,
                toDna: e._migrationToDnaB64,
                decoded: !!e._decoded,
              };
            }
            if ((el as HTMLElement).getAttribute?.("data-testid") === "unyt-join-restore") card = true;
          }
          return { dialog, card };
        })
        .catch(() => ({ dialog: null, card: false }));
      if (i % 3 === 0) console.log(`[restore] t+${i * 2}s ${JSON.stringify(st)}`);
      if (st.card) {
        found = true;
        break;
      }
      await browser.pause(2_000);
    }
    await snap(`${AGENT}-35-after-submit`);
    if (!found)
      throw new Error("unyt-join-restore card did not appear — see [restore] dialog state above");

    // Confirm → install the successor cell with the package → open the migrated
    // chain → the app shell on fleet B.
    expect(await deepClickTestid("unyt-join-restore-confirm")).toBe(true);
    await waitForTestid("unyt-app-shell", 600_000);
    await snap(`${AGENT}-36-opened-on-B`);

    // Proof: the recorded DNA is now fleet B's (the successor network).
    const meta = readTestnetNetworkMetadata(sandboxHome);
    const dnas = Object.values(meta)
      .map(e => e?.dna_hash)
      .filter(Boolean);
    console.log(`[rehearsal] ${AGENT} DNAs after restore: ${dnas.join(", ")}`);
    if (EXPECT_DNA_B && !dnas.includes(EXPECT_DNA_B)) {
      throw new Error(`fleet B DNA ${EXPECT_DNA_B} not among recorded ${dnas.join(", ")}`);
    }
  });
});
