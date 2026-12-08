import { afterEach, expect, it, vi } from "vitest";

const { rideshareModalLoaded } = vi.hoisted(() => ({ rideshareModalLoaded: vi.fn() }));

vi.mock("../../rideshare/rideshare-modal", () => {
  rideshareModalLoaded();
  return {};
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("a build that is not a rideshare release never loads the rideshare modal", async () => {
  vi.stubEnv("VITE_IS_RIDESHARE_RELEASE", "false");
  await import("../transactions-view");
  await vi.dynamicImportSettled();

  expect(rideshareModalLoaded).not.toHaveBeenCalled();
});

it("a rideshare release loads it", async () => {
  vi.stubEnv("VITE_IS_RIDESHARE_RELEASE", "true");
  vi.resetModules();
  // The element registry outlives `vi.resetModules()`, and defining a name twice throws.
  vi.spyOn(customElements, "define").mockImplementation(() => {});
  await import("../transactions-view");
  await vi.dynamicImportSettled();

  expect(rideshareModalLoaded).toHaveBeenCalledTimes(1);
});
