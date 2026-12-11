import { css } from "lit";
import { visuallyHidden } from "../../styles/visually-hidden";

/**
 * Shared layout for system / lane wizards: overlay, card, header, body column, main scroll, footer.
 * Use with `<wizard-frame>`. Step rail styles live in `wizard-step-nav`.
 */
export const wizardShellFrameStyles = css`
  .wizard-overlay {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background: rgba(0, 0, 0, 0.65);
    backdrop-filter: blur(4px);
    -webkit-backdrop-filter: blur(4px);
    display: flex;
    justify-content: center;
    align-items: center;
    z-index: 10000;
  }

  dialog.wizard-overlay {
    position: fixed;
    inset: 0;
    width: 100vw;
    height: 100vh;
    max-width: 100vw;
    max-height: 100vh;
    margin: 0;
    padding: 0;
    border: none;
    background: transparent;
    display: flex;
    justify-content: center;
    align-items: center;
    box-sizing: border-box;
    z-index: 10000;
  }

  dialog.wizard-overlay::backdrop {
    background: rgba(0, 0, 0, 0.65);
    backdrop-filter: blur(4px);
    -webkit-backdrop-filter: blur(4px);
  }

  .wizard-content {
    background: var(--sl-color-neutral-900);
    color: var(--sl-color-neutral-0);
    border-radius: var(--sl-border-radius-large);
    box-shadow: 0 10px 25px rgba(0, 0, 0, 0.3);
    width: 90%;
    max-width: 1200px;
    max-height: 90vh;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--sl-color-neutral-600);
    position: relative;
    margin-top: -50px;
    transition: all 1.2s ease-in-out;
    height: 750px;
    padding: 0;
    overflow: hidden;
    box-sizing: border-box;
  }

  .wizard-content.step-confirmation {
    height: 90vh;
  }

  .wizard-header {
    background: var(--sl-color-neutral-800);
    padding: var(--sl-spacing-large);
    border-bottom: 1px solid var(--sl-color-neutral-600);
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .wizard-header h2 {
    margin: 0;
    color: var(--sl-color-neutral-0);
    font-size: 24px;
    font-weight: 600;
  }

  .wizard-header .actions {
    display: flex;
    align-items: center;
    gap: var(--sl-spacing-small);
  }

  .close-button::part(base) {
    color: var(--sl-color-neutral-300);
    opacity: 0.9;
  }

  .close-button:hover::part(base) {
    color: var(--sl-color-neutral-0);
    opacity: 1;
  }

  .wizard-body {
    display: flex;
    flex: 1;
    overflow: hidden;
  }

  .wizard-main {
    flex: 1;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--sl-color-neutral-800);
    min-width: 0;
    position: relative;
  }

  .wizard-scroll-container {
    flex: 1;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
  }

  .wizard-scroll-container--padded {
    padding: var(--sl-spacing-x-large);
  }

  .wizard-footer {
    width: 100%;
    background: var(--sl-color-neutral-800);
    padding: var(--sl-spacing-medium) var(--sl-spacing-x-large);
    border-top: 1px solid var(--sl-color-neutral-600);
    display: flex;
    justify-content: flex-end;
    flex-shrink: 0;
    box-sizing: border-box;
  }

  .button-group {
    display: flex;
    gap: var(--sl-spacing-small);
    justify-content: flex-end;
  }

  .loading-container {
    display: flex;
    justify-content: center;
    align-items: center;
    height: 100%;
  }

  @media (max-width: 768px) {
    .wizard-overlay,
    dialog.wizard-overlay {
      align-items: flex-start;
    }

    .wizard-content {
      top: 10vh;
      width: 100%;
      height: 80%;
      max-width: none;
      max-height: none;
      border-radius: 0;
      margin-top: 0;
    }

    .wizard-content.step-confirmation {
      top: 0;
      height: 100%;
      padding-top: env(safe-area-inset-top, 0px);
      padding-bottom: env(safe-area-inset-bottom, 0px);
    }

    .wizard-body {
      flex-direction: column;
    }

    .wizard-main {
      max-height: none;
    }
  }
`;

