import type { TemplateResult } from "lit";

/**
 * Action descriptor for buttons rendered in the Build Panel top-right header by `dev-view`.
 *
 * Detail components (`agreement-view`, `code-template`) dispatch an array of these on every
 * relevant `updated()` cycle. `dev-view` stores the latest list and renders generic `sl-button`s
 * matching the Create Template / Create Agreement style.
 */
export interface BuildPanelHeaderAction {
  /** Stable key for keyed rendering; also used as the button's CSS-friendly id. */
  id: string;
  /** Visible button label (already localized). */
  label: string;
  /** Material / unyt icon name shown as the prefix; omit for label-only. */
  icon?: string;
  iconLibrary?: "material" | "unyt";
  /** Shoelace button variant. Defaults to `"primary"` to match the Create buttons. */
  variant?: "primary" | "neutral" | "danger" | "default" | "success" | "warning";
  /** When true the button renders disabled (used for non-author guards). */
  disabled?: boolean;
  /** Optional sl-tooltip text shown on hover; useful when `disabled` to explain why. */
  tooltip?: string;
  /** Click handler; receives the raw event for `preventDefault()` use. */
  onClick: (e: Event) => void;
  /** Optional inline content (e.g. confirm dialogs); rarely needed. */
  extra?: TemplateResult;
}

/**
 * CustomEvent name fired by detail components and listened to by `dev-view`.
 * Detail (event payload) is `{ actions: BuildPanelHeaderAction[] }`. Bubbles + composed so it
 * crosses shadow-DOM boundaries between the detail component and `dev-view`.
 */
export const BUILD_PANEL_ACTIONS_EVENT = "build-panel-actions";

export interface BuildPanelActionsDetail {
  actions: BuildPanelHeaderAction[];
}
