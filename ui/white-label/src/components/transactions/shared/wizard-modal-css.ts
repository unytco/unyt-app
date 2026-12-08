import { css } from "lit";

/** The dialog, wizard steps, amount row and footer of the transfer-out modal, for every modal
 * built on its layout. */
export const wizardModalStyles = css`
  sl-dialog::part(panel) {
    min-width: 700px;
    background: var(--gray-0);
    border-radius: 16px !important;
    box-shadow:
      0 8px 32px rgba(0, 0, 0, 0.08),
      0 2px 8px rgba(0, 0, 0, 0.04);
  }

  sl-dialog::part(header) {
    background-color: var(--gray-0);
    border-radius: 16px 16px 0 0;
    border-bottom: none;
    text-align: left;
  }

  [slot="label"] {
    padding-left: var(--sl-spacing-small);
  }

  [slot="label"] > div:first-child {
    font-size: var(--sl-font-size-x-large);
    font-weight: var(--sl-font-weight-bold);
    letter-spacing: var(--sl-letter-spacing-dense);
    line-height: var(--sl-line-height-denser);
    color: var(--sl-color-neutral-900);
  }

  sl-alert[variant="error"]::part(base) {
    background-color: #7f1d1d;
    border-color: #991b1b;
    color: #fef2f2;
  }

  sl-alert[variant="error"]::part(close-button) {
    color: #fef2f2;
  }

  sl-alert[variant="error"] sl-icon {
    color: #fca5a5;
  }

  sl-dialog::part(body) {
    background-color: var(--gray-0);
    padding: 0.75em 1.5em;
  }

  sl-dialog::part(footer) {
    background-color: var(--gray-0);
    border-radius: 0 0 16px 16px;
    border-top: none;
  }

  .modal-description {
    color: var(--gray-5);
    font-size: var(--sl-font-size-small);
    font-weight: var(--sl-font-weight-light);
    letter-spacing: var(--sl-letter-spacing-normal);
  }

  .form-content {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
    padding: 1rem 0;
  }

  .wizard-layout {
    display: flex;
    flex-direction: column;
    gap: 2rem;
  }

  .wizard-section {
    transition: color 0.3s ease;
  }

  .section-active {
    color: var(--sl-color-neutral-900);
  }

  .section-inactive {
    color: var(--sl-color-neutral-500);
  }

  .form-group {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .form-group label {
    font-weight: 600;
    color: inherit;
  }

  .form-group label.field-disabled {
    color: var(--sl-color-neutral-400);
  }

  .form-text {
    font-size: 0.875rem;
    color: var(--sl-color-neutral-600);
    margin-top: 0.25rem;
    margin-left: 2px;
  }

  .form-text.field-disabled {
    color: var(--sl-color-neutral-400);
  }

  .field-disabled {
    cursor: not-allowed;
  }

  .field-disabled sl-input {
    background: var(--sl-color-neutral-100);
  }

  .amount-input-group {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }

  .amount-input-group.field-disabled {
    opacity: 0.6;
  }

  .amount-input-group sl-input {
    flex: 1;
  }

  .max-button {
    flex-shrink: 0;
    align-self: center;
  }

  .modal-footer {
    display: flex;
    justify-content: flex-end;
    gap: 0.75rem;
  }

  sl-select::part(combobox) {
    width: 100%;
  }

  sl-input::part(base) {
    width: 100%;
  }

  @media (max-width: 768px) {
    sl-dialog::part(panel) {
      min-width: unset;
      width: 100vw;
      max-width: 100vw;
      border-radius: 16px 16px 0 0 !important;
    }

    sl-dialog::part(body) {
      padding: 0.75em 1em;
    }
  }
`;
