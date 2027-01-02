import { css } from "lit";

export const runtimeWindowStyles = css`
  :host {
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    width: 100%;
    height: 100%;
    position: fixed;
    top: 0;
    left: 0;
    background-color: #4f4f5e;
    color: var(--init-text-color);
    font-family: var(--sl-font-sans);
    overflow: hidden;
    z-index: 9999;
    animation: window-glow 6s ease-in-out infinite alternate;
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
    mask-image: radial-gradient(circle, transparent 35%, black 85%);
    -webkit-mask-image: radial-gradient(circle, transparent 35%, black 85%);
    z-index: -1;
    pointer-events: none;
  }
`;

export const fadedPatternStyles = css`
  .faded-pattern {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    /* background-image: var(--unyt-boot-bg-image); */
    background-size: var(--unyt-main-bg-size-large);
    background-repeat: repeat;
    mask-image: radial-gradient(circle, transparent 35%, black 85%);
    -webkit-mask-image: radial-gradient(circle, transparent 35%, black 85%);
    z-index: 0;
    pointer-events: none;
  }
`;

export const translucentOverlayStyles = css`
  .translucent-overlay {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background-color: rgba(68, 68, 75, 0.6);
    z-index: 1;
  }
`;

export const runtimeComponentStyles = css`
  :host {
    --init-text-color: var(--unyt-table-header-bg);
    --init-primary-color: var(--sl-color-primary-600);
  }

  @keyframes window-glow {
    0% {
      background-color: rgb(35, 35, 49);
    }
    100% {
      background-color: rgb(35, 35, 39);
    }
  }

  .modal-backdrop {
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: rgba(0, 0, 0, 0.5);
    backdrop-filter: blur(4px);
    z-index: 1000;
    transition:
      opacity 0.6s ease-out,
      backdrop-filter 0.6s ease-out;
  }

  .modal-backdrop.closing {
    opacity: 0;
    backdrop-filter: blur(0px);
    pointer-events: none;
  }

  .boot-container {
    position: relative;
    width: 100%;
    height: 100%;
    display: flex;
    justify-content: center;
    align-items: center;
    z-index: 2;
  }

  /* Scoped absolute positioning for splash screen only */
  .boot-container boot-logo-ring {
    position: absolute;
    top: 44%;
    left: 50%;
    transform: translate(-50%, -50%);
    z-index: 10;
  }

  .boot-container boot-status-display {
    position: absolute;
    top: calc(44% + 120px);
    left: 0;
    width: 100%;
    z-index: 5;
  }

  /* Default styles for logo ring in other contexts (like modals) */
  boot-logo-ring {
    display: flex;
    justify-content: center;
    width: 100%;
    z-index: 1;
  }

  .status-area {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 100%;
    min-height: var(--boot-status-min-height, 180px);
    justify-content: flex-start;
    gap: 10px;
  }

  .loading-container {
    position: relative;
    width: 240px;
    height: 240px;
    display: flex;
    justify-content: center;
    align-items: center;
    z-index: 5;
    transition: all 0.3s ease;
  }

  .loading-container.dimmed {
    opacity: 0.2;
    filter: brightness(0.5);
  }

  .logo {
    position: relative;
    z-index: 2;
    width: 160px;
    height: 160px;
    opacity: 0.9;
    display: flex;
    justify-content: center;
    align-items: center;
    /* Move title down slightly for better visual centering within the ring */
    transform: translateY(4px);
    transition: all 0.3s ease;
  }

  .logo img {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  .glow-ring {
    position: absolute;
    width: 220px;
    height: 220px;
    border-radius: 50%;
    background: conic-gradient(
      from 0deg,
      transparent 0deg,
      rgba(52, 0, 130, 0.8) 90deg,
      rgba(8, 79, 162, 0.8) 180deg,
      rgba(2, 180, 179, 0.8) 270deg,
      transparent 360deg
    );
    animation: rotate 2s linear infinite;
    z-index: 1;
    /* Use mask to create a true ring with transparent center */
    -webkit-mask: radial-gradient(circle, transparent 68%, black 69%);
    mask: radial-gradient(circle, transparent 68%, black 69%);
  }

  .loading-text {
    color: var(--init-text-color);
    font-size: 16px;
    font-weight: 500;
    letter-spacing: 0.5px;
    text-align: center;
    white-space: nowrap;
    width: 100%;
    min-height: 24px;
    margin: 0;
  }

  @keyframes rotate {
    from {
      transform: rotate(0deg);
    }
    to {
      transform: rotate(360deg);
    }
  }

  @keyframes pulse {
    0% {
      opacity: 0.4;
      transform: scale(0.95);
    }
    100% {
      opacity: 0.8;
      transform: scale(1.05);
    }
  }

  .connection-footer-container {
    position: absolute;
    bottom: calc(20px + var(--app-safe-area-bottom));
    left: 50%;
    transform: translateX(-50%);
    z-index: 10001;
  }

  .error {
    color: var(--init-text-color);
    white-space: pre-line;
  }

  .progress-container {
    width: 240px;
    height: 6px;
    background: rgba(255, 255, 255, 0.1);
    border-radius: 3px;
    overflow: hidden;
    margin-top: 4px;
    position: relative;
  }

  .progress-bar {
    height: 100%;
    background: var(--init-primary-color);
    transition: width 0.3s ease;
  }

  .progress-text {
    position: absolute;
    top: 10px;
    left: 50%;
    transform: translateX(-50%);
    font-size: 10px;
    color: var(--init-text-color);
    opacity: 0.8;
  }

  .modal-container {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 16px;
    min-height: 400px;
    background: rgba(0, 0, 0, 0.4);
    padding: 24px;
    border-radius: var(--sl-border-radius-medium);
    border: 1px solid rgba(255, 255, 255, 0.1);
    width: 90%;
    max-width: 450px;
    box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
    z-index: 1100;
    transition:
      opacity 0.6s ease-out,
      transform 0.6s ease-out;
  }

  @media (max-width: 425px) {
    .modal-container {
      box-sizing: border-box;
    }
  }

  .modal-container.closing {
    opacity: 0;
    transform: translate(-50%, -45%);
    pointer-events: none;
  }

  .modal-container p {
    margin: 0;
    font-size: 16px;
    line-height: 1.5;
    text-align: center;
    color: var(--init-text-color);
  }

  .password-prompt {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
  }

  .password-prompt input {
    background: rgba(0, 0, 0, 0.2);
    border: 1px solid rgba(255, 255, 255, 0.1);
    padding: 8px 12px;
    border-radius: var(--sl-border-radius-medium);
    color: var(--init-text-color);
    text-align: center;
    width: 240px;
  }

  .button-group {
    display: flex;
    gap: 16px;
    margin-top: 8px;
  }

  .error-feedback {
    color: #ff4d4d;
    font-size: 12px;
    font-weight: 600;
    margin-top: -4px;
    margin-bottom: 4px;
  }

  .success-feedback {
    color: #4caf50;
    font-size: 12px;
    font-weight: 600;
    margin-top: -4px;
    margin-bottom: 4px;
  }

  .accept-button {
    background: var(--init-primary-color);
    color: white;
    border: none;
    padding: 8px 20px;
    border-radius: var(--sl-border-radius-medium);
    font-weight: 600;
    cursor: pointer;
    font-size: 14px;
    transition: background 0.2s;
  }

  .accept-button:hover {
    background: #074791;
  }

  .accept-button:disabled {
    opacity: 0.6;
    cursor: not-allowed;
    background: var(--sl-color-primary-600);
  }

  .decline-button {
    background: rgba(255, 255, 255, 0.1);
    color: white;
    border: 1px solid rgba(255, 255, 255, 0.2);
    padding: 8px 24px;
    border-radius: var(--sl-border-radius-medium);
    font-weight: 600;
    cursor: pointer;
    font-size: 14px;
    transition: all 0.2s;
  }

  .decline-button:hover {
    background: rgba(255, 255, 255, 0.2);
  }

  .decline-button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
    pointer-events: none;
  }

  .restore-link {
    min-height: 44px;
    padding: 0 8px;
    background: none;
    border: none;
    color: rgba(255, 255, 255, 0.55);
    font-size: 13px;
    cursor: pointer;
    text-decoration: underline;
    text-underline-offset: 3px;
    transition: color 0.2s;
  }

  .restore-link:hover {
    color: rgba(255, 255, 255, 0.85);
  }

  .restore-link:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
`;
