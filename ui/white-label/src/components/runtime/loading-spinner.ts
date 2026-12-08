import { LitElement, css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { IS_CIRCULO_RELEASE, INIT_MESSAGES } from "../../utils/conts";
import { sharedVars } from "../../styles/global-vars";
import { translucentOverlayStyles } from "../../styles/runtime-boot.styles";
import "./network-stats-bar";
import "./p2p-banner";

@customElement("loading-spinner")
export class LoadingSpinner extends LitElement {
  /** Empty means "whatever Loading says in the current locale", resolved at render. */
  @property({ type: String }) message = "";
  @property({ type: Object }) status: any = null; // Optional detailed status
  @property({ type: String }) size = "normal"; // "small", "normal", "large"
  @property({ type: Boolean }) isRetrying = false; // New property

  static override styles = [
    sharedVars,
    translucentOverlayStyles,
    css`
      /* Brand Colors */
      :host {
        --init-text-color: var(--unyt-table-header-bg);
        --init-primary-color: var(--sl-color-primary-600);

        display: flex;
        justify-content: center;
        align-items: center;
        width: 100vw;
        height: 100vh;
        min-height: 100vh;
        position: fixed;
        top: 0;
        left: 0;
        background-color: var(--sl-color-neutral-700);
        z-index: 9999;
        --brand-purple-dark: #340082;
        --brand-purple: var(--init-primary-color);
        --brand-teal: var(--unyt-accept-color);
        --brand-light: var(--unyt-accept-color);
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

      /* When used inline (not as main loading screen) */
      :host([inline]) {
        position: relative;
        width: 100%;
        height: 100%;
        min-height: 200px;
        z-index: auto;
      }

      .loading-container {
        position: relative;
        display: flex;
        justify-content: center;
        align-items: center;
        width: var(--container-size, 120px);
        height: var(--container-size, 120px);
        z-index: 2;
      }

      .logo {
        position: absolute;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%) translateY(4px);
        z-index: 2;
        width: var(--logo-size, 80px);
        height: var(--logo-size, 80px);
        opacity: 0.9;
        filter: brightness(1.1);
        display: flex;
        justify-content: center;
        align-items: center;
      }

      /* Size variants */
      :host([size="small"]) {
        --container-size: 80px;
        --logo-size: 50px;
        --ring-size: 80px;
        --inner-glow-size: 65px;
        --outer-glow-size: 95px;
        --text-size: 12px;
        --text-offset: -30px;
        min-height: 120px;
      }

      :host([size="normal"]) {
        --container-size: 120px;
        --logo-size: 80px;
        --ring-size: 120px;
        --inner-glow-size: 100px;
        --outer-glow-size: 140px;
        --text-size: 14px;
        --text-offset: -40px;
        min-height: 200px;
      }

      :host([size="large"]) {
        --container-size: 160px;
        --logo-size: 110px;
        --ring-size: 160px;
        --inner-glow-size: 135px;
        --outer-glow-size: 180px;
        --text-size: 16px;
        --text-offset: -50px;
        min-height: 280px;
      }

      .logo sl-icon {
        width: 100%;
        height: 100%;
        font-size: var(--logo-size, 80px);
        display: flex;
        justify-content: center;
        align-items: center;
      }

      /* Ensure both logos are perfectly centered */
      .logo sl-icon[name="circulo-logo"],
      .logo sl-icon[name="logo"] {
        width: 100%;
        height: 100%;
        object-fit: contain;
        object-position: center;
      }

      /* Brand Colors */
      .glow-ring {
        position: absolute;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        width: var(--ring-size, 120px);
        height: var(--ring-size, 120px);
        border-radius: 50%;
        background: conic-gradient(
          from 0deg,
          transparent 0deg,
          rgba(52, 0, 130, 0.8) 90deg,
          /* --primary-purple-dark */ rgba(8, 79, 162, 0.8) 180deg,
          /* --primary-purple */ rgba(2, 180, 179, 0.8) 270deg,
          /* --primary-teal */ transparent 360deg
        );
        animation: rotate 2s linear infinite;
        z-index: 1;
      }

      .glow-ring::before {
        content: "";
        position: absolute;
        top: 2px;
        left: 2px;
        right: 2px;
        bottom: 2px;
        background: var(--sl-color-neutral-700);
        border-radius: 50%;
        z-index: -1;
      }

      /* Brand Colors */
      .inner-glow {
        position: absolute;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        width: var(--inner-glow-size, 100px);
        height: var(--inner-glow-size, 100px);
        border-radius: 50%;
        background: radial-gradient(
          circle,
          rgba(8, 79, 162, 0.12) 0%,
          /* --primary-purple with opacity */ rgba(2, 180, 179, 0.08) 50%,
          /* --primary-teal with opacity */ transparent 100%
        );
        animation: pulse 2s ease-in-out infinite alternate;
        z-index: 0;
      }

      /* Brand Colors */
      .outer-glow {
        position: absolute;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        width: var(--outer-glow-size, 140px);
        height: var(--outer-glow-size, 140px);
        border-radius: 50%;
        background: radial-gradient(
          circle,
          transparent 60%,
          rgba(52, 0, 130, 0.06) 70%,
          /* --primary-purple-dark with opacity */ rgba(178, 214, 128, 0.04) 85%,
          /* --primary-light with opacity */ transparent 100%
        );
        animation: pulse 3s ease-in-out infinite alternate;
        z-index: 0;
      }

      .loading-text {
        position: absolute;
        bottom: var(--text-offset, -40px);
        left: 50%;
        transform: translateX(-50%);
        color: var(--sl-color-neutral-300);
        font-size: var(--text-size, 14px);
        font-weight: 500;
        letter-spacing: 0.5px;
        animation: fade 2s ease-in-out infinite alternate;
        white-space: nowrap;
      }

      .progress-container-spinner {
        position: absolute;
        bottom: calc(var(--text-offset, -40px) - 15px);
        left: 50%;
        transform: translateX(-50%);
        width: 120px;
        height: 4px;
        background: rgba(255, 255, 255, 0.1);
        border-radius: 2px;
        overflow: hidden;
      }

      .progress-bar-spinner {
        height: 100%;
        background: var(--init-primary-color);
        transition: width 0.3s ease;
      }

      @keyframes rotate {
        from {
          transform: translate(-50%, -50%) rotate(0deg);
        }
        to {
          transform: translate(-50%, -50%) rotate(360deg);
        }
      }

      @keyframes pulse {
        0% {
          opacity: 0.4;
          transform: translate(-50%, -50%) scale(0.95);
        }
        100% {
          opacity: 0.8;
          transform: translate(-50%, -50%) scale(1.05);
        }
      }

      @keyframes fade {
        0% {
          opacity: 0.6;
        }
        100% {
          opacity: 1;
        }
      }

      /* Enhanced retry state with brand colors */
      :host([isRetrying]) .glow-ring {
        animation: rotate 1s linear infinite; /* Faster rotation for retry */
        background: conic-gradient(
          from 0deg,
          transparent 0deg,
          rgba(178, 214, 128, 0.9) 90deg,
          /* --primary-light (more vibrant for retry) */ rgba(2, 180, 179, 0.9) 180deg,
          /* --primary-teal (more vibrant for retry) */ rgba(8, 79, 162, 0.9) 270deg,
          /* --primary-purple (more vibrant for retry) */ transparent 360deg
        );
      }

      :host([isRetrying]) .inner-glow {
        background: radial-gradient(
          circle,
          rgba(178, 214, 128, 0.15) 0%,
          /* --primary-light for retry state */ rgba(2, 180, 179, 0.1) 50%,
          /* --primary-teal for retry state */ transparent 100%
        );
        animation: pulse 1.5s ease-in-out infinite alternate; /* Faster pulse */
      }

      :host([isRetrying]) .outer-glow {
        background: radial-gradient(
          circle,
          transparent 60%,
          rgba(2, 180, 179, 0.08) 70%,
          /* --primary-teal for retry state */ rgba(178, 214, 128, 0.05) 85%,
          /* --primary-light for retry state */ transparent 100%
        );
      }

      /* Responsive adjustments */
      @media (max-width: 768px) {
        :host([size="normal"]) {
          --container-size: 100px;
          --logo-size: 65px;
          --ring-size: 100px;
          --inner-glow-size: 85px;
          --outer-glow-size: 120px;
          --text-size: 12px;
          --text-offset: -35px;
        }

        :host([size="large"]) {
          --container-size: 120px;
          --logo-size: 80px;
          --ring-size: 120px;
          --inner-glow-size: 100px;
          --outer-glow-size: 140px;
          --text-size: 14px;
          --text-offset: -40px;
        }
      }

      @media (max-width: 480px) {
        :host([size="large"]) {
          --container-size: 100px;
          --logo-size: 65px;
          --ring-size: 100px;
          --inner-glow-size: 85px;
          --outer-glow-size: 120px;
          --text-size: 12px;
          --text-offset: -35px;
        }
      }

      /* Handle very small screens and low height devices */
      @media (max-height: 500px) {
        :host([size="large"]) {
          --container-size: 80px;
          --logo-size: 50px;
          --ring-size: 80px;
          --inner-glow-size: 65px;
          --outer-glow-size: 95px;
          --text-size: 11px;
          --text-offset: -30px;
        }
      }

      /* Landscape orientation on small devices */
      @media (max-height: 600px) and (orientation: landscape) {
        :host([size="large"]) {
          --container-size: 90px;
          --logo-size: 60px;
          --ring-size: 90px;
          --inner-glow-size: 75px;
          --outer-glow-size: 110px;
          --text-size: 12px;
          --text-offset: -32px;
        }
      }

      .connection-footer-container {
        position: absolute;
        bottom: 20px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 10001;
      }

      @media (max-width: 768px) {
        .connection-footer-container {
          bottom: 10px;
        }
      }
    `,
  ];

  override connectedCallback() {
    super.connectedCallback();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
  }

  override render() {
    const displayMessage =
      this.status?.data?.message || this.status?.message || this.message || INIT_MESSAGES.LOADING;

    return html`
      <div class="translucent-overlay"></div>
      <div class="loading-container">
        <div class="glow-ring"></div>
        <div class="logo">
          ${IS_CIRCULO_RELEASE()
            ? html`<sl-icon name="circulo-logo" library="unyt"></sl-icon>`
            : html`<sl-icon name="logo" library="unyt"></sl-icon>`}
        </div>
        <div class="loading-text">${displayMessage}</div>
        ${this.renderProgressBar()}
      </div>
      ${!this.hasAttribute("inline") ? html`<p2p-banner></p2p-banner>` : ""}
    `;
  }

  private renderProgressBar() {
    if (!this.status || this.status.status !== "Syncing") return html``;

    const { step, total_steps } = this.status.data;
    const percentage = Math.round((step / total_steps) * 100);

    return html`
      <div class="progress-container-spinner">
        <div class="progress-bar-spinner" style="width: ${percentage}%"></div>
      </div>
    `;
  }
}
