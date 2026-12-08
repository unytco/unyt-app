import { LitElement, html } from "lit";
import { customElement, property, state, query } from "lit/decorators.js";
import { RuntimeStatus, RUNTIME_STATUS } from "../../types/runtime";
import { INIT_MESSAGES } from "../../utils/conts";
import { runtimeComponentStyles } from "../../styles/runtime-boot.styles";
import { getCopy } from "../../copy/copy";
import "./boot-logo-ring";

@customElement("lair-password-prompt")
export class LairPasswordPrompt extends LitElement {
  @property({ type: Object }) status!: RuntimeStatus;
  @property({ type: Boolean }) isUnlocking = false;

  @state() private _passwordError = "";
  @state() private _showPasswordInput = false;
  @state() private _isClosing = false;
  @state() private _passwordsMatch: boolean | null = null;

  @query("#lair-password") private _passwordInput?: HTMLInputElement;
  @query("#lair-password-confirm") private _confirmPasswordInput?: HTMLInputElement;

  static override styles = [runtimeComponentStyles];

  override render() {
    const s = this.status;
    if (!s) return html``;

    const isLairPrompt =
      s.status === RUNTIME_STATUS.LAIR_AWAITING_PASSWORD ||
      s.status === RUNTIME_STATUS.LAIR_INVALID_PASSWORD;

    if (!isLairPrompt) return html``;

    return html`
      <div class="modal-backdrop ${this._isClosing ? "closing" : ""}"></div>
      <div class="modal-container ${this._isClosing ? "closing" : ""}">
        <div class="password-prompt">
          <boot-logo-ring ?stationary=${true}></boot-logo-ring>
          <p>${this.getPromptTitle()}</p>

          ${this.renderPromptBody()}
        </div>
      </div>
    `;
  }

  private getPromptTitle() {
    const s = this.status as any;
    if (this.status.status === RUNTIME_STATUS.LAIR_INVALID_PASSWORD) {
      return INIT_MESSAGES.UNLOCK_LAIR_PW_TITLE;
    }
    if (s.data?.is_initial_setup && !this._showPasswordInput) {
      return INIT_MESSAGES.SET_LAIR_PW_TITLE;
    }
    if (s.data?.is_initial_setup) {
      return INIT_MESSAGES.SET_LAIR_PW_SUBTITLE;
    }
    return INIT_MESSAGES.UNLOCK_LAIR_PW_TITLE;
  }

  private renderPromptBody() {
    const s = this.status as any;
    const isInitialSetup =
      s.status === RUNTIME_STATUS.LAIR_AWAITING_PASSWORD && s.data?.is_initial_setup;

    if (isInitialSetup && !this._showPasswordInput) {
      return html`
        <div class="button-group">
          <button
            class="accept-button"
            @click=${() => !this.isUnlocking && (this._showPasswordInput = true)}
            ?disabled=${this.isUnlocking}
          >
            ${INIT_MESSAGES.YES}
          </button>
          <button
            class="decline-button"
            @click=${() => !this.isUnlocking && this.handleUnlock("")}
            ?disabled=${this.isUnlocking}
          >
            ${INIT_MESSAGES.NO}
          </button>
        </div>
        <button class="restore-link" @click=${this.handleRestore} ?disabled=${this.isUnlocking}>
          ${getCopy("restore-from-backup")}
        </button>
      `;
    }

    return html`
      <input
        type="password"
        id="lair-password"
        placeholder=${this.getPlaceholder()}
        @keydown=${this.handleKeydown}
        @input=${this.handleInput}
        @focus=${this.handleInput}
        ?disabled=${this.isUnlocking}
        autofocus
      />
      ${isInitialSetup
        ? html`
            <input
              type="password"
              id="lair-password-confirm"
              placeholder=${INIT_MESSAGES.CONFIRM_PW_PLACEHOLDER}
              @keydown=${this.handleConfirmKeydown}
              @input=${this.handleConfirmInput}
              ?disabled=${this.isUnlocking}
            />
            ${this._passwordsMatch !== null
              ? html`<div class="${this._passwordsMatch ? "success-feedback" : "error-feedback"}">
                  ${this._passwordsMatch
                    ? INIT_MESSAGES.PASSWORD_MATCH
                    : INIT_MESSAGES.PASSWORD_MISMATCH}
                </div>`
              : ""}
          `
        : ""}
      ${this._passwordError || this.status.status === RUNTIME_STATUS.LAIR_INVALID_PASSWORD
        ? html`<div class="error-feedback">
            ${this._passwordError || getCopy("lair-incorrect-password")}
          </div>`
        : ""}
      <div class="button-group">
        <button
          class="accept-button"
          @click=${() => this.handleUnlock()}
          ?disabled=${this.isUnlocking || (isInitialSetup && !this._passwordsMatch)}
        >
          ${this.isUnlocking ? INIT_MESSAGES.LOADING : this.getButtonText()}
        </button>
        ${isInitialSetup
          ? html`
              <button
                class="decline-button"
                @click=${() => !this.isUnlocking && (this._showPasswordInput = false)}
                ?disabled=${this.isUnlocking}
              >
                ${INIT_MESSAGES.BACK}
              </button>
            `
          : ""}
      </div>
    `;
  }

