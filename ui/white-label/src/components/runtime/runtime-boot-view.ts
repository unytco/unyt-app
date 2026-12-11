import { LitElement, html, css } from "lit";
import { customElement, state, property, query } from "lit/decorators.js";
import { invoke } from "@tauri-apps/api/core";
import { RUNTIME_STATUS, BACKEND_COMMANDS, isAccountStatus } from "../../types/runtime";
import {
  runtimeComponentStyles,
  runtimeWindowStyles,
  translucentOverlayStyles,
} from "../../styles/runtime-boot.styles";
import "./boot-logo-ring";
import "./boot-status-display";
import "./joining-view";
import "./lair-password-prompt";
import "./keystore-restore-flow";
import "./account-status-view";
import "./p2p-banner";
import "./network-stats-bar";
import "../network/network-dashboard";
import { LairPasswordPrompt } from "./lair-password-prompt";
import { SignalWatcher } from "@tnesh-stack/signals";

import { tauriBridgeService } from "../../services/client/tauri-bridge-service";
import { connectionService } from "../../services/client/connection-service";
import { networkManager } from "../../services/client/network-manager";
import { sharedVars } from "../../styles/global-vars";
import { withTimeout } from "../../utils/with-timeout";
import { readBootJoin } from "../../utils/pending-join-store";
import { getCopy } from "../../copy/copy";

/** Bound the Retry IPC so a hung `retry_network_setup` re-enables the button instead of
 * sticking on "Retrying…" (mirrors the onboarding `_withTimeout` + bounded-retry pattern). */
const NETWORK_RETRY_TIMEOUT_MS = 8000;

const RESTORE_RUNS_THROUGH = new Set<string>([
  RUNTIME_STATUS.LAIR_AWAITING_PASSWORD,
  RUNTIME_STATUS.LAIR_READY,
  RUNTIME_STATUS.CONDUCTOR_STARTING,
  RUNTIME_STATUS.APP_INSTALLING,
  RUNTIME_STATUS.SYNCING,
]);

@customElement("runtime-boot-view")
export class RuntimeBootView extends SignalWatcher(LitElement) {
  @property({ type: Object }) public status?: any;
  @property({ type: Boolean }) public showBanner = false;
  @property({ type: String, reflect: true }) public viewMode: "splash" | "main" = "splash";
  /** Set only by the splash window, which holds the boot commands alone. First-run setup
   * and any join but hc-auth's belong to the main window, so the splash shows the boot status
   * for them. */
  @property({ type: Boolean }) public inSplashWindow = false;

  @state() private _isUnlocking = false;
  @state() private _networkRetrying = false;
  /** The restore flow renders here, not in the lair prompt, because the prompt renders nothing
   * once the boot that restore_account starts moves the status on. */
  @state() private _restoring = false;

  @query("lair-password-prompt") private _passwordPrompt?: LairPasswordPrompt;

  static override styles = [
    sharedVars,
    runtimeComponentStyles,
    runtimeWindowStyles,
    translucentOverlayStyles,
    css`
      :host {
        height: 100%;
        width: 100%;
      }

      /* Isolated so the boot screen's own layers, such as the stats bar, stay under app dialogs. */
      :host([viewmode="main"]) {
        position: relative;
        top: auto;
        left: auto;
        z-index: auto;
        isolation: isolate;
        border-radius: 12px;
        overflow: hidden;
      }

      :host([viewmode="main"]) .logs-toggle {
        position: absolute;
      }

      .preload-timeout {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 1rem;
        margin-top: 1.5rem;
        animation: quick-fade-in 0.4s ease-out forwards;
      }

      .preload-timeout-message {
        font-size: 16px;
        color: rgba(255, 255, 255, 0.7);
        text-align: center;
      }

      /* The splash status line's place under the ring: top matches .boot-container boot-status-display. */
      .below-ring {
        position: absolute;
        top: calc(44% + 120px);
        left: 0;
        width: 100%;
        padding: 0 16px;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        align-items: center;
        z-index: 5;
      }

      .below-ring boot-status-display {
        position: static;
        --boot-status-min-height: 0;
      }

      .retry-button {
        min-height: 44px;
        padding: 0.6rem 1.6rem;
        border: 1px solid rgba(255, 255, 255, 0.25);
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
        transition:
          background 0.2s ease,
          border-color 0.2s ease;
      }

      .retry-button:hover {
        background: rgba(255, 255, 255, 0.15);
        border-color: rgba(255, 255, 255, 0.4);
      }

      @keyframes quick-fade-in {
        from {
          opacity: 0;
          transform: translateY(4px);
        }
        to {
          opacity: 1;
          transform: translateY(0);
        }
      }
    `,
  ];

  get currentStatus() {
    // Prefer the unified boot status from the store if available
    // This includes frontend sync steps (getting DNA, etc.)
    const storeBoot = connectionService.unytStore?.boot.get();
    if (storeBoot && storeBoot.isInitializing) {
      return storeBoot.status;
    }
    // Fall back to the raw backend status from the tauri bridge service
    return tauriBridgeService.state.get()?.status;
  }

  async handleUnlock(e: CustomEvent<{ password?: string }>) {
    const { password } = e.detail;
    if (password === undefined) return;

    this._isUnlocking = true;
    try {
      await invoke(BACKEND_COMMANDS.UNLOCK_LAIR, { password });
      this._isUnlocking = false;
      this._passwordPrompt?.resetState();
    } catch (e) {
      console.error("Failed to unlock vault:", e);
      this._isUnlocking = false;
      this._passwordPrompt?.setError(getCopy("lair-incorrect-password"));
    }
  }

  private _handleRetry() {
    this.dispatchEvent(new CustomEvent("retry-preload", { bubbles: true, composed: true }));
  }

