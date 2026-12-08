import { LitElement, css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { invoke } from "@tauri-apps/api/core";
import { getCopy } from "../../copy/copy";
import {
  BACKEND_COMMANDS,
  RUNTIME_STATUS,
  commandErrorKind,
  type AccountStatus,
  type RestoreFailure,
  type RestoreProgress,
} from "../../types/runtime";
import "./account-check-view";
import "./account-restoring-view";

const ASK_AFTER_SECS = 120;

const FAILURE_LINES: Record<RestoreFailure, () => string> = {
  unreachable: () => getCopy("restore-failed-unreachable"),
  install: () => getCopy("restore-failed-install"),
  warranted: () => getCopy("restore-failed-warranted"),
};

/** A failure or history line stays through the countdown and waiting updates of its screen,
 * and goes with the screen. */
function screenOf(s: AccountStatus): string {
  switch (s.status) {
    case RUNTIME_STATUS.ACCOUNT_CHECK:
      return `${s.status}:${s.data.state}`;
    case RUNTIME_STATUS.RESTORING:
      return `${s.status}:${s.data.step}`;
    case RUNTIME_STATUS.RESTORE_FAILED:
      return `${s.status}:${s.data.reason}`;
  }
}

@customElement("account-status-view")
export class AccountStatusView extends LitElement {
  @property({ type: Object }) status!: AccountStatus;

  @state() private _busy = false;
  @state() private _failedOn: string | null = null;
  @state() private _historyReturnedOn: string | null = null;
  /** The wait at the last "keep checking", from which restoring-02 waits 2 minutes again. */
  @state() private _keptCheckingAt = 0;
  /** RestoreFailed names no step, so the card marks the step of the last Restoring status. */
  private _lastStep: RestoreProgress = "joining";

  override willUpdate() {
    const screen = screenOf(this.status);
    if (this._failedOn !== screen) this._failedOn = null;
    if (this._historyReturnedOn !== screen) this._historyReturnedOn = null;
    if (this.status.status !== RUNTIME_STATUS.RESTORING) return;
    const { step, waiting_secs } = this.status.data;
    this._lastStep = step;
    if (waiting_secs < this._keptCheckingAt) this._keptCheckingAt = 0;
  }

  /** Resolves to the kind of a failure, or null. Every kind but `refusal` shows the failure line. */
  private async _send(command: string, refusal?: string): Promise<string | null> {
    if (this._busy) return null;
    const screen = screenOf(this.status);
    this._busy = true;
    this._failedOn = null;
    try {
      await invoke(command);
      return null;
    } catch (e) {
      console.error(`[account-status-view] ${command} failed on ${screen}:`, e);
      const kind = commandErrorKind(e);
      if (kind !== refusal) this._failedOn = screen;
      return kind;
    } finally {
      this._busy = false;
    }
  }

  private _checkAgain = () => this._send(BACKEND_COMMANDS.CHECK_ACCOUNT_AGAIN);
  private _retry = () => this._send(BACKEND_COMMANDS.RETRY_ACCOUNT_RESTORE);
  private _startOver = () => this._send(BACKEND_COMMANDS.ABANDON_ACCOUNT_RESTORE);
  private _joinFresh = async () => {
    const screen = screenOf(this.status);
    const kind = await this._send(BACKEND_COMMANDS.JOIN_FRESH_AFTER_RESTORE, "history_returned");
    if (kind === "history_returned") this._historyReturnedOn = screen;
  };
  private _quit = () => this._send(BACKEND_COMMANDS.QUIT_APP);

  override render() {
    const s = this.status;
    const error = this._failedOn === null ? "" : getCopy("account-action-failed");
    switch (s.status) {
      case RUNTIME_STATUS.ACCOUNT_CHECK:
        return html`<account-check-view
          .state=${s.data.state}
          .secs=${s.data.next_attempt_in_secs}
          .error=${error}
          ?busy=${this._busy}
          @account-check-again=${this._checkAgain}
          @account-quit=${this._quit}
        ></account-check-view>`;
      case RUNTIME_STATUS.RESTORING: {
        const { step, waiting_secs, chain_returned, network_name } = s.data;
        const historyReturned = this._historyReturnedOn !== null;
        const asking =
          step === "downloading" &&
          !chain_returned &&
          !historyReturned &&
          waiting_secs - this._keptCheckingAt >= ASK_AFTER_SECS;
        return html`<account-restoring-view
          .step=${step}
          ?asking=${asking}
          .network=${network_name ?? getCopy("this-network")}
          .notice=${historyReturned ? getCopy("restore-history-returned") : ""}
          .error=${error}
          ?busy=${this._busy}
          @restore-keep-checking=${() => {
            this._keptCheckingAt = waiting_secs;
            this._failedOn = null;
          }}
          @restore-join-fresh=${this._joinFresh}
        ></account-restoring-view>`;
      }
      case RUNTIME_STATUS.RESTORE_FAILED:
        return html`<account-restoring-view
          .step=${this._lastStep}
          failed
          .reason=${FAILURE_LINES[s.data.reason]()}
          .canRetry=${s.data.reason !== "warranted"}
          .error=${error}
          ?busy=${this._busy}
          @restore-retry=${this._retry}
          @restore-start-over=${this._startOver}
        ></account-restoring-view>`;
    }
  }

  static override styles = css`
    :host {
      display: contents;
    }
  `;
}
