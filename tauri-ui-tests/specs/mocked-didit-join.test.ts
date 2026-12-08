import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  assertMockBuild,
  bootToAppShell,
  deepCallMethod,
  deepClickTestid,
  deepGetProp,
  deepHasTestid,
  deepHasText,
  deepSetProp,
  setMigrationControl,
  shotsEnabled,
  snap,
  waitForTag,
  waitForTestid,
  waitForText,
} from "./helpers";

/** The joining service is the F4 mock in mock-conductor.ts, which keeps its join across a
 * reload, so a reload stands in for closing and reopening the app. */

const EMAIL = "joel@example.com";
const PENDING_JOIN_KEY = "unyt-pending-join";
const SECRETS = [EMAIL, "didit-seed", "mock-didit-session", "bW9jay1kaWRpdC1wcm9vZg=="];

/** The spec reaches the run's sandbox only through the opened-URL record at its root. */
function appLog(): string {
  const sandbox = path.dirname(process.env.UNYT_UI_TEST_OPENED_URLS ?? "");
  return readdirSync(sandbox, { recursive: true, encoding: "utf8" })
    .filter((file) => /(^|\/)unyt\.v[\d.]+\.log/.test(file))
    .map((file) => readFileSync(path.join(sandbox, file), "utf8"))
    .join("\n");
}

async function setJoin(patch: Record<string, unknown>): Promise<void> {
  await browser.execute((p) => (window as any).__unytMockJoin.set(p), patch);
}

async function diditState(): Promise<string | null> {
  return browser.execute(() => {
    function* walk(r: any): Generator<any> {
      for (const e of r.querySelectorAll("*")) {
        yield e;
        if (e.shadowRoot) yield* walk(e.shadowRoot);
      }
    }
    for (const e of walk(document)) {
      if (e.getAttribute("data-testid") === "unyt-didit-state") return e.getAttribute("data-state");
    }
    return null;
  });
}

async function waitForDiditState(state: string): Promise<void> {
  await browser.waitUntil(async () => (await diditState()) === state, {
    timeout: 20_000,
    interval: 250,
    timeoutMsg: `the waiting view never showed the ${state} state`,
  });
}

async function fill(hostTag: string, selector: string, value: string): Promise<boolean> {
  return browser.execute(
    (tag, sel, val) => {
      function* walk(r: any): Generator<any> {
        for (const e of r.querySelectorAll("*")) {
          yield e;
          if (e.shadowRoot) yield* walk(e.shadowRoot);
        }
      }
      for (const e of walk(document)) {
        if (e.tagName.toLowerCase() !== tag) continue;
        const field = e.shadowRoot?.querySelector(sel);
        if (!field) return false;
        field.value = val;
        field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        return true;
      }
      return false;
    },
    hostTag,
    selector,
    value,
  );
}

async function clearJoinState(): Promise<void> {
  await browser.execute((key) => {
    (window as any).__unytMockJoin?.reset();
    localStorage.removeItem(key);
  }, PENDING_JOIN_KEY);
}

describe("Joining through didit_with_email (real app, conductor and joining service mocked)", () => {
  before(async () => {
    await assertMockBuild();
    await browser.execute(() => {
      localStorage.removeItem("__unytMockConductorState");
      localStorage.setItem("__unytMockPersist", "1");
    });
    await clearJoinState();
    await setMigrationControl({ pending: false });
    await bootToAppShell();
  });

  after(async () => {
    await clearJoinState();
    await browser.execute(() => {
      localStorage.removeItem("__unytMockConductorState");
      localStorage.removeItem("__unytMockPersist");
    });
  });

  it("asks for an email, sends a signed join and shows where the link went", async () => {
    await deepCallMethod("app-root", "_goToHome");
    await waitForTag("network-dashboard");
    expect(await deepSetProp("network-dashboard", "_showJoinDialog", true)).toBe(true);
    await waitForTag("network-join-dialog");
    const code: string = await browser.execute(() => (window as any).__UNYT_MOCK_JOINING_CODE__);
    expect(await fill("network-join-dialog", "textarea", code)).toBe(true);
    await waitForText("Didit Net", 10_000);
    await snap("d1-invite");

    expect(await deepClickTestid("unyt-join-submit")).toBe(true);
    await waitForTestid("unyt-join-claims-submit", 30_000);
    expect(await fill("joining-view", "#claim-email", EMAIL)).toBe(true);
    await snap("d2-email-form");

    expect(await deepClickTestid("unyt-join-claims-submit")).toBe(true);
    await waitForDiditState("link_sent");
    expect(await deepHasText("jo***@example.com")).toBe(true);
    expect(await deepHasTestid("unyt-didit-identicon")).toBe(true);
    const join = await browser.execute(() => (window as any).__unytMockJoin.get());
    expect(join.email).toBe(EMAIL);
    await snap("d3-link-sent");
  });

  it("follows the verification as the service reports it", async () => {
    for (const state of ["in_progress", "in_review"]) {
      await setJoin({ state });
      await waitForDiditState(state);
      await snap(`d4-${state.replace("_", "-")}`);
    }
  });

  it("picks the join up again after a restart, waiting out an unreachable service", async () => {
    await setJoin({ state: "in_progress", offline: true });
    await browser.execute(() => window.location.reload());
    await browser.pause(2_000);
    await assertMockBuild();
    // The join was left on the home dashboard, which opens it again by itself.
    await waitForTestid("unyt-join-resuming", 120_000);
    await waitForText("The joining service is not available right now", 30_000);
    await snap("d5-restart-service-unreachable");

    // The reload dropped the mock's update-check control along with the rest of the page.
    await setMigrationControl({ pending: false });
    await setJoin({ offline: false });
    await waitForDiditState("in_progress");
    const join = await browser.execute(() => (window as any).__unytMockJoin.get());
    expect(join.email).toBe(EMAIL);
    await snap("d6-restart-resumed-in-progress");
  });

  it("finishes once the identity is verified", async () => {
    await setJoin({ state: "approved" });
    await waitForDiditState("approved");
    await snap("d7-approved");

    await setJoin({ state: "ready" });
    // Entering the new network unmounts the dialog, so `open` reads as missing, not false.
    await browser.waitUntil(
      async () =>
        (await browser.execute((key) => localStorage.getItem(key), PENDING_JOIN_KEY)) === null &&
        (await deepGetProp("network-join-dialog", "open")) !== true,
      { timeout: 60_000, interval: 250, timeoutMsg: "the join never finished installing" },
    );
    await waitForTestid("unyt-app-shell", 30_000);
    await waitForText("Didit Net", 10_000);
    // The shell fades its panels in after it mounts.
    if (shotsEnabled()) await browser.pause(800);
    await snap("d8-joined");
  });

  it("writes the join to the log file, with no secret in it", async () => {
    await browser.waitUntil(async () => /webview.*installApp: invoke OK/.test(appLog()), {
      timeout: 20_000,
      interval: 500,
      timeoutMsg: "the webview console never reached the log file",
    });
    const log = appLog();
    expect(SECRETS.filter((secret) => log.includes(secret))).toEqual([]);
  });
});
