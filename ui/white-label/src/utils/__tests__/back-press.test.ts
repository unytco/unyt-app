import { afterEach, describe, expect, it, vi } from "vitest";
import "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import "@shoelace-style/shoelace/dist/components/dropdown/dropdown.js";

vi.mock("../platform", async () => ({
  onBackPress: (await import("../../__test-utils__/back-press")).onBackPress,
}));

import { backHandlers, pressBack } from "../../__test-utils__/back-press";
import { BackPressController, closePopupsOnBack } from "../back-press";

async function openDialog(parent: Element = document.body): Promise<any> {
  const dialog: any = document.createElement("sl-dialog");
  parent.appendChild(dialog);
  await dialog.updateComplete;
  const before = backHandlers.length;
  // `show()` waits for an animation the test DOM never ends; opening emits `sl-show` at once.
  dialog.open = true;
  await dialog.updateComplete;
  await vi.waitFor(() => expect(backHandlers).toHaveLength(before + 1));
  return dialog;
}

async function renderedOpen(parent: Element | ShadowRoot = document.body): Promise<any> {
  const dialog: any = document.createElement("sl-dialog");
  dialog.open = true;
  parent.appendChild(dialog);
  await dialog.updateComplete;
  return dialog;
}

closePopupsOnBack();
const startupHandlers = backHandlers.length;

afterEach(() => {
  document.body.innerHTML = "";
  backHandlers.length = startupHandlers;
});

describe("closePopupsOnBack", () => {
  it("closes the open dialog, and leaves the next press to the app once it is shut", async () => {
    const dialog = await openDialog();

    expect(pressBack()).toBe(true);
    await vi.waitFor(() => expect(dialog.open).toBe(false));
    expect(pressBack()).toBe(false);
  });

  it("closes the last of the dialogs rendered already open, which send no sl-show", async () => {
    const first = await renderedOpen();
    const last = await renderedOpen();

    expect(pressBack()).toBe(true);
    expect([first.open, last.open]).toEqual([true, false]);
  });

  it("finds a dialog rendered already open inside a component's shadow root", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const dialog = await renderedOpen(host.attachShadow({ mode: "open" }));

    expect(pressBack()).toBe(true);
    expect(dialog.open).toBe(false);
  });

  it("closes a dropdown whose own listener stops its sl-show before the dialog under it", async () => {
    const dialog = await openDialog();
    const dropdown: any = document.createElement("sl-dropdown");
    dropdown.addEventListener("sl-show", (e: Event) => e.stopPropagation());
    dialog.appendChild(dropdown);
    await dropdown.updateComplete;
    dropdown.open = true;
    await vi.waitFor(() => expect(backHandlers).toHaveLength(startupHandlers + 2));

    expect(pressBack()).toBe(true);
    await vi.waitFor(() => expect(dropdown.open).toBe(false));
    expect(dialog.open).toBe(true);
  });

  it("closes a dialog opened again first, even when another opened in between", async () => {
    const reopened = await openDialog();
    const other = await openDialog();
    reopened.open = false;
    await reopened.updateComplete;
    reopened.open = true;
    await reopened.updateComplete;

    expect(pressBack()).toBe(true);
    expect([reopened.open, other.open]).toEqual([false, true]);
  });

  it("leaves the press to the app when the open dialog left the page", async () => {
    const dialog = await openDialog();
    dialog.remove();

    expect(pressBack()).toBe(false);
  });

  it("keeps the press when the dialog refuses to close, as it does with Escape", async () => {
    const dialog = await openDialog();
    dialog.addEventListener("sl-request-close", (e: Event) => e.preventDefault());

    expect(pressBack()).toBe(true);
    expect(dialog.open).toBe(true);
  });
});

describe("BackPressController", () => {
  it("takes the press only while its host is open", () => {
    let isOpen = true;
    const close = vi.fn(() => (isOpen = false));
    const controller = new BackPressController(
      { addController: () => {} } as any,
      () => isOpen,
      close
    );

    controller.hostUpdated();
    expect(pressBack()).toBe(true);
    expect(close).toHaveBeenCalledOnce();

    controller.hostUpdated();
    expect(backHandlers).toHaveLength(startupHandlers);
  });
});
