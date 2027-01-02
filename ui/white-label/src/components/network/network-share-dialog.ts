import { LitElement, html, css, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { networkManager, type NetworkInfo } from "../../services/client/network-manager";
import { CopyController } from "../../utils/copy-controller";
import { BackPressController } from "../../utils/back-press";
import { getCopy } from "../../copy/copy";
import { sharedVars } from "../../styles/global-vars";

@customElement("network-share-dialog")
export class NetworkShareDialog extends LitElement {
  @property({ type: Boolean, reflect: true }) open = false;
  @property({ type: Object }) network: NetworkInfo | null = null;

  private _copy = new CopyController(this);
  private _back = new BackPressController(
    this,
    () => this.open && !!this.network,
    () => this._close()
  );
  @state() private _joiningCode = "";
  @state() private _codeError = "";
  @state() private _loading = false;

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
        background: rgba(20, 20, 28, 0.95);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 12px;
        padding: 32px 36px;
        max-width: 480px;
        width: 90%;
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

      .network-name {
        font-weight: 600;
        color: #fff;
      }

      .code-area {
        background: rgba(0, 0, 0, 0.3);
        border: 1px solid rgba(255, 255, 255, 0.15);
        border-radius: 6px;
        padding: 12px 14px;
        font-size: 12px;
        font-family: monospace;
        color: #aaa;
        word-break: break-all;
        max-height: 120px;
        overflow-y: auto;
        margin-bottom: 16px;
        user-select: all;
      }

      .btn-row {
        display: flex;
        gap: 12px;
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

      .btn.primary:hover {
        background: #0a5fbe;
      }

      .btn.primary.copied {
        background: #2e7d32;
      }

      .btn.secondary {
        background: rgba(255, 255, 255, 0.1);
        color: #d1d1d4;
        border: 1px solid rgba(255, 255, 255, 0.15);
      }

      .btn.secondary:hover {
        background: rgba(255, 255, 255, 0.15);
      }
    `,
  ];

  override updated(changed: Map<string, unknown>) {
    if ((changed.has("open") || changed.has("network")) && this.open && this.network) {
      this._generateCode();
    }
    if (changed.has("open") && !this.open) {
      this._joiningCode = "";
      this._loading = false;
    }
  }

  private async _generateCode() {
    if (!this.network) return;
    this._loading = true;
    this._joiningCode = "";
    this._codeError = "";
    try {
      this._joiningCode = await networkManager.generateJoiningCode(this.network);
    } catch (e) {
      console.error("[NetworkShareDialog] Failed to generate joining code:", e);
      this._codeError = getCopy("share-code-failed");
    }
    this._loading = false;
  }

  private async _copyCode() {
    if (this._loading || !this._joiningCode) return;
    await this._copy.copy(this._joiningCode, { context: "joining code" });
  }

  private _close() {
    this._copy.clear();
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  /** The name carries the network's own styling, so the sentence is split at its slot
   * rather than filled: each language still says what comes before and after it. */
  private _renderShareDescription(name: string) {
    const [before, after = ""] = getCopy("share-network-desc").split("{name}");
    return html`${before}<span class="network-name">${name}</span>${after}`;
  }

  override render() {
    if (!this.open || !this.network) return nothing;

    return html`
      <div class="overlay" @click=${this._close}>
        <div class="dialog" @click=${(e: Event) => e.stopPropagation()}>
          <h2>${getCopy("share-network-title")}</h2>
          <p class="desc">${this._renderShareDescription(this.network.displayName)}</p>

          ${this.network.joiningServiceUrl
            ? html`<p class="desc" style="font-size: 12px; margin-bottom: 12px;">
                ${getCopy("joining-service")}:
                <span style="color: #fff; font-family: monospace;"
                  >${this.network.joiningServiceUrl}</span
                >
              </p>`
            : nothing}

          <div class="code-area">
            ${this._loading ? getCopy("generating") : this._codeError || this._joiningCode}
          </div>

          <div class="btn-row">
            <button class="btn secondary" @click=${this._close}>${getCopy("close")}</button>
            <button
              class="btn primary ${this._copy.copied ? "copied" : ""}"
              ?disabled=${this._loading || !this._joiningCode}
              @click=${this._copyCode}
            >
              ${this._copy.copied ? getCopy("copied") : getCopy("copy-code")}
            </button>
          </div>
        </div>
      </div>
    `;
  }
}
