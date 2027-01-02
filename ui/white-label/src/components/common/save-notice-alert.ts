import { html, nothing } from "lit";
import "@shoelace-style/shoelace/dist/components/alert/alert.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import type { SaveNotice } from "../../utils/save-notice";
import { ERROR_TIMEOUT_MS, SUCCESS_TIMEOUT_MS } from "../error-message";

/** A save's notice inside a modal dialog, where the app's toast would sit behind it. Sticky, since
 * the dialog's step may be scrolled away from its top. The wrapper holds the layout because
 * `sl-alert` is `display: contents`, and a wizard's flex column squeezes its box to the border. */
export function renderSaveNotice(notice: SaveNotice | null, dismiss: () => void) {
  if (!notice) return nothing;
  const saved = notice.variant === "success";
  const [title, detail] = notice.message;
  return html`
    <div
      data-testid="unyt-save-notice-frame"
      style="position: sticky; top: 0; z-index: 1; flex-shrink: 0"
    >
      <sl-alert
        data-testid="unyt-save-notice"
        variant=${saved ? "success" : "danger"}
        duration=${saved ? SUCCESS_TIMEOUT_MS : ERROR_TIMEOUT_MS}
        open
        closable
        @sl-after-hide=${dismiss}
      >
        <sl-icon
          slot="icon"
          library="material"
          name=${saved ? "check_circle" : "warning"}
        ></sl-icon>
        ${title}${detail ? html`<br />${detail}` : nothing}
      </sl-alert>
    </div>
  `;
}
