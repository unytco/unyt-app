import { deepHasText, deepSetProp, snap, waitForTag } from "./helpers";

/**
 * A screenshot driver for the first-launch onboarding beats, not a regression test: its name
 * keeps it out of every suite. Each beat sets the real <network-dashboard> state on the mock
 * binary, so it shows the screens before a join; the join itself needs a real network.
 * Run it with UNYT_UI_TEST_SHOTS set to a folder, as tauri-ui-tests/README.md says.
 */

// A realistic agent pubkey so the header identicon renders its disc pattern as in production.
const DEMO_AGENT_KEY = "uhCAkfF8r6QYQx8v0m3nJ9pLxV2wKz7bYtRcNhMdU4sPqE1gWvA9";

/** Set a reactive prop / @state on the first <network-dashboard> (shadow-piercing). */
async function nd(prop: string, value: unknown): Promise<void> {
  await deepSetProp("network-dashboard", prop, value as never);
}

describe("Onboarding first-launch beats — gallery (mock, app-only)", () => {
  it("captures identity-key + welcome", async () => {
    // Mock boot (UNYT_MOCK_RUNTIME) bypasses lair and lands on the first-launch
    // <network-dashboard>. Wait for it, then drive each beat.
    await waitForTag("network-dashboard", 180_000);
    await browser.pause(800);

    // ── "Your Agent Key" (generate-keys beat) ────────────────────────────────
    // Home-dashboard onboarding: the identity-key beat renders before Welcome/Join. `_onboardingLoad="ready"` keeps the async
    // identity load off the loading ring; re-assert in a short poll so the beat is
    // definitely showing before the snap.
    await nd("agentKey", DEMO_AGENT_KEY);
    await nd("isFirstLaunch", false);
    await nd("isHomePage", true);
    await nd("_identityConfirmed", false);
    await nd("_onboardingLoad", "ready");
    await browser.waitUntil(
      async () => {
        await nd("_onboardingLoad", "ready");
        await nd("agentKey", DEMO_AGENT_KEY);
        return deepHasText("Your Agent Key");
      },
      { timeout: 20_000, interval: 500, timeoutMsg: "the 'Your Agent Key' beat never rendered" }
    );
    await browser.pause(400);
    await snap("identity-key");

    await nd("_onboardingLoad", "ready");
    await nd("_identityConfirmed", true);
    await browser.waitUntil(async () => deepHasText("Join Network"), {
      timeout: 10_000,
      interval: 400,
      timeoutMsg: "the Welcome create/join beat never rendered",
    });
    await browser.pause(400);
    await snap("welcome-create-join");
  });
});
