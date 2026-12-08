import { AppClient } from "@holochain/client";
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/input/input.js";
import "@shoelace-style/shoelace/dist/components/switch/switch.js";
import "@shoelace-style/shoelace/dist/components/alert/alert.js";
import { css, html, LitElement } from "lit";
import { createCodeMirror, type CodeMirrorHandle } from "../../lib/codemirror/lib";
import { customElement, property, state } from "lit/decorators.js";
import { getCopy } from "../../copy/copy";
import { customStyles } from "../../styles/custom-css";
import { sharedStyles } from "../../styles/global-css";
import { buildExCodeDraftFromForm } from "../../utils/ex-code-draft-form";
import { buildPanelStyles } from "./build-ui/build-panel-styles";
import "../common/wizard-frame";
import type { WizardNavStep } from "../common/wizard-step-nav";
import "../common/wizard-step-nav";

@customElement("code-template-wizard")
export class CodeTemplateWizard extends LitElement {
  /** Passed from dev-view for parity with other wizards; create flow is local-only. */
  @property({ type: Object, attribute: false }) client!: AppClient;
  @state() private currentStep = 1;
  private readonly totalSteps = 4;
  @state() private toastMessage: [string, string] | null = null;

  private cm: Partial<Record<"editor0" | "editor1" | "editor2" | "editor3", CodeMirrorHandle>> = {};

  private readonly steps: { id: number; label: string }[] = [
    { id: 1, label: getCopy("basic-details") },
    {
      id: 2,
      label: `${getCopy("agreement-definition")} / ${getCopy("runtime-input-signature")}`,
    },
    {
      id: 3,
      label: `${getCopy("execution-code")} / ${getCopy("output-signature")}`,
    },
    { id: 4, label: getCopy("completion") },
  ];

  private getEditorValue(id: "editor0" | "editor1" | "editor2" | "editor3"): string {
    return this.cm[id]?.getValue() ?? "";
  }

  private destroyEditors(): void {
    for (const k of Object.keys(this.cm) as (keyof typeof this.cm)[]) {
      this.cm[k]?.destroy();
      delete this.cm[k];
    }
  }

  private initEditors(): void {
    this.destroyEditors();
    const root = this.shadowRoot;
    if (!root) return;
    const slots: {
      id: "editor0" | "editor1" | "editor2" | "editor3";
      language: "json" | "rhai";
    }[] = [
      { id: "editor0", language: "json" },
      { id: "editor1", language: "json" },
      { id: "editor2", language: "rhai" },
      { id: "editor3", language: "json" },
    ];
    for (const { id, language } of slots) {
      const host = root.getElementById(id) as HTMLDivElement | null;
      if (host) {
        host.innerHTML = "";
        this.cm[id] = createCodeMirror(host, {
          value: " ",
          readOnly: false,
          language,
          lineWrapping: true,
        });
      }
    }
  }

  override async firstUpdated(): Promise<void> {
    await this.updateComplete;
    this.initEditors();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.destroyEditors();
  }

  private closeWizard(): void {
    this.dispatchEvent(new CustomEvent("cancel", { bubbles: true, composed: true }));
  }

  private _onRequestClose(): void {
    this.closeWizard();
  }

  private async discardWizard(): Promise<void> {
    if (await window.confirm(getCopy("discard-confirm"))) {
      this.closeWizard();
    }
  }

  private _navSteps(): WizardNavStep[] {
    return this.steps.map(s => ({ key: String(s.id), label: s.label, number: s.id }));
  }

  private _completedKeys(): string[] {
    return this.steps.filter(s => this.currentStep > s.id).map(s => String(s.id));
  }

  private _navDisabled(): Record<string, boolean> {
    const m: Record<string, boolean> = {};
    for (const s of this.steps) {
      m[String(s.id)] = s.id > this.currentStep;
    }
    return m;
  }

  private async _onStepSelect(e: CustomEvent<{ key: string }>): Promise<void> {
    const id = Number(e.detail.key);
    if (id < this.currentStep) {
      this.currentStep = id;
    }
  }

  private validateBasics(): boolean {
    const title = (
      this.renderRoot.querySelector("#title-input") as HTMLInputElement
    )?.value?.trim();
    if (!title) {
      this.toastMessage = [getCopy("title-required"), "Title is required."];
      return false;
    }
    this.toastMessage = null;
    return true;
  }

  private validateEditors(
    ids: ("editor0" | "editor1" | "editor2" | "editor3")[],
    err: [string, string]
  ): boolean {
    for (const id of ids) {
      const v = this.getEditorValue(id)?.trim();
      if (!v) {
        this.toastMessage = err;
        return false;
      }
    }
    return true;
  }

