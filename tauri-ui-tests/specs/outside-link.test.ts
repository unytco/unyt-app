import { assertRealBuild, openedUrls, waitForTag } from "./helpers";

/**
 * Real build only: the mock runtime keeps the config's main window, so only a real run gives
 * it the navigation handlers from tauri-plugin-hc's `main_window_builder`. Linux only: the
 * harness records the URL with the opener stand-ins the app calls there.
 */
describe("Outside link from the main window (real conductor + WebKitGTK)", () => {
  it("opens in the browser and leaves the window on the app", async function () {
    if (process.platform !== "linux") this.skip();
    await assertRealBuild();
    await waitForTag("network-dashboard");
    const appUrl = await browser.getUrl();
    const outside = "https://example.com/unyt-outside-link";

    await browser.execute((url: string) => {
      window.location.href = url;
    }, outside);

    await browser.waitUntil(async () => openedUrls().includes(outside), {
      timeout: 10_000,
      timeoutMsg: `${outside} never reached the browser`,
    });
    expect(await browser.getUrl()).toBe(appUrl);
  });
});
