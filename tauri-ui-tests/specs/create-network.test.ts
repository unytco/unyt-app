import { assertRealBuild, createNetworkUntilWizardOpen, openWizardProp } from "./helpers";

/**
 * Create-network journey on the REAL app: a fresh progenitor agent creates a network
 * and the global-init (progenitor setup) wizard auto-opens. It guards in-session
 * progenitor detection: the network did not exist at boot, so boot must re-run
 * progenitor detection once its cell is reachable, or the progenitor is stranded on
 * the loading screen.
 *
 * NOT YET COVERED: completing the wizard to `data-testid="unyt-app-shell"`. The
 * progenitor's one-time RAVE-library commit (the wizard's first step) does not finish
 * within 180s on a fresh single-agent test conductor.
 */
describe("Create network → global-init wizard (real conductor + WebKitGTK)", () => {
  it("a fresh progenitor creates a network and the global-init wizard auto-opens", async () => {
    await assertRealBuild();
    await createNetworkUntilWizardOpen();
    expect(await openWizardProp("currentStep")).toBe("library");
  });
});
