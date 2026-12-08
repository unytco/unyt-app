import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";
import { IS_CIRCULO_RELEASE } from "../../utils/conts";
import { runtimeComponentStyles } from "../../styles/runtime-boot.styles";
import { getCopy } from "../../copy/copy";

@customElement("boot-logo-ring")
export class BootLogoRing extends LitElement {
  @property({ type: Boolean }) dimmed = false;
  @property({ type: Boolean }) stationary = false;

  static override styles = [
    runtimeComponentStyles,
    css`
      :host {
        display: flex;
        justify-content: center;
        align-items: center;
        width: 100%;
      }

      .glow-ring.stationary {
        animation: none;
      }
    `,
  ];

  override render() {
    return html`
      <div class="loading-container ${this.dimmed ? "dimmed" : ""}">
        <div class="glow-ring ${this.stationary ? "stationary" : ""}"></div>
        <div class="logo">
          ${IS_CIRCULO_RELEASE()
            ? html`<img
                src="/assets/icons/unyt/circulo-logo.svg"
                alt=${getCopy("circulo-logo-alt")}
              />`
            : html`<img src="/assets/icons/unyt/logo.svg" alt=${getCopy("unyt-logo-alt")} />`}
        </div>
      </div>
    `;
  }
}
