/**
 * Focus that a Tab key handler moves from script asks the engine for a focus ring.
 *
 * Shoelace's dialog focus trap cancels Tab and calls focus() itself. WebKit gives a ring to
 * script focus only when the last focus did not come from a mouse click (Element::focus,
 * `wasLastFocusByClick`), and a Tab handled by script never resets that, so after a click
 * inside any sl-dialog Tab would move focus without a ring. Chromium already draws one there.
 *
 * `focusVisible` is honoured from WebKitGTK 2.48, Safari 18.4 and Chromium 145; older engines
 * ignore the member and keep their own heuristic.
 */
export function showFocusRingOnTab(): void {
  let tab: KeyboardEvent | null = null;
  window.addEventListener(
    "keydown",
    event => {
      if (event.key === "Tab") tab = event;
    },
    { capture: true }
  );

  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (
    this: HTMLElement,
    options?: FocusOptions & { focusVisible?: boolean }
  ) {
    // An event's phase returns to NONE when its dispatch ends.
    const tabbing = tab !== null && tab.eventPhase !== Event.NONE;
    focus.call(this, tabbing ? { focusVisible: true, ...options } : options);
  };
}
