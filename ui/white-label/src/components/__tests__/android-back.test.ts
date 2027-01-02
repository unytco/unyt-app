import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Android back on the shells no other suite covers. Each opens as its render would, then runs
 * what Lit runs after that update, so nothing it loads has to be mocked.
 */

vi.mock("../../utils/platform", async importOriginal => ({
  ...(await importOriginal<object>()),
  onBackPress: (await import("../../__test-utils__/back-press")).onBackPress,
}));

import { backHandlers, pressBack } from "../../__test-utils__/back-press";
import "../navigation-bar";
import "../common/wizard-frame";
import "../network/network-share-dialog";

afterEach(() => {
  backHandlers.length = 0;
  document.body.replaceChildren();
});

describe("Android back", () => {
  it("closes the navigation bar's phone menu", () => {
    const bar: any = document.createElement("navigation-bar");
    bar.mobileMenuOpen = true;
    bar._back.hostUpdated();

    expect(pressBack()).toBe(true);
    expect(bar.mobileMenuOpen).toBe(false);
  });

  it("asks a wizard frame to close, as Escape on its dialog does", async () => {
    const frame: any = document.createElement("wizard-frame");
    frame.overlay = "dialog";
    document.body.append(frame);
    await frame.updateComplete;
    const reasons: string[] = [];
    frame.addEventListener("request-close", (e: CustomEvent) => reasons.push(e.detail.reason));

    const escape = new Event("cancel", { cancelable: true });
    frame.renderRoot.querySelector("dialog").dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(pressBack()).toBe(true);
    expect(reasons).toEqual(["escape", "escape"]);
  });

  it("closes the share dialog", () => {
    const dialog: any = document.createElement("network-share-dialog");
    dialog.open = true;
    dialog.network = { installedAppId: "app-a" };
    const closed = vi.fn();
    dialog.addEventListener("close", closed);
    dialog._back.hostUpdated();

    expect(pressBack()).toBe(true);
    expect(closed).toHaveBeenCalledOnce();
  });
});
