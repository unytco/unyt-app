import {
  assertMockBuild,
  completeGlobalInitWizard,
  createNetworkUntilWizardOpen,
  deepClickTestid,
  deepHasTestid,
  openWizardProp,
} from "./helpers";

/**
 * Progenitor global-init wizard lifecycle on the real app (mocked conductor). The in-app
 * setup wizard is a TESTING affordance — production progenitors configure a network
 * headlessly. This drives the whole lifecycle: it auto-opens once for a freshly created,
 * unconfigured network; a dismissal STAYS dismissed for the session (the network then
 * sits on the boot screen until its global definition is declared); a relaunch auto-opens
 * it again while the network is still unconfigured; completing it lands in the app shell.
 */
describe("Mocked global-init wizard lifecycle (real app, mocked conductor)", () => {
  before(async () => {
    await assertMockBuild();
    await createNetworkUntilWizardOpen();
  });

  it("auto-opens the setup wizard for a freshly created, unconfigured network", async () => {
    expect(await openWizardProp("currentStep")).toBeTruthy();
  });

  it("stays dismissed after the user closes it (auto-open does not re-fire)", async () => {
    // Close via the wizard's real X button.
    expect(await deepClickTestid("unyt-global-wizard-close")).toBe(true);
    // The one-shot auto-open does not re-fire — a dismissal stays dismissed (no open
    // wizard -> openWizardProp is nullish). Wait a few seconds to catch a spurious re-open.
    await browser.pause(3_000);
    expect(await openWizardProp("currentStep")).toBeFalsy();
  });

  it("auto-opens again after a relaunch while the network is still unconfigured", async () => {
    // A page reload is a new session that re-enters the same network. The mock state
    // starts fresh, which matches the real chain here: dismissing wrote nothing.
    await browser.execute(() => window.location.reload());
    await browser.pause(2_000);
    await assertMockBuild();
    await browser.waitUntil(async () => (await openWizardProp("currentStep")) != null, {
      timeout: 180_000,
      interval: 2_000,
      timeoutMsg: "global-init wizard never auto-opened after the relaunch",
    });
  });

  it("completes setup from the auto-opened wizard and lands in the app shell", async () => {
    await completeGlobalInitWizard();
    expect(await deepHasTestid("unyt-app-shell")).toBe(true);
  });
});
