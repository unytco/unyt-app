import { invoke } from "@tauri-apps/api/core";
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import {
  BACKEND_COMMANDS,
  type BackupPassphraseOutcome,
  type BackupRefusal,
  type ChooseBackupOutcome,
  type ReadBackupOutcome,
} from "../../types/runtime";
import { runtimeComponentStyles } from "../../styles/runtime-boot.styles";
import { getCopy } from "../../copy/copy";
import { cancelIcon, checkIcon, draftIcon } from "./restore-icons";
import "./boot-logo-ring";
import "./account-restoring-view";

const REFUSALS: Record<BackupRefusal, () => string> = {
  not_a_backup: () => getCopy("backup-refused-not-a-backup"),
  old_format: () => getCopy("backup-refused-old-format"),
  damaged: () => getCopy("backup-refused-damaged"),
};

const unreadable = () => getCopy("backup-unreadable");

type Screen =
  | { name: "choose" }
  | { name: "reading" }
  | { name: "refused"; says: () => string }
  | { name: "passphrase"; wrong: boolean }
  | { name: "old-device" }
  | { name: "landing" }
  | { name: "landing-failed" };

@customElement("keystore-restore-flow")
export class KeystoreRestoreFlow extends LitElement {
  @state() private _screen: Screen = { name: "choose" };
  @state() private _fileName = "";
  @state() private _passphrase = "";
  @state() private _oldDeviceUninstalled = false;
  @state() private _busy = false;
  private _needsPassphrase = false;

  @query("[data-focus]") private _focusTarget?: HTMLElement;

  override updated(changed: PropertyValues) {
    if (changed.has("_screen")) this._focusTarget?.focus();
  }

  private async _call<T>(run: () => Promise<T>): Promise<T> {
    this._busy = true;
    try {
      return await run();
    } finally {
      this._busy = false;
    }
  }

  private async _choose() {
    if (this._busy) return;
    let chosen: ChooseBackupOutcome;
    try {
      chosen = await this._call(() =>
        invoke<ChooseBackupOutcome>(BACKEND_COMMANDS.CHOOSE_KEYSTORE_BACKUP)
      );
    } catch (e) {
      console.error("[keystore-restore-flow] choose_keystore_backup failed:", e);
      this._fileName = "";
      this._screen = { name: "refused", says: unreadable };
      return;
    }
    if (chosen.outcome === "cancelled") return;
    this._fileName = chosen.file_name;
    await this._read();
  }

  private async _read() {
    this._screen = { name: "reading" };
    let read: ReadBackupOutcome;
    try {
      read = await this._call(() =>
        invoke<ReadBackupOutcome>(BACKEND_COMMANDS.READ_KEYSTORE_BACKUP)
      );
    } catch (e) {
      console.error("[keystore-restore-flow] read_keystore_backup failed:", e);
      this._screen = { name: "refused", says: unreadable };
      return;
    }
    if (read.outcome === "refused") {
      this._screen = { name: "refused", says: REFUSALS[read.reason] ?? unreadable };
      return;
    }
    this._needsPassphrase = read.needs_passphrase;
    this._oldDeviceUninstalled = false;
    this._screen = read.needs_passphrase
      ? { name: "passphrase", wrong: false }
      : { name: "old-device" };
  }

  private async _checkPassphrase() {
    if (this._busy || !this._passphrase) return;
    let checked: BackupPassphraseOutcome;
    try {
      checked = await this._call(() =>
        invoke<BackupPassphraseOutcome>(BACKEND_COMMANDS.CHECK_BACKUP_PASSPHRASE, {
          passphrase: this._passphrase,
        })
      );
    } catch (e) {
      console.error("[keystore-restore-flow] check_backup_passphrase failed:", e);
      this._screen = { name: "refused", says: unreadable };
      return;
    } finally {
      this._passphrase = "";
    }
    if (checked.outcome === "accepted") {
      this._oldDeviceUninstalled = false;
      this._screen = { name: "old-device" };
    } else if (checked.outcome === "wrong_passphrase") {
      this._screen = { name: "passphrase", wrong: true };
    } else {
      this._screen = { name: "refused", says: REFUSALS[checked.reason] ?? unreadable };
    }
  }

