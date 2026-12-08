import { html, type TemplateResult } from "lit";
import { getCopy } from "../../../copy/copy";

export function renderLinkFormNotice(): TemplateResult {
  return html`
    <sl-alert variant="primary" open class="link-form-notice">
      <sl-icon slot="icon" library="material" name="link"></sl-icon>
      ${getCopy("link-form-notice")}
    </sl-alert>
  `;
}
