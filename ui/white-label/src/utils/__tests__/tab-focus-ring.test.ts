import { describe, it, expect, beforeAll, afterEach } from "vitest";
import "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import "@shoelace-style/shoelace/dist/components/button/button.js";
import { showFocusRingOnTab } from "../tab-focus-ring";

/**
 * Whether a ring is drawn is the engine's decision, which happy-dom does not make. What the
 * app controls is what each focus() asks the engine for, recorded here beneath its wrapper.
 */
const asked: { target: HTMLElement; focusVisible: boolean | undefined }[] = [];

beforeAll(() => {
  const engineFocus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (
    this: HTMLElement,
    options?: FocusOptions & { focusVisible?: boolean }
  ) {
    asked.push({ target: this, focusVisible: options?.focusVisible });
    engineFocus.call(this, options);
  };
  showFocusRingOnTab();
});

afterEach(() => {
  document.body.innerHTML = "";
  asked.length = 0;
});

async function render(markup: string): Promise<void> {
  document.body.innerHTML = markup;
  await Promise.all([...document.body.querySelectorAll("*")].map(el => (el as any).updateComplete));
}

function button(id: string): HTMLElement {
  return (document.getElementById(id) as any).shadowRoot.querySelector("button");
}

function press(key: string): KeyboardEvent {
  let target: Element | null = document.activeElement;
  while (target?.shadowRoot?.activeElement) target = target.shadowRoot.activeElement;
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    composed: true,
    cancelable: true,
  });
  (target ?? document.body).dispatchEvent(event);
  return event;
}

function lastAsked() {
  const call = asked[asked.length - 1];
  if (!call) throw new Error("nothing asked the engine for focus");
  return call;
}

describe("focus a Tab handler moves asks for the focus ring", () => {
  it("in a dialog, the trap's move to the next control asks for the ring", async () => {
    await render(`
      <sl-dialog label="Transfer In" open>
        <sl-button id="back">Back</sl-button>
        <sl-button id="copy">Copy URL</sl-button>
      </sl-dialog>`);
    button("back").focus();

    const tab = press("Tab");

    expect(tab.defaultPrevented).toBe(true);
    expect(lastAsked().target).not.toBe(button("back"));
    expect(lastAsked().focusVisible).toBe(true);
  });

  it("focus moved by any other key, or after the Tab, is left to the engine", async () => {
    await render(`<sl-button id="back">Back</sl-button>`);
    const moveFocus = () => button("back").focus();
    document.addEventListener("keydown", moveFocus);
    press("Enter");
    press("Tab");
    document.removeEventListener("keydown", moveFocus);
    button("back").focus();

    expect(asked.map(call => call.focusVisible)).toEqual([undefined, true, undefined]);
  });

  it("a caller's own focusVisible wins over the Tab default", async () => {
    await render(`<sl-button id="back">Back</sl-button>`);
    document.addEventListener(
      "keydown",
      () => button("back").focus({ focusVisible: false } as FocusOptions),
      { once: true }
    );

    press("Tab");

    expect(lastAsked().focusVisible).toBe(false);
  });
});
