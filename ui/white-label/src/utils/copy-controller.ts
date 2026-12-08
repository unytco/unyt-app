import { ReactiveController, ReactiveControllerHost } from "lit";
import { copyToClipboard } from "./clipboard";
import { getCopy } from "../copy/copy";
import { showToast } from "./toast";

const CONFIRMATION_MS = 2000;

/** Stands for the control on a host that has only one, so no caller key can collide with it. */
const ONLY_CONTROL = Symbol("only-control");

/**
 * Lit reactive controller owning a copy control's confirmation: it copies, confirms only
 * what the clipboard actually took, says so when nothing did, and clears itself.
 *
 * Usage:
 *   private _copy = new CopyController(this);
 *   // handler:  void this._copy.copy(text, { context: "claim URL" })
 *   // render():  this._copy.copied ? getCopy("copied") : ...
 *
 * A host with more than one control passes a `key` per control and asks `copiedIs(key)`.
 */
export class CopyController implements ReactiveController {
  private _host: ReactiveControllerHost;
  private _duration: number;
  private _timer: ReturnType<typeof setTimeout> | null = null;
  private _confirmed: string | symbol | null = null;
  /** A slow write landing after a later click must not overwrite that click's outcome. */
  private _attempt = 0;

  constructor(host: ReactiveControllerHost, duration: number = CONFIRMATION_MS) {
    this._host = host;
    this._duration = duration;
    host.addController(this);
  }

  get copied(): boolean {
    return this._confirmed !== null;
  }

  copiedIs(key: string): boolean {
    return this._confirmed === key;
  }

  /**
   * Never throws and never confirms a failed write, so no caller needs a try/catch or a
   * flag. Empty text is refused rather than written: `writeText("")` succeeds by wiping
   * the clipboard, which is the opposite of what a copy control promises.
   *
   * Nothing reaching the clipboard raises a toast. `context` stays out of it: it names the
   * value for a log reader, and half the call sites pass wording no user should be shown.
   */
  async copy(text: string, opts: { key?: string; context?: string } = {}): Promise<boolean> {
    const attempt = ++this._attempt;
    let copied = false;
    try {
      copied = text !== "" && (await copyToClipboard(text, opts.context ?? ""));
    } catch (err) {
      console.warn(`[Clipboard] Copy threw${opts.context ? ` (${opts.context})` : ""}:`, err);
    }
    if (attempt !== this._attempt) return false;
    this._settle(copied ? (opts.key ?? ONLY_CONTROL) : null);
    if (!copied) {
      showToast({
        variant: "danger",
        icon: "exclamation-triangle",
        message: getCopy("copy-failed"),
        duration: 5000,
      });
    }
    return copied;
  }

  /** Drops the confirmation without copying, for a host reused rather than torn down. */
  clear(): void {
    this._attempt++;
    this._settle(null);
  }

  hostDisconnected(): void {
    // Bumping the attempt strands any in-flight write, which would otherwise settle onto a
    // detached host: re-render it, and hold it alive behind a fresh full-length timer.
    this._attempt++;
    this._stopTimer();
    this._confirmed = null;
  }

  private _settle(confirmed: string | symbol | null): void {
    this._stopTimer();
    this._confirmed = confirmed;
    if (confirmed !== null) {
      this._timer = setTimeout(() => {
        this._timer = null;
        this._confirmed = null;
        this._host.requestUpdate();
      }, this._duration);
    }
    this._host.requestUpdate();
  }

  private _stopTimer(): void {
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }
}
