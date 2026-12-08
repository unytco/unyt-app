import { css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { UnytStore } from "../../services/client/signal-store/store";
import { connectionService } from "../../services/client/connection-service";
import { getCopy } from "../../copy/copy";
import { showDeveloperFeatures } from "../../services/ui-mode";
import page from "page";
import "./admin-page";
import { ViewBase } from "../view-base";

@customElement("admin-view")
export class AdminView extends ViewBase {
  @property({ type: String }) activeTab = "overview";
  @state() private laneRefresh: boolean = false;

  // Helper getter to access unytStore from connectionService
  get unytStore(): UnytStore {
    return connectionService.unytStore!;
  }

  static override styles = [
    ...ViewBase.styles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
      }

      admin-page {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-height: 0;
      }

      .header-bar {
        padding: var(--unyt-view-header-padding);
        display: flex;
        justify-content: space-between;
        align-items: center;
        width: 100%;
        box-sizing: border-box;
      }

      .header-bar .view-title {
        font-size: 1.5rem;
        font-weight: 700;
        margin: 0;
        color: #d4d4d4;
      }

      .header-bar .section-header-action {
        display: flex;
        align-items: center;
        cursor: pointer;
        flex-shrink: 0;
      }

      .header-bar .section-header-action sl-icon {
        font-size: 1.25rem;
        color: var(--sl-color-neutral-400, #94a3b8);
      }

      .header-bar .section-header-action:hover sl-icon {
        color: var(--sl-color-neutral-200, #e2e8f0);
      }

      .header-actions {
        display: flex;
        gap: var(--sl-spacing-small);
      }

      .header-actions sl-button::part(label) {
        margin: 0;
      }

      .header-actions sl-button {
        --sl-color-neutral-0: #d4d4d4;
        /* On this dark panel the light fill is the edge, and the shared default border
           would fall under 3:1 against the panel. */
        --sl-input-border-color: var(--sl-color-neutral-400);
      }

      .header-actions sl-button::part(base) {
        background-color: #d4d4d4 !important;
        color: #1e293b !important;
      }

      /* Prefix icons do not inherit ::part(base) color; match label text. */
      .header-actions sl-button::part(prefix) {
        color: #1e293b;
      }

      .header-actions sl-button sl-icon {
        color: #1e293b;
      }

      .admin-card {
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: var(--sl-border-radius-medium);
        padding: var(--sl-spacing-large);
        margin-bottom: var(--sl-spacing-medium);
      }

      .admin-card h2 {
        color: var(--sl-color-neutral-900);
        margin-top: 0;
        margin-bottom: var(--sl-spacing-medium);
      }

      .admin-card p {
        color: var(--sl-color-neutral-700);
        margin: 0;
        line-height: 1.6;
      }

      .admin-controls {
        display: flex;
        gap: var(--sl-spacing-medium);
        margin-top: var(--sl-spacing-medium);
      }
    `,
  ];

  override getTitle() {
    return getCopy("networks");
  }

  override titleButtons() {
    return html`
      <div
        class="section-header-action refresh ${this.laneRefresh ? "spinning" : ""}"
        @click=${async () => {
          this.laneRefresh = true;
          try {
            await Promise.all([
              this.unytStore.lanes.refresh(),
              new Promise(resolve => setTimeout(resolve, 500)),
            ]);
          } catch (err) {
            console.error("Failed to refresh lanes:", err);
          } finally {
            this.laneRefresh = false;
          }
        }}
      >
        <sl-icon library="material" name="refresh"></sl-icon>
      </div>
    `;
  }

  private get _isAdminMode(): boolean {
    return showDeveloperFeatures(this.uiMode);
  }

  override renderHeader() {
    return html``;
  }

  override renderContent() {
    return html`
      <admin-page>
        <div slot="header" class="header-bar">
          <div class="view-title-container">
            <h1 class="view-title">${this.getTitle()}</h1>
            ${this.titleButtons()}
          </div>
          ${this._isAdminMode && connectionService.unytStore?.boot?.get()?.isProgenitor === true
            ? html`
                <div class="header-actions">
                  <sl-button @click=${() => page("/admin/new-lane")}>
                    <sl-icon slot="prefix" library="unyt" name="design_services"></sl-icon>
                    ${getCopy("design-lane")}
                  </sl-button>
                </div>
              `
            : ""}
        </div>
      </admin-page>
    `;
  }
}
