/**
 * The app's single Shoelace-toast idiom: portal a transient `sl-alert`. Used by
 * the deep-link, migration-mode, and restore flows so the create-append-toast
 * dance — and its HTML escaping — lives in one place.
 */

/** Escape untrusted text before interpolating it into the toast's innerHTML. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export interface ToastOptions {
  variant: "primary" | "success" | "neutral" | "warning" | "danger";
  /** Shoelace icon name for the alert's icon slot. */
  icon: string;
  /** Message text. Escaped by default (safe for dynamic/user content); pass
   * `html: true` only for trusted markup. */
  message: string;
  html?: boolean;
  /** Auto-dismiss after this many ms; omit for a persistent toast the caller
   * dismisses itself via the returned element's `hide()`. */
  duration?: number;
}

/** Show a transient toast. Returns the `sl-alert` element so a persistent toast
 * can be hidden via `.hide()`; returns null on failure (e.g. Shoelace not ready
 * during early boot), matching the try/catch each call site used to hand-roll. */
export function showToast(
  opts: ToastOptions
): (HTMLElement & { hide: () => Promise<void> }) | null {
  try {
    const body = opts.html ? opts.message : escapeHtml(opts.message);
    const alert = Object.assign(document.createElement("sl-alert"), {
      variant: opts.variant,
      closable: true,
      ...(opts.duration != null ? { duration: opts.duration } : {}),
      innerHTML: `<sl-icon slot="icon" name="${opts.icon}"></sl-icon>${body}`,
    }) as HTMLElement & { toast: () => Promise<void>; hide: () => Promise<void> };
    document.body.append(alert);
    void alert.toast();
    return alert;
  } catch (e) {
    // The message can quote a value from an app link, which stays out of the log.
    console.warn("[toast] failed to show:", e);
    return null;
  }
}
