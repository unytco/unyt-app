import { AppClient } from "@holochain/client";
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/progress-bar/progress-bar.js";
import "@shoelace-style/shoelace/dist/components/spinner/spinner.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import { css, html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { laneService, connectionService } from "../../../services";
import { laneDB, LaneDraft } from "../../../services/db/lane-db";
import { sharedStyles } from "../../../styles/global-css";
import { customStyles } from "../../../styles/custom-css";
import "../../common/wizard-frame";
import { renderSaveNotice } from "../../common/save-notice-alert";
import { exportJson, type SaveNotice } from "../../../utils/save-notice";
import type { WizardNavStep } from "../../common/wizard-step-nav";
import "../../common/wizard-step-nav";
import { localDateStamp, toUserError } from "../../../utils/formatters";
import { getCopy } from "../../../copy/copy";
import { isWebAddressValid } from "../../../utils/validation";
import "./steps/basic-details";
import "./steps/completion";
import "./steps/editors-step";
import "./steps/operations-accounts-step";
import "./steps/special-agents-step";
import "./steps/unit-definitions";

@customElement("lane-wizard")
export class LaneWizard extends LitElement {
  @state() private currentStep: number = 1;
  @state() private totalSteps: number = 6;
  @state() private draft: LaneDraft | null = null;
  @state() private loading: boolean = true;
  @state() private creating: boolean = false;
  @state() private toastMessage: [string, string] | false = false;
  @property({ type: Object, attribute: false }) client!: AppClient;
  @state() private _saveNotice: SaveNotice | null = null;

  private readonly steps = [
    { id: 1, label: getCopy("basic-details") },
    { id: 2, label: getCopy("unit-definitions") },
    { id: 3, label: getCopy("special-agents") },
    { id: 4, label: getCopy("operations-accounts") },
    { id: 5, label: getCopy("lane-wizard-step-editors") },
    { id: 6, label: getCopy("completion") },
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    this.loadDraft();
  }

  async loadDraft(): Promise<void> {
    try {
      this.loading = true;
      const draft = await laneDB.getCurrentDraft();

      if (draft) {
        // Ensure theme color has a default value if not set
        if (!draft.themeColor) {
          draft.themeColor = "#084fa2";
          await laneDB.saveDraft(draft);
        }

        this.draft = draft;
        this.currentStep = draft.currentStep;
      } else {
        // Create a new draft if none exists
        this.draft = laneDB.createEmptyDraft();
        await laneDB.saveDraft(this.draft);
      }
    } catch (error) {
      this.toastMessage = toUserError(error);
    } finally {
      this.loading = false;
    }
  }

  async saveDraft(draft: LaneDraft): Promise<void> {
    try {
      // Ensure we get a fresh copy for saving
      if (this.draft && this.draft.id) {
        draft.id = this.draft.id;
      }

      // Ensure themeColor is properly set
      if (!draft.themeColor && this.draft?.themeColor) {
        draft.themeColor = this.draft.themeColor;
      } else if (!draft.themeColor) {
        draft.themeColor = "#084fa2"; // Use default if no theme color exists
      }

      this.draft = draft;
      await laneDB.saveDraft(draft);

      // After saving, reload from database to ensure consistency
      await this.refreshDraft();
    } catch (error) {
      this.toastMessage = toUserError(error);
    }
  }

  async refreshDraft(): Promise<void> {
    if (!this.draft || !this.draft.id) return;

    try {
      const updatedDraft = await laneDB.getCurrentDraft();
      if (updatedDraft) {
        // Ensure theme color is preserved
        if (!updatedDraft.themeColor && this.draft?.themeColor) {
          updatedDraft.themeColor = this.draft.themeColor;
          await laneDB.saveDraft(updatedDraft);
        }

        this.draft = updatedDraft;
        this.requestUpdate();
      }
    } catch (error) {
      console.error("Error refreshing draft:", error);
    }
  }

  /** Dismiss wizard without deleting draft (matches global-init-wizard backdrop / close). */
  private closeWizard(): void {
    this.dispatchEvent(new CustomEvent("cancel", { bubbles: true, composed: true }));
  }

