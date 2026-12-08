import { LitElement, html, css } from "lit";
import { customElement, state } from "lit/decorators.js";
import { p2pMessage, INIT_TIMING } from "../../utils/conts";

@customElement("p2p-banner")
export class P2PBanner extends LitElement {
  @state() private _visible = false;
  private _timer: any = null;

  static override styles = css`
    :host {
      display: flex;
      justify-content: center;
      position: absolute;
      top: 10px;
      left: 0;
      right: 0;
      z-index: 1000;
      pointer-events: none;
    }

    :host([hidden]) {
      display: none;
    }

    .banner {
      max-width: 500px;
      text-align: center;
      font-size: 13px;
      color: var(--sl-color-neutral-400);
      background: rgba(0, 0, 0, 0.2);
      padding: 8px 16px;
      border-radius: var(--sl-border-radius-medium);
      backdrop-filter: blur(4px);
      line-height: 1.5;
      opacity: 0;
      transition: opacity 1.5s ease-in-out;
      pointer-events: auto;
    }

    .banner.visible {
      opacity: 1;
    }

    @media (max-width: 768px) {
      :host {
        top: 6px;
      }
      .banner {
        max-width: 85vw;
        font-size: 12px;
        padding: 10px 16px;
      }
    }
  `;

  override connectedCallback() {
    super.connectedCallback();
    const delay = INIT_TIMING.P2P_MESSAGE_DELAY || 15000;
    this._timer = setTimeout(() => {
      this._visible = true;
    }, delay);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    if (this._timer) {
      clearTimeout(this._timer);
    }
  }

  override render() {
    return html` <div class="banner ${this._visible ? "visible" : ""}">${p2pMessage()}</div> `;
  }
}
