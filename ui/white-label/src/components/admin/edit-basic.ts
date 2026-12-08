import { LitElement, css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { customStyles } from "../../styles/custom-css";
import { getCopy } from "../../copy/copy";
import { adminEditModalStyles } from "./admin-edit-modal.styles";

@customElement("edit-basic")
export class EditBasic extends LitElement {
  @property({ type: Boolean }) isOpen = false;
  @state() draft = {
    name: "",
    abbreviation: "",
    url: "",
    theme: "",
    description: "",
  };
  @state() newDraft = {
    name: "",
    abbreviation: "",
    url: "",
    theme: "",
    description: "",
  };

  _handleInput(e: Event) {
    const target = e.target as HTMLInputElement;
    this.newDraft = { ...this.newDraft, [target.name]: target.value };
  }

  async _handleDialogOpen() {
    this.style.setProperty("--sl-panel-background-color", "var(--sl-color-neutral-700)");
    this.newDraft = { ...this.draft }; // Reset newDraft to the current draft
  }

  async _handleDialogClose() {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  override render() {
    return html`
      <sl-dialog
        class="admin-edit-modal"
        ?open="${this.isOpen}"
        @sl-show="${this._handleDialogOpen}"
        @sl-hide="${this._handleDialogClose}"
        label="${getCopy("edit-basic-info")}"
      >
        <div class="dialog-content">
          <sl-input
            label="${getCopy("name")}"
            name="name"
            value="${this.newDraft.name}"
            @input="${this._handleInput}"
            required
            clearable
          ></sl-input>
          <sl-input
            label="${getCopy("abbreviation")}"
            name="abbreviation"
            value="${this.newDraft.abbreviation}"
            @input="${this._handleInput}"
            clearable
          ></sl-input>
          <sl-input
            label="${getCopy("url")}"
            name="url"
            value="${this.newDraft.url}"
            @input="${this._handleInput}"
            clearable
          ></sl-input>
          <!-- <sl-input
                        label="Theme"
                        name="theme"
                        value="${this.newDraft.theme}"
                        @input="${this._handleInput}"
                        clearable
                    ></sl-input> -->
          <div class="form-group">
            <label for="theme-color">${getCopy("theme-color")}</label>
            <div class="color-picker-container">
              <sl-color-picker
                id="theme-color"
                value=${this.newDraft.theme || "#084fa2"}
                @sl-change=${(e: CustomEvent) => {
                  this.newDraft = {
                    ...this.newDraft,
                    theme: (e.target as any)?.getFormattedValue(),
                  };
                }}
                @sl-hide=${(e: FocusEvent) => {
                  e.stopPropagation();
                }}
                hoist
                size="large"
                format="hex"
              ></sl-color-picker>
            </div>
          </div>

          <sl-textarea
            label="${getCopy("description")}"
            name="description"
            value="${this.newDraft.description}"
            @input="${this._handleInput}"
            resize="auto"
            clearable
          ></sl-textarea>
          <div class="row-right">
            <sl-button variant="neutral" @click="${this._handleDialogClose}"
              >${getCopy("cancel")}</sl-button
            >
            <sl-button
              variant="primary"
              @click="${() => {
                // validate name is not empty
                if (
                  this.newDraft.name.trim() === "" ||
                  this.newDraft.name == null ||
                  this.newDraft.name === undefined
                ) {
                  //@ts-ignore
                  const input = this.renderRoot.querySelector('sl-input[name="name"]') as any;
                  input.setCustomValidity(getCopy("name-required"));
                  input.reportValidity();
                  return;
                }
                this.dispatchEvent(
                  new CustomEvent("save", { detail: this.newDraft, bubbles: true, composed: true })
                );
              }}"
              >${getCopy("save")}</sl-button
            >
          </div>
        </div>
      </sl-dialog>
    `;
  }

  static override styles = [
    sharedStyles,
    adminEditModalStyles,
    css`
      .dialog-content {
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }
      sl-color-picker::part(trigger)::before {
        box-shadow: inset 0 0 0 1px var(--sl-color-neutral-400);
      }
      .row-right {
        gap: 1rem;
      }
      label {
        color: var(--sl-color-neutral-0);
        font-weight: 600;
        margin-bottom: 0.5rem;
        display: block;
      }
    `,
    customStyles,
  ];
}
