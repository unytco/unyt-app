import { css } from "lit";

/** Step bodies, forms, and tables — not the shared wizard shell (see wizard-shell.styles). */
export const globalInitWizardContentStyles = css`
  :host {
    display: block;
  }

  .step-content {
    transition: opacity 0.5s ease-in-out;
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 100%;
  }

  .step-inner-content {
    flex: 1;
    padding: var(--sl-spacing-x-large);
    display: flex;
    flex-direction: column;
    justify-content: flex-start;
    margin-top: 1rem;
  }

  .step-content h3 {
    margin: 0 0 var(--sl-spacing-large) 0;
    color: var(--sl-color-neutral-0);
    font-size: 20px;
    font-weight: 600;
  }

  .step-content p {
    margin: 0 0 var(--sl-spacing-medium) 0;
    color: var(--sl-color-neutral-300);
    font-size: 14px;
    line-height: 1.6;
    max-width: 42rem;
  }

  .step-content p:last-child {
    margin-bottom: 0;
  }

  .step-content h4 {
    margin: var(--sl-spacing-medium) 0 var(--sl-spacing-small) 0;
    color: var(--sl-color-neutral-200);
    font-size: 16px;
    font-weight: 500;
  }

  .form-group {
    margin-bottom: var(--sl-spacing-medium);
  }

  .form-group.full-width {
    grid-column: 1 / -1;
  }

  .form-group label {
    display: block;
    margin-bottom: var(--sl-spacing-x-small);
    color: var(--sl-color-neutral-200);
    font-size: 14px;
    font-weight: 500;
  }

  .form-row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
    gap: var(--sl-spacing-medium);
  }

  .units-grid {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sl-spacing-medium);
    margin-bottom: var(--sl-spacing-medium);
  }

  .units-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 1.5rem;
  }

  .units-header h4 {
    margin: 0;
  }

  .units-table {
    background: var(--unyt-table-bg);
    border-radius: var(--sl-border-radius-medium);
    overflow-x: auto;
  }

  .units-table table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 0 !important;
  }

  .units-table thead {
    background: var(--sl-color-neutral-700);
  }

  .units-table th {
    padding: 1rem;
    text-align: left;
    font-weight: 600;
    color: var(--sl-color-neutral-900);
    border-bottom: 2px solid var(--sl-color-neutral-600);
  }

  .units-table tbody tr {
    cursor: pointer;
    transition: background-color 0.2s ease;
  }

  .units-table tbody tr:hover {
    background: var(--unyt-main-bg);
    background-size: var(--unyt-main-bg-size);
  }

  .units-table td {
    padding: 1rem;
    color: var(--sl-color-neutral-900);
    border-bottom: 1px solid var(--sl-color-neutral-700);
  }

  .units-table tbody tr:last-child td {
    border-bottom: none;
  }

  .type-badge {
    display: inline-block;
    padding: 0.25rem 0.75rem;
    background: var(--unyt-primary-badge-bg);
    border: 1px solid var(--sl-color-primary-600);
    color: white;
    border-radius: var(--sl-border-radius-small);
    font-size: 0.75rem;
    font-weight: 500;
  }

  .color-indicator {
    width: 2rem;
    height: 2rem;
    border-radius: var(--sl-border-radius-small);
    border: 0.6px solid var(--sl-color-neutral-500);
  }

  .unit-row td:last-child {
    width: 80px;
  }

  .empty-state {
    text-align: center;
    color: var(--sl-color-neutral-400);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-start;
    padding-top: 2rem;
    min-height: 200px;
    background: var(--sl-color-neutral-700);
    border-radius: var(--sl-border-radius-medium);
    border: 1px solid var(--sl-color-neutral-600);
  }

  .empty-state p {
    margin-top: 1rem;
    font-size: 0.875rem;
  }

  .color-input {
    position: absolute;
    opacity: 0;
    width: 0;
    height: 0;
  }

  .step-content sl-input::part(input) {
    background-color: var(--sl-color-neutral-0) !important;
    color: var(--sl-color-neutral-900) !important;
  }

  .step-content sl-select,
  .step-content select-contact {
    width: 100%;
  }

  .step-content sl-select::part(expand-icon) {
    color: var(--sl-color-neutral-900) !important;
    opacity: 1 !important;
  }

  .step-content sl-select::part(combobox) {
    background-color: var(--sl-color-neutral-0) !important;
  }

  sl-select::part(panel),
  sl-select::part(listbox),
  sl-dropdown::part(panel),
  sl-menu,
  sl-option::part(base),
  sl-menu-item::part(base) {
    --sl-panel-background-color: #e3e5ed;
    background-color: #e3e5ed !important;
    max-width: none !important;
  }

  sl-option::part(base),
  sl-menu-item::part(base) {
    color: var(--sl-color-neutral-900) !important;
  }

  sl-option::part(checked-icon) {
    display: none;
  }

  sl-menu-item::part(base):hover,
  sl-option:hover::part(base) {
    background-color: var(--sl-color-neutral-300) !important;
  }

  .array-item {
    display: flex;
    gap: var(--sl-spacing-small);
    align-items: center;
    margin-bottom: var(--sl-spacing-small);
  }

  .array-item select-contact,
  .array-item sl-select {
    width: 100%;
  }

  .confirmation-section {
    padding: var(--sl-spacing-medium);
    background: var(--sl-color-neutral-700);
    border-radius: var(--sl-border-radius-medium);
    margin-bottom: var(--sl-spacing-medium);
    border: 1px solid var(--sl-color-neutral-600);
  }

  .confirmation-section h4 {
    margin: 0 0 var(--sl-spacing-small) 0;
    color: var(--sl-color-primary-400);
  }

  .confirmation-section p {
    margin: var(--sl-spacing-x-small) 0;
    color: var(--sl-color-neutral-300);
    font-size: 14px;
  }

  .confirmation-section.changed {
    border-color: var(--sl-color-success-500);
    background: var(--sl-color-success-900);
  }

  .changed-sections {
    margin-bottom: var(--sl-spacing-large);
    padding: var(--sl-spacing-medium);
    background: var(--sl-color-neutral-700);
    border-radius: var(--sl-border-radius-medium);
    border: 1px solid var(--sl-color-neutral-600);
  }

  .changed-badges {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sl-spacing-x-small);
  }

  .required {
    color: var(--sl-color-danger-500);
  }

  .input-wrapper,
  .error-wrapper {
    flex: 1;
    display: flex;
    flex-direction: column;
  }

  sl-input.error::part(base),
  sl-select.error::part(control) {
    border-color: var(--sl-color-danger-500);
    box-shadow: 0 0 0 3px var(--sl-color-danger-200);
  }

  .error-wrapper sl-dropdown::part(base),
  .error-wrapper sl-button::part(base) {
    border-color: var(--sl-color-danger-500) !important;
    box-shadow: 0 0 0 3px var(--sl-color-danger-200) !important;
  }

  .error-message {
    color: var(--sl-color-danger-500);
    font-size: 12px;
    margin-top: var(--sl-spacing-x-small);
    display: block;
  }

  .loading-container {
    display: flex;
    justify-content: center;
    align-items: center;
    width: 100%;
    height: 100%;
    min-height: 200px;
    flex: 1;
  }

  .loading-dots {
    display: flex;
    gap: 8px;
    font-size: 60px;
    color: var(--sl-color-neutral-0);
    line-height: 0;
    align-items: center;
    justify-content: center;
    transform: translateY(0.1em); /* Visual center adjustment for dot glyphs */
  }

  .dot {
    animation: dot-move 1.2s infinite ease-in-out;
    display: inline-block;
  }

  .dot:nth-child(2) {
    animation-delay: 0.2s;
  }

  .dot:nth-child(3) {
    animation-delay: 0.4s;
  }

  @keyframes dot-move {
    0%,
    20% {
      transform: translateY(0);
    }
    50% {
      transform: translateY(-15px);
    }
    80%,
    100% {
      transform: translateY(0);
    }
  }

  .fade-in-content {
    animation: fade-in 0.5s ease-in-out;
  }

  @keyframes fade-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }

  @media (max-width: 768px) {
    .step-inner-content {
      padding: var(--sl-spacing-medium);
      display: flex;
      flex-direction: column;
      justify-content: flex-start;
      margin-top: 1rem;
    }

    .step-inner-content sl-button.mobilize::part(base) {
      padding: var(--sl-spacing-small);
    }

    .units-table {
      border: none;
    }

    .units-table table,
    .units-table thead,
    .units-table tbody,
    .units-table th,
    .units-table td,
    .units-table tr {
      display: block;
    }

    .units-table thead {
      display: none;
    }

    .units-table table {
      min-width: 0;
    }

    .units-table tr {
      background: var(--sl-color-neutral-800);
      border: 1px solid var(--sl-color-neutral-600);
      border-radius: var(--sl-border-radius-medium);
      margin-bottom: var(--sl-spacing-medium);
      padding: var(--sl-spacing-medium);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .units-table td {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 4px 0;
      border-bottom: 1px solid var(--sl-color-neutral-700);
      width: 100% !important;
      min-height: 32px;
      color: var(--sl-color-neutral-0);
    }

    .units-table td:last-child {
      border-bottom: none;
      width: 100%;
      justify-content: flex-end;
      padding-top: var(--sl-spacing-small);
    }

    .units-table td:before {
      content: attr(data-label);
      font-weight: 600;
      color: var(--sl-color-neutral-400);
      font-size: 0.75rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }
  }
`;
