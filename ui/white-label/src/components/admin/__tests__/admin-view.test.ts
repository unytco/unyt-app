import { describe, it, expect, vi, afterEach } from "vitest";
import { render } from "lit";

const { pageMock } = vi.hoisted(() => {
  const fn = (() => {}) as any;
  fn.redirect = () => {};
  fn.start = () => {};
  return { pageMock: fn };
});
vi.mock("page", () => ({ default: pageMock }));
vi.mock("../admin-page", () => ({}));

import "../admin-view";
import { connectionService } from "../../../services/client/connection-service";
import { UiMode } from "../../../services/ui-mode";
import { copy, getCopy } from "../../../copy/copy";
import { setLocale } from "../../../copy/locale-store";
import { refreshAllForLocale } from "../../../copy/locale-refresh";

/** Drawn into a detached node: the <admin-page> inside comes alive only once connected. */
function offersToDesignALane(isProgenitor: boolean, uiMode: UiMode): boolean {
  connectionService.unytStore = { boot: { get: () => ({ isProgenitor }) } } as any;
  const view: any = document.createElement("admin-view");
  view.uiMode = uiMode;
  const drawn = document.createElement("div");
  render(view.render(), drawn);
  return Array.from(drawn.querySelectorAll("sl-button")).some(button =>
    (button.textContent || "").includes(getCopy("design-lane"))
  );
}

afterEach(() => {
  connectionService.unytStore = undefined;
});

describe("admin-view: designing a lane", () => {
  it("is offered to the progenitor in developer mode", () => {
    expect(offersToDesignALane(true, UiMode.Developer)).toBe(true);
  });

  it("is not offered to anyone else", () => {
    expect(offersToDesignALane(false, UiMode.Developer)).toBe(false);
  });

  it("is not offered in basic mode", () => {
    expect(offersToDesignALane(true, UiMode.Basic)).toBe(false);
  });
});

describe("admin-view: a language switch on the page", () => {
  it("retitles the page and its design button", async () => {
    connectionService.unytStore = { boot: { get: () => ({ isProgenitor: true }) } } as any;
    const view: any = document.createElement("admin-view");
    view.uiMode = UiMode.Developer;
    document.body.append(view);
    try {
      await view.updateComplete;
      setLocale("nl-NL");
      refreshAllForLocale();
      await view.updateComplete;

      expect(view.shadowRoot.querySelector(".view-title").textContent).toBe(
        copy["networks"]!["nl-NL"]
      );
      expect(view.shadowRoot.querySelector("sl-button").textContent.trim()).toBe(
        copy["design-lane"]!["nl-NL"]
      );
    } finally {
      setLocale("en-US");
      view.remove();
    }
  });
});
