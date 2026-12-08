import { LitElement, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { LaneDraft } from "../../../../services/db/lane-db";
import { getCopy } from "../../../../copy/copy";
import { customStyles } from "../../../../styles/custom-css";
import { sharedStyles } from "../../../../styles/global-css";
import { KeyboardSubmitController } from "../../../../utils/keyboard-submit-controller";

import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "../../../dropdowns/select-contact";
import "../../../error-message";
import { laneAgentStepSectionStyles } from "./lane-agent-step.styles";

@customElement("lane-wizard-special-agents")
export class LaneWizardSpecialAgents extends LitElement {
  @property({ type: Object }) draft!: LaneDraft;
  @state() private toastMessage: [string, string] | null = null;

  private _keyboard = new KeyboardSubmitController(this, {
    isActive: () => true,
    onSubmit: () => this.handleSubmit(),
  });

  private handleSubmit(): void {
    if (!this.draft.bridgingAgent?.pubKey) {
      this.toastMessage = [
        getCopy("please-select-bridging-agent"),
        "Please select a Bridging Agent.",
      ];
      return;
    }
    if (!this.draft.serviceInfrastructureAccount?.pubKey) {
      this.toastMessage = [
        getCopy("please-select-service-infrastructure"),
        "Please select a Service Infrastructure Account.",
      ];
      return;
    }
    this.dispatchEvent(new CustomEvent("next-step"));
  }

  private handleBridgingAgentChange(pubkey: string | null | undefined): void {
    const key = pubkey && typeof pubkey === "string" ? pubkey.trim() : "";
    const updatedDraft = {
      ...this.draft,
      bridgingAgent: key ? { pubKey: key, addressBookData: {} } : undefined,
    };
    this.dispatchEvent(new CustomEvent("save-draft", { detail: updatedDraft }));
  }

  private handleServiceInfrastructureChange(pubkey: string | null | undefined): void {
    const key = pubkey && typeof pubkey === "string" ? pubkey.trim() : "";
    const updatedDraft = {
      ...this.draft,
      serviceInfrastructureAccount: key ? { pubKey: key, addressBookData: {} } : undefined,
    };
    this.dispatchEvent(new CustomEvent("save-draft", { detail: updatedDraft }));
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
            <h3>${getCopy("special-agents")}</h3>
          </div>
          <div class="form-section">
            <div class="form-group required-field">
              <label for="bridging-agent">${getCopy("bridging-agent")}</label>
              <select-contact
                id="bridging-agent"
                theme="dark"
                .selectedPubkey=${this.draft.bridgingAgent?.pubKey || ""}
                @contact-selected=${(e: CustomEvent) =>
                  this.handleBridgingAgentChange(e.detail?.pubkey as string | undefined)}
              ></select-contact>
            </div>
            <div class="form-group required-field">
              <label for="service-infrastructure"
                >${getCopy("service-infrastructure-account")}</label
              >
              <select-contact
                id="service-infrastructure"
                theme="dark"
                .selectedPubkey=${this.draft.serviceInfrastructureAccount?.pubKey || ""}
                @contact-selected=${(e: CustomEvent) =>
                  this.handleServiceInfrastructureChange(e.detail?.pubkey as string | undefined)}
              ></select-contact>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  static override styles = [sharedStyles, laneAgentStepSectionStyles, customStyles];
}
