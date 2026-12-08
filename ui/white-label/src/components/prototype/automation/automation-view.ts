import { LitElement, css, html } from "lit";
import { customElement } from "lit/decorators.js";
import { sharedStyles } from "../../../styles/global-css";
import { prototypeSubtabSectionStyles } from "../../../styles/prototype-subtab-section-styles";
import "./hf2infra-bridge-card";
import "./bridge-setup-card";

@customElement("automation-view")
export class AutomationView extends LitElement {
  static override styles = [
    sharedStyles,
    prototypeSubtabSectionStyles,
    css`
      :host {
        display: block;
      }

      .automation-container {
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-x-large);
        width: 100%;
        max-width: none;
        margin: 0;
      }

      .section {
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-medium);
      }

      /* Match Settings (global-admin) tool cards: multi-column when width allows */
      .automation-holo-cards-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(500px, 1fr));
        gap: var(--sl-spacing-large);
      }

      @media screen and (max-width: 768px) {
        .automation-holo-cards-grid {
          grid-template-columns: 1fr;
        }
      }
    `,
  ];

  private handleHfBridgeSetupComplete(e: CustomEvent) {
    console.log("[AutomationView] HF bridge setup complete:", e.detail);
  }

  private handleHotLaneSetupComplete(e: CustomEvent) {
    console.log("[AutomationView] HOT lane setup complete:", e.detail);
  }

  override render() {
    return html`
      <div class="automation-container">
        <div class="section">
          <h2 class="prototype-section-heading">HoloFuel Network</h2>
          <p class="prototype-section-description">
            Set up the HF bridging agreement on the global definition, then create the Holo Hosting
            lane with HOT blockchain bridging.
          </p>
          <div class="automation-holo-cards-grid">
            <hf2infra-bridge-card
              @hf-bridge-setup-complete=${this.handleHfBridgeSetupComplete}
            ></hf2infra-bridge-card>

            <bridge-setup-card
              @hot-lane-setup-complete=${this.handleHotLaneSetupComplete}
            ></bridge-setup-card>
          </div>
        </div>

        <div class="section">
          <h2 class="prototype-section-heading">Infra Marketplace</h2>
          <p class="prototype-section-description">
            Bridge setup for the Infrastructure Marketplace network. (Coming soon)
          </p>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "automation-view": AutomationView;
  }
}
