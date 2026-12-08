import { LitElement, css, html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { sharedStyles } from "../../../styles/global-css";
import { automationAgreementService } from "../../../services/automation/automation-agreement-service";
import { loadHotBridgeTemplate } from "../../../services/automation/hot-bridge-agreement-data";
import holoHostingConfig from "../../../utils/config/lanes/holo-hosting.json";
import type { LaneConfig } from "../../../types/lane";

export interface HotLaneSetupCompleteDetail {
  agentKey: string;
  agreementId: string;
  codeTemplateId: string;
}

@customElement("bridge-setup-card")
export class BridgeSetupCard extends LitElement {
  @state() private agentKey = "";
  @state() private loading = false;
  @state() private status: "idle" | "success" | "error" = "idle";
  @state() private statusMessage = "";
  @state() private createdAgreementId = "";

  private handleAgentKeyInput(e: Event) {
    const input = e.target as HTMLInputElement;
    this.agentKey = input.value.trim();
  }

  private async handleCreate() {
    if (!this.agentKey) return;

    this.loading = true;
    this.status = "idle";
    this.statusMessage = "";
    this.createdAgreementId = "";

    try {
      // Loaded lazily (not at module import) so importing this card never throws
      // when the agreement library isn't resolvable — the template is only needed
      // when the user submits, and a genuine load failure is caught below.
      const hotBridgeTemplate = loadHotBridgeTemplate();
      const result = await automationAgreementService.setupLaneWithNewBridge(
        hotBridgeTemplate,
        holoHostingConfig as LaneConfig,
        this.agentKey
      );

      this.createdAgreementId = result.agreementId;
      this.status = "success";
      this.statusMessage = "HOT bridge agreement created and Holo Hosting lane initialized.";

      this.dispatchEvent(
        new CustomEvent<HotLaneSetupCompleteDetail>("hot-lane-setup-complete", {
          bubbles: true,
          composed: true,
          detail: {
            agentKey: this.agentKey,
            agreementId: result.agreementId,
            codeTemplateId: result.codeTemplateId,
          },
        })
      );
    } catch (e: any) {
      console.error("[BridgeSetupCard] Error:", e);
      this.status = "error";
      this.statusMessage = e.message || "Failed to create HOT bridge and lane.";
    } finally {
      this.loading = false;
    }
  }

  static override styles = [
    sharedStyles,
    css`
      :host {
        display: block;
      }

      .card {
        background-color: var(--sl-color-neutral-700);
        border: 1px solid var(--sl-color-neutral-600);
        border-radius: var(--sl-border-radius-medium);
        padding: var(--sl-spacing-large);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
      }

      .card-header {
        margin-bottom: var(--sl-spacing-medium);
      }

      .card-header h3 {
        margin: 0 0 var(--sl-spacing-x-small) 0;
        font-size: 20px;
        font-weight: 600;
        color: var(--sl-color-neutral-0);
      }

      .card-header p {
        margin: 0;
        color: var(--sl-color-neutral-300);
        font-size: 14px;
        line-height: 1.5;
      }

      .lane-info {
        background-color: var(--sl-color-neutral-800);
        border: 1px solid var(--sl-color-neutral-600);
        border-radius: var(--sl-border-radius-medium);
        padding: var(--sl-spacing-medium);
        margin-bottom: var(--sl-spacing-medium);
      }

      .lane-info h4 {
        margin: 0 0 var(--sl-spacing-x-small) 0;
        font-size: 14px;
        font-weight: 600;
        color: var(--sl-color-neutral-200);
      }

      .lane-info-row {
        display: flex;
        gap: 8px;
        font-size: 13px;
        color: var(--sl-color-neutral-300);
        margin-top: 4px;
      }

      .lane-info-row strong {
        color: var(--sl-color-neutral-200);
        min-width: 80px;
      }

      .unit-tags {
        display: flex;
        gap: 6px;
        margin-top: 6px;
        flex-wrap: wrap;
      }

      .unit-tag {
        background-color: var(--sl-color-neutral-600);
        border-radius: 4px;
        padding: 2px 8px;
        font-size: 12px;
        color: var(--sl-color-neutral-200);
        font-family: var(--sl-font-mono, monospace);
      }

      .field-group {
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-small);
        margin-bottom: var(--sl-spacing-medium);
      }

      .field-group label {
        color: var(--sl-color-neutral-200);
        font-weight: 500;
        font-size: 14px;
      }

      .actions {
        display: flex;
        align-items: center;
        gap: var(--sl-spacing-medium);
        margin-top: var(--sl-spacing-medium);
      }

      .status-banner {
        margin-top: var(--sl-spacing-medium);
        padding: var(--sl-spacing-small) var(--sl-spacing-medium);
        border-radius: var(--sl-border-radius-medium);
        font-size: 14px;
        line-height: 1.5;
      }

      .status-banner.success {
        background-color: var(--sl-color-success-900, #064e3b);
        border: 1px solid var(--sl-color-success-500, #10b981);
        color: var(--sl-color-success-200, #a7f3d0);
      }

      .status-banner.error {
        background-color: var(--sl-color-danger-900, #7f1d1d);
        border: 1px solid var(--sl-color-danger-500, #ef4444);
        color: var(--sl-color-danger-200, #fecaca);
      }

      .result-row {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-top: var(--sl-spacing-x-small);
        font-size: 13px;
        color: var(--sl-color-neutral-300);
      }

      .result-row strong {
        color: var(--sl-color-neutral-200);
        min-width: 120px;
      }

      .hash-value {
        font-family: var(--sl-font-mono, monospace);
        font-size: 12px;
        word-break: break-all;
      }
    `,
  ];

  override render() {
    const config = holoHostingConfig;
    const units = config.unit_definitions;

    return html`
      <div class="card">
        <div class="card-header">
          <h3>HOT Bridge + Holo Hosting Lane</h3>
          <p>
            Creates the HOT blockchain bridging agreement and initializes the Holo Hosting lane with
            the bridge assigned. The HOT bridging agent becomes the executor and the lane's bridging
            agent.
          </p>
        </div>

        <div class="lane-info">
          <h4>Lane to create</h4>
          <div class="lane-info-row"><strong>Name:</strong> ${config.basic_properties.name}</div>
          <div class="lane-info-row">
            <strong>Code:</strong> ${config.basic_properties.abbreviation}
          </div>
          <div class="lane-info-row"><strong>URL:</strong> ${config.basic_properties.url}</div>
          <div class="unit-tags">
            ${units.map(
              (u: any) => html`<span class="unit-tag">${u.unit_symbol} (${u.unit_name})</span>`
            )}
          </div>
        </div>

        <div class="field-group">
          <label>HOT Bridging Agent Key</label>
          <sl-input
            placeholder="e.g. uhCAk..."
            .value=${this.agentKey}
            @sl-input=${this.handleAgentKeyInput}
            ?disabled=${this.loading}
            clearable
          ></sl-input>
        </div>

        <div class="actions">
          <sl-button
            variant="primary"
            ?loading=${this.loading}
            ?disabled=${!this.agentKey || this.loading}
            @click=${this.handleCreate}
          >
            <sl-icon slot="prefix" library="material" name="add_circle"></sl-icon>
            Create HOT Bridge &amp; Holo Hosting Lane
          </sl-button>
        </div>

        ${this.status !== "idle"
          ? html`
              <div class="status-banner ${this.status}">
                ${this.statusMessage}
                ${this.createdAgreementId
                  ? html`
                      <div class="result-row">
                        <strong>Agreement ID:</strong>
                        <span class="hash-value">${this.createdAgreementId}</span>
                      </div>
                    `
                  : ""}
              </div>
            `
          : ""}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "bridge-setup-card": BridgeSetupCard;
  }
}
