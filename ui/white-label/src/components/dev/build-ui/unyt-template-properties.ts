import { html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { CodeTemplate, TagFilter } from "../../../types/templates";
import type { ExCodeDraft } from "../../../services/db/code-template-db";
import { getCopy } from "../../../copy/copy";
import { truncateHash } from "../../../utils/formatters";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import { buildPanelStyles } from "./build-panel-styles";
import "../../identicon/identicon-component";

@customElement("unyt-template-properties")
export class UnytTemplateProperties extends LitElement {
  /** "draft" | "published" */
  @property({ type: String }) variant: "draft" | "published" = "draft";
  @property({ type: Object }) publishedItem?: CodeTemplate;
  @property({ type: Object }) draft?: ExCodeDraft;
  @property({ type: String }) myPubKey = "";
  /** When true, one-time/aggregate are omitted (parent shows switches) */
  @property({ type: Boolean, attribute: "hide-run-flags" }) hideRunFlags = false;

  private tagText(t: TagFilter): string {
    return String(Object.values(t)[0] ?? "");
  }

  override render() {
    const pub = this.publishedItem;
    const d = this.draft;
    const isPub = this.variant === "published" && pub;

    const tags: TagFilter[] = isPub ? pub!.tags || [] : d?.tags || [];
    const oneTime = isPub ? pub!.one_time_run : (d?.one_time_run ?? false);
    const agg = isPub ? pub!.aggregate_execution : (d?.aggregate_execution ?? false);

    return html`
      <div class="properties-section">
        <h3 class="text-section-header">${getCopy("properties")}</h3>
        <div class="config-details">
          <div class="config-details-left">
            <div class="detail-item">
              <span class="detail-label">${getCopy("code-template-hash")}</span>
              <span class="detail-value hash-row">
                ${isPub && pub?.id
                  ? html`
                      <span class="hash-swatch hash-swatch--identicon">
                        <identicon-component
                          .pubkey=${pub.id}
                          .size=${28}
                          .shape=${"square"}
                          .circle=${false}
                          copies="id"
                        ></identicon-component>
                      </span>
                      <span class="detail-id" title=${pub.id}>${truncateHash(pub.id)}</span>
                    `
                  : html`<span class="detail-value">—</span>`}
              </span>
            </div>
            ${!this.hideRunFlags
              ? html`
                  <div class="detail-item">
                    <span class="detail-label">${getCopy("one-time-run")}</span>
                    <span class="detail-value">${oneTime ? getCopy("yes") : getCopy("no")}</span>
                  </div>
                  <div class="detail-item">
                    <span class="detail-label">${getCopy("aggregate-execution")}</span>
                    <span class="detail-value">${agg ? getCopy("yes") : getCopy("no")}</span>
                  </div>
                `
              : ""}
          </div>
          <div class="config-details-right">
            <div class="detail-item">
              <span class="detail-label">${getCopy("code-template-author")}</span>
              <span class="detail-value hash-row">
                ${isPub && pub?.author
                  ? html`
                      <span class="hash-swatch hash-swatch--identicon">
                        <identicon-component
                          .pubkey=${pub.author}
                          .size=${28}
                          .shape=${"square"}
                          .static=${true}
                          .circle=${false}
                          .suppressTitle=${true}
                        ></identicon-component>
                      </span>
                      <span class="detail-id" title=${pub.author}>${truncateHash(pub.author)}</span>
                    `
                  : html`<span class="detail-value">—</span>`}
              </span>
            </div>
            <div class="detail-item">
              <span class="detail-label">${getCopy("code-template-tags")}</span>
              <span class="detail-value">
                <div class="tags-inline">
                  ${tags.length
                    ? tags.map(t => html`<span class="tag-pill">#${this.tagText(t)}</span>`)
                    : getCopy("none")}
                </div>
              </span>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  static override styles = [sharedStyles, buildPanelStyles, customStyles];
}

declare global {
  interface HTMLElementTagNameMap {
    "unyt-template-properties": UnytTemplateProperties;
  }
}
