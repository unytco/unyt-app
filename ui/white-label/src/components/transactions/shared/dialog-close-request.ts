/**
 * A select the dialog itself renders is showing its listbox. Shoelace reflects `open` on
 * both `sl-select` and `sl-dropdown`, so the attribute is the live answer, and both sit
 * in the calling component's shadow root, which a `document`-level query cannot see into.
 *
 * `querySelector` does not descend into a nested shadow root, so a dropdown a child
 * component owns is invisible here. `select-contact` renders one that way, and neither
 * this nor `isSelectOpen` covers it.
 */
export function hasOpenSelectIn(root: ShadowRoot | null | undefined): boolean {
  return !!root?.querySelector("sl-select[open], sl-dropdown[open]");
}

/**
 * A dialog's `isSelectOpen`, corrected against the DOM. `sl-hide` is the only thing that
 * clears that flag and a select unmounted or replaced while open never fires it, so on
 * its own the flag can read true long after the listbox has gone.
 */
export function selectStillOpen(
  root: ShadowRoot | null | undefined,
  isSelectOpen: boolean
): boolean {
  return isSelectOpen && hasOpenSelectIn(root);
}

export interface SelectAwareCloseContext {
  shadowRoot: ShadowRoot | null;
  isSelectOpen: boolean;
}

/**
 * The `sl-request-close` policy the transfer-in and transfer-out dialogs share, applied
 * to one event: preventing it is what keeps the dialog open.
 */
export function handleSelectAwareRequestClose(
  event: CustomEvent,
  { shadowRoot, isSelectOpen }: SelectAwareCloseContext
): void {
  const prevent = () => {
    event.preventDefault();
    event.stopPropagation();
  };

  const source = (event.detail as { source?: string } | undefined)?.source;

  // Answered before the select checks below, because they are what a stale flag strands
  // the user behind, and this is the control whose whole job is leaving the dialog.
  if (source === "close-button") return;

  // Overlay and keyboard are the other two dismissals a person performs. Anything else
  // is programmatic or unknown.
  if (source !== "overlay" && source !== "keyboard") return prevent();

  // Escape and a backdrop click belong to an open select first: they close its listbox.
  // `isSelectOpen` is the dialog's own record of that, kept because its `sl-show` and
  // `sl-hide` handlers maintain it, but it decides nothing the query at the end of the
  // chain below would not decide the same way: reading it through the DOM makes it
  // strictly narrower than that query. No mutation of this line alone can turn a test
  // red, and that is the point rather than a gap in the tests.
  if (selectStillOpen(shadowRoot, isSelectOpen)) return prevent();

  // `target` is the dialog and a CustomEvent carries no `relatedTarget`, so neither can
  // name a select, and `document.activeElement` retargets to the shadow host rather than
  // the select focused inside it. The attribute query is the only one of these that can
  // match today.
  const target = (event as any).target as HTMLElement;
  const relatedTarget = (event as any).relatedTarget as HTMLElement;
  const activeElement = document.activeElement as HTMLElement;

  const isSelectRelated =
    target?.closest("sl-select") ||
    target?.closest("sl-dropdown") ||
    target?.closest(".sl-select") ||
    relatedTarget?.closest("sl-select") ||
    relatedTarget?.closest("sl-dropdown") ||
    activeElement?.closest("sl-select") ||
    activeElement?.closest("sl-dropdown") ||
    hasOpenSelectIn(shadowRoot);

  if (isSelectRelated) prevent();
}
