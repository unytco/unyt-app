import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  assertRealBuild,
  deepClickCssInHost,
  deepClickText,
  deepClickTestid,
  deepExistsCssInHost,
  deepExistsTag,
  deepHasTestid,
  deepHasText,
  deepSetProp,
  reattachToNewestWindow,
  waitForTag,
} from "../specs/helpers";
import { testnetDir } from "./a2-helpers";

/**
 * Onboarding + network-join SCREENSHOT GALLERY, driven against the LIVE local
 * fleet (profile local-a) via the real join-CODE dialog + the email_code
 * verification flow, the path a real user walks:
 *   first launch → set lair password → first-launch Welcome → paste joining code
 *   → decoded preview → migration check → the email form →
 *   6-digit code → install → land in the joined network dashboard.
 *
 * The joining instance advertises `{ any_of: [agent_allow_list, email_code] }`,
 * so the join routes through the embedded <joining-view> (requiresInteractiveAuth
 * ⇒ true for email_code). No real email is sent: the code is written to
 * $UNYT_TESTNET_DIR/joining/dev-emails/<ts>_<email>.txt, which the spec reads.
 *
 * Files are named by STAGE then EDGE-route (1-, 1.1-, 4.1-, …) into
 * UNYT_UI_TEST_SHOTS. A few states are not reachable via live data on a
 * chain-root network (the W8 restore / W9 fork migration-decision cards, and the
 * verify-code error) — those are rendered by driving the real component @state,
 * labelled as such in the gallery INDEX. Nothing is faked beyond flipping a real
 * component into a real render branch.
 *
 * Env: UNYT_TESTNET_JOIN_CODE · UNYT_UI_TEST_SHOTS · UNYT_TESTNET_LAIR_PASSWORD
 *      UNYT_TESTNET_DIR
 */

const SHOTS_DIR = process.env.UNYT_UI_TEST_SHOTS || "";
const JOIN_CODE = process.env.UNYT_TESTNET_JOIN_CODE || "";
const LAIR_PASSWORD = process.env.UNYT_TESTNET_LAIR_PASSWORD || "testnet1234";
const devEmailsDir = path.join(testnetDir(), "joining", "dev-emails");
const JOIN_EMAIL = `gallery-${Date.now()}@example.com`;

/** Capture the real X11 window directly (xdotool + ImageMagick's `import`),
 * bypassing WebKitWebDriver's own screenshot command entirely. Observed: after a
 * `rebind_window` back to the home dashboard (the "apps" sub-pane below),
 * WebKitWebDriver's screenshot command can time out indefinitely — five separate
 * attempts, one with 3 minutes of settling first, all failed — while the window
 * itself renders fine (xwininfo shows real geometry, JS execution succeeds). Picks
 * the largest "Unyt"-titled window, since tauri-driver's placeholder window (not
 * env-injected) also matches by title but stays at a degenerate size. Last resort
 * only: this shells out and is slower than `saveScreenshot` on the common path. */
function captureWindowNatively(file: string): void {
  const ids = execFileSync("xdotool", ["search", "--name", "Unyt"], { encoding: "utf8" })
    .trim()
    .split("\n")
    .filter(Boolean);
  let bestId = "";
  let bestArea = 0;
  for (const id of ids) {
    try {
      const geom = execFileSync("xdotool", ["getwindowgeometry", "--shell", id], { encoding: "utf8" });
      const width = Number(geom.match(/WIDTH=(\d+)/)?.[1] ?? 0);
      const height = Number(geom.match(/HEIGHT=(\d+)/)?.[1] ?? 0);
      const area = width * height;
      if (area > bestArea) {
        bestArea = area;
        bestId = id;
      }
    } catch {
      /* window vanished mid-search — skip it */
    }
  }
  if (!bestId) throw new Error("no Unyt window found via xdotool");
  execFileSync("nix", ["shell", "nixpkgs#imagemagick", "--command", "import", "-window", bestId, file], {
    stdio: "inherit",
  });
}

