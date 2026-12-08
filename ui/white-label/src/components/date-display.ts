import { LitElement, html, css } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { getRelativeTimeInfo } from "../utils/formatters";
import { registerForLocaleRefresh } from "../copy/locale-refresh";

@customElement("date-display")
export class DateDisplay extends LitElement {
  @property({ type: Number }) timestamp: number = 0;

  @state() private _showFull: boolean = false;

  private _unsubLocale: (() => void) | null = null;

  override connectedCallback() {
    super.connectedCallback();
    this._unsubLocale = registerForLocaleRefresh(this);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._unsubLocale?.();
  }

  static override styles = css`
    :host {
      display: inline-block;
    }
    .date-text {
      cursor: help;
      text-decoration: underline dotted var(--sl-color-neutral-400);
      text-underline-offset: 2px;
    }
    .date-text.no-underline {
      text-decoration: none;
      cursor: default;
    }
  `;

  private _handleClick(_e: Event) {
    const { isRelative } = getRelativeTimeInfo(this.timestamp);
    if (isRelative) {
      this._showFull = !this._showFull;
    }
  }

  override render() {
    if (!this.timestamp) return html`—`;

    const { display, full, isRelative } = getRelativeTimeInfo(this.timestamp);

    if (!isRelative) {
      return html`<span class="date-text no-underline">${display}</span>`;
    }

    return html`
      <sl-tooltip content=${full} placement="top" hoist>
        <span class="date-text" @click=${this._handleClick}>
          ${this._showFull ? full : display}
        </span>
      </sl-tooltip>
    `;
  }
}
