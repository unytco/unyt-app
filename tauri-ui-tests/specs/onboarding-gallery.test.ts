import { deepHasText, deepSetProp, snap, waitForTag } from "./helpers";

/**
 * GALLERY capture for the reshaped first-launch onboarding beats — app-only (mock conductor +
 * UNYT_MOCK_RUNTIME, NO live fleet). These are PRE-JOIN, pure-frontend states, so they render on
 * the mock binary with no joining-service / conductor: each beat is produced by driving the real
 * <network-dashboard> @state through the same shadow-DOM seam the mocked-* + testnet gallery specs
 * use — real render branches, nothing faked. The live join → verify → dashboard tail (stages 6–9)
 * needs the local fleet and is NOT shot here.
 *
 * Named onboarding-gallery (not mocked-*) so it stays OUT of the per-PR `test:mock` glob — it is a
 * gallery-generation driver, not a CI regression gate. Run it explicitly with UNYT_UI_TEST_SHOTS
 * set to a folder for the review gallery.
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
