import type { ReactiveController, ReactiveControllerHost } from "lit";

const ARM_DELAY_MS = 1000;

/**
 * The submit button of a form a link filled acts only after the form has stayed open for one
 * unbroken second in a focused, visible window, so a link cannot catch a click or a key press meant
 * for something else. Wire `onClick` and `onKeydown` to the submit button, call `start` each time a
 * link fills the form and `stop` when it closes, and keep every other way to submit, such as
 * `KeyboardSubmitController`, off while it is in use.
 */
export class LinkSubmitGuard implements ReactiveController {
  private _armed = false;
  private _watching = false;
  private _timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly host: ReactiveControllerHost,
    private readonly onSubmit: () => void
  ) {
    host.addController(this);
  }

  get armed(): boolean {
    return this._armed;
  }

  start(): void {
    this._watching = true;
    this.listen();
    this.restartSecond();
  }

  stop(): void {
    this._watching = false;
    this.pause();
  }

  hostConnected(): void {
    if (!this._watching) return;
    this.listen();
    this.restartSecond();
  }

  hostDisconnected(): void {
    this.pause();
  }

  readonly onClick = (): void => {
    this.submitIfArmed();
  };

  /** Stops the button's own activation so a key acts once, here. A held key never counts, so a key
   * already down when the link opened the form cannot submit it. */
  readonly onKeydown = (e: KeyboardEvent): void => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) this.submitIfArmed();
  };

  /** Asked again when it arms and at each press, because a webview can miss a blur. */
  private inFront(): boolean {
    return document.hasFocus() && document.visibilityState === "visible";
  }

  private submitIfArmed(): void {
    if (!this._armed) return;
    if (this.inFront()) this.onSubmit();
    else this.disarm();
  }

  private listen(): void {
    window.addEventListener("focus", this.restartSecond);
    window.addEventListener("blur", this.disarm);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
  }

  private pause(): void {
    window.removeEventListener("focus", this.restartSecond);
    window.removeEventListener("blur", this.disarm);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.disarm();
  }

  private readonly restartSecond = (): void => {
    this.disarm();
    if (!this.inFront()) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      if (!this.inFront()) return;
      this._armed = true;
      this.host.requestUpdate();
    }, ARM_DELAY_MS);
  };

  private readonly disarm = (): void => {
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (!this._armed) return;
    this._armed = false;
    this.host.requestUpdate();
  };

  private readonly onVisibilityChange = (): void => {
    if (document.visibilityState === "visible") this.restartSecond();
    else this.disarm();
  };
}
