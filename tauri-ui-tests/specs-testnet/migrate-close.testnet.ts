import {
  assertRealBuild,
  deepClickTestid,
  deepHasTestid,
  navigateTo,
  reattachToNewestWindow,
  snap,
  waitForTag,
  waitForTestid,
} from "../specs/helpers";
import { reattachToReady } from "./testnet-helpers";

/**
 * Local-testnet rehearsal, flow 3 — IN-APP migration ceremony, part A (CLOSE on
 * the predecessor). The migrating agent is the app's own persona — a
 * NON-progenitor agent whose in-app conductor is a clean target for the
 * successor. The router advertises `has_upgrade` A→B (the migration registry
 * must be restored — see the runbook), so the mandatory migration banner shows
 * and the wizard drives the close.
 *
 * KEY REQUIREMENT (delta D6): the close's `request_close_check` is a
 * Holochain `call_remote` to the notary AGENT. From a HOST app into a
 * CONTAINER-resident agent, that direct iroh connection needs time to establish:
 * a cold app times out ("Could not get enough notaries to approve this close."). This spec WARMS
 * UP (default 90s, `UNYT_TESTNET_WARMUP_MS`) after the banner appears, then the
 * close completes: a notary row approves, `close_agent_chain` commits, and the
 * banner flips to the permanent "migrated" state. Proven green on this machine
 * with warm-up. FALSE-GREEN TRAP: a stale `unyt_migration_closed_networks`
 * localStorage entry ticks the wizard to "done" WITHOUT committing the close —
 * always run on a FRESH sandbox, where reaching "done"/"migrated" is chain-real.
 *
 * Precondition: /tmp/ut-<AGENT> freshly joined to fleet A. Registry has
 * upgrade_targets A→B; GD trust applied both directions; the notary daemon up.
 *
 * Env: UNYT_TESTNET_AGENT · UNYT_TESTNET_SANDBOX · UNYT_TESTNET_WARMUP_MS
 */

const AGENT = process.env.UNYT_TESTNET_AGENT || "user1";
const WARMUP_MS = Number(process.env.UNYT_TESTNET_WARMUP_MS || "90000");

describe(`Rehearsal flow 3A — ${AGENT} in-app migration CLOSE on fleet A`, () => {
  it("shows the mandatory migration banner (router has_upgrade A→B)", async () => {
    await assertRealBuild();
    await reattachToReady();

    // The boot poll (migrationUpdateService.start → runCheck) derives has_upgrade
    // from the router. The banner is undismissable and shows on home + app views.
    // If the first poll hasn't landed, a manual check-updates re-runs runCheck.
    if (!(await deepHasTestid("unyt-update-banner"))) {
      // Force the migration poll from the home dashboard (a warm-boot auto-poll
      // can lag); click check-updates a few times until the banner lands.
      await navigateTo("apps").catch(() => {});
      await waitForTag("network-dashboard", 60_000).catch(() => {});
      await reattachToNewestWindow();
      for (let i = 0; i < 8 && !(await deepHasTestid("unyt-update-banner")); i++) {
        await deepClickTestid("unyt-check-updates").catch(() => {});
        await browser.pause(5_000);
      }
    }
    await waitForTestid("unyt-update-banner", 120_000);
    await snap(`${AGENT}-30-migration-banner`);
    if (WARMUP_MS > 0) {
      // Give iroh time to establish direct connections to the fleet peers (incl.
      // the notary agent the close will call_remote) before the ceremony.
      console.log(`[rehearsal] ${AGENT} warming up peer connections for ${WARMUP_MS}ms`);
      await browser.pause(WARMUP_MS);
    }
  });

  it("closes the chain on fleet A through the wizard once the notary approves its summary", async () => {
    // Open the wizard from the banner.
    expect(await deepClickTestid("unyt-update-migrate")).toBe(true);
    await waitForTestid("unyt-migration-wizard", 30_000);
    await snap(`${AGENT}-31-wizard-intro`);

    // Begin → the per-network review loads the closing preview (prepare_closing_summary).
    expect(await deepClickTestid("unyt-migration-begin")).toBe(true);
    await waitForTestid("unyt-migration-close-network", 120_000);
    await snap(`${AGENT}-32-close-review`);

    // Close this network → the notary approves the closing summary (threshold 1) →
    // close_agent_chain. Poll for the terminal state: "done" (close committed;
    // on a fresh sandbox the wizard's migrated state is chain-derived) or "retry"
    // (D6: the notary call_remote timed out, so warm-up was too short).
    expect(await deepClickTestid("unyt-migration-close-network")).toBe(true);

    let outcome: "done" | "retry" | "timeout" = "timeout";
    for (let i = 0; i < 140; i++) {
      const st = await browser
        .execute(() => {
          const walk = function* (root: Document | ShadowRoot): Generator<Element> {
            for (const el of root.querySelectorAll("*")) {
              yield el;
              if ((el as HTMLElement).shadowRoot) yield* walk((el as HTMLElement).shadowRoot!);
            }
          };
          let retry = false;
          let done = false;
          for (const el of walk(document)) {
            const t = el.getAttribute?.("data-testid");
            if (t === "unyt-migration-retry") retry = true;
            if (t === "unyt-migration-done") done = true;
          }
          return { retry, done };
        })
        .catch(() => ({ retry: false, done: false }));
      if (st.done) {
        outcome = "done";
        break;
      }
      if (st.retry) {
        outcome = "retry";
        break;
      }
      await browser.pause(3_000);
    }
    await snap(`${AGENT}-33-close-outcome`);

    if (outcome === "retry") {
      throw new Error(
        "D6: close failed at the notary check (notary call_remote timed out). Raise UNYT_TESTNET_WARMUP_MS",
      );
    }
    // "done" on a fresh sandbox = a real close (close_agent_chain committed); the
    // permanent "migrated" banner (chain-derived allClosed) confirms it.
    expect(outcome).toBe("done");
    await waitForTestid("unyt-migrated-banner", 30_000);
  });
});
