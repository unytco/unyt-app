import { LitElement, html, css, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { Signal, SignalWatcher } from "@tnesh-stack/signals";
import { encodeHashToBase64 } from "@holochain/client";
import { networkManager } from "../../services/client/network-manager";
import { saveJoinEmail, savedJoinEmail } from "../../services/voucher-service";
import {
  isSecureJoiningServiceUrl,
  joiningService,
  type ProvisionResponse,
} from "../../services/client/joining-service";
import { migrationModeService } from "../../services/migration-mode-service";
import type { InstallNetworkAppResult } from "../../types/runtime";
import {
  migrationOptions,
  requestMigration,
  type MigrationPackage,
} from "../../services/migration-open-service";
import { formatBalance } from "../../services/migration-close-service";
import { sharedVars } from "../../styles/global-vars";
import { BackPressController } from "../../utils/back-press";
import { migrationCardStyles } from "../../styles/migration-card.styles";
import {
  decodeNetworkJoiningInfo,
  type NetworkJoiningInfo,
} from "../../utils/network-joining-info";
import {
  clearPendingJoin,
  readPendingJoin,
  readResumableJoin,
  type PendingJoin,
  type ResumableJoin,
} from "../../utils/pending-join-store";
import { fillCopy, getCopy } from "../../copy/copy";
import "../runtime/joining-view";
import "@shoelace-style/shoelace/dist/components/spinner/spinner.js";

/** Cap the pre-install migration check. Sized to the router's full failover
 * budget — it may walk several notary daemons, each doing a slow DHT read —
 * so this is generous; a stall falls back to a retryable notice, never an
 * indefinite spinner (and never the W9 new-vs-migrating fork). */
const MIGRATION_CHECK_TIMEOUT_MS = 60_000;

/** Fork-card notice when the router can't be reached for the pre-install check
 * (options lookup OR the notary read) — retryable trouble, never a "no migration"
 * answer, so it lands on the fork with both paths clickable and "check again" as
 * the retry. Nothing installs. */
const migrationUnavailableNotice = () => getCopy("migration-info-unavailable");

/** The join flow's migration sub-state (W8/W9): checked BEFORE anything is
 * installed; `restore`, `fork`, and `warranted` wait for the user's explicit
 * choice. Recoverable trouble (service failure, a failed install) lands on the
 * SAME `fork` decision card as a definitive no-record — with a cause-specific
 * notice — so the user is never locked out: both "join fresh" and "check again"
 * stay available, and "check again" doubles as the retry. A `warranted`
 * predecessor is terminal, though — it can't be migrated — so it lands on its
 * own card offering only a fresh join (no migrate question, no re-check). */
type MigrationCheckState = "idle" | "checking" | "restore" | "fork" | "warranted";

/** How long a join may run with the dialog's exits away. Above the backend's caps on a join's
 * slowest steps: 90 s for the install (INSTALL_APP_TIMEOUT, src-tauri/src/joining/mod.rs) and
 * 30 s for each joining-service request. */
const JOIN_ATTEMPT_TIMEOUT_MS = 120_000;

/** Join attempts no dialog is watching any more (past their deadline, or left during an
 * approval wait) that have not settled yet, and how many of them are restores. No join starts
 * until they have: a second install racing the first can install the network twice. Module
 * scope, so a dialog recreated by leaving the dashboard and coming back honours it too. */
const unsettledJoins = new Signal.State({ count: 0, restores: 0 });

function countUnsettled(delta: 1 | -1, restore: boolean) {
  const { count, restores } = unsettledJoins.get();
  unsettledJoins.set({ count: count + delta, restores: restores + (restore ? delta : 0) });
}

type JoinOutcome =
  | { kind: "joined"; result: InstallNetworkAppResult }
  | { kind: "verify" }
  | { kind: "failed"; error: unknown };

/** What finishing a join needs, captured when it starts: a late success must not read a
 * dialog the user has since closed or reused. */
interface JoinContext {
  name: string;
  joiningServiceUrl: string | undefined;
  pkg: MigrationPackage | null;
  toDnaB64: string;
  fromDnaB64: string;
}

interface JoinAttempt {
  context: JoinContext;
  run: () => Promise<Exclude<JoinOutcome, { kind: "failed" }>>;
  onFailure: (error: unknown) => void;
}

@customElement("network-join-dialog")
export class NetworkJoinDialog extends SignalWatcher(LitElement) {
  @property({ type: Boolean, reflect: true }) open = false;
  @property({ type: String }) offeredCode = "";

  private _back = new BackPressController(
    this,
    () => this.open,
    () => this._close()
  );

  @state() private _phase: "form" | "joining" = "form";
  @state() private _code = "";
  @state() private _decoded: NetworkJoiningInfo | null = null;
  @state() private _decodeError = "";
  @state() private _isSubmitting = false;
  @state() private _error = "";
  @state() private _resumeFrom: PendingJoin | null = null;
  @state() private _prefillEmail = "";

  // Pre-install migration check
  @state() private _migration: MigrationCheckState = "idle";
  /** Cause line on the fork card; empty = the plain "no record found yet". */
  @state() private _forkNotice = "";
  private _migrationPkg: MigrationPackage | null = null;
  private _migrationToDnaB64 = "";
  /** The predecessor the router named, so the restore can carry that network's contacts forward. */
  private _migrationFromDnaB64 = "";
  // Bumped per check run so a timed-out check can disown its late resolution
  // (the underlying HTTP call can't be cancelled, only ignored).
  private _checkRun = 0;
  private _checkTimer: ReturnType<typeof setTimeout> | null = null;
  // Bumped when a join attempt starts and when the dialog stops watching it, so the attempt's
  // settle knows whether the screen is still its own.
  private _joinRun = 0;
  private _joinTimer: ReturnType<typeof setTimeout> | null = null;
  private _joinRestoring = false;
  /** The attempt still running on screen past its deadline, so its settle can land here. */
  private _stillRunning: number | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("keydown", this._onKeyDown);
  }

  override disconnectedCallback(): void {
    document.removeEventListener("keydown", this._onKeyDown);
    this._clearCheckTimer();
    // A join leaving with its dialog keeps running; count it until it settles.
    this._disownJoin();
    super.disconnectedCallback();
  }

  private _onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && this.open) this._close();
  };

  private get _joinLocked(): boolean {
    return unsettledJoins.get().count > 0;
  }

  /** A join waiting on an approver is waiting on a person, not a request: it keeps its exits
   * and runs no deadline. */
  private get _awaitingApproval(): boolean {
    return this._isSubmitting && joiningService.polling.get();
  }

  private get _exitsHidden(): boolean {
    return this._isSubmitting && !this._awaitingApproval;
  }

  private get _insecureService(): boolean {
    const url = this._decoded?.joiningServiceUrl;
    return !!url && !isSecureJoiningServiceUrl(url);
  }

  override willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("open") && this.open && this._phase !== "joining") {
      const resumable = readResumableJoin(hash => networkManager.findByDnaHash(hash) !== undefined);
      if (resumable) this._enterResume(resumable);
    }
    if (
      (changed.has("open") || changed.has("offeredCode")) &&
      this.open &&
      this._phase === "form" &&
      this._code === "" &&
      this.offeredCode
    ) {
      this._setCode(this.offeredCode);
    }
    if (!this._isSubmitting) return;
    if (this._awaitingApproval) this._clearJoinTimer();
    else if (this._joinTimer === null) this._armJoinTimer();
  }

  private _armJoinTimer() {
    const run = this._joinRun;
    this._joinTimer = setTimeout(() => {
      this._joinTimer = null;
      if (run !== this._joinRun) return;
      this._disownJoin();
      this._stillRunning = run;
    }, JOIN_ATTEMPT_TIMEOUT_MS);
  }

  private _clearJoinTimer() {
    if (this._joinTimer !== null) {
      clearTimeout(this._joinTimer);
      this._joinTimer = null;
    }
  }

  /** Stop watching the running attempt. It keeps running, and its settle reads as late, but
   * it may not wait on an approver: no one is left to cancel that wait. */
  private _disownJoin() {
    if (!this._isSubmitting) return;
    this._clearJoinTimer();
    this._joinRun++;
    countUnsettled(1, this._joinRestoring);
    this._isSubmitting = false;
    joiningService.refusePolling(true);
    if (joiningService.polling.get()) joiningService.reset();
  }

  /** Skips the code entry and the migration check: the recorded join already went through both. */
  private _enterResume({ pending, decoded }: ResumableJoin) {
    this._resetForm();
    this._code = pending.joiningCode;
    this._decoded = decoded;
    this._migrationPkg = pending.migration?.package ?? null;
    this._migrationFromDnaB64 = pending.migration?.fromDnaB64 ?? "";
    this._migrationToDnaB64 = pending.migration?.toDnaB64 ?? "";
    this._resumeFrom = pending;
    this._phase = "joining";
  }

  private _joinRecord(): Pick<PendingJoin, "joiningCode" | "migration"> {
    const pkg = this._migrationPkg;
    return {
      joiningCode: this._code.trim(),
      ...(pkg
        ? {
            migration: {
              package: pkg,
              fromDnaB64: this._migrationFromDnaB64,
              toDnaB64: this._migrationToDnaB64,
            },
          }
        : {}),
    };
  }

  private async _fillMigrationEmail() {
    const from = this._migrationFromDnaB64;
    if (!from) return;
    const email = await savedJoinEmail(from);
    if (email && from === this._migrationFromDnaB64) this._prefillEmail = email;
  }

  private _clearCheckTimer() {
    if (this._checkTimer !== null) {
      clearTimeout(this._checkTimer);
      this._checkTimer = null;
    }
  }

  static override styles = [
    sharedVars,
    migrationCardStyles,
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
        position: relative;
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

      .dialog-close {
        position: absolute;
        top: 12px;
        right: 12px;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 28px;
        height: 28px;
        padding: 0;
        background: transparent;
        border: none;
        border-radius: 6px;
        color: rgba(255, 255, 255, 0.5);
        font-size: 16px;
        line-height: 1;
        cursor: pointer;
        transition:
          color 0.2s,
          background 0.2s;
      }

      .dialog-close:hover {
        color: #fff;
        background: rgba(255, 255, 255, 0.1);
      }

      h2 {
        margin: 0 0 8px;
        font-size: 20px;
        font-weight: 600;
        color: #fff;
      }

      /* Keeps the gap below .desc while .desc is hidden. */
      h2 + .invite-section {
        margin-top: 20px;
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

      .form-field textarea {
        background: rgba(0, 0, 0, 0.3);
        border: 1px solid rgba(255, 255, 255, 0.15);
        border-radius: 6px;
        padding: 10px 14px;
        font-size: 13px;
        font-family: monospace;
        color: #fff;
        outline: none;
        resize: vertical;
        min-height: 80px;
        transition: border-color 0.2s;
      }

      .form-field textarea:focus {
        border-color: #084fa2;
      }

      .form-field textarea::placeholder {
        color: rgba(255, 255, 255, 0.35);
      }

      .preview-card {
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 8px;
        padding: 16px;
        margin-bottom: 16px;
      }

      .preview-label {
        font-size: 11px;
        color: rgba(255, 255, 255, 0.5);
        text-transform: uppercase;
        letter-spacing: 0.5px;
        margin-bottom: 8px;
      }

      .preview-row {
        display: flex;
        justify-content: space-between;
        padding: 4px 0;
        font-size: 13px;
      }

      .preview-key {
        color: rgba(255, 255, 255, 0.6);
      }

      .preview-value {
        color: #fff;
        font-family: monospace;
        font-size: 12px;
        max-width: 250px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .preview-value.whole {
        white-space: normal;
        word-break: break-all;
        text-align: right;
      }

      @media (max-width: 425px) {
        .dialog-close {
          top: 4px;
          right: 4px;
          width: 44px;
          height: 44px;
        }

        .preview-value {
          min-width: 0;
          white-space: normal;
          word-break: break-all;
          text-align: right;
        }
      }

      .preview-card .error-msg {
        margin: 8px 0 0;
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

      .error-msg {
        color: #ff4d4d;
        font-size: 13px;
        margin-bottom: 12px;
      }

      .decode-error {
        color: #ff8c42;
        font-size: 12px;
        margin-top: 4px;
      }

      .migration-card.center {
        text-align: center;
      }

      /* The decision card carries the moment — give the found state weight. */
      .migration-card.found {
        border-color: rgba(64, 196, 132, 0.45);
        background: rgba(64, 196, 132, 0.08);
      }

      /* The warranted card is a terminal dead-end (can't migrate) — a muted
         amber accent (the same warn tone as .fork-notice) marks it at a glance,
         parallel to the green .found card. Amber, not red: a limitation, not an
         error. */
      .migration-card.warning {
        border-color: rgba(255, 180, 84, 0.4);
        background: rgba(255, 180, 84, 0.07);
      }

      /* The "found" card keeps its success-green heading tone; size and weight
         come from .card-heading. */
      .found-headline {
        color: #5fd9a2;
      }

      /* The warranted card's heading takes the warn tone (size/weight still
         from .card-heading) so its terminal nature reads immediately. */
      .warning-headline {
        color: #ffb454;
      }

      .found-sub {
        margin-bottom: 12px;
      }

      /* Cause line on the decision card (service trouble, a failed install) —
         a warning tone, not an error dead-end: both paths below stay clickable
         and "check again" doubles as the retry. Sits as supporting text
         beneath the fork question. */
      .fork-notice {
        font-size: 13px;
        font-weight: 500;
        color: #ffb454;
        margin-bottom: 12px;
      }

      .balance-rows {
        margin-bottom: 8px;
      }

      /* Invite section recedes once the migration check owns the flow. */
      .invite-section.settled {
        opacity: 0.45;
        pointer-events: none;
      }
    `,
  ];

  private _handleCodeInput(e: Event) {
    this._setCode((e.target as HTMLTextAreaElement).value);
  }

  private _setCode(code: string) {
    this._code = code;
    this._decodeError = "";
    this._decoded = null;

    if (this._code.trim().length > 10) {
      try {
        this._decoded = decodeNetworkJoiningInfo(this._code.trim());
      } catch {
        this._decodeError = getCopy("joining-code-invalid");
      }
    }
  }

  /** Join is migration-aware: BEFORE anything is installed, ask the migration
   * service whether this account has a close record to restore on this DNA.
   * Found → W8 restore confirmation; definitively not found → the W9
   * new-vs-migrating choice; transient failure → retry notice (never W9).
   * Nothing installs until the user's path is settled. */
  private async _handleJoin() {
    if (migrationModeService.guardAction()) return;
    if (!this._decoded) {
      this._error = getCopy("joining-code-required");
      return;
    }
    await this._runMigrationCheck();
  }

  private async _runMigrationCheck() {
    if (this._joinLocked) return;
    const decoded = this._decoded!;
    this._migration = "checking";
    this._forkNotice = "";
    this._stillRunning = null;
    this._error = "";
    const run = ++this._checkRun;
    this._clearCheckTimer();
    const timeout = new Promise<"timeout">(resolve => {
      this._checkTimer = setTimeout(() => resolve("timeout"), MIGRATION_CHECK_TIMEOUT_MS);
    });
    try {
      // The check COMPUTES an outcome; all state changes (and the install for
      // the fresh-join path) are applied HERE, only after winning the race —
      // a timed-out/disowned check can neither overwrite the timeout notice
      // nor install/dispatch behind the user's back.
      const outcome = await Promise.race([this._checkMigration(decoded), timeout]);
      if (run !== this._checkRun) return; // superseded by a newer run
      if (outcome === "timeout") {
        this._forkNotice = getCopy("migration-check-slow");
        this._migration = "fork";
        return;
      }
      switch (outcome.kind) {
        case "proceed":
          this._migration = "idle";
          await this._proceedJoin(null);
          break;
        case "restore":
          this._migrationPkg = outcome.pkg;
          this._migration = "restore";
          break;
        case "fork":
          this._forkNotice = outcome.notice ?? "";
          this._migration = "fork";
          break;
        case "warranted":
          this._migration = "warranted";
          break;
      }
    } catch (e) {
      // An unexpected rejection inside the check (e.g. ensureAgentKey's keystore
      // call) settles the race before the timeout can — land on the recoverable
      // fork with a cause line, never stall forever on the checking spinner (the
      // guarantee MIGRATION_CHECK_TIMEOUT_MS documents). Nothing installs.
      if (run !== this._checkRun) return;
      console.error("[network-join] migration check failed:", e);
      this._forkNotice = migrationUnavailableNotice();
      this._migration = "fork";
    } finally {
      if (run === this._checkRun) this._clearCheckTimer();
    }
  }

  /** The check itself — pure computation, no state writes (see the race in
   * `_runMigrationCheck`). Resolves to the outcome the caller applies. */
  private async _checkMigration(
    decoded: NetworkJoiningInfo
  ): Promise<
    | { kind: "proceed" }
    | { kind: "restore"; pkg: MigrationPackage }
    | { kind: "fork"; notice?: string }
    | { kind: "warranted" }
  > {
    const toDnaB64 = encodeHashToBase64(decoded.originalDnaHash);
    this._migrationToDnaB64 = toDnaB64;
    const options = await migrationOptions(toDnaB64);
    if (options.kind === "transient") {
      // Router trouble looking up the predecessor is NOT "no migration": land on
      // the fork with a retry notice — never a silent fresh install past a down
      // router (which would lose a carried-forward account's W8 restore).
      return { kind: "fork", notice: migrationUnavailableNotice() };
    }
    if (options.kind === "none") {
      // Definitive healthy answer with no predecessor (chain root or detection
      // unconfigured) — a plain, fresh join.
      return { kind: "proceed" };
    }
    this._migrationFromDnaB64 = options.predecessor.from_dna_hash;
    const agentKey = await networkManager.ensureAgentKey();
    if (!agentKey) {
      return { kind: "fork", notice: getCopy("account-key-unavailable") };
    }
    // `from` is omitted — the router discovers the source that closed toward `to`.
    const result = await requestMigration(toDnaB64, agentKey);
    switch (result.kind) {
      case "package":
        return { kind: "restore", pkg: result.package };
      case "no_close_found":
        // Definitive answer from a healthy notary — the user decides (W9).
        return { kind: "fork" };
      case "warranted":
        // Terminal — a warranted predecessor CAN'T be migrated, so this is not
        // a fork: no migrate-vs-new question, and re-checking is futile.
        return { kind: "warranted" };
      case "transient":
        // Service trouble is NOT "no record" — the cause line says so, while
        // both paths stay clickable (the user decides; nothing installs).
        return { kind: "fork", notice: migrationUnavailableNotice() };
      case "error":
        return { kind: "fork", notice: result.message };
    }
  }

  /** W8 confirm: install the network and restore — the package rides the
   * install as the alliance role's `init_properties`, so the DNA's `init` opens
   * the migrated chain at genesis (no post-install zome call). */
  private async _confirmRestore() {
    await this._proceedJoin(this._migrationPkg);
  }

  /** W9 "I'm new": a fresh join — nothing to restore. */
  private async _joinFresh() {
    await this._proceedJoin(null);
  }

  /** The actual join/install, deferred until the migration question is
   * settled. `pkg` (if any) is attached to the joined event for the shell.
   *
   * Reconnect runs first when the agent already holds a key (JOINING_SERVICE_API.md,
   * docs/client-integration branch, §4.1: agent key present, hApp not installed).
   * An interrupted install, or a network that requires interactive auth
   * for a fresh join but not for one already joined, recovers silently
   * this way, before the auth gate below ever asks the user for anything. A
   * brand new key has nothing to recover, so this is skipped for it. */
  private async _proceedJoin(pkg: MigrationPackage | null) {
    this._migrationPkg = pkg;
    const decoded = this._decoded!;
    const code = this._code.trim();
    await this._attemptJoin({
      context: this._joinContext(pkg),
      run: async () => {
        const existingAgentKey = networkManager.agentKey;
        if (existingAgentKey && decoded.joiningServiceUrl) {
          const recovered = await networkManager.tryReconnect(
            decoded.joiningServiceUrl,
            existingAgentKey,
            decoded.happId
          );
          if (recovered) {
            const result = await networkManager.installApp(
              decoded.name,
              decoded.networkSeed,
              decoded.properties,
              recovered,
              decoded.joiningServiceUrl,
              pkg ?? undefined,
              decoded.happId
            );
            return { kind: "joined", result };
          }
        }

        const { needsInteractiveAuth } = await networkManager.checkJoiningAuth(
          decoded.joiningServiceUrl,
          decoded.happId
        );
        if (needsInteractiveAuth) return { kind: "verify" };
        return { kind: "joined", result: await networkManager.joinApp(code, pkg ?? undefined) };
      },
      onFailure: e => {
        // Back to the decision card with a cause line, never a dead-end error pane
        // or a raw transport error; the full error goes to the console.
        console.error("[network-join] join/install attempt failed:", e);
        this._forkNotice = pkg ? getCopy("migration-join-failed") : getCopy("join-network-failed");
        this._migration = "fork";
      },
    });
  }

  private async _handleProvisionReady(e: CustomEvent) {
    if (migrationModeService.guardAction()) return;
    // A provision can land after the join it belongs to was closed or sent back to the form.
    if (!this.open || this._phase !== "joining") {
      console.warn(
        "[network-join] a provision arrived for a join no longer on screen, ignoring it"
      );
      return;
    }
    if (this._resumeFrom && !readPendingJoin()) {
      console.warn(
        "[network-join] the resumed join was installed elsewhere, not installing it again"
      );
      this._close();
      return;
    }
    const provision: ProvisionResponse = e.detail.provision;
    const decoded = this._decoded!;
    const pkg = this._migrationPkg;
    await this._attemptJoin({
      context: this._joinContext(pkg),
      run: async () => {
        const result = await networkManager.installApp(
          decoded.name,
          decoded.networkSeed,
          decoded.properties,
          provision,
          decoded.joiningServiceUrl,
          pkg ?? undefined,
          decoded.happId
        );
        return { kind: "joined", result };
      },
      onFailure: e => {
        console.error("[network-join] provisioned install failed:", e);
        this._error = (e as { message?: string })?.message || getCopy("join-network-failed-short");
        this._resumeFrom = null;
        this._phase = "form";
      },
    });
  }

  private _joinContext(pkg: MigrationPackage | null): JoinContext {
    return {
      name: this._decoded?.name ?? "",
      joiningServiceUrl: this._decoded?.joiningServiceUrl,
      pkg,
      toDnaB64: this._migrationToDnaB64,
      fromDnaB64: this._migrationFromDnaB64,
    };
  }

  /** Run one join or install. While it runs within its deadline the dialog has no exits;
   * past the deadline the exits come back beside a still-running notice, and no other join
   * starts until this one settles. Whenever it settles, a success completes the join. */
  private async _attemptJoin(attempt: JoinAttempt) {
    if (this._joinLocked || this._isSubmitting) return;
    const run = ++this._joinRun;
    this._stillRunning = null;
    this._joinRestoring = attempt.context.pkg !== null;
    this._isSubmitting = true;
    this._error = "";
    this._armJoinTimer();

    let outcome: JoinOutcome;
    try {
      outcome = await attempt.run();
      if (outcome.kind === "joined") {
        const { joiningServiceUrl, pkg, fromDnaB64 } = attempt.context;
        await saveJoinEmail(
          outcome.result.installed_app_id,
          joiningServiceUrl,
          pkg ? fromDnaB64 : undefined
        );
      }
    } catch (error) {
      outcome = { kind: "failed", error };
    }

    if (run === this._joinRun) {
      this._clearJoinTimer();
      this._isSubmitting = false;
      this._landJoin(outcome, attempt);
      return;
    }

    countUnsettled(-1, attempt.context.pkg !== null);
    joiningService.refusePolling(false);
    if (outcome.kind === "joined") {
      this._completeJoin(outcome.result, attempt.context);
    } else if (this._stillRunning === run) {
      this._stillRunning = null;
      this._landJoin(outcome, attempt);
    } else {
      console.error("[network-join] a join no dialog was watching ended without joining:", outcome);
    }
  }

  private _landJoin(outcome: JoinOutcome, attempt: JoinAttempt) {
    switch (outcome.kind) {
      case "joined":
        this._completeJoin(outcome.result, attempt.context);
        break;
      case "verify":
        this._phase = "joining";
        void this._fillMigrationEmail();
        break;
      case "failed":
        attempt.onFailure(outcome.error);
        break;
    }
  }

  private _completeJoin(result: unknown, context: JoinContext) {
    const detail = {
      ...(result as Record<string, unknown>),
      // Restore path: the package already rode the install as init_properties, so
      // the shell only needs the target DNA hash to mark it migrated once `init`
      // has opened the chain.
      migrationToDnaB64: context.pkg ? context.toDnaB64 : undefined,
      migrationFromDnaB64: context.pkg ? context.fromDnaB64 : undefined,
    };
    if (!this.isConnected) {
      // No listener can hear the event any more; installApp has already refreshed the list.
      console.error(
        `[network-join] "${context.name}" was joined after its dialog left the page. It is in ` +
          "the network list but was not opened" +
          (context.pkg ? `, and its migration into ${context.toDnaB64} was not finished.` : ".")
      );
      return;
    }
    this._resetForm();
    this.dispatchEvent(
      new CustomEvent("network-joined", {
        detail,
        bubbles: true,
        composed: true,
      })
    );
  }

  private _handleBackToForm() {
    joiningService.reset();
    clearPendingJoin();
    this._resumeFrom = null;
    this._phase = "form";
  }

  private _resetForm() {
    this._phase = "form";
    this._code = "";
    this._decoded = null;
    this._decodeError = "";
    this._error = "";
    this._migration = "idle";
    this._forkNotice = "";
    this._migrationPkg = null;
    this._migrationToDnaB64 = "";
    this._migrationFromDnaB64 = "";
    this._stillRunning = null;
    this._resumeFrom = null;
    this._prefillEmail = "";
    this._checkRun++; // disown any in-flight check
    this._clearCheckTimer();
  }

  private _close() {
    if (this._exitsHidden) return;
    if (this._awaitingApproval) this._disownJoin();
    if (this._phase === "joining") {
      joiningService.reset();
    }
    // Closing keeps the pending-join record, so the next start resumes the join rather than
    // sending a new email. Only the verification step's Cancel ends it.
    this._resumeFrom = null;
    this._phase = "form";
    this._stillRunning = null;
    // Leave any in-flight migration check behind (disowned) and clear its UI.
    this._checkRun++;
    this._clearCheckTimer();
    this._migration = "idle";
    this._forkNotice = "";
    this._migrationPkg = null;
    this._migrationFromDnaB64 = "";
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  override render() {
    if (!this.open) return nothing;

    // No outside-click dismiss: an accidental backdrop click would discard a
    // migration decision. Only ✕, Escape or an in-card Cancel close the dialog, and
    // none of them does while a join is in flight.
    return html`
      <div class="overlay">
        <div class="dialog">
          ${this._exitsHidden
            ? nothing
            : html`<button
                class="dialog-close"
                data-testid="unyt-join-close"
                aria-label=${getCopy("close")}
                title=${getCopy("close")}
                @click=${this._close}
              >
                ✕
              </button>`}
          ${this._phase === "joining" && !this._joinLocked
            ? this._renderJoiningPhase()
            : this._renderForm()}
        </div>
      </div>
    `;
  }

  private _renderForm() {
    const inviteSettled = this._migration !== "idle" && !this._joinLocked;
    return html`
      <h2>${getCopy("join-unyt-network")}</h2>
      ${this.offeredCode && this._code === this.offeredCode
        ? nothing
        : html`<p class="desc">${getCopy("join-network-desc")}</p>`}

      <div class=${inviteSettled ? "invite-section settled" : "invite-section"}>
        <div class="form-field">
          <label>${getCopy("joining-code")}</label>
          <textarea
            placeholder=${getCopy("joining-code-placeholder")}
            .value=${this._code}
            ?disabled=${inviteSettled || this._isSubmitting || this._joinLocked}
            @input=${this._handleCodeInput}
          ></textarea>
          ${this._decodeError
            ? html`<span class="decode-error">${this._decodeError}</span>`
            : nothing}
        </div>

        ${this._decoded ? this._renderPreview(this._decoded) : nothing}
      </div>
      ${this._error ? html`<div class="error-msg">${this._error}</div>` : nothing}
      ${this._joinLocked ? this._renderStillRunning() : this._renderMigrationPane()}
    `;
  }

  /** A join past its deadline that has not settled yet: the in-flight view with its exits
   * back, and none of the choices that led to it. */
  private _renderStillRunning() {
    const restoring = unsettledJoins.get().restores > 0;
    return html`
      <div class="fork-notice" data-testid="unyt-join-still-running">
        ${getCopy("join-still-running")}
      </div>
      <div class="btn-row">
        <button class="btn secondary" data-testid="unyt-join-cancel" @click=${this._close}>
          ${getCopy("cancel")}
        </button>
        <button class="btn primary" data-testid="unyt-join-submit" disabled>
          ${restoring ? getCopy("completing") : getCopy("joining")}
        </button>
      </div>
    `;
  }

  /** The migration sub-state pane under the invite preview: checking spinner,
   * W8 restore card, W9 new-vs-migrating fork, or a retryable notice. `idle`
   * renders the plain Join controls. */
  private _renderMigrationPane() {
    switch (this._migration) {
      case "checking":
        return html`
          <div class="migration-card center" data-testid="unyt-join-checking">
            <sl-spinner></sl-spinner>
            <p class="desc" style="margin: 8px 0 0;">
              ${fillCopy("migration-checking", {
                name: this._decoded?.name ?? getCopy("this-network"),
              })}
            </p>
          </div>
        `;
      case "restore": {
        const balance: Record<string, unknown> =
          (this._migrationPkg?.payload as any)?.closing_state?.closing_balance ?? {};
        const entries = Object.entries(balance);
        return html`
          <div class="migration-card found" data-testid="unyt-join-restore">
            <div class="card-heading found-headline">✓ ${getCopy("migration-found-headline")}</div>
            <p class="desc found-sub">${getCopy("migration-balance-restored")}</p>
            ${entries.length === 0
              ? html`<p class="desc">${getCopy("migration-no-balance-to-restore")}</p>`
              : html`<div class="balance-rows">
                  ${entries.map(
                    // Amounts only: the package carries no units, and the ones in reach are
                    // another network's, where the same index names a different unit.
                    ([unit, amount]) =>
                      html`<div class="preview-row">
                        <span class="preview-value">${formatBalance(amount as any, unit, [])}</span>
                      </div>`
                  )}
                </div>`}
            <div class="btn-row">
              ${this._exitsHidden
                ? nothing
                : html`<button
                    class="btn secondary"
                    data-testid="unyt-join-cancel"
                    @click=${this._close}
                  >
                    ${getCopy("cancel")}
                  </button>`}
              <button
                class="btn primary"
                data-testid="unyt-join-restore-confirm"
                ?disabled=${this._isSubmitting}
                @click=${this._confirmRestore}
              >
                ${this._isSubmitting ? getCopy("completing") : getCopy("complete-migration")}
              </button>
            </div>
            <p class="desc" style="margin: 8px 0 0;">${getCopy("migration-restore-explainer")}</p>
          </div>
        `;
      }
      case "fork":
        return html`
          <div class="migration-card" data-testid="unyt-join-fork">
            <div class="card-heading">${getCopy("migration-fork-question")}</div>
            ${this._forkNotice
              ? html`<div class="fork-notice" data-testid="unyt-join-fork-notice">
                  ${this._forkNotice}
                </div>`
              : html`<div class="found-line">
                  ${fillCopy("migration-no-record", {
                    name: this._decoded?.name ?? getCopy("this-network"),
                  })}
                </div>`}
            <div class="btn-row">
              <button
                class="btn secondary"
                data-testid="unyt-join-fresh"
                ?disabled=${this._isSubmitting}
                @click=${this._joinFresh}
              >
                ${this._isSubmitting ? getCopy("joining") : getCopy("migration-join-fresh")}
              </button>
              <button
                class="btn primary"
                data-testid="unyt-join-recheck"
                ?disabled=${this._isSubmitting}
                @click=${this._runMigrationCheck}
              >
                ${getCopy("migration-check-again")}
              </button>
            </div>
            <p class="desc" style="margin: 8px 0 0;">${getCopy("migration-fork-explainer")}</p>
          </div>
        `;
      case "warranted":
        return html`
          <div class="migration-card warning" data-testid="unyt-join-warranted">
            <div class="card-heading warning-headline" data-testid="unyt-join-warranted-notice">
              ${getCopy("migration-warranted")}
            </div>
            <div class="found-line">
              ${fillCopy("migration-warranted-join", {
                name: this._decoded?.name ?? getCopy("this-network"),
              })}
            </div>
            <div class="btn-row">
              <button
                class="btn primary"
                data-testid="unyt-join-warranted-fresh"
                ?disabled=${this._isSubmitting}
                @click=${this._joinFresh}
              >
                ${this._isSubmitting ? getCopy("joining") : getCopy("join-fresh")}
              </button>
            </div>
          </div>
        `;
      default:
        return html`
          <div class="btn-row">
            ${this._exitsHidden
              ? nothing
              : html`<button
                  class="btn secondary"
                  data-testid="unyt-join-cancel"
                  @click=${this._close}
                >
                  ${getCopy("cancel")}
                </button>`}
            <button
              class="btn primary"
              data-testid="unyt-join-submit"
              ?disabled=${this._isSubmitting || !this._decoded || this._insecureService}
              @click=${this._handleJoin}
            >
              ${this._isSubmitting ? getCopy("joining") : getCopy("join-network")}
            </button>
          </div>
        `;
    }
  }

  private _renderJoiningPhase() {
    return html`
      <joining-view
        embedded
        .agentKey=${this._resumeFrom?.agentKey ?? networkManager.agentKey}
        .joiningServiceUrl=${this._decoded?.joiningServiceUrl || ""}
        .happId=${this._decoded?.happId || ""}
        .resume=${this._resumeFrom !== null}
        .prefillEmail=${this._resumeFrom?.email ?? this._prefillEmail}
        .joinRecord=${this._joinRecord()}
        @joining-provision-ready=${this._handleProvisionReady}
      ></joining-view>
      ${this._error ? html`<div class="error-msg">${this._error}</div>` : nothing}
      ${this._exitsHidden
        ? nothing
        : html`<div class="btn-row" style="margin-top: 16px;">
            <button
              class="btn secondary"
              data-testid="unyt-join-back"
              @click=${this._handleBackToForm}
            >
              ${getCopy("cancel")}
            </button>
          </div>`}
    `;
  }

  private _renderPreview(info: NetworkJoiningInfo) {
    return html`
      <div class="preview-card">
        <div class="preview-label">${getCopy("network-preview")}</div>
        <div class="preview-row">
          <span class="preview-key">${getCopy("name")}</span>
          <span class="preview-value">${info.name}</span>
        </div>
        <div class="preview-row">
          <span class="preview-key">${getCopy("network-seed")}</span>
          <span class="preview-value">${info.networkSeed}</span>
        </div>
        <div class="preview-row">
          <span class="preview-key">${getCopy("dna-hash")}</span>
          <span class="preview-value whole" data-testid="unyt-join-dna-hash"
            >${encodeHashToBase64(info.originalDnaHash)}</span
          >
        </div>
        ${info.properties?.progenitor_pubkey
          ? html`
              <div class="preview-row">
                <span class="preview-key">${getCopy("progenitor")}</span>
                <span class="preview-value whole">${info.properties.progenitor_pubkey}</span>
              </div>
            `
          : nothing}
        ${info.properties?.joining_server_signer
          ? html`
              <div class="preview-row">
                <span class="preview-key">${getCopy("joining-signer")}</span>
                <span class="preview-value whole">${info.properties.joining_server_signer}</span>
              </div>
            `
          : nothing}
        ${info.joiningServiceUrl
          ? html`
              <div class="preview-row">
                <span class="preview-key">${getCopy("joining-service")}</span>
                <span class="preview-value">${info.joiningServiceUrl}</span>
              </div>
            `
          : nothing}
        ${this._insecureService
          ? html`<div class="error-msg" role="alert" data-testid="unyt-join-insecure-service">
              ${getCopy("joining-service-not-secure")}
            </div>`
          : nothing}
      </div>
    `;
  }
}
