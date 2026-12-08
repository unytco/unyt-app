import { LitElement, html, css } from "lit";
import { customElement, state } from "lit/decorators.js";
import { connectionService } from "../../services";
import { TransportStats } from "@holochain/client";
import { INIT_MESSAGES, INIT_TIMING } from "../../utils/conts";
import { fireAndForget } from "../../utils/fire-and-forget";

@customElement("network-stats-bar")
export class NetworkStatsBar extends LitElement {
  @state() private _stats: TransportStats | undefined = undefined;
  private statsRefreshInterval: any = null;

  static override styles = css`
    :host {
      display: block;
    }

    .connection-footer {
      display: flex;
      gap: 12px;
      flex-wrap: nowrap;
      align-items: center;
      font-size: 11px;
      color: var(--sl-color-neutral-400);
      background: rgba(0, 0, 0, 0.2);
      padding: 8px 16px;
      border-radius: var(--sl-border-radius-medium);
      backdrop-filter: blur(4px);
    }

    .connection-stat {
      display: flex;
      align-items: center;
      gap: 4px;
      white-space: nowrap;
    }

    .connection-separator {
      width: 1px;
      height: 12px;
      background: var(--sl-color-neutral-600);
      flex-shrink: 0;
    }

    @media (max-width: 500px) {
      .connection-footer {
        flex-direction: column;
        gap: 4px;
        font-size: 10px;
        padding: 6px 12px;
        text-align: center;
        white-space: normal;
      }
      .connection-separator {
        display: none;
      }
    }
  `;

  override connectedCallback() {
    super.connectedCallback();
    fireAndForget(this.getConnectionData(), "network-stats-bar init");
    this.statsRefreshInterval = setInterval(() => {
      fireAndForget(this.getConnectionData(), "network-stats-bar refresh");
    }, INIT_TIMING.STATS_REFRESH_DELAY);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    if (this.statsRefreshInterval) {
      clearInterval(this.statsRefreshInterval);
    }
  }

  private async getConnectionData() {
    try {
      this._stats = await connectionService.getConnectionStats();
    } catch (e) {
      console.error("Failed to get connection stats:", e);
      this._stats = undefined;
    }
  }

  private formatBytes(bytes: number): string {
    if (bytes === 0) return "0 B";
    const k = 1024;
    const sizes = ["B", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
  }

  override render() {
    if (!this._stats) return html``;

    const connectionStats = this._stats?.connections || [];
    const totalSent = connectionStats.reduce((sum, peer) => sum + peer.send_bytes, 0);
    const totalReceived = connectionStats.reduce((sum, peer) => sum + peer.recv_bytes, 0);
    const activePeers = connectionStats.length;
    const backend = this._stats?.backend || "Unknown";

    return html`
      <div class="connection-footer">
        <div class="connection-stat">${INIT_MESSAGES.ACTIVE_PEERS}: ${activePeers}</div>
        <div class="connection-separator"></div>
        <div class="connection-stat">${INIT_MESSAGES.SENT}: ${this.formatBytes(totalSent)}</div>
        <div class="connection-separator"></div>
        <div class="connection-stat">
          ${INIT_MESSAGES.RECEIVED}: ${this.formatBytes(totalReceived)}
        </div>
        <div class="connection-separator"></div>
        <div class="connection-stat">${INIT_MESSAGES.CONNECTION}: ${backend}</div>
      </div>
    `;
  }
}
