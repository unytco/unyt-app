import { css, html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import { buildPanelStyles } from "./build-panel-styles";

/**
 * Explorer-style header: teal border, title + optional description row (filled by slots).
 * Optional `with-actions` shows a right column for the `actions` slot (e.g. Copy ID).
 */
@customElement("unyt-template-name-card")
export class UnytTemplateNameCard extends LitElement {
  @property({ type: Boolean, attribute: "with-actions" }) withActions = false;

  override render() {
    return html`
      <div class="template-name-card">
        <div class="template-name-top">
          <div class="template-name-title-slot">
            <slot name="title"></slot>
          </div>
          ${this.withActions
            ? html`
                <div class="template-name-actions-slot">
                  <slot name="actions"></slot>
                </div>
              `
            : ""}
        </div>
        <div class="template-name-desc-slot">
          <slot name="description"></slot>
        </div>
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    buildPanelStyles,
    customStyles,
    css`
      :host {
        display: block;
        margin-bottom: 1.5rem;
      }

      .template-name-desc-slot:empty {
        display: none;
      }

      .template-name-card {
        padding: 1.25rem 1.35rem;
        border-radius: 12px;
        background: var(--sl-color-neutral-900);
      }

      .template-name-top {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 0.75rem;
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
      }

      .template-name-title-slot {
        flex: 1;
        min-width: 0;
      }

      .template-name-actions-slot {
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 0.25rem;
        margin-top: 0.1rem;
      }

      ::slotted(h1.template-name-read) {
        margin: 0;
        font-size: 1.35rem;
        font-weight: 700;
        line-height: 1.3;
        color: var(--build-accent, #14b8a6);
      }

      ::slotted(p.template-name-card-desc) {
        margin: 0.5rem 0 0 0;
        font-size: 0.95rem;
        line-height: 1.5;
        font-style: italic;
        color: var(--sl-color-neutral-200);
      }

      ::slotted([slot="title"]) {
        min-width: 0;
        width: 100%;
        box-sizing: border-box;
      }
    `,
  ];
}

declare global {
  interface HTMLElementTagNameMap {
    "unyt-template-name-card": UnytTemplateNameCard;
  }
}
