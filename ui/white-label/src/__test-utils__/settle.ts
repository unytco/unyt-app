/**
 * A handler that awaits something resolves a microtask after the click, so the render
 * that shows its outcome lands one turn after `updateComplete` alone.
 */
export async function settle(el: { updateComplete: Promise<unknown> }): Promise<void> {
  await el.updateComplete;
  await Promise.resolve();
  await el.updateComplete;
}

/** Clicks a control inside the host's shadow root and waits for the render it drives. */
export async function clickAndSettle(
  el: { updateComplete: Promise<unknown>; shadowRoot: ShadowRoot | null },
  selector: string
): Promise<void> {
  const control = el.shadowRoot?.querySelector(selector) as HTMLElement | null;
  if (!control) throw new Error(`clickAndSettle: no element matching ${selector}`);
  control.click();
  await settle(el);
}
