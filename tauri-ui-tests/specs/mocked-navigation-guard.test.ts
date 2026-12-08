import { assertMockBuild, deepExistsTag, waitForTag } from "./helpers";

/**
 * The window stays on the app when its page is sent elsewhere. `about:blank` is refused
 * outright; an outside `https` page would open the system browser instead, which a test
 * run should not do.
 */
describe("Mocked navigation guard: the window stays on the app", () => {
  before(async () => {
    await assertMockBuild();
    await waitForTag("app-root");
  });

  it("refuses to leave the app's page and keeps the app on screen", async () => {
    const appUrl = await browser.getUrl();
    expect(appUrl).toMatch(/^(tauri:\/\/localhost|https?:\/\/tauri\.localhost)(\/|$)/);

    await browser.execute(() => {
      window.location.href = "about:blank";
    });
    await browser.pause(2_000);

    expect(await browser.getUrl()).toBe(appUrl);
    expect(await deepExistsTag("app-root")).toBe(true);
  });
});
