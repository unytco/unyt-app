import type { ReactiveController, ReactiveControllerHost } from "lit";
import { onBackPress } from "./platform";

type ShoelacePopup = HTMLElement & { open: boolean; hide(): Promise<void> };

/** Dialogs and drawers take the press as Escape, which their `sl-request-close` may refuse. */
const ASKS_TO_CLOSE = new Set(["SL-DIALOG", "SL-DRAWER"]);
const CLOSES = new Set([...ASKS_TO_CLOSE, "SL-DROPDOWN", "SL-SELECT"]);

function close(popup: ShoelacePopup): void {
  if (ASKS_TO_CLOSE.has(popup.tagName)) {
    const request = new CustomEvent("sl-request-close", {
      bubbles: true,
      composed: true,
      cancelable: true,
      detail: { source: "keyboard" },
    });
    if (!popup.dispatchEvent(request)) return;
  }
  void popup.hide();
}

/** The last open popup in document order, taken as the topmost: z-index is not compared. */
function lastOpenPopup(root: Document | ShadowRoot): ShoelacePopup | undefined {
  let found: ShoelacePopup | undefined;
  for (const el of root.querySelectorAll("*")) {
    if (CLOSES.has(el.tagName) && (el as ShoelacePopup).open) found = el as ShoelacePopup;
    if (el.shadowRoot) found = lastOpenPopup(el.shadowRoot) ?? found;
  }
  return found;
}

/**
 * Android back closes the newest open Shoelace dialog, drawer, dropdown or select. A dialog or
 * drawer that refuses to close still takes the press.
 */
export function closePopupsOnBack(root: Document = document): void {
  // A popup rendered already open sends no `sl-show`. Registered first, this runs only when no
  // newer handler takes the press.
  onBackPress(() => {
    const popup = lastOpenPopup(root);
    if (!popup) return false;
    close(popup);
    return true;
  });

  const open = new Map<EventTarget, () => void>();
  const release = (popup: EventTarget) => {
    open.get(popup)?.();
    open.delete(popup);
  };

  // Capture, so a popup whose own listener stops its `sl-show` or `sl-hide` is still seen.
  root.addEventListener(
    "sl-show",
    event => {
      const popup = event.composedPath()[0] as ShoelacePopup;
      if (!CLOSES.has(popup.tagName) || open.has(popup)) return;
      open.set(
        popup,
        onBackPress(() => {
          // A popup its template removed while open sends no `sl-hide` the document sees.
          if (!popup.isConnected || !popup.open) {
            release(popup);
            return false;
          }
          close(popup);
          return true;
        })
      );
    },
    true
  );
  root.addEventListener("sl-hide", event => release(event.composedPath()[0]!), true);
}

/** Android back closes the host's own modal or menu while `isOpen` holds. */
export class BackPressController implements ReactiveController {
  private _release: (() => void) | null = null;

  constructor(
    host: ReactiveControllerHost,
    private readonly _isOpen: () => boolean,
    private readonly _close: () => void
  ) {
    host.addController(this);
  }

  hostUpdated(): void {
    const open = this._isOpen();
    if (open && !this._release) {
      this._release = onBackPress(() => {
        this._close();
        return true;
      });
    } else if (!open) {
      this.hostDisconnected();
    }
  }

  hostDisconnected(): void {
    this._release?.();
    this._release = null;
  }
}
