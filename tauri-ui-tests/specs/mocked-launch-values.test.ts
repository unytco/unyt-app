import { assertMockBuild } from "./helpers";

describe("Mocked launch values", () => {
  it("sets the launch values in the window", async () => {
    await assertMockBuild();
    expect(await browser.execute(() => typeof (window as any).__unytLaunchValues)).toBe("object");
  });
});
