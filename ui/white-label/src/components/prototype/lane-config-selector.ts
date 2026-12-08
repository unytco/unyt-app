import "@shoelace-style/shoelace/dist/components/select/select.js";
import "@shoelace-style/shoelace/dist/components/option/option.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import { LitElement, css, html } from "lit";
import { customElement, state, property } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import {
  getAvailableConfigs,
  getSelectedConfigId,
  setSelectedConfig,
} from "../../utils/lane_config_loader";
import type { LaneConfigMetadata } from "../../types/lane";

@customElement("lane-config-selector")
export class LaneConfigSelector extends LitElement {
  @state() private availableConfigs: LaneConfigMetadata[] = [];
  @state() private selectedConfigId: string = "";

  @property({ type: Function }) onConfigSelected?: (configId: string) => void;

  constructor() {
    super();
    // Bind the handler to ensure correct 'this' context
    this.handleConfigChange = this.handleConfigChange.bind(this);
  }

  override connectedCallback() {
    super.connectedCallback();
    this.loadConfigs();
  }

  private loadConfigs() {
    this.availableConfigs = getAvailableConfigs();
    const currentConfigId = getSelectedConfigId();
    if (currentConfigId) {
      this.selectedConfigId = currentConfigId;
      if (this.onConfigSelected) {
        this.onConfigSelected(currentConfigId);
      }
    } else if (this.availableConfigs.length > 0 && this.availableConfigs[0]) {
      // Default to first config if nothing selected
      this.selectedConfigId = this.availableConfigs[0].id;
      setSelectedConfig(this.availableConfigs[0].id);
      if (this.onConfigSelected) {
        this.onConfigSelected(this.availableConfigs[0].id);
      }
    }
  }

  private handleConfigChange(e: CustomEvent) {
    // Get value from the select element itself, not from event detail
    const selectElement = e.target as any;
    const configId = selectElement.value;

    if (!configId) {
      console.warn("No configId from select element");
      return;
    }

    this.selectedConfigId = configId;
    const config = setSelectedConfig(configId);

    // Call callback if provided
    if (this.onConfigSelected) {
      this.onConfigSelected(configId);
    }
  }

  override render() {
    return html`
      <sl-select
        id="config-select"
        .value=${this.selectedConfigId}
        placeholder="Choose a lane configuration"
        @sl-change=${(e: CustomEvent) => {
          this.handleConfigChange(e);
        }}
        hoist
      >
        <sl-icon library="material" name="arrow_drop_down" slot="expand-icon"></sl-icon>
        ${this.availableConfigs.map(
          config => html` <sl-option value=${config.id}> ${config.displayName} </sl-option> `
        )}
      </sl-select>
    `;
  }

  static override styles = [
    sharedStyles,
    css`
      :host {
        display: block;
      }

      sl-select::part(expand-icon) {
        color: var(--sl-color-neutral-900) !important;
        opacity: 1 !important;
        font-size: 24px;
      }

      sl-select::part(combobox) {
        background-color: var(--sl-color-neutral-0) !important;
      }
    `,
  ];
}

declare global {
  interface HTMLElementTagNameMap {
    "lane-config-selector": LaneConfigSelector;
  }
}
