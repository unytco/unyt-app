import { AppClient } from "@holochain/client";
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/progress-bar/progress-bar.js";
import "@shoelace-style/shoelace/dist/components/spinner/spinner.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/alert/alert.js";
import { css, html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import page from "page";
import { agreementDB, AgreementDraft } from "../../../services/db/agreement-db";
import "./steps/step2";
import "./steps/step1";
import { sharedStyles } from "../../../styles/global-css";
import { customStyles } from "../../../styles/custom-css";
import { getCopy } from "../../../copy/copy";
import { localDateStamp, toUserError } from "../../../utils/formatters";
import { connectionService } from "../../../services";
import { LOCAL_DRAFTS_FOLDER } from "../local-drafts-folder";
import "../../common/wizard-frame";
import { renderSaveNotice } from "../../common/save-notice-alert";
import { exportJson, type SaveNotice } from "../../../utils/save-notice";
import type { WizardNavStep } from "../../common/wizard-step-nav";
import "../../common/wizard-step-nav";

@customElement("agreement-wizard")
export class AgreementWizard extends LitElement {
  @state() private currentStep: number = 1;
  @state() private totalSteps: number = 4;
  @state() private draft: AgreementDraft | null = null;
  @state() private loading: boolean = true;
  @state() private error: string | null = null;
  @state() private creating: boolean = false;
  @state() private toastMessage: [string, string] | false = false;
  @state() private _saveNotice: SaveNotice | null = null;
  @property({ type: Object, attribute: false }) client!: AppClient;

  /**
   * Wizard steps:
   *   1. Select Code Template  (step1.ts)
   *   2. Basic Info            (step2 with section="details")
   *   3. Roles                 (step2 with section="roles")
   *   4. Input Rules           (step2 with section="inputs")
   */
  private readonly steps = [
    { id: 1, label: getCopy("select-code-template") },
    { id: 2, label: getCopy("basic-info") },
    { id: 3, label: getCopy("roles") },
    { id: 4, label: getCopy("input-rules") },
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    this.loadDraft();
  }

  async loadDraft(): Promise<void> {
    try {
      this.loading = true;

      // The wizard always opens on a fresh draft at step 1. If a previous
      // session was abandoned (user closed via the X without "Discard" or
      // publishing), `getCurrentDraft()` will still find that in-progress
      // draft (editing === "true").
      //
      // Two cases:
      //  - If the user actually started working on it (a code template was
      //    picked, or the title was changed away from the placeholder
      //    "Untitled"), finalize it so it is preserved as a recoverable
      //    Local Draft.
      //  - Otherwise, the previous session was a pure open-then-close: drop
      //    the empty placeholder so it does not leak into Local Drafts as
      //    an "Untitled" record with no code template, no roles, etc.
      const existing = await agreementDB.getCurrentDraft();
      if (existing) {
        const trimmedTitle = (existing.title || "").trim();
        const hasTemplate = !!existing.codeTemplate?.id;
        const hasCustomTitle = trimmedTitle !== "" && trimmedTitle !== "Untitled";
        const hasContent = hasTemplate || hasCustomTitle;
        if (hasContent) {
          await agreementDB.finalizeDraft();
        } else {
          await agreementDB.deleteCurrentDraft();
        }
      }

      this.draft = agreementDB.createEmptyDraft();
      this.currentStep = 1;
      await agreementDB.saveDraft(this.draft);
    } catch (error) {
      console.error("Error loading draft:", error);
      this.error = "Failed to load draft";
    } finally {
      this.loading = false;
    }
  }

  async saveDraft(draft: AgreementDraft, finalize = false): Promise<void> {
    try {
      if (this.draft && this.draft.id) {
        draft.id = this.draft.id;
      }

      this.draft = draft;
      await agreementDB.saveDraft(draft);

      if (finalize) {
        await agreementDB.finalizeDraft();
      }

      await this.refreshDraft();
    } catch (error) {
      console.error("Error saving draft:", error);
      this.toastMessage = ["Failed to save draft", ""];
    }
  }

  async refreshDraft(): Promise<void> {
    if (!this.draft || !this.draft.id) return;

    try {
      const updatedDraft = await agreementDB.getCurrentDraft();
      if (updatedDraft) {
        this.draft = updatedDraft;
        this.requestUpdate();
      }
    } catch (error) {
      console.error("Error refreshing draft:", error);
    }
  }

  /** Close modal without deleting draft (backdrop, Escape, X). */
  private closeWizard(): void {
    this.dispatchEvent(new CustomEvent("cancel", { bubbles: true, composed: true }));
  }

  private _onRequestClose(): void {
    this.closeWizard();
  }

  async discardDraft(): Promise<void> {
    try {
      if (await window.confirm(getCopy("discard-confirm"))) {
        // No empty draft replaces it: the next open's loadDraft() makes one, and an empty
        // draft left here would land in Local Drafts as "Untitled".
        await agreementDB.deleteCurrentDraft();
        this.dispatchEvent(new CustomEvent("cancel", { bubbles: true, composed: true }));
      }
    } catch (error) {
      console.error("Error discarding draft:", error);
      this.toastMessage = ["Failed to discard draft", ""];
    }
  }

  async downloadJson(): Promise<void> {
    if (!this.draft) return;
    this._saveNotice = null;
    this._saveNotice = await exportJson(`agreement-design-${localDateStamp()}.json`, this.draft);
  }

  async createAgreement(): Promise<void> {
    if (!this.draft) return;

    try {
      this.creating = true;
      this.dispatchEvent(
        new CustomEvent("save", {
          bubbles: true,
          composed: true,
          detail: { draft: this.draft },
        })
      );

      connectionService.unytStore?.publicAgreements.refresh();
      connectionService.unytStore?.laneAgreements.refresh();
      connectionService.unytStore?.systemAgreements.refresh();
      connectionService.unytStore?.privateAgreements.refresh();

      page(`/dev/${LOCAL_DRAFTS_FOLDER}/agreements/${this.draft.id}`);
    } catch (error) {
      console.error("Error creating agreement:", error);
      this.toastMessage = toUserError(error);
    } finally {
      this.creating = false;
    }
  }

  private async nextStep(): Promise<void> {
    try {
      if (this.currentStep < this.totalSteps && this.draft) {
        await this.refreshDraft();
        this.currentStep++;
        if (this.draft) {
          this.draft.currentStep = this.currentStep;
          await this.saveDraft(this.draft);
        }
      }
    } catch (err) {
      console.error("Failed to advance wizard step:", err);
    }
  }

  private async prevStep(): Promise<void> {
    try {
      if (this.currentStep > 1 && this.draft) {
        await this.refreshDraft();
        this.currentStep--;
        if (this.draft) {
          this.draft.currentStep = this.currentStep;
          await this.saveDraft(this.draft);
        }
      }
    } catch (err) {
      console.error("Failed to go to previous wizard step:", err);
    }
  }

  private _agreementNavSteps(): WizardNavStep[] {
    return this.steps.map(s => ({
      key: String(s.id),
      label: s.label,
      number: s.id,
    }));
  }

  private _isStepReachable(stepId: number): boolean {
    if (stepId <= this.currentStep) return true;
    for (let i = this.currentStep; i < stepId; i++) {
      if (!this.validateStep(i)) return false;
    }
    return true;
  }

  private _agreementNavDisabled(): Record<string, boolean> {
    const m: Record<string, boolean> = {};
    for (const s of this.steps) {
      m[String(s.id)] = !this._isStepReachable(s.id);
    }
    return m;
  }

  private _agreementCompletedKeys(): string[] {
    return this.steps.filter(s => this.currentStep > s.id).map(s => String(s.id));
  }

  private async _onWizardStepSelect(e: CustomEvent<{ key: string }>): Promise<void> {
    await this.goToStep(Number(e.detail.key));
  }

  private async goToStep(stepId: number) {
    try {
      if (stepId < this.currentStep || this.validateCurrentStep()) {
        this.currentStep = stepId;
        if (this.draft) {
          this.draft.currentStep = this.currentStep;
          await this.saveDraft(this.draft);
        }
      }
    } catch (err) {
      console.error("Failed to go to wizard step:", err);
    }
  }

  private validateStep(_stepId: number): boolean {
    return true;
  }

  private validateCurrentStep(): boolean {
    return true;
  }

  private renderContent(): unknown {
    if (this.loading) {
      return html`
        <div class="loading-container">
          <div class="loading-dots">
            <span class="dot">.</span>
            <span class="dot">.</span>
            <span class="dot">.</span>
          </div>
        </div>
      `;
    }

    if (this.error || this.toastMessage) {
      const msg = this.error || (this.toastMessage ? this.toastMessage[0] : "");
      return html`
        <sl-alert
          variant="danger"
          class="error"
          duration="2000"
          open
          closable
          @sl-after-hide="${() => {
            this.error = null;
            this.toastMessage = false;
          }}"
        >
          <sl-icon slot="icon" library="material" name="error"></sl-icon>
          ${msg}
        </sl-alert>
      `;
    }

    if (!this.draft) {
      return html`<div class="error">No draft available</div>`;
    }

    switch (this.currentStep) {
      case 1:
        return html`
          <agreement-wizard-one
            .client=${this.client}
            .draft=${this.draft}
            @save-draft=${async (e: CustomEvent) => {
              try {
                await this.saveDraft(e.detail);
              } catch (err) {
                console.error("Failed to save draft:", err);
              }
            }}
            @next-step=${() => this.nextStep()}
          ></agreement-wizard-one>
        `;
      case 2:
      case 3:
      case 4: {
        const sectionByStep: Record<number, "details" | "roles" | "inputs"> = {
          2: "details",
          3: "roles",
          4: "inputs",
        };
        return html`
          <agreement-wizard-two
            .client=${this.client}
            .draft=${this.draft}
            .section=${sectionByStep[this.currentStep]}
            @save-draft=${(e: CustomEvent) => this.saveDraft(e.detail)}
            @prev-step=${() => this.prevStep()}
            @finalize-draft=${async (e: CustomEvent) => {
              try {
                await this.saveDraft(e.detail, true);
                this.createAgreement();
              } catch (err) {
                console.error("Failed to finalize draft:", err);
              }
            }}
          ></agreement-wizard-two>
        `;
      }
      default:
        return html`<div class="error">Invalid step</div>`;
    }
  }

  override render() {
    return html`
      <wizard-frame overlay="dialog" scrollPadded @request-close=${this._onRequestClose}>
        <div slot="header" class="header-row">
          <h2>${getCopy("create-agreement")}</h2>
          <div class="actions">
            <sl-button variant="neutral" @click=${this.discardDraft} size="small">
              <sl-icon library="material" name="delete" slot="prefix"></sl-icon>
              ${getCopy("discard-start-over")}
            </sl-button>
            <sl-button variant="neutral" @click=${this.downloadJson} size="small">
              <sl-icon library="material" name="download" slot="prefix"></sl-icon>
              ${getCopy("save-draft")}
            </sl-button>
            <sl-button variant="text" @click=${this.closeWizard} class="close-button">
              <sl-icon library="material" name="close" slot="prefix"></sl-icon>
            </sl-button>
          </div>
        </div>
        <wizard-step-nav
          slot="step-nav"
          .steps=${this._agreementNavSteps()}
          .activeKey=${String(this.currentStep)}
          .completedKeys=${this._agreementCompletedKeys()}
          .interactive=${true}
          .disabledByKey=${this._agreementNavDisabled()}
          @step-select=${this._onWizardStepSelect}
        ></wizard-step-nav>
        ${renderSaveNotice(this._saveNotice, () => (this._saveNotice = null))}
        ${this.renderContent()}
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
                  <sl-button
                    variant="primary"
                    @click=${this.createAgreement}
                    ?disabled=${this.creating}
                    ?loading=${this.creating}
                  >
                    ${getCopy("create-agreement")}
                  </sl-button>
                `}
          </div>
        </div>
      </wizard-frame>
    `;
  }

  static override styles = [
    sharedStyles,
    customStyles,
    css`
      :host {
        display: contents;
      }

      /* Slotted header row: title on the left, action buttons on the right.
         The wizard-frame's wizard-header already sets flex + space-between, but
         since slot content is treated as a single flex item, we have to make
         this wrapper itself flex with space-between to actually separate the
         title from the action cluster. */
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

      .loading-container {
        display: flex;
        justify-content: center;
        align-items: center;
        min-height: 200px;
      }
    `,
  ];
}