async function shot(name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, `${name}.png`);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await browser.saveScreenshot(file);
      console.log(`[shot] ${file}`);
      return;
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      if (msg.includes("no such window")) {
        // A real window recreate — worth the full patience, it clears on its own.
        await reattachToNewestWindow();
        await browser.pause(1_500);
        continue;
      }
      if (msg.toLowerCase().includes("timeout")) {
        // A screenshot timeout with the window handle UNCHANGED (confirmed via
        // xwininfo: tauri-driver's `tauri:options` launch attaches to a placeholder
        // window — not env-injected, ~10x10 here — that only the app's own
        // `ensure_main_window` replaces, post-lair-unlock; JS execution against it
        // works (deepExistsTag/deepSetProp succeed) but WebKitWebDriver never
        // rasterizes it, so the identical screenshot only re-times-out — retrying it
        // is a guaranteed ~60s loss, and this file names a real cost for that: the
        // joining-service's email verification code expires 600s after issuance
        // (joining-service/src/auth-methods/email-code.ts), and shots 6/6.1/7/7.1/7.2
        // all land in the window between issuing it and submitting it. Give up on the
        // first timeout rather than spend the run's dwindling TTL budget on a retry
        // that has already been observed not to recover.
        break;
      }
      throw e;
    }
  }
  try {
    captureWindowNatively(file);
    console.log(`[shot] (native) ${file}`);
  } catch (e) {
    console.warn(`[shot] gave up on ${name} (native fallback also failed: ${String((e as Error)?.message ?? e)})`);
  }
}

/** Run `fn`, surviving a "no such window" by reattaching and retrying ONCE. The one
 * genuine window recreate in this flow (`ensure_main_window` replacing tauri-driver's
 * placeholder once `unlock_lair` gets the conductor to `LairReady`) can land
 * mid-dispatch on a slow real conductor, and the calls immediately after it can still
 * catch it settling — so, unlike the rest of this file's `browser.execute` calls,
 * those must survive a straggling "no such window" rather than let it escape
 * uncaught into the whole run (mirrors `testnet-helpers.ts`'s `dispatchUnlock`). */
async function survivingReplace<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!String((e as Error)?.message ?? e).includes("no such window")) throw e;
    await reattachToNewestWindow();
    return fn();
  }
}

async function unlockLair(password: string): Promise<void> {
  await survivingReplace(() => dispatchUnlockEvent(password));
}

/** `deepSetProp`, resilient to the boot-replace straggler (see `survivingReplace`). */
async function resilientSetProp(tag: string, prop: string, val: unknown): Promise<boolean> {
  return survivingReplace(() => deepSetProp(tag, prop, val));
}

async function dispatchUnlockEvent(password: string): Promise<void> {
  await browser.execute((pw: string) => {
    const walk = function* (root: Document | ShadowRoot): Generator<Element> {
      for (const el of root.querySelectorAll("*")) {
        yield el;
        if ((el as HTMLElement).shadowRoot) yield* walk((el as HTMLElement).shadowRoot!);
      }
    };
    for (const el of walk(document)) {
      if (el.tagName.toLowerCase() === "lair-password-prompt") {
        el.dispatchEvent(
          new CustomEvent("unlock", { detail: { password: pw }, bubbles: true, composed: true })
        );
        return;
      }
    }
  }, password);
}

/** Set a shadow <input>/<textarea> value inside the first `hostTag` and fire `input`
 * so the component's real handler runs. */
async function typeInto(hostTag: string, selector: string, value: string): Promise<boolean> {
  return browser.execute(
    (host: string, sel: string, val: string) => {
      const walk = function* (root: Document | ShadowRoot): Generator<Element> {
        for (const el of root.querySelectorAll("*")) {
          yield el;
          if ((el as HTMLElement).shadowRoot) yield* walk((el as HTMLElement).shadowRoot!);
        }
      };
      for (const el of walk(document)) {
        if (el.tagName.toLowerCase() === host) {
          const field = ((el as HTMLElement).shadowRoot || el).querySelector(sel) as
            | HTMLInputElement
            | HTMLTextAreaElement
            | null;
          if (field) {
            field.value = val;
            field.dispatchEvent(new Event("input", { bubbles: true }));
            return true;
          }
          return false;
        }
      }
      return false;
    },
    hostTag,
    selector,
    value
  );
}

