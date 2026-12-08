import { html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { SmartAgreement, TagFilter } from "../../../types/agreement";
import { getCopy } from "../../../copy/copy";
import { truncateHash } from "../../../utils/formatters";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import { buildPanelStyles } from "./build-panel-styles";
import type { AgreementDraft } from "../../../services/db/agreement-db";
import "../../identicon/identicon-component";
import "../../date-display";
import "../../contacts/contact-label";

@customElement("unyt-agreement-config-properties")
export class UnytAgreementConfigProperties extends LitElement {
  @property({ type: Object }) publishedItem: SmartAgreement | undefined;
  @property({ type: Object }) agreementDraft: AgreementDraft | undefined;
  @property({ type: Boolean, attribute: "edit-mode" }) editMode = false;

  private tagText(t: TagFilter): string {
    return String(Object.values(t)[0] ?? "");
  }

  private execLabel(
    rules: SmartAgreement["executor_rules"] | undefined,
    draft: AgreementDraft | undefined
  ) {
    // Published agreement takes precedence: render from on-chain executor_rules.
    // executor_rules is a discriminated union per agreement-db.ts:
    //   { AuthorizedExecutor: "<pubkey>" } | { Any: null } | "Any"
    // Handle all three forms; "WHO CAN EXECUTE" must always have a value.
    if (rules) {
      if (rules === "Any") return getCopy("anyone");
      if (typeof rules === "object") {
        if ("Any" in rules) return getCopy("anyone");
        if ("AuthorizedExecutor" in rules && (rules as any).AuthorizedExecutor) {
          return html`<contact-label
            .pubkey=${(rules as any).AuthorizedExecutor}
            theme="dark"
            .size=${20}
            noTooltip
            hideRole
          ></contact-label>`;
        }
      }
    }
    // Draft (no published rules yet): render from draft.executor / executorSelectType
    // so user-visible state matches what was just edited & saved.
    if (draft) {
      if (draft.executorSelectType === "anyone") return getCopy("anyone");
      if (draft.executorSelectType === "authorized") {
        if (draft.executor) {
          return html`<contact-label
            .pubkey=${draft.executor}
            theme="dark"
            .size=${20}
            noTooltip
            hideRole
          ></contact-label>`;
        }
        return getCopy("authorized-agent");
      }
    }
    // Field has no resolvable value (should be rare since this field is required
    // when creating an agreement). Default to "Anyone" rather than an em-dash so
    // the UI doesn't imply missing data for a required field.
    return getCopy("anyone");
  }

  private publishedTs(a: SmartAgreement) {
    if (!a.published_at) return html`—`;
    return html`<date-display .timestamp=${a.published_at}></date-display>`;
  }

  override render() {
    const pub = this.publishedItem;
    const d = this.agreementDraft;
    return html`
      <div class="properties-section">
        <h3 class="text-section-header">${getCopy("properties")}</h3>
        <div class="config-details">
          <div class="config-details-left">
            <div class="detail-item">
              <span class="detail-label">${getCopy("smart-agreement-hash")}</span>
              <span class="detail-value hash-row">
                ${pub?.id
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
                  : html`—`}
              </span>
            </div>
            <div class="detail-item">
              <span class="detail-label">${getCopy("code-template-id")}</span>
              <span class="detail-value hash-row">
                ${(() => {
                  // Prefer published code_template_id; fall back to the draft's
                  // nested codeTemplate so drafts show the template they were
                  // created from instead of an em-dash.
                  const ctId = pub?.code_template_id || d?.codeTemplate?.id;
                  const ctTitle = d?.codeTemplate?.title;
                  if (!ctId && !ctTitle) return html`—`;
                  return html`
                    ${ctId
                      ? html`
                          <span class="hash-swatch hash-swatch--identicon">
                            <identicon-component
                              .pubkey=${ctId}
                              .size=${28}
                              .shape=${"square"}
                              .circle=${false}
                              copies="id"
                            ></identicon-component>
                          </span>
                        `
                      : ""}
                    <span class="detail-id" title=${ctTitle || ctId || ""}>
                      ${ctTitle ? ctTitle : ctId ? truncateHash(ctId) : ""}
                    </span>
                  `;
                })()}
              </span>
            </div>
            <div class="detail-item">
              <span class="detail-label">${getCopy("agreement-fulfilled")}</span>
              <span class="detail-value">${pub?.fulfilled ? getCopy("yes") : getCopy("no")}</span>
            </div>
          </div>
          <div class="config-details-right">
            ${!this.editMode
              ? html`
                  <div class="detail-item">
                    <span class="detail-label">${getCopy("who-can-execute")}</span>
                    <span class="detail-value">${this.execLabel(pub?.executor_rules, d)}</span>
                  </div>
                `
              : ""}
            <div class="detail-item">
              <span class="detail-label">${getCopy("published-at")}</span>
              <span class="detail-value">${pub ? this.publishedTs(pub) : "—"}</span>
            </div>
            <div class="detail-item">
              <span class="detail-label">${getCopy("tags")}</span>
              <span class="detail-value">
                <div class="tags-inline">
                  ${(pub?.tags || d?.tags || []).length
                    ? (pub?.tags || d?.tags || []).map(
                        t => html`<span class="tag-pill">#${this.tagText(t)}</span>`
                      )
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
    "unyt-agreement-config-properties": UnytAgreementConfigProperties;
  }
}
