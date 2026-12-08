import { assertRealBuild, deepExistsTag, waitForTag } from "./helpers";

/**
 * Harness proof: launch the REAL Unyt Tauri app (real WebKitGTK webview + real
 * embedded Holochain conductor) and assert a fresh agent boots to the
 * first-launch <network-dashboard> (the NetworkSetupRequired onboarding screen).
 * Proves the whole boot chain: lair unlocks, the conductor starts, the real webview renders,
 * tauri-driver attaches, and selectors resolve — no remote network required.
 *
 * Boot is conductor-bound and can be slow on a box with no route to the public
 * iroh relay; tune via UNYT_UI_TEST_BOOT_TIMEOUT_MS.
 */
describe("Unyt Tauri app boots (real conductor + WebKitGTK)", () => {
  it("boots a fresh agent to the first-launch network dashboard", async () => {
    await assertRealBuild();
    await waitForTag("network-dashboard");
    expect(await deepExistsTag("network-dashboard")).toBe(true);
  });
});
