import { css } from "lit";

/** Shared layout tokens for the dev Build panel UI. */
export const buildPanelStyles = css`
  :host {
    --build-accent: #14b8a6;
    --build-accent-muted: #02b4b38f;
    --build-card-border: var(--sl-color-neutral-600);
    --build-card-bg: var(--sl-color-neutral-900);
  }

  .config-section {
    display: flex;
    flex-direction: column;
    gap: 0;
  }

  @media (min-width: 1100px) {
    .config-section.with-version-panel {
      display: grid;
      grid-template-columns: 1fr min(280px, 32%);
      gap: 0;
      /* stretch so the version rail column matches the full height of the main column (explore UI) */
      align-items: stretch;
    }
    .config-main-content {
      padding-right: 1.5rem;
      min-width: 0;
    }
  }

  /* Section headers like "Properties" are sized/styled to match the
     .code-header-inline .title headers (e.g. "Definitions and Roles") so the
     two read as the same level of hierarchy in the build panel. */
  .text-section-header {
    margin: 0.5rem 0 0.5rem 0;
    font-size: 1rem;
    font-weight: 700;
    color: #d1d1d4;
    text-transform: none;
  }

  .text-nested-section-header {
    margin: 0.75rem 0 0.5rem 0;
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--sl-color-neutral-300);
  }

  .config-details {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.5rem 1.5rem;
  }

  @media (max-width: 700px) {
    .config-details {
      grid-template-columns: 1fr;
    }
  }

  .detail-item {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
  }

  .detail-label {
    margin-top: 0.5rem;
    font-size: 0.7rem;
    text-transform: uppercase;
    color: var(--sl-color-neutral-400);
  }

  .detail-value {
    font-size: 0.8rem;
    color: var(--sl-color-neutral-100);
    word-break: break-word;
  }

  .detail-id {
    font-family: ui-monospace, monospace;
    font-size: 0.8rem;
  }

  .hash-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .hash-swatch {
    width: 28px;
    height: 28px;
    border-radius: 4px;
    flex-shrink: 0;
    border: 1px solid var(--sl-color-neutral-500);
  }

  /* Variant: contains a real <identicon-component> instead of a flat colour swatch.
     We zero internal padding and clip overflow so the 28×28 identicon fits the same
     square footprint as the colour version. */
  .hash-swatch.hash-swatch--identicon {
    padding: 0;
    overflow: hidden;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
  }

  .hash-swatch.hash-swatch--identicon identicon-component,
  .hash-swatch.hash-swatch--identicon .identicon-wrapper {
    width: 28px;
    height: 28px;
    display: block;
  }

  .tag-pill {
    display: inline-block;
    padding: 0.15em 0.5em;
    border-radius: 4px;
    background: var(--build-accent-muted);
    color: var(--sl-color-primary-0);
    font-size: 0.8rem;
    margin-right: 0.35rem;
  }

  .combined-code-card {
    display: flex;
    flex-direction: column;
    gap: 0;
  }

  /* Each code-block section gets a small top margin so consecutive blocks
     (Definitions and Roles, Input Signature, Code to Execute, Output Signature)
     read as distinct, evenly-spaced sections rather than a single stacked card. */
  .combined-code-card unyt-code-block {
    margin-top: 0.5rem;
  }

  .properties-section {
    margin-bottom: 3rem;
  }

  .code-header-inline {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 0;
    margin: 0.75rem 0 0.5rem 0;
    font-weight: 700;
  }

  .code-header-inline span:first-of-type,
  .code-header-inline .title {
    /* Build panel uses dark card chrome; do not rely on --sl-color-neutral-0 (can match bg in some themes) */
    color: #f1f5f9;
  }

  .code-header-inline.can-toggle {
    cursor: pointer;
  }

  .header-controls {
    display: flex;
    align-items: center;
    gap: 0.4rem;
  }

  /* Code language indicator (e.g. "json schema") next to a code block title.
     Uses the same typographic treatment that the "Properties" section header
     used previously — bold, neutral-100, no italic and no lowercase transform —
     so the two labels feel like part of one consistent design system. */
  .code-lang {
    font-size: 0.8rem;
    font-style: normal;
    color: var(--sl-color-neutral-100);
    text-transform: none;
    font-weight: 200;
    letter-spacing: 0.025em;
    opacity: 0.95;
    margin-right: 4px;
  }

  .copy-btn,
  .collapse-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    border: none;
    background: transparent;
    color: var(--sl-color-neutral-400);
    border-radius: 4px;
    padding: 0.2rem 0.35rem;
    cursor: pointer;
  }

  .copy-btn:hover,
  .collapse-btn:not(.disabled):hover {
    color: var(--sl-color-neutral-0);
    background: rgba(255, 255, 255, 0.06);
  }

  .collapse-btn.disabled,
  .copy-btn:disabled {
    cursor: default;
  }

  .collapse-btn .chev {
    display: block;
    transition: transform 0.2s ease;
  }

  .collapse-btn.expanded .chev {
    transform: rotate(180deg);
  }

  .code-block-outer {
    margin-bottom: 1.5rem;
  }

  .code-block-outer:last-child {
    margin-bottom: 0;
  }

  .code-block-wrapper {
    background: var(--build-card-bg);
    border-radius: 8px;
    border: 1px solid var(--build-card-border);
    overflow: hidden;
  }

  .code-block-content {
    max-height: 230px;
    overflow: hidden;
    transition: max-height 0.25s cubic-bezier(0.4, 0, 0.2, 1);
  }

  .code-block-content.is-expanded {
    max-height: 2000px;
    transition: max-height 0.45s cubic-bezier(0.4, 0, 0.2, 1);
  }

  .code-slot {
    min-height: 0;
  }

  /* CM6 — code editor styles for the Build panel (Lit shadow). */
  .cm-editor-host .cm-editor {
    background: transparent !important;
    height: auto;
    font-family: "JetBrains Mono", "Fira Code", ui-monospace, monospace;
    font-size: 0.875rem;
  }

  .cm-editor-host .cm-scroller {
    overflow: auto;
    padding: 0;
  }

  .cm-editor-host .cm-gutters {
    background: var(--build-card-bg) !important;
    border-right: 1px solid var(--build-card-border) !important;
    color: #4a5568 !important;
    min-width: 3.5rem;
  }

  .cm-editor-host .cm-activeLine,
  .cm-editor-host .cm-activeLineGutter {
    background-color: rgba(255, 255, 255, 0.03) !important;
  }

  .cm-editor-host .cm-content {
    padding: 0;
  }

  .cm-editor-host .cm-line {
    padding: 0 1.25rem;
  }

  /* Slotted editors: assigned nodes live under unyt-code-block light DOM */
  :host ::slotted(*) .cm-editor-host .cm-editor {
    background: transparent !important;
    height: auto;
    font-family: "JetBrains Mono", "Fira Code", ui-monospace, monospace;
    font-size: 0.875rem;
  }

  :host ::slotted(*) .cm-editor-host .cm-scroller {
    overflow: auto;
    padding: 0;
  }

  :host ::slotted(*) .cm-editor-host .cm-gutters {
    background: var(--build-card-bg) !important;
    border-right: 1px solid var(--build-card-border) !important;
    color: #4a5568 !important;
    min-width: 3.5rem;
  }

  :host ::slotted(*) .cm-editor-host .cm-activeLine,
  :host ::slotted(*) .cm-editor-host .cm-activeLineGutter {
    background-color: rgba(255, 255, 255, 0.03) !important;
  }

  :host ::slotted(*) .cm-editor-host .cm-content {
    padding: 0;
  }

  :host ::slotted(*) .cm-editor-host .cm-line {
    padding: 0 1.25rem;
  }

  .bindings-table-wrap {
    width: 100%;
    overflow-x: auto;
    border-radius: 8px;
  }

  .bindings-table-wrap table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.85rem;
  }

  .bindings-table-wrap th {
    text-align: left;
    padding: 0.5rem 0.6rem;
    background: var(--sl-color-neutral-800);
    color: var(--sl-color-neutral-200);
  }

  .bindings-table-wrap td {
    padding: 0.45rem 0.6rem;
    border-top: 1px solid var(--sl-color-neutral-700);
  }

  .version-rail {
    padding: 0 0 1rem 0;
  }

  @media (min-width: 1100px) {
    .version-rail {
      border-left: 1px solid var(--sl-color-neutral-600);
      padding: 0.5rem 0 1rem 1rem;
    }
  }

  /* Fill the grid cell next to the main column: flex + scroll the list */
  .version-rail.version-panel,
  .version-rail.version-panel.extended {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-height: 0;
    box-sizing: border-box;
  }

  .version-panel-header,
  .version-compare-label {
    flex-shrink: 0;
  }

  .version-rail p.empty {
    flex: 1 1 auto;
    min-height: 0;
  }

  .version-panel {
    display: flex;
    flex-direction: column;
    gap: 0;
  }

  .version-panel-header h3,
  .version-rail h3 {
    color: #f8fafc;
    font-size: 0.8rem;
    font-weight: 700;
    margin: 0 0 0.75rem 0;
    letter-spacing: 0.025em;
    opacity: 0.6;
  }

  .version-compare-label {
    align-self: flex-end;
    font-size: 0.75rem;
    font-style: italic;
    color: #3b82f6;
    margin: 0 0 0.5rem 0;
    padding-right: 0.25rem;
  }

  .version-compare-hint {
    font-size: 0.65rem;
    line-height: 1.35;
    color: var(--sl-color-neutral-500);
    margin: 0 0 0.35rem 0;
    font-style: normal;
  }

  .version-list {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
  }

  .version-item {
    padding: 0.5rem 0.75rem;
    cursor: pointer;
    transition:
      background 0.18s ease,
      border-color 0.18s ease,
      box-shadow 0.18s ease;
    display: flex;
    flex-direction: column;
    border-radius: 8px;
    border-left: 3px solid transparent;
    background: transparent;
  }

  .version-item:hover {
    background: rgba(255, 255, 255, 0.05);
  }

  /* Active version: solid teal background + matching left rail + outer ring so it stands
     out against neighboring rows whether the panel is dark or hovered. */
  .version-item.selected {
    background: rgba(20, 184, 166, 0.55);
    border-left-color: #14b8a6;
    box-shadow:
      inset 0 0 0 1px rgba(94, 234, 212, 0.6),
      0 0 0 1px rgba(20, 184, 166, 0.35);
  }

  .version-item.selected:hover {
    background: rgba(20, 184, 166, 0.65);
  }

  .version-item.comparing {
    box-shadow: inset 0 0 0 1px rgba(20, 184, 166, 0.35);
  }

  .version-main-row {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    width: 100%;
    justify-content: flex-start;
  }

  .version-identicon-wrapper {
    width: 40px;
    height: 40px;
    flex-shrink: 0;
    border-radius: 4px;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .version-identicon-wrapper .identicon-wrapper,
  .version-identicon-wrapper .identicon-wrapper.identicon-xlarge,
  :host .version-identicon-wrapper .identicon-wrapper {
    width: 40px;
    height: 40px;
  }

  .version-info-text {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 0;
    min-width: 0;
  }

  .version-item .version-number,
  .version-info-text .version-number {
    font-weight: 700;
    color: #ffffff;
    font-size: 1rem;
    line-height: 1.2;
  }

  .version-item .version-date,
  .version-info-text .version-date {
    font-size: 0.65rem;
    color: #9ca3af;
    white-space: nowrap;
  }

  .version-item.selected .version-date {
    color: rgba(255, 255, 255, 0.7);
  }

  .version-diff-column {
    margin-left: auto;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    min-width: 48px;
  }

  .version-diff-selector {
    background: transparent;
    border: none;
    padding: 0;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .version-radio {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    border: 2px solid rgba(255, 255, 255, 0.2);
    position: relative;
    transition: all 0.2s ease;
  }

  .version-radio.is-checked {
    border-color: #14b8a6;
    background: transparent;
    box-shadow: 0 0 8px rgba(20, 184, 166, 0.4);
  }

  .version-radio.is-checked::after {
    content: "";
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #14b8a6;
  }

  .version-diff-stats {
    display: flex;
    gap: 0.5rem;
    font-size: 0.7rem;
    font-weight: 600;
    margin-top: 2px;
  }

  .version-diff-stats .diff-additions {
    color: #10b981 !important;
  }

  .version-diff-stats .diff-deletions {
    color: #ef4444 !important;
  }

  .tags-inline {
    margin-top: 0.35rem;
  }
`;
