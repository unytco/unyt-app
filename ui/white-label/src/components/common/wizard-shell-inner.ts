import { html, type TemplateResult } from "lit";

export type WizardShellOverlayMode = "fixed" | "dialog";

/**
 * Shared wizard DOM (overlay + card + header / step rail / scroll / footer).
 * Used by `<wizard-frame>` and by wizards that must keep main content in their own shadow (e.g. global-init).
 */
export function renderWizardShell(options: {
  overlay: WizardShellOverlayMode;
  contentClass: string;
  scrollPadded: boolean;
  header: TemplateResult;
  stepNav: TemplateResult;
  main: TemplateResult;
  footer: TemplateResult;
  onOverlayClick: (e: MouseEvent) => void;
  /** Required when `overlay` is `"dialog"` (native cancel / Escape). */
  onDialogCancel?: ((e: Event) => void) | undefined;
}): TemplateResult {
  const contentClasses = ["wizard-content", options.contentClass].filter(Boolean).join(" ");
  const scrollClass =
    `wizard-scroll-container ${options.scrollPadded ? "wizard-scroll-container--padded" : ""}`.trim();

  const inner = html`
    <div class=${contentClasses}>
      <div class="wizard-header">${options.header}</div>
      <div class="wizard-body">
        ${options.stepNav}
        <div class="wizard-main">
          <div class=${scrollClass}>${options.main}</div>
          <div class="wizard-footer">${options.footer}</div>
        </div>
      </div>
    </div>
  `;

  if (options.overlay === "dialog") {
    return html`
      <dialog
        class="wizard-overlay"
        @cancel=${options.onDialogCancel}
        @click=${options.onOverlayClick}
      >
        ${inner}
      </dialog>
    `;
  }

  return html` <div class="wizard-overlay" @click=${options.onOverlayClick}>${inner}</div> `;
}
