// shared-styles.ts

/* Shoelace draws the default button's border in the input border colour. Its white fill
   barely differs from the app's light surfaces, so that border is its only edge, and it
   needs 3:1 against them (WCAG 1.4.11). Set on the button, so inputs keep theirs. */
const defaultButtonBorder = `
    sl-button[variant="default"] {
        --sl-input-border-color: var(--sl-color-neutral-500);
    }
`;

/** The default button border alone, for components that do not take `sharedStyles`. */
export const defaultButtonStyles = new CSSStyleSheet();
defaultButtonStyles.replaceSync(defaultButtonBorder);

export const sharedStyles = new CSSStyleSheet();
sharedStyles.replaceSync(`
    :host {
        font-family: var(--sl-font-sans);
        --unyt-view-header-padding: 1rem 1.15rem;
    }

    sl-button {
        cursor: pointer;
    }

    /* The migration pause an external-service modal renders in place of its form
       (components/transactions/shared/migration-paused.ts). Lives here because the
       template is shared across modals that each own their stylesheet — they all
       include sharedStyles. Mirrors the .success-message block it stands beside. */
    .migration-paused {
        display: flex;
        flex-direction: column;
        align-items: center;
        padding: 2rem 1rem;
        text-align: center;
    }
    .migration-paused sl-icon {
        font-size: 3rem;
        color: var(--sl-color-neutral-500);
        margin-bottom: 1rem;
    }
    .migration-paused h2 {
        font-size: var(--sl-font-size-x-large);
        color: var(--sl-color-neutral-900);
        margin: 0 0 0.5rem 0;
    }
    .migration-paused p {
        font-size: var(--sl-font-size-medium);
        color: var(--sl-color-neutral-700);
        line-height: 1.5;
        margin: 0;
    }
    .migration-paused.centered {
        padding-bottom: 0.25rem;
    }
    .migration-paused.centered p {
        text-wrap: balance;
    }

    .modal-notice {
        text-align: center;
        padding: 2rem;
    }
    .modal-notice sl-icon {
        font-size: 4rem;
        color: var(--sl-color-primary-600);
        margin-bottom: 1rem;
    }
    .modal-notice p {
        margin-top: 1rem;
        color: var(--sl-color-neutral-600);
    }

    sl-divider {
        --width: 1px;
        --color: var(--sl-color-neutral-600);
    }

    .refresh {
        display: flex;
        cursor: pointer;
    }

    .spinning > sl-icon {
        animation: spin 2s linear infinite;
    }

    .row {
        display: flex;
        justify-content: space-between;
        align-items: center;
    }

    .row-right {
        display: flex;
        justify-content: flex-end;
    }

    .interactable {
        cursor: pointer;
    }

    .invisible {
        visibility: hidden;
    }

    .copy-tooltip {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-0);
        margin-left: 0.2rem;
        opacity: 0;
        transition: opacity 0.2s;
        position: absolute;
    }

    .copy-tooltip.visible {
        opacity: 1;
    }

    .view-header {
        padding: var(--unyt-view-header-padding);
        padding-top: 1.25rem;
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        width: 100%;
        box-sizing: border-box;
    }

    sl-dialog {
        z-index: 10005 !important;
    }

    sl-icon {
        font-variation-settings: 'wght' 400;
    }

    sl-dialog::part(overlay) {
        backdrop-filter: blur(4px);
    }

    sl-dialog::part(panel) {
        box-shadow: var(--sl-shadow-large);
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border-radius: var(--unyt-dialog-panel-border-radius, 8px) !important;
        overflow: hidden;
    }

    sl-dialog::part(header),
    sl-dialog::part(footer),
    sl-dialog::part(body) {
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
    }

    sl-dialog::part(header) {
        border-bottom: 1px solid var(--sl-color-neutral-200) !important;
        padding-bottom: 8px !important;
    }

    sl-dialog::part(title) {
        padding-bottom: 0 !important;
    }

    .modal-description {
        font-size: var(--sl-font-size-medium);
        color: var(--sl-color-neutral-500);
        margin-top: 0.25rem;
        font-weight: 300;
    }

    sl-dialog::part(body) {
        max-height: calc(106vh - 280px);
    }

    sl-tooltip::part(body) {
        z-index: var(--sl-z-index-tooltip);
        box-shadow: var(--sl-shadow-medium);
        border: 1px solid var(--sl-color-neutral-200);
        white-space: normal;
        word-wrap: break-word;
        overflow-wrap: anywhere;
        max-width: 300px;
        text-align: center;
        font-family: var(--sl-font-sans);
        font-size: var(--sl-font-size-small);
        font-weight: var(--sl-font-weight-normal);
    }

    /* Tooltip arrow: match light background; add border so it’s visible on light backgrounds */
    sl-tooltip {
        --arrow-color: var(--sl-color-neutral-0);
    }
    sl-tooltip::part(base__arrow) {
        border: 1px solid var(--sl-color-neutral-200);
        z-index: 1; /* Override Shoelace default -1 so arrow is visible behind tooltip body */
    }

    .unyt-accept-action {
        --sl-color-success-600: var(--unyt-accept-color);
        --sl-color-success-500: var(--unyt-accept-color);
    }

    sl-button.unyt-accept-action::part(base) {
        background-color: var(--unyt-accept-color);
        border-color: var(--unyt-accept-color);
        color: white;
    }

    sl-icon.unyt-accept-action {
        color: var(--unyt-accept-color) !important;
    }

    sl-input::part(base) {
        box-shadow: none;
    }

    sl-input::part(prefix) {
        margin-inline-start: 0.4rem;
    }

    sl-label {
        text-transform: capitalize;
    }

    .maintain-capitalization,
    sl-button.maintain-capitalization::part(label) {
        text-transform: none;
    }

    sl-input::part(input) {
        color: var(--sl-color-neutral-700);
    }

    sl-textarea::part(base) {
        box-shadow: none;
    }

    sl-textarea::part(textarea) {
        color: var(--sl-color-neutral-700);
    }

    sl-button[variant="primary"]::part(base) {
        background-color: var(--sl-color-primary-600);
        border-color: var(--sl-color-primary-600);
    }

    sl-button[variant="primary"]::part(base):hover {
        background-color: var(--blue-5);
        border-color: var(--blue-5);
    }

    sl-button::part(base) {
        font-family: var(--sl-font-sans);
        border-radius: var(--sl-border-radius-large);
        min-width: 32px;
    }

    ${defaultButtonBorder}

    button {
        border-radius: var(--sl-border-radius-large);
    }

    sl-button::part(prefix) {
        font-size: 20px;
    }

    sl-button::part(label) {
    text-transform: capitalize;
    }

    sl-button[size="small"]::part(prefix) {
        font-size: 15px;
    }

    sl-button[variant="text"]::part(base) {
        background-color: transparent;
        color: var(--sl-color-neutral-700);
    }

    sl-button[variant="text"]:hover::part(base) {
        color: var(--sl-color-neutral-900);
    }

    sl-button[variant="secondary"]::part(base) {
        background-color: transparent;
        border-color: var(--sl-color-neutral-300);
        color: var(--sl-color-neutral-700);
    }

    sl-button[variant="secondary"]:hover::part(base) {
        background-color: var(--sl-color-neutral-100);
    }

    sl-button[variant="danger"]::part(base) {
        background-color: transparent;
        color: var(--sl-color-danger-600);
    }

    sl-button[variant="danger"]:hover::part(base) {
        background-color: var(--sl-color-danger-100);
    }

    sl-button[variant="neutral"]::part(base) {
      background-color: transparent;
      color: var(--sl-color-primary-0);
      border-color: var(--sl-color-neutral-300);
    }

    sl-button[variant="neutral"]::part(base):hover {
      background-color: var(--sl-color-neutral-600);
    }

    sl-button[variant="transparent"]::part(base) {
        background-color: transparent;
        color: var(--sl-color-neutral-700);
        border: none;
    }

    sl-button[variant="transparent"]:hover::part(base) {
        background-color: var(--sl-color-neutral-100);
    }

    sl-select::part(combobox) {
        box-shadow: none;
        border: 1px solid var(--sl-color-neutral-300);
    }

    sl-select:hover::part(combobox) {
        border-color: var(--sl-color-neutral-400);
    }

    sl-divider {
        --color: var(--sl-panel-border-color);
    }

    table {
        width: 100%;
        border-collapse: separate;
        border-spacing: 0;
        border-radius: 8px;
        overflow: hidden;
        margin-bottom: 1rem;
        background-color: var(--sl-color-neutral-0);
    }
    table th, table td {
        padding: 12px 6px;
        text-align: left;
        font-size: 14px;
    }
    table th {
        font-weight: 600;
        font-size: 16px;
        background-color: var(--unyt-table-header-bg);
        color: var(--sl-color-neutral-0);
    }
    #tag-filter {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
        gap: 1rem;
        padding: 1rem;
        background-color: var(--sl-color-neutral-700);
        border: 1px solid var(--sl-color-neutral-500);
        border-radius: var(--sl-border-radius-large);
    }

    /* Modern Scrollbar Styling - Hidden but scrollable */
    * {
        scrollbar-width: none;
        -ms-overflow-style: none;
        box-sizing: border-box;
    }

    *::-webkit-scrollbar {
        display: none;
    }

    /*
     * Tab shells: visible scrollbars, but track/corner match shell background so we do not get a
     * full-width dark band (horizontal track + corner were neutral-900 vs shell 800/700).
     */
    .admin-network-tab-shell {
        scrollbar-width: thin;
        scrollbar-color: var(--sl-color-neutral-500) var(--sl-color-neutral-800);
        -ms-overflow-style: auto;
    }

    .prototype-tab-shell {
        scrollbar-width: thin;
        scrollbar-color: var(--sl-color-neutral-500) var(--sl-color-neutral-700);
        -ms-overflow-style: auto;
    }

    .admin-network-tab-shell::-webkit-scrollbar,
    .prototype-tab-shell::-webkit-scrollbar {
        display: block;
        width: 10px;
        height: 10px;
    }

    .admin-network-tab-shell::-webkit-scrollbar-track {
        background: var(--sl-color-neutral-800);
        border-radius: 5px;
    }

    .prototype-tab-shell::-webkit-scrollbar-track {
        background: var(--sl-color-neutral-700);
        border-radius: 5px;
    }

    .admin-network-tab-shell::-webkit-scrollbar-thumb,
    .prototype-tab-shell::-webkit-scrollbar-thumb {
        background: var(--sl-color-neutral-500);
        border-radius: 5px;
    }

    .admin-network-tab-shell::-webkit-scrollbar-thumb:hover,
    .prototype-tab-shell::-webkit-scrollbar-thumb:hover {
        background: var(--sl-color-neutral-400);
    }

    .admin-network-tab-shell::-webkit-scrollbar-corner {
        background: var(--sl-color-neutral-800);
    }

    .prototype-tab-shell::-webkit-scrollbar-corner {
        background: var(--sl-color-neutral-700);
    }

    @keyframes spin {
        0% {
            transform: rotate(0deg);
        }
        100% {
            transform: rotate(360deg);
        }
    }

    sl-skeleton.delayed {
        opacity: 0;
        animation: skeleton-fade-in 0.4s ease-in-out forwards;
    }

    .gliding-container {
        overflow: hidden;
        transition: height 0.6s cubic-bezier(0.4, 0, 0.2, 1);
        height: auto;
    }

    .gliding-content {
        display: block;
    }

    /* Table Content Fade In */
    .transactions-table thead {
        opacity: 0;
        animation: table-row-fade-in 0.6s cubic-bezier(0.4, 0, 0.2, 1) forwards;
    }

    .transactions-table tbody tr:not(.skeleton-row):not(.filter-row) {
        animation: table-row-fade-in 0.8s cubic-bezier(0.4, 0, 0.2, 1) forwards;
    }

    .transactions-table tbody tr.skeleton-row,
    .transactions-table tbody tr.skeleton-row td {
        border: none !important;
        background: transparent !important;
        box-shadow: none !important;
    }

    @keyframes table-row-fade-in {
        from {
            opacity: 0;
        }
        to {
            opacity: 1;
        }
    }

    @keyframes skeleton-fade-in {
        from {
            opacity: 0;
        }
        to {
            opacity: 1;
        }
    }

    @media (max-width: 769px) {
        sl-dialog::part(panel) {
            min-width: 0 !important;
        }
        .responsive-extra {
            display: none;
        }
        sl-button.mobilize::part(base) {
            padding-inline-end: var(--sl-spacing-small);
        }
        identicon-component.mobilize {
            display: none;
        }
        th.mobilize, td.mobilize {
            display: none;
        }
        table th,
        table td {
            font-size: 12px;
            padding: 8px 6px;
        }
    }
`);