  private async _discard(): Promise<void> {
    try {
      await this._call(() => invoke(BACKEND_COMMANDS.DISCARD_PENDING_RESTORE));
    } catch (e) {
      console.error("[keystore-restore-flow] discard_pending_restore failed:", e);
    }
  }

  private async _backToChoose() {
    if (this._busy) return;
    await this._discard();
    this._screen = { name: "choose" };
  }

  private _backFromOldDevice() {
    if (this._needsPassphrase) {
      this._screen = { name: "passphrase", wrong: false };
    } else {
      void this._backToChoose();
    }
  }

  private async _startOver() {
    if (this._busy) return;
    await this._discard();
    this.dispatchEvent(new CustomEvent("restore-closed", { bubbles: true, composed: true }));
  }

  private async _restore() {
    if (this._busy || !this._oldDeviceUninstalled) return;
    this._screen = { name: "landing" };
    try {
      await this._call(() => invoke(BACKEND_COMMANDS.RESTORE_ACCOUNT));
    } catch (e) {
      console.error("[keystore-restore-flow] restore_account failed:", e);
      this._screen = { name: "landing-failed" };
    }
  }

  override render() {
    switch (this._screen.name) {
      // restore_account answers only after the conductor starts and the auth server answers.
      // Its landing is local writes, so the wait belongs to Rejoining the network.
      // runtime-boot-view replaces this with account-status-view once the boot reports the restore.
      case "landing":
        return html`<account-restoring-view step="joining"></account-restoring-view>`;
      case "landing-failed":
        return html`<account-restoring-view
          step="backup"
          failed
          .reason=${getCopy("restore-landing-failed")}
          ?busy=${this._busy}
          @restore-retry=${this._restore}
          @restore-start-over=${this._startOver}
        ></account-restoring-view>`;
      default:
        return html`
          <div class="modal-backdrop"></div>
          <div class="modal-container">
            <div class="password-prompt">
              <boot-logo-ring ?stationary=${true}></boot-logo-ring>
              ${this._renderScreen()}
            </div>
          </div>
        `;
    }
  }

  private _renderScreen() {
    const screen = this._screen;
    switch (screen.name) {
      case "reading":
        return html`
          <p>${getCopy("restore-from-backup")}</p>
          ${this._renderFile(false)}
          <div class="button-group">${this._backButton(() => {}, true)}</div>
        `;
      case "refused":
        return html`
          <p>${getCopy("restore-from-backup")}</p>
          ${this._renderFile(true)}
          <div class="error-feedback" id="restore-error" role="alert">${screen.says()}</div>
          <div class="button-group">
            <button class="accept-button" data-focus ?disabled=${this._busy} @click=${this._choose}>
              ${getCopy("choose-another-file")}
            </button>
            ${this._backButton(this._startOver)}
          </div>
        `;
      case "passphrase":
        return html`
          <p id="passphrase-prompt">${getCopy("backup-passphrase-prompt")}</p>
          <input
            type="password"
            data-focus
            class=${screen.wrong ? "invalid" : ""}
            autocomplete="off"
            aria-labelledby="passphrase-prompt"
            aria-invalid=${screen.wrong ? "true" : "false"}
            aria-describedby=${screen.wrong ? "restore-error" : nothing}
            placeholder=${getCopy("passphrase")}
            .value=${this._passphrase}
            ?disabled=${this._busy}
            @input=${(e: InputEvent) => (this._passphrase = (e.target as HTMLInputElement).value)}
            @keydown=${(e: KeyboardEvent) => e.key === "Enter" && this._checkPassphrase()}
          />
          ${screen.wrong
            ? html`<div class="error-feedback" id="restore-error" role="alert">
                ${getCopy("wrong-passphrase")}
              </div>`
            : nothing}
          <div class="button-group">
            <button
              class="accept-button"
              ?disabled=${this._busy || !this._passphrase}
              @click=${this._checkPassphrase}
            >
              ${getCopy("continue")}
            </button>
            ${this._backButton(this._backToChoose)}
          </div>
        `;
      case "old-device":
        return html`
          <p id="old-device-prompt">${getCopy("uninstall-unyt-on-old-device")}</p>
          <label class="old-device-check">
            <input
              type="checkbox"
              data-focus
              aria-describedby="old-device-prompt"
              .checked=${this._oldDeviceUninstalled}
              ?disabled=${this._busy}
              @change=${(e: Event) =>
                (this._oldDeviceUninstalled = (e.target as HTMLInputElement).checked)}
            />
            <span class="box" aria-hidden="true"
              >${this._oldDeviceUninstalled ? checkIcon : nothing}</span
            >
            ${getCopy("old-device-uninstalled")}
          </label>
          <div class="button-group">
            <button
              class="accept-button"
              ?disabled=${this._busy || !this._oldDeviceUninstalled}
              @click=${this._restore}
            >
              ${getCopy("restore-account")}
            </button>
            ${this._backButton(this._backFromOldDevice)}
          </div>
        `;
      default:
        return html`
          <p>${getCopy("restore-from-backup")}</p>
          <div class="button-group">
            <button class="accept-button" data-focus ?disabled=${this._busy} @click=${this._choose}>
              ${getCopy("choose-file")}
            </button>
            ${this._backButton(this._startOver)}
          </div>
        `;
    }
  }

