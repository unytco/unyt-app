import { encode } from "@msgpack/msgpack";
import { LitElement, css, html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { connectionService } from "../../services/client/connection-service";
import { fireAndForget } from "../../utils/fire-and-forget";
import { customStyles } from "../../styles/custom-css";
import { sharedStyles } from "../../styles/global-css";
import { prototypeSubtabSectionStyles } from "../../styles/prototype-subtab-section-styles";
import type { DataBlobInput } from "../../types/dataBlob";

@customElement("data-blob-form")
export class DataBlobForm extends LitElement {
  @state() private jsonData: string = "";
  @state() private validationError: string = "";
  @state() private isSubmitting: boolean = false;
  @state() private tags: string = ""; // JSON array of tags
  @state() private docDefHash: string = ""; // Optional doc def hash

  private async createDataBlob() {
    try {
      // Validate JSON
      let parsedData;
      try {
        parsedData = JSON.parse(this.jsonData);
      } catch (e) {
        this.validationError = "Invalid JSON format";
        return;
      }

      // Parse tags if provided
      let parsedTags = [];
      if (this.tags.trim()) {
        try {
          parsedTags = JSON.parse(this.tags);
          if (!Array.isArray(parsedTags)) {
            this.validationError = "Tags must be an array";
            return;
          }
        } catch (e) {
          this.validationError = "Invalid tags format (must be JSON array)";
          return;
        }
      }

      this.isSubmitting = true;
      this.validationError = "";

      // Encode JSON to MessagePack
      const msgpackData = encode(parsedData);

      // Create the proper DataBlob structure
      const dataBlobInput: DataBlobInput = {
        data: Array.from(msgpackData),
        doc_def_hash: this.docDefHash.trim() || null,
        tags: parsedTags,
        permissions: { Default: null }, // Empty permissions by default
      };

      // Create data blob
      await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "create_data_blob",
        payload: dataBlobInput,
      });

      // Clear form and notify parent
      this.jsonData = "";
      this.tags = "";
      this.docDefHash = "";
      this.dispatchEvent(
        new CustomEvent("data-blob-created", {
          bubbles: true,
          composed: true,
        })
      );
    } catch (e: any) {
      console.error("Error creating data blob:", e);
      this.validationError = e.message || "Failed to create data blob";
    } finally {
      this.isSubmitting = false;
    }
  }

  private handleInputChange(event: Event) {
    const target = event.target as HTMLTextAreaElement;
    this.jsonData = target.value;
    // Clear validation error when user starts typing
    if (this.validationError) {
      this.validationError = "";
    }
  }

  private handleSubmit(event: Event) {
    event.preventDefault();
    fireAndForget(this.createDataBlob(), "create data blob");
  }

  override render() {
    return html`
      <div class="data-blob-form">
        <div class="form-header">
          <h2 class="prototype-section-heading">Create Data Blob</h2>
          <p class="prototype-section-description">Enter JSON data to create a new data blob</p>
        </div>

        <form @submit=${this.handleSubmit} class="form">
          <div class="form-group">
            <label for="json-input" class="form-label">JSON Data *</label>
            <textarea
              id="json-input"
              .value=${this.jsonData}
              @input=${this.handleInputChange}
              class="form-textarea ${this.validationError ? "error" : ""}"
              rows="6"
              placeholder='{"key": "value", "number": 123, "array": [1, 2, 3]}'
              required
            ></textarea>
            ${this.validationError
              ? html`<div class="error-message">${this.validationError}</div>`
              : ""}
          </div>

          <div class="form-group">
            <label for="doc-def-hash" class="form-label">Doc Definition Hash (Optional)</label>
            <input
              id="doc-def-hash"
              type="text"
              .value=${this.docDefHash}
              @input=${(e: Event) => {
                const target = e.target as HTMLInputElement;
                this.docDefHash = target.value;
              }}
              class="form-input"
              placeholder="uhCkk..."
            />
            <small class="field-hint">Reference to a document definition schema</small>
          </div>

          <div class="form-group">
            <label for="tags" class="form-label">Tags (Optional)</label>
            <textarea
              id="tags"
              .value=${this.tags}
              @input=${(e: Event) => {
                const target = e.target as HTMLTextAreaElement;
                this.tags = target.value;
              }}
              class="form-textarea"
              rows="3"
              placeholder='[{"key": "category", "value": "example"}, {"key": "type", "value": "test"}]'
            ></textarea>
            <small class="field-hint">JSON array of tag objects with key/value pairs</small>
          </div>

          <div class="form-actions">
            <sl-button
              type="submit"
              variant="primary"
              ?loading=${this.isSubmitting}
              ?disabled=${this.isSubmitting || !this.jsonData.trim()}
            >
              <sl-icon slot="prefix" library="material" name="add"></sl-icon>
              ${this.isSubmitting ? "Creating..." : "Create Data Blob"}
            </sl-button>
          </div>
        </form>
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    prototypeSubtabSectionStyles,
    css`
      .data-blob-form {
        background-color: transparent;
        border: none;
        border-radius: 0;
        padding: 0;
        margin: 0;
        box-shadow: none;
      }

      .form-header {
        margin-bottom: var(--sl-spacing-large);
      }

      .form {
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-large);
      }

      .form-group {
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-small);
      }

      .form-label {
        font-weight: 500;
        color: var(--sl-color-neutral-0);
        font-size: 16px;
      }

      /* Match Build tab folder-tree panel: .main-content.dev + .two-column + .tree-view */
      .form-input,
      .form-textarea {
        background:
          linear-gradient(rgba(0, 0, 0, 0.15), rgba(0, 0, 0, 0.15)),
          linear-gradient(rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.05)),
          var(--sl-color-neutral-800);
      }

      .form-input {
        padding: var(--sl-spacing-small);
        border: 1px solid var(--sl-color-neutral-500);
        border-radius: var(--sl-border-radius-small);
        color: var(--sl-color-neutral-0);
        font-size: 14px;
        font-family: inherit;
        transition: border-color 0.2s;
      }

      .form-input:focus {
        outline: none;
        border-color: var(--sl-color-primary-400);
        box-shadow: 0 0 0 2px rgba(var(--sl-color-primary-400-rgb), 0.2);
      }

      .field-hint {
        color: var(--sl-color-neutral-400);
        font-size: 12px;
        margin-top: -4px;
      }

      .form-textarea {
        border: 2px solid var(--sl-color-neutral-500);
        border-radius: var(--sl-border-radius-small);
        padding: var(--sl-spacing-medium);
        color: var(--sl-color-neutral-0);
        font-family: "Fira Code", "Monaco", "Consolas", monospace;
        font-size: 14px;
        line-height: 1.5;
        resize: vertical;
        min-height: 120px;
        transition: border-color 0.2s ease;
      }

      .form-textarea:focus {
        outline: none;
        border-color: var(--sl-color-primary-400);
        box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.1);
      }

      .form-textarea.error {
        border-color: var(--sl-color-danger-400);
        box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.1);
      }

      .form-textarea::placeholder {
        color: var(--sl-color-neutral-400);
      }

      .error-message {
        color: var(--sl-color-danger-400);
        font-size: 14px;
        font-weight: 500;
        margin-top: var(--sl-spacing-xs);
      }

      .form-actions {
        display: flex;
        justify-content: flex-end;
        gap: var(--sl-spacing-medium);
      }

      @media screen and (max-width: 768px) {
        .data-blob-form {
          padding: var(--sl-spacing-medium);
        }

        .form-actions {
          flex-direction: column;
        }
      }
    `,
    customStyles,
  ];
}
