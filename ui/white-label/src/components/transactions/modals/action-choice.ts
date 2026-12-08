import { Task } from "@lit/task";
import { LitElement, css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { recentAgreementsDB } from "../../../services/db/recent-agreements-db";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";

@customElement("action-choice")
export class ActionChoice extends LitElement {
  @property({ type: String }) actionType = "";
  @state() private _showPanel = false;
  @state() private recentAgreements: any[] = [];

  override connectedCallback() {
    super.connectedCallback();
    document.addEventListener("click", this._handleDocumentClick);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("click", this._handleDocumentClick);
  }

  private _recentAgreementsTask = new Task(this, {
    args: () => [this._showPanel] as const,
    task: async ([showPanel]) => {
      if (!showPanel) return;
      this.recentAgreements = await recentAgreementsDB.getRecentAgreements(10);
      console.debug("Recent Agreements:", this.recentAgreements);
    },
    autoRun: true,
  });

  _handleDocumentClick = (_event: Event) => {
    this._showPanel = false;
  };

  _handleContainerClick(event: Event) {
    // event.stopPropagation();
    const targetType =
      (event.target as any).firstElementChild.name == "box-arrow-in-left" ? "request" : "send";
    if (targetType == this.actionType) {
      const visibility = this._showPanel;
      new Promise(resolve => {
        setTimeout(() => {
          this._showPanel = visibility;
          resolve(true);
        }, 10);
      });
    }
  }

  _handlePanelClick(event: Event) {
    // Prevent document click handler from closing the dropdown when clicking inside panel
    event.stopPropagation();
  }

  _toggleDropdown() {
    this._showPanel = !this._showPanel;
  }

  _handleOptionSelect(optionType: string, data?: Object) {
    this.dispatchEvent(
      new CustomEvent("action-selected", {
        detail: {
          actionType: this.actionType,
          optionType: optionType,
          data: data,
        },
      })
    );
    this._showPanel = false;
  }

  static override styles = [
    sharedStyles,
    css`
      .action-container {
        position: relative;
        display: inline-block;
      }

      .dropdown-panel {
        position: absolute;
        top: 100%;
        right: 0;
        z-index: 1000;
        min-width: 300px;
        margin-top: 4px;
      }

      sl-menu-item {
        cursor: pointer;
      }

      .section-title {
      }

      sl-divider {
        --color: var(--sl-panel-border-color);
      }

      sl-menu-item::part(label) {
        font-size: 14px;
        font-weight: 400;
        color: var(--sl-color-neutral-700);
      }
    `,
    customStyles,
  ];

  override render() {
    return html`
      <div class="action-container" @click=${this._handleContainerClick}>
        <sl-button variant="primary" @click=${this._toggleDropdown}>
          <sl-icon
            slot="prefix"
            library="material"
            name=${this.actionType == "request" ? "box-arrow-in-left" : "box-arrow-right"}
          ></sl-icon>
          ${this.actionType === "request" ? "Request Units" : "Send Units"}
        </sl-button>

        ${this._showPanel
          ? html`
              <div class="dropdown-panel" @click=${this._handlePanelClick}>
                <sl-menu>
                  <sl-menu-label class="section-title"> Simple Transaction </sl-menu-label>
                  <sl-menu-item @click=${() => this._handleOptionSelect(this.actionType)}>
                    <sl-icon
                      slot="prefix"
                      library="material"
                      name=${this.actionType == "request" ? "box-arrow-in-left" : "box-arrow-right"}
                    ></sl-icon>
                    ${this.actionType === "request" ? "Request" : "Send"} units
                  </sl-menu-item>
                  <sl-divider></sl-divider>
                  <sl-menu-label class="section-title"> Structured Transactions </sl-menu-label>
                  ${this.recentAgreements.map(
                    agreement => html`
                      <sl-menu-item
                        @click=${() => this._handleOptionSelect("select", agreement.codeTemplate)}
                      >
                        <sl-icon slot="prefix" library="material" name="history"></sl-icon>
                        ${agreement.codeTemplate?.title}
                      </sl-menu-item>
                    `
                  )}
                  <sl-menu-item @click=${() => this._handleOptionSelect("browse")}>
                    <sl-icon slot="prefix" library="material" name="search"></sl-icon>
                    Browse All
                  </sl-menu-item>
                </sl-menu>
              </div>
            `
          : ""}
      </div>
    `;
  }
}
