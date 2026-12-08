import { LitElement, css, html } from "lit";
import { getCopy } from "../../copy/copy";
import { CopyController } from "../../utils/copy-controller";
import { customElement, property } from "lit/decorators.js";
import { renderBishopIcon } from "./bishop.js";
import { renderNetworkIcon } from "./network.js";
import { renderDiscIcon } from "./discs.js";

@customElement("identicon-component")
export class Identicon extends LitElement {
  @property({ type: String }) pubkey: string = "";
  /** Default matches transaction tables and party columns (`discs`); pass `network` where graph-style is intended. */
  @property({ type: String }) avatarType: string = "discs";
  @property({ type: Object }) avatarFile: File | Blob | null = null;
  @property({ type: Number }) size: number = 20;
  @property({ type: Number }) gridSize: number = 5;
  @property({ type: Number }) scale: number = 20;
  @property({ type: Boolean }) circle: boolean = true;
  @property({ type: Boolean }) static: boolean = false;
  @property({ type: Boolean }) suppressTitle: boolean = false;
  /** What a click copies, which names it in the tooltip: an agent's address, or the ID of a
   * record such as an agreement or a template. */
  @property({ type: String }) copies: "address" | "id" = "address";
  @property({ type: String }) shape: "circle" | "diamond" | "square" = "circle";
  /** Set by a parent that owns the copy itself, as the settings dialog does for the
   * `static` identicon it copies on behalf of. */
  @property({ type: Boolean }) copied: boolean = false;

  private _copy = new CopyController(this);
  private _pressed = false;

  private get copyable(): boolean {
    return !this.static && !!this.pubkey;
  }

  private handlePress() {
    this._pressed = this.copyable;
  }

  /** `sl-select` picks an option on mouseup rather than on click, so a click that copies
   * stops its release as well. A release ending a drag that began elsewhere passes on. */
  private handleRelease(e: MouseEvent) {
    if (this._pressed) e.stopPropagation();
    this._pressed = false;
  }

  private handleLeave() {
    this._pressed = false;
  }

  private async handleClick(e: MouseEvent) {
    if (!this.copyable) return;
    e.preventDefault();
    e.stopPropagation();
    await this._copy.copy(
      this.pubkey,
      this.copies === "id" ? { context: "record id" } : { context: "agent key" }
    );
  }

  static override styles = css`
    :host {
      display: inline-block;
      position: relative;
      flex-shrink: 0;
    }
    .identicon-wrapper {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      background: var(--sl-color-success-500);
      box-sizing: border-box;
    }
    .identicon-wrapper.circle {
      border-radius: 50%;
      padding: 1px;
    }
    .identicon-wrapper.diamond {
      clip-path: polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%) !important;
      padding: 0.5px !important;
      border-radius: 0 !important;
      overflow: hidden !important;
    }
    .identicon-wrapper.square {
      border-radius: 0 !important;
      padding: 1px !important;
      overflow: hidden !important;
    }

    img,
    canvas {
      object-fit: cover;
      display: block;
      box-sizing: border-box;
      width: 100%;
      height: 100%;
    }
    .circle img,
    .circle canvas {
      border-radius: 50% !important;
    }
    .diamond img,
    .diamond canvas {
      clip-path: polygon(
        50% 0.5px,
        calc(100% - 0.5px) 50%,
        50% calc(100% - 0.5px),
        0.5px 50%
      ) !important;
      border-radius: 0 !important;
    }
    .square img,
    .square canvas {
      border-radius: 0 !important;
    }
    .identicon-wrapper.copyable {
      cursor: pointer;
    }
    /* Inside the identicon's own box: its wrapper and the frames hosts put around it clip
       to that box. */
    .checkmark {
      position: absolute;
      top: 1px;
      right: 1px;
      display: flex;
      align-items: center;
      justify-content: center;
      pointer-events: none;
      background: var(--sl-color-success-500);
      border-radius: 50%;
      color: white;
      z-index: 2;
      box-shadow: 0 0 0 1px var(--sl-color-neutral-0);
    }
  `;

  private titleText(): string {
    if (!this.copyable || this.suppressTitle) return "";
    if (this._copy.copied) return getCopy("copied");
    return getCopy(this.copies === "id" ? "copy-id" : "copy-address");
  }

  override render() {
    return html`
      <div
        class="identicon-wrapper ${this.shape} ${this.copyable ? "copyable" : ""}"
        style="width: ${this.size}px; height: ${this.size}px;"
        title=${this.titleText()}
        @click=${this.handleClick}
        @mousedown=${this.handlePress}
        @mouseup=${this.handleRelease}
        @mouseleave=${this.handleLeave}
      >
        ${this.avatarType === "upload" && this.avatarFile
          ? html`<img src="${URL.createObjectURL(this.avatarFile)}" />`
          : html`<canvas width="${this.size}" height="${this.size}"></canvas>`}
      </div>
      ${this.copied || this._copy.copied
        ? html`<div
            class="checkmark"
            style="width: ${Math.max(14, this.size * 0.18)}px; height: ${Math.max(
              14,
              this.size * 0.18
            )}px;"
          >
            <sl-icon
              library="material"
              name="check"
              style="font-size: ${Math.max(10, this.size * 0.12)}px;"
            ></sl-icon>
          </div>`
        : null}
    `;
  }

  override updated() {
    const canvas = this.shadowRoot?.querySelector("canvas");
    if (canvas && this.pubkey) {
      const ctx = canvas.getContext("2d");
      ctx?.clearRect(0, 0, canvas.width, canvas.height);

      if (this.avatarType === "network") {
        renderNetworkIcon(
          {
            seed: this.pubkey,
            size: this.size,
            gridSize: this.gridSize,
          },
          canvas
        );
      } else if (this.avatarType === "discs") {
        renderDiscIcon(
          {
            seed: this.pubkey,
            size: this.size,
            gridSize: this.gridSize,
          },
          canvas
        );
      } else if (this.avatarType === "bishop") {
        renderBishopIcon(
          {
            seed: this.pubkey,
            size: this.size,
            gridSize: this.gridSize,
          },
          canvas
        );
      }
    }
  }
}
