import { afterEach, describe, expect, it, vi } from "vitest";
import "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import "@shoelace-style/shoelace/dist/components/dropdown/dropdown.js";

type Handler = (press: { canGoBack: boolean }) => boolean;
const { handlers } = vi.hoisted(() => ({ handlers: [] as Handler[] }));
vi.mock("../platform", () => ({
  onBackPress: (handle: Handler) => {
    handlers.push(handle);
    return () => handlers.splice(handlers.indexOf(handle), 1);
  },
}));

import { BackPressController, closePopupsOnBack } from "../back-press";

/** What the platform does with a press: newest handler first. */
function pressBack(): boolean {
  return [...handlers].reverse().some(handle => handle({ canGoBack: false }));
}

async function openDialog(): Promise<any> {
  const dialog: any = document.createElement("sl-dialog");
  document.body.appendChild(dialog);
  await dialog.updateComplete;
  // `show()` waits for an animation the test DOM never ends; opening emits `sl-show` at once.
  dialog.open = true;
  await dialog.updateComplete;
  await vi.waitFor(() => expect(handlers).toHaveLength(startupHandlers + 1));
  return dialog;
}

closePopupsOnBack();
const startupHandlers = handlers.length;

afterEach(() => {
  document.body.innerHTML = "";
  handlers.length = startupHandlers;
});

describe("closePopupsOnBack", () => {
  it("closes the open dialog, and leaves the next press to the app once it is shut", async () => {
    const dialog = await openDialog();

    expect(pressBack()).toBe(true);
    await vi.waitFor(() => expect(dialog.open).toBe(false));
    expect(pressBack()).toBe(false);
  });

  it("closes a dialog rendered already open, which sends no sl-show", async () => {
    const dialog: any = document.createElement("sl-dialog");
    dialog.open = true;
    document.body.appendChild(dialog);
    await dialog.updateComplete;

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
    await vi.waitFor(() => expect(handlers).toHaveLength(startupHandlers + 2));

    expect(pressBack()).toBe(true);
    await vi.waitFor(() => expect(dropdown.open).toBe(false));
    expect(dialog.open).toBe(true);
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
    expect(handlers).toHaveLength(startupHandlers);
  });
});
