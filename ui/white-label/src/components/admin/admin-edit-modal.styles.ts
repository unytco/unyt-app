import { css } from "lit";

/**
 * Shared `sl-dialog` shell and form control styling for lane admin edit flows.
 * Matches `select-contact` theme="dark": panel neutral-800, fields neutral-900, borders neutral-500.
 */
export const adminEditModalStyles = css`
  sl-dialog.admin-edit-modal {
    --sl-dialog-width: 600px;
    --sl-focus-ring: var(--unyt-dark-panel-focus-ring);
  }

  sl-dialog.admin-edit-modal::part(panel) {
    background: var(--sl-color-neutral-800);
    background-image: none;
    color: var(--sl-color-neutral-0);
    border: 1px solid var(--sl-color-neutral-600);
  }

  sl-dialog.admin-edit-modal::part(header),
  sl-dialog.admin-edit-modal::part(footer),
  sl-dialog.admin-edit-modal::part(body) {
    background: var(--sl-color-neutral-800);
    background-image: none;
  }

  /* Override global sl-dialog header rule (light border) for dark admin modals */
  sl-dialog.admin-edit-modal::part(header) {
    border-bottom: 1px solid var(--sl-color-neutral-600);
    padding-bottom: var(--sl-spacing-medium);
  }

  sl-dialog.admin-edit-modal::part(close-button) {
    color: var(--sl-color-neutral-400);
    background: transparent;
  }

  sl-dialog.admin-edit-modal::part(close-button):hover {
    color: var(--sl-color-neutral-0);
    background: transparent;
  }

  sl-dialog.admin-edit-modal::part(title) {
    color: var(--sl-color-neutral-0);
  }

  sl-dialog.admin-edit-modal sl-label {
    color: var(--sl-color-neutral-0);
  }

  sl-dialog.admin-edit-modal :is(.dialog-content, .modal-content) :is(sl-input, sl-textarea) {
    --sl-input-background-color: var(--sl-color-neutral-900);
    --sl-input-background-color-hover: var(--sl-color-neutral-900);
    --sl-input-background-color-focus: var(--sl-color-neutral-900);
    --sl-input-background-color-disabled: var(--sl-color-neutral-800);
    --sl-input-border-color: var(--sl-color-neutral-500);
    --sl-input-border-color-hover: var(--sl-color-neutral-400);
    --sl-input-border-color-focus: var(--sl-color-neutral-300);
    --sl-input-color: var(--sl-color-neutral-0);
    --sl-input-color-hover: var(--sl-color-neutral-0);
    --sl-input-color-focus: var(--sl-color-neutral-0);
    --sl-input-placeholder-color: var(--sl-color-neutral-400);
    --sl-input-icon-color: var(--sl-color-neutral-400);
    --sl-input-icon-color-hover: var(--sl-color-neutral-0);
    --sl-input-icon-color-focus: var(--sl-color-neutral-0);
    --sl-input-focus-ring-color: rgba(8, 79, 162, 0.35);
  }

  sl-dialog.admin-edit-modal :is(.dialog-content, .modal-content) sl-input::part(base),
  sl-dialog.admin-edit-modal :is(.dialog-content, .modal-content) sl-input::part(input),
  sl-dialog.admin-edit-modal :is(.dialog-content, .modal-content) sl-textarea::part(base),
  sl-dialog.admin-edit-modal :is(.dialog-content, .modal-content) sl-textarea::part(textarea) {
    background-color: var(--sl-color-neutral-900);
    color: var(--sl-color-neutral-0);
    border-color: var(--sl-color-neutral-500);
  }

  sl-dialog.admin-edit-modal :is(.dialog-content, .modal-content) sl-input::part(prefix),
  sl-dialog.admin-edit-modal :is(.dialog-content, .modal-content) sl-input::part(suffix) {
    background: transparent;
  }

  sl-dialog.admin-edit-modal :is(.dialog-content, .modal-content) sl-input::part(clear-button),
  sl-dialog.admin-edit-modal
    :is(.dialog-content, .modal-content)
    sl-input::part(clear-button):hover {
    background: transparent;
  }

  sl-dialog.admin-edit-modal
    :is(.dialog-content, .modal-content)
    sl-input::part(input)::placeholder,
  sl-dialog.admin-edit-modal
    :is(.dialog-content, .modal-content)
    sl-textarea::part(textarea)::placeholder {
    color: var(--sl-color-neutral-400);
  }

  sl-dialog.admin-edit-modal :is(.dialog-content, .modal-content) sl-select {
    --sl-input-background-color: var(--sl-color-neutral-900);
    --sl-input-background-color-hover: var(--sl-color-neutral-900);
    --sl-input-background-color-focus: var(--sl-color-neutral-900);
    --sl-input-border-color: var(--sl-color-neutral-500);
    --sl-input-border-color-hover: var(--sl-color-neutral-400);
    --sl-input-border-color-focus: var(--sl-color-neutral-300);
    --sl-input-color: var(--sl-color-neutral-0);
    --sl-input-color-hover: var(--sl-color-neutral-0);
    --sl-input-color-focus: var(--sl-color-neutral-0);
    --sl-input-placeholder-color: var(--sl-color-neutral-400);
    --sl-input-icon-color: var(--sl-color-neutral-400);
    --sl-input-icon-color-hover: var(--sl-color-neutral-0);
    --sl-input-icon-color-focus: var(--sl-color-neutral-0);
    --sl-input-focus-ring-color: rgba(8, 79, 162, 0.35);
  }

  sl-dialog.admin-edit-modal :is(.dialog-content, .modal-content) sl-select::part(combobox) {
    background-color: var(--sl-color-neutral-900);
    color: var(--sl-color-neutral-0);
    border: solid var(--sl-input-border-width) var(--sl-color-neutral-500);
  }

  sl-dialog.admin-edit-modal :is(.dialog-content, .modal-content) sl-select::part(display-input) {
    color: var(--sl-color-neutral-0);
  }

  sl-dialog.admin-edit-modal :is(.dialog-content, .modal-content) sl-select::part(listbox) {
    background-color: var(--sl-color-neutral-800);
    border: 1px solid var(--sl-color-neutral-600);
  }

  sl-dialog.admin-edit-modal :is(.dialog-content, .modal-content) sl-option::part(base) {
    color: var(--sl-color-neutral-0);
    background-color: var(--sl-color-neutral-800);
  }

  sl-dialog.admin-edit-modal :is(.dialog-content, .modal-content) sl-option::part(base):hover {
    background-color: var(--sl-color-neutral-700);
  }

  sl-dialog.admin-edit-modal
    :is(.dialog-content, .modal-content)
    sl-option[aria-selected="true"]::part(base) {
    background-color: var(--sl-color-primary-600);
    color: var(--sl-color-neutral-0);
  }
`;