  /** Retry after a NetworkUnreachable stall: ask the backend to re-resolve the first
   * screen (picker / dashboard) so the user can re-attempt the install. Bounded so a hung
   * IPC re-enables the button rather than sticking on "Retrying…". On success the backend
   * emits the new status and this view is replaced by the resolved screen. */
  private async _handleNetworkRetry() {
    if (this._networkRetrying) return;
    this._networkRetrying = true;
    try {
      await withTimeout(
        invoke(BACKEND_COMMANDS.RETRY_NETWORK_SETUP),
        NETWORK_RETRY_TIMEOUT_MS,
        "retry_network_setup"
      );
    } catch (e) {
      console.error("[runtime-boot-view] network retry failed:", e);
    } finally {
      this._networkRetrying = false;
    }
  }

  private _handleAuthVerificationComplete() {
    // Restart already handled by _completeAuthOnly in joining-view
  }

  override willUpdate() {
    const s = this.status || this.currentStatus;
    if (this._restoring && s && !RESTORE_RUNS_THROUGH.has(s.status)) this._restoring = false;
  }

  override render() {
    const s = this.status || this.currentStatus;
    if (!s) return html`<loading-spinner></loading-spinner>`;

    if (this._restoring) {
      return html`
        <div class="translucent-overlay"></div>
        <keystore-restore-flow
          @restore-closed=${() => (this._restoring = false)}
        ></keystore-restore-flow>
      `;
    }

    if (isAccountStatus(s)) {
      return html`
        <div class="translucent-overlay"></div>
        <account-status-view .status=${s}></account-status-view>
      `;
    }

    if (s?.status === RUNTIME_STATUS.HC_AUTH_FAILED) {
      return html`
        <div class="translucent-overlay"></div>
        <div class="boot-container">
          <boot-logo-ring></boot-logo-ring>
          <div class="below-ring">
            <boot-status-display
              .status=${{
                status: RUNTIME_STATUS.ERROR,
                data: `${getCopy("boot-network-authorization-failed")} ${
                  s.data?.error || getCopy("unknown-error")
                }`,
              }}
              .viewMode=${this.viewMode}
            ></boot-status-display>
            <div class="preload-timeout">
              <div class="preload-timeout-message">${getCopy("boot-agent-key-blocked")}</div>
              <button class="retry-button" @click=${this._handleRetry}>${getCopy("retry")}</button>
            </div>
          </div>
        </div>
      `;
    }

    if (s?.status === RUNTIME_STATUS.NETWORK_UNREACHABLE) {
      return html`
        <div class="translucent-overlay"></div>
        <div class="boot-container">
          <boot-logo-ring></boot-logo-ring>
          <div class="below-ring">
            <div class="preload-timeout">
              <div class="preload-timeout-message">${getCopy("boot-network-unreachable")}</div>
              <button
                class="retry-button"
                data-testid="unyt-network-unreachable-retry"
                ?disabled=${this._networkRetrying}
                @click=${this._handleNetworkRetry}
              >
                ${this._networkRetrying ? getCopy("retrying") : getCopy("retry")}
              </button>
            </div>
          </div>
        </div>
      `;
    }

    if (s?.status === RUNTIME_STATUS.HC_AUTH_REQUIRED) {
      const pending = readBootJoin(s.data.agent_key, s.data.joining_service_url);
      return html`
        <joining-view
          .agentKey=${s.data.agent_key}
          .joiningServiceUrl=${s.data.joining_service_url}
          .authOnly=${true}
          .resume=${pending !== null}
          .prefillEmail=${pending?.email ?? ""}
          @auth-verification-complete=${this._handleAuthVerificationComplete}
        ></joining-view>
      `;
    }

    if (s?.status === RUNTIME_STATUS.NETWORK_SETUP_REQUIRED && !this.inSplashWindow) {
      networkManager.setSetupData(s.data.agent_key);
      return html` <network-dashboard ?isFirstLaunch=${true}></network-dashboard> `;
    }

    if (s?.status === RUNTIME_STATUS.JOINING_REQUIRED && !this.inSplashWindow) {
      return html`
        <joining-view .agentKey=${s.data.agent_key} .joiningServiceUrl=${""}></joining-view>
      `;
    }

    const isLairPrompt =
      s.status === RUNTIME_STATUS.LAIR_AWAITING_PASSWORD ||
      s.status === RUNTIME_STATUS.LAIR_INVALID_PASSWORD;

    const isSessionFresh = sessionStorage.getItem("unyt-session-setup-complete") !== "true";
    const isPreloadTimeout = s?.data?.preloadTimedOut === true;

    return html`
      <div class="translucent-overlay"></div>
      <lair-password-prompt
        .status=${s}
        .isUnlocking=${this._isUnlocking}
        @unlock=${this.handleUnlock}
        @restore-from-backup=${() => (this._restoring = true)}
      ></lair-password-prompt>

      <div class="boot-container">
        ${!isLairPrompt ? html`<boot-logo-ring></boot-logo-ring>` : ""}
        <boot-status-display
          .status=${s}
          .viewMode=${this.viewMode}
          .suppressStatus=${!isSessionFresh}
        ></boot-status-display>

        ${isPreloadTimeout
          ? html`
              <div class="preload-timeout">
                <div class="preload-timeout-message">${getCopy("boot-loading-slow")}</div>
                <button class="retry-button" @click=${this._handleRetry}>
                  ${getCopy("retry")}
                </button>
              </div>
            `
          : ""}
      </div>

      ${this.showBanner ? html`<p2p-banner ?hidden=${isLairPrompt}></p2p-banner>` : ""}
      <network-stats-bar class="connection-footer-container"></network-stats-bar>
    `;
  }
}
