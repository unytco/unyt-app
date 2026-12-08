import { css, html, LitElement, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import "../identicon/identicon-component";
import "../date-display";

@customElement("item-card")
export class ItemCard extends LitElement {
  @property() override title = "";
  @property() hash = "";
  @property() subtitle = "";
  /**
   * Microsecond timestamp (matches the rest of the build panel's <date-display>
   * usage). When provided, the card renders a <date-display> beneath the
   * identicon — same relative-time + tooltip + click-to-expand behavior as the
   * agreement view properties — so home build cards stay consistent with the
   * detail views. When 0/undefined the card falls back to the plain `subtitle`.
   */
  @property({ type: Number }) timestamp = 0;
  @property() type: "agreement" | "template" = "agreement";

  static override styles = css`
    :host {
      display: inline-block;
      width: 100px;
    }

    .item-card {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: flex-start;
      padding: 0;
      border-radius: 0;
      background: transparent;
      border: none;
      cursor: pointer;
      transition: all 0.3s ease;
      width: 100%;
      max-width: 100px;
      text-align: center;
      gap: 0.25rem;
      min-height: auto;
      margin: 0 0 5px 0;
      align-self: start;
      font-family: inherit;
    }

    .item-card:hover {
      background: transparent;
    }

    .item-card:focus {
      outline: 2px solid var(--sl-color-success-500, #6366f1);
      outline-offset: 2px;
    }

    .identicon-frame {
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 12px;
      overflow: hidden;
      width: 100px;
      height: 100px;
      flex-shrink: 0;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
      transition: all 0.3s ease;
      position: relative;
      background: rgba(255, 255, 255, 0.03);
      border: 3px solid rgba(255, 255, 255, 0.7);
    }

    .identicon-frame::before {
      content: "";
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: rgba(0, 0, 0, 0.4);
      border-radius: 12px;
      pointer-events: none;
      z-index: 1;
    }

    .item-card:hover .identicon-frame {
      transform: translateY(-2px);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
      border-color: rgba(255, 255, 255, 0.95);
    }

    .item-card:hover .identicon-frame::before {
      background: rgba(0, 0, 0, 0.25);
    }

    .identicon-placeholder {
      width: 100%;
      height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(255, 255, 255, 0.1);
      color: var(--sl-color-neutral-300, #94a3b8);
      font-size: 2rem;
      font-weight: 700;
    }

    .item-title {
      position: absolute;
      top: 50%;
      left: 0.5rem;
      right: 0.5rem;
      transform: translateY(-50%);
      word-wrap: break-word;
      max-width: 100%;
      margin: 0;
      padding: 0;
      text-align: center;
      z-index: 2;
      text-shadow: 0 1px 3px rgba(0, 0, 0, 0.5);
      pointer-events: none;
      color: #fff;
      font-size: 0.8rem;
      font-weight: 700;
      line-height: 1.2;
    }

    .item-subtitle {
      font-size: 0.65rem;
      color: var(--sl-color-neutral-300, #94a3b8);
      text-align: center;
      max-width: 100px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    /* date-display renders an inline <sl-tooltip><span/></sl-tooltip>; size + color
       it to match the existing .item-subtitle text and disable its dotted hint
       underline so it reads as a plain card subtitle. */
    .item-subtitle date-display::part(base),
    .item-subtitle date-display {
      font-size: 0.65rem;
      color: var(--sl-color-neutral-300, #94a3b8);
    }
  `;

  private _formatDisplayName(name: string): string {
    return name
      .replace(/^_+/, "")
      .replace(/_/g, " ")
      .replace(/\b\w/g, c => c.toUpperCase());
  }

  private _handleClick() {
    this.dispatchEvent(
      new CustomEvent("card-click", {
        detail: { id: this.hash, title: this.title, type: this.type },
        bubbles: true,
        composed: true,
      })
    );
  }

  private _handleKeydown(e: KeyboardEvent) {
    if (e.key === "Enter") this._handleClick();
  }

  override render() {
    // The identicon fills the card's face, so it stays static: a click on it opens the card.
    return html`
      <button
        class="item-card"
        @click=${this._handleClick}
        @keydown=${this._handleKeydown}
        type="button"
      >
        <div class="identicon-frame">
          ${this.hash
            ? html`<identicon-component
                .pubkey=${this.hash}
                avatarType="discs"
                .size=${94}
                .gridSize=${5}
                shape="square"
                ?static=${true}
              ></identicon-component>`
            : html`<div class="identicon-placeholder">
                ${(this.title || "?").charAt(0).toUpperCase()}
              </div>`}
          <span class="item-title">${this._formatDisplayName(this.title) || "Untitled"}</span>
        </div>
        ${this.timestamp
          ? html`<span class="item-subtitle"
              ><date-display .timestamp=${this.timestamp}></date-display
            ></span>`
          : this.subtitle
            ? html`<span class="item-subtitle">${this.subtitle}</span>`
            : nothing}
      </button>
    `;
  }
}
