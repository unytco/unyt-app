import { AppClient } from "@holochain/client";
import { LitElement, css, html, CSSResultArray } from "lit";
import { customElement, property } from "lit/decorators.js";
import { sharedStyles } from "../styles/global-css.js";
import { customStyles } from "../styles/custom-css.js";
import { LiveLitElement } from "../services/client/signal-store/store.js";
import { UiMode } from "../services/ui-mode.js";
import { registerForLocaleRefresh } from "../copy/locale-refresh";

// Type-safe wrapper for AppClient
type SafeAppClient = {
  appInfo: AppClient["appInfo"];
  callZome: AppClient["callZome"];
};

@customElement("view-base")
export class ViewBase extends LiveLitElement {
  @property({ type: Object })
  routeParams: Record<string, any> = {};

  @property({ type: Number })
  uiMode: UiMode = UiMode.Basic;

  @property({ type: Object, attribute: false })
  client!: SafeAppClient;

  private _unsubLocale: (() => void) | null = null;

  override connectedCallback() {
    super.connectedCallback();
    this._unsubLocale = registerForLocaleRefresh(this);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._unsubLocale?.();
  }

  static override styles: CSSResultArray = [
    css`
      :host {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
      }

      .view-container {
        margin: 0 auto;
        height: 100%;
        width: 100%;
        display: flex;
        flex-direction: column;
      }

      .view-content {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
      }

      .view-title {
        font-size: 1.5rem;
        font-weight: 600;
        margin: 0;
      }

      .view-title-container {
        display: flex;
        align-items: center;
        gap: 1rem;
      }
    `,
    sharedStyles,
    customStyles,
  ];

  override render() {
    return html`
      <div class="view-container">
        ${this.renderHeader()}
        <div class="view-content">${this.renderContent()}</div>
      </div>
    `;
  }

  protected renderHeader() {
    return html`
      <div class="view-header">
        <div class="view-title-container">
          <h1 class="view-title">${this.getTitle()}</h1>
          ${this.titleButtons()}
        </div>
        ${this.renderHeaderActions()}
      </div>
    `;
  }

  protected getTitle(): string {
    return "View";
  }

  protected titleButtons() {
    return html``;
  }

  protected renderHeaderActions() {
    return html``;
  }

  protected renderContent() {
    return html`<p>View content goes here</p>`;
  }
}
