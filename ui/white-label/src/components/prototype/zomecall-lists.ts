import { css, html } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  connectionService,
  type QueuedZomeCall,
  type ZomeCallHistoryEntry,
} from "../../services/client/connection-service";
import { agentSettingsDB } from "../../services/db/agent-settings-db";
import { ViewBase } from "../view-base";

@customElement("zomecall-lists")
export class ZomecallLists extends ViewBase {
  @state() toggleOn: boolean = false;
  static override styles = [
    css`
      .container {
        background: transparent;
        min-height: 0;
        width: 100%;
      }

      .queues-card {
        border: 2px solid var(--sl-color-neutral-500);
        border-radius: var(--sl-border-radius-medium);
        overflow: hidden;
        width: 100%;
        box-sizing: border-box;
      }

      sl-card {
        --sl-panel-background-color: var(--sl-color-neutral-300);
        --sl-panel-border-color: var(--sl-color-neutral-600);
        border-radius: 0;
      }

      .card-header {
        font-size: 1rem;
        font-weight: 600;
        margin: 0;
        padding: 0.5rem 1rem;
        background: var(--sl-color-neutral-900);
        color: white;
        border-radius: var(--sl-border-radius-medium) var(--sl-border-radius-medium) 0 0;
        cursor: grab;
        user-select: none;
        position: sticky;
        top: 0;
        z-index: 10;
      }

      .card-header:active {
        cursor: grabbing;
      }

      .section-header {
        font-size: 0.875rem;
        font-weight: 500;
        margin: 0;
        padding: 0.25rem 1rem;
        background: var(--sl-color-neutral-700);
        color: var(--sl-color-neutral-0);
        border-bottom: 1px solid var(--sl-color-neutral-600);
      }

      .call-item {
        padding: 0.5rem 1rem;
        border-bottom: 1px solid var(--sl-color-neutral-600);
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 1rem;
        background: var(--sl-color-neutral-300);
      }

      .call-item:last-child {
        border-bottom: none;
      }

      .call-info {
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 0.125rem;
      }

      .call-header {
        font-weight: 600;
        font-size: 0.875rem;
        color: var(--sl-color-neutral-800);
      }

      .call-detail {
        font-size: 0.55rem;
        color: var(--sl-color-neutral-600);
        font-family: monospace;
      }

      .call-meta {
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }

      .success {
        color: var(--sl-color-success-900);
        font-size: 0.55rem;
        font-weight: 600;
      }

      .danger {
        color: var(--sl-color-danger-900);
        font-size: 0.55rem;
        font-weight: 600;
      }

      .timestamp {
        font-size: 0.625rem;
        color: var(--sl-color-neutral-500);
        text-align: right;
      }

      .empty-state {
        padding: 1rem;
        text-align: left;
        color: var(--sl-color-neutral-500);
        font-style: italic;
      }

      .payload {
        font-family: monospace;
        background: var(--sl-color-neutral-400);
        color: var(--sl-color-neutral-800);
        padding: 0.75rem;
        border-radius: var(--sl-border-radius-medium);
        font-size: 0.75rem;
        max-height: 200px;
        overflow-y: auto;
        white-space: pre-wrap;
        word-break: break-all;
        border: 1px solid var(--sl-color-neutral-800);
      }

      .error-message {
        color: var(--sl-color-danger-900);
        font-size: 0.75rem;
        margin-top: 0.125rem;
      }

      sl-details {
        --sl-color-neutral-0: var(--sl-color-neutral-950);
        --sl-color-neutral-50: var(--sl-color-neutral-400);
        --sl-color-neutral-100: var(--sl-color-neutral-300);
        --color: var(--sl-color-neutral-700);
      }

      sl-details::part(base) {
        border: 1px solid var(--sl-color-neutral-300);
        border-radius: var(--sl-border-radius-medium);
        background: var(--sl-color-neutral-50);
      }

      sl-details::part(header) {
        padding: 0;
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        color: var(--sl-color-neutral-700);
        font-size: 0.575rem;
        font-weight: 500;
      }

      sl-details::part(content) {
        padding: 0;
        background: var(--sl-color-neutral-50);
      }

      sl-details::part(summary-icon) {
        color: var(--sl-color-neutral-600);
      }

      sl-divider {
        --color: var(--sl-color-neutral-300);
      }

      @media (max-width: 768px) {
        .call-item {
          flex-direction: column;
          align-items: stretch;
        }

        .call-meta {
          justify-content: space-between;
        }
      }
    `,
  ];