  private _isStepReachable(stepId: number): boolean {
    let isReachable = stepId <= this.currentStep;
    if (!isReachable) {
      let canReach = true;
      for (let i = this.currentStep; i < stepId; i++) {
        if (!this._isStepValid(i)) {
          canReach = false;
          break;
        }
      }
      isReachable = canReach;
    }
    return isReachable;
  }

  private _laneNavSteps(): WizardNavStep[] {
    return this.steps.map(s => ({
      key: String(s.id),
      label: s.label,
      number: s.id,
    }));
  }

  private _laneNavDisabled(): Record<string, boolean> {
    const m: Record<string, boolean> = {};
    for (const s of this.steps) {
      m[String(s.id)] = !this._isStepReachable(s.id);
    }
    return m;
  }

  private _laneCompletedKeys(): string[] {
    return this.steps.filter(s => this.currentStep > s.id).map(s => String(s.id));
  }

  private async _onWizardStepSelect(e: CustomEvent<{ key: string }>): Promise<void> {
    await this.goToStep(Number(e.detail.key));
  }

  async discardDraft(): Promise<void> {
    try {
      if (await window.confirm(getCopy("discard-confirm"))) {
        await laneDB.deleteDraft();
        this.draft = laneDB.createEmptyDraft();
        this.currentStep = 1;
        await laneDB.saveDraft(this.draft);
        this.dispatchEvent(new CustomEvent("cancel", { bubbles: true, composed: true }));
      }
    } catch (error) {
      console.error("Error discarding draft:", error);
      this.toastMessage = ["Error", "Failed to discard draft"];
    }
  }

  async downloadJson(): Promise<void> {
    if (!this.draft) return;
    this._saveNotice = null;
    this._saveNotice = await exportJson(`lane-design-${localDateStamp()}.json`, this.draft);
  }

  async createLane(): Promise<void> {
    if (!this.draft) return;

    try {
      this.creating = true;
      console.log("Creating Lane with draft:", this.draft);

      let lane = laneDB.convertDraftToLane(this.draft);
      console.log("Creating lane with data:", lane);
      const result = await laneService.initializeLane(lane);

      // Display success
      // TODO: Replace with a toast.
      // alert(`Lane initialised successfully: ${result}`);

      // Clear the draft and reset
      await laneDB.deleteDraft();

      // Refresh lanes and global units signals
      await Promise.all([
        connectionService.unytStore?.lanes.refresh(),
        connectionService.unytStore?.globalUnits.refresh(),
      ]);

      // Emit completed event so parent can hide the wizard and refresh
      this.dispatchEvent(new CustomEvent("completed", { bubbles: true, composed: true }));
      // page('/admin');
    } catch (error) {
      console.error("Error creating Lane:", error);
      this.toastMessage = toUserError(error);
    } finally {
      this.creating = false;
    }
  }

  private async nextStep(): Promise<void> {
    if (this.currentStep < this.totalSteps && this.draft) {
      // First make sure we've rave the latest changes
      try {
        await this.refreshDraft();
        // Then update the step
        this.currentStep++;
        if (this.draft) {
          this.draft.currentStep = this.currentStep;
          await this.saveDraft(this.draft);
        }
      } catch (err) {
        console.error("Failed to advance wizard step:", err);
      }
    }
  }

  private async prevStep(): Promise<void> {
    if (this.currentStep > 1 && this.draft) {
      // First make sure we've rave the latest changes
      try {
        await this.refreshDraft();
        // Then update the step
        this.currentStep--;
        if (this.draft) {
          this.draft.currentStep = this.currentStep;
          await this.saveDraft(this.draft);
        }
      } catch (err) {
        console.error("Failed to go back wizard step:", err);
      }
    }
  }

  private async goToStep(stepId: number) {
    let canGo = false;
    if (stepId <= this.currentStep) {
      canGo = true;
    } else {
      // Going forward: check if all steps between current and target are valid
      canGo = true;
      for (let i = this.currentStep; i < stepId; i++) {
        if (!this._isStepValid(i)) {
          canGo = false;
          break;
        }
      }
    }

    if (canGo) {
      this.currentStep = stepId;
      if (this.draft) {
        this.draft.currentStep = this.currentStep;
        try {
          await this.saveDraft(this.draft);
        } catch (err) {
          console.error("Failed to save draft on step change:", err);
        }
      }
    }
  }

