import { LitElement, html, css } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { RuntimeStatus, RUNTIME_STATUS } from "../../types/runtime";
import { INIT_MESSAGES, BOOT_STEPS, INIT_TIMING } from "../../utils/conts";
import { runtimeComponentStyles } from "../../styles/runtime-boot.styles";
import { getCopy } from "../../copy/copy";

@customElement("boot-status-display")
export class BootStatusDisplay extends LitElement {
  @property({ type: Object }) status!: RuntimeStatus;
  @property({ type: String }) viewMode: "splash" | "main" = "splash";
  @property({ type: Boolean }) suppressStatus = false;

  @state() private _showProgressBar = false;
  @state() private _elapsedMs = 0;

  private _bootStartTime: number | null = null;
  private _tickTimer: ReturnType<typeof setInterval> | null = null;

  protected override firstUpdated() {
    setTimeout(() => {
      this._showProgressBar = true;
    }, 500);
  }

  override updated(changed: Map<string, unknown>) {
    super.updated(changed);
    if (changed.has("status") && this.status) {
      const isLairPrompt =
        this.status.status === RUNTIME_STATUS.LAIR_AWAITING_PASSWORD ||
        this.status.status === RUNTIME_STATUS.LAIR_INVALID_PASSWORD;
      if (!isLairPrompt && !this._bootStartTime) {
        this._bootStartTime = Date.now();
        this._startTick();
      }
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._stopTick();
  }

  private _startTick() {
    if (this._tickTimer) return;
    this._tickTimer = setInterval(() => {
      if (this._bootStartTime) {
        this._elapsedMs = Date.now() - this._bootStartTime;
      }
    }, 1000);
  }

  private _stopTick() {
    if (this._tickTimer) {
      clearInterval(this._tickTimer);
      this._tickTimer = null;
    }
  }

  private _formatElapsed(ms: number): string {
    const totalSec = Math.floor(ms / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    if (min === 0) return `${sec}s`;
    return `${min}m ${sec.toString().padStart(2, "0")}s`;
  }

  static override styles = [
    runtimeComponentStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        align-items: center;
        width: 100%;
      }

      /* The label column holds one unwrapped line, so it is sized by the longest label
         rather than by a number: a translated step name runs half as long again as its
         English (fr "Récupération des informations sur l'agent" against "Getting Agent
         Info"), and a fixed 220px would push it into the gutter and lose the alignment
         the column exists for. */
      .boot-step {
        display: grid;
        grid-template-columns: 1fr 32px minmax(220px, max-content) 1fr;
        column-gap: 0.8rem;
        align-items: center;
        width: 100%;
        min-height: 32px;
        transition: all 0.3s ease;
        opacity: 0.4;
      }

      .step-icon {
        grid-column: 2;
        display: flex;
        align-items: center;
        justify-content: center;
      }

      .step-label {
        grid-column: 3;
        text-align: left;
        white-space: nowrap;
        line-height: 1.2;
        transition: all 0.3s ease;
        animation: quick-fade-in 0.4s ease-out forwards;
      }

      .loading-text {
        animation: quick-fade-in 0.4s ease-out forwards;
      }

      @keyframes quick-fade-in {
        from {
          opacity: 0;
          transform: translateY(2px);
        }
        to {
          opacity: 1;
          transform: translateY(0);
        }
      }

      /* Active state: span all columns and center perfectly */
      .boot-step.current .step-icon {
        display: none;
      }

      .boot-step.current .step-label {
        grid-column: 1 / 5;
        justify-self: center;
        text-align: center;
        font-size: 22px;
        font-weight: 600;
        color: #fff;
        margin-left: 1.4rem;
        /* The current step is the one line drawn at 22px across the whole width, where a
           longer translation would run off a phone screen. It wraps; the others do not. */
        white-space: normal;
      }

      .boot-step.completed,
      .boot-step:not(.current) {
        opacity: 0.6;
        margin-left: 2.5rem;
      }

      .boot-step.current {
        opacity: 1;
      }

      .step-icon span {
        font-size: 20px;
        line-height: 1;
        opacity: 0.3;
      }

      .icon-stack {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 32px;
        height: 32px;
      }

      .checkmark-svg {
        position: absolute;
        width: 32px;
        height: 32px;
        color: var(--unyt-accept-color);
        filter: drop-shadow(0 0 8px rgba(2, 180, 179, 0.4));
      }

      .checkmark-path {
        stroke-dasharray: 40;
        stroke-dashoffset: 40;
        animation: draw-check 1.2s cubic-bezier(0.4, 0, 0.2, 1) forwards;
        stroke-width: 2;
        stroke: currentColor;
        fill: none;
        stroke-linecap: round;
        stroke-linejoin: round;
      }

      @keyframes draw-check {
        from {
          stroke-dashoffset: 40;
        }
        to {
          stroke-dashoffset: 0;
        }
      }

      .pending-box {
        color: var(--init-text-color);
        opacity: 0.2;
        font-size: 20px;
        font-weight: 400;
        -webkit-text-stroke: 0.8px currentColor;
        transition: opacity 0.3s ease;
      }

      .boot-step.completed .pending-box {
        opacity: 0.15;
      }

      @media (max-width: 600px) {
        .boot-list {
          padding: 0 15px;
          gap: 16px;
        }

        .boot-step.current {
          font-size: 16px;
        }

        .boot-step:not(.current) {
          font-size: 12px;
        }

        .step-label {
          line-height: 1.3;
          white-space: normal;
        }

        .boot-step {
          grid-template-columns: 1fr 32px minmax(0, max-content) 1fr;
        }

        .boot-step.completed,
        .boot-step:not(.current) {
          margin-left: 0;
        }

        .check-mark {
          font-size: 24px;
          -webkit-text-stroke: 0.5px var(--unyt-accept-color);
        }
      }

      .spinner-small {
        width: 16px;
        height: 16px;
        border: 2px solid rgba(255, 255, 255, 0.1);
        border-top-color: var(--init-primary-color);
        border-radius: 50%;
        animation: rotate 1s linear infinite;
      }

      .welcome-text {
        font-size: 24px;
        font-weight: 500;
        color: #fff;
        animation: welcome-pop 0.5s cubic-bezier(0.175, 0.885, 0.32, 1.275);
      }

      @keyframes welcome-pop {
        from {
          opacity: 0;
          transform: scale(0.8);
        }
        to {
          opacity: 1;
          transform: scale(1);
        }
      }

      @keyframes rotate {
        from {
          transform: rotate(0deg);
        }
        to {
          transform: rotate(360deg);
        }
      }

      .elapsed-timer {
        font-size: 13px;
        color: rgba(255, 255, 255, 0.4);
        margin-top: 0.4rem;
        font-variant-numeric: tabular-nums;
        animation: quick-fade-in 0.4s ease-out forwards;
      }
    `,
  ];

  override render() {
    const s = this.status;
    if (!s) return html``;

    const isLairPrompt =
      s.status === RUNTIME_STATUS.LAIR_AWAITING_PASSWORD ||
      s.status === RUNTIME_STATUS.LAIR_INVALID_PASSWORD;

    if (isLairPrompt) return html``;

    // Determine current step for suppression logic
    let currentStepNum = 0;
    if (s.status === RUNTIME_STATUS.SYNCING && s.data.total_steps === 8) {
      currentStepNum = s.data.step;
    } else if (s.status === RUNTIME_STATUS.READY) {
      currentStepNum = 8;
    }

    // Special view for "Welcome" phase (Step 8) - show this only on initial boot
    if (currentStepNum === 8) {
      if (this.suppressStatus) return html``;
      return html`
        <div class="status-area welcome-phase">
          <div class="loading-text welcome-text">${INIT_MESSAGES.WELCOME}</div>
        </div>
      `;
    }

    // On reboot (after first load), hide all status text and progress bars
    if (this.suppressStatus) {
      return html`
        <div class="status-area">
          <div class="loading-text"></div>
        </div>
      `;
    }

    return this.renderListView();
  }

  private renderListView() {
    const s = this.status;
    let currentStepNum = 0;

    if (s.status === RUNTIME_STATUS.SYNCING && s.data.total_steps === 8) {
      currentStepNum = s.data.step;
    } else if (s.status === RUNTIME_STATUS.READY) {
      currentStepNum = 8;
    }

    // Phase 1 (Steps 0-3): Show generic message in the same container structure
    // This prevents layout jumps when transitioning to Step 4.
    if (currentStepNum < 4) {
      return html`
        <div class="status-area">
          <div
            class="loading-text"
            style="display: flex; flex-direction: column; align-items: center; text-align: center; gap: 0.8rem;"
          >
            ${this.getStatusMessage()}
          </div>
          ${this.renderProgressBar()}
        </div>
      `;
    }

    // Step 8: Welcome
    if (currentStepNum === 8) {
      return html`
        <div class="status-area welcome-phase">
          <div class="loading-text welcome-text">${INIT_MESSAGES.WELCOME}</div>
        </div>
      `;
    }

    // Steps 4-7: Detailed List
    const showElapsed = this._elapsedMs > INIT_TIMING.LONG_WAIT_THRESHOLD_MS && currentStepNum >= 6;

    return html`
      <div class="boot-list">
        ${BOOT_STEPS.filter(step => step.step >= 4 && step.step < 8).map(step => {
          const isCompleted = step.step < currentStepNum;
          const isCurrent = step.step === currentStepNum;

          return html`
            <div class="boot-step ${isCompleted ? "completed" : ""} ${isCurrent ? "current" : ""}">
              <div class="step-icon">
                ${isCurrent
                  ? html``
                  : html`
                      <div class="icon-stack">
                        <span class="pending-box">☐</span>
                        ${isCompleted
                          ? html`
                              <svg class="checkmark-svg" viewBox="0 0 24 24">
                                <path class="checkmark-path" d="M5 13l4 4L19 7" />
                              </svg>
                            `
                          : ""}
                      </div>
                    `}
              </div>
              <div class="step-label">${step.label}</div>
            </div>
          `;
        })}
      </div>
      ${showElapsed
        ? html`<div class="elapsed-timer">${this._formatElapsed(this._elapsedMs)}</div>`
        : ""}
    `;
  }

  private renderProgressBar() {
    if (!this._showProgressBar || this.suppressStatus) return html``;

    const s = this.status;
    let percentage = 0;
    let showBar = false;

    if (s.status === RUNTIME_STATUS.SYNCING) {
      percentage = Math.round((s.data.step / s.data.total_steps) * 100);
      showBar = true;
    } else if (
      [
        RUNTIME_STATUS.LAIR_READY,
        RUNTIME_STATUS.CONDUCTOR_STARTING,
        RUNTIME_STATUS.APP_INSTALLING,
      ].includes(s.status as any)
    ) {
      percentage = 5;
      showBar = true;
    } else if (s.status === RUNTIME_STATUS.READY) {
      percentage = 100;
      showBar = true;
    }

    return showBar
      ? html`
          <div class="progress-container">
            <div class="progress-bar" style="width: ${percentage}%"></div>
          </div>
        `
      : html``;
  }

  // Helper to return a releveant status message based on the tauri/backend runtime status
  private getStatusMessage() {
    const s = this.status;
    switch (s.status) {
      case RUNTIME_STATUS.STARTING:
        return INIT_MESSAGES.INITIALIZING_ENVIRONMENT;
      case RUNTIME_STATUS.LAIR_READY:
        return INIT_MESSAGES.LAIR_KEYSTORE_READY;
      case RUNTIME_STATUS.CONDUCTOR_STARTING:
        return INIT_MESSAGES.STARTING_CONDUCTOR;
      case RUNTIME_STATUS.CONDUCTOR_ERROR:
        return html`<div class="error">${getCopy("boot-conductor-error")} ${s.data}</div>`;
      case RUNTIME_STATUS.APP_INSTALLING:
        return INIT_MESSAGES.INSTALLING_APP;
      case RUNTIME_STATUS.APP_INSTALLATION_ERROR:
        return html`<div class="error">${getCopy("boot-installation-error")} ${s.data}</div>`;
      case RUNTIME_STATUS.HC_AUTH_REQUIRED:
        return getCopy("boot-verifying-identity");
      case RUNTIME_STATUS.HC_AUTH_FAILED:
        return html`<div class="error">
          ${getCopy("boot-network-auth-failed")} ${s.data?.error ?? getCopy("unknown-error")}
        </div>`;
      case RUNTIME_STATUS.SYNCING:
        return s.data.message;
      case RUNTIME_STATUS.READY:
        return INIT_MESSAGES.SYSTEM_READY;
      case RUNTIME_STATUS.ERROR:
        return html`<div class="error">${getCopy("boot-error-prefix")} ${s.data}</div>`;
      default:
        return INIT_MESSAGES.CONNECTING;
    }
  }
}
