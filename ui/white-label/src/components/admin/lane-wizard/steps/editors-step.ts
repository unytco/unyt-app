import { LitElement, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { LaneDraft } from "../../../../services/db/lane-db";
import { getCopy } from "../../../../copy/copy";
import { customStyles } from "../../../../styles/custom-css";
import { sharedStyles } from "../../../../styles/global-css";
import { KeyboardSubmitController } from "../../../../utils/keyboard-submit-controller";

import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "../../../dropdowns/select-contact";
import "../../../contacts/contact-label";
import "../../../error-message";
import { laneAgentStepSectionStyles } from "./lane-agent-step.styles";

@customElement("lane-wizard-editors")
export class LaneWizardEditors extends LitElement {
  @property({ type: Object }) draft!: LaneDraft;
  @state() private toastMessage: [string, string] | null = null;
  @state() private resetPicker = "";

  private _keyboard = new KeyboardSubmitController(this, {
    isActive: () => true,
    onSubmit: () => this.handleSubmit(),
  });

  private handleSubmit(): void {
    if (this.draft.laneEditors.length === 0) {
      this.toastMessage = [getCopy("please-select-editor"), "Please add at least one editor."];
      return;
    }
    this.dispatchEvent(new CustomEvent("next-step"));
  }

  private async addLaneEditor(pubkey: string | null | undefined): Promise<void> {
    const key = typeof pubkey === "string" ? pubkey.trim() : "";
    if (!key) {
      return;
    }

    if (this.draft.laneEditors.includes(key)) {
      return;
    }

    const updatedDraft = {
      ...this.draft,
      laneEditors: [...this.draft.laneEditors, key],
    };

    this.resetPicker = "reset";
    await new Promise(resolve => setTimeout(resolve, 0));
    this.resetPicker = "";

    this.dispatchEvent(new CustomEvent("save-draft", { detail: updatedDraft }));
  }

  private removeLaneEditor(index: number): void {
    if (this.draft.laneEditors.length <= 1) return;
    const updatedEditors = [...this.draft.laneEditors];
    updatedEditors.splice(index, 1);
    this.dispatchEvent(
      new CustomEvent("save-draft", {
        detail: { ...this.draft, laneEditors: updatedEditors },
      })
    );
  }

  override render() {
    return html`
      <div class="lane-agent-step step-content">
        ${this.toastMessage
          ? html`<error-message
              .toastMessage=${this.toastMessage}
              @error-dismissed=${() => {
                this.toastMessage = null;
              }}
            ></error-message>`
          : ""}
        <div class="section">
          <div class="section-header">
            <h3>${getCopy("editors-required")}</h3>
            <div class="add-agent-container">
              <select-contact
                id="new-editor-input"
                placeholder="${getCopy("enter-agent-public-key")}"
                theme="dark"
                .selectedPubkey=${this.resetPicker}
                @contact-selected=${(e: CustomEvent) =>
                  this.addLaneEditor(e.detail?.pubkey as string | undefined)}
              ></select-contact>
            </div>
          </div>
          <p class="description-text">${getCopy("editors-description")}</p>
          <div class="agent-list">
            ${this.draft.laneEditors.length === 0
              ? html`
                  <div class="empty-state">
                    <p>${getCopy("no-lane-editors")}</p>
                  </div>
                `
              : html`
                  <div class="agents-grid">
                    ${this.draft.laneEditors.map(
                      (editor, index) => html`
                        <div class="agent-card">
                          <contact-label theme="dark" pubkey=${editor}></contact-label>
                          <sl-button
                            variant="danger"
                            size="small"
                            ?disabled=${this.draft.laneEditors.length <= 1}
                            @click=${() => this.removeLaneEditor(index)}
                          >
                            <sl-icon library="material" name="trash"></sl-icon>
                          </sl-button>
                        </div>
                      `
                    )}
                  </div>
                `}
          </div>
        </div>
      </div>
    `;
  }

  static override styles = [sharedStyles, laneAgentStepSectionStyles, customStyles];
}
