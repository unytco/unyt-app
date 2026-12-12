import { LitElement, html, css, render, unsafeCSS } from "lit";
import { customElement, property } from "lit/decorators.js";
import { CopyController } from "../utils/copy-controller";
import { customStyles } from "../styles/custom-css";
import { sharedStyles } from "../styles/global-css";
import { appFontSans } from "../styles/global-vars";
import { getCopy } from "../copy/copy";

const ERROR_TIMEOUT_MS = 30 * 1000; // 30 seconds
const SUCCESS_TIMEOUT_MS = 10 * 1000; // 10 seconds
const WARNING_TIMEOUT_MS = 15 * 1000; // 15 seconds
const PORTAL_ID = "unyt-error-message-portal";
const PORTAL_SOURCE_ATTR = "data-unyt-error-source";
let _instanceCounter = 0;

/** The first line of an error detail. The rest is the stack, which belongs on the
 * clipboard rather than in a banner that would then fill the screen. */
function headline(detail: string): string {
  return detail.split("\n")[0] ?? detail;
}

/**
 * Renders the error banner into document.body (hoisted) so it escapes any parent
 * stacking contexts (e.g. sl-dialog, overflow:hidden). Same approach as Shoelace's
 * hoist attribute for tooltips/dropdowns.
 */
@customElement("error-message")
export class ErrorMessage extends LitElement {
  @property({ type: String }) message: string = "An error occurred";
  @property() toastMessage: [string, string] | null = null;
  @property({ type: String }) variant: "error" | "success" | "warning" = "error";
  /** The banner outlives a short confirmation, so this one is held for 5s. */
  private _copy = new CopyController(this, 5000);
  private _timeoutId: ReturnType<typeof setTimeout> | null = null;
  private _portal: HTMLElement | null = null;
  private _instanceId = ++_instanceCounter;

  static override styles = [
    sharedStyles,
    customStyles,
    css`
      :host {
        display: none;
      }
    `,
  ];

