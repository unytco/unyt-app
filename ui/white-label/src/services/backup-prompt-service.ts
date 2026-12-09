import { Signal } from "@tnesh-stack/signals";
import { invoke } from "@tauri-apps/api/core";
import { BACKEND_COMMANDS, type BackupStatus } from "../types/runtime";
import { isTauriContext } from "../utils/conts";

class BackupPromptService {
  /** True while this account has no backup, from a check until the prompt ends. */
  readonly required = new Signal.State(false);

  hasPassphrase = false;

  /** True while the Export Agent Key dialog is on screen. */
  readonly shown = new Signal.State(false);

  /** True while a check waits for its backup_status reply. */
  readonly checking = new Signal.State(false);

  /** A save ends the prompt, and so does a failure that no folder fixes. Then the app asks no
   * more in this run, even when the backend could not record the save or a check was in
   * flight across it. */
  private _ended = false;

  async check(): Promise<void> {
    if (!isTauriContext() || this._ended) return;
    this.checking.set(true);
    const status = await invoke<BackupStatus>(BACKEND_COMMANDS.BACKUP_STATUS).catch(e => {
      console.error(
        "[backup-prompt] backup_status failed, so the prompt waits for its next trigger:",
        e
      );
      return null;
    });
    if (status && !this._ended && !status.backed_up) {
      this.hasPassphrase = status.has_passphrase;
      this.required.set(true);
    }
    this.checking.set(false);
  }

  end(): void {
    this._ended = true;
    this.required.set(false);
  }
}

export const backupPrompt = new BackupPromptService();
