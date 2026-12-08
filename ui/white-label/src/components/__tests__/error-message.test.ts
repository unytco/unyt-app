import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The banner's body and its copy button both read the details half of the
 * [message, details] tuple, which was "{}" for every error. Now that it carries a
 * name, a message and a stack, the banner shows the first line and the clipboard
 * takes the whole thing.
 */

const { copyToClipboardMock } = vi.hoisted(() => ({
  copyToClipboardMock: vi.fn(async () => true),
}));

vi.mock("../../utils/clipboard", () => ({
  copyToClipboard: copyToClipboardMock,
}));

import "../error-message";
import { describeThrown } from "../../utils/formatters";

const PORTAL_ID = "unyt-error-message-portal";

async function show(toastMessage: [string, string]): Promise<HTMLElement> {
  const el: any = document.createElement("error-message");
  el.toastMessage = toastMessage;
  document.body.appendChild(el);
  await el.updateComplete;
  return document.getElementById(PORTAL_ID) as HTMLElement;
}

function text(portal: HTMLElement, selector: string): string {
  return portal.querySelector(selector)?.textContent?.trim() ?? "";
}

beforeEach(() => {
  copyToClipboardMock.mockClear();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the error banner", () => {
  it("shows the first line of the detail and copies all of it", async () => {
    const details = describeThrown(new Error("the conductor refused"));
    expect(details).toMatch(/\n/);

    const portal = await show(["Something went wrong", details]);

    expect(text(portal, ".banner-title")).toBe("Something went wrong");
    expect(text(portal, ".banner-body")).toBe(details.split("\n")[0]);
    expect(text(portal, ".banner-body")).toContain("the conductor refused");
    expect(text(portal, ".banner-body")).not.toContain("\n");

    (portal.querySelector("sl-icon-button") as HTMLElement).click();
    expect(copyToClipboardMock).toHaveBeenCalledWith(details, "error details");
  });

  it("shows no body at all when there is no detail to give", async () => {
    const portal = await show(["Something went wrong", ""]);

    expect(text(portal, ".banner-title")).toBe("Something went wrong");
    expect(portal.querySelector(".banner-body")).toBeNull();
    expect(portal.querySelector("sl-icon-button")).toBeNull();
  });
});
