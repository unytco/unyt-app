import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";
import { getCopy } from "../../../copy/copy";

@customElement("validation-receipts-icon")
export class ValidationReceiptsIcon extends LitElement {
  @property({ type: Number })
  validationReceipts = 0;

  @property({ type: Number })
  size = 40;

  override updated() {
    this.style.setProperty("--size", `${this.size}px`);
    const degrees = Math.min(360, (this.validationReceipts / 5) * 360);
    this.style.setProperty("--percentage", `${degrees}deg`);
    this.style.setProperty("--percentage-end", `${360 - degrees}deg`);
  }

  static override styles = css`
    :host {
      display: inline-block;
    }

    .circle {
      width: var(--size);
      height: var(--size);
      border-radius: 50%;
      background: conic-gradient(
        var(--sl-color-primary-800) 0deg,
        var(--sl-color-primary-800) var(--percentage),
        var(--sl-color-neutral-300) var(--percentage),
        var(--sl-color-neutral-300) var(--percentage-end)
      );
    }

    .dht-icon {
      width: 150%;
      height: 150%;
      color: white;
      position: relative;
      top: -25%;
      left: -25%;
    }

    .dht-sl-icon {
      width: 100%;
      height: 100%;
      color: white;
      position: relative;
      top: 0%;
      left: 0%;
    }
  `;

  override render() {
    return html`
      <sl-tooltip
        content="${getCopy("validation-receipts-number")}: ${this.validationReceipts}"
        @sl-hide=${(e: any) => {
          e.stopPropagation();
        }}
        hoist
      >
        <!-- circle -->
        <div class="circle">
          <sl-icon name="hexagon-nodes" library="unyt" class="dht-sl-icon"></sl-icon>
          <!-- <img src="assets/icons/unyt/holochain-logo-wh.png" class="dht-icon"/> -->
          <!-- <sl-icon name="graph_5" library="material" class="dht-sl-icon"></sl-icon> -->
          <!-- <sl-icon name="graph_6" library="material" class="dht-sl-icon"></sl-icon> -->
          <!-- <sl-icon name="hub" library="material" class="dht-sl-icon"></sl-icon> -->
        </div>
      </sl-tooltip>
    `;
  }
}
