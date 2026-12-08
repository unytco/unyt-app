import { assertMockBuild, snap, waitForTag, deepClickText } from "./helpers";

/**
 * Screenshot gallery for the W8 restore's post-install states (task 19): the
 * non-blocking "finishing setup" toast a too-early install shows while it waits
 * for the successor network to catch up, and the two settled-outcome notices
 * (reassuring "timed-out" vs actionable "failed").
 *
 * These are the app-root notice methods the real restore drive calls
 * (`_runRestoreDrive` maps its outcome to exactly these); the *drive* logic —
 * when each fires — is covered by the vitest suites (`driveRestoreInit`,
 * `app-element-restore-order`). This spec renders the real toasts so their copy,
 * variant, and icon can be reviewed, without needing a live too-early install.
 * They render over whatever screen the app is on. Run:
 * `UNYT_UI_TEST_SHOTS=<dir> make tauri-test-mock`.
 */

const WALK = `function* walk(r){for(const e of r.querySelectorAll('*')){yield e; if(e.shadowRoot) yield* walk(e.shadowRoot);}}`;

/** Call a no-arg method on the first app-root, shadow-piercing. */
async function callAppRoot(method: string): Promise<void> {
  await browser.execute(
    new Function(
      "method",
      `${WALK} for(const e of walk(document)){if(e.tagName.toLowerCase()==='app-root'){ e[method](); return; }}`,
    ) as any,
    method,
  );
}

/** Remove any open sl-alert toasts so each beat captures a clean state. */
async function clearToasts(): Promise<void> {
  await browser.execute(
    `${WALK} for(const e of walk(document)){if(e.tagName.toLowerCase()==='sl-alert') e.remove();}` as any,
  );
}

/** Hide the boot view behind the toast so the light-DOM sl-alert isn't occluded
 * by a full-screen boot modal (this sandbox can't boot to the app shell, where
 * the toast renders cleanly over the real UI). The sl-alert lives in a
 * `.sl-toast-stack` sibling of app-root, so hiding app-root leaves it visible. */
async function isolateToast(): Promise<void> {
  await browser.pause(800); // let the sl-alert slide/fade-in settle before capture
  await browser.execute(() => {
    const root = document.querySelector("app-root") as HTMLElement | null;
    if (root) root.style.visibility = "hidden";
    document.body.style.background = "#16161c";
  });
}

/** Wait until a toast (sl-alert) showing this text is present. */
async function waitForToast(text: string): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute(
        new Function(
          "text",
          `${WALK} for(const e of walk(document)){if(e.tagName.toLowerCase()==='sl-alert' && (e.textContent||'').includes(text)) return true;}return false;`,
        ) as any,
        text,
      ),
    { timeout: 15_000, interval: 300, timeoutMsg: `toast "${text}" never appeared` },
  );
}

describe("Restore states gallery (finishing toast + outcome notices)", () => {
  before(async () => {
    await assertMockBuild();
    // The toasts only need app-root + the registered sl-alert (both up early in
    // boot) — not a fully-booted conductor, so no bootToAppShell here.
    await waitForTag("app-root");
    await browser.pause(2000);
    // First-run boot can show the keystore-passphrase modal; dismiss it so the
    // toasts aren't hidden behind its backdrop (best-effort — absent in the app
    // shell, where these normally render).
    await deepClickText("No").catch(() => {});
    await browser.pause(2500);
  });

  it("too-early install: the non-blocking 'finishing setup' toast", async () => {
    await clearToasts();
    await callAppRoot("_showRestoreFinishingToast");
    await waitForToast("Finishing your account restore");
    await isolateToast();
    await snap("restore-finishing-setup-waiting");
  });

  it("timed-out outcome: the reassuring 'still finishing' notice", async () => {
    await clearToasts();
    await callAppRoot("_showRestoreWaitingNotice");
    await waitForToast("Still finishing your account restore");
    await isolateToast();
    await snap("restore-timed-out-notice");
  });

  it("failed outcome: the actionable 'rejoin to retry' notice", async () => {
    await clearToasts();
    await callAppRoot("_showRestoreFailedNotice");
    await waitForToast("Couldn't finish restoring your account");
    await isolateToast();
    await snap("restore-failed-notice");
  });
});
