import { LitElement, html, css, type PropertyValues } from "lit";
import { customElement, property } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { wizardShellFrameStyles } from "./wizard-shell.styles";
import { renderWizardShell, type WizardShellOverlayMode } from "./wizard-shell-inner";
import { BackPressController } from "../../utils/back-press";

export type WizardOverlayMode = WizardShellOverlayMode;

/**
 * Shared modal shell: scrim + card + header / body (step-nav slot + main) / footer.
 * - `overlay="dialog"`: top-layer dialog + ::backdrop (use when nested under overflow containers).
 * - `overlay="fixed"`: fixed div scrim (use at app root).
 */
@customElement("wizard-frame")
export class WizardFrame extends LitElement {
  @property({ type: String }) overlay: WizardOverlayMode = "fixed";
  /** Extra classes on `.wizard-content` (e.g. `step-confirmation`). */
  @property({ type: String }) contentClass = "";
  @property({ type: Boolean }) scrollPadded = false;

  private _back = new BackPressController(
    this,
    () => true,
    () => this._requestEscape()
  );

  private _onDialogCancel(e: Event) {
    e.preventDefault();
    this._requestEscape();
  }

  private _requestEscape() {
    this.dispatchEvent(
      new CustomEvent("request-close", {
        bubbles: true,
        composed: true,
        detail: { reason: "escape" as const },
      })
    );
  }

  private _onOverlayClick(e: MouseEvent) {
    if (e.target === e.currentTarget) {
      this.dispatchEvent(
        new CustomEvent("request-close", {
          bubbles: true,
          composed: true,
          detail: { reason: "backdrop" as const },
        })
      );
    }
  }

  private _syncDialogModal(): void {
    if (this.overlay !== "dialog") return;
    const dlg = this.renderRoot?.querySelector("dialog.wizard-overlay") as HTMLDialogElement | null;
    if (!dlg || typeof dlg.showModal !== "function") return;
    try {
      if (!dlg.open) dlg.showModal();
    } catch {
      /* already open or unsupported */
    }
  }

  override firstUpdated(changed: PropertyValues): void {
    super.firstUpdated(changed);
    this._syncDialogModal();
  }

  override updated(changed: PropertyValues): void {
    super.updated(changed);
    this._syncDialogModal();
  }

  override disconnectedCallback(): void {
    const dlg = this.renderRoot?.querySelector("dialog.wizard-overlay") as HTMLDialogElement | null;
    if (dlg?.open) dlg.close();
    super.disconnectedCallback();
  }

  override render() {
    return renderWizardShell({
      overlay: this.overlay,
      contentClass: this.contentClass,
      scrollPadded: this.scrollPadded,
      header: html`<slot name="header"></slot>`,
      stepNav: html`<slot name="step-nav"></slot>`,
      main: html`<slot></slot>`,
      footer: html`<slot name="footer"></slot>`,
      onOverlayClick: this._onOverlayClick,
      onDialogCancel: this.overlay === "dialog" ? this._onDialogCancel : undefined,
    });
  }

  static override styles = [
    sharedStyles,
    wizardShellFrameStyles,
    css`
      :host {
        display: block;
      }
    `,
  ];
}