  private nextStep(): void {
    if (this.currentStep === 1) {
      if (!this.validateBasics()) return;
    } else if (this.currentStep === 2) {
      if (
        !this.validateEditors(
          ["editor0"],
          [getCopy("input-rules-required"), "Input rules is required."]
        )
      )
        return;
      if (
        !this.validateEditors(
          ["editor1"],
          [getCopy("input-signature-required"), "Input Signature is required."]
        )
      )
        return;
    } else if (this.currentStep === 3) {
      if (
        !this.validateEditors(
          ["editor2"],
          [getCopy("execution-code-required"), "Execution Code is required."]
        )
      )
        return;
      if (
        !this.validateEditors(
          ["editor3"],
          [getCopy("output-signature-required"), "Output Signature is required."]
        )
      )
        return;
    }

    this.toastMessage = null;
    if (this.currentStep < this.totalSteps) {
      this.currentStep++;
    }
  }

  private prevStep(): void {
    if (this.currentStep > 1) {
      this.currentStep--;
      this.toastMessage = null;
    }
  }

  private saveDraft(): void {
    const result = buildExCodeDraftFromForm(this.renderRoot, id => this.getEditorValue(id));
    if (!result.ok) {
      this.toastMessage = result.error;
      return;
    }
    this.toastMessage = null;
    this.dispatchEvent(
      new CustomEvent("save", {
        bubbles: true,
        composed: true,
        detail: result.draft,
      })
    );
  }

  private renderEditor(id: "editor0" | "editor1" | "editor2" | "editor3") {
    return html`
      <div class="code-content">
        <div class="cm-editor-host" id="${id}"></div>
      </div>
    `;
  }

  private previewSnippet(text: string, max = 200): string {
    const t = (text || "").trim();
    if (t.length <= max) return t;
    return `${t.slice(0, max)}…`;
  }

  private renderReview(): unknown {
    const title =
      (this.renderRoot.querySelector("#title-input") as HTMLInputElement)?.value?.trim() || "—";
    const runOnce = (
      this.renderRoot.querySelector("#run-once-toggle") as HTMLInputElement & { checked: boolean }
    )?.checked;
    const agg = (
      this.renderRoot.querySelector("#aggregate-toggle") as HTMLInputElement & { checked: boolean }
    )?.checked;
    const e0 = this.getEditorValue("editor0");
    const e1 = this.getEditorValue("editor1");
    const e2 = this.getEditorValue("editor2");
    const e3 = this.getEditorValue("editor3");

    return html`
      <div class="review-block">
        <p><strong>${getCopy("template-title")}:</strong> ${title}</p>
        <p><strong>${getCopy("folder")}:</strong> ${getCopy("your-local-drafts")}</p>
        <p>
          <strong>${getCopy("one-time-run")}:</strong> ${runOnce ? getCopy("yes") : getCopy("no")}
        </p>
        <p>
          <strong>${getCopy("aggregate-execution")}:</strong> ${agg
            ? getCopy("yes")
            : getCopy("no")}
        </p>
        <h4>${getCopy("agreement-definition")}</h4>
        <pre class="review-pre">${this.previewSnippet(e0)}</pre>
        <h4>${getCopy("runtime-input-signature")}</h4>
        <pre class="review-pre">${this.previewSnippet(e1)}</pre>
        <h4>${getCopy("execution-code")}</h4>
        <pre class="review-pre">${this.previewSnippet(e2)}</pre>
        <h4>${getCopy("output-signature")}</h4>
        <pre class="review-pre">${this.previewSnippet(e3)}</pre>
      </div>
    `;
  }

  private paneClass(step: number): string {
    return `step-pane ${this.currentStep === step ? "step-pane--active" : ""}`;
  }

