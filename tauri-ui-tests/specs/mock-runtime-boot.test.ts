import { waitForTag, deepExistsTag, deepHasTestid } from "./helpers";

/**
 * Full-mock smoke: with UNYT_MOCK_RUNTIME=1 (Rust skips lair/conductor) +
 * VITE_MOCK_CONDUCTOR=1 (frontend fakes the client), the app must boot to a
 * rendered UI screen with zero real services — no lair prompt, no conductor.
 * Onboarding (network-dashboard) is the empty-scenario landing; a scenario with
 * networks lands on the shell. Either proves the frontend connected to the mock.
 */
describe("full mock runtime boots to a UI", () => {
  it("renders an app screen with no real conductor/lair", async () => {
    await waitForTag("app-root");
    // Either the in-network shell (data-testid unyt-app-shell, when a scenario
    // auto-enters a network) or the network picker (tag network-dashboard, the
    // empty scenario). Both prove the frontend connected to the mock and rendered.
    const rendered = async () =>
      (await deepHasTestid("unyt-app-shell")) || (await deepExistsTag("network-dashboard"));
    await browser.waitUntil(rendered, {
      timeout: 90_000,
      interval: 1_000,
      timeoutMsg: "no UI screen rendered under full mock",
    });
    expect(await rendered()).toBe(true);
  });
});
