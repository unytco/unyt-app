import { LitElement, html, css, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { PropertyValues } from "lit";
import { nanoid } from "nanoid";
import { networkManager } from "../../services/client/network-manager";
import { saveJoinEmail } from "../../services/voucher-service";
import { joiningService, type ProvisionResponse } from "../../services/client/joining-service";
import { migrationModeService } from "../../services/migration-mode-service";
import { devFeaturesEnabled } from "../../services/dev-features";
import { sharedVars } from "../../styles/global-vars";
import { BackPressController } from "../../utils/back-press";
import type { AllianceDnaProps } from "../../utils/network-joining-info";
import { fillCopy, getCopy } from "../../copy/copy";
import "../runtime/joining-view";

@customElement("network-create-dialog")
export class NetworkCreateDialog extends LitElement {
  @property({ type: Boolean, reflect: true }) open = false;
  @property({ type: Boolean, reflect: true }) disabled = false;

  @state() private _unlocked = false;
  @state() private _phase: "form" | "joining" = "form";
  @state() private _name = "";
  @state() private _networkSeed = nanoid(21);
  @state() private _progenitorPubkey = "";
  @state() private _joiningServerSigner = "";
  @state() private _joiningServiceUrl = "";
  @state() private _isSubmitting = false;
  @state() private _error = "";

  private _back = new BackPressController(
    this,
    () => this.open,
    () => this._close()
  );

  static override styles = [
    sharedVars,
    css`
      :host {
        display: none;
      }

      :host([open]) {
        display: block;
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        bottom: 0;
        z-index: 10000;
      }

      .overlay {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        bottom: 0;
        background: rgba(0, 0, 0, 0.6);
        display: flex;
        align-items: center;
        justify-content: center;
      }

      .dialog {
        box-sizing: border-box;
        background: rgba(20, 20, 28, 0.95);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 12px;
        padding: 32px 36px;
        width: 100%;
        box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
        color: #d1d1d4;
        font-family: var(--sl-font-sans);
      }

      h2 {
        margin: 0 0 8px;
        font-size: 20px;
        font-weight: 600;
        color: #fff;
      }

      .desc {
        font-size: 14px;
        color: rgba(255, 255, 255, 0.6);
        margin-bottom: 20px;
      }

      .form-field {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-bottom: 16px;
      }

      .form-field label {
        font-size: 13px;
        font-weight: 500;
        color: rgba(255, 255, 255, 0.8);
      }

      .form-field .hint {
        font-size: 11px;
        color: rgba(255, 255, 255, 0.4);
      }

      .form-field input {
        background: rgba(0, 0, 0, 0.3);
        border: 1px solid rgba(255, 255, 255, 0.15);
        border-radius: 6px;
        padding: 10px 14px;
        font-size: 14px;
        color: #fff;
        outline: none;
        transition: border-color 0.2s;
      }

      .form-field input:focus {
        border-color: #084fa2;
      }

      .form-field input::placeholder {
        color: rgba(255, 255, 255, 0.35);
      }

      .btn-row {
        display: flex;
        gap: 12px;
        margin-top: 8px;
      }

      .btn {
        flex: 1;
        padding: 10px 20px;
        border: none;
        border-radius: 6px;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.2s;
      }

      .btn.primary {
        background: #084fa2;
        color: #fff;
      }

      .btn.primary:hover:not(:disabled) {
        background: #0a5fbe;
      }

      .btn.primary:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      .btn.secondary {
        background: rgba(255, 255, 255, 0.1);
        color: #d1d1d4;
        border: 1px solid rgba(255, 255, 255, 0.15);
      }

      .btn.secondary:hover {
        background: rgba(255, 255, 255, 0.15);
      }

      /* Above .locked-overlay, so a locked dialog can still be cancelled. */
      .btn.cancel {
        position: relative;
        z-index: 6;
      }

      .error-msg {
        color: #ff4d4d;
        font-size: 13px;
        margin-bottom: 12px;
      }

      .regenerate-link {
        font-size: 12px;
        color: #6db3f8;
        cursor: pointer;
        text-decoration: underline;
        margin-top: 4px;
      }

      .regenerate-link:hover {
        color: #9dccf9;
      }

      .dialog-wrapper {
        position: relative;
        max-width: 480px;
        width: 90%;
      }

      .locked-overlay {
        position: absolute;
        inset: 0;
        z-index: 5;
        border-radius: 12px;
        backdrop-filter: blur(2px);
        background: rgba(20, 20, 28, 0.3);
        display: flex;
        align-items: center;
        justify-content: center;
      }

      .coming-soon-banner {
        background: rgba(20, 20, 28, 0.92);
        border: 1px solid rgba(255, 255, 255, 0.15);
        border-radius: 12px;
        padding: 24px 40px;
        text-align: center;
      }

      .coming-soon-text {
        font-size: 20px;
        font-weight: 700;
        color: #fff;
      }
    `,
  ];

  private _onKeyDown = (e: KeyboardEvent) => {
    if (devFeaturesEnabled() && e.ctrlKey && e.shiftKey && e.key === "L") {
      this._unlocked = true;
    }
  };

  override willUpdate(changed: PropertyValues) {
    // Reset transient state BEFORE the opened dialog renders (willUpdate runs
    // ahead of render), so a reopen never shows a stale unlocked frame or a
    // stale error from a prior session.
    if (changed.has("open") && this.open) {
      this._unlocked = false;
      this._error = "";
    }
  }

  override updated(changed: PropertyValues) {
    if (changed.has("open")) {
      if (this.open) {
        window.addEventListener("keydown", this._onKeyDown);
      } else {
        window.removeEventListener("keydown", this._onKeyDown);
      }
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    // Remove the window listener even if the element is torn down while open —
    // updated() only removes it on an open→false transition, so an unmount while
    // open would otherwise leak the handler.
    window.removeEventListener("keydown", this._onKeyDown);
  }

  private _regenerateSeed() {
    this._networkSeed = nanoid(21);
  }

  private async _handleCreate() {
    if (migrationModeService.guardAction()) return;
    if (!this._name.trim()) {
      this._error = getCopy("network-name-required");
      return;
    }

    this._isSubmitting = true;
    this._error = "";

    const properties: AllianceDnaProps = {};
    if (this._joiningServerSigner.trim()) {
      properties.joining_server_signer = this._joiningServerSigner.trim();
    }
    if (this._progenitorPubkey.trim()) {
      properties.progenitor_pubkey = this._progenitorPubkey.trim();
    }

    const joiningUrl = this._joiningServiceUrl.trim() || undefined;

    try {
      const { needsInteractiveAuth } = await networkManager.checkJoiningAuth(joiningUrl);
      if (needsInteractiveAuth) {
        this._phase = "joining";
        this._isSubmitting = false;
        return;
      }
      const result = await networkManager.installApp(
        this._name.trim(),
        this._networkSeed,
        properties,
        undefined,
        joiningUrl
      );
      await saveJoinEmail(result.installed_app_id, joiningUrl);
      this._resetForm();
      this.dispatchEvent(
        new CustomEvent("network-created", {
          detail: result,
          bubbles: true,
          composed: true,
        })
      );
    } catch (e: any) {
      this._error = e.message || getCopy("create-network-failed");
    } finally {
      this._isSubmitting = false;
    }
  }

  private async _handleProvisionReady(e: CustomEvent) {
    if (migrationModeService.guardAction()) return;
    const provision: ProvisionResponse = e.detail.provision;
    this._isSubmitting = true;
    this._error = "";

    const properties: AllianceDnaProps = {};
    if (this._joiningServerSigner.trim()) {
      properties.joining_server_signer = this._joiningServerSigner.trim();
    }
    if (this._progenitorPubkey.trim()) {
      properties.progenitor_pubkey = this._progenitorPubkey.trim();
    }

    const joiningUrl = this._joiningServiceUrl.trim() || undefined;

    try {
      const result = await networkManager.installApp(
        this._name.trim(),
        this._networkSeed,
        properties,
        provision,
        joiningUrl
      );
      await saveJoinEmail(result.installed_app_id, joiningUrl);
      this._resetForm();
      this.dispatchEvent(
        new CustomEvent("network-created", {
          detail: result,
          bubbles: true,
          composed: true,
        })
      );
    } catch (e: any) {
      this._error = e.message || getCopy("create-network-failed");
      this._phase = "form";
    } finally {
      this._isSubmitting = false;
    }
  }

  private _handleBackToForm() {
    joiningService.reset();
    this._phase = "form";
  }

  private _resetForm() {
    this._phase = "form";
    this._name = "";
    this._networkSeed = nanoid(21);
    this._progenitorPubkey = "";
    this._joiningServerSigner = "";
    this._joiningServiceUrl = "";
    this._error = "";
  }

  private _close() {
    if (this._phase === "joining") {
      joiningService.reset();
    }
    this._phase = "form";
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  override render() {
    if (!this.open) return nothing;
    const locked = this.disabled && !this._unlocked;

    return html`
      <div class="overlay" @click=${this._close}>
        <div class="dialog-wrapper" @click=${(e: Event) => e.stopPropagation()}>
          <div class="dialog">
            ${this._phase === "joining" ? this._renderJoiningPhase() : this._renderForm()}
          </div>
          ${locked
            ? html`
                <div class="locked-overlay">
                  <div class="coming-soon-banner">
                    <span class="coming-soon-text">${getCopy("feature-coming-soon")}</span>
                  </div>
                </div>
              `
            : nothing}
        </div>
      </div>
    `;
  }

  private _renderForm() {
    return html`
      <h2>${getCopy("create-unyt-network")}</h2>
      <p class="desc">${getCopy("create-network-desc")}</p>

      <div class="form-field">
        <label>${getCopy("network-name")} *</label>
        <input
          type="text"
          placeholder=${getCopy("network-name-placeholder")}
          .value=${this._name}
          @input=${(e: Event) => {
            this._name = (e.target as HTMLInputElement).value;
          }}
        />
      </div>

      <div class="form-field">
        <label>${getCopy("network-seed")}</label>
        <span class="hint">${getCopy("network-seed-hint")}</span>
        <input
          type="text"
          .value=${this._networkSeed}
          @input=${(e: Event) => {
            this._networkSeed = (e.target as HTMLInputElement).value;
          }}
        />
        <span class="regenerate-link" @click=${this._regenerateSeed}>
          ${getCopy("regenerate")}
        </span>
      </div>

      <div class="form-field">
        <label>${getCopy("progenitor-public-key")}</label>
        <span class="hint">${getCopy("progenitor-hint")}</span>
        <input
          type="text"
          placeholder="uhCAk..."
          .value=${this._progenitorPubkey}
          @input=${(e: Event) => {
            this._progenitorPubkey = (e.target as HTMLInputElement).value;
          }}
        />
      </div>

      <div class="form-field">
        <label>${getCopy("joining-server-signer")}</label>
        <span class="hint">${getCopy("joining-server-signer-hint")}</span>
        <input
          type="text"
          placeholder="uhCAk..."
          .value=${this._joiningServerSigner}
          @input=${(e: Event) => {
            this._joiningServerSigner = (e.target as HTMLInputElement).value;
          }}
        />
      </div>

      <div class="form-field">
        <label>${getCopy("joining-service-url")}</label>
        <span class="hint">${getCopy("joining-service-url-hint")}</span>
        <input
          type="url"
          placeholder="https://joining.example.com"
          .value=${this._joiningServiceUrl}
          @input=${(e: Event) => {
            this._joiningServiceUrl = (e.target as HTMLInputElement).value;
          }}
        />
      </div>

      ${this._error ? html`<div class="error-msg">${this._error}</div>` : nothing}

      <div class="btn-row">
        <button class="btn secondary cancel" @click=${this._close}>${getCopy("cancel")}</button>
        <button class="btn primary" ?disabled=${this._isSubmitting} @click=${this._handleCreate}>
          ${this._isSubmitting ? getCopy("creating") : getCopy("create-network")}
        </button>
      </div>
    `;
  }

  private _renderJoiningPhase() {
    return html`
      <h2>${getCopy("verification-required")}</h2>
      <p class="desc">${fillCopy("complete-verification-create", { name: this._name })}</p>
      <joining-view
        embedded
        .agentKey=${networkManager.agentKey}
        .joiningServiceUrl=${this._joiningServiceUrl.trim()}
        @joining-provision-ready=${this._handleProvisionReady}
      ></joining-view>
      ${this._error ? html`<div class="error-msg">${this._error}</div>` : nothing}
      <div class="btn-row" style="margin-top: 16px;">
        <!-- <button class="btn secondary" @click=${this._handleBackToForm}>Back</button> -->
      </div>
    `;
  }
}