  override updated(changed: Map<string, unknown>) {
    // Unconditional: the confirmation lives in the controller, so it names no changed property.
    this._syncPortal();
    if (changed.has("toastMessage")) {
      if (this.toastMessage) {
        this._startTimeout();
      } else {
        this._clearTimeout();
      }
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback?.();
    this._clearTimeout();
    // Clear the portal content if this instance rendered it, so the banner
    // doesn't persist after the element is removed from the DOM.
    const portal = document.getElementById(PORTAL_ID);
    if (portal && portal.getAttribute(PORTAL_SOURCE_ATTR) === String(this._instanceId)) {
      portal.removeAttribute(PORTAL_SOURCE_ATTR);
      render(html``, portal);
    }
    this._portal = null;
  }

  private _ensurePortal(): HTMLElement {
    let portal = document.getElementById(PORTAL_ID) as HTMLElement | null;
    if (!portal) {
      portal = document.createElement("div");
      portal.id = PORTAL_ID;
      /* Position below navbar (60px + safe area) to avoid overlap with Dashboard/tabs */
      Object.assign(portal.style, {
        position: "fixed",
        top: "calc(60px + var(--app-safe-area-top))",
        left: "0",
        right: "0",
        zIndex: "10006",
        pointerEvents: "none",
        display: "flex",
        justifyContent: "center",
      });
      document.body.appendChild(portal);
    }
    this._portal = portal;
    return portal;
  }

  private _syncPortal() {
    if (!this.toastMessage) {
      const portal = document.getElementById(PORTAL_ID);
      /* Only clear if we're the one who last rendered (avoid wiping another instance's error) */
      if (portal && portal.getAttribute(PORTAL_SOURCE_ATTR) === String(this._instanceId)) {
        portal.removeAttribute(PORTAL_SOURCE_ATTR);
        render(html``, portal);
      }
      return;
    }
    const portal = this._ensurePortal();
    const [title, body] = this.toastMessage;
    const isSuccess = this.variant === "success";
    const isWarning = this.variant === "warning";
    const accentColor = isWarning
      ? "var(--sl-color-warning-500)"
      : isSuccess
        ? "var(--sl-color-success-500)"
        : "var(--sl-color-danger-500)";
    const bannerStyles = css`
      /* The portal sits in document.body, outside the shadow roots that set the app font. */
      .unyt-error-banner {
        font-family: ${appFontSans};
        pointer-events: auto;
        position: relative;
        background: var(--sl-color-neutral-0);
        color: var(--sl-color-neutral-900);
        border-top: 4px solid ${unsafeCSS(accentColor)};
        border-radius: 0 0 var(--sl-border-radius-medium) var(--sl-border-radius-medium);
        box-shadow: var(--sl-shadow-large);
        padding: 1rem 1.25rem;
        padding-right: 2.75rem;
        margin: 0 auto;
        inline-size: fit-content;
        min-inline-size: min(18rem, 96vw);
        max-inline-size: min(96vw, 56rem);
        box-sizing: border-box;
        transform: translateY(-100%);
        animation: unytGlideDown 0.35s ease-out forwards;
        display: flex;
        align-items: flex-start;
        gap: 0.75rem;
        overflow: visible;
      }
      @keyframes unytGlideDown {
        to {
          transform: translateY(0);
        }
      }
      .unyt-error-banner .banner-icon {
        flex-shrink: 0;
        color: ${unsafeCSS(accentColor)};
      }
      .unyt-error-banner .banner-content {
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        min-width: 0;
      }
      .unyt-error-banner .banner-header {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 0.5rem;
        min-width: 0;
      }
      .unyt-error-banner .banner-title {
        flex: 1 1 auto;
        font-weight: 600;
        font-size: 1rem;
        white-space: normal;
        overflow-wrap: anywhere;
        word-break: break-word;
        min-width: 0;
      }
      .unyt-error-banner .banner-actions {
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
      }
      .unyt-error-banner .banner-body {
        font-size: 0.9rem;
        color: var(--sl-color-neutral-600);
        white-space: normal;
        overflow-wrap: anywhere;
        word-break: break-word;
        min-width: 0;
      }
      .unyt-error-banner .close-btn {
        position: absolute;
        top: 1rem;
        right: 1rem;
        flex-shrink: 0;
        width: 28px;
        height: 28px;
        background: transparent;
        border: none;
        padding: 0;
        cursor: pointer;
        color: var(--sl-color-neutral-600);
        border-radius: var(--sl-border-radius-small);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 1.25rem;
        line-height: 1;
      }
      .unyt-error-banner .close-btn:hover {
        color: var(--sl-color-neutral-800);
        background: var(--sl-color-neutral-200);
      }
    `;
    portal.setAttribute(PORTAL_SOURCE_ATTR, String(this._instanceId));
    render(
      html`
        <style>
          ${bannerStyles}
        </style>
        <div class="unyt-error-banner" role="alert" data-testid="unyt-error-message">
          <button
            type="button"
            class="close-btn"
            aria-label="Dismiss"
            @click=${() => this.dismiss()}
          >
            ×
          </button>
          <sl-icon
            class="banner-icon"
            library="material"
            name=${isSuccess ? "check_circle" : "warning"}
          ></sl-icon>
          <div class="banner-content" @click=${(e: Event) => e.stopPropagation()}>
            <div class="banner-header">
              <span class="banner-title">${title}</span>
              ${isSuccess || isWarning
                ? ""
                : html`
                    <div class="banner-actions">
                      ${this._copy.copied
                        ? html`<span style="font-size: 0.85em;">${getCopy("copied")}</span>`
                        : body
                          ? html`<sl-icon-button
                              name="content_copy"
                              library="material"
                              label="Copy error details"
                              @click=${(e: Event) => {
                                e.stopPropagation();
                                e.preventDefault();
                                void this._copy.copy(body, { context: "error details" });
                              }}
                            ></sl-icon-button>`
                          : ""}
                    </div>
                  `}
            </div>
            ${body ? html`<div class="banner-body">${headline(body)}</div>` : ""}
          </div>
        </div>
      `,
      portal
    );
  }

  private _startTimeout() {
    this._clearTimeout();
    const timeout =
      this.variant === "success"
        ? SUCCESS_TIMEOUT_MS
        : this.variant === "warning"
          ? WARNING_TIMEOUT_MS
          : ERROR_TIMEOUT_MS;
    this._timeoutId = setTimeout(() => {
      this._timeoutId = null;
      this.dismiss();
    }, timeout);
  }

  private _clearTimeout() {
    if (this._timeoutId != null) {
      clearTimeout(this._timeoutId);
      this._timeoutId = null;
    }
  }

  private dismiss() {
    this._clearTimeout();
    this.toastMessage = null;
    this.dispatchEvent(new CustomEvent("error-dismissed", { bubbles: true }));
  }

  override render() {
    return html``;
  }
}
