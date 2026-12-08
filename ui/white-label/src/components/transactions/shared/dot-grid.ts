import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";
import { UnitDetail } from "../../../types/lane";

@customElement("dot-grid")
export class DotGrid extends LitElement {
  @property({ type: Array }) dots: UnitDetail[] = [];

  static override styles = css`
    .grid {
      display: grid;
      grid-template-columns: repeat(3, 2px);
      grid-template-rows: repeat(3, 2px);
      gap: 2px;
      width: max-content;
    }
    .dot {
      width: 3px;
      height: 3px;
      border-radius: 50%;
      background: #ccc;
      opacity: 0;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .dot.visible {
      opacity: 1;
    }
  `;

  // 1-based positions in the 3x3 grid
  private static dotPositions: number[][] = [
    [], // 0 dots
    [4], // 1 dot (center, index 4)
    [0, 8], // 2 dots (top-left, bottom-right)
    [0, 4, 8], // 3 dots
    [0, 2, 6, 8], // 4 dots (corners)
    [0, 2, 4, 6, 8], // 5 dots (corners + center)
    [0, 2, 3, 5, 6, 8], // 6 dots
    [0, 2, 3, 4, 5, 6, 8], // 7 dots
    [0, 1, 2, 3, 5, 6, 7, 8], // 8 dots
    [0, 1, 2, 3, 4, 5, 6, 7, 8], // 9 dots
  ];

  private getVisibleIndices(count: number): number[] {
    return DotGrid.dotPositions[count] || [];
  }

  override render() {
    const visibleIndices = this.getVisibleIndices(this.dots.length);
    // Fill up to 9 dots, assign color if visible, else faded
    return html`
      <div class="grid">
        ${Array.from({ length: 9 }).map((_, i) => {
          const visibleIdx = visibleIndices.indexOf(i);
          const isVisible = visibleIdx !== -1;
          const color = isVisible ? this.dots[visibleIdx]?.unit_color || "#71717A" : "#ccc";
          return html`
            <div
              class="dot ${isVisible ? "visible" : ""}"
              style="background: ${color};"
              title=${isVisible ? this.dots[visibleIdx]?.unit_name : ""}
            ></div>
          `;
        })}
      </div>
    `;
  }
}
