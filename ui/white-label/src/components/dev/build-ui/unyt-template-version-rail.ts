import { css, html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";
import { getCopy } from "../../../copy/copy";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import { buildPanelStyles } from "./build-panel-styles";
import "../../identicon/identicon-component";
import "../../date-display";

export type VersionRailRow = {
  id: string;
  author?: string;
  version?: string | number;
  /** Explorer-style order label when provided by the API. */
  sequenceNumber?: number;
  published_at?: number;
};

@customElement("unyt-template-version-rail")
export class UnytTemplateVersionRail extends LitElement {
  @property({ type: Array }) versions: VersionRailRow[] = [];
  @property({ type: Number, attribute: "version-index" }) versionIndex = 0;
  @property({ type: Number, attribute: "comparison-index" }) comparisonIndex: number | null = null;
  @property({ type: Boolean, attribute: "show-diff-comparison" }) showDiffComparison = false;
  @property({ type: Object, attribute: false })
  diffStats: { additions: number; deletions: number } | null = null;
  /** Fallback for identicon hash when a row has no `id` (e.g. explorer: agreement id). */
  @property({ type: String, attribute: "context-id" }) contextId = "";

  private select(i: number) {
    this.dispatchEvent(
      new CustomEvent("version-select", { detail: { index: i }, bubbles: true, composed: true })
    );
  }

  private onCompare(e: Event, i: number) {
    e.stopPropagation();
    if (i === this.versionIndex) return;
    this.dispatchEvent(
      new CustomEvent("version-compare-toggle", {
        detail: { index: i },
        bubbles: true,
        composed: true,
      })
    );
  }

  private sequenceLabel(v: VersionRailRow, i: number): string | number {
    const s = (v as VersionRailRow & { sequenceNumber?: number }).sequenceNumber;
    if (s != null && !Number.isNaN(Number(s))) return s;
    if (v.version != null && v.version !== "") return v.version;
    return i + 1;
  }

  private identiconHash(v: VersionRailRow): string {
    return v.id || v.author || this.contextId || "version";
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
        ${this.versions.length < 2
          ? html` <p class="version-compare-hint">${getCopy("compare-need-two-versions")}</p> `
          : ""}
        <div class="version-compare-label">
          <span>${getCopy("compare-diff")}</span>
        </div>
        <div class="version-list" role="list">
          ${this.versions.map((v, i) => {
            const classes = [
              "version-item",
              i === this.versionIndex ? "selected" : "",
              this.comparisonIndex === i ? "comparing" : "",
            ]
              .filter(Boolean)
              .join(" ");
            return html`
              <div
                class=${classes}
                role="button"
                tabindex="0"
                aria-current=${i === this.versionIndex ? "true" : "false"}
                @click=${() => this.select(i)}
                @keydown=${(e: KeyboardEvent) => e.key === "Enter" && this.select(i)}
                aria-label=${`Version ${this.sequenceLabel(v, i)}${
                  i === this.versionIndex ? " (current)" : ""
                }${this.comparisonIndex === i ? " (comparing)" : ""}`}
              >
                <div class="version-main-row">
                  <div class="version-identicon-wrapper">
                    <identicon-component
                      .pubkey=${this.identiconHash(v)}
                      .size=${40}
                      .shape=${"square"}
                      .static=${!v.id}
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
                  <div class="version-diff-column">
                    ${i !== this.versionIndex
                      ? html`
                          <button
                            type="button"
                            class="version-diff-selector"
                            @click=${(e: Event) => this.onCompare(e, i)}
                            aria-label="Select for comparison"
                          >
                            <div
                              class="version-radio ${this.comparisonIndex === i
                                ? "is-checked"
                                : ""}"
                            ></div>
                          </button>
                          ${this.comparisonIndex === i && this.showDiffComparison
                            ? html`
                                <div class="version-diff-stats">
                                  ${this.diffStats
                                    ? html`
                                        <span class="diff-additions"
                                          >+${this.diffStats.additions}</span
                                        >
                                        <span class="diff-deletions"
                                          >-${this.diffStats.deletions}</span
                                        >
                                      `
                                    : ""}
                                </div>
                              `
                            : ""}
                        `
                      : ""}
                  </div>
                </div>
              </div>
            `;
          })}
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
        --color-diff-added-bg: rgba(45, 164, 78, 0.35);
        --color-diff-removed-bg: rgba(209, 36, 47, 0.35);
        --color-diff-added-border: #34d399;
        --color-diff-removed-border: #f87171;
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
    "unyt-template-version-rail": UnytTemplateVersionRail;
  }
}
