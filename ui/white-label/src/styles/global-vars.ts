import { css } from "lit";

export const appFontSans = css`
  -apple-system, BlinkMacSystemFont, "Inter", system-ui, "Segoe UI", Roboto, Helvetica, Arial,
  sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol"
`;

export const sharedVars = css`
  :root,
  :host {
    color-scheme: light;

    /*
    * Color Primitives
    */

    /* GRAY */
    --gray-0: #f8f9fa;
    --gray-1: #f4f4f5;
    --gray-2: #e4e4e7;
    --gray-3: #d4d4d8;
    --gray-4: #a1a1aa;
    --gray-5: #71717a;
    --gray-6: #52525b;
    --gray-7: #4f4f5e;
    --gray-8: #3d3d4d;
    --gray-9: #2b2b38;

    /* YELLOW */
    --yellow-0: #fffdf6;
    --yellow-1: #fff7dd;
    --yellow-2: #fff0c0;
    --yellow-3: #ffe697;
    --yellow-4: #ffd75d;
    --yellow-5: #f9c62a;
    --yellow-6: #e4b21a;
    --yellow-7: #b7901c;
    --yellow-8: #745a0a;
    --yellow-9: #4a3906;

    /* BLUE */
    --blue-0: #f1f6fb;
    --blue-1: #e2ecf7;
    --blue-2: #c6d9ef;
    --blue-3: rgb(128, 166, 210);
    --blue-4: rgb(80, 143, 215);
    --blue-5: rgb(32, 105, 190);
    --blue-6: #084fa2;
    --blue-7: #074791;
    --blue-8: #063e7f;
    --blue-9: #05366e;

    /* TEAL */
    --teal-0: #f0fafa;
    --teal-1: #d6f5f5;
    --teal-2: #adeaea;
    --teal-3: #80dede;
    --teal-4: #53d2d2;
    --teal-5: #26c6c5;
    --teal-6: #02b4b3;
    --teal-7: #029190;
    --teal-8: #016c6b;
    --teal-9: #014746;

    /* GREEN */
    --green-0: #f7faf0;
    --green-1: #f0f5e1;
    --green-2: #e1ecc3;
    --green-3: #d2e3a5;
    --green-4: #c3da87;
    --green-5: #b2d680;
    --green-6: #a1c26b;
    --green-7: #8fae56;
    --green-8: #7e9a41;
    --green-9: #6c862c;

    /* ORANGE (IMPROVEME - Build out custom) */
    --orange-0: hsl(48 100% 96.1%);
    --orange-1: hsl(48 96.5% 88.8%);
    --orange-2: hsl(48 96.6% 76.7%);
    --orange-3: hsl(45.9 96.7% 64.5%);
    --orange-4: hsl(43.3 96.4% 56.3%);
    --orange-5: hsl(37.7 92.1% 50.2%);
    --orange-6: hsl(32.1 94.6% 43.7%);
    --orange-7: hsl(26 90.5% 37.1%);
    --orange-8: hsl(22.7 82.5% 31.4%);
    --orange-9: hsl(21.7 77.8% 26.5%);

    /* RED (IMPROVEME - Build out custom) */
    --red-0: hsl(0 85.7% 97.3%);
    --red-1: hsl(0 93.3% 94.1%);
    --red-2: hsl(0 96.3% 89.4%);
    --red-3: hsl(0 93.5% 81.8%);
    --red-4: hsl(0 90.6% 70.8%);
    --red-5: hsl(0 84.2% 60.2%);
    --red-6: hsl(0 72.2% 50.6%);
    --red-7: hsl(0 73.7% 41.8%);
    --red-8: hsl(0 70% 35.3%);
    --red-9: hsl(0 62.8% 30.6%);

    /* PROFILE COLORS */
    --profile-red: #d81d39;
    --profile-tangerine: #db3a1a;
    --profile-orange: #de6616;
    --profile-yellow: #e2b013;
    --profile-lime: #8fae56;
    --profile-green: #a1c26b;
    --profile-teal: #029190;
    --profile-sky: #6fa0d7;
    --profile-blue: #084fa2;
    --profile-purple: #7d52a3;
    --profile-raspberry: #a74e9a;
    --profile-magenta: #c62f81;

    /*
    * Theme Tokens
    */

    /* Primary */
    --sl-color-primary-50: var(--blue-0);
    --sl-color-primary-100: var(--blue-1);
    --sl-color-primary-200: var(--blue-2);
    --sl-color-primary-300: var(--blue-3);
    --sl-color-primary-400: var(--blue-4);
    --sl-color-primary-500: var(--blue-5);
    --sl-color-primary-600: var(--blue-6);
    --sl-color-primary-700: var(--blue-7);
    --sl-color-primary-800: var(--blue-8);
    --sl-color-primary-900: var(--blue-9);
    --sl-color-primary-950: var(--blue-9);

    /* Success */
    --sl-color-success-50: var(--green-0);
    --sl-color-success-100: var(--green-1);
    --sl-color-success-200: var(--green-2);
    --sl-color-success-300: var(--green-3);
    --sl-color-success-400: var(--green-4);
    --sl-color-success-500: var(--green-5);
    --sl-color-success-600: var(--green-6);
    --sl-color-success-700: var(--green-7);
    --sl-color-success-800: var(--green-8);
    --sl-color-success-900: var(--green-9);
    --sl-color-success-950: var(--green-9);

    /* Warning */
    --sl-color-warning-50: var(--yellow-0);
    --sl-color-warning-100: var(--yellow-1);
    --sl-color-warning-200: var(--yellow-2);
    --sl-color-warning-300: var(--yellow-3);
    --sl-color-warning-400: var(--yellow-4);
    --sl-color-warning-500: var(--yellow-5);
    --sl-color-warning-600: var(--yellow-6);
    --sl-color-warning-700: var(--yellow-7);
    --sl-color-warning-800: var(--yellow-8);
    --sl-color-warning-900: var(--yellow-9);
    --sl-color-warning-950: var(--yellow-9);

    /* Danger */
    --sl-color-danger-50: var(--red-0);
    --sl-color-danger-100: var(--red-1);
    --sl-color-danger-200: var(--red-2);
    --sl-color-danger-300: var(--red-3);
    --sl-color-danger-400: var(--red-4);
    --sl-color-danger-500: var(--red-5);
    --sl-color-danger-600: var(--red-6);
    --sl-color-danger-700: var(--red-7);
    --sl-color-danger-800: var(--red-8);
    --sl-color-danger-900: var(--red-9);
    --sl-color-danger-950: var(--red-9);

    /* Neutral */
    --sl-color-neutral-50: var(--gray-0);
    --sl-color-neutral-100: var(--gray-1);
    --sl-color-neutral-200: var(--gray-2);
    --sl-color-neutral-300: var(--gray-3);
    --sl-color-neutral-400: var(--gray-4);
    --sl-color-neutral-500: var(--gray-5);
    --sl-color-neutral-600: var(--gray-6);
    --sl-color-neutral-700: var(--gray-7);
    --sl-color-neutral-800: var(--gray-8);
    --sl-color-neutral-900: var(--gray-9);
    --sl-color-neutral-950: var(--gray-9);

    /* Neutral one-offs */
    --sl-color-neutral-0: hsl(0, 0%, 100%);
    --sl-color-neutral-1000: hsl(0, 0%, 0%);

    /*
    * Border radii
    */

    --sl-border-radius-small: 0.1875rem; /* 3px */
    --sl-border-radius-medium: 0.25rem; /* 4px */
    --sl-border-radius-large: 0.5rem; /* 8px */
    --sl-border-radius-x-large: 1rem; /* 16px */

    --sl-border-radius-circle: 50%;
    --sl-border-radius-pill: 9999px;

    /*
    * Elevations
    */

    --sl-shadow-x-small: 0 1px 2px rgba(0, 0, 0, 0.2);
    --sl-shadow-small: 0px 1px 2px 0px #71717a1f;
    --sl-shadow-medium: 0 2px 4px rgba(0, 0, 0, 0.3);
    --sl-shadow-large: 0px 2px 8px 0px rgb(113 113 122 / 35%);
    --sl-shadow-x-large: 0 4px 16px rgba(0, 0, 0, 0.3);

    /*
    * Spacings
    */

    --sl-spacing-3x-small: 0.125rem; /* 2px */
    --sl-spacing-2x-small: 0.25rem; /* 4px */
    --sl-spacing-x-small: 0.5rem; /* 8px */
    --sl-spacing-small: 0.75rem; /* 12px */
    --sl-spacing-medium: 1rem; /* 16px */
    --sl-spacing-large: 1.25rem; /* 20px */
    --sl-spacing-x-large: 1.75rem; /* 28px */
    --sl-spacing-2x-large: 2.25rem; /* 36px */
    --sl-spacing-3x-large: 3rem; /* 48px */
    --sl-spacing-4x-large: 4.5rem; /* 72px */

    /*
    * Transitions
    */

    --sl-transition-x-slow: 1000ms;
    --sl-transition-slow: 500ms;
    --sl-transition-medium: 250ms;
    --sl-transition-fast: 150ms;
    --sl-transition-x-fast: 50ms;

    /*
    * Typography
    */

    /* Fonts */
    --sl-font-mono: SFMono-Regular, Consolas, "Liberation Mono", Menlo, monospace;
    --sl-font-sans: ${appFontSans};
    --sl-font-serif: Georgia, "Times New Roman", serif;

    /* Font sizes */
    --sl-font-size-2x-small: 0.625rem; /* 10px */
    --sl-font-size-x-small: 0.75rem; /* 12px */
    --sl-font-size-small: 0.875rem; /* 14px */
    --sl-font-size-medium: 1rem; /* 16px */
    --sl-font-size-large: 1.25rem; /* 20px */
    --sl-font-size-x-large: 1.5rem; /* 24px */
    --sl-font-size-2x-large: 2.25rem; /* 36px */
    --sl-font-size-3x-large: 3rem; /* 48px */
    --sl-font-size-4x-large: 4.5rem; /* 72px */

    /* Font weights */
    --sl-font-weight-light: 300;
    --sl-font-weight-normal: 400;
    --sl-font-weight-semibold: 500;
    --sl-font-weight-bold: 700;

    /* Letter spacings */
    --sl-letter-spacing-denser: -0.03em;
    --sl-letter-spacing-dense: -0.015em;
    --sl-letter-spacing-normal: normal;
    --sl-letter-spacing-loose: 0.075em;
    --sl-letter-spacing-looser: 0.15em;

    /* Line heights */
    --sl-line-height-denser: 1;
    --sl-line-height-dense: 1.4;
    --sl-line-height-normal: 1.8;
    --sl-line-height-loose: 2.2;
    --sl-line-height-looser: 2.6;

    /* Focus rings */
    --sl-focus-ring-color: var(--unyt-account-overview-header-bg);
    --sl-focus-ring-style: solid;
    --sl-focus-ring-width: 3px;
    --sl-focus-ring: var(--sl-focus-ring-style) var(--sl-focus-ring-width)
      var(--sl-focus-ring-color);
    --sl-focus-ring-offset: 1px;
    /* The ring on the app's dark (neutral-800) dialog panels, where the ring colour above is
       under 3:1. Primary-400 holds 3:1 against those panels and the white rows they hold. A
       panel sets --sl-focus-ring to this whole value, because --sl-focus-ring takes its colour
       where it is declared, not where the ring is drawn. */
    --unyt-dark-panel-focus-ring: var(--sl-focus-ring-style) var(--sl-focus-ring-width)
      var(--sl-color-primary-400);

    /*
    * Forms
    */

    /* Buttons */
    --sl-button-font-size-small: var(--sl-font-size-x-small);
    --sl-button-font-size-medium: var(--sl-font-size-small);
    --sl-button-font-size-large: var(--sl-font-size-medium);

    /* Inputs */
    --sl-input-height-small: 1.875rem; /* 30px */
    --sl-input-height-medium: 2.5rem; /* 40px */
    --sl-input-height-large: 3.125rem; /* 50px */

    --sl-input-background-color: var(--sl-color-neutral-0);
    /* --sl-input-background-color-hover: var(--sl-color-neutral-600); */
    --sl-input-background-color-focus: var(--sl-input-background-color);
    --sl-input-background-color-disabled: var(--sl-color-neutral-100);
    --sl-input-border-color: var(--sl-color-neutral-400);
    --sl-input-border-color-hover: var(--sl-color-neutral-400);
    --sl-input-border-color-focus: var(--sl-color-neutral-400);
    --sl-input-border-color-disabled: var(--sl-color-neutral-300);
    --sl-input-border-width: 1px;
    --sl-input-required-content: "*";
    --sl-input-required-content-offset: -2px;
    --sl-input-required-content-color: var(--sl-input-label-color);

    --sl-input-border-radius-small: var(--sl-border-radius-medium);
    --sl-input-border-radius-medium: var(--sl-border-radius-medium);
    --sl-input-border-radius-large: var(--sl-border-radius-medium);

    --sl-input-font-family: var(--sl-font-sans);
    --sl-input-font-weight: var(--sl-font-weight-normal);
    --sl-input-font-size-small: var(--sl-font-size-small);
    --sl-input-font-size-medium: var(--sl-font-size-medium);
    --sl-input-font-size-large: var(--sl-font-size-large);
    --sl-input-letter-spacing: var(--sl-letter-spacing-normal);

    --sl-input-color: var(--sl-color-neutral-700);
    --sl-input-color-hover: var(--sl-color-neutral-700);
    --sl-input-color-focus: var(--sl-color-neutral-700);
    --sl-input-color-disabled: var(--sl-color-neutral-900);
    --sl-input-icon-color: var(--sl-color-neutral-500);
    --sl-input-icon-color-hover: var(--sl-color-neutral-600);
    --sl-input-icon-color-focus: var(--sl-color-neutral-600);
    --sl-input-placeholder-color: var(--sl-color-neutral-500);
    --sl-input-placeholder-color-disabled: var(--sl-color-neutral-600);
    --sl-input-spacing-small: var(--sl-spacing-small);
    --sl-input-spacing-medium: var(--sl-spacing-medium);
    --sl-input-spacing-large: var(--sl-spacing-large);

    --sl-input-focus-ring-color: rgba(8, 79, 162, 0.4);
    --sl-input-focus-ring-offset: 0;

    --sl-input-filled-background-color: var(--sl-color-neutral-100);
    --sl-input-filled-background-color-hover: var(--sl-color-neutral-100);
    --sl-input-filled-background-color-focus: var(--sl-color-neutral-100);
    --sl-input-filled-background-color-disabled: var(--sl-color-neutral-100);
    --sl-input-filled-color: var(--sl-color-neutral-800);
    --sl-input-filled-color-hover: var(--sl-color-neutral-800);
    --sl-input-filled-color-focus: var(--sl-color-neutral-700);
    --sl-input-filled-color-disabled: var(--sl-color-neutral-800);

    /* Labels */
    --sl-input-label-font-size-small: var(--sl-font-size-small);
    --sl-input-label-font-size-medium: var(--sl-font-size-medium);
    --sl-input-label-font-size-large: var(--sl-font-size-large);
    --sl-input-label-color: inherit;

    /* Help text */
    --sl-input-help-text-font-size-small: var(--sl-font-size-x-small);
    --sl-input-help-text-font-size-medium: var(--sl-font-size-small);
    --sl-input-help-text-font-size-large: var(--sl-font-size-medium);
    --sl-input-help-text-color: var(--sl-color-neutral-500);

    /* Toggles (checkboxes, radios, switches) */
    --sl-toggle-size-small: 0.875rem; /* 14px */
    --sl-toggle-size-medium: 1.125rem; /* 18px */
    --sl-toggle-size-large: 1.375rem; /* 22px */

    /*
    * Overlays
    */

    --sl-overlay-background-color: rgba(0, 0, 0, 0.65);

    /*
    * Panels
    */

    --round-color: var(--sl-color-neutral-0);
    --sl-panel-border-color: var(--sl-color-neutral-200);
    --sl-panel-border-width: 1px;
    --width: 800px;
    --sl-panel-background-color: var(--sl-color-neutral-0);

    /*
    * Tooltips
    */

    --sl-tooltip-border-radius: var(--sl-border-radius-medium);
    --sl-tooltip-background-color: var(--sl-color-neutral-0);
    --sl-tooltip-color: var(--sl-color-neutral-900);
    --sl-tooltip-font-family: var(--sl-font-sans);
    --sl-tooltip-font-weight: var(--sl-font-weight-normal);
    --sl-tooltip-font-size: var(--sl-font-size-small);
    --sl-tooltip-line-height: var(--sl-line-height-dense);
    --sl-tooltip-padding: var(--sl-spacing-2x-small) var(--sl-spacing-x-small);
    --sl-tooltip-arrow-size: 6px;

    /*
    * Z-indexes
    */

    --sl-z-index-drawer: 1000;
    --sl-z-index-dialog: 2000;
    --sl-z-index-dropdown: 3000;
    /* Above every hand-rolled overlay in the app, the highest being the error banner's
       portal at 10006. A toast reports on what the user just did, so a wizard, dialog or
       banner covering it makes the action look like it did nothing. */
    --sl-z-index-toast: 10010;
    --sl-z-index-tooltip: 5000;

    --unyt-table-header-bg: #d1d1d4;
    --unyt-account-overview-header-bg: #5e5e73;
    --unyt-table-bg: #e6e6e9;
    /* Build tab left column: .main-content.dev (neutral-800) + .two-column tint + folder-tree overlay */
    --unyt-build-left-panel-bg:
      linear-gradient(0deg, rgba(0, 0, 0, 0.15), rgba(0, 0, 0, 0.15)),
      linear-gradient(0deg, rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.05)),
      var(--sl-color-neutral-800);
    --unyt-interaction-table-text-color: #2b2b38;
    --unyt-dialog-panel-border-radius: 8px;

    --unyt-main-bg-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1487.27 419.33'%3E%3Cdefs%3E%3Cstyle%3E.cls-1%7Bfill:none;stroke:rgba(0,0,0,0.03);stroke-miterlimit:10;stroke-width:5.03px;%7D%3C/style%3E%3C/defs%3E%3Cg id='Layer_2' data-name='Layer 2'%3E%3Cg id='Layer_1-2' data-name='Layer 1'%3E%3Cpath class='cls-1' d='M14.22,46V10a7.52,7.52,0,0,1,7.51-7.52H41.59A7.52,7.52,0,0,1,49.1,10V43.78'/%3E%3Cpath class='cls-1' d='M49.1,43.78V77.53a7.52,7.52,0,0,0,7.52,7.52H76.47A7.52,7.52,0,0,0,84,77.53V42'/%3E%3Cpath class='cls-1' d='M84,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,118.88,10V43.78'/%3E%3Cpath class='cls-1' d='M118.88,42V77.53a7.52,7.52,0,0,0,7.51,7.52h19.86a7.52,7.52,0,0,0,7.51-7.52V43.78'/%3E%3Cpath class='cls-1' d='M153.76,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,188.65,10V43.78'/%3E%3Cpath class='cls-1' d='M223.54,42V77.53A7.52,7.52,0,0,1,216,85.05H196.17a7.52,7.52,0,0,1-7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M223.54,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86A7.52,7.52,0,0,1,258.42,10V43.78'/%3E%3Cpath class='cls-1' d='M293.31,43.78V77.53a7.52,7.52,0,0,1-7.51,7.52H265.94a7.52,7.52,0,0,1-7.52-7.52V42'/%3E%3Cpath class='cls-1' d='M293.31,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,328.2,10V43.78'/%3E%3Cpath class='cls-1' d='M363.08,43.78V77.53a7.52,7.52,0,0,1-7.51,7.52H335.71a7.52,7.52,0,0,1-7.51-7.52V43.78'/%3E%3Cpath class='cls-1' d='M363.08,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.86A7.52,7.52,0,0,1,398,10V43.78'/%3E%3Cpath class='cls-1' d='M432.86,35.6V77.53a7.52,7.52,0,0,1-7.52,7.52H405.49A7.52,7.52,0,0,1,398,77.53V35.6'/%3E%3Cpath class='cls-1' d='M432.86,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86A7.52,7.52,0,0,1,467.74,10V46'/%3E%3Crect class='cls-1' x='456.04' y='45.96' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='2.51' y='45.96' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M14.22,156.12V120.18a7.51,7.51,0,0,1,7.51-7.51H41.59a7.51,7.51,0,0,1,7.51,7.51v33.76'/%3E%3Cpath class='cls-1' d='M49.1,153.94v33.75a7.52,7.52,0,0,0,7.52,7.51H76.47A7.51,7.51,0,0,0,84,187.69V149'/%3E%3Cpath class='cls-1' d='M84,153.94V120.18a7.51,7.51,0,0,1,7.52-7.51h19.85a7.52,7.52,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M118.88,149v38.73a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V153.94'/%3E%3Cpath class='cls-1' d='M153.76,153.94V120.18a7.52,7.52,0,0,1,7.52-7.51h19.85a7.51,7.51,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M188.65,153.94v33.75a7.52,7.52,0,0,0,7.52,7.51H216a7.52,7.52,0,0,0,7.52-7.51V131.63a7.26,7.26,0,0,1,7.25-7.26h14.58'/%3E%3Crect class='cls-1' x='2.51' y='156.12' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='456.49' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='456.49' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='403.71' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='403.71' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='350.93' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='350.93' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='298.15' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='298.15' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='245.37' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='245.37' y='167.82' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M468.19,267.58V231.65a7.51,7.51,0,0,0-7.51-7.52H440.82a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M433.31,265.4v33.75a7.52,7.52,0,0,1-7.52,7.51H405.94a7.51,7.51,0,0,1-7.52-7.51V263.6'/%3E%3Cpath class='cls-1' d='M398.42,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H371.05a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M363.53,263.6v35.55a7.51,7.51,0,0,1-7.51,7.51H336.16a7.51,7.51,0,0,1-7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M328.65,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H301.27a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M258.87,263.6v35.55a7.52,7.52,0,0,0,7.52,7.51h19.85a7.52,7.52,0,0,0,7.52-7.51V265.4'/%3E%3Cpath class='cls-1' d='M258.87,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52H231.5a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M189.1,265.4v33.75a7.51,7.51,0,0,0,7.51,7.51h19.86a7.52,7.52,0,0,0,7.52-7.51V263.6'/%3E%3Cpath class='cls-1' d='M189.1,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H161.73a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M119.33,265.4v33.75a7.51,7.51,0,0,0,7.51,7.51H146.7a7.51,7.51,0,0,0,7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M119.33,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H92a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M49.55,257.22v41.93a7.52,7.52,0,0,0,7.52,7.51H76.92a7.52,7.52,0,0,0,7.52-7.51V257.22'/%3E%3Cpath class='cls-1' d='M49.55,265.4V231.65A7.51,7.51,0,0,0,42,224.13H22.18a7.51,7.51,0,0,0-7.51,7.52v35.93'/%3E%3Crect class='cls-1' x='2.96' y='267.58' width='23.41' height='23.41' transform='translate(29.33 558.57) rotate(180)'/%3E%3Crect class='cls-1' x='456.49' y='267.58' width='23.41' height='23.41' transform='translate(936.39 558.57) rotate(180)'/%3E%3Cpath class='cls-1' d='M468.19,377.74V341.8a7.51,7.51,0,0,0-7.51-7.51H440.82a7.51,7.51,0,0,0-7.51,7.51v33.75'/%3E%3Cpath class='cls-1' d='M433.31,375.55V409.3a7.52,7.52,0,0,1-7.52,7.52H405.94a7.52,7.52,0,0,1-7.52-7.51V370.58'/%3E%3Cpath class='cls-1' d='M398.42,375.55V341.8a7.52,7.52,0,0,0-7.52-7.51H371.05a7.52,7.52,0,0,0-7.52,7.51v33.75'/%3E%3Cpath class='cls-1' d='M363.53,370.58V409.3a7.52,7.52,0,0,1-7.51,7.52H336.16a7.52,7.52,0,0,1-7.51-7.52V375.55'/%3E%3Cpath class='cls-1' d='M328.65,375.55V341.8a7.52,7.52,0,0,0-7.52-7.51H301.27a7.51,7.51,0,0,0-7.51,7.51v33.75'/%3E%3Cpath class='cls-1' d='M293.76,375.55V409.3a7.52,7.52,0,0,1-7.52,7.52H266.39a7.52,7.52,0,0,1-7.52-7.52V353.25a7.26,7.26,0,0,0-7.26-7.26H237'/%3E%3Crect class='cls-1' x='456.49' y='377.74' width='23.41' height='23.41' transform='translate(936.39 778.88) rotate(180)'/%3E%3Crect class='cls-1' x='2.51' y='334.29' width='23.41' height='23.41' transform='translate(28.43 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='2.51' y='389.44' width='23.41' height='23.41' transform='translate(28.43 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='55.29' y='334.29' width='23.41' height='23.41' transform='translate(133.99 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='55.29' y='389.44' width='23.41' height='23.41' transform='translate(133.99 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='108.07' y='334.29' width='23.41' height='23.41' transform='translate(239.55 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='108.07' y='389.44' width='23.41' height='23.41' transform='translate(239.55 802.29) rotate(-180)'/%3E%3Crect class='cls-1' x='160.85' y='334.29' width='23.41' height='23.41' transform='translate(345.11 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='160.85' y='389.44' width='23.41' height='23.41' transform='translate(345.11 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='213.63' y='334.29' width='23.41' height='23.41' transform='translate(450.66 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='213.63' y='389.44' width='23.41' height='23.41' transform='translate(450.66 802.29) rotate(-180)'/%3E%3Cpath class='cls-1' d='M516.65,46V10a7.52,7.52,0,0,1,7.51-7.52H544A7.52,7.52,0,0,1,551.54,10V43.78'/%3E%3Cpath class='cls-1' d='M551.54,43.78V77.53a7.52,7.52,0,0,0,7.51,7.52h19.86a7.52,7.52,0,0,0,7.51-7.52V42'/%3E%3Cpath class='cls-1' d='M586.42,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,621.31,10V43.78'/%3E%3Cpath class='cls-1' d='M621.31,42V77.53a7.52,7.52,0,0,0,7.51,7.52h19.86a7.52,7.52,0,0,0,7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M656.2,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86A7.52,7.52,0,0,1,691.08,10V43.78'/%3E%3Cpath class='cls-1' d='M726,42V77.53a7.52,7.52,0,0,1-7.52,7.52H698.6a7.52,7.52,0,0,1-7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M726,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,760.86,10V43.78'/%3E%3Cpath class='cls-1' d='M795.74,43.78V77.53a7.52,7.52,0,0,1-7.51,7.52H768.37a7.52,7.52,0,0,1-7.51-7.52V42'/%3E%3Cpath class='cls-1' d='M795.74,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,830.63,10V43.78'/%3E%3Cpath class='cls-1' d='M865.52,43.78V77.53A7.52,7.52,0,0,1,858,85.05H838.15a7.52,7.52,0,0,1-7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M865.52,43.78V10A7.52,7.52,0,0,1,873,2.51h19.86A7.52,7.52,0,0,1,900.4,10V43.78'/%3E%3Cpath class='cls-1' d='M935.29,35.6V77.53a7.52,7.52,0,0,1-7.52,7.52H907.92a7.52,7.52,0,0,1-7.52-7.52V35.6'/%3E%3Cpath class='cls-1' d='M935.29,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,970.18,10V46'/%3E%3Crect class='cls-1' x='958.47' y='45.96' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='504.95' y='45.96' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M516.65,156.12V120.18a7.51,7.51,0,0,1,7.51-7.51H544a7.52,7.52,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M551.54,153.94v33.75a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V149'/%3E%3Cpath class='cls-1' d='M586.42,153.94V120.18a7.52,7.52,0,0,1,7.52-7.51h19.85a7.52,7.52,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M621.31,149v38.73a7.51,7.51,0,0,0,7.51,7.51h19.86a7.52,7.52,0,0,0,7.52-7.51V153.94'/%3E%3Cpath class='cls-1' d='M656.2,153.94V120.18a7.51,7.51,0,0,1,7.51-7.51h19.86a7.51,7.51,0,0,1,7.51,7.51v33.76'/%3E%3Cpath class='cls-1' d='M691.08,153.94v33.75a7.52,7.52,0,0,0,7.52,7.51h19.85a7.52,7.52,0,0,0,7.52-7.51V131.63a7.26,7.26,0,0,1,7.26-7.26h14.58'/%3E%3Crect class='cls-1' x='504.95' y='156.12' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='958.92' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='958.92' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='906.14' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='906.14' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='853.36' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='853.36' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='800.59' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='800.59' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='747.81' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='747.81' y='167.82' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M970.63,267.58V231.65a7.52,7.52,0,0,0-7.52-7.52H943.25a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M935.74,265.4v33.75a7.52,7.52,0,0,1-7.52,7.51H908.37a7.52,7.52,0,0,1-7.52-7.51V263.6'/%3E%3Cpath class='cls-1' d='M900.85,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52H873.48a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M866,263.6v35.55a7.52,7.52,0,0,1-7.52,7.51H838.59a7.51,7.51,0,0,1-7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M831.08,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H803.71a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M761.31,263.6v35.55a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M761.31,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H733.93a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M691.53,265.4v33.75a7.52,7.52,0,0,0,7.52,7.51H718.9a7.52,7.52,0,0,0,7.52-7.51V263.6'/%3E%3Cpath class='cls-1' d='M691.53,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52H664.16a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M621.76,265.4v33.75a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M621.76,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H594.39a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M552,257.22v41.93a7.52,7.52,0,0,0,7.52,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V257.22'/%3E%3Cpath class='cls-1' d='M552,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52H524.61a7.51,7.51,0,0,0-7.51,7.52v35.93'/%3E%3Crect class='cls-1' x='505.39' y='267.58' width='23.41' height='23.41' transform='translate(1034.2 558.57) rotate(180)'/%3E%3Crect class='cls-1' x='958.92' y='267.58' width='23.41' height='23.41' transform='translate(1941.25 558.57) rotate(180)'/%3E%3Cpath class='cls-1' d='M970.63,377.74V341.8a7.52,7.52,0,0,0-7.52-7.51H943.25a7.51,7.51,0,0,0-7.51,7.51v33.75'/%3E%3Cpath class='cls-1' d='M935.74,375.55V409.3a7.52,7.52,0,0,1-7.52,7.52H908.37a7.52,7.52,0,0,1-7.52-7.52V370.58'/%3E%3Cpath class='cls-1' d='M900.85,375.55V341.8a7.51,7.51,0,0,0-7.51-7.51H873.48A7.51,7.51,0,0,0,866,341.8v33.75'/%3E%3Cpath class='cls-1' d='M866,370.58V409.3a7.52,7.52,0,0,1-7.52,7.52H838.59a7.52,7.52,0,0,1-7.51-7.52V375.55'/%3E%3Cpath class='cls-1' d='M831.08,375.55V341.8a7.52,7.52,0,0,0-7.52-7.51H803.71a7.52,7.52,0,0,0-7.52,7.51v33.75'/%3E%3Cpath class='cls-1' d='M796.19,375.55V409.3a7.52,7.52,0,0,1-7.51,7.52H768.82a7.52,7.52,0,0,1-7.51-7.52V353.25a7.26,7.26,0,0,0-7.26-7.26H739.47'/%3E%3Crect class='cls-1' x='958.92' y='377.74' width='23.41' height='23.41' transform='translate(1941.25 778.88) rotate(180)'/%3E%3Crect class='cls-1' x='504.95' y='334.29' width='23.41' height='23.41' transform='translate(1033.3 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='504.95' y='389.44' width='23.41' height='23.41' transform='translate(1033.3 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='557.72' y='334.29' width='23.41' height='23.41' transform='translate(1138.86 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='557.72' y='389.44' width='23.41' height='23.41' transform='translate(1138.86 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='610.5' y='334.29' width='23.41' height='23.41' transform='translate(1244.41 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='610.5' y='389.44' width='23.41' height='23.41' transform='translate(1244.41 802.29) rotate(-180)'/%3E%3Crect class='cls-1' x='663.28' y='334.29' width='23.41' height='23.41' transform='translate(1349.97 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='663.28' y='389.44' width='23.41' height='23.41' transform='translate(1349.97 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='716.06' y='334.29' width='23.41' height='23.41' transform='translate(1455.53 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='716.06' y='389.44' width='23.41' height='23.41' transform='translate(1455.53 802.29) rotate(-180)'/%3E%3Cpath class='cls-1' d='M1019.08,46V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,1054,10V43.78'/%3E%3Cpath class='cls-1' d='M1054,43.78V77.53a7.52,7.52,0,0,0,7.51,7.52h19.86a7.52,7.52,0,0,0,7.52-7.52V42'/%3E%3Cpath class='cls-1' d='M1088.86,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86a7.52,7.52,0,0,1,7.51,7.52V43.78'/%3E%3Cpath class='cls-1' d='M1123.74,42V77.53a7.52,7.52,0,0,0,7.52,7.52h19.85a7.52,7.52,0,0,0,7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M1158.63,43.78V10a7.52,7.52,0,0,1,7.51-7.52H1186a7.52,7.52,0,0,1,7.52,7.52V43.78'/%3E%3Cpath class='cls-1' d='M1228.4,42V77.53a7.52,7.52,0,0,1-7.51,7.52H1201a7.52,7.52,0,0,1-7.51-7.52V43.78'/%3E%3Cpath class='cls-1' d='M1228.4,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85a7.52,7.52,0,0,1,7.52,7.52V43.78'/%3E%3Cpath class='cls-1' d='M1298.18,43.78V77.53a7.52,7.52,0,0,1-7.52,7.52H1270.8a7.52,7.52,0,0,1-7.51-7.52V42'/%3E%3Cpath class='cls-1' d='M1298.18,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86a7.52,7.52,0,0,1,7.51,7.52V43.78'/%3E%3Cpath class='cls-1' d='M1368,43.78V77.53a7.52,7.52,0,0,1-7.52,7.52h-19.85a7.52,7.52,0,0,1-7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M1368,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86a7.52,7.52,0,0,1,7.52,7.52V43.78'/%3E%3Cpath class='cls-1' d='M1437.72,35.6V77.53a7.52,7.52,0,0,1-7.51,7.52h-19.86a7.52,7.52,0,0,1-7.51-7.52V35.6'/%3E%3Cpath class='cls-1' d='M1437.72,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85a7.52,7.52,0,0,1,7.52,7.52V46'/%3E%3Crect class='cls-1' x='1460.91' y='45.96' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1007.38' y='45.96' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M1019.08,156.12V120.18a7.52,7.52,0,0,1,7.52-7.51h19.85a7.52,7.52,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M1054,153.94v33.75a7.51,7.51,0,0,0,7.51,7.51h19.86a7.52,7.52,0,0,0,7.52-7.51V149'/%3E%3Cpath class='cls-1' d='M1088.86,153.94V120.18a7.51,7.51,0,0,1,7.51-7.51h19.86a7.51,7.51,0,0,1,7.51,7.51v33.76'/%3E%3Cpath class='cls-1' d='M1123.74,149v38.73a7.52,7.52,0,0,0,7.52,7.51h19.85a7.52,7.52,0,0,0,7.52-7.51V153.94'/%3E%3Cpath class='cls-1' d='M1158.63,153.94V120.18a7.51,7.51,0,0,1,7.51-7.51H1186a7.52,7.52,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M1193.52,153.94v33.75a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V131.63a7.26,7.26,0,0,1,7.26-7.26h14.58'/%3E%3Crect class='cls-1' x='1007.38' y='156.12' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1461.35' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1461.35' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1408.58' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1408.58' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1355.8' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1355.8' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1303.02' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1303.02' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1250.24' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1250.24' y='167.82' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M1473.06,267.58V231.65a7.52,7.52,0,0,0-7.52-7.52h-19.85a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1438.17,265.4v33.75a7.51,7.51,0,0,1-7.51,7.51H1410.8a7.52,7.52,0,0,1-7.52-7.51V263.6'/%3E%3Cpath class='cls-1' d='M1403.28,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52h-19.86a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1368.4,263.6v35.55a7.52,7.52,0,0,1-7.52,7.51H1341a7.52,7.52,0,0,1-7.52-7.51V265.4'/%3E%3Cpath class='cls-1' d='M1333.51,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52h-19.86a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1263.74,263.6v35.55a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M1263.74,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52h-19.85a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1194,265.4v33.75a7.52,7.52,0,0,0,7.52,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V263.6'/%3E%3Cpath class='cls-1' d='M1194,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52h-19.86a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1124.19,265.4v33.75a7.52,7.52,0,0,0,7.52,7.51h19.85a7.52,7.52,0,0,0,7.52-7.51V265.4'/%3E%3Cpath class='cls-1' d='M1124.19,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52h-19.86a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1054.42,257.22v41.93a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V257.22'/%3E%3Cpath class='cls-1' d='M1054.42,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52h-19.85a7.52,7.52,0,0,0-7.52,7.52v35.93'/%3E%3Crect class='cls-1' x='1007.83' y='267.58' width='23.41' height='23.41' transform='translate(2039.06 558.57) rotate(180)'/%3E%3Crect class='cls-1' x='1461.35' y='267.58' width='23.41' height='23.41' transform='translate(2946.12 558.57) rotate(180)'/%3E%3Cpath class='cls-1' d='M1473.06,377.74V341.8a7.52,7.52,0,0,0-7.52-7.51h-19.85a7.52,7.52,0,0,0-7.52,7.51v33.75'/%3E%3Cpath class='cls-1' d='M1438.17,375.55V409.3a7.52,7.52,0,0,1-7.51,7.52H1410.8a7.52,7.52,0,0,1-7.52-7.52V370.58'/%3E%3Cpath class='cls-1' d='M1403.28,375.55V341.8a7.51,7.51,0,0,0-7.51-7.51h-19.86a7.51,7.51,0,0,0-7.51,7.51v33.75'/%3E%3Cpath class='cls-1' d='M1368.4,370.58V409.3a7.52,7.52,0,0,1-7.52,7.52H1341a7.52,7.52,0,0,1-7.52-7.51V375.55'/%3E%3Cpath class='cls-1' d='M1333.51,375.55V341.8a7.51,7.51,0,0,0-7.51-7.51h-19.86a7.52,7.52,0,0,0-7.52,7.51v33.75'/%3E%3Cpath class='cls-1' d='M1298.62,375.55V409.3a7.52,7.52,0,0,1-7.51,7.52h-19.86a7.52,7.52,0,0,1-7.51-7.52V353.25a7.26,7.26,0,0,0-7.26-7.26H1241.9'/%3E%3Crect class='cls-1' x='1461.35' y='377.74' width='23.41' height='23.41' transform='translate(2946.12 778.88) rotate(180)'/%3E%3Crect class='cls-1' x='1007.38' y='334.29' width='23.41' height='23.41' transform='translate(2038.16 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='1007.38' y='389.44' width='23.41' height='23.41' transform='translate(2038.16 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='1060.16' y='334.29' width='23.41' height='23.41' transform='translate(2143.72 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='1060.16' y='389.44' width='23.41' height='23.41' transform='translate(2143.72 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='1112.94' y='334.29' width='23.41' height='23.41' transform='translate(2249.28 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='1112.94' y='389.44' width='23.41' height='23.41' transform='translate(2249.28 802.29) rotate(-180)'/%3E%3Crect class='cls-1' x='1165.71' y='334.29' width='23.41' height='23.41' transform='translate(2354.84 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='1165.71' y='389.44' width='23.41' height='23.41' transform='translate(2354.84 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='1218.49' y='334.29' width='23.41' height='23.41' transform='translate(2460.39 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='1218.49' y='389.44' width='23.41' height='23.41' transform='translate(2460.39 802.29) rotate(-180)'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E");
    --unyt-main-bg-size: 185px 52px;
    --unyt-main-bg-size-large: 743px 209px;
    --unyt-main-bg: var(--sl-color-neutral-100) var(--unyt-main-bg-image) repeat local;
    --unyt-main-bg-image-dark: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1487.27 419.33'%3E%3Cdefs%3E%3Cstyle%3E.cls-1%7Bfill:none;stroke:rgba(255,255,255,0.05);stroke-miterlimit:10;stroke-width:5.03px;%7D%3C/style%3E%3C/defs%3E%3Cg id='Layer_2' data-name='Layer 2'%3E%3Cg id='Layer_1-2' data-name='Layer 1'%3E%3Cpath class='cls-1' d='M14.22,46V10a7.52,7.52,0,0,1,7.51-7.52H41.59A7.52,7.52,0,0,1,49.1,10V43.78'/%3E%3Cpath class='cls-1' d='M49.1,43.78V77.53a7.52,7.52,0,0,0,7.52,7.52H76.47A7.52,7.52,0,0,0,84,77.53V42'/%3E%3Cpath class='cls-1' d='M84,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,118.88,10V43.78'/%3E%3Cpath class='cls-1' d='M118.88,42V77.53a7.52,7.52,0,0,0,7.51,7.52h19.86a7.52,7.52,0,0,0,7.51-7.52V43.78'/%3E%3Cpath class='cls-1' d='M153.76,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,188.65,10V43.78'/%3E%3Cpath class='cls-1' d='M223.54,42V77.53A7.52,7.52,0,0,1,216,85.05H196.17a7.52,7.52,0,0,1-7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M223.54,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86A7.52,7.52,0,0,1,258.42,10V43.78'/%3E%3Cpath class='cls-1' d='M293.31,43.78V77.53a7.52,7.52,0,0,1-7.51,7.52H265.94a7.52,7.52,0,0,1-7.52-7.52V42'/%3E%3Cpath class='cls-1' d='M293.31,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,328.2,10V43.78'/%3E%3Cpath class='cls-1' d='M363.08,43.78V77.53a7.52,7.52,0,0,1-7.51,7.52H335.71a7.52,7.52,0,0,1-7.51-7.52V43.78'/%3E%3Cpath class='cls-1' d='M363.08,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.86A7.52,7.52,0,0,1,398,10V43.78'/%3E%3Cpath class='cls-1' d='M432.86,35.6V77.53a7.52,7.52,0,0,1-7.52,7.52H405.49A7.52,7.52,0,0,1,398,77.53V35.6'/%3E%3Cpath class='cls-1' d='M432.86,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86A7.52,7.52,0,0,1,467.74,10V46'/%3E%3Crect class='cls-1' x='456.04' y='45.96' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='2.51' y='45.96' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M14.22,156.12V120.18a7.51,7.51,0,0,1,7.51-7.51H41.59a7.51,7.51,0,0,1,7.51,7.51v33.76'/%3E%3Cpath class='cls-1' d='M49.1,153.94v33.75a7.52,7.52,0,0,0,7.52,7.51H76.47A7.51,7.51,0,0,0,84,187.69V149'/%3E%3Cpath class='cls-1' d='M84,153.94V120.18a7.51,7.51,0,0,1,7.52-7.51h19.85a7.52,7.52,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M118.88,149v38.73a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V153.94'/%3E%3Cpath class='cls-1' d='M153.76,153.94V120.18a7.52,7.52,0,0,1,7.52-7.51h19.85a7.51,7.51,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M188.65,153.94v33.75a7.52,7.52,0,0,0,7.52,7.51H216a7.52,7.52,0,0,0,7.52-7.51V131.63a7.26,7.26,0,0,1,7.25-7.26h14.58'/%3E%3Crect class='cls-1' x='2.51' y='156.12' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='456.49' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='456.49' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='403.71' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='403.71' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='350.93' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='350.93' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='298.15' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='298.15' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='245.37' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='245.37' y='167.82' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M468.19,267.58V231.65a7.51,7.51,0,0,0-7.51-7.52H440.82a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M433.31,265.4v33.75a7.52,7.52,0,0,1-7.52,7.51H405.94a7.51,7.51,0,0,1-7.52-7.51V263.6'/%3E%3Cpath class='cls-1' d='M398.42,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H371.05a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M363.53,263.6v35.55a7.51,7.51,0,0,1-7.51,7.51H336.16a7.51,7.51,0,0,1-7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M328.65,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H301.27a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M258.87,263.6v35.55a7.52,7.52,0,0,0,7.52,7.51h19.85a7.52,7.52,0,0,0,7.52-7.51V265.4'/%3E%3Cpath class='cls-1' d='M258.87,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52H231.5a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M189.1,265.4v33.75a7.51,7.51,0,0,0,7.51,7.51h19.86a7.52,7.52,0,0,0,7.52-7.51V263.6'/%3E%3Cpath class='cls-1' d='M189.1,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H161.73a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M119.33,265.4v33.75a7.51,7.51,0,0,0,7.51,7.51H146.7a7.51,7.51,0,0,0,7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M119.33,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H92a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M49.55,257.22v41.93a7.52,7.52,0,0,0,7.52,7.51H76.92a7.52,7.52,0,0,0,7.52-7.51V257.22'/%3E%3Cpath class='cls-1' d='M49.55,265.4V231.65A7.51,7.51,0,0,0,42,224.13H22.18a7.51,7.51,0,0,0-7.51,7.52v35.93'/%3E%3Crect class='cls-1' x='2.96' y='267.58' width='23.41' height='23.41' transform='translate(29.33 558.57) rotate(180)'/%3E%3Crect class='cls-1' x='456.49' y='267.58' width='23.41' height='23.41' transform='translate(936.39 558.57) rotate(180)'/%3E%3Cpath class='cls-1' d='M468.19,377.74V341.8a7.51,7.51,0,0,0-7.51-7.51H440.82a7.51,7.51,0,0,0-7.51,7.51v33.75'/%3E%3Cpath class='cls-1' d='M433.31,375.55V409.3a7.52,7.52,0,0,1-7.52,7.52H405.94a7.52,7.52,0,0,1-7.52-7.51V370.58'/%3E%3Cpath class='cls-1' d='M398.42,375.55V341.8a7.52,7.52,0,0,0-7.52-7.51H371.05a7.52,7.52,0,0,0-7.52,7.51v33.75'/%3E%3Cpath class='cls-1' d='M363.53,370.58V409.3a7.52,7.52,0,0,1-7.51,7.52H336.16a7.52,7.52,0,0,1-7.51-7.52V375.55'/%3E%3Cpath class='cls-1' d='M328.65,375.55V341.8a7.52,7.52,0,0,0-7.52-7.51H301.27a7.51,7.51,0,0,0-7.51,7.51v33.75'/%3E%3Cpath class='cls-1' d='M293.76,375.55V409.3a7.52,7.52,0,0,1-7.52,7.52H266.39a7.52,7.52,0,0,1-7.52-7.52V353.25a7.26,7.26,0,0,0-7.26-7.26H237'/%3E%3Crect class='cls-1' x='456.49' y='377.74' width='23.41' height='23.41' transform='translate(936.39 778.88) rotate(180)'/%3E%3Crect class='cls-1' x='2.51' y='334.29' width='23.41' height='23.41' transform='translate(28.43 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='2.51' y='389.44' width='23.41' height='23.41' transform='translate(28.43 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='55.29' y='334.29' width='23.41' height='23.41' transform='translate(133.99 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='55.29' y='389.44' width='23.41' height='23.41' transform='translate(133.99 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='108.07' y='334.29' width='23.41' height='23.41' transform='translate(239.55 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='108.07' y='389.44' width='23.41' height='23.41' transform='translate(239.55 802.29) rotate(-180)'/%3E%3Crect class='cls-1' x='160.85' y='334.29' width='23.41' height='23.41' transform='translate(345.11 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='160.85' y='389.44' width='23.41' height='23.41' transform='translate(345.11 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='213.63' y='334.29' width='23.41' height='23.41' transform='translate(450.66 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='213.63' y='389.44' width='23.41' height='23.41' transform='translate(450.66 802.29) rotate(-180)'/%3E%3Cpath class='cls-1' d='M516.65,46V10a7.52,7.52,0,0,1,7.51-7.52H544A7.52,7.52,0,0,1,551.54,10V43.78'/%3E%3Cpath class='cls-1' d='M551.54,43.78V77.53a7.52,7.52,0,0,0,7.51,7.52h19.86a7.52,7.52,0,0,0,7.51-7.52V42'/%3E%3Cpath class='cls-1' d='M586.42,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,621.31,10V43.78'/%3E%3Cpath class='cls-1' d='M621.31,42V77.53a7.52,7.52,0,0,0,7.51,7.52h19.86a7.52,7.52,0,0,0,7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M656.2,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86A7.52,7.52,0,0,1,691.08,10V43.78'/%3E%3Cpath class='cls-1' d='M726,42V77.53a7.52,7.52,0,0,1-7.52,7.52H698.6a7.52,7.52,0,0,1-7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M726,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,760.86,10V43.78'/%3E%3Cpath class='cls-1' d='M795.74,43.78V77.53a7.52,7.52,0,0,1-7.51,7.52H768.37a7.52,7.52,0,0,1-7.51-7.52V42'/%3E%3Cpath class='cls-1' d='M795.74,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,830.63,10V43.78'/%3E%3Cpath class='cls-1' d='M865.52,43.78V77.53A7.52,7.52,0,0,1,858,85.05H838.15a7.52,7.52,0,0,1-7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M865.52,43.78V10A7.52,7.52,0,0,1,873,2.51h19.86A7.52,7.52,0,0,1,900.4,10V43.78'/%3E%3Cpath class='cls-1' d='M935.29,35.6V77.53a7.52,7.52,0,0,1-7.52,7.52H907.92a7.52,7.52,0,0,1-7.52-7.52V35.6'/%3E%3Cpath class='cls-1' d='M935.29,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,970.18,10V46'/%3E%3Crect class='cls-1' x='958.47' y='45.96' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='504.95' y='45.96' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M516.65,156.12V120.18a7.51,7.51,0,0,1,7.51-7.51H544a7.52,7.52,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M551.54,153.94v33.75a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V149'/%3E%3Cpath class='cls-1' d='M586.42,153.94V120.18a7.52,7.52,0,0,1,7.52-7.51h19.85a7.52,7.52,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M621.31,149v38.73a7.51,7.51,0,0,0,7.51,7.51h19.86a7.52,7.52,0,0,0,7.52-7.51V153.94'/%3E%3Cpath class='cls-1' d='M656.2,153.94V120.18a7.51,7.51,0,0,1,7.51-7.51h19.86a7.51,7.51,0,0,1,7.51,7.51v33.76'/%3E%3Cpath class='cls-1' d='M691.08,153.94v33.75a7.52,7.52,0,0,0,7.52,7.51h19.85a7.52,7.52,0,0,0,7.52-7.51V131.63a7.26,7.26,0,0,1,7.26-7.26h14.58'/%3E%3Crect class='cls-1' x='504.95' y='156.12' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='958.92' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='958.92' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='906.14' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='906.14' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='853.36' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='853.36' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='800.59' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='800.59' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='747.81' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='747.81' y='167.82' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M970.63,267.58V231.65a7.52,7.52,0,0,0-7.52-7.52H943.25a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M935.74,265.4v33.75a7.52,7.52,0,0,1-7.52,7.51H908.37a7.52,7.52,0,0,1-7.52-7.51V263.6'/%3E%3Cpath class='cls-1' d='M900.85,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52H873.48a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M866,263.6v35.55a7.52,7.52,0,0,1-7.52,7.51H838.59a7.51,7.51,0,0,1-7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M831.08,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H803.71a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M761.31,263.6v35.55a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M761.31,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H733.93a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M691.53,265.4v33.75a7.52,7.52,0,0,0,7.52,7.51H718.9a7.52,7.52,0,0,0,7.52-7.51V263.6'/%3E%3Cpath class='cls-1' d='M691.53,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52H664.16a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M621.76,265.4v33.75a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M621.76,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H594.39a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M552,257.22v41.93a7.52,7.52,0,0,0,7.52,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V257.22'/%3E%3Cpath class='cls-1' d='M552,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52H524.61a7.51,7.51,0,0,0-7.51,7.52v35.93'/%3E%3Crect class='cls-1' x='505.39' y='267.58' width='23.41' height='23.41' transform='translate(1034.2 558.57) rotate(180)'/%3E%3Crect class='cls-1' x='958.92' y='267.58' width='23.41' height='23.41' transform='translate(1941.25 558.57) rotate(180)'/%3E%3Cpath class='cls-1' d='M970.63,377.74V341.8a7.52,7.52,0,0,0-7.52-7.51H943.25a7.51,7.51,0,0,0-7.51,7.51v33.75'/%3E%3Cpath class='cls-1' d='M935.74,375.55V409.3a7.52,7.52,0,0,1-7.52,7.52H908.37a7.52,7.52,0,0,1-7.52-7.52V370.58'/%3E%3Cpath class='cls-1' d='M900.85,375.55V341.8a7.51,7.51,0,0,0-7.51-7.51H873.48A7.51,7.51,0,0,0,866,341.8v33.75'/%3E%3Cpath class='cls-1' d='M866,370.58V409.3a7.52,7.52,0,0,1-7.52,7.52H838.59a7.52,7.52,0,0,1-7.51-7.52V375.55'/%3E%3Cpath class='cls-1' d='M831.08,375.55V341.8a7.52,7.52,0,0,0-7.52-7.51H803.71a7.52,7.52,0,0,0-7.52,7.51v33.75'/%3E%3Cpath class='cls-1' d='M796.19,375.55V409.3a7.52,7.52,0,0,1-7.51,7.52H768.82a7.52,7.52,0,0,1-7.51-7.52V353.25a7.26,7.26,0,0,0-7.26-7.26H739.47'/%3E%3Crect class='cls-1' x='958.92' y='377.74' width='23.41' height='23.41' transform='translate(1941.25 778.88) rotate(180)'/%3E%3Crect class='cls-1' x='504.95' y='334.29' width='23.41' height='23.41' transform='translate(1033.3 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='504.95' y='389.44' width='23.41' height='23.41' transform='translate(1033.3 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='557.72' y='334.29' width='23.41' height='23.41' transform='translate(1138.86 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='557.72' y='389.44' width='23.41' height='23.41' transform='translate(1138.86 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='610.5' y='334.29' width='23.41' height='23.41' transform='translate(1244.41 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='610.5' y='389.44' width='23.41' height='23.41' transform='translate(1244.41 802.29) rotate(-180)'/%3E%3Crect class='cls-1' x='663.28' y='334.29' width='23.41' height='23.41' transform='translate(1349.97 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='663.28' y='389.44' width='23.41' height='23.41' transform='translate(1349.97 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='716.06' y='334.29' width='23.41' height='23.41' transform='translate(1455.53 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='716.06' y='389.44' width='23.41' height='23.41' transform='translate(1455.53 802.29) rotate(-180)'/%3E%3Cpath class='cls-1' d='M1019.08,46V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,1054,10V43.78'/%3E%3Cpath class='cls-1' d='M1054,43.78V77.53a7.52,7.52,0,0,0,7.51,7.52h19.86a7.52,7.52,0,0,0,7.52-7.52V42'/%3E%3Cpath class='cls-1' d='M1088.86,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86a7.52,7.52,0,0,1,7.51,7.52V43.78'/%3E%3Cpath class='cls-1' d='M1123.74,42V77.53a7.52,7.52,0,0,0,7.52,7.52h19.85a7.52,7.52,0,0,0,7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M1158.63,43.78V10a7.52,7.52,0,0,1,7.51-7.52H1186a7.52,7.52,0,0,1,7.52,7.52V43.78'/%3E%3Cpath class='cls-1' d='M1228.4,42V77.53a7.52,7.52,0,0,1-7.51,7.52H1201a7.52,7.52,0,0,1-7.51-7.52V43.78'/%3E%3Cpath class='cls-1' d='M1228.4,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85a7.52,7.52,0,0,1,7.52,7.52V43.78'/%3E%3Cpath class='cls-1' d='M1298.18,43.78V77.53a7.52,7.52,0,0,1-7.52,7.52H1270.8a7.52,7.52,0,0,1-7.51-7.52V42'/%3E%3Cpath class='cls-1' d='M1298.18,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86a7.52,7.52,0,0,1,7.51,7.52V43.78'/%3E%3Cpath class='cls-1' d='M1368,43.78V77.53a7.52,7.52,0,0,1-7.52,7.52h-19.85a7.52,7.52,0,0,1-7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M1368,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86a7.52,7.52,0,0,1,7.52,7.52V43.78'/%3E%3Cpath class='cls-1' d='M1437.72,35.6V77.53a7.52,7.52,0,0,1-7.51,7.52h-19.86a7.52,7.52,0,0,1-7.51-7.52V35.6'/%3E%3Cpath class='cls-1' d='M1437.72,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85a7.52,7.52,0,0,1,7.52,7.52V46'/%3E%3Crect class='cls-1' x='1460.91' y='45.96' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1007.38' y='45.96' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M1019.08,156.12V120.18a7.52,7.52,0,0,1,7.52-7.51h19.85a7.52,7.52,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M1054,153.94v33.75a7.51,7.51,0,0,0,7.51,7.51h19.86a7.52,7.52,0,0,0,7.52-7.51V149'/%3E%3Cpath class='cls-1' d='M1088.86,153.94V120.18a7.51,7.51,0,0,1,7.51-7.51h19.86a7.51,7.51,0,0,1,7.51,7.51v33.76'/%3E%3Cpath class='cls-1' d='M1123.74,149v38.73a7.52,7.52,0,0,0,7.52,7.51h19.85a7.52,7.52,0,0,0,7.52-7.51V153.94'/%3E%3Cpath class='cls-1' d='M1158.63,153.94V120.18a7.51,7.51,0,0,1,7.51-7.51H1186a7.52,7.52,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M1193.52,153.94v33.75a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V131.63a7.26,7.26,0,0,1,7.26-7.26h14.58'/%3E%3Crect class='cls-1' x='1007.38' y='156.12' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1461.35' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1461.35' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1408.58' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1408.58' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1355.8' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1355.8' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1303.02' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1303.02' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1250.24' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1250.24' y='167.82' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M1473.06,267.58V231.65a7.52,7.52,0,0,0-7.52-7.52h-19.85a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1438.17,265.4v33.75a7.51,7.51,0,0,1-7.51,7.51H1410.8a7.52,7.52,0,0,1-7.52-7.51V263.6'/%3E%3Cpath class='cls-1' d='M1403.28,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52h-19.86a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1368.4,263.6v35.55a7.52,7.52,0,0,1-7.52,7.51H1341a7.52,7.52,0,0,1-7.52-7.51V265.4'/%3E%3Cpath class='cls-1' d='M1333.51,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52h-19.86a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1263.74,263.6v35.55a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M1263.74,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52h-19.85a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1194,265.4v33.75a7.52,7.52,0,0,0,7.52,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V263.6'/%3E%3Cpath class='cls-1' d='M1194,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52h-19.86a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1124.19,265.4v33.75a7.52,7.52,0,0,0,7.52,7.51h19.85a7.52,7.52,0,0,0,7.52-7.51V265.4'/%3E%3Cpath class='cls-1' d='M1124.19,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52h-19.86a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1054.42,257.22v41.93a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V257.22'/%3E%3Cpath class='cls-1' d='M1054.42,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52h-19.85a7.52,7.52,0,0,0-7.52,7.52v35.93'/%3E%3Crect class='cls-1' x='1007.83' y='267.58' width='23.41' height='23.41' transform='translate(2039.06 558.57) rotate(180)'/%3E%3Crect class='cls-1' x='1461.35' y='267.58' width='23.41' height='23.41' transform='translate(2946.12 558.57) rotate(180)'/%3E%3Cpath class='cls-1' d='M1473.06,377.74V341.8a7.52,7.52,0,0,0-7.52-7.51h-19.85a7.52,7.52,0,0,0-7.52,7.51v33.75'/%3E%3Cpath class='cls-1' d='M1438.17,375.55V409.3a7.52,7.52,0,0,1-7.51,7.52H1410.8a7.52,7.52,0,0,1-7.52-7.52V370.58'/%3E%3Cpath class='cls-1' d='M1403.28,375.55V341.8a7.51,7.51,0,0,0-7.51-7.51h-19.86a7.51,7.51,0,0,0-7.51,7.51v33.75'/%3E%3Cpath class='cls-1' d='M1368.4,370.58V409.3a7.52,7.52,0,0,1-7.52,7.52H1341a7.52,7.52,0,0,1-7.52-7.51V375.55'/%3E%3Cpath class='cls-1' d='M1333.51,375.55V341.8a7.51,7.51,0,0,0-7.51-7.51h-19.86a7.52,7.52,0,0,0-7.52,7.51v33.75'/%3E%3Cpath class='cls-1' d='M1298.62,375.55V409.3a7.52,7.52,0,0,1-7.51,7.52h-19.86a7.52,7.52,0,0,1-7.51-7.52V353.25a7.26,7.26,0,0,0-7.26-7.26H1241.9'/%3E%3Crect class='cls-1' x='1461.35' y='377.74' width='23.41' height='23.41' transform='translate(2946.12 778.88) rotate(180)'/%3E%3Crect class='cls-1' x='1007.38' y='334.29' width='23.41' height='23.41' transform='translate(2038.16 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='1007.38' y='389.44' width='23.41' height='23.41' transform='translate(2038.16 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='1060.16' y='334.29' width='23.41' height='23.41' transform='translate(2143.72 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='1060.16' y='389.44' width='23.41' height='23.41' transform='translate(2143.72 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='1112.94' y='334.29' width='23.41' height='23.41' transform='translate(2249.28 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='1112.94' y='389.44' width='23.41' height='23.41' transform='translate(2249.28 802.29) rotate(-180)'/%3E%3Crect class='cls-1' x='1165.71' y='334.29' width='23.41' height='23.41' transform='translate(2354.84 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='1165.71' y='389.44' width='23.41' height='23.41' transform='translate(2354.84 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='1218.49' y='334.29' width='23.41' height='23.41' transform='translate(2460.39 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='1218.49' y='389.44' width='23.41' height='23.41' transform='translate(2460.39 802.29) rotate(-180)'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E");
    --unyt-boot-bg-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1487.27 419.33'%3E%3Cdefs%3E%3Cstyle%3E.cls-1%7Bfill:none;stroke:rgba(255,255,255,0.08);stroke-miterlimit:10;stroke-width:5.03px;%7D%3C/style%3E%3C/defs%3E%3Cg id='Layer_2' data-name='Layer 2'%3E%3Cg id='Layer_1-2' data-name='Layer 1'%3E%3Cpath class='cls-1' d='M14.22,46V10a7.52,7.52,0,0,1,7.51-7.52H41.59A7.52,7.52,0,0,1,49.1,10V43.78'/%3E%3Cpath class='cls-1' d='M49.1,43.78V77.53a7.52,7.52,0,0,0,7.52,7.52H76.47A7.52,7.52,0,0,0,84,77.53V42'/%3E%3Cpath class='cls-1' d='M84,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,118.88,10V43.78'/%3E%3Cpath class='cls-1' d='M118.88,42V77.53a7.52,7.52,0,0,0,7.51,7.52h19.86a7.52,7.52,0,0,0,7.51-7.52V43.78'/%3E%3Cpath class='cls-1' d='M153.76,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,188.65,10V43.78'/%3E%3Cpath class='cls-1' d='M223.54,42V77.53A7.52,7.52,0,0,1,216,85.05H196.17a7.52,7.52,0,0,1-7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M223.54,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86A7.52,7.52,0,0,1,258.42,10V43.78'/%3E%3Cpath class='cls-1' d='M293.31,43.78V77.53a7.52,7.52,0,0,1-7.51,7.52H265.94a7.52,7.52,0,0,1-7.52-7.52V42'/%3E%3Cpath class='cls-1' d='M293.31,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,328.2,10V43.78'/%3E%3Cpath class='cls-1' d='M363.08,43.78V77.53a7.52,7.52,0,0,1-7.51,7.52H335.71a7.52,7.52,0,0,1-7.51-7.52V43.78'/%3E%3Cpath class='cls-1' d='M363.08,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.86A7.52,7.52,0,0,1,398,10V43.78'/%3E%3Cpath class='cls-1' d='M432.86,35.6V77.53a7.52,7.52,0,0,1-7.52,7.52H405.49A7.52,7.52,0,0,1,398,77.53V35.6'/%3E%3Cpath class='cls-1' d='M432.86,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86A7.52,7.52,0,0,1,467.74,10V46'/%3E%3Crect class='cls-1' x='456.04' y='45.96' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='2.51' y='45.96' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M14.22,156.12V120.18a7.51,7.51,0,0,1,7.51-7.51H41.59a7.51,7.51,0,0,1,7.51,7.51v33.76'/%3E%3Cpath class='cls-1' d='M49.1,153.94v33.75a7.52,7.52,0,0,0,7.52,7.51H76.47A7.51,7.51,0,0,0,84,187.69V149'/%3E%3Cpath class='cls-1' d='M84,153.94V120.18a7.51,7.51,0,0,1,7.52-7.51h19.85a7.52,7.52,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M118.88,149v38.73a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V153.94'/%3E%3Cpath class='cls-1' d='M153.76,153.94V120.18a7.52,7.52,0,0,1,7.52-7.51h19.85a7.51,7.51,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M188.65,153.94v33.75a7.52,7.52,0,0,0,7.52,7.51H216a7.52,7.52,0,0,0,7.52-7.51V131.63a7.26,7.26,0,0,1,7.25-7.26h14.58'/%3E%3Crect class='cls-1' x='2.51' y='156.12' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='456.49' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='456.49' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='403.71' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='403.71' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='350.93' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='350.93' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='298.15' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='298.15' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='245.37' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='245.37' y='167.82' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M468.19,267.58V231.65a7.51,7.51,0,0,0-7.51-7.52H440.82a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M433.31,265.4v33.75a7.52,7.52,0,0,1-7.52,7.51H405.94a7.51,7.51,0,0,1-7.52-7.51V263.6'/%3E%3Cpath class='cls-1' d='M398.42,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H371.05a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M363.53,263.6v35.55a7.51,7.51,0,0,1-7.51,7.51H336.16a7.51,7.51,0,0,1-7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M328.65,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H301.27a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M258.87,263.6v35.55a7.52,7.52,0,0,0,7.52,7.51h19.85a7.52,7.52,0,0,0,7.52-7.51V265.4'/%3E%3Cpath class='cls-1' d='M258.87,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52H231.5a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M189.1,265.4v33.75a7.51,7.51,0,0,0,7.51,7.51h19.86a7.52,7.52,0,0,0,7.52-7.51V263.6'/%3E%3Cpath class='cls-1' d='M189.1,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H161.73a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M119.33,265.4v33.75a7.51,7.51,0,0,0,7.51,7.51H146.7a7.51,7.51,0,0,0,7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M119.33,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H92a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M49.55,257.22v41.93a7.52,7.52,0,0,0,7.52,7.51H76.92a7.52,7.52,0,0,0,7.52-7.51V257.22'/%3E%3Cpath class='cls-1' d='M49.55,265.4V231.65A7.51,7.51,0,0,0,42,224.13H22.18a7.51,7.51,0,0,0-7.51,7.52v35.93'/%3E%3Crect class='cls-1' x='2.96' y='267.58' width='23.41' height='23.41' transform='translate(29.33 558.57) rotate(180)'/%3E%3Crect class='cls-1' x='456.49' y='267.58' width='23.41' height='23.41' transform='translate(936.39 558.57) rotate(180)'/%3E%3Cpath class='cls-1' d='M468.19,377.74V341.8a7.51,7.51,0,0,0-7.51-7.51H440.82a7.51,7.51,0,0,0-7.51,7.51v33.75'/%3E%3Cpath class='cls-1' d='M433.31,375.55V409.3a7.52,7.52,0,0,1-7.52,7.52H405.94a7.52,7.52,0,0,1-7.52-7.51V370.58'/%3E%3Cpath class='cls-1' d='M398.42,375.55V341.8a7.52,7.52,0,0,0-7.52-7.51H371.05a7.52,7.52,0,0,0-7.52,7.51v33.75'/%3E%3Cpath class='cls-1' d='M363.53,370.58V409.3a7.52,7.52,0,0,1-7.51,7.52H336.16a7.52,7.52,0,0,1-7.51-7.52V375.55'/%3E%3Cpath class='cls-1' d='M328.65,375.55V341.8a7.52,7.52,0,0,0-7.52-7.51H301.27a7.51,7.51,0,0,0-7.51,7.51v33.75'/%3E%3Cpath class='cls-1' d='M293.76,375.55V409.3a7.52,7.52,0,0,1-7.52,7.52H266.39a7.52,7.52,0,0,1-7.52-7.52V353.25a7.26,7.26,0,0,0-7.26-7.26H237'/%3E%3Crect class='cls-1' x='456.49' y='377.74' width='23.41' height='23.41' transform='translate(936.39 778.88) rotate(180)'/%3E%3Crect class='cls-1' x='2.51' y='334.29' width='23.41' height='23.41' transform='translate(28.43 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='2.51' y='389.44' width='23.41' height='23.41' transform='translate(28.43 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='55.29' y='334.29' width='23.41' height='23.41' transform='translate(133.99 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='55.29' y='389.44' width='23.41' height='23.41' transform='translate(133.99 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='108.07' y='334.29' width='23.41' height='23.41' transform='translate(239.55 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='108.07' y='389.44' width='23.41' height='23.41' transform='translate(239.55 802.29) rotate(-180)'/%3E%3Crect class='cls-1' x='160.85' y='334.29' width='23.41' height='23.41' transform='translate(345.11 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='160.85' y='389.44' width='23.41' height='23.41' transform='translate(345.11 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='213.63' y='334.29' width='23.41' height='23.41' transform='translate(450.66 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='213.63' y='389.44' width='23.41' height='23.41' transform='translate(450.66 802.29) rotate(-180)'/%3E%3Cpath class='cls-1' d='M516.65,46V10a7.52,7.52,0,0,1,7.51-7.52H544A7.52,7.52,0,0,1,551.54,10V43.78'/%3E%3Cpath class='cls-1' d='M551.54,43.78V77.53a7.52,7.52,0,0,0,7.51,7.52h19.86a7.52,7.52,0,0,0,7.51-7.52V42'/%3E%3Cpath class='cls-1' d='M586.42,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,621.31,10V43.78'/%3E%3Cpath class='cls-1' d='M621.31,42V77.53a7.52,7.52,0,0,0,7.51,7.52h19.86a7.52,7.52,0,0,0,7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M656.2,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86A7.52,7.52,0,0,1,691.08,10V43.78'/%3E%3Cpath class='cls-1' d='M726,42V77.53a7.52,7.52,0,0,1-7.52,7.52H698.6a7.52,7.52,0,0,1-7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M726,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,760.86,10V43.78'/%3E%3Cpath class='cls-1' d='M795.74,43.78V77.53a7.52,7.52,0,0,1-7.51,7.52H768.37a7.52,7.52,0,0,1-7.51-7.52V42'/%3E%3Cpath class='cls-1' d='M795.74,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,830.63,10V43.78'/%3E%3Cpath class='cls-1' d='M865.52,43.78V77.53A7.52,7.52,0,0,1,858,85.05H838.15a7.52,7.52,0,0,1-7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M865.52,43.78V10A7.52,7.52,0,0,1,873,2.51h19.86A7.52,7.52,0,0,1,900.4,10V43.78'/%3E%3Cpath class='cls-1' d='M935.29,35.6V77.53a7.52,7.52,0,0,1-7.52,7.52H907.92a7.52,7.52,0,0,1-7.52-7.52V35.6'/%3E%3Cpath class='cls-1' d='M935.29,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,970.18,10V46'/%3E%3Crect class='cls-1' x='958.47' y='45.96' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='504.95' y='45.96' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M516.65,156.12V120.18a7.51,7.51,0,0,1,7.51-7.51H544a7.52,7.52,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M551.54,153.94v33.75a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V149'/%3E%3Cpath class='cls-1' d='M586.42,153.94V120.18a7.52,7.52,0,0,1,7.52-7.51h19.85a7.52,7.52,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M621.31,149v38.73a7.51,7.51,0,0,0,7.51,7.51h19.86a7.52,7.52,0,0,0,7.52-7.51V153.94'/%3E%3Cpath class='cls-1' d='M656.2,153.94V120.18a7.51,7.51,0,0,1,7.51-7.51h19.86a7.51,7.51,0,0,1,7.51,7.51v33.76'/%3E%3Cpath class='cls-1' d='M691.08,153.94v33.75a7.52,7.52,0,0,0,7.52,7.51h19.85a7.52,7.52,0,0,0,7.52-7.51V131.63a7.26,7.26,0,0,1,7.26-7.26h14.58'/%3E%3Crect class='cls-1' x='504.95' y='156.12' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='958.92' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='958.92' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='906.14' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='906.14' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='853.36' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='853.36' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='800.59' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='800.59' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='747.81' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='747.81' y='167.82' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M970.63,267.58V231.65a7.52,7.52,0,0,0-7.52-7.52H943.25a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M935.74,265.4v33.75a7.52,7.52,0,0,1-7.52,7.51H908.37a7.52,7.52,0,0,1-7.52-7.51V263.6'/%3E%3Cpath class='cls-1' d='M900.85,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52H873.48a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M866,263.6v35.55a7.52,7.52,0,0,1-7.52,7.51H838.59a7.51,7.51,0,0,1-7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M831.08,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H803.71a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M761.31,263.6v35.55a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M761.31,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H733.93a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M691.53,265.4v33.75a7.52,7.52,0,0,0,7.52,7.51H718.9a7.52,7.52,0,0,0,7.52-7.51V263.6'/%3E%3Cpath class='cls-1' d='M691.53,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52H664.16a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M621.76,265.4v33.75a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M621.76,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52H594.39a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M552,257.22v41.93a7.52,7.52,0,0,0,7.52,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V257.22'/%3E%3Cpath class='cls-1' d='M552,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52H524.61a7.51,7.51,0,0,0-7.51,7.52v35.93'/%3E%3Crect class='cls-1' x='505.39' y='267.58' width='23.41' height='23.41' transform='translate(1034.2 558.57) rotate(180)'/%3E%3Crect class='cls-1' x='958.92' y='267.58' width='23.41' height='23.41' transform='translate(1941.25 558.57) rotate(180)'/%3E%3Cpath class='cls-1' d='M970.63,377.74V341.8a7.52,7.52,0,0,0-7.52-7.51H943.25a7.51,7.51,0,0,0-7.51,7.51v33.75'/%3E%3Cpath class='cls-1' d='M935.74,375.55V409.3a7.52,7.52,0,0,1-7.52,7.52H908.37a7.52,7.52,0,0,1-7.52-7.52V370.58'/%3E%3Cpath class='cls-1' d='M900.85,375.55V341.8a7.51,7.51,0,0,0-7.51-7.51H873.48A7.51,7.51,0,0,0,866,341.8v33.75'/%3E%3Cpath class='cls-1' d='M866,370.58V409.3a7.52,7.52,0,0,1-7.52,7.52H838.59a7.52,7.52,0,0,1-7.51-7.52V375.55'/%3E%3Cpath class='cls-1' d='M831.08,375.55V341.8a7.52,7.52,0,0,0-7.52-7.51H803.71a7.52,7.52,0,0,0-7.52,7.51v33.75'/%3E%3Cpath class='cls-1' d='M796.19,375.55V409.3a7.52,7.52,0,0,1-7.51,7.52H768.82a7.52,7.52,0,0,1-7.51-7.52V353.25a7.26,7.26,0,0,0-7.26-7.26H739.47'/%3E%3Crect class='cls-1' x='958.92' y='377.74' width='23.41' height='23.41' transform='translate(1941.25 778.88) rotate(180)'/%3E%3Crect class='cls-1' x='504.95' y='334.29' width='23.41' height='23.41' transform='translate(1033.3 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='504.95' y='389.44' width='23.41' height='23.41' transform='translate(1033.3 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='557.72' y='334.29' width='23.41' height='23.41' transform='translate(1138.86 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='557.72' y='389.44' width='23.41' height='23.41' transform='translate(1138.86 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='610.5' y='334.29' width='23.41' height='23.41' transform='translate(1244.41 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='610.5' y='389.44' width='23.41' height='23.41' transform='translate(1244.41 802.29) rotate(-180)'/%3E%3Crect class='cls-1' x='663.28' y='334.29' width='23.41' height='23.41' transform='translate(1349.97 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='663.28' y='389.44' width='23.41' height='23.41' transform='translate(1349.97 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='716.06' y='334.29' width='23.41' height='23.41' transform='translate(1455.53 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='716.06' y='389.44' width='23.41' height='23.41' transform='translate(1455.53 802.29) rotate(-180)'/%3E%3Cpath class='cls-1' d='M1019.08,46V10a7.52,7.52,0,0,1,7.52-7.52h19.85A7.52,7.52,0,0,1,1054,10V43.78'/%3E%3Cpath class='cls-1' d='M1054,43.78V77.53a7.52,7.52,0,0,0,7.51,7.52h19.86a7.52,7.52,0,0,0,7.52-7.52V42'/%3E%3Cpath class='cls-1' d='M1088.86,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86a7.52,7.52,0,0,1,7.51,7.52V43.78'/%3E%3Cpath class='cls-1' d='M1123.74,42V77.53a7.52,7.52,0,0,0,7.52,7.52h19.85a7.52,7.52,0,0,0,7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M1158.63,43.78V10a7.52,7.52,0,0,1,7.51-7.52H1186a7.52,7.52,0,0,1,7.52,7.52V43.78'/%3E%3Cpath class='cls-1' d='M1228.4,42V77.53a7.52,7.52,0,0,1-7.51,7.52H1201a7.52,7.52,0,0,1-7.51-7.52V43.78'/%3E%3Cpath class='cls-1' d='M1228.4,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85a7.52,7.52,0,0,1,7.52,7.52V43.78'/%3E%3Cpath class='cls-1' d='M1298.18,43.78V77.53a7.52,7.52,0,0,1-7.52,7.52H1270.8a7.52,7.52,0,0,1-7.51-7.52V42'/%3E%3Cpath class='cls-1' d='M1298.18,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86a7.52,7.52,0,0,1,7.51,7.52V43.78'/%3E%3Cpath class='cls-1' d='M1368,43.78V77.53a7.52,7.52,0,0,1-7.52,7.52h-19.85a7.52,7.52,0,0,1-7.52-7.52V43.78'/%3E%3Cpath class='cls-1' d='M1368,43.78V10a7.52,7.52,0,0,1,7.51-7.52h19.86a7.52,7.52,0,0,1,7.52,7.52V43.78'/%3E%3Cpath class='cls-1' d='M1437.72,35.6V77.53a7.52,7.52,0,0,1-7.51,7.52h-19.86a7.52,7.52,0,0,1-7.51-7.52V35.6'/%3E%3Cpath class='cls-1' d='M1437.72,43.78V10a7.52,7.52,0,0,1,7.52-7.52h19.85a7.52,7.52,0,0,1,7.52,7.52V46'/%3E%3Crect class='cls-1' x='1460.91' y='45.96' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1007.38' y='45.96' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M1019.08,156.12V120.18a7.52,7.52,0,0,1,7.52-7.51h19.85a7.52,7.52,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M1054,153.94v33.75a7.51,7.51,0,0,0,7.51,7.51h19.86a7.52,7.52,0,0,0,7.52-7.51V149'/%3E%3Cpath class='cls-1' d='M1088.86,153.94V120.18a7.51,7.51,0,0,1,7.51-7.51h19.86a7.51,7.51,0,0,1,7.51,7.51v33.76'/%3E%3Cpath class='cls-1' d='M1123.74,149v38.73a7.52,7.52,0,0,0,7.52,7.51h19.85a7.52,7.52,0,0,0,7.52-7.51V153.94'/%3E%3Cpath class='cls-1' d='M1158.63,153.94V120.18a7.51,7.51,0,0,1,7.51-7.51H1186a7.52,7.52,0,0,1,7.52,7.51v33.76'/%3E%3Cpath class='cls-1' d='M1193.52,153.94v33.75a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V131.63a7.26,7.26,0,0,1,7.26-7.26h14.58'/%3E%3Crect class='cls-1' x='1007.38' y='156.12' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1461.35' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1461.35' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1408.58' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1408.58' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1355.8' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1355.8' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1303.02' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1303.02' y='167.82' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1250.24' y='112.67' width='23.41' height='23.41'/%3E%3Crect class='cls-1' x='1250.24' y='167.82' width='23.41' height='23.41'/%3E%3Cpath class='cls-1' d='M1473.06,267.58V231.65a7.52,7.52,0,0,0-7.52-7.52h-19.85a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1438.17,265.4v33.75a7.51,7.51,0,0,1-7.51,7.51H1410.8a7.52,7.52,0,0,1-7.52-7.51V263.6'/%3E%3Cpath class='cls-1' d='M1403.28,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52h-19.86a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1368.4,263.6v35.55a7.52,7.52,0,0,1-7.52,7.51H1341a7.52,7.52,0,0,1-7.52-7.51V265.4'/%3E%3Cpath class='cls-1' d='M1333.51,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52h-19.86a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1263.74,263.6v35.55a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V265.4'/%3E%3Cpath class='cls-1' d='M1263.74,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52h-19.85a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1194,265.4v33.75a7.52,7.52,0,0,0,7.52,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V263.6'/%3E%3Cpath class='cls-1' d='M1194,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52h-19.86a7.51,7.51,0,0,0-7.51,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1124.19,265.4v33.75a7.52,7.52,0,0,0,7.52,7.51h19.85a7.52,7.52,0,0,0,7.52-7.51V265.4'/%3E%3Cpath class='cls-1' d='M1124.19,265.4V231.65a7.51,7.51,0,0,0-7.51-7.52h-19.86a7.52,7.52,0,0,0-7.52,7.52V265.4'/%3E%3Cpath class='cls-1' d='M1054.42,257.22v41.93a7.51,7.51,0,0,0,7.51,7.51h19.86a7.51,7.51,0,0,0,7.51-7.51V257.22'/%3E%3Cpath class='cls-1' d='M1054.42,265.4V231.65a7.52,7.52,0,0,0-7.52-7.52h-19.85a7.52,7.52,0,0,0-7.52,7.52v35.93'/%3E%3Crect class='cls-1' x='1007.83' y='267.58' width='23.41' height='23.41' transform='translate(2039.06 558.57) rotate(180)'/%3E%3Crect class='cls-1' x='1461.35' y='267.58' width='23.41' height='23.41' transform='translate(2946.12 558.57) rotate(180)'/%3E%3Cpath class='cls-1' d='M1473.06,377.74V341.8a7.52,7.52,0,0,0-7.52-7.51h-19.85a7.52,7.52,0,0,0-7.52,7.51v33.75'/%3E%3Cpath class='cls-1' d='M1438.17,375.55V409.3a7.52,7.52,0,0,1-7.51,7.52H1410.8a7.52,7.52,0,0,1-7.52-7.52V370.58'/%3E%3Cpath class='cls-1' d='M1403.28,375.55V341.8a7.51,7.51,0,0,0-7.51-7.51h-19.86a7.51,7.51,0,0,0-7.51,7.51v33.75'/%3E%3Cpath class='cls-1' d='M1368.4,370.58V409.3a7.52,7.52,0,0,1-7.52,7.52H1341a7.52,7.52,0,0,1-7.52-7.51V375.55'/%3E%3Cpath class='cls-1' d='M1333.51,375.55V341.8a7.51,7.51,0,0,0-7.51-7.51h-19.86a7.52,7.52,0,0,0-7.52,7.51v33.75'/%3E%3Cpath class='cls-1' d='M1298.62,375.55V409.3a7.52,7.52,0,0,1-7.51,7.52h-19.86a7.52,7.52,0,0,1-7.51-7.52V353.25a7.26,7.26,0,0,0-7.26-7.26H1241.9'/%3E%3Crect class='cls-1' x='1461.35' y='377.74' width='23.41' height='23.41' transform='translate(2946.12 778.88) rotate(180)'/%3E%3Crect class='cls-1' x='1007.38' y='334.29' width='23.41' height='23.41' transform='translate(2038.16 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='1007.38' y='389.44' width='23.41' height='23.41' transform='translate(2038.16 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='1060.16' y='334.29' width='23.41' height='23.41' transform='translate(2143.72 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='1060.16' y='389.44' width='23.41' height='23.41' transform='translate(2143.72 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='1112.94' y='334.29' width='23.41' height='23.41' transform='translate(2249.28 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='1112.94' y='389.44' width='23.41' height='23.41' transform='translate(2249.28 802.29) rotate(-180)'/%3E%3Crect class='cls-1' x='1165.71' y='334.29' width='23.41' height='23.41' transform='translate(2354.84 691.98) rotate(-180)'/%3E%3Crect class='cls-1' x='1165.71' y='389.44' width='23.41' height='23.41' transform='translate(2354.84 802.29) rotate(180)'/%3E%3Crect class='cls-1' x='1218.49' y='334.29' width='23.41' height='23.41' transform='translate(2460.39 691.98) rotate(180)'/%3E%3Crect class='cls-1' x='1218.49' y='389.44' width='23.41' height='23.41' transform='translate(2460.39 802.29) rotate(-180)'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E");
    --unyt-input-bg: var(--sl-color-gray-50);
    --unyt-purple: #340082;
    --unyt-primary-badge-bg: #084fa2bd;
    --unyt-accept-color: #02b4b3;
    --unyt-debit-bg: rgb(233, 193, 193);
    --unyt-debit-border: rgb(191, 146, 146);
    --unyt-debit-text: rgb(121, 42, 42);
    --unyt-credit-bg: #afdbd1;
    --unyt-credit-border: #5a9184;
    --unyt-credit-text: #125950;

    .sl-toast-stack {
      position: fixed;
      top: 50px;
      inset-inline-end: 0;
      z-index: var(--sl-z-index-toast);
      width: min(96vw, 40rem);
      max-width: 100%;
      max-height: 100%;
      overflow: auto;
    }

    .sl-toast-stack sl-alert {
      margin: var(--sl-spacing-medium);
    }

    .sl-toast-stack sl-alert::part(base) {
      width: 100%;
      box-shadow: var(--sl-shadow-large);
    }

    .sl-toast-stack sl-alert::part(message) {
      white-space: normal;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
  }
`;
