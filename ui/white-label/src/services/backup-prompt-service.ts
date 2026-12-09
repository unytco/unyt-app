import { Signal } from "@tnesh-stack/signals";
import { invoke } from "@tauri-apps/api/core";
import { BACKEND_COMMANDS, type BackupStatus } from "../types/runtime";
import { isTauriContext } from "../utils/conts";

/**
 * Where the backup prompt stands in this run:
 * - `unresolved`: the start has not checked yet.
 * - `checking`: a check waits for its backup_status reply.
 * - `required`: this account has no backup, so the prompt asks for one.
 * - `clear`: nothing to ask now. The next trigger checks again.
 * - `ended`: a save, or a failure that no folder fixes, ended the prompt. The app asks no more in
 *   this run, even when the backend could not record the save or a check was in flight across it.
 */
type Phase = "unresolved" | "checking" | "required" | "clear" | "ended";

class BackupPromptService {
  // Only Tauri has a keystore to back up, so only its start has a check to wait for.
  private readonly _phase = new Signal.State<Phase>(isTauriContext() ? "unresolved" : "clear");
  private _inFlight = 0;

  readonly required = new Signal.Computed(() => this._phase.get() === "required");

  hasPassphrase = false;

  /** True while the Export Agent Key dialog is on screen. */
  readonly shown = new Signal.State(false);

  /** The setup wizard's overlay would cover the prompt, so the wizard waits until the prompt has
   * nothing left to ask and its dialog has closed. */
  readonly holdsWizard = new Signal.Computed(() => {
    const phase = this._phase.get();
    return (
      phase === "unresolved" || phase === "checking" || phase === "required" || this.shown.get()
    );
  });

  /** The start's own check, once per run. A start with no network shows the Agent Key screen,
   * and its Continue checks instead. */
  async checkAtStart(hasNetwork: boolean): Promise<void> {
    if (this._phase.get() !== "unresolved") return;
    this._phase.set("clear");
    if (hasNetwork) await this.check();
  }

  async check(): Promise<void> {
    if (!isTauriContext() || this._phase.get() === "ended") return;
    this._inFlight++;
    if (this._phase.get() !== "required") this._phase.set("checking");
    const status = await invoke<BackupStatus>(BACKEND_COMMANDS.BACKUP_STATUS).catch(e => {
      console.error(
        "[backup-prompt] backup_status failed, so the prompt waits for its next trigger:",
        e
      );
      return null;
    });
    this._inFlight--;
    const phase = this._phase.get();
    if (phase === "ended") return;
    if (status && !status.backed_up) {
      this.hasPassphrase = status.has_passphrase;
      this._phase.set("required");
    } else if (phase === "checking" && this._inFlight === 0) {
      this._phase.set("clear");
    }
  }

  end(): void {
    this._phase.set("ended");
  }
}

export const backupPrompt = new BackupPromptService();
