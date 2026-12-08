import { LitElement, css, html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { sharedStyles } from "../../../styles/global-css";
import { automationAgreementService } from "../../../services/automation/automation-agreement-service";
import { loadHf2InfraTemplate } from "../../../services/automation/hf2infra-bridge-agreement-data";

export interface HfBridgeSetupCompleteDetail {
  hfAgentKey: string;
  agreementId: string;
  codeTemplateId: string;
}

@customElement("hf2infra-bridge-card")
export class Hf2InfraBridgeCard extends LitElement {
  @state() private hfAgentKey = "";
  @state() private infraAgentKey = "";
  @state() private infraDnaHash = "";
  @state() private loading = false;
  @state() private status: "idle" | "success" | "error" = "idle";
  @state() private statusMessage = "";
  @state() private createdAgreementId = "";

  private handleInput(field: "hfAgentKey" | "infraAgentKey" | "infraDnaHash", e: Event) {
    const input = e.target as HTMLInputElement;
    this[field] = input.value.trim();
  }

  private get canSubmit(): boolean {
    return !!(this.hfAgentKey && this.infraAgentKey && this.infraDnaHash);
  }

  private async handleCreate() {
    if (!this.canSubmit) return;

    this.loading = true;
    this.status = "idle";
    this.statusMessage = "";
    this.createdAgreementId = "";

    try {
      // Loaded lazily (not at module import) so importing this card never throws
      // when the agreement library isn't resolvable — the template is only needed
      // when the user submits, and a genuine load failure is caught below.
      const hf2InfraTemplate = loadHf2InfraTemplate();
      const result = await automationAgreementService.setupHfBridgeWithGlobal(
        hf2InfraTemplate,
        this.hfAgentKey,
        this.infraAgentKey,
        this.infraDnaHash
      );

      this.createdAgreementId = result.agreementId;
      this.status = "success";
      this.statusMessage = "HF bridge agreement created and global definition updated.";

      this.dispatchEvent(
        new CustomEvent<HfBridgeSetupCompleteDetail>("hf-bridge-setup-complete", {
          bubbles: true,
          composed: true,
          detail: {
            hfAgentKey: this.hfAgentKey,
            agreementId: result.agreementId,
            codeTemplateId: result.codeTemplateId,
          },
        })
      );
    } catch (e: any) {
      console.error("[Hf2InfraBridgeCard] Error:", e);
      this.status = "error";
      this.statusMessage = e.message || "Failed to set up HF bridge.";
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

      .field-group .hint {
        color: var(--sl-color-neutral-400);
        font-size: 12px;
        margin-top: -4px;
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
    return html`
      <div class="card">
        <div class="card-header">
          <h3>HF Bridge Agreement</h3>
          <p>
            Creates the HoloFuel bridging agreement (patched with Infra Marketplace overrides) and
            updates the global definition with the HF bridging agent.
          </p>
        </div>

        <div class="field-group">
          <label>HF Bridging Agent Key</label>
          <span class="hint">From the Unyt Bridging Server (HoloFuel app)</span>
          <sl-input
            placeholder="e.g. uhCAk..."
            .value=${this.hfAgentKey}
            @sl-input=${(e: Event) => this.handleInput("hfAgentKey", e)}
            ?disabled=${this.loading}
            clearable
          ></sl-input>
        </div>

        <div class="field-group">
          <label>Infra Marketplace Agent Key</label>
          <span class="hint">Patched into agreement definition as source_bridging_agent</span>
          <sl-input
            placeholder="e.g. uhCAk..."
            .value=${this.infraAgentKey}
            @sl-input=${(e: Event) => this.handleInput("infraAgentKey", e)}
            ?disabled=${this.loading}
            clearable
          ></sl-input>
        </div>

        <div class="field-group">
          <label>Infra Marketplace DNA Hash</label>
          <span class="hint">Patched into agreement definition as source_dna_hash</span>
          <sl-input
            placeholder="e.g. uhC0k..."
            .value=${this.infraDnaHash}
            @sl-input=${(e: Event) => this.handleInput("infraDnaHash", e)}
            ?disabled=${this.loading}
            clearable
          ></sl-input>
        </div>

        <div class="actions">
          <sl-button
            variant="primary"
            ?loading=${this.loading}
            ?disabled=${!this.canSubmit || this.loading}
            @click=${this.handleCreate}
          >
            <sl-icon slot="prefix" library="material" name="add_circle"></sl-icon>
            Create HF Bridge Agreement &amp; Update Global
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
    "hf2infra-bridge-card": Hf2InfraBridgeCard;
  }
}
