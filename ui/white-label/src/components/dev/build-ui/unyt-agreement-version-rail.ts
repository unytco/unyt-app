import { css, html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { SmartAgreement } from "../../../types/agreement";
import { getCopy } from "../../../copy/copy";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import { buildPanelStyles } from "./build-panel-styles";
import "../../identicon/identicon-component";
import "../../date-display";

@customElement("unyt-agreement-version-rail")
export class UnytAgreementVersionRail extends LitElement {
  @property({ type: Array }) versions: SmartAgreement[] = [];
  @property({ type: Number, attribute: "version-index" }) versionIndex = 0;

  private select(i: number) {
    this.dispatchEvent(
      new CustomEvent("version-select", { detail: { index: i }, bubbles: true, composed: true })
    );
  }

  private sequenceLabel(v: SmartAgreement, i: number): string | number {
    const s = (v as SmartAgreement & { sequenceNumber?: number }).sequenceNumber;
    if (s != null && !Number.isNaN(Number(s))) return s;
    if (v.version != null && v.version !== "") return v.version;
    return i + 1;
  }

  override render() {
    if (!this.versions?.length) {
      return html`
        <div class="version-rail version-panel">
          <div class="version-panel-header">
            <h3 class="text-section-header-small">${getCopy("version-history")}</h3>
          </div>
          <p class="empty">${getCopy("no-version-history")}</p>
        </div>
      `;
    }
    return html`
      <div class="version-rail version-panel extended">
        <div class="version-panel-header">
          <h3 class="text-section-header-small">${getCopy("version-history")}</h3>
        </div>
        <div class="version-list" role="list">
          ${this.versions.map(
            (v, i) => html`
              <div
                class="version-item ${i === this.versionIndex ? "selected" : ""}"
                role="button"
                tabindex="0"
                aria-current=${i === this.versionIndex ? "true" : "false"}
                @click=${() => this.select(i)}
                @keydown=${(e: KeyboardEvent) => e.key === "Enter" && this.select(i)}
                aria-label=${`Version ${this.sequenceLabel(v, i)}${i === this.versionIndex ? " (current)" : ""}`}
              >
                <div class="version-main-row">
                  <div class="version-identicon-wrapper">
                    <identicon-component
                      .pubkey=${v.id}
                      .size=${40}
                      .shape=${"square"}
                      .circle=${false}
                      copies="id"
                    ></identicon-component>
                  </div>
                  <div class="version-info-text">
                    <span class="version-number">${this.sequenceLabel(v, i)}</span>
                    <span class="version-date">
                      ${v.published_at != null
                        ? html`<date-display .timestamp=${v.published_at}></date-display>`
                        : "—"}
                    </span>
                  </div>
                  <div class="version-diff-column"></div>
                </div>
              </div>
            `
          )}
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
        display: flex;
        flex-direction: column;
        min-height: 0;
      }
      .empty {
        color: var(--sl-color-neutral-500);
        font-size: 0.85rem;
        margin: 0;
      }
    `,
  ];
}

declare global {
  interface HTMLElementTagNameMap {
    "unyt-agreement-version-rail": UnytAgreementVersionRail;
  }
}
