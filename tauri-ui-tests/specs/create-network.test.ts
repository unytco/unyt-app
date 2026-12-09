import { readFileSync, rmSync } from "node:fs";
import {
  assertRealBuild,
  createNetworkUntilWizardOpen,
  deepCallMethod,
  deepClickCssInHost,
  deepClickText,
  deepExistsCssInHost,
  deepFillCssInHost,
  openWizardProp,
  snap,
  waitForTag,
  waitForTestid,
} from "./helpers";

const BACKUP = "agent-key-backup-modal";
/** An hcSeedBundle opens with a msgpack array of three and the string "hcsb0". */
const SEED_BUNDLE = Buffer.concat([Buffer.from([0x93, 0xa5]), Buffer.from("hcsb0")]);

/**
 * Create-network journey on the REAL app: a fresh progenitor saves the backup that Continue
 * on Your Agent Key asks for, creates a network, and the global-init (progenitor setup)
 * wizard auto-opens. It guards in-session progenitor detection: the network did not exist
 * at boot, so boot must re-run progenitor detection once its cell is reachable, or the
 * progenitor is stranded on the loading screen.
 *
 * NOT YET COVERED: completing the wizard to `data-testid="unyt-app-shell"`. The
 * progenitor's one-time RAVE-library commit (the wizard's first step) does not finish
 * within 180s on a fresh single-agent test conductor.
 */
describe("Create network → global-init wizard (real conductor + WebKitGTK)", () => {
  it("the backup prompt saves the account key under a passphrase typed twice", async () => {
    await assertRealBuild();
    const target = process.env.UNYT_BACKUP_SAVE_PATH!;
    rmSync(target, { force: true });
    await waitForTag("network-dashboard");
    await waitForTestid("unyt-first-launch");
    expect(await deepClickText("Continue")).toBe(true);
    // UNYT_BYPASS_PASSWORD starts the keystore with no passphrase, so the prompt asks for one.
    await browser.waitUntil(
      () => deepExistsCssInHost(BACKUP, "sl-dialog.required sl-input.confirmation"),
      { timeout: 60_000, interval: 1_000, timeoutMsg: "the backup prompt never opened" },
    );
    await snap("backup-choose-passphrase");

    for (const field of ["sl-input.passphrase", "sl-input.confirmation"]) {
      expect(await deepFillCssInHost(BACKUP, field, "correct horse battery")).toBe(true);
    }
    expect(await deepClickCssInHost(BACKUP, "sl-button[variant=primary]")).toBe(true);
    await browser.waitUntil(() => deepExistsCssInHost(BACKUP, ".success"), {
      timeout: 60_000,
      interval: 1_000,
      timeoutMsg: "the backup was never saved",
    });
    await snap("backup-saved");

    expect(readFileSync(target).subarray(0, SEED_BUNDLE.length)).toEqual(SEED_BUNDLE);
    expect(await deepExistsCssInHost(BACKUP, "sl-dialog.required")).toBe(false);
    await deepCallMethod(BACKUP, "_close");
    expect(await deepExistsCssInHost(BACKUP, "sl-dialog")).toBe(false);
  });

  it("a fresh progenitor creates a network and the global-init wizard auto-opens", async () => {
    await createNetworkUntilWizardOpen();
    expect(await openWizardProp("currentStep")).toBe("library");
  });
});
