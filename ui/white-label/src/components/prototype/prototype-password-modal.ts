import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import "@shoelace-style/shoelace/dist/components/input/input.js";
import { LitElement, css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { customStyles } from "../../styles/custom-css";
import { sharedStyles } from "../../styles/global-css";
import { PROTOTYPE_PASSWORD_SHA256 } from "../../services/dev-features";

@customElement("prototype-password-modal")
export class PrototypePasswordModal extends LitElement {
  @property({ type: Boolean }) isOpen: boolean = false;
  @state() private password: string = "";
  @state() private errorMessage: string = "";
  @state() private isLoading: boolean = false;

  /**
   * A speed bump, not an access control, and deliberately kept as one.
   *
   * The bundle carries the password's SHA-256, not the password. The comparison is client
   * side, the grant is persisted for good in `agentSettingsDB`, and `/prototype` is registered
   * as a `public` route so `app-element`'s guard (which only inspects `admin` and `dev`) never
   * sees it. This stops someone arriving by accident. It stops nobody who is looking.
   */
  private _handlePasswordSubmit = async () => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(this.password));
    const hash = Array.from(new Uint8Array(digest), byte =>
      byte.toString(16).padStart(2, "0")
    ).join("");
    if (hash === PROTOTYPE_PASSWORD_SHA256) {
      this.isLoading = true;
      this.errorMessage = "";

      this.dispatchEvent(
        new CustomEvent("prototype-access-granted", {
          bubbles: true,
          composed: true,
        })
      );

      setTimeout(() => {
        this.isOpen = false;
        this.password = "";
        this.isLoading = false;
      }, 500);
    } else {
      this.errorMessage = "Incorrect password. Please try again.";
      this.password = "";
    }
  };

  private _handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && this.isOpen) {
      this._handlePasswordSubmit();
    }
  };

  private _handleClose = () => {
    this.isOpen = false;
    this.password = "";
    this.errorMessage = "";
    this.dispatchEvent(
      new CustomEvent("modal-closed", {
        bubbles: true,
        composed: true,
      })
    );
  };

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("keydown", this._handleKeyDown);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this._handleKeyDown);
  }

  override render() {
    return html`
      <sl-dialog
        ?open=${this.isOpen}
        @sl-after-hide=${this._handleClose}
        label="Prototype Access"
        style="--width: 400px;"
      >
        <div class="modal-content">
          <div class="header">
            <h2>Prototype Access Required</h2>
            <p>Enter the prototype password to access development features.</p>
          </div>

          <div class="form-section">
            <sl-input
              type="password"
              placeholder="Enter prototype password"
              .value=${this.password}
              @input=${(e: Event) => {
                this.password = (e.target as HTMLInputElement).value;
                this.errorMessage = "";
              }}
              ?disabled=${this.isLoading}
            ></sl-input>

            ${this.errorMessage
              ? html` <div class="error-message">${this.errorMessage}</div> `
              : ""}
          </div>

          <div class="button-group">
            <sl-button variant="neutral" @click=${this._handleClose} ?disabled=${this.isLoading}>
              Cancel
            </sl-button>
            <sl-button
              variant="primary"
              @click=${this._handlePasswordSubmit}
              ?loading=${this.isLoading}
              ?disabled=${!this.password.trim()}
            >
              Access Prototype
            </sl-button>
          </div>
        </div>
      </sl-dialog>
    `;
  }

  static override styles = [
    sharedStyles,
    css`
      .modal-content {
        display: flex;
        flex-direction: column;
        gap: 24px;
        padding: 8px;
      }

      .header {
        text-align: center;
      }

      .header h2 {
        margin: 0 0 8px 0;
        font-size: 24px;
        font-weight: 600;
        color: var(--sl-color-neutral-900);
      }

      .header p {
        margin: 0;
        color: var(--sl-color-neutral-600);
        font-size: 14px;
      }

      .form-section {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .error-message {
        color: var(--sl-color-danger-600);
        font-size: 14px;
        font-weight: 500;
        text-align: center;
        padding: 8px;
        background-color: var(--sl-color-danger-50);
        border-radius: 4px;
        border: 1px solid var(--sl-color-danger-200);
      }

      .button-group {
        display: flex;
        gap: 12px;
        justify-content: flex-end;
      }

      sl-dialog {
        color: var(--sl-color-neutral-800);
      }
    `,
    customStyles,
  ];
}
