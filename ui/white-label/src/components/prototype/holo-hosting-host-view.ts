import { AppClient, encodeHashToBase64 } from "@holochain/client";
import { css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { connectionService } from "../../services/client/connection-service";
import { fireAndForget } from "../../utils/fire-and-forget";
import { prototypeSubtabSectionStyles } from "../../styles/prototype-subtab-section-styles";
import { ViewBase } from "../view-base";

interface DnaRegistration {
  dnaHash: string;
  agreementId: string;
  priceSheetHash?: string;
  registeredAt: number;
  updatedAt: number;
  status: string;
  metadata?: any;
}

interface DroneRegistration {
  dronePubKey: string;
  registeredAt: number;
  updatedAt: number;
  status: string;
  dnaRegistrations: DnaRegistration[];
}

interface LogCollectorResponse {
  success: boolean;
  data?: {
    unytAgentKey: string;
    drones: DroneRegistration[];
  };
  error?: string;
}

@customElement("holo-hosting-host-view")
export class HoloHostingHostView extends ViewBase {
  @property({ type: Object }) override client!: AppClient;
  @state() private loading: boolean = false;
  @state() private error: string | null = null;
  @state() private dnaData: LogCollectorResponse | null = null;
  @state() private logCollectorUrl: string =
    (import.meta as any).env?.VITE_LOG_COLLECTOR_URL || "http://localhost:8787";

  static override styles = [
    ViewBase.styles,
    prototypeSubtabSectionStyles,
    css`
      :host {
        display: block;
      }

      .dna-registration-card {
        background-color: transparent;
        border: none;
        border-radius: 0;
        padding: 0;
        margin: 0;
        max-width: none;
        box-shadow: none;
      }

      .shell-actions sl-button {
        min-width: 200px;
      }

      .url-input-section {
        margin-bottom: var(--sl-spacing-large);
        padding: var(--sl-spacing-medium);
        background-color: var(--sl-color-neutral-800);
        border-radius: var(--sl-border-radius-small);
      }

      .url-input-section label {
        display: block;
        color: var(--sl-color-neutral-200);
        margin-bottom: var(--sl-spacing-small);
        font-weight: 500;
      }

      .url-input-section sl-input {
        width: 100%;
        margin-bottom: var(--sl-spacing-medium);
      }

      .error-message {
        background-color: var(--sl-color-danger-900);
        border: 2px solid var(--sl-color-danger-500);
        border-radius: var(--sl-border-radius-medium);
        padding: var(--sl-spacing-medium);
        margin: var(--sl-spacing-medium) 0;
        color: var(--sl-color-danger-100);
      }

      .success-message {
        background-color: var(--sl-color-success-900);
        border: 2px solid var(--sl-color-success-500);
        border-radius: var(--sl-border-radius-medium);
        padding: var(--sl-spacing-medium);
        margin: var(--sl-spacing-medium) 0;
        color: var(--sl-color-success-100);
      }

      .dna-data {
        margin-top: var(--sl-spacing-large);
      }

      .drone-section {
        background-color: var(--sl-color-neutral-800);
        border-radius: var(--sl-border-radius-medium);
        padding: var(--sl-spacing-medium);
        margin-bottom: var(--sl-spacing-medium);
        border-left: 4px solid var(--sl-color-primary-500);
      }

      .drone-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: var(--sl-spacing-medium);
      }

      .drone-key {
        font-family: monospace;
        font-size: 12px;
        color: var(--sl-color-neutral-300);
        word-break: break-all;
      }

      .drone-status {
        padding: 4px 8px;
        border-radius: var(--sl-border-radius-small);
        font-size: 12px;
        font-weight: 500;
        text-transform: uppercase;
      }

      .drone-status.active {
        background-color: var(--sl-color-success-900);
        color: var(--sl-color-success-100);
      }

      .drone-status.inactive {
        background-color: var(--sl-color-neutral-600);
        color: var(--sl-color-neutral-300);
      }

      .dna-list {
        display: grid;
        gap: var(--sl-spacing-medium);
      }

      .dna-item {
        background-color: var(--sl-color-neutral-900);
        border-radius: var(--sl-border-radius-small);
        padding: var(--sl-spacing-medium);
        border: 1px solid var(--sl-color-neutral-600);
      }

      .dna-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: var(--sl-spacing-small);
      }

      .dna-hash {
        font-family: monospace;
        font-size: 14px;
        color: var(--sl-color-primary-300);
        word-break: break-all;
      }

      .dna-status {
        padding: 2px 6px;
        border-radius: var(--sl-border-radius-small);
        font-size: 11px;
        font-weight: 500;
        text-transform: uppercase;
      }

      .dna-status.active {
        background-color: var(--sl-color-success-900);
        color: var(--sl-color-success-100);
      }

      .dna-details {
        display: grid;
        gap: var(--sl-spacing-small);
        margin-top: var(--sl-spacing-small);
      }

      .detail-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 12px;
      }

      .detail-label {
        color: var(--sl-color-neutral-400);
        font-weight: 500;
      }

      .detail-value {
        color: var(--sl-color-neutral-200);
        font-family: monospace;
        word-break: break-all;
      }

      .agreement-id {
        color: var(--sl-color-primary-300);
        font-weight: 500;
      }

      .metadata {
        background-color: var(--sl-color-neutral-800);
        border-radius: var(--sl-border-radius-small);
        padding: var(--sl-spacing-small);
        margin-top: var(--sl-spacing-small);
      }

      .metadata pre {
        margin: 0;
        font-size: 11px;
        color: var(--sl-color-neutral-300);
        white-space: pre-wrap;
        word-break: break-all;
      }

      .no-data {
        text-align: center;
        color: var(--sl-color-neutral-400);
        padding: var(--sl-spacing-large);
        font-style: italic;
      }

      .loading-spinner {
        display: flex;
        justify-content: center;
        align-items: center;
        padding: var(--sl-spacing-large);
      }
    `,
  ];

  override getTitle() {
    return "Holo-Hosting Host View";
  }

  /** Embedded in prototype-tab-shell: avoid ViewBase h1 duplicating the in-card title */
  override renderHeader() {
    return html``;
  }

  override async connectedCallback() {
    super.connectedCallback();
    if (this.client) {
      try {
        await this.fetchDnaRegistrations();
      } catch (err) {
        console.error("Failed to fetch DNA registrations on init:", err);
      }
    }
  }

  override willUpdate(changedProperties: Map<string, any>) {
    if (changedProperties.has("client") && this.client && !this.dnaData && !this.loading) {
      fireAndForget(this.fetchDnaRegistrations(), "fetch DNA registrations");
    }
  }

  override renderContent() {
    return html`
      <div class="dna-registration-card">
        <div class="prototype-section-heading-row">
          <h2 class="prototype-section-heading prototype-section-heading--in-row">
            <sl-icon library="material" name="globe"></sl-icon>
            ${this.getTitle()}
          </h2>
          <div class="shell-actions">
            <sl-button
              variant="primary"
              ?loading=${this.loading}
              @click=${this.fetchDnaRegistrations}
            >
              <sl-icon slot="prefix" library="material" name="refresh"></sl-icon>
              ${this.loading ? "Loading..." : "Refresh Data"}
            </sl-button>
          </div>
        </div>

        <p class="prototype-section-description">
          View DNA registrations and agreements for the current agent from the log-collector
          service.
        </p>

        ${this.error ? this.renderError() : ""} ${this.dnaData?.success ? this.renderSuccess() : ""}
        ${this.dnaData?.data ? this.renderDnaData() : ""}
      </div>
    `;
  }

  private renderError() {
    return html` <div class="error-message"><strong>Error:</strong> ${this.error}</div> `;
  }

  private renderSuccess() {
    return html`
      <div class="success-message">
        <strong>Success:</strong> DNA registrations fetched successfully!
      </div>
    `;
  }

  private renderDnaData() {
    if (!this.dnaData?.data) return "";

    const { unytAgentKey, drones } = this.dnaData.data;

    if (drones.length === 0) {
      return html` <div class="no-data">No DNA registrations found for this agent.</div> `;
    }

    return html`
      <div class="dna-data">
        <h3>Agent Key: <span class="drone-key">${unytAgentKey}</span></h3>

        ${drones.map(drone => this.renderDroneSection(drone))}
      </div>
    `;
  }

  private renderDroneSection(drone: DroneRegistration) {
    return html`
      <div class="drone-section">
        <div class="drone-header">
          <div>
            <strong>Drone Key:</strong>
            <div class="drone-key">${drone.dronePubKey}</div>
          </div>
          <div class="drone-status ${drone.status}">${drone.status}</div>
        </div>

        <div class="detail-row">
          <span class="detail-label">Registered:</span>
          <span class="detail-value"
            ><date-display .timestamp=${drone.registeredAt * 1000}></date-display
          ></span>
        </div>

        <div class="detail-row">
          <span class="detail-label">Last Updated:</span>
          <span class="detail-value"
            ><date-display .timestamp=${drone.updatedAt * 1000}></date-display
          ></span>
        </div>

        ${drone.dnaRegistrations.length > 0
          ? html`
              <h4
                style="margin: var(--sl-spacing-medium) 0 var(--sl-spacing-small) 0; color: var(--sl-color-neutral-200);"
              >
                DNA Registrations (${drone.dnaRegistrations.length})
              </h4>
              <div class="dna-list">
                ${drone.dnaRegistrations.map(dna => this.renderDnaItem(dna))}
              </div>
            `
          : html` <div class="no-data">No DNA registrations for this drone.</div> `}
      </div>
    `;
  }

  private renderDnaItem(dna: DnaRegistration) {
    return html`
      <div class="dna-item">
        <div class="dna-header">
          <div class="dna-hash">${dna.dnaHash}</div>
          <div class="dna-status ${dna.status}">${dna.status}</div>
        </div>

        <div class="dna-details">
          <div class="detail-row">
            <span class="detail-label">Agreement ID:</span>
            <span class="detail-value agreement-id">${dna.agreementId}</span>
          </div>

          ${dna.priceSheetHash
            ? html`
                <div class="detail-row">
                  <span class="detail-label">Price Sheet Hash:</span>
                  <span class="detail-value">${dna.priceSheetHash}</span>
                </div>
              `
            : ""}

          <div class="detail-row">
            <span class="detail-label">Registered:</span>
            <span class="detail-value"
              ><date-display .timestamp=${dna.registeredAt * 1000}></date-display
            ></span>
          </div>

          <div class="detail-row">
            <span class="detail-label">Last Updated:</span>
            <span class="detail-value"
              ><date-display .timestamp=${dna.updatedAt * 1000}></date-display
            ></span>
          </div>
        </div>

        ${dna.metadata
          ? html`
              <div class="metadata">
                <strong>Metadata:</strong>
                <pre>${JSON.stringify(dna.metadata, null, 2)}</pre>
              </div>
            `
          : ""}
      </div>
    `;
  }

  private async fetchDnaRegistrations() {
    if (!this.client && !connectionService.client) {
      this.error = "No Holochain client available";
      return;
    }

    this.loading = true;
    this.error = null;
    this.dnaData = null;

    try {
      // Direct calls, so the global queue cannot delay this flow.
      const client = this.client ?? connectionService.client;
      let agentPubKey = await client!.callZome({
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "whoami",
        payload: null,
      });

      console.log("Agent public key:", agentPubKey);
      console.log("Agent public key type:", typeof agentPubKey);
      console.log("Agent public key length:", agentPubKey.length);

      let unytAgentKey: string;
      agentPubKey = encodeHashToBase64(agentPubKey);
      if (typeof agentPubKey === "string" && agentPubKey.startsWith("uhCA")) {
        unytAgentKey = agentPubKey;
        console.log("Using Holochain agent key from whoami:", unytAgentKey);
        console.log("Agent key length:", unytAgentKey.length);

        if (unytAgentKey.length !== 56) {
          console.warn(
            `WARNING: Agent key length is ${unytAgentKey.length}, expected 56. This might cause signature verification issues.`
          );
        }
      } else {
        console.error("Unexpected agent key format from whoami call:", agentPubKey);
        throw new Error("Invalid agent key format received from whoami call");
      }

      const timestamp = Date.now();
      // The log collector verifies the msgpack of exactly `{ unytAgentKey, timestamp }` in this key
      // order. `sign` keeps the order it is sent.
      const payload = { unytAgentKey, timestamp };

      console.log("Payload to sign:", payload);

      const signature = await client!.callZome({
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "sign",
        payload,
      });

      console.log("Signature:", signature);

      const signatureBytes = new Uint8Array(signature);
      const signatureBase64 = btoa(String.fromCharCode(...signatureBytes));

      const requestData = {
        unytAgentKey: unytAgentKey,
        signature: signatureBase64,
        timestamp: timestamp,
      };

      console.log("Request data:", requestData);

      let response;
      try {
        response = await fetch(`${this.logCollectorUrl}/get-registered-dna`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            // Not a secret: a speed bump against casual use, public in the bundle by design.
            "X-Admin-Secret": (import.meta.env["VITE_PROTOTYPE_SECRET"] || "hfvz") as string,
          },
          body: JSON.stringify(requestData),
        });
      } catch (e) {
        console.warn("Log collector service not available at", this.logCollectorUrl);
        throw new Error("Log collector service not available. Please ensure it is running.");
      }

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data: LogCollectorResponse = await response.json();
      console.log("Log collector response:", data);

      this.dnaData = data;

      if (!data.success) {
        this.error = data.error || "Unknown error occurred";
      }
    } catch (err: any) {
      console.error("Error fetching DNA registrations:", err);
      this.error = err.message || "Failed to fetch DNA registrations";
    } finally {
      this.loading = false;
    }
  }

  private clearData() {
    this.dnaData = null;
    this.error = null;
  }
}
