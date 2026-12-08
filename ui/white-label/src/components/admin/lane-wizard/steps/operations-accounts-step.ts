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
import { laneAgentStepSectionStyles } from "./lane-agent-step.styles";

@customElement("lane-wizard-operations-accounts")
export class LaneWizardOperationsAccounts extends LitElement {
  @property({ type: Object }) draft!: LaneDraft;
  @state() private resetPicker = "";

  private _keyboard = new KeyboardSubmitController(this, {
    isActive: () => true,
    onSubmit: () => this.handleSubmit(),
  });

  private handleSubmit(): void {
    this.dispatchEvent(new CustomEvent("next-step"));
  }

  private async addOpsAccount(pubkey: string | null | undefined): Promise<void> {
    const key = typeof pubkey === "string" ? pubkey.trim() : "";
    if (!key) {
      return;
    }

    if (this.draft.opsAccounts.some(account => account.pubKey === key)) {
      return;
    }

    const updatedDraft = {
      ...this.draft,
      opsAccounts: [...this.draft.opsAccounts, { pubKey: key, addressBookData: {} }],
    };

    this.resetPicker = "reset";
    await new Promise(resolve => setTimeout(resolve, 0));
    this.resetPicker = "";

    this.dispatchEvent(new CustomEvent("save-draft", { detail: updatedDraft }));
  }

  private removeOpsAccount(index: number): void {
    const updatedAccounts = [...this.draft.opsAccounts];
    updatedAccounts.splice(index, 1);
    this.dispatchEvent(
      new CustomEvent("save-draft", {
        detail: { ...this.draft, opsAccounts: updatedAccounts },
      })
    );
  }

  override render() {
    return html`
      <div class="lane-agent-step step-content">
        <div class="section">
          <div class="section-header">
            <h3>${getCopy("operations-accounts")}</h3>
            <div class="add-agent-container">
              <select-contact
                id="new-ops-account"
                placeholder="${getCopy("enter-agent-public-key")}"
                theme="dark"
                .selectedPubkey=${this.resetPicker}
                @contact-selected=${(e: CustomEvent) =>
                  this.addOpsAccount(e.detail?.pubkey as string | undefined)}
              ></select-contact>
            </div>
          </div>
          <div class="agent-list">
            ${this.draft.opsAccounts.length === 0
              ? html`
                  <div class="empty-state">
                    <p>${getCopy("no-operations-accounts")}</p>
                  </div>
                `
              : html`
                  <div class="agents-grid">
                    ${this.draft.opsAccounts.map(
                      (account, index) => html`
                        <div class="agent-card">
                          <contact-label theme="dark" pubkey=${account.pubKey}></contact-label>
                          <sl-button
                            variant="danger"
                            size="small"
                            @click=${() => this.removeOpsAccount(index)}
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