/** Step rail: used only inside `wizard-step-nav`. */
export const wizardStepNavStyles = css`
  :host {
    display: block;
    flex-shrink: 0;
    align-self: stretch;
    min-height: 0;
  }

  .step-nav {
    width: 16rem;
    min-width: 250px;
    height: 100%;
    padding: var(--sl-spacing-large);
    border-right: 1px solid var(--sl-color-neutral-600);
    overflow-y: auto;
    background: var(--sl-color-neutral-700);
    position: relative;
    transition: width 0.4s ease;
    box-sizing: border-box;
  }

  .step-nav--interactive .step-item {
    cursor: pointer;
  }

  .step-nav--interactive .step-item.disabled {
    cursor: not-allowed;
    opacity: 0.5;
  }

  .active-indicator {
    position: absolute;
    top: var(--sl-spacing-large);
    left: var(--sl-spacing-large);
    width: calc(100% - 2 * var(--sl-spacing-large));
    height: 56px;
    background: var(--sl-color-primary-600);
    border: 1px solid var(--sl-color-primary-700);
    border-radius: var(--sl-border-radius-medium);
    transition: transform 0.4s cubic-bezier(0.4, 0, 0.2, 1);
    z-index: 0;
    pointer-events: none;
    transform: translateY(calc(var(--step-index, 0) * (56px + 12px)));
  }

  .step-item {
    display: flex;
    align-items: center;
    gap: var(--sl-spacing-small);
    padding: var(--sl-spacing-medium);
    margin-bottom: var(--sl-spacing-small);
    border-radius: var(--sl-border-radius-medium);
    transition: all 0.2s;
    position: relative;
    z-index: 1;
    height: 56px;
    box-sizing: border-box;
    cursor: default;
  }

  .step-number {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--sl-color-neutral-500);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 12px;
    font-weight: 600;
    transition: background-color 0.3s 0.2s;
  }

  .step-item.completed .step-number {
    background: var(--sl-color-success-600);
  }

  .step-item.active .step-number {
    background: rgba(255, 255, 255, 0.35);
    color: var(--sl-color-neutral-0);
  }

  .step-label {
    font-size: 14px;
    font-weight: 500;
    color: var(--sl-color-neutral-300);
  }

  .step-item.active .step-label {
    color: var(--sl-color-neutral-0);
    font-weight: 600;
  }

  .step-item.completed:not(.active) .step-label {
    color: var(--sl-color-neutral-200);
  }

  /* Pill / glide mode: muted inactive chips (same palette as row reference) */
  .step-nav:not(.step-nav--highlight-row) .step-item:not(.active) .step-label {
    color: var(--sl-color-neutral-400);
    font-weight: 500;
  }

  .step-nav:not(.step-nav--highlight-row) .step-item:not(.active) .step-number {
    background: var(--sl-color-neutral-600);
    color: var(--sl-color-neutral-400);
  }

  .step-nav:not(.step-nav--highlight-row) .step-item.completed:not(.active) .step-label {
    color: var(--sl-color-neutral-400);
  }

  .step-nav:not(.step-nav--highlight-row) .step-item.completed:not(.active) .step-number {
    background: var(--sl-color-success-600);
    color: var(--sl-color-neutral-0);
  }

  /*
   * Modal wizards (default): full-width primary bar on active step; muted slate for inactive (reference UI).
   * Pill/slider indicator omitted in this mode (wizard-step-nav render).
   */
  .step-nav--highlight-row .step-item.active {
    background: var(--sl-color-primary-600);
    border: 1px solid var(--sl-color-primary-700);
  }

  /* Light gray chip on blue (not pure white) */
  .step-nav--highlight-row .step-item.active .step-number {
    background: rgba(255, 255, 255, 0.35);
    color: var(--sl-color-neutral-0);
  }

  .step-nav--highlight-row .step-item.active .step-label {
    color: var(--sl-color-neutral-0);
    font-weight: 600;
  }

  /* Inactive / upcoming: desaturated gray label + chip */
  .step-nav--highlight-row .step-item:not(.active) .step-label {
    color: var(--sl-color-neutral-400);
    font-weight: 500;
  }

  .step-nav--highlight-row .step-item:not(.active) .step-number {
    background: var(--sl-color-neutral-600);
    color: var(--sl-color-neutral-400);
  }

  .step-nav--highlight-row .step-item.completed:not(.active) .step-label {
    color: var(--sl-color-neutral-400);
  }

  .step-nav--highlight-row .step-item.completed:not(.active) .step-number {
    background: var(--sl-color-success-600);
    color: var(--sl-color-neutral-0);
  }

  @media (max-width: 768px) {
    .step-nav {
      width: 100%;
      min-width: 0;
      height: auto;
      max-height: 140px;
      display: flex;
      flex-direction: row;
      flex-wrap: nowrap;
      padding: var(--sl-spacing-small);
      border-right: none;
      border-bottom: 1px solid var(--sl-color-neutral-600);
      overflow-x: auto;
      overflow-y: hidden;
      gap: 8px;
      justify-content: flex-start;
      align-items: stretch;
    }

    .step-item {
      flex: 0 0 100px;
      width: 100px;
      min-width: 100px;
      max-width: 100px;
      margin-bottom: 0 !important;
      height: auto !important;
      min-height: 70px;
      padding: var(--sl-spacing-x-small) !important;
      justify-content: flex-start;
      flex-direction: column;
      gap: 4px !important;
      text-align: center;
    }

    .step-label {
      display: block;
      font-size: 11px;
      line-height: 1.2;
      white-space: normal;
      overflow: visible;
      text-overflow: clip;
    }

    .active-indicator {
      top: var(--sl-spacing-small) !important;
      left: var(--sl-spacing-small) !important;
      width: 100px !important;
      height: calc(100% - 2 * var(--sl-spacing-small)) !important;
      transform: translate(calc(var(--step-index, 0) * (100px + 8px)), 0) !important;
    }
  }

  /* Every step fits as a numbered chip; the step's own heading names it on screen. */
  @media (max-width: 425px) {
    .step-nav {
      gap: 4px;
      overflow-x: visible;
    }

    .step-item {
      flex: 1 1 0;
      width: auto;
      min-width: 0;
      max-width: none;
      min-height: 44px;
      justify-content: center;
      align-items: center;
    }

    .step-item.active {
      background: var(--sl-color-primary-600);
      border-radius: var(--sl-border-radius-medium);
    }

    .step-label {
      ${visuallyHidden}
    }

    .active-indicator {
      display: none;
    }
  }
`;