  private _backButton(onClick: () => void, disabled = false) {
    return html`<button
      class="decline-button"
      ?disabled=${disabled || this._busy}
      @click=${onClick}
    >
      ${getCopy("back")}
    </button>`;
  }

  private _renderFile(refused: boolean) {
    if (!this._fileName) return nothing;
    return html`<div class="file ${refused ? "refused" : ""}">
      ${draftIcon}
      <span class="file-name">${this._fileName}</span>
      ${refused ? cancelIcon : html`<span class="spinner" aria-hidden="true"></span>`}
    </div>`;
  }

  static override styles = [
    runtimeComponentStyles,
    css`
      .button-group {
        justify-content: center;
      }

      .password-prompt > p {
        margin: 0;
        font-size: 16px;
        line-height: 1.4;
        text-align: center;
        color: var(--init-text-color);
      }

      .password-prompt input:focus-visible {
        outline: 2px solid #508fd7;
        outline-offset: -1px;
      }

      .error-feedback {
        text-align: center;
      }

      .password-prompt input.invalid {
        border-color: #ff4d4d;
        outline: 2px solid #ff4d4d;
        outline-offset: -1px;
      }

      .file {
        display: flex;
        align-items: center;
        gap: 10px;
        box-sizing: border-box;
        width: 320px;
        max-width: 100%;
        min-height: 36px;
        padding: 0 12px;
        background: rgba(0, 0, 0, 0.2);
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: var(--sl-border-radius-medium);
        color: #fff;
        font-size: 13px;
      }

      .file.refused {
        border-color: #ff4d4d;
      }

      .file .icon {
        flex: none;
        width: 18px;
        height: 18px;
        color: #d1d1d4;
      }

      .file.refused .icon:last-child {
        color: #ff4d4d;
      }

      .file-name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .spinner {
        flex: none;
        box-sizing: border-box;
        width: 14px;
        height: 14px;
        margin: 0 1px;
        border: 2px solid rgba(209, 209, 212, 0.25);
        border-top-color: #d1d1d4;
        border-radius: 50%;
        animation: spin 0.8s linear infinite;
      }

      @media (prefers-reduced-motion: reduce) {
        .spinner {
          animation-duration: 2.4s;
        }
      }

      .old-device-check {
        position: relative;
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 44px;
        font-size: 14px;
        color: var(--init-text-color);
        cursor: pointer;
      }

      .old-device-check input {
        position: absolute;
        opacity: 0;
        width: 1px;
        height: 1px;
        margin: 0;
      }

      .old-device-check .box {
        display: flex;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        width: 18px;
        height: 18px;
        background: rgba(0, 0, 0, 0.2);
        border: 1.5px solid rgba(255, 255, 255, 0.6);
        border-radius: 4px;
        color: #fff;
      }

      .old-device-check input:checked + .box {
        background: var(--init-primary-color);
        border-color: var(--init-primary-color);
      }

      .old-device-check input:focus-visible + .box {
        outline: 2px solid #508fd7;
        outline-offset: 2px;
      }

      .old-device-check .box .icon {
        width: 14px;
        height: 14px;
      }
    `,
  ];
}
