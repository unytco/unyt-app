import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "lit";
import "../transactions-view";
import { UiMode } from "../../../services/ui-mode";
import { agreementsMenu } from "../../../utils/agreements-menu";

const FLAGS = ["VITE_DEV_FEATURES_ENABLED", "VITE_IS_CIRCULO_RELEASE", "VITE_IS_RIDESHARE_RELEASE"];

function agreementsMenus(mode: UiMode): number {
  const el = document.createElement("transactions-view") as any;
  el.uiMode = mode;
  const container = document.createElement("div");
  render(el.renderHeaderActions(), container);
  return container.querySelectorAll(".agreements-dropdown").length;
}

describe("the Agreements menu", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    [{}, UiMode.Advanced, "shown"],
    [{}, UiMode.Developer, "shown"],
    [{ VITE_DEV_FEATURES_ENABLED: "true" }, UiMode.Basic, "needs-advanced-mode"],
    [{}, UiMode.Basic, "not-in-build"],
    [{ VITE_IS_CIRCULO_RELEASE: "true" }, UiMode.Advanced, "not-in-build"],
    [
      { VITE_IS_RIDESHARE_RELEASE: "true", VITE_DEV_FEATURES_ENABLED: "true" },
      UiMode.Basic,
      "not-in-build",
    ],
  ] as const)(
    "with %j in %s mode is %s, and shows in the header only when shown",
    (env, mode, menu) => {
      for (const name of FLAGS) vi.stubEnv(name, (env as Record<string, string>)[name] ?? "");

      expect(agreementsMenu(mode)).toBe(menu);
      expect(agreementsMenus(mode)).toBe(menu === "shown" ? 2 : 0);
    }
  );
});
