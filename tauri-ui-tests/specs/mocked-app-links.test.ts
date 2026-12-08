import {
  appLink,
  assertMockBuild,
  clearMigrationState,
  closeAllModals,
  launchAgain,
  launchWith,
  linksHeld,
  lockHolder,
  navigateTo,
  payFormFill,
  toastsSaying,
  waitForTestid,
  waitForToast,
  waitModalOpen,
} from "./helpers";

const FORM_OPEN = "Finish or close the open form";

describe("App links from the system (real app, mocked conductor)", () => {
  let other = "";
  let pay = "";
  const paid = () => ({ mode: "pay", to: other, memo: "lunch", rows: ["5 ZF"], fromLink: true });

  before(async function () {
    // The single-instance plugin uses D-Bus only on Linux, and lockHolder reads /proc.
    if (process.platform !== "linux") this.skip();
    await assertMockBuild();
    other = await browser.execute(() => (window as any).__UNYT_MOCK_AGENTS__?.other);
    expect(typeof other).toBe("string");
    await clearMigrationState();
    pay = appLink("pay", [
      ["to", other],
      ["amount", "5 ZF"],
      ["memo", "lunch"],
    ]);
  });

  it("opens the form a link filled when the link starts the app", async () => {
    // A new app starts the mock with no network, and fees seeds one whose units a link can read.
    // The restart test sees the restarted app only in its log, so the app logs each link it holds.
    await launchWith([pay], {
      UNYT_MOCK_SCENARIO: "fees",
      RUST_LOG: `${process.env.RUST_LOG},unyt=info`,
    });
    await assertMockBuild();
    await waitForTestid("unyt-app-shell", 60_000);
    await waitModalOpen("transfer-credits", 15);
    expect(await payFormFill()).toEqual(paid());
  });

  it("opens a link a second launch hands over, and drops one whose form still shows", async () => {
    expect(await launchAgain(pay)).toBe(0);
    expect(await launchAgain(appLink("request", [["amount", "9 ZF"]]))).toBe(0);
    await waitForToast(FORM_OPEN);
    // The request link says the form is open. One such message a second later, not two, shows
    // the repeated pay link was taken and dropped without a message.
    await browser.pause(1_000);
    expect(await toastsSaying(FORM_OPEN)).toBe(1);
    expect(await payFormFill()).toEqual(paid());

    await closeAllModals();
    const request = appLink("request", [
      ["to", other],
      ["amount", "3 ZF"],
      ["memo", "invoice #12"],
    ]);
    expect(await launchAgain(request)).toBe(0);
    await waitModalOpen("transfer-credits", 15);
    expect(await payFormFill()).toEqual({
      mode: "request",
      to: other,
      memo: "invoice #12",
      rows: ["3 ZF"],
      fromLink: true,
    });
    await closeAllModals();
  });

  it("opens nothing for a link to an action the app does not know, and says why", async () => {
    await navigateTo("history");
    const page = await browser.execute(() => window.location.hash);
    expect(await launchAgain(appLink("steal", [["amount", "5 ZF"]]))).toBe(0);
    await waitForToast("This link is not valid: action.");
    expect(await browser.execute(() => window.location.hash)).toBe(page);
  });

  it("restarts without its start link, and the restarted app holds the next one", async () => {
    const started = await lockHolder();
    expect(started?.args).toEqual([pay]);
    // The old app ends inside the call, so the call goes after this script returns.
    await browser.execute(() => {
      setTimeout(() => (window as any).__TAURI_INTERNALS__.invoke("restart_app"), 100);
    });
    let restarted: Awaited<ReturnType<typeof lockHolder>> = null;
    // No WebDriver session drives the restarted app, so the test ends it and starts a session.
    try {
      await browser.waitUntil(
        async () => {
          restarted = await lockHolder();
          return restarted !== null && restarted.pid !== started!.pid;
        },
        {
          timeout: 30_000,
          interval: 250,
          timeoutMsg: "no restarted app took the single-instance lock",
        }
      );
      expect(restarted!.args).toEqual([]);
      const held = linksHeld("request");
      expect(await launchAgain(appLink("request", [["amount", "3 ZF"]]))).toBe(0);
      await browser.waitUntil(async () => linksHeld("request") > held, {
        timeout: 15_000,
        interval: 250,
        timeoutMsg: "the restarted app never held the link a later launch handed over",
      });
    } finally {
      if (restarted && restarted.pid !== started!.pid) process.kill(restarted.pid);
      await launchWith([]);
      await assertMockBuild();
    }
  });
});
