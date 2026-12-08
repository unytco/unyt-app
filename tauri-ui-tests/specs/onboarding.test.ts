import {
  assertRealBuild,
  deepExistsCssInHost,
  deepGetProp,
  deepExistsTag,
  deepHasText,
  openCreateNetworkDialog,
  waitForTag,
  waitForTestid,
} from "./helpers";

/**
 * Onboarding journey on the REAL app: boot a fresh agent → first-launch
 * <network-dashboard> → open the Create Network dialog. This exercises the real
 * onboarding UI on the real stack (real conductor + WebKitGTK + tauri-driver).
 */
describe("Unyt onboarding (real conductor + WebKitGTK)", () => {
  it("boots to the network dashboard and opens the Create Network dialog", async () => {
    await assertRealBuild();
    await waitForTag("network-dashboard");
    expect(await deepExistsTag("network-dashboard")).toBe(true);

    // B78 regression guard: a fresh agent with no joined networks lands on the
    // first-run onboarding card, never on a populated home. First-run onboarding
    // renders inside the home dashboard's wrapper, so the check is on what that
    // wrapper shows: the onboarding card, and no grid of networks.
    await waitForTestid("unyt-first-launch", 60_000);
    expect(await deepGetProp("network-dashboard", "onboardingCard")).toBe(true);
    expect(await deepExistsCssInHost("network-dashboard", ".network-grid")).toBe(false);

    await openCreateNetworkDialog();
    expect(await deepExistsTag("network-create-dialog")).toBe(true);
    expect(await deepHasText("Create Unyt Network")).toBe(true);
  });
});
