import { visuallyHidden } from "../../../styles/visually-hidden";
export const transactionStyles = new CSSStyleSheet();
transactionStyles.replaceSync(`
  :host {
    display: block;
    --transaction-section-title-size: 1.17em; /* Default h3 size */
    --account-overview-visible-rows: 3;
    --account-overview-row-height: 42px;
    scrollbar-gutter: stable;
  }

  *, *::before, *::after {
    box-sizing: border-box;
  }

  h2, h3 {
    white-space: nowrap;
    font-size: var(--transaction-section-title-size);
    margin: 0;
  }

  .inline-warning {
    display: flex;
    align-items: flex-start;
    gap: 0.4rem;
    color: var(--sl-color-warning-600);
    font-size: var(--sl-font-size-small);
    margin: 0.25rem 0;
  }
  .inline-warning sl-icon {
    flex-shrink: 0;
    margin-top: 2px;
  }
  .inline-danger {
    display: flex;
    align-items: flex-start;
    gap: 0.4rem;
    color: var(--sl-color-danger-600);
    font-size: var(--sl-font-size-small);
    margin: 0.25rem 0;
  }
  .inline-danger sl-icon {
    flex-shrink: 0;
    margin-top: 2px;
  }

  .transactions-list-outer {
    margin: 1rem 2rem;
    animation: table-row-fade-in 0.6s cubic-bezier(0.4, 0, 0.2, 1) forwards;
    position: relative;
    max-width: 100%;
    border-radius: 8px;
  }

  .gliding-container {
    overflow-x: clip;
    overflow-y: clip;
    width: 100%;
  }
  /* Allow contact tooltip to extend above table in interaction sections */
  .interaction-table-view .gliding-container {
    overflow-y: visible !important;
  }


  .gliding-content {
    width: 100%;
    min-width: 0;
  }
  /* Handle stacking context for dropdowns between sections */
  .transactions-list-outer:nth-of-type(1) { z-index: 4; }
  .transactions-list-outer:nth-of-type(2) { z-index: 3; }
  .transactions-list-outer:nth-of-type(3) { z-index: 2; }
  .transactions-list-outer:nth-of-type(4) { z-index: 1; }

  .actions {
    display: flex;
    gap: 16px;
    margin-left: auto;
  }

  .mobile-actions {
    display: none;
    gap: 16px;
    margin-left: 6px;
  }

  /* Names an icon-only action button: for screen readers at tablet width, under the icon at phone width. */
  .action-word {
    display: none;
  }

  .visually-hidden {
    ${visuallyHidden}
  }

  table {
    width: 100%;
    min-width: 0;
    border-spacing: 0;
    background: var(--sl-color-neutral-0);
    border-radius: 8px;
    overflow: hidden;
    margin-bottom: 0;
    color: var(--sl-color-neutral-900);
    table-layout: fixed;
  }
  /* Empty-row: text cell overflows visually across empty siblings. */
  .transactions-table tbody tr.empty-row td:first-child {
    overflow: visible !important;
    white-space: nowrap;
  }
  /* Interaction tables: allow overflow so contact tooltip can extend above */
  .transactions-table.action-list-table,
  .transactions-table.history-table {
    overflow: visible;
  }
  /* Interaction tables: rounded header corners (same as Account Overview) since overflow:visible prevents table-level clipping */
  .transactions-table.action-list-table thead tr:first-child th:first-child,
  .transactions-table.history-table thead tr:first-child th:first-child {
    border-top-left-radius: 8px;
  }
  .transactions-table.action-list-table thead tr:first-child th:last-child,
  .transactions-table.history-table thead tr:first-child th:last-child {
    border-top-right-radius: 8px;
  }
  table th,
  table td {
    padding: 10px 8px;
    text-align: left;
    font-size: 12px;
  }
  .transactions-table > thead th:first-child,
  .transactions-table > tbody td:first-child {
    padding-left: 8px;
  }
  .transactions-table > thead th:last-child,
  .transactions-table > tbody td:last-child {
    padding-right: 8px;
  }
  table tr {
    cursor: default;
  }
  table tr:hover {
    background: var(--sl-color-neutral-0);
  }
  table th {
    color: var(--sl-color-neutral-700);
    background: var(--unyt-table-header-bg);
    font-weight: 600;
    font-size: 14px;
    position: sticky;
    top: 0;
    z-index: 2;
  }
  .account-overview-table thead th {
    background: var(--unyt-account-overview-header-bg);
    color: var(--sl-color-neutral-200);
  }
  /* First column: left-align header and body */
  .account-overview-table thead th.account-overview-first-col,
  .account-overview-table tbody td:first-child {
    text-align: left;
  }
  /* Inline sign to the left of header text: Credit, Proposed, Available Balance */
  .account-overview-table thead .account-overview-sign {
    margin-right: 0.25em;
    font-weight: 400;
  }
  .account-overview-table thead .account-overview-credit-sign {
    color: var(--sl-color-success-600);
  }
  .account-overview-table thead .account-overview-proposed-sign {
    color: var(--sl-color-danger-600);
  }
  .account-overview-table thead .account-overview-avail-sign {
    color: var(--sl-color-primary-600);
  }
  table tr:not(:last-child) {
    border-bottom: 1px solid var(--sl-color-neutral-200);
  }

  // th.c1 { width: 200px; }
  // th.c2 { width: 10px; }
  // th.c3 { width: 8px; white-space: nowrap; }
  // th.c4 { width: 100px; white-space: nowrap; }
  // td.c4 { white-space: nowrap; }
  // th.c5, td.c5 { width: 0px; white-space: nowrap; }
  // th.c6 { width: 106px; min-width: 106px; }

  /* Table headers: never truncate - allow wrap so full text is visible */
  .transactions-table thead th,
  .account-overview-table thead th {
    overflow: visible;
    white-space: normal;
    text-overflow: clip;
    hyphens: auto;
    overflow-wrap: break-word;
  }

  /* Prevent overlap: all interaction table cells must clip overflow */
  .transactions-table.action-list-table tbody td,
  .transactions-table.history-table tbody td {
    overflow: hidden;
  }
  /* Parties column: allow tooltip to extend above (override general td overflow) */
  .transactions-table.action-list-table tbody td.c4,
  .transactions-table.history-table tbody td.c4 {
    overflow-x: hidden !important;
    overflow-y: visible !important;
  }
  /* Parties column: clip overflow to prevent overlap; contact-label + bridging-agent truncate with ellipsis inside cell */

  /* Account Overview: truncate body values with ellipsis when overflow */
  .account-overview-table tbody tr:not(.account-overview-expand-row) td {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* Account Overview col 1: allow wrap for unit name + unit type */
  .account-overview-table tbody tr:not(.account-overview-expand-row) td.account-overview-unit-cell {
    white-space: normal;
    overflow: visible;
  }
  .account-overview-table tbody tr:not(.account-overview-expand-row) td.account-overview-unit-cell .account-overview-unit-name {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* Unit type: match Bridging Agent style in Parties col (italic, smaller, lighter) */
  .account-overview-table td.account-overview-unit-cell .account-overview-unit-type {
    font-size: 0.9em;
    font-style: italic;
    margin-top: -2px;
    opacity: 0.7;
    color: var(--sl-color-neutral-600);
  }
  /* Account Overview: column colors - Credit (green), Proposed (red), Available Balance (blue) */
  .account-overview-table tbody tr:not(.account-overview-expand-row) td:nth-child(3) {
    color: var(--sl-color-success-800);
  }
  .account-overview-table tbody tr:not(.account-overview-expand-row) td:nth-child(4) {
    color: var(--sl-color-danger-800);
  }
  .account-overview-table tbody tr:not(.account-overview-expand-row) td:nth-child(5) {
    color: var(--sl-color-primary-700);
  }
  /* Non-monetary_unit units: Credit shows —, Proposed uses same color as current balance */
  .account-overview-table tbody tr.account-overview-non-monetary_unit-unit td:nth-child(3),
  .account-overview-table tbody tr.account-overview-non-monetary_unit-unit td:nth-child(4) {
    color: var(--sl-color-neutral-700);
  }
  /* Unit symbol ~1 shade lighter than amount in Account Overview (match Current Balance style) */
  .account-overview-table tbody tr:not(.account-overview-expand-row) td:nth-child(3) .unit-symbol {
    color: var(--sl-color-success-700);
  }
  .account-overview-table tbody tr:not(.account-overview-expand-row) td:nth-child(4) .unit-symbol {
    color: var(--sl-color-danger-700);
  }
  .account-overview-table tbody tr:not(.account-overview-expand-row) td:nth-child(5) .unit-symbol {
    color: var(--sl-color-primary-600);
  }
  .account-overview-table tbody tr.account-overview-non-monetary_unit-unit td:nth-child(3) .unit-symbol,
  .account-overview-table tbody tr.account-overview-non-monetary_unit-unit td:nth-child(4) .unit-symbol {
    color: var(--sl-color-neutral-600);
  }

  /* Consistent column widths - min-widths for Interactions, Amounts, Parties to prevent overlap */
  /* Cell values: truncate with ellipsis when overflow */
  .transactions-table th.c1,
  .transactions-table td.c1 {
    width: 32%;
    min-width: 120px; /* Interactions */
  }
    
  .transactions-table.history-table > thead tr:first-child th:first-child {
    width: 34%;
  }
      
  /* Account Overview: first column narrower */
  .account-overview-table th.c1,
  .account-overview-table td.c1 {
    width: 12%;
    min-width: 0; /* allow 12% to take effect on narrow screens */
  }
  .transactions-table td.c1 {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .transactions-table th.c_note,
  .transactions-table td.c_note {
    width: 14%;
    min-width: 60px;
    text-align: right;
    vertical-align: middle;
  }
  .transactions-table th.c_status,
  .transactions-table td.c_status {
    width: 14%;
    min-width: 60px;
    text-align: left;
    vertical-align: middle;
  }
  .transactions-table td.c_note,
  .transactions-table td.c_status {
    color: var(--unyt-interaction-table-text-color);
  }
  /* Action List: Notes col compact so Actions get more room */
  .action-list-table th.c_note,
  .action-list-table td.c_note {
    width: 12%;
    min-width: 80px;
    text-align: left;
  }
  /* Watch table: Status col mirrors Action List Note col sizing */
  .action-list-table.watch-table th.c_status,
  .action-list-table.watch-table td.c_status {
    width: 12%;
    min-width: 80px;
  }
  /* Large views: Note stays compact; Status widens to show full text */
  @media (min-width: 1024px) {
    .transactions-table.action-list-table th.c5,
    .transactions-table.action-list-table td.c5 {
      width: 12%;
    }
    .action-list-table th.c_note, .action-list-table td.c_note {
      width: 18%;
    }
    .action-list-table.watch-table th.c_status, .action-list-table.watch-table td.c_status {
      width: 18%;
    }
    .transactions-table th.c1, .transactions-table td.c1 {
      width: 30%;
    }
    .transactions-table.history-table > thead tr:first-child th:first-child {
      width: 18%;
    }
    .transactions-table.history-table th.c4, .transactions-table.history-table td.c4 {
      width: 14%;
    }
    .transactions-table.history-table th.c_status, .transactions-table.history-table td.c_status {
      width: 10%;
    }
    .history-sub-table.has-amounts th:nth-child(1), .history-sub-table.has-amounts td:nth-child(1) {
      width: 26%;
    }
    .history-sub-table.has-amounts.shift-cp-note-cols th:nth-child(1),
    .history-sub-table.has-amounts.shift-cp-note-cols td:nth-child(1) {
      width: 22%;
    }
  }
  .transactions-table td.c_note,
  .transactions-table td.c_status {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--sl-color-neutral-700);
  }
  .transactions-table td.c_status .cell-content {
    display: flex;
    align-items: center;
    justify-content: flex-start;
  }
  /* History: awaiting row is label + identicons; td was overflow:hidden and clipped. */
  .history-table td.c_status {
    overflow: visible;
    text-overflow: clip;
  }
  .history-table td.c_status .cell-content {
    overflow: visible;
  }
  /* Laptop: smaller font for Note/Status data cells so they fit without truncation */
  @media (min-width: 769px) and (max-width: 1440px) {
    .transactions-table td.c_note,
    .transactions-table td.c_status {
      font-size: 12px;
    }
  }

  .transactions-table th.c2,
  .transactions-table td.c2 {
    width: 14%;
    min-width: 100px; /* Amounts */
    text-align: right;
  }
  .transactions-table td.c2 {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* Interactions carries the Fees column's share: with table-layout fixed the
     declared widths are proportions, and Time is the auto column that would
     otherwise pay for it. */
  .history-table th.c1,
  .history-table td.c1 {
    width: 22%;
  }

  .history-table th.c_fee,
  .history-table td.c_fee {
    width: 10%;
    min-width: 70px;
    text-align: right;
  }
  .history-table td.c_fee {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .history-table th.c_bal,
  .history-table td.c_bal {
    width: 16%;
    min-width: 80px;
    text-align: right;
  }
  .history-table td.c_bal {
    color: var(--unyt-interaction-table-text-color);
  }
  .history-table td.c_bal {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .transactions-table th.c4,
  .transactions-table td.c4 {
    width: 16%;
    min-width: 110px; /* Parties */
    text-align: left;
  }
  .transactions-table td.c4 {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .transactions-table th.c5,
  .transactions-table td.c5 {
    width: 12%;
    min-width: 64px;
    text-align: right;
  }
  .transactions-table td.c5 {
    color: var(--unyt-interaction-table-text-color);
  }
  /* History table: c5 (Timestamp) is last col */
  .history-table th.c5,
  .history-table td.c5 {
    width: 9%;
  }
  .transactions-table td.c5 {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .transactions-table th.c6,
  .transactions-table td.c6 {
    width: 12%;
  }
  .action-list-table th.c6,
  .action-list-table td.c6 {
    min-width: 72px; /* Prevent "Committed"/"Accepted" text cutoff */
  }
  .transactions-table td.c6 {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .transactions-table th.c6,
  .transactions-table td.c6 {
    display: table-cell !important;
  }

  .transactions-table.action-list-table th.c6,
  .transactions-table.action-list-table td.c6,
  .transactions-table.history-table th.c_time,
  .transactions-table.history-table td.c_time {
    width: auto;
  }
  .transactions-table.action-list-table td.c6,
  .action-list-table.watch-table td.c6 {
    overflow: visible;
  }
  .transactions-table.action-list-table td.c6 .cell-content,
  .action-list-table.watch-table td.c6 .cell-content {
    overflow: visible;
  }

  /* Status column (history table last col) */
  .history-table th.c_status,
  .history-table td.c_status {
    width: 10%;
    min-width: 36px;
  }

  /* Last col body: 1rem right padding in desktop (except Action List) */
  .history-table td.c6 {
    padding-right: 1rem;
  }

  /* Desktop: wider Amounts/Parties, narrower Time/Actions to prevent overlap */
  @media (min-width: 769px) {
    .transactions-table th.c2,
    .transactions-table td.c2 {
      width: 10%;
    }
    .transactions-table.history-table th.c2,
    .transactions-table.history-table td.c2 {
      width: 14%;
    }

    .history-table th.c5,
    .history-table td.c5 {
      width: 9%;
    }
    .history-table th.c6,
    .history-table td.c6 {
      width: 11%;
    }
    .history-table th.c_status,
    .history-table td.c_status {
      width: 9%;
    }
    .transactions-table th.c6,
    .transactions-table td.c6 {
      width: 11%;
    }
  }
  @media (min-width: 769px) and (max-width: 1024px) {
    .transactions-table th.c2,
    .transactions-table td.c2 {
      width: 14%;
    }
  }

  .c1-actions {
    display: flex;
    align-items: center;
  }

  .note {
    text-overflow: ellipsis;
    overflow: hidden;
    white-space: nowrap;
    flex: 1;
    min-width: 0;
    max-width: 250px;
  }

  .identicon-inline.identicon-outer {
    width: 20px;
    display: inline-flex;
  }

  identicon-component {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .transaction-toast {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    font-size: 12px;
    font-weight: 500;
    color: var(--sl-color-success-600);
    text-align: center;
    min-width: 60px; /* Prevent text cutoff at narrow widths */
  }
  .transaction-toast .transaction-toast-text {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }
  .transaction-toast .transaction-toast-icon {
    font-size: 24px;
    color: var(--sl-color-success-600);
    flex-shrink: 0;
  }
  .transaction-toast.transaction-toast--danger {
    color: var(--sl-color-danger-600);
  }
  .transaction-toast.transaction-toast--danger .transaction-toast-icon {
    color: var(--sl-color-danger-600);
  }

  .identicon-outer {
    width: 32px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  th.right,
  td.right {
    text-align: right;
  }

  tr.viewable-transaction {
    cursor: pointer;
  }

  tr.viewable-transaction:hover {
    background: #b9b9b90f;
  }

  tr.viewable-transaction.incomplete:hover {
    background: var(--sl-color-neutral-0);
    cursor: default;
  }

  .action-buttons {
    display: flex;
    gap: 4px;
    justify-content: flex-end;
    flex-wrap: nowrap;
    white-space: nowrap;
    min-width: 0;
  }
  /* Remove empty label slot gap and padding from icon-only sl-buttons */
  sl-button.action-button-icon-only {
    --sl-spacing-x-small: 0;
    --sl-input-height-small: 26px;
    height: 26px;
    min-height: 0;
  }
  /* Hide the label slot in icon-only buttons (text kept in markup for accessibility/tooltip) */
  sl-button.action-button-icon-only::part(label) {
    display: none !important;
    padding: 0 !important;
    padding-inline: 0 !important;
    padding-inline-start: 0 !important;
    width: 0 !important;
    min-width: 0 !important;
    margin: 0 !important;
  }
  /* Remove all padding from icon-only buttons (Shoelace adds padding-inline-start when has-prefix) */
  sl-button.action-button-icon-only::part(base) {
    padding: 0 !important;
    padding-inline: 0 !important;
    min-width: 0;
    width: 26px;
    height: 26px;
    border: 1px solid var(--sl-color-neutral-200);
    border-radius: 4px;
    box-shadow: rgb(0 0 0 / 7%) 0px 3px 6px;
  }
  @media (min-width: 769px) and (max-width: 900px) {
    sl-button.action-button-icon-only::part(base) {
      width: 20px;
    }
  }
  sl-button.action-button-icon-only::part(prefix) {
    padding: 0 !important;
  }
  sl-button.action-button-icon-only sl-icon {
    font-size: 16px;
  }
  /* Action List: keep actions in one line */
  .action-list-table .action-buttons {
    flex-direction: row;
    align-items: center;
    gap: 4px;
  }
  /* When actions don't fit: show eye fallback that opens interaction detail modal */
  .action-actions-wrapper {
    display: flex;
    justify-content: flex-end;
    min-width: 0;
    width: 100%;
  }
  .action-eye-fallback {
    display: none;
  }

  /* Eye fallback button: match action button compact style */
  .action-actions-wrapper .action-eye-fallback::part(base) {
    padding: 0 !important;
    padding-inline: 0 !important;
    min-width: 0;
    width: 26px;
    height: 26px;
  }
  .transactions-table.action-list-table tbody td.c6 {
    overflow: visible !important;
  }
  .action-list-table td.c6 .cell-content {
    display: flex;
    justify-content: flex-end;
    min-width: 0;
    width: 100%; /* Ensure full column width flows to action-actions-wrapper for container query */
  }

  table th, table td {
    font-size: 14px;
  }

  .badge::part(base) {
    background: var(--sl-color-neutral-100);
    color: var(--sl-color-neutral-700);
    border: none;
    font-size: 14px;
    font-weight: 500;
    border-radius: 100px;
    height: 28px;
    padding: 0 12px;
    display: flex;
    align-items: center;
    overflow: hidden;
    min-width: 0;
  }

  .badge sl-icon {
    font-size: 16px !important;
    flex-shrink: 0;
  }

  /* Interaction tag label: truncate with ellipsis, show as much text as possible */
  .badge .badge-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  .badge sl-label {
    margin-left: 6px !important;
  }

  .role-label {
    color: var(--sl-color-neutral-900);
    font-weight: 400;
    font-size: 14px;
    display: flex;
    gap: 0.4rem;
    align-items: center;
  }

  .basic-transaction-info {
    display: flex;
    white-space: nowrap;
    align-items: center;
    gap: 8px;
  }

  .basic-transaction-info .cell-content {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: nowrap;
    min-width: 0;
    overflow: hidden;
  }

  /* Allow sl-tag (interaction badge) to shrink in flex layout */
  .basic-transaction-info .cell-content sl-tag {
    min-width: 0;
    flex-shrink: 1;
    overflow: hidden;
  }

  .cell-content {
    display: block;
    width: 100%;
    min-width: 0;
    overflow: hidden;
  }
  .cell-content.smart-clip {
    text-overflow: clip !important;
  }
  /* Note, Amounts, Balance, Parties, Time: ensure ellipsis when truncated */
  .transactions-table td.c_note .cell-content,
  .transactions-table td.c2 .cell-content,
  .transactions-table td.c_bal .cell-content,
  .transactions-table td.c5 .cell-content,
  .transactions-table td.c6 .cell-content {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* Time & Balance columns: right-justify */
  .transactions-table td.c5 .cell-content,
  .transactions-table td.c6 .cell-content,
  .transactions-table td.c_bal .cell-content {
    text-align: right;
  }
  /* Parties: constrain width so contact-label/bridging-agent truncate with ellipsis (not hard clip) */
  /* Use overflow-x: hidden only – overflow-y: visible allows contact hover tooltip to extend above */
  .transactions-table td.c4 .cell-content {
    overflow-x: hidden;
    overflow-y: visible;
    min-width: 0;
    white-space: nowrap;
  }
  .transactions-table td.c4 .cell-content .parties,
  .transactions-table td.c4 > .parties {
    display: flex;
    gap: 2px;
    width: 100%;
    min-width: 0;
    max-width: 100%;
    overflow-x: hidden;
    overflow-y: visible;
    --contact-label-flex-shrink: 1;
    --contact-label-min-width: 0;
    --contact-label-max-width: 100%;
  }
  /* Constrain contact-label host so internal shadow DOM elements can truncate with ellipsis */
  .transactions-table td.c4 .parties contact-label {
    flex: 0 1 auto;
    min-width: 0 !important;
    flex-shrink: 1 !important;
    max-width: 100% !important;
    overflow: hidden; /* Clip so "+N party/ies" never overlaps name/network */
  }
  /* Prevent "+N party/ies" from overlapping first counterparty – suffix never shrinks */
  .transactions-table td.c4 .parties > .other-parties {
    flex-shrink: 0;
    white-space: nowrap;
  }
  /* Identicon-only mode: left-align within the Parties column */
  .transactions-table td.c4 .parties.identicon-only {
    justify-content: flex-start;
  }
  .transactions-table td.c4 .parties.identicon-only contact-label {
    flex: 0 0 auto;
  }
  .transactions-table td.c2 .cell-content .amount,
  .transactions-table td.c_bal .cell-content .amount {
    width: 100%;
    min-width: 0;
    overflow: hidden;
    justify-content: flex-end;
    text-align: right;
  }
  .transactions-table td.c2 .cell-content .amount .amount-text,
  .transactions-table td.c_bal .cell-content .amount .amount-text {
    min-width: 0;
    flex: 0 1 auto; /* Allow shrink so truncation happens at end with ellipsis */
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: right; /* Right-justify so +2, TESTER etc. align right */
    font-weight: 500;
  }
  .rejected-amount {
    text-decoration: line-through;
    opacity: 0.5;
  }
  .reclaimed-amount {
    text-decoration: line-through;
    opacity: 0.5;
  }
  .cancelled-amount {
    text-decoration: line-through;
    opacity: 0.5;
  }
  .transactions-table td.c2 .cell-content .amount dot-grid,
  .transactions-table td.c2 .amount dot-grid {
    flex-shrink: 0;
  }

  .unit-symbol {
    font-weight: 500;
    color: var(--sl-color-neutral-800);
  }

  .amount {
    display: flex;
    flex-direction: row;
    gap: 4px;
    align-items: center;
    justify-content: flex-end;
  }

  .balance-units {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 1px;
  }
  .balance-secondary .amount-text {
    font-size: 0.85em;
    opacity: 0.65;
  }

  .amount.trade {
    flex-wrap: wrap;
  }
  .transactions-table td.c2 .cell-content .amount.trade .amount-text {
    flex: 0 0 auto;
    max-width: 100%;
  }

  .amount-overflow {
    font-weight: 274;
    color: var(--sl-color-neutral-600);
    white-space: nowrap;
  }

  /* Null/empty data indicator — lighter grey so it reads as placeholder */
  .null-indicator {
    color: var(--sl-color-neutral-400);
  }

  .account-overview-expand-row {
    cursor: pointer;
    font-size: 13px;
    color: var(--sl-color-primary-600);
  }
  .account-overview-expand-row:hover {
    background: var(--sl-color-neutral-100);
  }
  .account-overview-expand-row td {
    padding-top: 10px;
    padding-bottom: 10px;
  }

  dot-grid {
    margin-top: 1.5px;
  }

  .account-overview-actions-row {
    display: flex;
    justify-content: flex-end;
    width: 100%;
    margin-bottom: 0.5rem;
    position: sticky;
    top: 0;
    z-index: 10;
    background-color: var(--sl-color-neutral-100);
    padding: 0.5rem 0;
    border-bottom: 1px solid transparent;
    transition: border-color 0.15s ease;
    padding-right: 2rem;
    padding-left: 2rem;
  }

  .account-overview-actions-row.scrolled {
    border-bottom-color: var(--sl-color-neutral-300);
  }

  .swap-btn-wrapper {
    margin-left: 6px;
    margin-right: 6px;
  }

  .swap-btn::part(base) {
    background-color: rgb(204, 69, 34);
    border-color: rgb(204, 69, 34);
    color: #fff;
  }

  .swap-btn::part(base):hover {
    background-color: rgb(178, 60, 30);
    border-color: rgb(178, 60, 30);
    color: #fff;
  }

  .swap-btn::part(base):active {
    background-color: rgb(153, 52, 26);
    border-color: rgb(153, 52, 26);
    color: #fff;
  }

  .section-header-outer {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding-bottom: 1.2rem;
    border-bottom: 1px solid var(--sl-color-neutral-200);
    position: relative;
    z-index: 10;
    transition: border-color 0.3s ease-out;
  }

  .section-header-outer.expanded {
    border-bottom-color: transparent;
  }

  .section-header {
    display: flex;
    align-items: left;
    gap: 1em;
    margin-right: 1em;
    margin-top: 1.6rem;
  }

  .section-header-action {
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0;
    border: none;
    background: none;
    color: inherit;
    font: inherit;
  }

  .section-header-action.caret {
    margin-left: auto;
    flex-shrink: 0;
  }

  .actions + .section-header-action.caret,
  .mobile-actions + .section-header-action.caret {
    margin-left: 6px;
  }

  .section-header-action.caret sl-icon {
    transition: transform 0.3s ease-out;
  }

  .section-body {
    display: grid;
    grid-template-rows: 0fr;
    transition: grid-template-rows 0.3s ease-out;
  }

  .section-body.expanded {
    grid-template-rows: 1fr;
  }

  .section-body > .section-body-inner {
    min-height: 0;
    overflow: hidden;
  }

  .section-body:last-child {
    padding-bottom: 1rem;
  }

  .refresh > sl-icon {
    color: var(--sl-color-neutral-400);
  }

  .refresh:hover > sl-icon {
    color: var(--sl-color-neutral-600);
  }

  .parties {
    display: flex;
    align-items: baseline;
    gap: 2px;
    white-space: nowrap;
  }

  .parties > .other-parties {
    font-weight: 274;
    color: var(--sl-color-neutral-600);
    font-size: 0.74em;
    vertical-align: sub;
  }

  .amount > .other-amounts {
    font-weight: 274;
    color: var(--sl-color-neutral-600);
    font-size: 0.74em;
    vertical-align: sub;
    margin-left: 4px;
  }

  .trade-separator {
    font-size: 12px;
    color: var(--sl-color-neutral-400);
    margin: 0 2px;
    vertical-align: middle;
  }

  sl-button[variant="secondary"]::part(base) {
    background-color: var(--sl-color-neutral-0);
  }

  sl-button[variant="secondary"]::part(base):hover {
    background-color: var(--sl-color-neutral-200);
  }

  .actions sl-dropdown[open] sl-button[variant="secondary"]::part(base),
  .mobile-actions sl-dropdown[open] sl-button[variant="secondary"]::part(base) {
    background-color: var(--sl-color-neutral-200);
  }

  .actions sl-dropdown[open] sl-button[variant="success"]::part(base),
  .mobile-actions sl-dropdown[open] sl-button[variant="success"]::part(base) {
    background-color: var(--sl-color-success-600);
  }

  .actions sl-dropdown[open] sl-button[variant="primary"]::part(base),
  .mobile-actions sl-dropdown[open] sl-button[variant="primary"]::part(base) {
    background-color: var(--sl-color-primary-600);
  }

  .actions sl-dropdown,
  .mobile-actions sl-dropdown {
    width: auto;
    position: relative;
    z-index: 100;
  }

  .actions sl-dropdown::part(trigger),
  .mobile-actions sl-dropdown::part(trigger) {
    display: block;
  }

  .actions sl-dropdown sl-button,
  .mobile-actions sl-dropdown sl-button {
    width: 100%;
  }

  .actions sl-dropdown sl-menu,
  .mobile-actions sl-dropdown sl-menu {
    width: 100%;
    border-radius: var(--sl-border-radius-large);
  }

  .actions sl-dropdown::part(panel) {
    min-width: var(--dd-sync-w, auto);
    overflow: hidden;
    border-radius: var(--sl-border-radius-large) !important;
    margin-top: 0.15rem;
  }

  .mobile-actions sl-dropdown::part(panel) {
    min-width: 0;
    overflow: hidden;
    border-radius: var(--sl-border-radius-large) !important;
    margin-top: 0.15rem;
  }

  .mobile-actions .agreements-dropdown::part(panel),
  .mobile-actions .transaction-dropdown::part(panel),
  .mobile-actions .bridges-dropdown::part(panel) {
    min-width: 0;
    width: fit-content;
  }

  .bridges-dropdown [slot="trigger"]::part(base) {
    background-color: var(--green-6);
    border-color: var(--green-6);
  }
  .bridges-dropdown [slot="trigger"]::part(base):hover {
    background-color: var(--green-5);
    border-color: var(--green-5 );
  }

  /* Match dropdown width to trigger on desktop */
  @media (min-width: 769px) {
    .actions sl-dropdown:not(.agreements-dropdown):not(.transaction-dropdown):not(.bridges-dropdown)::part(panel) {
      width: 100%;
    }
  }

  sl-menu {
    overflow-x: hidden;
  }

  .agreements-dropdown sl-menu-item::part(checked-icon),
  .bridges-dropdown sl-menu-item::part(checked-icon),
  .transaction-dropdown sl-menu-item::part(checked-icon) {
    display: none;
  }

  .agreements-dropdown sl-menu-item::part(submenu-icon),
  .bridges-dropdown sl-menu-item::part(submenu-icon),
  .transaction-dropdown sl-menu-item::part(submenu-icon) {
    display: none;
  }

  .agreements-dropdown sl-menu-item::part(suffix),
  .bridges-dropdown sl-menu-item::part(suffix),
  .transaction-dropdown sl-menu-item::part(suffix) {
    display: none;
  }

  .agreements-dropdown sl-menu-item::part(base),
  .bridges-dropdown sl-menu-item::part(base),
  .transaction-dropdown sl-menu-item::part(base) {
    padding-inline: 0.5rem;
    padding-left: 0.9rem;
    font-size: var(--sl-button-font-size-medium);
  }

  .bridges-dropdown sl-menu-item:hover::part(base) {
    background-color: var(--green-1);
  }

  .transaction-dropdown sl-menu-item:hover::part(base) {
    background-color: var(--sl-color-primary-100);
  }

  sl-menu-item sl-icon {
    font-size: 18px;
    opacity: 0.8;
  }

  sl-menu-item::part(suffix) {
    white-space: normal;
  }

  .disabled {
    pointer-events: none;
    opacity: 0.7;
    cursor: default;
  }

  sl-spinner {
    --speed: 2.5s;
  }

  @media (max-width: 768px) {
    :host {
      --account-overview-row-height: 34px;
    }
    .actions {
      display: none;
    }
    /* Pull .mobile-actions + .caret to the right as one cluster (same as .actions + .caret above 768px). */
    .mobile-actions {
      margin-top: 4px;
      display: flex;
      gap: 6px;
      margin-left: auto;
    }
    .swap-btn-label {
      display: none;
    }
    .swap-btn::part(prefix) {
      margin-inline-end: 0;
    }
    .swap-btn::part(label) {
      ${visuallyHidden}
    }
    .swap-btn::part(base) {
      margin-top: 4px;
      padding: 0 10px;
    }
    .action-word {
      display: block;
      ${visuallyHidden}
    }
    .role-label {
      font-size: 12px;
    }
    .account-overview-actions-row {
      padding-right: 0.4em;
    }
    .transactions-list-outer {
      margin: 0.4em;
      max-width: calc(100% - 0.8em);
    }
    .basic-transaction-info {
      gap: 4px;
      font-size: 12px;
    }
    /* Scale down interaction badge text in tablet */
    .badge::part(base) {
      font-size: 12px;
      height: 22px;
      padding: 0 8px;
    }
    .badge sl-icon {
      font-size: 12px !important;
    }
    .identicon-outer {
      width: 28px;
    }
    .status-icon {
      font-size: 1.1rem;
    }
    /* Interaction tag text: never hidden, only truncated with ellipsis when space is limited */
    table th, table td {
      padding: 8px 6px;
      font-size: 12px;
    }
    /* Account Overview: smaller header font on mobile/tablet */
    .account-overview-table thead th {
      font-size: 11px;
    }

    .transactions-table th.c1 {
      width: 36%;
    }
    
  /* Tablet: shrink Time cols (c5, c6) */
    .action-list-table th.c5,
    .action-list-table td.c5,
    .history-table th.c5,
    .history-table td.c5 {
      width: 18%;
    }
    .history-table th.c6,
    .history-table td.c6 {
      width: 8%;
    }
    .transactions-table.history-table th.c_status, .transactions-table.history-table td.c_status {
      width: 12%;
    }
    .inline-expand-toggle {
      width: 20px !important;  
      min-width: 20px !important;
      height: 20px !important;
    }
    .inline-expand-toggle sl-icon {
      font-size: 1rem !important;
    }

    /* Narrow view: reduce Parties width so Action cols aren't cut off (width matters with table-layout:fixed) */
    .action-list-table th.c4,
    .action-list-table td.c4,
    .history-table th.c4,
    .history-table td.c4 {
      width: 14%;
    }
    /* Amounts col: slightly wider in tablet to avoid truncation */
    .action-list-table th.c2,
    .action-list-table td.c2,
    .history-table th.c2,
    .history-table td.c2 {
      width: 14%;
    }
    /* Hide Notes col in Action List (History keeps Notes until 600px) */
    .action-list-table th.c_note,
    .action-list-table td.c_note,
    .action-list-table.has-skeletons tr.skeleton-row td:nth-child(2),
    .action-list-table tr.empty-row td:nth-child(2) {
      display: none !important;
    }
    /* Watch table: Status col matches Action List Time col sizing */
    .action-list-table.watch-table th.c_status,
    .action-list-table.watch-table td.c_status {
      width: 18%;
    }
    /* Watch table: hide Time col instead of Status so status stays visible */
    .action-list-table.watch-table th.c5,
    .action-list-table.watch-table td.c5,
    .action-list-table.watch-table.has-skeletons tr.skeleton-row td:nth-child(5),
    .action-list-table.watch-table tr.empty-row td:nth-child(5) {
      display: none !important;
    }
  }

  /*
   * Status column responsiveness:
   * - ≥1440px: full labels (+ avatars on outstanding) for all tables.
   * - 1025px–1439px: action list keeps short copy + avatars; history is icon/pie only (extra Balance
   *   column — avoids cutting off Time).
   * - ≤1024px: all tables icon/pie only (no labels or status avatars).
   */
  @media (min-width: 1025px) and (max-width: 1439px) {
    .transactions-table.action-list-table .status-with-label .status-label {
      display: none !important;
    }

    /* History: tighter horizontal budget — icon or pie only here. */
    .transactions-table.history-table .status-with-label .status-label,
    .transactions-table.history-table .status-with-label .status-text,
    .transactions-table.history-table .status-with-label .status-text-full,
    .transactions-table.history-table .status-with-label .status-text-short {
      display: none !important;
    }
    .transactions-table.history-table .status-with-label .identicon-outer {
      display: none !important;
    }
  }

  @media (max-width: 1024px) {
    .transactions-table .status-with-label .status-label,
    .transactions-table .status-with-label .status-text,
    .transactions-table .status-with-label .status-text-full,
    .transactions-table .status-with-label .status-text-short {
      display: none !important;
    }
    .transactions-table .status-with-label .identicon-outer {
      display: none !important;
    }
  }

  @media (max-width: 1224px) {
    .time-label {
      display: none !important;
    }
  }

  @media (max-width: 1023px) {
    th.c_bal,
    td.c_bal {
      display: none !important;
    }
    .balance-row {
      display: flex !important;
      align-items: flex-end;
      justify-content: flex-end;
    }
    .history-table.has-skeletons tr.skeleton-row td:nth-child(5),
    .history-table tr.empty-row td:nth-child(5) {
      display: none !important;
    }
    .amounts-row .unit-symbol {
      font-weight: inherit;
      color: inherit;
    }
  }
  @media (max-width: 350px) {
    .account-overview-actions-row {
      flex-wrap: wrap;
    }
    .swap-btn-wrapper {
      order: 1;
      width: 100%;
      margin-left: 0;
      margin-right: 0;
      margin-top: 6px;
      margin-bottom: 8px;
    }
    .swap-btn-wrapper .swap-btn {
      width: 100%;
    }
  }
  @media (min-width: 769px) and (max-width: 1023px) {
    .transactions-table.history-table > thead tr:first-child th:first-child {
      width: 30%;
    }
    .transactions-table th.c4, .transactions-table td.c4 {
      width: 16%;
    }
    .transactions-table th.c2, .transactions-table td.c2 {
      width: 16%;
    }
    .transactions-table.history-table th.c_status, .transactions-table.history-table td.c_status {
      width: 16%;
    }
  }

  /* Balance column: always visible */

  /* History tables: hide sub-row Notes col at ≤600px */
  @media (max-width: 600px) {
    .history-table th.c_note,
    .history-table td.c_note {
      display: none !important;
    }
  }

  /* Left-align Parties column content */
  .action-list-table td.c4 .parties,
  .history-table td.c4 .parties {
    justify-content: flex-start;
  }


  .transactions-table th .th-icon { 
    display: inline-flex; 
    align-items: center; 
    margin-left: 4px; 
    vertical-align: text-bottom; 
    position: relative; top: -1px;
  }
  .transactions-table th .th-text { vertical-align: text-bottom; }
  .transactions-table th .th-icon-group {
    display: inline-flex;
    align-items: flex-end;
    gap: 4px;
  }
  .transactions-table th .th-sep {
    opacity: 0.4;
    font-size: 0.85em;
  }

  /* Compact parties range (426px–600px): identicon + "+N" only – reduce Parties col, center header */
  @media (max-width: 600px) and (min-width: 426px) {
    .action-list-table th.c4,
    .action-list-table td.c4,
    .history-table th.c4,
    .history-table td.c4 {
      width: 8%;
    }
    .action-list-table th.c4,
    .history-table th.c4 {
      text-align: left;
    }
    .transactions-table th .th-text { display: none; }
    .transactions-table th .th-icon { margin-left: 0; }
  }

  /* 426–600px: show "+N" as superscript badge on top-right of identicon */
  @media (max-width: 600px) and (min-width: 426px) {
    .transactions-table td.c4 {
      overflow: visible !important;
    }
    .transactions-table td.c4 .cell-content {
      overflow: visible;
    }
    .transactions-table td.c4 .cell-content .parties,
    .transactions-table td.c4 > .parties {
      overflow: visible;
    }
    .transactions-table td.c4 .parties {
      position: relative;
    }
    .transactions-table td.c4 .parties > .other-parties {
      position: absolute;
      top: -6px;
      right: -6px;
      font-size: 10px;
      font-weight: 600;
      line-height: 1;
      color: var(--sl-color-neutral-900);
      background: #fff;
      border-radius: 50%;
      min-width: 16px;
      height: 16px;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 0 3px;
      pointer-events: none;
    }
  }

  @media (max-width: 1300px) {
    .sidebar-open .note {
      display: none;
    }
  }

  /* Mobile (<=425px): stacked card layout - hide table, show cards */
  .interaction-cards {
    display: none;
  }

  @media (max-width: 425px) {
    .interaction-table-view table.transactions-table {
      display: none !important;
    }
    .interaction-table-view .interaction-cards {
      display: block;
    }
    .mobile-actions > sl-button::part(base),
    .mobile-actions sl-dropdown sl-button::part(base) {
      min-width: 44px;
      height: 44px;
      line-height: 42px;
    }
    /* A 44px hit area around each 16px icon, with the icon where it was. */
    .section-header-action.refresh {
      padding: 14px;
      margin: -14px;
    }
    .section-header-action.caret {
      padding: 14px 4px 14px 24px;
      margin: -14px -4px -14px -24px;
    }
    /* A claim card's 26px buttons sit in a row, each hit area 44px and stopping short of the other. */
    .interaction-card .card-actions:has(.action-button-icon-only) {
      flex-direction: row;
      gap: 18px;
    }
    .interaction-card sl-button.action-button-icon-only {
      height: 44px;
      padding: 9px;
      margin: -9px;
    }
    .swap-btn::part(base),
    .mobile-actions :is(.bridges-dropdown, .transaction-dropdown) sl-button::part(base) {
      display: grid;
      grid-template-areas: "icon caret" "word word";
      justify-content: center;
      align-content: center;
      align-items: center;
      row-gap: 2px;
      height: auto;
      min-height: 52px;
      padding: 6px 10px 5px;
      line-height: 1;
    }
    .swap-btn::part(base) {
      grid-template-areas: "icon" "word";
    }
    .swap-btn::part(prefix),
    .mobile-actions :is(.bridges-dropdown, .transaction-dropdown) sl-button::part(prefix) {
      grid-area: icon;
      justify-content: center;
    }
    .mobile-actions :is(.bridges-dropdown, .transaction-dropdown) sl-button::part(caret) {
      grid-area: caret;
    }
    .swap-btn::part(label),
    .mobile-actions :is(.bridges-dropdown, .transaction-dropdown) sl-button::part(label) {
      display: block;
      position: static;
      width: auto;
      height: auto;
      clip-path: none;
      grid-area: word;
      padding: 0;
    }
    .action-word {
      position: static;
      width: auto;
      height: auto;
      clip-path: none;
      font-size: 11px;
      text-align: center;
    }
  }

  /* Mobile card styles */
  .mobile-card-header {
    display: flex;
    flex-direction: row;
    padding: 8px 16px 4px;
    font-size: 12px;
    font-weight: 600;
    color: var(--sl-color-neutral-700);
    background: var(--unyt-table-header-bg);
    border-bottom: 1px solid var(--sl-color-neutral-200);
  }
  .mobile-card-header-col1 {
    width: 80%;
    min-width: 0;
  }
  .mobile-card-header-col2 {
    width: 20%;
    min-width: 0;
    text-align: center;
  }
  .interaction-cards {
    background: var(--sl-color-neutral-0);
    border-radius: 8px;
    overflow: hidden;
    border: 1px solid var(--sl-color-neutral-200);
  }
  .empty-cards-message {
    padding: 12px 16px;
    color: var(--sl-color-neutral-900);
    font-size: 12px;
  }
  .interaction-card {
    display: flex;
    flex-direction: row;
    align-items: stretch;
    padding: 12px 16px;
    border-bottom: 1px solid var(--sl-color-neutral-200);
    cursor: pointer;
    background: var(--sl-color-neutral-0);
  }
  .interaction-card:last-child {
    border-bottom: none;
  }
  .interaction-card:hover {
    background: #b9b9b90f;
  }
  .interaction-card .card-left {
    width: 80%;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .interaction-card .card-right {
    width: 20%;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    overflow: hidden;
  }
  .interaction-card .card-row-1 {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .interaction-card .card-row-2 {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 12px;
    font-size: 12px;
    color: var(--sl-color-neutral-600);
    min-width: 0;
    overflow: hidden;
    padding-left: 4px;
  }
  .interaction-card .card-row-2 > .parties {
    padding-left: 0;
    margin-left: 0;
  }
  /* Truncate amounts, parties, time with ellipsis when too long to fit in row */
  .interaction-card .card-row-2 .amounts,
  .interaction-card .card-row-2 .parties,
  .interaction-card .card-row-2 .time {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .interaction-card .card-row-2 .time {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }
  .time-icon {
    font-size: 0.85em;
    flex-shrink: 0;
  }
  .time-icon[name="location_on"] {
    color: var(--sl-color-primary-600);
  }
  .time-icon[name="flag"] {
    color: var(--unyt-credit-text);
  }
  .time-wrapper {
    display: flex;
    justify-content: flex-end;
  }
  .time-stack {
    display: grid;
    grid-template-columns: auto auto minmax(0, auto);
    gap: 2px 4px;
    align-items: center;
    min-width: 0;
  }
  .time-row {
    display: contents;
  }
  .time-label {
    font-size: 0.8rem;
    color: var(--sl-color-neutral-600);
    font-weight: 600;
  }
  @media (max-width: 1224px) {
    .time-stack {
      grid-template-columns: auto minmax(0, auto);
    }
  }
  .amounts-stack {
    display: flex;
    flex-direction: column;
    gap: 2px;
    align-items: flex-end;
  }
  .balance-row {
    display: none;
    color: var(--sl-color-neutral-500);
  }
  .balance-prefix {
    font-weight: 700;
    margin-right: 3px;
  }
  /* Pipe separators between fields in row 2 (mobile view) */
  .interaction-card .card-row-2 > .pipe-sep {
    color: var(--sl-color-neutral-400);
    font-weight: 400;
    flex-shrink: 0;
    align-self: center;
  }
  .interaction-card .card-actions {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
  }
  .interaction-card .card-right:has(.card-review, .action-button-icon-only) {
    width: auto;
    flex-shrink: 0;
    overflow: visible;
  }
  .interaction-card .card-left:has(+ .card-right :is(.card-review, .action-button-icon-only)) {
    width: auto;
    flex: 1 1 0;
  }
  .card-review::part(base) {
    height: 44px;
    line-height: 42px;
  }
  .interaction-card .card-note {
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: 12px;
    color: var(--sl-color-neutral-600);
    text-align: right;
    min-width: 0;
    max-width: 100%;
  }
  /* History cards: overview column with status + flow icon */
  .history-cards .interaction-card .card-note {
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    line-height: 1.4;
    min-width: 0;
  }
  .interaction-card .card-status-row {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }
  .interaction-card .card-status-row > div {
    display: flex;
    justify-content: center;
  }
  /* Toast alert animations */
  .toast-alert {
    position: fixed !important;
    bottom: 1rem !important;
    right: 1rem !important;
    z-index: 1000 !important;
    transition: all 0.4s cubic-bezier(0.4, 0.0, 0.2, 1) !important;
    opacity: 0;
    transform: translateY(30px) translateX(20px) scale(0.9);
    pointer-events: none;
    visibility: hidden;
  }

  .toast-alert.show {
    opacity: 1;
    transform: translateY(0) translateX(0) scale(1);
    pointer-events: auto;
    visibility: visible;
  }

  .toast-alert::part(base) {
    transition: all 0.4s cubic-bezier(0.4, 0.0, 0.2, 1) !important;
    box-shadow: 0 10px 25px rgba(0, 0, 0, 0.15) !important;
  }

  /* Inline expand/collapse chevron inside Interactions cell */
  .inline-expand-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    min-width: 28px;
    height: 24px;
    cursor: pointer;
    flex-shrink: 0;
    border: 1px solid var(--sl-color-neutral-100);
    border-radius: var(--sl-border-radius-large);
    transition: background 0.15s ease;
  }
  .inline-expand-toggle:hover {
    background: #fff;
  }
  .inline-expand-toggle sl-icon {
    font-size: 1.2rem;
    color: var(--sl-color-neutral-400);
    transition: transform 0.2s ease;
    display: inline-block;
  }
  .inline-expand-toggle sl-icon.expanded {
    background: var(--sl-color-neutral-200);
    border-radius: var(--sl-border-radius-large);
    transform: rotate(180deg);
  }
  .inline-expand-toggle.empty-toggle {
    visibility: hidden;
  }

  /* Flow header: completion pie indicator */
  .completion-pie {
    display: inline-block;
    width: 16px;
    height: 16px;
    vertical-align: middle;
    flex-shrink: 0;
  }

  /* Flow header: initiated/completed date in Details/Date cells */
  .flow-date {
    // font-size: 0.8rem;
    color: var(--sl-color-neutral-600);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .flow-in-progress {
    font-size: 0.8rem;
    color: var(--sl-color-warning-600);
    font-style: italic;
  }

  /* Status icon styles */
  .status-icon {
    font-size: 1.2rem;
    flex-shrink: 0;
  }
  .status-icon.success {
    color: var(--unyt-credit-text);
  }
  .status-icon.rejected {
    color: var(--unyt-debit-text);
  }
  .status-icon.neutral {
    color: var(--sl-color-neutral-600);
  }
  .status-icon.outstanding {
    color: var(--sl-color-yellow-700);
  }
  .status-with-label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .status-label {
    font-weight: 400;
  }
  .status-icon.success ~ .status-label {
    color: var(--unyt-credit-text);
  }
  .status-icon.rejected ~ .status-label {
    color: var(--unyt-debit-text);
  }
  .status-icon.neutral ~ .status-label {
    color: var(--sl-color-neutral-600);
  }
  .status-icon.outstanding ~ .status-label {
    color: var(--sl-color-yellow-700);
  }
  .completion-pie ~ .status-label {
    color: var(--yellow-7);
  }

  .auto-reclaiming {
    display: flex;
    flex-direction: column;
    align-items: center;
    color: var(--sl-color-neutral-600);
    font-size: 13px;
    line-height: 1;
    gap: 0;
  }
  .auto-reclaiming sl-icon {
    font-size: 14px;
  }

  /* Wrapper for expanded sub-section */
  tr.history-sub-wrapper-row {
    background: var(--sl-color-neutral-0);
  }
  .history-sub-wrapper-cell {
    padding: 0 !important;
    overflow: hidden !important;
  }
  .history-sub-border {
    border: 2px solid #fff;
    border-left: 0;
    border-right: 0;
    overflow: hidden;
    box-sizing: border-box;
  }
  .history-sub-table {
    width: 100%;
    border-spacing: 0;
    border-collapse: collapse;
    table-layout: fixed;
    border-radius: 0;
    background: transparent;
    color: var(--sl-color-neutral-500);
  }
  .history-sub-table th,
  .history-sub-table td {
    padding: 0.35rem 1rem;
  }
  .history-sub-table th.c_note,
  .history-sub-table td.c_note {
    text-align: left;
    width: 6%;
  }
  .history-sub-table:not(.has-amounts) th.c_note,
  .history-sub-table:not(.has-amounts) td.c_note {
    width: 17%;
  }
  /* Sub-table column widths aligned with parent history table columns */
  .history-sub-table th:nth-child(1),
  .history-sub-table td:nth-child(1) {
    width: 22%;
  }
  .history-sub-table th:nth-child(2),
  .history-sub-table td:nth-child(2) {
    width: 20%;
  }
  .history-sub-table th:nth-child(3),
  .history-sub-table td:nth-child(3) {
    width: 20%;
  }
  .history-sub-table.has-amounts th:nth-child(4),
  .history-sub-table.has-amounts td:nth-child(4) {
    width: 11%;
  }
  @media (min-width: 769px) {
    .history-sub-table th:nth-child(3),
    .history-sub-table td:nth-child(3) {
      width: 16%;
    }
    .history-sub-table.has-amounts th:nth-child(1),
    .history-sub-table.has-amounts td:nth-child(1) {
      width: 20%;
    }
    .history-sub-table.has-amounts th:nth-child(2),
    .history-sub-table.has-amounts td:nth-child(2) {
      width: 14%;
    }
    .history-sub-table.has-amounts th:nth-child(3),
    .history-sub-table.has-amounts td:nth-child(3) {
      width: 14%;
    }
  }
  @media (min-width: 1024px) {
    .history-sub-table th:nth-child(1),
    .history-sub-table td:nth-child(1) {
      width: 26%;
    }
    .history-sub-table th:nth-child(2),
    .history-sub-table td:nth-child(2) {
      width: 12%;
    }
    .history-sub-table th:nth-child(3),
    .history-sub-table td:nth-child(3) {
      width: 12%;
    }
    .history-sub-table th.c_note,
    .history-sub-table td.c_note {
      width: 16%;
    }
  }
  @media (max-width: 768px) {
    .history-sub-table th:nth-child(2),
    .history-sub-table td:nth-child(2) {
      width: 20%;
    }
    .history-sub-table th:nth-child(3),
    .history-sub-table td:nth-child(3) {
      width: 20%;
    }
    .history-sub-table.has-amounts th:nth-child(4),
    .history-sub-table.has-amounts td:nth-child(4) {
      width: 14%;
    }
  }
  /* Non-trade sub-tables: wider Notes column since there is no Amounts column */
  @media (min-width: 1024px) {
    .history-sub-table:not(.has-amounts) th:nth-child(1),
    .history-sub-table:not(.has-amounts) td:nth-child(1) {
      width: 26%;
    }
    .history-sub-table:not(.has-amounts) th:nth-child(2),
    .history-sub-table:not(.has-amounts) td:nth-child(2) {
      width: 12%;
    }
    .history-sub-table:not(.has-amounts) th.c_note,
    .history-sub-table:not(.has-amounts) td.c_note {
      width: 27%;
    }

    /* Expanded history sub-table: spacer aligns Counterparty/Notes with parent Amounts/Balance/Status (desktop only). */
    .history-sub-table.shift-cp-note-cols th.sub-col-spacer,
    .history-sub-table.shift-cp-note-cols td.sub-col-spacer {
      width: 12%;
      padding-left: 0.35rem;
      padding-right: 0.35rem;
    }
    .history-sub-table.shift-cp-note-cols:not(.has-amounts) th:nth-child(1),
    .history-sub-table.shift-cp-note-cols:not(.has-amounts) td:nth-child(1) {
      width: 24%;
    }
    .history-sub-table.shift-cp-note-cols:not(.has-amounts) th:nth-child(2),
    .history-sub-table.shift-cp-note-cols:not(.has-amounts) td:nth-child(2) {
      width: 11%;
    }
    .history-sub-table.shift-cp-note-cols:not(.has-amounts) th:nth-child(4),
    .history-sub-table.shift-cp-note-cols:not(.has-amounts) td:nth-child(4) {
      width: 11%;
    }
    .history-sub-table.shift-cp-note-cols:not(.has-amounts) th.c_note,
    .history-sub-table.shift-cp-note-cols:not(.has-amounts) td.c_note {
      width: 26%;
    }
    .history-sub-table.shift-cp-note-cols.has-amounts th:nth-child(2),
    .history-sub-table.shift-cp-note-cols.has-amounts td:nth-child(2) {
      width: 11%;
    }
    .history-sub-table.shift-cp-note-cols.has-amounts th:nth-child(4),
    .history-sub-table.shift-cp-note-cols.has-amounts td:nth-child(4) {
      width: 11%;
    }
    .history-sub-table.shift-cp-note-cols.has-amounts th:nth-child(5),
    .history-sub-table.shift-cp-note-cols.has-amounts td:nth-child(5) {
      width: 11%;
    }
    .history-sub-table.shift-cp-note-cols.has-amounts th.c_note,
    .history-sub-table.shift-cp-note-cols.has-amounts td.c_note {
      width: 15%;
    }
  }
  /* Sub-table header icons: hidden by default, shown only at compact range */
  .history-sub-table th .th-icon {
    display: none;
  }
  @media (max-width: 600px) and (min-width: 426px) {
    .history-sub-table:not(.has-amounts) th:nth-child(1),
    .history-sub-table:not(.has-amounts) td:nth-child(1) {
      width: 22%;
    }
    .history-sub-table th .th-text {
      display: none;
    }
    .history-sub-table th .th-icon {
      display: inline;
      margin-left: 0;
    }
  }
  .history-sub-table td:not(.basic-transaction-info) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .history-sub-table td.basic-transaction-info {
    display: table-cell;
  }
  tr.history-sub-row td.sub-amount {
    font-size: 0.9rem;
  }
  tr.history-sub-row td.sub-amount .unit-symbol {
    color: var(--sl-color-neutral-500);
  }

  /* Sub-header row for expanded section */
  tr.history-sub-header {
    background: var(--sl-color-neutral-200);
    border-bottom: 1px solid var(--gray-3);
  }
  tr.history-sub-header th {
    font-size: 0.7rem;
    font-weight: 600;
    text-transform: uppercase;
    color: var(--sl-color-neutral-500);
    padding: 0.25rem 1rem;
    letter-spacing: 0.03em;
    background: var(--sl-color-neutral-200);
  }
  tr.history-sub-header th:first-child {
    text-align: left;
  }
  tr.history-sub-header th:first-child .sub-header-indent {
    padding-left: 54px;
  }

  /* Sub-row styles for expanded history items */
  tr.history-sub-row {
    background: var(--sl-color-neutral-200);
  }
  /* Sub-row author & counterparty columns */
  tr.history-sub-row td.sub-author,
  tr.history-sub-row td.sub-counterparty {
    font-size: 0.8rem;
  }
  tr.history-sub-row td.sub-author contact-label,
  tr.history-sub-row td.sub-counterparty contact-label {
    --contact-label-flex-shrink: 0;
  }
  tr.history-sub-row td {
    font-size: 0.85rem;
    padding-top: 0.35rem;
    padding-bottom: 0.35rem;
    color: var(--sl-color-neutral-500);
  }
  tr.history-sub-row td.basic-transaction-info .cell-content {
    padding-left: 54px;
  }
  tr.history-sub-row:hover {
    background: var(--sl-color-neutral-300);
  }

  @media (max-width: 768px) {
    tr.history-sub-header th:first-child .sub-header-indent {
      padding-left: 64px;
    }
    tr.history-sub-row td.basic-transaction-info .cell-content {
      padding-left: 30px;
    }
  }
  @media (max-width: 600px) and (min-width: 426px) {
    tr.history-sub-header th:first-child .sub-header-indent {
      padding-left: 16px;
    }
    tr.history-sub-row td.basic-transaction-info .cell-content {
      padding-left: 12px;
    }
  }

  tr.history-sub-row td.sub-time {
    font-size: 0.87rem;
  }

  /* Sub-row stage name (plain text instead of full badge) */
  .sub-row-stage {
    font-size: 0.95rem;
    font-weight: 500;
    text-transform: capitalize;
    color: var(--sl-color-neutral-500);
  }

  @media (max-width: 768px) {
    .history-sub-table th,
    .history-sub-table td {
      padding: 0.35rem 6px;
    }
    tr.history-sub-header th {
      padding: 0.25rem 6px;
      font-size: 0.6rem;
    }
    tr.history-sub-row td {
      font-size: 12px;
      padding: 0.35rem 6px;
    }
    tr.history-sub-row td.sub-author,
    tr.history-sub-row td.sub-counterparty {
      font-size: 12px;
    }
    tr.history-sub-row td.sub-amount {
      font-size: 0.9rem;
    }
    .sub-row-stage {
      font-size: 0.75rem;
    }
    tr.history-sub-row td.sub-time {
      font-size: 0.75rem;
    }
    tr.history-sub-row td.basic-transaction-info .cell-content {
      gap: 2px;
    }
  }

  /* Mobile card status */
  .card-status {
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .card-status .status-label {
    display: none;
  }
  .interaction-card .time-label {
    display: none;
  }
  .interaction-card .balance-row {
    display: block !important;
  }

  /* Sub-card styles for expanded history items (mobile) */
  .history-sub-card {
    background: var(--sl-color-neutral-100);
    border-left: 2px solid #fff;
    border-right: 2px solid #fff;
    padding: 0.5rem 0.75rem;
    font-size: 0.85rem;
    color: var(--sl-color-neutral-400);
  }
  .history-sub-card:last-of-type {
    border-bottom: 2px solid #fff;
  }
  .history-sub-card .card-row-1 {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-bottom: 0.25rem;
  }
  .history-sub-card .card-row-2 {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    flex-wrap: wrap;
    font-size: 0.8rem;
  }

  /* Card flow icon */
  .card-flow-icon {
    font-size: 1.2rem;
    color: var(--sl-color-neutral-700);
    cursor: pointer;
    padding: 4px;
  }
  .card-flow-icon:hover {
    color: var(--sl-color-neutral-600);
  }

  /* Full-screen flow modal */
  .flow-modal::part(panel) {
    max-width: 480px;
    border-radius: var(--sl-border-radius-large);
  }
  .flow-modal::part(body) {
    padding: 16px;
  }
  .flow-modal .history-sub-card {
    border-radius: 8px;
    border: 1px solid var(--sl-color-neutral-200);
    padding: 10px 12px;
    margin-bottom: 8px;
    background: var(--sl-color-neutral-50);
  }
  .flow-modal .history-sub-card:last-child {
    margin-bottom: 0;
  }
`);