/** Poll the dev-emails dir for THIS run's email and extract the 6-digit code. */
function readVerificationCode(email: string, timeoutMs = 60_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  const re = /Your Unyt verification code is:\s*(\d{4,8})/;
  return new Promise((resolve, reject) => {
    const tick = () => {
      try {
        const files = readdirSync(devEmailsDir)
          .filter(f => f.includes(email) && f.endsWith(".txt"))
          .sort();
        if (files.length) {
          const txt = readFileSync(path.join(devEmailsDir, files[files.length - 1]), "utf8");
          const m = txt.match(re);
          if (m) return resolve(m[1]);
        }
      } catch {
        /* dir may not exist yet */
      }
      if (Date.now() > deadline) return reject(new Error(`no code file for ${email}`));
      setTimeout(tick, 1_000);
    };
    tick();
  });
}

describe("Onboarding + join gallery (live local fleet, email_code flow)", () => {
  it("first-launch → lair → welcome → paste code → verify email + code → joined dashboard", async () => {
    if (!JOIN_CODE) throw new Error("UNYT_TESTNET_JOIN_CODE is required");
    await assertRealBuild();

    // ── 1. First launch: the lair password prompt ────────────────────────────
    await browser.waitUntil(
      async () => {
        try {
          return (
            (await deepExistsTag("lair-password-prompt")) ||
            (await deepExistsTag("network-dashboard"))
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
      await shot("1-lair-password-set-prompt");
      await resilientSetProp("lair-password-prompt", "_showPasswordInput", true);
      await browser.pause(400);
      await shot("1.1-lair-password-entry");
      await unlockLair(LAIR_PASSWORD);
    }

    // ── 2. First-launch identity beats + 3 Welcome ─────
    await waitForTag("network-dashboard", 300_000);
    await reattachToNewestWindow();
    // The rebuilt window is live (JS execution already works, above) but
    // WebKitWebDriver's screenshot command still times out against it for a beat
    // — observed as ~60s-per-attempt timeouts on the first handful of shots here,
    // clearing on their own once this settles. A fixed wait up front is cheaper
    // than discovering the same settling period one paid timeout at a time.
    await browser.pause(20_000);
    // Boot settles into the app-root home dashboard. Each first-launch beat renders
    // through its real @state path, so the identity-key and welcome beats are captured
    // deterministically, as onboarding-gallery.test.ts does on the mock build.
    //
    // These land right after the ONE genuine window recreate (unlockLair, above),
    // which a slow real conductor can still be settling from — so each one is
    // resilient to a straggling "no such window" the same way unlockLair is,
    // rather than letting it escape uncaught into the whole run.
    await resilientSetProp("network-dashboard", "isFirstLaunch", false);
    await resilientSetProp("network-dashboard", "isHomePage", true);
    await resilientSetProp("network-dashboard", "_identityConfirmed", false);
    await resilientSetProp("network-dashboard", "_onboardingLoad", "ready");
    await browser.pause(500);
    await shot("2-identity-key");

    // ── 3. Welcome (create/join) — after the identity key is confirmed ───────
    await resilientSetProp("network-dashboard", "_identityConfirmed", true);
    await browser.pause(500);
    await shot("3-welcome-create-join");

    // ── 4. Open the Join dialog + 4.1 invalid code ───────────────────────────
    await deepClickText("Join Network"); // FAB-menu item → opens the dialog
    await waitForTag("network-join-dialog", 30_000);
    await browser.pause(600);
    await shot("4-join-dialog-empty");

    await typeInto("network-join-dialog", "textarea", "not-a-valid-joining-code-xxxxxxxxxx");
    await browser.pause(500);
    await shot("4.1-join-invalid-code");

    // ── 5. Decoded network preview + 5.1–5.4 migration-decision cards ────────
    await typeInto("network-join-dialog", "textarea", JOIN_CODE);
    await browser.pause(700);
    await shot("5-join-code-decoded");

    try {
      await resilientSetProp("network-join-dialog", "_migration", "checking");
      await browser.pause(350);
      await shot("5.1-migration-check-spinner");

      await resilientSetProp("network-join-dialog", "_forkNotice", "");
      await resilientSetProp("network-join-dialog", "_migration", "fork");
      await browser.pause(350);
      await shot("5.2-migration-fork-new-vs-migrating");

      await resilientSetProp("network-join-dialog", "_migrationPkg", {
        payload: { closing_state: { closing_balance: {} } },
        notary_signatures: [],
        close_action: {},
      });
      await resilientSetProp("network-join-dialog", "_migration", "restore");
      await browser.pause(350);
      await shot("5.3-migration-restore-found");

      await resilientSetProp(
        "network-join-dialog",
        "_forkNotice",
        "Couldn't retrieve your migration info."
      );
      await resilientSetProp("network-join-dialog", "_migration", "fork");
      await browser.pause(350);
      await shot("5.4-migration-fork-service-notice");

      // Warranted terminal card — join-fresh only, no migrate path.
      await resilientSetProp("network-join-dialog", "_forkNotice", "");
      await resilientSetProp("network-join-dialog", "_migration", "warranted");
      await browser.pause(350);
      await shot("5.5-migration-warranted-terminal");

      await resilientSetProp("network-join-dialog", "_migration", "idle");
      await resilientSetProp("network-join-dialog", "_forkNotice", "");
      await resilientSetProp("network-join-dialog", "_migrationPkg", null);
      await browser.pause(300);
    } catch (e) {
      console.warn("[gallery] driven migration-state shots skipped:", e);
    }

    // ── 6. REAL submit → migration check → the email form ─────────────────────
    await typeInto("network-join-dialog", "textarea", JOIN_CODE);
    await browser.pause(400);
    if (!(await deepClickTestid("unyt-join-submit"))) {
      throw new Error("could not click the dialog's Join submit (unyt-join-submit)");
    }
    // Brief migration "checking" card → then the embedded joining-view email form.
    await browser.waitUntil(
      async () => deepExistsTag("joining-view"),
      { timeout: 120_000, interval: 1_000, timeoutMsg: "the joining-view never appeared" }
    );
    // Wait for the joining-view to finish loading info and render the email field.
    await browser.waitUntil(
      async () => deepExistsCssInHost("joining-view", "input[type=email]"),
      { timeout: 60_000, interval: 1_000, timeoutMsg: "email claims form never rendered" }
    );
    await browser.pause(500);
    await shot("6-verify-email-entry");

    // Enter the email, submit the joining-view.
    await typeInto("joining-view", "input", JOIN_EMAIL);
    await browser.pause(400);
    await shot("6.1-verify-email-filled");
    if (!(await deepClickCssInHost("joining-view", "button.submit-btn"))) {
      throw new Error("could not click the joining-view submit (email)");
    }

    // ── 7. Verification code entry (+ 7.1 error, driven) ─────────────────────
    await browser.waitUntil(
      async () => (await deepHasText("Verify your identity")) || (await deepHasText("Verification code")),
      { timeout: 90_000, interval: 1_000, timeoutMsg: "verification-code form never rendered" }
    );
    await browser.pause(500);
    await shot("7-verify-code-entry");

    // 7.1 EDGE: the rejected-code error, rendered by driving _errorMessage (a real
    // verify-form branch) so the live challenge is not consumed by a bad attempt.
    try {
      await resilientSetProp("joining-view", "_errorMessage", "Invalid or expired code. Please try again.");
      await browser.pause(300);
      await shot("7.1-verify-code-error");
      await resilientSetProp("joining-view", "_errorMessage", "");
      await browser.pause(200);
    } catch (e) {
      console.warn("[gallery] verify-code error shot skipped:", e);
    }

    // Read the real code from the dev-emails file and verify for real.
    const code = await readVerificationCode(JOIN_EMAIL);
    console.log(`[gallery] verification code for ${JOIN_EMAIL}: ${code}`);
    await typeInto("joining-view", "input", code);
    await browser.pause(400);
    await shot("7.2-verify-code-filled");
    if (!(await deepClickCssInHost("joining-view", "button.submit-btn"))) {
      throw new Error("could not click the joining-view Verify button");
    }

    // ── 8. Membrane proof issued → approved → app starting ───────────────────
    try {
      await browser.waitUntil(
        async () =>
          (await deepHasText("Network Setup")) ||
          (await deepHasText("Setting up your network identity")) ||
          (await deepHasText("The application is starting")) ||
          (await deepHasTestid("unyt-app-shell")),
        { timeout: 120_000, interval: 600, timeoutMsg: "installing state never appeared" }
      );
      await shot("8-installing");
    } catch (e) {
      console.warn("[gallery] installing shot skipped:", e);
    }

    // ── 8.1 Booting INTO the joined network (in-place rebind_window, not a
    // recreate — open_network calls rebind_window the same as the "apps"
    // logo-click below; the only genuine recreate in this flow is the boot one) ──
    const seen = (t: string) =>
      deepHasText(t).catch(async e => {
        if (String((e as Error)?.message ?? e).includes("no such window")) {
          await reattachToNewestWindow();
          return false;
        }
        throw e;
      });
    try {
      await browser.waitUntil(async () => seen("Connecting to Holochain"), {
        timeout: 90_000,
        interval: 800,
        timeoutMsg: "never entered the joined network",
      });
      await reattachToNewestWindow();
      await shot("8.1-connecting-to-network");
    } catch (e) {
      console.warn("[gallery] connecting shot skipped:", e);
    }

    // ── 9. The joined network dashboard (in-network app shell) ───────────────
    // unyt-home-dashboard is the always-present base layer, so it is NOT a valid
    // "joined" signal; wait for the in-network app shell (or, as a fallback, the
    // joined network's card once the connect overlay clears).
    await browser.waitUntil(
      async () => {
        try {
          if (await deepHasTestid("unyt-app-shell")) return true;
          const connecting = await deepHasText("Connecting to Holochain");
          const hasCard = await deepHasText("Network Seed:"); // network card line
          return !connecting && hasCard;
        } catch (e) {
          if (String((e as Error)?.message ?? e).includes("no such window")) {
            await reattachToNewestWindow();
            return false;
          }
          throw e;
        }
      },
      { timeout: 600_000, interval: 3_000, timeoutMsg: "joined network dashboard never rendered" }
    );
    await reattachToNewestWindow();
    await browser.pause(4_000);
    await shot("9-network-dashboard-joined");

    // ── 9.1+ primary in-shell nav destinations, best-effort ──────────────────
    // "apps" is the logo-click destination (session-manager's goHome, "rebind to
    // dashboard"): it leaves the joined network and re-renders <network-dashboard>
    // in the SAME window with the joined network's card. There is no "/contacts"
    // route (page.js 404s it) — the nav bar's own "networks" tab instead opens
    // /admin (lane administration), a different screen entirely.
    if (await deepHasTestid("unyt-app-shell")) {
      for (const [route, label] of [
        ["history", "9.1-shell-history"],
        ["apps", "9.2-networks-joined-card"],
      ] as const) {
        try {
          await browser.execute((r: string) => {
            window.location.hash = `#!/${r}`;
          }, route);
          await browser.pause(2_000);
          await reattachToNewestWindow();
          await shot(label);
        } catch (e) {
          console.warn(`[gallery] sub-pane ${route} skipped:`, e);
        }
      }
    }
  });
});
