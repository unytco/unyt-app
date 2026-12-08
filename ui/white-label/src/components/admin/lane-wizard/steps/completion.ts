import { LitElement, css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { LaneDraft, laneDB } from "../../../../services/db/lane-db";
import { getCopy } from "../../../../copy/copy";
import { sharedStyles } from "../../../../styles/global-css";
import { customStyles } from "../../../../styles/custom-css";
import "../../../contacts/contact-label";

@customElement("completion-step")
export class CompletionStep extends LitElement {
  @property({ type: Object }) draft!: LaneDraft;
  @state() private formattedJson: string = "";

  override connectedCallback() {
    super.connectedCallback();

    // Ensure theme color is set
    if (this.draft && !this.draft.themeColor) {
      console.warn("Theme color missing in completion step, adding default");
      this.draft.themeColor = "#084fa2";
      this.dispatchEvent(
        new CustomEvent("save-draft", {
          detail: this.draft,
        })
      );
    }

    this.updateFormattedJson();

    // Debug log to see what's in the draft
    console.log("CompletionStep received draft:", this.draft);
  }

  override updated(changedProps: Map<string, any>) {
    if (changedProps.has("draft")) {
      // Ensure theme color is set
      if (this.draft && !this.draft.themeColor) {
        console.warn("Theme color missing in updated draft, adding default");
        this.draft.themeColor = "#084fa2";
        this.dispatchEvent(
          new CustomEvent("save-draft", {
            detail: this.draft,
          })
        );
      }

      this.updateFormattedJson();

      console.log("Draft updated in completion step:", this.draft);
    }
  }

  private updateFormattedJson() {
    if (!this.draft) return;

    const jsonData = {
      // Show the Lane object that will be sent to Holochain
      lanePayload: laneDB.convertDraftToLane(this.draft),
      // Also show the draft data for completeness
      draftData: this.draft,
    };

    this.formattedJson = JSON.stringify(jsonData, null, 2);
  }

  private validateLane(): { valid: boolean; issues: string[] } {
    const issues: string[] = [];

    // Check required fields
    if (!this.draft.name) issues.push(getCopy("servicenetwork-name-required"));
    if (!this.draft.shortCode) issues.push(getCopy("short-code-required"));
    if (!this.draft.description) issues.push(getCopy("description-required"));
    if (!this.draft.themeColor) issues.push(getCopy("theme-color-required-msg"));

    // Check for at least one service unit
    if (this.draft.serviceUnits.length === 0) issues.push(getCopy("service-unit-required"));

    // Check bridging agent
    if (this.draft.bridgingAgent?.pubKey == "placeholder-key")
      issues.push(getCopy("sales-agent-required"));

    return {
      valid: issues.length === 0,
      issues,
    };
  }

  override render() {
    const validation = this.validateLane();

    return html`
      <div class="completion-step step-content">
        <h3>${getCopy("review-and-finalize")}</h3>

        <p class="description">${getCopy("review-description")}</p>

        ${!validation.valid
          ? html`
              <sl-alert variant="warning" open closable>
                <sl-icon slot="icon" name="exclamation-triangle"></sl-icon>
                <strong>${getCopy("issues-with-servicenetwork")}</strong>
                <ul class="validation-issues">
                  ${validation.issues.map(issue => html`<li>${issue}</li>`)}
                </ul>
              </sl-alert>
            `
          : ""}

        <div class="lane-summary">
          <div class="summary-section">
            <h4>${getCopy("basic-information")}</h4>
            <dl class="summary-list">
              <dt>${getCopy("name")}:</dt>
              <dd>${this.draft.name || "—"}</dd>

              <dt>${getCopy("short-code")}:</dt>
              <dd>${this.draft.shortCode || "—"}</dd>

              <dt>${getCopy("web-address")}:</dt>
              <dd>${this.draft.webAddress || "—"}</dd>

              <dt>${getCopy("theme-color")}:</dt>
              <dd>
                <span
                  class="color-preview"
                  style="background-color: ${this.draft.themeColor};"
                  title="${this.draft.themeColor}"
                ></span>
                <code>${this.draft.themeColor}</code>
              </dd>
            </dl>
          </div>

          <div class="summary-section">
            <h4>${getCopy("service-units")} (${this.draft.serviceUnits.length})</h4>
            ${this.draft.serviceUnits.length === 0
              ? html`<p class="empty-message">${getCopy("no-service-units")}</p>`
              : html`
                  <ul class="unit-list">
                    ${this.draft.serviceUnits.map(
                      unit => html` <li><strong>${unit.shortCode}</strong> (${unit.name})</li> `
                    )}
                  </ul>
                `}
          </div>

          <div class="summary-section">
            <h4>${getCopy("agents")}</h4>
            <dl class="summary-list">
              <dt>${getCopy("bridging-agent")}:</dt>
              <!-- <dd>${this.draft.bridgingAgent?.pubKey || "—"}</dd> -->
              <dd>
                <contact-label
                  theme="dark"
                  pubkey=${this.draft.bridgingAgent?.pubKey || ""}
                ></contact-label>
              </dd>

              <dt>${getCopy("service-infrastructure-account")}:</dt>
              <dd>
                <contact-label
                  theme="dark"
                  pubkey=${this.draft.serviceInfrastructureAccount?.pubKey || ""}
                ></contact-label>
              </dd>

              <dt>${getCopy("operations-accounts")}:</dt>
              <dd>
                ${this.draft.opsAccounts.length === 0
                  ? html`<span class="empty-message">${getCopy("none")}</span>`
                  : html`
                      <ul class="agent-list">
                        ${this.draft.opsAccounts.map(
                          account => html`
                            <li>
                              <contact-label
                                theme="dark"
                                pubkey=${account.pubKey || ""}
                              ></contact-label>
                            </li>
                          `
                        )}
                      </ul>
                    `}
              </dd>

              <dt>${getCopy("lane-editors")}:</dt>
              <dd>
                ${this.draft.laneEditors.length === 0
                  ? html`<span class="empty-message">${getCopy("none")}</span>`
                  : html`
                      <ul class="agent-list">
                        ${this.draft.laneEditors.map(
                          editor => html`
                            <li>
                              <contact-label theme="dark" pubkey=${editor || ""}></contact-label>
                            </li>
                          `
                        )}
                      </ul>
                    `}
              </dd>
            </dl>
          </div>
        </div>

        <!-- <h4>JSON Payload Preview</h4>
        <div class="section">
          <div class="json-preview">
            <sl-textarea
              readonly
              resize="auto"
              rows="15"
              .value=${this.formattedJson}
              filled
            ></sl-textarea>
          </div>
          <div class="helper-text">
            This is the JSON payload that will be sent to create the Lane.
          </div>
        </div> -->
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    css`
      .completion-step {
        display: flex;
        flex-direction: column;
        gap: 2rem;
      }

      .completion-step.step-content {
        flex: 1;
        min-height: 100%;
      }

      h3 {
        margin: 0 0 var(--sl-spacing-large) 0;
        font-size: 20px;
        font-weight: 600;
        color: var(--sl-color-neutral-0);
      }

      .description {
        margin: -0.75rem 0 0 0;
        color: var(--sl-color-neutral-400);
        font-size: 14px;
        line-height: 1.5;
      }

      .lane-summary {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(350px, 1fr));
        gap: 1.5rem;
      }

      .summary-section {
        background: var(--sl-color-neutral-700);
        border-radius: var(--sl-border-radius-medium);
        padding: 1.5rem;
        border: 1px solid var(--sl-color-neutral-600);
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }

      .summary-section h4 {
        margin: 0;
        font-size: 16px;
        font-weight: 500;
        color: var(--sl-color-neutral-200);
        border-bottom: 1px solid var(--sl-color-neutral-600);
        padding-bottom: 0.75rem;
      }

      .summary-list {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 0.75rem 1.5rem;
        margin: 0;
      }

      .summary-list dt {
        font-weight: 600;
        font-size: 14px;
        color: var(--sl-color-neutral-300);
      }

      .summary-list dd {
        margin: 0;
        font-size: 14px;
        color: var(--sl-color-neutral-0);
      }

      .unit-list,
      .agent-list {
        margin: 0;
        padding: 0;
        list-style: none;
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }

      .unit-list li {
        font-size: 14px;
        padding: 0.5rem;
        background: var(--sl-color-neutral-700);
        border-radius: 4px;
        border: 1px solid var(--sl-color-neutral-600);
      }

      .color-preview {
        display: inline-block;
        width: 1rem;
        height: 1rem;
        border-radius: 2px;
        margin-right: 0.5rem;
        vertical-align: middle;
        border: 1px solid var(--sl-color-neutral-500);
      }

      .empty-message {
        color: var(--sl-color-neutral-500);
        font-style: italic;
        font-size: 14px;
      }

      sl-alert {
        margin-bottom: 1rem;
        border-radius: var(--sl-border-radius-medium);
      }

      sl-alert[variant="warning"]::part(base) {
        background-color: var(--sl-color-warning-100);
        border-top: 3px solid var(--sl-color-warning-600);
      }

      sl-alert[variant="success"]::part(base) {
        background-color: var(--sl-color-success-100);
        border-top: 3px solid var(--sl-color-success-600);
      }

      sl-alert[variant="error"]::part(base) {
        background-color: var(--sl-color-danger-100);
        border-top: 3px solid var(--sl-color-danger-600);
      }

      .validation-issues {
        margin: 0.5rem 0 0 1.5rem;
        padding: 0;
        font-size: 14px;
      }
    `,
    customStyles,
  ];
}
