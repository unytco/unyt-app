import { css, html, LitElement, svg } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { getCopy } from "../../../copy/copy";
import { CopyController } from "../../../utils/copy-controller";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import { buildPanelStyles } from "./build-panel-styles";

@customElement("unyt-code-block")
export class UnytCodeBlock extends LitElement {
  /** Section title (e.g. Input Signature) — not `title` to avoid clashing with HTMLElement#title */
  @property({ type: String, attribute: "header-title" }) headerTitle = "";
  /** Small label (e.g. json schema, rhai) */
  @property({ type: String, attribute: "lang-label" }) langLabel = "";
  /** Line count for collapse affordance */
  @property({ type: Number }) lineCount = 0;
  @property({ type: Number, attribute: "collapse-threshold" }) collapseThreshold = 10;
  /** Returns current text to copy */
  @property({ attribute: false }) getCopyValue?: () => string;

  @state() private isExpanded = true;

  private _copy = new CopyController(this);

  override updated(changed: Map<string, unknown>) {
    if (changed.has("lineCount")) {
      const can = this.lineCount > this.collapseThreshold;
      if (!can) this.isExpanded = true;
    }
  }

  private toggleCollapse() {
    if (this.lineCount <= this.collapseThreshold) return;
    this.isExpanded = !this.isExpanded;
  }

  private onCopy(e: Event) {
    e.stopPropagation();
    const t = this.getCopyValue?.();
    if (t !== undefined) void this._copy.copy(t, { context: this.headerTitle || "code block" });
  }

  private onHeaderClick() {
    this.toggleCollapse();
  }

  override render() {
    const canToggle = this.lineCount > this.collapseThreshold;
    const showExpanded = this.isExpanded || !canToggle;

    return html`
      <div class="code-block-outer">
        <div
          class="code-header-inline ${canToggle ? "can-toggle" : ""}"
          role="button"
          @click=${this.onHeaderClick}
          @keydown=${(e: KeyboardEvent) => e.key === "Enter" && canToggle && this.toggleCollapse()}
        >
          <span class="title">${this.headerTitle}</span>
          <div class="header-controls" @click=${(e: Event) => e.stopPropagation()}>
            <span class="code-lang">${this.langLabel}</span>
            <button
              type="button"
              class="copy-btn"
              title=${this._copy.copied ? getCopy("copied") : getCopy("copy")}
              @click=${this.onCopy}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                ${this._copy.copied
                  ? svg`<polyline points="20,6 9,17 4,12"></polyline>`
                  : svg`<rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>`}
              </svg>
            </button>
            <button
              type="button"
              class="collapse-btn ${showExpanded ? "expanded" : ""} ${canToggle ? "" : "disabled"}"
              ?disabled=${!canToggle}
              @click=${(e: Event) => {
                e.stopPropagation();
                this.toggleCollapse();
              }}
            >
              <svg
                class="chev"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                style=${canToggle ? "" : "opacity:0.3"}
              >
                <polyline points="6,9 12,15 18,9"></polyline>
              </svg>
            </button>
          </div>
        </div>
        <div class="code-block-wrapper">
          <div class="code-block-content ${showExpanded ? "is-expanded" : ""}">
            <div class="code-slot">
              <slot></slot>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  static override styles = [sharedStyles, buildPanelStyles, customStyles, css``];
}

declare global {
  interface HTMLElementTagNameMap {
    "unyt-code-block": UnytCodeBlock;
  }
}
