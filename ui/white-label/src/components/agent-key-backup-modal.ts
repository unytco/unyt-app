import { invoke } from "@tauri-apps/api/core";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { SignalWatcher } from "@tnesh-stack/signals";
import type { SlInput } from "@shoelace-style/shoelace";
import {
  BACKEND_COMMANDS,
  commandErrorKind,
  type BackupStatus,
  type ExportAgentKeyOutcome,
} from "../types/runtime";
import { isTauriContext } from "../utils/conts";
import { listenFromPageStart } from "../utils/page-start-ipc";
import { backupPrompt } from "../services/backup-prompt-service";
import { fillCopy, getCopy } from "../copy/copy";
import { defaultButtonStyles } from "../styles/global-css";
import "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/input/input.js";

type Phase = "ready" | "wrong-passphrase" | "saving" | "saved" | "failed" | "not-made";

@customElement("agent-key-backup-modal")
export class AgentKeyBackupModal extends SignalWatcher(LitElement) {
  /** Set by `open` and by the prompt, and kept at the end of the prompt so its last state stays up. */
  @state() private _shown = false;
  @state() private _phase: Phase = "ready";
  @state() private _hasPassphrase = false;
  @state() private _passphrase = "";
  @state() private _confirmation = "";
  @state() private _fileName = "";

  @query("sl-input.passphrase") private _passphraseField?: SlInput;
  @query("sl-input.confirmation") private _confirmationField?: SlInput;

  private _unlisteners: UnlistenFn[] = [];
  private _opener: HTMLElement | null = null;
  /** Each open and each save moves it on, so the status reply of an earlier open changes nothing. */
  private _epoch = 0;

  override async connectedCallback() {
    super.connectedCallback();
    if (isTauriContext()) {
      this._unlisteners.push(await listenFromPageStart("agent-key-export", () => this.open()));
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

  private get _canSave(): boolean {
    return (
      this._passphrase !== "" && (this._hasPassphrase || this._confirmation === this._passphrase)
    );
  }

  override willUpdate() {
    if (this._required && !this._shown) this._show(backupPrompt.hasPassphrase);
  }

  override updated(changed: PropertyValues) {
    if (changed.has("_shown")) backupPrompt.shown.set(this._shown);
    if (
      (changed.has("_shown") && this._shown) ||
      (changed.has("_phase") && this._phase === "wrong-passphrase")
    ) {
      void this._focus(this._passphraseField);
    }
  }

  async open(opener: HTMLElement | null = null) {
    if (this._saving) return;
    const epoch = ++this._epoch;
    this._opener = opener;
    let status: BackupStatus;
    try {
      status = await invoke<BackupStatus>(BACKEND_COMMANDS.BACKUP_STATUS);
    } catch (e) {
      console.error("[agent-key-backup-modal] backup_status failed:", e);
      if (epoch === this._epoch) this._end("not-made");
      return;
    }
    if (epoch === this._epoch) this._show(status.has_passphrase);
  }

  private _show(hasPassphrase: boolean) {
    this._hasPassphrase = hasPassphrase;
    this._passphrase = "";
    this._confirmation = "";
    this._phase = "ready";
    this._shown = true;
  }

  private async _focus(field: SlInput | undefined) {
    if (!field) return;
    await field.updateComplete;
    field.focus();
  }

  private async _close() {
    if (this._required || this._saving) return;
    this._shown = false;
    this._passphrase = "";
    this._confirmation = "";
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

  private _onEnter(e: KeyboardEvent) {
    if (e.key !== "Enter") return;
    if (e.currentTarget === this._passphraseField && this._confirmationField) {
      void this._focus(this._confirmationField);
    } else {
      void this._save();
    }
  }

  private async _save() {
    // Shoelace's button has no re-entry guard and Lit re-renders on a microtask, so
    // `?disabled` alone lets a second click through before the attribute lands.
    if (this._saving || !this._canSave) return;
    this._epoch++;
    this._phase = "saving";
    let result: ExportAgentKeyOutcome;
    try {
      result = await invoke<ExportAgentKeyOutcome>(BACKEND_COMMANDS.EXPORT_AGENT_KEY, {
        passphrase: this._passphrase,
      });
    } catch (e) {
      console.error("[agent-key-backup-modal] export_agent_key failed:", e);
      if (commandErrorKind(e) === "write") this._phase = "failed";
      else this._end("not-made");
      return;
    }
    if (result.outcome === "saved") {
      this._fileName = result.file_name;
      this._end("saved");
    } else if (result.outcome === "wrong_passphrase") {
      this._passphrase = "";
      this._confirmation = "";
      this._phase = "wrong-passphrase";
    } else {
      this._phase = "ready";
    }
  }

  private _end(phase: "saved" | "not-made") {
    this._phase = phase;
    this._passphrase = "";
    this._confirmation = "";
    this._shown = true;
    backupPrompt.end();
  }

  override render() {
    if (!this._shown) return nothing;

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
          <p>
            ${getCopy(this._hasPassphrase ? "backup-passphrase-yours" : "backup-passphrase-choose")}
          </p>
          ${this._renderFields()}
          ${this._phase === "wrong-passphrase"
            ? this._renderError(getCopy("wrong-passphrase"))
            : nothing}
          ${this._renderActions(getCopy("save-backup"))}
        `;
    }
  }

  private _renderFields() {
    const mismatch = this._confirmation !== "" && this._confirmation !== this._passphrase;
    return html`
      <sl-input
        class="passphrase ${this._phase === "wrong-passphrase" ? "invalid" : ""}"
        type="password"
        size="small"
        autocomplete="off"
        label=${getCopy("passphrase")}
        .value=${this._passphrase}
        ?disabled=${this._saving}
        @sl-input=${(e: Event) => (this._passphrase = (e.target as SlInput).value)}
        @keydown=${this._onEnter}
      ></sl-input>
      ${this._hasPassphrase
        ? nothing
        : html`<sl-input
            class="confirmation ${mismatch ? "invalid" : ""}"
            type="password"
            size="small"
            autocomplete="off"
            label=${getCopy("init-confirm-passphrase")}
            help-text=${mismatch ? getCopy("init-passphrases-mismatch") : ""}
            .value=${this._confirmation}
            ?disabled=${this._saving}
            @sl-input=${(e: Event) => (this._confirmation = (e.target as SlInput).value)}
            @keydown=${this._onEnter}
          ></sl-input>`}
    `;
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
          ?disabled=${this._saving || !this._canSave}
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
      @media (pointer: coarse) {
        :host {
          --sl-input-height-small: 44px;
        }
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
      sl-input {
        --sl-input-label-color: var(--sl-color-neutral-800);
      }
      sl-input.invalid::part(base) {
        border-color: var(--sl-color-danger-600);
      }
      sl-input::part(form-control-help-text) {
        color: var(--sl-color-danger-700);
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
