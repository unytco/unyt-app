import { describe, it, expect, afterEach } from "vitest";

/**
 * The transfer dialogs swallow a close request while one of their selects is open, so
 * that Escape and a backdrop click dismiss the listbox rather than the whole dialog.
 * These cover the two ways that used to strand a user inside the dialog: the close
 * button losing to that guard, and the guard consulting a `document`-level query that
 * cannot see into the shadow root the selects live in.
 */

import { handleSelectAwareRequestClose, hasOpenSelectIn } from "../dialog-close-request";

function closeRequest(source?: string): CustomEvent {
  return new CustomEvent("sl-request-close", { cancelable: true, detail: { source } });
}

const hosts: HTMLElement[] = [];

/** A shadow root of the shape a transfer dialog renders into. */
function shadowRootWith(markup: string): ShadowRoot {
  const host = document.createElement("div");
  document.body.appendChild(host);
  hosts.push(host);
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = markup;
  return root;
}

function answer(
  event: CustomEvent,
  context: { shadowRoot?: ShadowRoot | null; isSelectOpen?: boolean } = {}
): boolean {
  handleSelectAwareRequestClose(event, {
    shadowRoot: context.shadowRoot ?? shadowRootWith("<sl-dialog></sl-dialog>"),
    isSelectOpen: context.isSelectOpen ?? false,
  });
  return event.defaultPrevented;
}

afterEach(() => {
  document.body.innerHTML = "";
  hosts.length = 0;
});

describe("the close button always leaves the dialog", () => {
  /**
   * `isSelectOpen` is cleared by `sl-hide`, which a select that unmounts while open never
   * fires. When the guard ran ahead of the source check, a flag left set that way
   * disabled Escape, the backdrop AND the X, with no way out of the dialog at all.
   */
  it("closes even while a select is marked open", () => {
    expect(answer(closeRequest("close-button"), { isSelectOpen: true })).toBe(false);
  });

  it("closes even while a select really is open", () => {
    const shadowRoot = shadowRootWith("<sl-select open></sl-select>");

    expect(answer(closeRequest("close-button"), { shadowRoot, isSelectOpen: true })).toBe(false);
  });
});

describe("Escape and the backdrop belong to an open select first", () => {
  it.each(["keyboard", "overlay"])("%s is swallowed while a select is open", source => {
    const shadowRoot = shadowRootWith("<sl-select open></sl-select>");

    expect(answer(closeRequest(source), { shadowRoot, isSelectOpen: true })).toBe(true);
  });

  it.each(["keyboard", "overlay"])("%s closes the dialog once no select is open", source => {
    expect(answer(closeRequest(source), { isSelectOpen: false })).toBe(false);
  });

  /**
   * The flag alone is not enough, and must not be: `sl-hide` is the only thing that
   * clears it, so a select unmounted while open leaves it set with nothing behind it.
   * A dialog that answered on the flag alone would then refuse Escape and the backdrop
   * over a listbox that is no longer on screen.
   */
  it.each(["keyboard", "overlay"])("%s closes when the flag has nothing behind it", source => {
    expect(answer(closeRequest(source), { isSelectOpen: true })).toBe(false);
  });
});

describe("a close nobody asked for is refused", () => {
  it.each([["programmatic"], ["something-new"], [undefined]])("source %s stays open", source => {
    expect(answer(closeRequest(source))).toBe(true);
  });
});

describe("the open-select query reaches into this dialog's shadow root only", () => {
  it("swallows Escape for a select open inside the dialog", () => {
    const shadowRoot = shadowRootWith("<sl-dialog></sl-dialog><sl-select open></sl-select>");

    expect(answer(closeRequest("keyboard"), { shadowRoot })).toBe(true);
  });

  /** A `document`-level query is what the guard used to run, and it could never match its
   * own selects. It could still match some other component's, closing this dialog's
   * Escape over a listbox that is not even on screen here. */
  it("ignores a select open elsewhere in the document", () => {
    document.body.insertAdjacentHTML("beforeend", "<sl-select open></sl-select>");
    const shadowRoot = shadowRootWith("<sl-dialog></sl-dialog>");

    expect(answer(closeRequest("keyboard"), { shadowRoot })).toBe(false);
  });

  it("swallows Escape for an open dropdown too", () => {
    const shadowRoot = shadowRootWith("<sl-dropdown open></sl-dropdown>");

    expect(answer(closeRequest("keyboard"), { shadowRoot })).toBe(true);
  });

  it("reads a closed select as closed", () => {
    const shadowRoot = shadowRootWith("<sl-select></sl-select>");

    expect(answer(closeRequest("keyboard"), { shadowRoot })).toBe(false);
  });
});

describe("hasOpenSelectIn", () => {
  it("answers false for a component that has not rendered yet", () => {
    expect(hasOpenSelectIn(null)).toBe(false);
    expect(hasOpenSelectIn(undefined)).toBe(false);
  });

  it("finds an open select nested anywhere inside the root", () => {
    const shadowRoot = shadowRootWith(
      "<div class='wizard'><div class='form-group'><sl-select open></sl-select></div></div>"
    );

    expect(hasOpenSelectIn(shadowRoot)).toBe(true);
  });
});
