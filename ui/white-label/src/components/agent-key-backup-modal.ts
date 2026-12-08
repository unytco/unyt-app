import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { LitElement, css, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { SignalWatcher } from "@tnesh-stack/signals";
import { BACKEND_COMMANDS, commandErrorKind, type ExportAgentKeyOutcome } from "../types/runtime";
import { isTauriContext } from "../utils/conts";
import { backupPrompt } from "../services/backup-prompt-service";
import { fillCopy, getCopy } from "../copy/copy";
import { defaultButtonStyles } from "../styles/global-css";
import "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";

type Phase = "ready" | "saving" | "saved" | "failed" | "not-made";

@customElement("agent-key-backup-modal")
export class AgentKeyBackupModal extends SignalWatcher(LitElement) {
  /** Set by `open`, and by the end of the prompt so its last state stays up. */
  @state() private _shown = false;
  @state() private _phase: Phase = "ready";
  @state() private _fileName = "";

  private _unlisteners: UnlistenFn[] = [];
  private _opener: HTMLElement | null = null;

  override async connectedCallback() {
    super.connectedCallback();
    if (isTauriContext()) {
      this._unlisteners.push(await listen("agent-key-export", () => this.open()));
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._unlisteners.forEach(u => u());
    this._unlisteners = [];
  }

  private get _required(): boolean {
    return backupPrompt.required.get();
  }

  private get _saving(): boolean {
    return this._phase === "saving";
  }

  open(opener: HTMLElement | null = null) {
    if (this._saving) return;
    this._opener = opener;
    this._phase = "ready";
    this._shown = true;
  }

  private async _close() {
    if (this._required || this._saving) return;
    this._shown = false;
    this._phase = "ready";
    // While the dialog is up, its focus trap takes focus back from anything outside it.
    await this.updateComplete;
    this._opener?.focus();
  }

  private _onRequestClose(e: CustomEvent) {
    if (this._required || this._saving) e.preventDefault();
  }

  private _onAfterHide(e: Event) {
    if (e.target === e.currentTarget) this._close();
  }

  private async _save() {
    // Shoelace's button has no re-entry guard and Lit re-renders on a microtask, so
    // `?disabled` alone lets a second click through before the attribute lands.
    if (this._saving) return;
    this._phase = "saving";
    try {
      const result = await invoke<ExportAgentKeyOutcome>(BACKEND_COMMANDS.EXPORT_AGENT_KEY);
      if (result.outcome === "cancelled") {
        this._phase = "ready";
        return;
      }
      this._fileName = result.file_name;
      this._end("saved");
    } catch (e) {
      console.error("[agent-key-backup-modal] export_agent_key failed:", e);
      if (commandErrorKind(e) === "write") this._phase = "failed";
      else this._end("not-made");
    }
  }

  private _end(phase: "saved" | "not-made") {
    this._phase = phase;
    this._shown = true;
    backupPrompt.end();
  }

  override render() {
    if (!this._shown && !this._required) return nothing;

    return html`
      <sl-dialog
        open
        class=${this._required ? "required" : ""}
        label=${getCopy("export-agent-key-title")}
        @sl-request-close=${this._onRequestClose}
        @sl-after-hide=${this._onAfterHide}
      >
        <div class="form">${this._renderBody()}</div>
      </sl-dialog>
    `;
  }

  private _renderBody() {
    switch (this._phase) {
      case "saved":
        return html`<div class="success" role="status">
          <sl-icon library="material" name="check_circle"></sl-icon>
          ${fillCopy("backup-saved", { file: this._fileName })}
        </div>`;
      case "failed":
        return html`
          ${this._renderError(getCopy("backup-not-saved"))}
          ${this._renderActions(getCopy("try-again-ellipsis"))}
        `;
      case "not-made":
        return this._renderError(getCopy("backup-not-made"));
      default:
        return html`
          <p>${getCopy("backup-save-privately")}</p>
          ${this._renderActions(getCopy("save-backup"))}
        `;
    }
  }

  private _renderError(line: string) {
    return html`<div class="error" role="alert">
      <sl-icon library="material" name="cancel"></sl-icon> ${line}
    </div>`;
  }

  private _renderActions(saveLabel: string) {
    return html`
      <div class="actions" slot="footer">
        ${this._required
          ? nothing
          : html`<sl-button size="small" ?disabled=${this._saving} @click=${this._close}>
              ${getCopy("cancel")}
            </sl-button>`}
        <sl-button
          variant="primary"
          size="small"
          ?loading=${this._saving}
          ?disabled=${this._saving}
          @click=${this._save}
          >${saveLabel}</sl-button
        >
      </div>
    `;
  }

  static override styles = [
    defaultButtonStyles,
    css`
      :host {
        font-family: var(--sl-font-sans);
      }
      sl-dialog::part(panel) {
        max-width: 420px;
      }
      sl-dialog::part(header) {
        border-bottom: 1px solid var(--sl-color-neutral-200);
        padding-bottom: 8px;
      }
      sl-dialog::part(title) {
        color: var(--sl-color-neutral-950);
        font-weight: 600;
      }
      sl-dialog.required::part(close-button) {
        display: none;
      }
      .form {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .form p {
        margin: 0;
        font-size: 0.85rem;
        color: var(--sl-color-neutral-700);
      }
      .actions {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        margin-top: 4px;
      }
      .error {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 8px 10px;
        background: var(--sl-color-danger-50);
        border: 1px solid var(--sl-color-danger-200);
        border-radius: 6px;
        font-size: 0.8rem;
        color: var(--sl-color-danger-700);
      }
      .error sl-icon {
        flex-shrink: 0;
      }
      .success {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 8px 10px;
        background: var(--sl-color-success-50);
        border: 1px solid var(--sl-color-success-200);
        border-radius: 6px;
        font-size: 0.85rem;
        /* No success green reaches 4.5:1 on success-50, so only the icon is green. */
        color: var(--sl-color-neutral-700);
        overflow-wrap: anywhere;
      }
      .success sl-icon {
        flex-shrink: 0;
        color: var(--sl-color-success-900);
      }
    `,
  ];
}
