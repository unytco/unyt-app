import { css, html, LitElement } from "lit";
import { customElement } from "lit/decorators.js";
import { getCopy } from "../../../copy/copy";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import { buildPanelStyles } from "./build-panel-styles";

@customElement("unyt-agreement-bindings-panel")
export class UnytAgreementBindingsPanel extends LitElement {
  override render() {
    return html`
      <div class="bindings-section">
        <h3 class="text-section-header">${getCopy("agreement-bindings")}</h3>
        <h4 class="text-nested-section-header">${getCopy("agreement-roles")}</h4>
        <div class="bindings-table-wrap">
          <slot name="roles"></slot>
        </div>
        <h4 class="text-nested-section-header">${getCopy("input-rules")}</h4>
        <div class="bindings-table-wrap">
          <slot name="inputs"></slot>
        </div>
        <div class="rest">
          <slot></slot>
        </div>
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    buildPanelStyles,
    customStyles,
    css`
      .bindings-section {
        margin-top: 0.5rem;
      }
      .rest:empty {
        display: none;
      }
    `,
  ];
}

declare global {
  interface HTMLElementTagNameMap {
    "unyt-agreement-bindings-panel": UnytAgreementBindingsPanel;
  }
}
