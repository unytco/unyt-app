import { ReactiveController, ReactiveControllerHost } from "lit";
import { isValidEnter } from "./general";

/**
 * Lit reactive controller that listens for Enter-key presses and calls
 * the provided submit callback when active. Automatically manages
 * the keydown listener lifecycle.
 *
 * Usage:
 *   private _keyboard = new KeyboardSubmitController(this, {
 *     isActive: () => this.isOpen,
 *     onSubmit: () => this.handleSubmit(),
 *   });
 */
export class KeyboardSubmitController implements ReactiveController {
  private _host: ReactiveControllerHost;
  private _opts: { isActive: () => boolean; onSubmit: (e: KeyboardEvent) => void };
  private _onKeydown = (e: KeyboardEvent) => {
    if (this._opts.isActive() && isValidEnter(e)) {
      this._opts.onSubmit(e);
    }
  };

  constructor(
    host: ReactiveControllerHost,
    opts: { isActive: () => boolean; onSubmit: (e: KeyboardEvent) => void }
  ) {
    this._host = host;
    this._opts = opts;
    host.addController(this);
  }

  hostConnected(): void {
    window.addEventListener("keydown", this._onKeydown);
  }

  hostDisconnected(): void {
    window.removeEventListener("keydown", this._onKeydown);
  }
}
