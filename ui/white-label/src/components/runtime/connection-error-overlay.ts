import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";
import { invoke } from "@tauri-apps/api/core";
import { BACKEND_COMMANDS, RuntimeStatus, RUNTIME_STATUS } from "../../types/runtime";
import { isTauriContext } from "../../utils/conts";
import { isAndroid } from "../../utils/platform";
import { runtimeComponentStyles, translucentOverlayStyles } from "../../styles/runtime-boot.styles";
import { sharedVars } from "../../styles/global-vars";
import { getCopy } from "../../copy/copy";
import "./boot-status-display";

@customElement("connection-error-overlay")
export class ConnectionErrorOverlay extends LitElement {
  @property({ type: Object }) status!: RuntimeStatus;

  private get _isConductorCrashed(): boolean {
    return this.status?.status === RUNTIME_STATUS.CONDUCTOR_CRASHED;
  }

  static override styles = [
    sharedVars,
    runtimeComponentStyles,
    translucentOverlayStyles,
    css`
      :host {
        position: fixed;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        background-color: rgba(0, 0, 0, 0.65);
        backdrop-filter: blur(4px);
        display: flex;
        flex-direction: column;
        justify-content: center;
        align-items: center;
        z-index: 10000;
        animation: fade-in 0.3s ease-out;
      }

      :host::before {
        content: "";
        position: absolute;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        /* background-image: var(--unyt-boot-bg-image); */
        background-size: var(--unyt-main-bg-size-large);
        background-repeat: repeat;
        mask-image: radial-gradient(circle, transparent 20%, black 80%);
        -webkit-mask-image: radial-gradient(circle, transparent 20%, black 80%);
        z-index: -1;
        pointer-events: none;
      }

      @keyframes fade-in {
        from {
          opacity: 0;
        }
        to {
          opacity: 1;
        }
      }

      .error-card {
        background: rgba(45, 45, 50, 0.9);
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 16px;
        padding: 40px;
        max-width: 500px;
        width: 90%;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 24px;
        box-shadow: 0 20px 50px rgba(0, 0, 0, 0.5);
        text-align: center;
        position: relative;
        z-index: 2;
      }

      .error-icon {
        width: 64px;
        height: 64px;
        color: #ff5252;
        margin-bottom: 8px;
      }

      h2 {
        margin: 0;
        color: white;
        font-size: 24px;
        font-weight: 600;
      }

      p {
        margin: 0;
        color: var(--unyt-table-header-bg);
        font-size: 16px;
        line-height: 1.6;
      }

      .status-container {
        padding: 12px 20px;
        background: rgba(0, 0, 0, 0.3);
        border-radius: 8px;
        width: 100%;
      }

      .actions {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 12px;
        margin-top: 8px;
      }

      .btn {
        padding: 10px 24px;
        border-radius: 8px;
        font-weight: 600;
        cursor: pointer;
        transition: all 0.2s;
        font-size: 14px;
      }

      .btn-primary {
        background: var(--sl-color-primary-600);
        color: white;
        border: none;
      }

      .btn-primary:hover {
        background: #074791;
      }

      .btn-secondary {
        background: rgba(255, 255, 255, 0.1);
        color: white;
        border: 1px solid rgba(255, 255, 255, 0.2);
      }

      .btn-secondary:hover {
        background: rgba(255, 255, 255, 0.2);
      }

      @media (max-width: 425px) {
        .error-card {
          box-sizing: border-box;
          padding: 24px 16px;
          gap: 16px;
        }

        .status-container {
          box-sizing: border-box;
          padding: 12px;
        }

        .btn {
          min-height: 44px;
        }
      }
    `,
  ];

  async openLogsFolder() {
    try {
      await invoke(BACKEND_COMMANDS.OPEN_LOGS_FOLDER);
    } catch (e) {
      console.error("Failed to open logs folder:", e);
    }
  }

  async restartApp() {
    try {
      await invoke(BACKEND_COMMANDS.RESTART_APP);
    } catch (e) {
      console.error("Failed to restart application:", e);
    }
  }

  override render() {
    const isCrashed = this._isConductorCrashed;
    const description = isCrashed
      ? getCopy("boot-conductor-crashed-body")
      : getCopy("boot-connection-lost-body");

    return html`
      <div class="translucent-overlay"></div>
      <div class="error-card">
        <div class="error-icon">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
            />
          </svg>
        </div>

        <h2>${getCopy("boot-connection-lost-title")}</h2>

        <p>${description}</p>

        <div class="status-container">
          <boot-status-display .status=${this.status}></boot-status-display>
        </div>

        <div class="actions">
          ${isTauriContext() && !isAndroid()
            ? html`
                <button
                  class="btn btn-secondary"
                  data-testid="unyt-open-logs-folder"
                  @click=${this.openLogsFolder}
                >
                  ${getCopy("open-logs-folder")}
                </button>
              `
            : ""}
          ${isCrashed && isTauriContext()
            ? html`
                <button class="btn btn-secondary" @click=${() => window.location.reload()}>
                  ${getCopy("retry-connection")}
                </button>
                <button class="btn btn-primary" @click=${this.restartApp}>
                  ${getCopy("restart-application")}
                </button>
              `
            : html`
                <button class="btn btn-primary" @click=${() => window.location.reload()}>
                  ${getCopy("retry-connection")}
                </button>
              `}
        </div>
      </div>
    `;
  }
}
