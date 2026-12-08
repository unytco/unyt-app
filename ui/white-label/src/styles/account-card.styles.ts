import { css } from "lit";

export const accountCardStyles = css`
  :host {
    position: fixed;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1100;
  }

  .card {
    display: flex;
    flex-direction: column;
    gap: 16px;
    width: 440px;
    max-width: calc(90vw - 72px);
    padding: 36px;
    background: rgba(0, 0, 0, 0.5);
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 12px;
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
    color: #d1d1d4;
    font-family: var(--sl-font-sans);
  }

  h2 {
    margin: 0;
    font-size: 20px;
    font-weight: 600;
    line-height: 1.3;
    color: #fff;
  }

  .box {
    margin: 0;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 8px;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 14px;
    line-height: 1.45;
    color: #fff;
  }

  .icon {
    flex: none;
    width: 20px;
    height: 20px;
  }

  .spinner,
  .pending-mark {
    flex: none;
    box-sizing: border-box;
    width: 17px;
    height: 17px;
    margin: 0 1.5px;
    border-radius: 50%;
  }

  .spinner {
    border: 2px solid rgba(80, 143, 215, 0.25);
    border-top-color: #508fd7;
    animation: spin 0.8s linear infinite;
  }

  .pending-mark {
    border: 1.5px solid rgba(255, 255, 255, 0.35);
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .spinner {
      animation-duration: 2.4s;
    }
  }

  .note {
    margin: 0;
    font-size: 13px;
    line-height: 1.4;
    color: rgba(255, 255, 255, 0.7);
  }

  .note.error {
    color: #fecaca;
  }

  .actions {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  button {
    min-height: 44px;
    padding: 10px 20px;
    border-radius: 6px;
    font-size: 14px;
    font-weight: 600;
    color: #fff;
    cursor: pointer;
    transition: background 0.2s;
  }

  button.primary {
    background: #084fa2;
    border: none;
  }

  button.primary:hover:not(:disabled) {
    background: #0a5fbe;
  }

  button.secondary {
    background: rgba(255, 255, 255, 0.1);
    border: 1px solid rgba(255, 255, 255, 0.2);
  }

  button.secondary:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.15);
  }

  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  button:focus-visible {
    outline: 2px solid #6db3f8;
    outline-offset: 2px;
  }
`;
