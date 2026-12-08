/**
 * Driving a Shoelace dialog and an in-flight call from a component test, shared by the
 * suites that cover the modals.
 */

/** The `sl-request-close` a dismissal raises, dispatched at the component's own dialog so
 * the template's handler answers it. Read `defaultPrevented` for the verdict. */
export function requestClose(el: any, source?: string): CustomEvent {
  const event = new CustomEvent("sl-request-close", {
    cancelable: true,
    bubbles: true,
    detail: { source },
  });
  el.shadowRoot.querySelector("sl-dialog").dispatchEvent(event);
  return event;
}

/** The dialog's footer button carrying `label`, which is where a modal's submit lives. */
export function footerButton(el: any, label: string): HTMLElement {
  const buttons = [...el.shadowRoot.querySelectorAll('[slot="footer"] sl-button')];
  const match = buttons.find(button => (button as HTMLElement).textContent?.includes(label));
  if (!match) throw new Error(`no footer button labelled ${label}`);
  return match as HTMLElement;
}

/** A call the test holds open, so a second click lands while the first is in flight. */
export function inFlight<T>(): { promise: Promise<T>; settle: (value: T) => void } {
  let settle!: (value: T) => void;
  const promise = new Promise<T>(resolve => {
    settle = resolve;
  });
  return { promise, settle };
}