  loadToggle() {
    agentSettingsDB.getSettings().then(settings => {
      this.toggleOn = settings.showZomeCallQueues || false;
      this.requestUpdate();
      this.dispatchEvent(
        new Event("toggle-loaded", {
          bubbles: true,
          composed: true,
        })
      );
    });
  }

  toggleShow() {
    agentSettingsDB.toggleZomeCallQueues().then(() => {
      connectionService.unytStore?.agentSettings.refresh();
      this.loadToggle();
    });
  }

  override firstUpdated() {
    this.loadToggle();
  }

  private getHistory(): ZomeCallHistoryEntry[] {
    return connectionService.zomeCallHistory.get() || [];
  }

  override render() {
    const queued: QueuedZomeCall[] =
      connectionService.zomeCallQueue.get()?.sort((a, b) => a.queued_at - b.queued_at) || [];
    const current: QueuedZomeCall | null = connectionService.queuedZomeCall.get();
    const history = this.getHistory();

    return html`
      <div class="container">
        <div class="queues-card">
          <h2 class="card-header" slot="header">
            Zome Call Queues
            <!-- Pin -->
            <sl-switch
              size="small"
              ?checked=${this.toggleOn}
              @sl-change=${() => this.toggleShow()}
              style="float: right; margin-bottom: 0.25rem;"
            >
              Pin
            </sl-switch>
          </h2>

          <!-- Current Call -->
          <h3 class="section-header">Current Call</h3>
          ${current
            ? html`
                <div class="call-item">
                  <div class="call-info">
                    <div class="call-detail">${current.fn_name}</div>
                  </div>
                  <div class="call-meta">
                    <div class="timestamp">${new Date().toLocaleTimeString()}</div>
                    ${current.payload
                      ? html`
                          <sl-details summary="View Payload" class="payload-container">
                            <div class="payload">${JSON.stringify(current.payload, null, 2)}</div>
                          </sl-details>
                        `
                      : ""}
                  </div>
                </div>
              `
            : html` <div class="empty-state">No current call</div> `}

          <!-- Queued Calls -->
          <h3 class="section-header">Queued Calls (${queued.length})</h3>
          ${queued.length > 0
            ? queued.map(
                (call, i) => html`
                  <div class="call-item">
                    <div class="call-info">
                      <div class="call-detail">${queued.length - i} ${call.fn_name}</div>
                    </div>
                    <div class="call-meta">
                      <div class="timestamp">${new Date(call.queued_at).toLocaleTimeString()}</div>
                    </div>
                  </div>
                `
              )
            : html` <div class="empty-state">No queued calls</div> `}

          <!-- History -->
          <h3 class="section-header">Call History (${history.length})</h3>
          ${history.length > 0
            ? history.map(
                (entry, i) => html`
                  <div class="call-item">
                    <div class="call-info">
                      <div class="call-detail">
                        ${history.length - i} ${entry.fn_name}
                        ${entry.payload ? JSON.stringify(entry.payload) : ""}
                      </div>
                      ${entry.error
                        ? html` <div class="error-message">Error: ${entry.error}</div> `
                        : ""}
                    </div>
                    <div class="call-meta">
                      <div class="${entry.success ? "success" : "danger"}">
                        ${entry.success ? "Success" : "Error"}
                      </div>
                      <div class="timestamp">
                        ${new Date(entry.timestamp).toLocaleTimeString()}
                        ${entry.duration_ms ? html`<small>(${entry.duration_ms}ms)</small>` : ""}
                      </div>
                      ${entry.result
                        ? html`
                            <sl-details summary="View Result" class="payload-container">
                              <div class="payload">${JSON.stringify(entry.result, null, 2)}</div>
                            </sl-details>
                          `
                        : ""}
                    </div>
                  </div>
                `
              )
            : html` <div class="empty-state">No call history</div> `}
        </div>
      </div>
    `;
  }
}