  private validateCurrentStep(): boolean {
    return this._isStepValid(this.currentStep);
  }

  private _isStepValid(step: number): boolean {
    if (!this.draft) return false;

    switch (step) {
      case 1:
        return !!(
          this.draft.name &&
          this.draft.shortCode &&
          this.draft.description &&
          isWebAddressValid(this.draft.webAddress)
        );
      case 2:
        return this.draft.serviceUnits.length > 0;
      case 3:
        return !!(
          this.draft.bridgingAgent?.pubKey &&
          this.draft.bridgingAgent.pubKey !== "placeholder-key" &&
          this.draft.serviceInfrastructureAccount?.pubKey
        );
      case 4:
        return true;
      case 5:
        return this.draft.laneEditors.length > 0;
      case 6:
        return (
          this._isStepValid(1) &&
          this._isStepValid(2) &&
          this._isStepValid(3) &&
          this._isStepValid(5)
        );
      default:
        return true;
    }
  }

  private _isDraftValid(): boolean {
    return this._isStepValid(6);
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

    if (!this.draft) {
      return html`<div class="error">${getCopy("no-draft-available")}</div>`;
    }

    switch (this.currentStep) {
      case 1:
        return html`
          <basic-details
            .draft=${this.draft}
            @save-draft=${(e: CustomEvent) => this.saveDraft(e.detail)}
            @next-step=${() => this.nextStep()}
          ></basic-details>
        `;
      case 2:
        return html`
          <lane-wizard-unit-definitions
            .draft=${this.draft}
            @save-draft=${(e: CustomEvent) => this.saveDraft(e.detail)}
            @next-step=${() => this.nextStep()}
          ></lane-wizard-unit-definitions>
        `;
      case 3:
        return html`
          <lane-wizard-special-agents
            .draft=${this.draft}
            @save-draft=${(e: CustomEvent) => this.saveDraft(e.detail)}
            @next-step=${() => this.nextStep()}
          ></lane-wizard-special-agents>
        `;
      case 4:
        return html`
          <lane-wizard-operations-accounts
            .draft=${this.draft}
            @save-draft=${(e: CustomEvent) => this.saveDraft(e.detail)}
            @next-step=${() => this.nextStep()}
          ></lane-wizard-operations-accounts>
        `;
      case 5:
        return html`
          <lane-wizard-editors
            .draft=${this.draft}
            @save-draft=${(e: CustomEvent) => this.saveDraft(e.detail)}
            @next-step=${() => this.nextStep()}
          ></lane-wizard-editors>
        `;
      case 6:
        return html`
          ${this.toastMessage
            ? html`<error-message
                .toastMessage=${this.toastMessage}
                @error-dismissed=${() => {
                  this.toastMessage = false;
                }}
              ></error-message>`
            : ""}
          <completion-step
            .draft=${this.draft}
            @save-draft=${(e: CustomEvent) => this.saveDraft(e.detail)}
          ></completion-step>
        `;
      default:
        return html`<div class="error">${getCopy("invalid-step")}</div>`;
    }
  }

  override render() {
    return html`
      <wizard-frame overlay="dialog" scrollPadded @request-close=${() => this.closeWizard()}>
        <div slot="header">
          <h2>${getCopy("design-new-lane")}</h2>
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
          .steps=${this._laneNavSteps()}
          .activeKey=${String(this.currentStep)}
          .completedKeys=${this._laneCompletedKeys()}
          .interactive=${true}
          .disabledByKey=${this._laneNavDisabled()}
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
                  <sl-button
                    variant="primary"
                    @click=${this.nextStep}
                    ?disabled=${!this._isStepValid(this.currentStep)}
                  >
                    ${getCopy("next")}
                    <sl-icon library="material" name="arrow_forward" slot="suffix"></sl-icon>
                  </sl-button>
                `
              : html`
                  <sl-button
                    variant="primary"
                    @click=${this.createLane}
                    ?disabled=${this.creating || !this._isDraftValid()}
                    ?loading=${this.creating}
                  >
                    ${getCopy("create-lane")}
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
    `,
  ];
}
