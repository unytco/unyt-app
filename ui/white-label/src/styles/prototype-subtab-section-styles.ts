import { css } from "lit";

/** Shared section title + description for Prototype sub-tabs (matches Automation "HoloFuel Network" pattern) */
export const prototypeSubtabSectionStyles = css`
  .prototype-section-heading {
    font-size: 24px;
    font-weight: 600;
    color: var(--sl-color-neutral-0);
    margin: 0 0 var(--sl-spacing-medium) 0;
    padding-bottom: var(--sl-spacing-medium);
    border-bottom: 2px solid var(--sl-color-neutral-500);
  }

  .prototype-section-description {
    color: var(--sl-color-neutral-300);
    font-size: 14px;
    margin: 0 0 var(--sl-spacing-medium) 0;
    line-height: 1.5;
  }

  /* Title + trailing actions; full-width rule under the row */
  .prototype-section-heading-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: var(--sl-spacing-medium);
    margin: 0 0 var(--sl-spacing-medium) 0;
    padding-bottom: var(--sl-spacing-medium);
    border-bottom: 2px solid var(--sl-color-neutral-500);
    flex-wrap: wrap;
  }

  .prototype-section-heading-row .prototype-section-heading--in-row {
    margin: 0;
    padding-bottom: 0;
    border-bottom: none;
    display: flex;
    align-items: center;
    gap: var(--sl-spacing-small);
  }

  .prototype-section-heading-row > .prototype-section-heading--in-row {
    flex: 1;
    min-width: min(240px, 100%);
  }

  .prototype-section-heading-row .list-header-leading .prototype-section-heading--in-row {
    flex: 0 1 auto;
    min-width: 0;
  }

  .prototype-section-heading-row .list-header-leading {
    display: flex;
    align-items: center;
    gap: var(--sl-spacing-medium);
    flex: 1;
    min-width: 0;
    flex-wrap: wrap;
  }
`;
