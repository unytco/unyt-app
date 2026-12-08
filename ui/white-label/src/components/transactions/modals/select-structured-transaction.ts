import { AppClient } from "@holochain/client";
import { Task } from "@lit/task";
import { css, html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { connectionService, laneService } from "../../../services";
import { codeTemplateService } from "../../../services/components/code-template-service";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import { isCompatibleRunOnceSchema } from "../../../utils/validation";

@customElement("select-structured-transaction")
export class SelectStructuredTransaction extends LitElement {
  /** Bound by the parent and read nowhere here: the binding is what updates this element when
   *  a connection arrives, which is when the load task re-samples its args. */
  @property({ type: Object }) client!: AppClient;
  @property({ type: Boolean }) isOpen: boolean = false;
  @state() private lanes: any[] = [];
  @state() private sortedTemplates: any = {
    public: [],
    private: [],
    system: [],
  };
  @state() private filterChars: string = "";

  private _loadTask = new Task(this, {
    // Keyed on the agent, not the client object: a reconnect replaces that object, and
    // reloading rebuilds the list under an open picker.
    args: () => [this.isOpen, connectionService.myPubKeyB64] as const,
    task: async ([isOpen]) => {
      if (!isOpen) return;

      const allTemplatesWithVersions = await codeTemplateService.getAllCodeTemplates();
      const allTemplates = allTemplatesWithVersions.map((t: any[]) => t[t.length - 1]);
      this.lanes = await laneService.getAllLanes();

      let newSortedTemplates: { [key: string]: any[] } = {
        public: [],
        private: [],
        system: [],
      };

      this.lanes.forEach((network: any) => {
        console.debug("Network:", network);
        newSortedTemplates[network.basic_properties.abbreviation] = [];
      });

      allTemplates.forEach((template: any) => {
        if (
          !template.tags.some((tag: any) => Object.values(tag).includes("--structured-transaction"))
        ) {
          return; // Skip templates that are not structured transactions
        }

        if (template.title.startsWith("__private_")) {
          newSortedTemplates["private"]!.push(template);
        } else if (template.title.startsWith("__system_")) {
          newSortedTemplates["system"]!.push(template);
        } else if (template.title.startsWith("_lane_")) {
          const networkId = template.title.split("_lane_")[1].split("_")[0];
          if (newSortedTemplates[networkId]) {
            newSortedTemplates[networkId].push(template);
          }
        } else {
          newSortedTemplates["public"]!.push(template);
        }
      });

      this.sortedTemplates = newSortedTemplates;
      console.debug("All templates loaded:", this.sortedTemplates, allTemplates);
    },
    autoRun: true,
  });

  private _handleDialogOpen() {
    // Dialog opened
    console.log("Dialog opened from select-structured-transaction");
  }

  private _handleDialogClose() {
    console.log("Dialog closed from transfer-credits");
    // Dialog closed
    this.dispatchEvent(new CustomEvent("close-dialog", { bubbles: true, composed: true }));
  }

  private _selectTemplate(template: any) {
    const isValid = isCompatibleRunOnceSchema(template.runtime_input_signature);
    if (!isValid.valid) {
      console.error("Selected template is not compatible with run-once schema:", isValid.errors);
      alert(
        "Selected template is not compatible with run-once schema: " + isValid?.errors?.[0]?.message
      );
      return;
    }
    console.log("Selected template:", template);
    this.dispatchEvent(
      new CustomEvent("template-selected", { bubbles: true, composed: true, detail: template })
    );
  }

  static override styles = [
    sharedStyles,
    css`
      sl-dialog {
        border-radius: var(--sl-border-radius-large);
      }

      sl-dialog::part(panel) {
        min-width: 700px;
        margin-top: 120px;
        margin-bottom: 100px;
      }

      @media (max-width: 768px) {
        sl-dialog::part(panel) {
          min-width: unset;
          width: 100vw;
          max-width: 100vw;
          margin-top: 0;
          margin-bottom: 0;
        }
      }

      sl-dialog::part(header) {
        border-radius: var(--sl-border-radius-large) var(--sl-border-radius-large) 0 0;
        border-bottom: none;
      }
      sl-dialog::part(footer) {
        border-radius: 0 0 var(--sl-border-radius-large) var(--sl-border-radius-large);
      }
      p {
        font-size: 16px;
        font-weight: 276;
        font-style: italic;
        color: var(--sl-color-neutral-900);
      }
      h1 {
        font-weight: 400;
        font-size: 20px;
        color: var(--sl-color-neutral-900);
      }
      .dialog-content {
        display: flex;
        flex-direction: column;
        gap: 24px;
      }

      ul {
        display: flex;
        flex-direction: column;
        gap: 8px;
        list-style: none;
        padding: 0;
        margin: 0;
      }

      li {
        display: flex;
        justify-content: space-between;
        align-items: center;
        color: var(--sl-color-neutral-500);
      }

      .agreement-title {
        color: var(--sl-color-neutral-900);
      }

      #filterInput {
        width: 400px;
      }

      #filterInput::part(suffix) {
        cursor: pointer;
      }

      sl-button[variant="neutral"]::part(base) {
        background-color: var(--sl-color-neutral-0);
      }

      sl-button[variant="neutral"]::part(base):hover {
        background-color: var(--sl-color-neutral-100);
      }

      .dialog-footer {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
    `,
    customStyles,
  ];

  override render() {
    return html`
      <sl-dialog
        ?open=${this.isOpen}
        @sl-show=${this._handleDialogOpen}
        @sl-hide=${this._handleDialogClose}
        label="Select Structured Transaction"
      >
        <div class="dialog-content">
          <div>
            ${Object.keys(this.sortedTemplates).map(
              key => html`
                <ul>
                  <h1>${key.charAt(0).toUpperCase() + key.slice(1)}</h1>

                  ${this.sortedTemplates[key].length > 0
                    ? this.sortedTemplates[key].map(
                        (template: any) => html`
                          ${template.title.includes(this.filterChars)
                            ? html`
                                <li>
                                  <div>
                                    <span class="agreement-title">${template.title}</span>
                                    •
                                    <span>v${template.version}</span>
                                    •
                                    <span class="date"
                                      ><date-display
                                        .timestamp=${template.published_at}
                                      ></date-display
                                    ></span>
                                  </div>
                                  <sl-button
                                    size="small"
                                    variant="primary"
                                    @click=${() => this._selectTemplate(template)}
                                  >
                                    <sl-icon
                                      slot="prefix"
                                      name="arrow_forward"
                                      library="material"
                                    ></sl-icon>
                                    Select
                                  </sl-button>
                                </li>
                              `
                            : ""}
                        `
                      )
                    : html`<sl-tree-item>No ${key} templates available</sl-tree-item>`}
                </ul>
              `
            )}
          </div>
        </div>
        <div class="dialog-footer" slot="footer">
          <!-- filter input -->
          <sl-input
            id="filterInput"
            type="text"
            placeholder="Search templates..."
            size="large"
            pill
            @input=${(e: CustomEvent) => {
              this.filterChars = (e.target as HTMLInputElement).value;
            }}
          >
            <sl-icon slot="prefix" name="search" library="material"></sl-icon>
            <sl-icon
              slot="suffix"
              name="close"
              library="material"
              @click=${() => {
                this.filterChars = "";
                (this.shadowRoot?.getElementById("filterInput") as HTMLInputElement).value = "";
              }}
            ></sl-icon>
          </sl-input>
        </div>
      </sl-dialog>
    `;
  }
}
