import { LitElement, css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { LaneDraft } from "../../../../services/db/lane-db";
import { sharedStyles } from "../../../../styles/global-css";
import { customStyles } from "../../../../styles/custom-css";
import { getCopy } from "../../../../copy/copy";

import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/input/input.js";
import "@shoelace-style/shoelace/dist/components/textarea/textarea.js";
import { KeyboardSubmitController } from "../../../../utils/keyboard-submit-controller";
import { isWebAddressValid, WEB_ADDRESS_PATTERN } from "../../../../utils/validation";

interface SlInputElement extends HTMLElement {
  value: string;
}

@customElement("basic-details")
export class BasicDetails extends LitElement {
  @property({ type: Object }) draft!: LaneDraft;
  @state() private urlValidOverride: boolean = false;

  private _keyboard = new KeyboardSubmitController(this, {
    isActive: () => true,
    onSubmit: () => this.handleSubmit(),
  });

  override connectedCallback() {
    super.connectedCallback();

    if (this.draft && !this.draft.webAddress) {
      const updatedDraft = {
        ...this.draft,
        webAddress: "https://",
      };
      this.dispatchEvent(
        new CustomEvent("save-draft", {
          detail: updatedDraft,
        })
      );
    }
  }

  private async handleSubmit(): Promise<void> {
    this.urlValidOverride = false;
    await new Promise(resolve => setTimeout(resolve, 10));
    const form = this.shadowRoot?.getElementById("form") as HTMLFormElement;
    if (form && !form.checkValidity()) {
      form.reportValidity();
      return;
    }
    this.dispatchEvent(new CustomEvent("next-step"));
  }

  private async handleChange(e: CustomEvent, property: keyof LaneDraft): Promise<void> {
    const target = e.target as SlInputElement;

    if (property === "webAddress") {
      this.urlValidOverride = true;
      const cursorPositionStart = (e.target as HTMLInputElement).selectionStart || 0;
      const cursorPositionEnd = (e.target as HTMLInputElement).selectionEnd || cursorPositionStart;
      await new Promise(resolve => setTimeout(resolve, 0));
      const inputElement = this.shadowRoot?.getElementById("web-address") as HTMLInputElement;
      inputElement.focus();
      inputElement.setSelectionRange(cursorPositionStart, cursorPositionEnd);
    }

    const updatedDraft = {
      ...this.draft,
      [property]: target.value,
    };

    this.dispatchEvent(
      new CustomEvent("save-draft", {
        detail: updatedDraft,
      })
    );
  }

  private handleColorChange(e: CustomEvent): void {
    const color = (e.target as any)?.getFormattedValue();

    const updatedDraft = {
      ...this.draft,
      themeColor: color,
    };

    this.dispatchEvent(
      new CustomEvent("save-draft", {
        detail: updatedDraft,
      })
    );
  }

  private _isWebAddressInvalid(): boolean {
    return !isWebAddressValid(this.draft?.webAddress);
  }

  private handleUrlInvalid(e: Event): void {
    const input = e.target as any;
    if (input.validity.valid === false) {
      this.urlValidOverride = false;
      input.setCustomValidity(getCopy("please-enter-valid-address"));
    } else {
      this.urlValidOverride = false;
      input.setCustomValidity("");
    }
  }

  override render() {
    return html`
      <div class="basic-details step-content">
        <form id="form">
          <div class="section">
            <div class="section-header">
              <h3>${getCopy("basic-properties")}</h3>
            </div>
            <div class="form-section">
              <div class="outer-form-group">
                <div class="form-group required-field">
                  <label for="name">${getCopy("name")}</label>
                  <sl-input
                    id="name"
                    placeholder="${getCopy("enter-servicenetwork-name")}"
                    .value=${this.draft.name}
                    @sl-input=${(e: CustomEvent) => this.handleChange(e, "name")}
                    required
                  ></sl-input>
                </div>
                <div class="form-group required-field">
                  <label for="short-code">${getCopy("short-code")}</label>
                  <sl-input
                    id="short-code"
                    placeholder="${getCopy("enter-short-code")}"
                    .value=${this.draft.shortCode}
                    @sl-input=${(e: CustomEvent) => this.handleChange(e, "shortCode")}
                    required
                  ></sl-input>
                </div>
                <div class="form-group">
                  <label for="theme-color">${getCopy("theme-color-required")}</label>
                  <div class="color-picker-container">
                    <sl-color-picker
                      id="theme-color"
                      value=${this.draft.themeColor || "#084fa2"}
                      @sl-change=${this.handleColorChange}
                      hoist
                      required
                      size="medium"
                      format="hex"
                    ></sl-color-picker>
                  </div>
                </div>
              </div>
              <div class="form-group full-width required-field">
                <label for="description">${getCopy("description")}</label>
                <sl-textarea
                  id="description"
                  placeholder="${getCopy("enter-description-servicenetwork")}"
                  .value=${this.draft.description}
                  @sl-input=${(e: CustomEvent) => this.handleChange(e, "description")}
                  rows="3"
                  required
                ></sl-textarea>
              </div>

              <div class="form-group required-field" id="web-address-outer">
                <label for="web-address">${getCopy("project-web-address")}</label>
                ${this.urlValidOverride
                  ? html`
                      <input
                        id="web-address"
                        pattern=""
                        required
                        placeholder="https://example.com"
                        .value=${this.draft.webAddress}
                        @input=${(e: Event) =>
                          this.handleChange(e as unknown as CustomEvent, "webAddress")}
                        @invalid=${this.handleUrlInvalid}
                      />
                    `
                  : html`
                      <input
                        id="web-address"
                        pattern=${WEB_ADDRESS_PATTERN.source}
                        required
                        placeholder="https://example.com"
                        .value=${this.draft.webAddress}
                        @input=${(e: Event) =>
                          this.handleChange(e as unknown as CustomEvent, "webAddress")}
                        @mouseup=${(e: Event) =>
                          this.handleChange(e as unknown as CustomEvent, "webAddress")}
                        @keyup=${(e: Event) => {
                          const k = (e as KeyboardEvent).key;
                          if (k !== "Enter" && !k.match(/^[a-zA-Z0-9\-._~:/?#[\]@!$&'()*+,;=%]$/)) {
                            this.handleChange(e as unknown as CustomEvent, "webAddress");
                          }
                        }}
                        @invalid=${this.handleUrlInvalid}
                      />
                    `}
                ${this._isWebAddressInvalid()
                  ? html`
                      <div class="web-address-error">${getCopy("please-enter-valid-address")}</div>
                    `
                  : ""}
              </div>
            </div>
          </div>
        </form>
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    css`
      .basic-details {
        display: flex;
        flex-direction: column;
        gap: 1.5rem;
      }

      .basic-details.step-content {
        flex: 1;
        min-height: 100%;
      }

      .section {
        border-radius: var(--sl-border-radius-medium);
        padding: 1.25rem;
        margin: 1rem 0;
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }

      .section-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 1rem;
        border-bottom: 1px solid var(--sl-color-neutral-600);
        padding-bottom: 0.75rem;
        margin-bottom: 0.25rem;
      }

      .section-header h3 {
        margin: 0;
        font-size: 16px;
        font-weight: 500;
        color: var(--sl-color-neutral-200);
      }

      .form-section {
        display: flex;
        flex-direction: column;
        gap: 1.25rem;
      }

      .outer-form-group {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
        gap: 1.5rem;
      }

      .form-group {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }

      label {
        font-size: 14px;
        font-weight: 500;
        color: var(--sl-color-neutral-200);
      }

      .required-field label::after {
        content: " *";
        color: var(--sl-color-danger-500);
      }

      sl-input,
      sl-textarea {
        --sl-input-background-color: var(--sl-color-neutral-900);
        --sl-input-background-color-hover: var(--sl-color-neutral-900);
        --sl-input-background-color-focus: var(--sl-color-neutral-900);
        --sl-input-border-color: var(--sl-color-neutral-500);
        --sl-input-border-color-hover: var(--sl-color-neutral-400);
        --sl-input-border-color-focus: var(--sl-color-neutral-300);
        --sl-input-color: var(--sl-color-neutral-0);
        --sl-input-placeholder-color: var(--sl-color-neutral-400);
        --sl-input-focus-ring-color: rgba(8, 79, 162, 0.35);
      }

      sl-input::part(base),
      sl-input::part(input),
      sl-textarea::part(base),
      sl-textarea::part(textarea) {
        background-color: var(--sl-color-neutral-900);
        color: var(--sl-color-neutral-0);
        border-color: var(--sl-color-neutral-500);
      }

      sl-input::part(input)::placeholder,
      sl-textarea::part(textarea)::placeholder {
        color: var(--sl-color-neutral-400);
      }

      sl-color-picker::part(trigger)::before {
        box-shadow: inset 0 0 0 1px var(--sl-color-neutral-500);
      }

      .color-picker-container {
        display: flex;
        align-items: center;
      }

      #web-address {
        width: 100%;
        padding: 10px;
        font-size: 16px;
        border-radius: var(--sl-border-radius-medium);
        border: 1px solid var(--sl-color-neutral-500);
        outline: none;
        box-sizing: border-box;
        background-color: var(--sl-color-neutral-900);
        color: var(--sl-color-neutral-0);
      }

      #web-address::placeholder {
        color: var(--sl-color-neutral-400);
      }

      .web-address-error {
        font-size: 0.875rem;
        color: var(--sl-color-danger-400);
        margin-top: 0.375rem;
        font-weight: 500;
      }
    `,
    customStyles,
  ];
}
