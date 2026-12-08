import { LitElement, css, html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { customStyles } from "../../styles/custom-css";
import type { UnitDetail } from "../../types/lane";
import { getUnytTypeName } from "../../types/lane";
import { getCopy } from "../../copy/copy";
import { getUnitTypeCopy } from "../../copy/unit-types";

/**
 * Black or white, whichever has the higher WCAG contrast on `background`. The better of the
 * two never falls under 4.58:1. A color that is not hex keeps the card's default text color.
 */
function textColorOn(background: string): string | null {
  const hex = background.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i)?.[1];
  if (!hex) return null;
  const rgb = hex.length === 3 ? [...hex].map(c => c + c).join("") : hex.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map(i => {
    const channel = parseInt(rgb.slice(i, i + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  return 1.05 / (luminance + 0.05) >= (luminance + 0.05) / 0.05 ? "#ffffff" : "#000000";
}

@customElement("service-unit-card")
export class ServiceUnitCard extends LitElement {
  @property({ type: Object }) unit!: UnitDetail;
  @property({ type: Boolean }) showUnitType: boolean = true;

  private isDefaultUnit(unit: UnitDetail): boolean {
    return unit.unit_symbol === "Z" && !unit.unit_name && !unit.unit_description;
  }

  private getTypeName(): string {
    if (!this.unit?.unit_type) return "MonetaryUnit";
    try {
      return getUnytTypeName(this.unit.unit_type);
    } catch (e) {
      return Object.keys(this.unit.unit_type)[0] || "MonetaryUnit";
    }
  }

  override render() {
    if (!this.unit) return html``;

    const backgroundColor = this.unit.unit_color || (this.unit.index === 0 ? "#02b4b3" : "#084fa2");
    const textColor = textColorOn(backgroundColor);
    const isDefault = this.isDefaultUnit(this.unit);

    return html`
      <div
        class="service-unit-card ${isDefault ? "default-unit" : ""}"
        style="background: ${backgroundColor};${textColor ? ` color: ${textColor};` : ""}"
      >
        <div class="unit-card-stack">
          ${this.showUnitType
            ? html` <div class="unit-type-badge">${getUnitTypeCopy(this.getTypeName())}</div> `
            : ""}
          <div class="unit-label">${this.unit.unit_symbol}</div>
          <div class="unit-name">${this.unit.unit_name || getCopy("system-unit")}</div>
          ${isDefault ? html`<span class="default-badge">${getCopy("default")}</span>` : ""}
        </div>
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    css`
      .service-unit-card {
        width: 120px;
        height: 80px;
        border-radius: 7px;
        color: var(--sl-color-neutral-0);
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        cursor: default;
        position: relative;
        z-index: 1;
        padding: 6px 4px;
        box-sizing: border-box;
      }

      .service-unit-card .unit-card-stack {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 3px;
        width: 100%;
        min-height: 0;
        text-align: center;
      }

      .service-unit-card.default-unit {
        background: #424242;
      }

      .service-unit-card .unit-type-badge {
        position: relative;
        flex-shrink: 0;
        background: var(--sl-color-primary-600);
        padding: 2px 8px;
        border-radius: 4px;
        font-size: 10px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.5px;
        border: 1px solid rgba(255, 255, 255, 0.4);
        color: white;
        box-shadow: 0 2px 4px rgba(0, 0, 0, 0.3);
      }

      .service-unit-card .unit-label {
        font-size: 21px;
        font-weight: 274;
        margin: 0;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        padding: 0 6px;
        box-sizing: border-box;
        text-align: center;
      }

      .service-unit-card .unit-name {
        font-size: 14px;
        font-weight: 274;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        padding: 0 6px;
        box-sizing: border-box;
        text-align: center;
      }

      .default-badge {
        padding: 2px 6px;
        border-radius: 3px;
        font-size: 10px;
        font-weight: 500;
        margin: 0;
        background-color: var(--unyt-primary-badge-bg);
        border: 1px solid var(--sl-color-primary-600);
        color: var(--sl-color-neutral-0);
      }

      @media screen and (max-width: 768px) {
        .service-unit-card {
          width: 100%;
          min-width: 100px;
        }
      }

      @media screen and (max-width: 480px) {
        .service-unit-card {
          width: 100%;
          min-width: 100px;
        }
      }
    `,
    customStyles,
  ];
}
