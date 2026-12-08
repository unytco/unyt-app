import {
  activeScenario,
  assertMockBuild,
  deepHasTestid,
  openWizardProp,
  waitForTestid,
} from "./helpers";

/**
 * A returning progenitor must never be offered the setup wizard for a network they have
 * already configured. Runs under the `progenitor-cold-restart` scenario: the network IS
 * configured (the global definition is on this agent's own chain), but for the first
 * seconds the conductor is still coming up and every definition read FAILS.
 *
 * That failing read is the whole test. "I cannot answer yet" is not "there is no
 * definition" — but the boot path used to swallow every read error into a null and hand
 * the gate a definitive-looking "none", which offered setup to the one agent who had
 * already done it. Submitting it writes a SECOND definition, so this was never cosmetic.
 *
 * The spec fails on a gate that cannot tell an unanswered read from an answered one: such
 * a gate opens the wizard for the entire failure window, and the poll below lands inside it.
 */
describe("Progenitor setup wizard — returning progenitor (cold restart)", () => {
  before(async function () {
    await assertMockBuild();
    if ((await activeScenario()) !== "progenitor-cold-restart") this.skip();
  });

  it("never opens the wizard while the definition reads cannot answer", async () => {
    // Poll ACROSS the failure window rather than sampling once: the old gate held the
    // wizard open for the whole of it, so any sample inside the window catches it.
    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline) {
      expect(await openWizardProp("currentStep")).toBeFalsy();
      await browser.pause(250);
    }
  });

  it("completes boot on its own once the reads answer — withheld, not broken", async () => {
    // The definition was there the whole time. Once the conductor answers, boot finishes
    // with no wizard and no user action: proof the gate withheld rather than suppressed.
    await waitForTestid("unyt-app-shell", 60_000);
    expect(await deepHasTestid("unyt-app-shell")).toBe(true);
    expect(await openWizardProp("currentStep")).toBeFalsy();
  });
});
