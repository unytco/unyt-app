import { LitElement, css, html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { connectionService } from "../../services/client/connection-service";
import { fireAndForget } from "../../utils/fire-and-forget";
import { customStyles } from "../../styles/custom-css";
import { sharedStyles } from "../../styles/global-css";
import { getCopy } from "../../copy/copy";
import { prototypeSubtabSectionStyles } from "../../styles/prototype-subtab-section-styles";
import type { DataBlobExt } from "../../types/dataBlob";
import "../identicon/identicon-component";
import "./data-record-card";

@customElement("data-blobs-list")
export class DataBlobsList extends LitElement {
  @state() private dataBlobs: DataBlobExt[] = [];
  @state() private loading: boolean = false;
  @state() private error: string = "";

  override async connectedCallback() {
    super.connectedCallback();
    try {
      await this.fetchDataBlobs();
    } catch (err) {
      console.error("Failed to fetch data blobs on init:", err);
    }
  }

  private async fetchDataBlobs() {
    try {
      this.loading = true;
      this.error = "";

      const result = await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_all_my_data_blobs",
        payload: null,
      });

      // Sort by timestamp descending (newest first)
      this.dataBlobs = result.sort((a: DataBlobExt, b: DataBlobExt) => b.timestamp - a.timestamp);
    } catch (e: any) {
      console.error("Error fetching data blobs:", e);
      this.error = e.message || "Failed to fetch data blobs";
    } finally {
      this.loading = false;
    }
  }

  private handleRefresh() {
    fireAndForget(this.fetchDataBlobs(), "refresh data blobs");
  }

  override render() {
    return html`
      <div class="data-blobs-list">
        <div class="prototype-section-heading-row list-header">
          <div class="list-header-leading">
            <h2 class="prototype-section-heading prototype-section-heading--in-row">
              ${getCopy("view-data-blobs")}
            </h2>
            <div class="blob-count">
              ${this.dataBlobs.length} blob${this.dataBlobs.length !== 1 ? "s" : ""}
            </div>
          </div>
          <div class="header-actions">
            <sl-button
              variant="default"
              size="small"
              @click=${this.handleRefresh}
              ?loading=${this.loading}
            >
              <sl-icon slot="prefix" library="material" name="refresh"></sl-icon>
              Refresh
            </sl-button>
          </div>
        </div>

        ${this.loading
          ? html`
              <div class="loading-state">
                <sl-spinner></sl-spinner>
                <p>Loading data blobs...</p>
              </div>
            `
          : this.error
            ? html`
                <div class="error-state">
                  <sl-icon library="material" name="error"></sl-icon>
                  <h4>Error loading data blobs</h4>
                  <p>${this.error}</p>
                  <sl-button variant="primary" @click=${this.handleRefresh}> Try Again </sl-button>
                </div>
              `
            : this.dataBlobs.length === 0
              ? html`
                  <div class="empty-state">
                    <sl-icon library="material" name="inbox"></sl-icon>
                    <h4>No data blobs found</h4>
                    <p>Create your first data blob to get started</p>
                  </div>
                `
              : html`
                  <div class="blobs-grid">
                    ${this.dataBlobs.map(
                      blob => html` <data-blob-card .dataBlob=${blob}></data-blob-card> `
                    )}
                  </div>
                `}
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    prototypeSubtabSectionStyles,
    css`
      .data-blobs-list {
        width: 100%;
      }

      .list-header {
        margin-bottom: var(--sl-spacing-large);
      }

      .blob-count {
        background-color: var(--unyt-primary-badge-bg);
        border: 1px solid var(--sl-color-primary-600);
        color: var(--sl-color-neutral-0);
        padding: 4px 12px;
        border-radius: 12px;
        font-size: 14px;
        font-weight: 500;
      }

      .header-actions {
        display: flex;
        gap: var(--sl-spacing-small);
      }

      .loading-state {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        padding: var(--sl-spacing-xx-large);
        color: var(--sl-color-neutral-300);
      }

      .loading-state sl-spinner {
        margin-bottom: var(--sl-spacing-medium);
      }

      .loading-state p {
        margin: 0;
        font-size: 16px;
      }

      .error-state {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        padding: var(--sl-spacing-xx-large);
        text-align: center;
        background-color: var(--sl-color-neutral-700);
        border: 2px solid var(--sl-color-danger-500);
        border-radius: var(--sl-border-radius-medium);
      }

      .error-state sl-icon {
        font-size: 48px;
        color: var(--sl-color-danger-400);
        margin-bottom: var(--sl-spacing-medium);
      }

      .error-state h4 {
        margin: 0 0 var(--sl-spacing-small) 0;
        font-size: 20px;
        font-weight: 600;
        color: var(--sl-color-neutral-0);
      }

      .error-state p {
        margin: 0 0 var(--sl-spacing-large) 0;
        color: var(--sl-color-neutral-300);
        max-width: 400px;
      }

      .empty-state {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        text-align: center;
        /* Match Build tab folder panel: neutral-800 + .two-column + .tree-view overlays */
        background:
          linear-gradient(rgba(0, 0, 0, 0.15), rgba(0, 0, 0, 0.15)),
          linear-gradient(rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.05)),
          var(--sl-color-neutral-800);
        padding: 1rem;
      }

      .empty-state sl-icon {
        font-size: 48px;
        color: var(--sl-color-neutral-400);
        margin-bottom: var(--sl-spacing-medium);
      }

      .empty-state h4 {
        margin: 0 0 var(--sl-spacing-small) 0;
        font-size: 20px;
        font-weight: 600;
        color: var(--sl-color-neutral-0);
      }

      .empty-state p {
        margin: 0;
        color: var(--sl-color-neutral-300);
        max-width: 400px;
      }

      .blobs-grid {
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-medium);
      }

      @media screen and (max-width: 768px) {
        .list-header {
          flex-direction: column;
          align-items: flex-start;
          gap: var(--sl-spacing-medium);
        }

        .header-content {
          width: 100%;
          justify-content: space-between;
        }

        .header-actions {
          width: 100%;
          justify-content: flex-end;
        }
      }
    `,
    customStyles,
  ];
}
