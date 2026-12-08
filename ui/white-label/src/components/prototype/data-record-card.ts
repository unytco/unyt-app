import { LitElement, css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { customStyles } from "../../styles/custom-css";
import type { DataBlobExt } from "../../types/dataBlob";
import { decode } from "@msgpack/msgpack";
import { CopyController } from "../../utils/copy-controller";
import { getCopy } from "../../copy/copy";
import "../identicon/identicon-component";

const PREVIEW_CONTROL = "preview";
const DECODED_CONTROL = "decoded";

@customElement("data-blob-card")
export class DataBlobCard extends LitElement {
  @property({ type: Object }) dataBlob!: DataBlobExt;
  @state() private showDetails: boolean = false;
  @state() private decodedData: any = null;
  @state() private previewText: string = "";

  private _copy = new CopyController(this);

  override connectedCallback() {
    super.connectedCallback();
    this.decodeData();
  }

  private decodeData() {
    try {
      // DataBlobExt has a nested data field that contains the DataBlob
      this.decodedData = decode(new Uint8Array(this.dataBlob.data.data));
      this.generatePreview();
    } catch (e) {
      console.error("Error decoding data:", e);
      this.previewText = "Failed to decode data";
    }
  }

  private generatePreview() {
    if (!this.decodedData) return;

    try {
      const jsonString = JSON.stringify(this.decodedData, null, 2);
      if (jsonString.length > 200) {
        this.previewText = jsonString.substring(0, 200) + "...";
      } else {
        this.previewText = jsonString;
      }
    } catch (e) {
      this.previewText = "Unable to preview data";
    }
  }

  private toggleDetails() {
    this.showDetails = !this.showDetails;
  }

  private getShortId(id: string): string {
    return id.substring(0, 8) + "...";
  }

  /** Empty unless the record decoded and serialises: msgpack yields a BigInt for an
   * int64 outside the safe range, which JSON.stringify refuses. */
  private get _decodedJson(): string {
    if (this.decodedData === null || this.decodedData === undefined) return "";
    try {
      return JSON.stringify(this.decodedData, null, 2);
    } catch (e) {
      console.warn("data-blob-card: record does not serialise", e);
      return "";
    }
  }

  private copyPreviewToClipboard() {
    void this._copy.copy(this._decodedJson, { key: PREVIEW_CONTROL, context: "record preview" });
  }

  private copyDecodedToClipboard() {
    void this._copy.copy(this._decodedJson, { key: DECODED_CONTROL, context: "decoded record" });
  }

  private renderTags() {
    if (!this.dataBlob.data.tags || this.dataBlob.data.tags.length === 0) {
      return html`<span class="no-data">No tags</span>`;
    }
    return html`
      <div class="tags-container">
        ${this.dataBlob.data.tags.map(
          tag => html`
            <div class="tag-item">
              <span class="tag-key">${tag.key}:</span>
              <span class="tag-value">${tag.value}</span>
            </div>
          `
        )}
      </div>
    `;
  }

  override render() {
    return html`
      <div class="data-record-card">
        <div class="card-header">
          <div class="record-id">
            <span class="id-label">ID:</span>
            <identicon-component
              pubkey=${this.dataBlob.id}
              size="20"
              avatarType="discs"
              shape="diamond"
            ></identicon-component>
            <span class="id-value">${this.getShortId(this.dataBlob.id)}</span>
          </div>
          <div class="header-right">
            <div class="record-timestamp">
              <sl-icon library="material" name="schedule"></sl-icon>
              <date-display .timestamp=${this.dataBlob.timestamp}></date-display>
            </div>
            <sl-button
              size="small"
              variant="text"
              @click=${this.toggleDetails}
              title=${this.showDetails ? "Hide details" : "Show details"}
            >
              <sl-icon
                library="material"
                name=${this.showDetails ? "expand_less" : "expand_more"}
              ></sl-icon>
            </sl-button>
          </div>
        </div>

        <div class="card-preview">
          <div class="preview-header">
            <div class="preview-label">Preview:</div>
            <sl-button
              size="small"
              variant="default"
              data-testid="copy-preview-json"
              @click=${this.copyPreviewToClipboard}
              title=${this._copy.copiedIs(PREVIEW_CONTROL)
                ? getCopy("copied")
                : "Copy preview JSON"}
            >
              <sl-icon
                library="material"
                name=${this._copy.copiedIs(PREVIEW_CONTROL) ? "check" : "content_copy"}
              ></sl-icon>
            </sl-button>
          </div>
          <pre class="preview-content">${this.previewText}</pre>
        </div>

        ${this.showDetails
          ? html`
              <div class="card-details">
                <div class="details-section">
                  <h4>Metadata</h4>
                  <div class="metadata-grid">
                    <div class="metadata-item">
                      <span class="metadata-label">Version:</span>
                      <span class="metadata-value">${this.dataBlob.data.version}</span>
                    </div>
                    <div class="metadata-item">
                      <span class="metadata-label">Author:</span>
                      <div class="author-info">
                        <identicon-component
                          pubkey=${this.dataBlob.author}
                          size="16"
                          avatarType="discs"
                          shape="circle"
                        ></identicon-component>
                        <span class="id-value">${this.getShortId(this.dataBlob.author)}</span>
                      </div>
                    </div>
                    <div class="metadata-item">
                      <span class="metadata-label">Doc Def Hash:</span>
                      <span class="metadata-value">
                        ${this.dataBlob.data.doc_def_hash || "None"}
                      </span>
                    </div>
                  </div>
                </div>

                <div class="details-section">
                  <h4>Tags</h4>
                  ${this.renderTags()}
                </div>

                <div class="details-section">
                  <h4>Permissions</h4>
                  <div class="data-container">
                    <pre class="data-json">
${JSON.stringify(this.dataBlob.data.permissions, null, 2)}</pre
                    >
                  </div>
                </div>

                <div class="details-section">
                  <h4>Decoded Data</h4>
                  <div class="data-container">
                    <pre class="data-json">${JSON.stringify(this.decodedData, null, 2)}</pre>
                    <sl-button
                      size="small"
                      variant="text"
                      data-testid="copy-decoded-json"
                      @click=${this.copyDecodedToClipboard}
                      title=${this._copy.copiedIs(DECODED_CONTROL)
                        ? getCopy("copied")
                        : "Copy JSON"}
                    >
                      <sl-icon
                        library="material"
                        name=${this._copy.copiedIs(DECODED_CONTROL) ? "check" : "content_copy"}
                      ></sl-icon>
                    </sl-button>
                  </div>
                </div>

                <div class="details-section">
                  <h4>Raw Data</h4>
                  <div class="raw-data-info">
                    <span>Size: ${this.dataBlob.data.data.length} bytes</span>
                    <span>Format: MessagePack</span>
                  </div>
                </div>
              </div>
            `
          : ""}
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    css`
      .data-record-card {
        background-color: var(--sl-color-neutral-700);
        border: 2px solid var(--sl-color-neutral-500);
        border-radius: var(--sl-border-radius-medium);
        padding: var(--sl-spacing-large);
        margin-bottom: var(--sl-spacing-medium);
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
        transition: all 0.2s ease;
      }

      .data-record-card:hover {
        border-color: var(--sl-color-primary-400);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
      }

      .card-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: var(--sl-spacing-medium);
      }

      .record-id {
        display: flex;
        align-items: center;
        gap: var(--sl-spacing-small);
        flex: 1;
      }

      .header-right {
        display: flex;
        align-items: center;
        gap: var(--sl-spacing-medium);
      }

      .id-label {
        font-weight: 600;
        color: var(--sl-color-neutral-200);
        font-size: 14px;
      }

      .id-value {
        font-family: "Fira Code", "Monaco", "Consolas", monospace;
        color: var(--sl-color-primary-400);
        font-size: 14px;
        background-color: var(--sl-color-neutral-600);
        padding: 2px 6px;
        border-radius: 4px;
      }

      .record-timestamp {
        display: flex;
        align-items: center;
        gap: var(--sl-spacing-xs);
        color: var(--sl-color-neutral-300);
        font-size: 13px;
        white-space: nowrap;
      }

      .card-preview {
        background-color: var(--sl-color-neutral-600);
        border-radius: var(--sl-border-radius-small);
        padding: var(--sl-spacing-medium);
        margin-bottom: var(--sl-spacing-medium);
      }

      .preview-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: var(--sl-spacing-xs);
        min-height: 24px;
      }

      .preview-header sl-button {
        opacity: 0.7;
        transition: opacity 0.2s ease;
      }

      .preview-header sl-button:hover {
        opacity: 1;
      }

      .preview-label {
        font-weight: 500;
        color: var(--sl-color-neutral-200);
        font-size: 12px;
        text-transform: uppercase;
        letter-spacing: 0.5px;
      }

      .preview-content {
        font-family: "Fira Code", "Monaco", "Consolas", monospace;
        color: var(--sl-color-neutral-0);
        font-size: 13px;
        line-height: 1.4;
        white-space: pre-wrap;
        word-wrap: break-word;
        margin: 0;
        max-height: 150px;
        overflow-y: auto;
      }

      .card-details {
        border-top: 1px solid var(--sl-color-neutral-500);
        padding-top: var(--sl-spacing-medium);
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-large);
      }

      .details-section h4 {
        margin: 0 0 var(--sl-spacing-small) 0;
        font-size: 16px;
        font-weight: 600;
        color: var(--sl-color-neutral-0);
      }

      .data-container {
        position: relative;
        background-color: var(--sl-color-neutral-600);
        border-radius: var(--sl-border-radius-small);
        padding: var(--sl-spacing-medium);
      }

      .data-json {
        margin: 0;
        font-family: "Fira Code", "Monaco", "Consolas", monospace;
        color: var(--sl-color-neutral-0);
        font-size: 13px;
        line-height: 1.4;
        white-space: pre-wrap;
        word-wrap: break-word;
        max-height: 300px;
        overflow-y: auto;
      }

      .raw-data-info {
        display: flex;
        gap: var(--sl-spacing-large);
        color: var(--sl-color-neutral-300);
        font-size: 14px;
      }

      .raw-data-info span {
        background-color: var(--sl-color-neutral-600);
        padding: 4px 8px;
        border-radius: 4px;
      }

      .metadata-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
        gap: var(--sl-spacing-medium);
      }

      .metadata-item {
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-xs);
      }

      .metadata-label {
        font-weight: 600;
        color: var(--sl-color-neutral-200);
        font-size: 12px;
        text-transform: uppercase;
        letter-spacing: 0.5px;
      }

      .metadata-value {
        color: var(--sl-color-neutral-0);
        font-size: 14px;
        word-wrap: break-word;
      }

      .author-info {
        display: flex;
        align-items: center;
        gap: var(--sl-spacing-small);
      }

      .tags-container {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sl-spacing-small);
      }

      .tag-item {
        background-color: var(--sl-color-neutral-600);
        padding: 6px 12px;
        border-radius: var(--sl-border-radius-small);
        display: flex;
        gap: var(--sl-spacing-xs);
        align-items: center;
      }

      .tag-key {
        font-weight: 600;
        color: var(--sl-color-primary-400);
        font-size: 13px;
      }

      .tag-value {
        color: var(--sl-color-neutral-0);
        font-size: 13px;
      }

      .no-data {
        color: var(--sl-color-neutral-400);
        font-style: italic;
        font-size: 13px;
      }

      identicon-component {
        flex-shrink: 0;
      }

      @media screen and (max-width: 768px) {
        .data-record-card {
          padding: var(--sl-spacing-medium);
        }

        .card-header {
          flex-direction: column;
          align-items: flex-start;
          gap: var(--sl-spacing-small);
        }

        .record-id {
          width: 100%;
        }

        .header-right {
          width: 100%;
          justify-content: space-between;
        }

        .raw-data-info {
          flex-direction: column;
          gap: var(--sl-spacing-small);
        }
      }
    `,
    customStyles,
  ];
}