  override render() {
    return html`
      <wizard-frame overlay="dialog" scrollPadded @request-close=${this._onRequestClose}>
        <div slot="header" class="header-row">
          <h2>${getCopy("create-new-template")}</h2>
          <div class="actions">
            <sl-button variant="neutral" size="small" @click=${this.discardWizard}>
              <sl-icon library="material" name="delete" slot="prefix"></sl-icon>
              ${getCopy("discard-start-over")}
            </sl-button>
            <sl-button variant="text" class="close-button" @click=${this.closeWizard}>
              <sl-icon library="material" name="close" slot="prefix"></sl-icon>
            </sl-button>
          </div>
        </div>
        <wizard-step-nav
          slot="step-nav"
          .steps=${this._navSteps()}
          .activeKey=${String(this.currentStep)}
          .completedKeys=${this._completedKeys()}
          .interactive=${true}
          .disabledByKey=${this._navDisabled()}
          @step-select=${this._onStepSelect}
        ></wizard-step-nav>
        <div class="wizard-inner">
          ${this.toastMessage
            ? html`
                <sl-alert
                  variant="danger"
                  open
                  closable
                  @sl-after-hide=${() => {
                    this.toastMessage = null;
                  }}
                >
                  <sl-icon slot="icon" library="material" name="error"></sl-icon>
                  ${this.toastMessage[1] || this.toastMessage[0]}
                </sl-alert>
              `
            : ""}
          <div class=${this.paneClass(1)}>
            <div class="field-block">
              <span class="field-label">${getCopy("folder")}:</span>
              <div class="folder-badge">
                <sl-icon library="material" name="folder"></sl-icon>
                ${getCopy("your-local-drafts")}
              </div>
            </div>
            <sl-input
              id="title-input"
              label="${getCopy("template-title")}"
              placeholder="${getCopy("enter-template-name")}"
              required
            ></sl-input>
            <sl-switch id="run-once-toggle">${getCopy("one-time-run")}</sl-switch>
            <sl-switch id="aggregate-toggle">${getCopy("aggregate-execution")}</sl-switch>
          </div>
          <div class=${this.paneClass(2)}>
            <div class="code-section">
              <span class="field-label" id="lbl-editor0">${getCopy("agreement-definition")}</span>
              ${this.renderEditor("editor0")}
            </div>
            <div class="code-section">
              <span class="field-label" id="lbl-editor1"
                >${getCopy("runtime-input-signature")}</span
              >
              ${this.renderEditor("editor1")}
            </div>
          </div>
          <div class=${this.paneClass(3)}>
            <div class="code-section">
              <span class="field-label">${getCopy("execution-code")}</span>
              ${this.renderEditor("editor2")}
            </div>
            <div class="code-section">
              <span class="field-label">${getCopy("output-signature")}</span>
              ${this.renderEditor("editor3")}
            </div>
          </div>
          <div class=${this.paneClass(4)}>${this.renderReview()}</div>
        </div>
        <div slot="footer">
          <div class="button-group">
            <sl-button
              variant="neutral"
              ?disabled=${this.currentStep === 1}
              @click=${this.prevStep}
            >
              <sl-icon library="material" name="arrow_back" slot="prefix"></sl-icon>
              ${getCopy("back")}
            </sl-button>
            ${this.currentStep < this.totalSteps
              ? html`
                  <sl-button variant="primary" @click=${this.nextStep}>
                    ${getCopy("next")}
                    <sl-icon library="material" name="arrow_forward" slot="suffix"></sl-icon>
                  </sl-button>
                `
              : html`
                  <sl-button variant="primary" @click=${this.saveDraft}>
                    <sl-icon library="material" name="draft" slot="prefix"></sl-icon>
                    ${getCopy("save-draft")}
                  </sl-button>
                `}
          </div>
        </div>
      </wizard-frame>
    `;
  }

  static override styles = [
    sharedStyles,
    buildPanelStyles,
    customStyles,
    css`
      :host {
        display: contents;
      }

      /* Slotted header row: title on the left, action buttons on the right.
         Mirrors agreement-wizard.ts so both wizards present the same header
         layout. The wizard-frame's .wizard-header already sets flex with
         space-between, but slot content is treated as a single flex item, so
         this wrapper itself must be flex with space-between to actually pin
         the action cluster to the top-right of the modal. */
      .header-row {
        display: flex;
        flex: 1;
        align-items: center;
        justify-content: space-between;
        gap: var(--sl-spacing-small);
        width: 100%;
      }

      .header-row h2 {
        margin: 0;
        color: var(--sl-color-neutral-0);
        font-size: 24px;
        font-weight: 600;
      }

      .header-row .actions {
        display: flex;
        align-items: center;
        gap: var(--sl-spacing-small);
        flex-shrink: 0;
      }

      .wizard-inner {
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-medium);
        min-height: 0;
      }

      .step-pane {
        display: none;
        flex-direction: column;
        gap: var(--sl-spacing-large);
      }

      .step-pane--active {
        display: flex;
      }

      .field-block {
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-small);
      }

      .field-label {
        font-size: 14px;
        font-weight: 500;
        color: var(--sl-color-neutral-200);
      }

      .folder-badge {
        display: flex;
        align-items: center;
        gap: 8px;
        color: var(--sl-color-neutral-300);
      }

      .code-section {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }

      .code-content {
        display: block;
        min-height: 0;
        width: 100%;
        border: 1px solid var(--sl-color-neutral-700);
        border-radius: 4px;
        overflow: hidden;
      }

      .cm-editor-host {
        min-height: 120px;
        width: 100%;
        display: block;
      }

      .review-block {
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-medium);
      }

      .review-block h4 {
        margin: 0;
        font-size: 0.95rem;
        color: var(--sl-color-neutral-200);
      }

      .review-pre {
        margin: 0;
        padding: var(--sl-spacing-medium);
        background: var(--sl-color-neutral-900);
        border-radius: var(--sl-border-radius-medium);
        border: 1px solid var(--sl-color-neutral-700);
        font-size: 12px;
        white-space: pre-wrap;
        word-break: break-word;
        max-height: 160px;
        overflow: auto;
      }
    `,
  ];
}