  private getPlaceholder() {
    const s = this.status as any;
    if (this.status.status === RUNTIME_STATUS.LAIR_INVALID_PASSWORD || !s.data?.is_initial_setup) {
      return INIT_MESSAGES.UNLOCK_LAIR_PW_PLACEHOLDER;
    }
    return INIT_MESSAGES.SET_PW_PLACEHOLDER;
  }

  private getButtonText() {
    const s = this.status as any;
    if (this.status.status === RUNTIME_STATUS.LAIR_INVALID_PASSWORD || !s.data?.is_initial_setup) {
      return INIT_MESSAGES.UNLOCK_LAIR;
    }
    return INIT_MESSAGES.SET_LAIR_PW;
  }

  private handleKeydown(e: KeyboardEvent) {
    this._passwordError = "";
    if (e.key === "Enter") {
      // If in initial setup, move focus to confirm field instead of submitting
      const s = this.status as any;
      const isInitialSetup =
        s.status === RUNTIME_STATUS.LAIR_AWAITING_PASSWORD && s.data?.is_initial_setup;
      if (isInitialSetup && this._confirmPasswordInput) {
        this._confirmPasswordInput.focus();
      } else {
        this.handleUnlock();
      }
    }
  }

  private handleInput() {
    this._passwordError = "";
    this.validatePasswordMatch();
  }

  private handleConfirmKeydown(e: KeyboardEvent) {
    this._passwordError = "";
    if (e.key === "Enter" && this._passwordsMatch) {
      this.handleUnlock();
    }
  }

  private handleConfirmInput() {
    this._passwordError = "";
    this.validatePasswordMatch();
  }

  private validatePasswordMatch() {
    const password = this._passwordInput?.value || "";
    const confirmPassword = this._confirmPasswordInput?.value || "";

    // Only validate if both fields have content
    if (password.length === 0 && confirmPassword.length === 0) {
      this._passwordsMatch = null;
      return;
    }

    // Only show validation state if confirm field has been touched
    if (confirmPassword.length === 0) {
      this._passwordsMatch = null;
      return;
    }

    this._passwordsMatch = password === confirmPassword;
  }

  private handleRestore() {
    if (this.isUnlocking) return;
    this.dispatchEvent(new CustomEvent("restore-from-backup", { bubbles: true, composed: true }));
  }

  private handleUnlock(explicitPassword?: string) {
    const password = explicitPassword !== undefined ? explicitPassword : this._passwordInput?.value;
    if (password === "") {
      this._isClosing = true;
    }
    this.dispatchEvent(new CustomEvent("unlock", { detail: { password } }));
  }

  public resetState() {
    this._isClosing = false;
    this._showPasswordInput = false;
    this._passwordError = "";
    this._passwordsMatch = null;
    if (this._passwordInput) {
      this._passwordInput.value = "";
    }
    if (this._confirmPasswordInput) {
      this._confirmPasswordInput.value = "";
    }
  }

  public setError(message: string) {
    this._passwordError = message;
    this._isClosing = false;
    this._passwordsMatch = null;
    if (this._passwordInput) {
      this._passwordInput.value = "";
      this._passwordInput.focus();
    }
    if (this._confirmPasswordInput) {
      this._confirmPasswordInput.value = "";
    }
  }
}
