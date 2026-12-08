import { LitElement, html, css, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { SignalWatcher } from "@tnesh-stack/signals";
import { invoke } from "@tauri-apps/api/core";
import { sharedVars } from "../../styles/global-vars";
import { runtimeComponentStyles, translucentOverlayStyles } from "../../styles/runtime-boot.styles";
import {
  BACKEND_COMMANDS,
  commandErrorKind,
  type InstallNetworkAppResult,
} from "../../types/runtime";
import { normalizeAllianceProperties } from "../../utils/network-joining-info";
import { maybeArg } from "../../utils/optional-arg";
import {
  joiningService,
  JoiningServiceError,
  POLLING_ABORTED,
  roleDnaModifiers,
  collectMembraneProofs,
  isRetryableJoiningError,
  type AuthMethod,
  type AuthMethodEntry,
  type AuthMethodGroup,
  type Challenge,
  type DiditWithEmailMetadata,
  type DiditWithEmailState,
  type JoiningServiceInfo,
  type ProvisionResponse,
  type ResumeResponse,
} from "../../services/client/joining-service";
import { networkManager, ROLE_NAME } from "../../services/client/network-manager";
import { recordJoinEmail, saveJoinEmail } from "../../services/voucher-service";
import { clearPendingJoin, type PendingJoin } from "../../utils/pending-join-store";
import { CopyController } from "../../utils/copy-controller";
import { fillCopy, getCopy } from "../../copy/copy";
import "../identicon/identicon-component";
import "@shoelace-style/shoelace/dist/components/tooltip/tooltip.js";

function isGroup(entry: AuthMethodEntry): entry is AuthMethodGroup {
  return typeof entry === "object" && "any_of" in entry;
}

function claimsForMethod(method: AuthMethod): string | null {
  switch (method) {
    case "email_code":
    case "didit_with_email":
      return "email";
    case "sms_code":
      return "phone";
    case "invite_code":
      return "invite_code";
    case "evm_signature":
      return "evm_address";
    case "solana_signature":
      return "solana_address";
    default:
      return null;
  }
}

interface SavedJoin {
  phase: "waiting_approval" | "verifying";
  session: string;
  claimedEmail: string;
}

const RESUME_BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000];

function refusalMessage(e: unknown): string {
  if (e instanceof JoiningServiceError && e.code === "timestamp_out_of_range") {
    return getCopy("device-clock-off");
  }
  return e instanceof Error ? e.message : String(e);
}

function waitBeforeAsking(e: JoiningServiceError, attempt: number): Promise<void> {
  const backoff = RESUME_BACKOFF_MS[Math.min(attempt, RESUME_BACKOFF_MS.length - 1)]!;
  return new Promise(resolve => setTimeout(resolve, Math.max(backoff, e.retryAfterMs ?? 0)));
}

const DIDIT_STATE_COPY: Record<DiditWithEmailState, string> = {
  link_sent: "didit-state-link-sent",
  in_progress: "didit-state-in-progress",
  in_review: "didit-state-in-review",
  declined: "didit-state-declined",
  expired: "didit-state-expired",
  approved: "didit-state-approved",
};

/** Includes a completed challenge: an approved verification stays on screen until the join is
 * ready. */
function diditChallenge(challenges: Challenge[] = []): Challenge | undefined {
  return challenges.find(c => c.type === "didit_with_email");
}

/** The joining service's own mask, so the app and the service name the address alike. */
function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return email;
  return `${local.length <= 2 ? local[0] : local.slice(0, 2)}***@${domain}`;
}

function formatCountdown(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function resendWaitMs(challenge: Challenge): number {
  const at = Date.parse(
    (challenge.metadata as Partial<DiditWithEmailMetadata> | undefined)?.resend_available_at ?? ""
  );
  return Number.isNaN(at) ? 0 : Math.max(0, at - Date.now());
}

function challengeToAnswer(challenges: Challenge[] = []): Challenge | undefined {
  return challenges.find(
    c =>
      !c.completed &&
      c.type !== "hc_auth_approval" &&
      c.type !== "agent_allow_list" &&
      c.type !== "delegated_verification"
  );
}

@customElement("joining-view")
export class JoiningView extends SignalWatcher(LitElement) {
  @property({ type: String }) agentKey = "";
  @property({ type: String }) joiningServiceUrl = "";
  /** The registered network's `happ_id`, if the joining code carried one.
   * Scopes discovery (`GET /v1/info/:happ_id`), `POST /v1/join`, and
   * `POST /v1/reconnect` to that network instead of the service's static one. */
  @property({ type: String }) happId = "";
  @property({ type: Boolean, reflect: true }) embedded = false;
  @property({ type: Boolean }) authOnly = false;
  /** Picks up the join a pending-join record describes instead of starting with the form. */
  @property({ type: Boolean }) resume = false;
  @property({ type: String }) prefillEmail = "";
  @property({ attribute: false }) joinRecord:
    | Pick<PendingJoin, "joiningCode" | "migration">
    | undefined;

  @state() private _claims: Record<string, string> = {};
  @state() private _verifyCode = "";
  @state() private _errorMessage = "";
  @state() private _isSubmitting = false;
  @state() private _resuming = false;
  @state() private _retrying = false;
  @state() private _resending = false;
  @state() private _resendNotice = "";
  @state() private _resendError = "";
  /** The hc-auth restart after a finished join failed. Try again restarts it, and keeps the
   * verified join instead of starting a new one. */
  @state() private _completionError = "";
  /** A refusal that asking again cannot fix: the error view offers no Retry. */
  private _refused = false;
  /** Bumping it cancels the resume in flight. */
  private _resumeRun = 0;
  private _pollFailures = 0;
  private _copy = new CopyController(this);
  /** The host's install resets the shared joining state while this view is still on screen. */
  private _handedOver = false;
  private _resendTick: ReturnType<typeof setTimeout> | null = null;
  private _joinToResume: SavedJoin | null = null;
  private _beforeUnloadBound = this._onBeforeUnload.bind(this);
  private _beforeUnloadActive = false;

  static override styles = [
    sharedVars,
    runtimeComponentStyles,
    translucentOverlayStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        width: 100%;
        height: 100%;
        position: fixed;
        top: 0;
        left: 0;
        z-index: 9999;
      }

      .joining-card {
        position: relative;
        z-index: 2;
        background: rgba(0, 0, 0, 0.5);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 12px;
        padding: 32px 36px;
        max-width: 440px;
        width: 90%;
        box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
        color: #d1d1d4;
        font-family: var(--sl-font-sans);
      }

      .joining-card h2 {
        margin: 0 0 8px;
        font-size: 20px;
        font-weight: 600;
        color: #fff;
      }

      .joining-card p {
        margin: 0 0 20px;
        font-size: 14px;
        line-height: 1.5;
        color: rgba(255, 255, 255, 0.7);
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

      .submit-btn {
        width: 100%;
        padding: 10px 20px;
        background: #084fa2;
        color: #fff;
        border: none;
        border-radius: 6px;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.2s;
        margin-top: 4px;
      }

      .submit-btn:hover:not(:disabled) {
        background: #0a5fbe;
      }

      .submit-btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      .submit-btn,
      .secondary-btn {
        min-height: 44px;
      }

      .submit-btn:focus-visible,
      .secondary-btn:focus-visible {
        outline: 2px solid #6db3f8;
        outline-offset: 2px;
      }

      .secondary-btn {
        width: 100%;
        padding: 10px 20px;
        background: rgba(255, 255, 255, 0.1);
        color: #d1d1d4;
        border: 1px solid rgba(255, 255, 255, 0.15);
        border-radius: 6px;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.2s;
      }

      .secondary-btn:hover:not(:disabled) {
        background: rgba(255, 255, 255, 0.15);
      }

      .secondary-btn:disabled {
        background: rgba(255, 255, 255, 0.05);
        color: #9b9ba1;
        cursor: not-allowed;
      }

      .method-note {
        font-size: 13px;
        line-height: 1.5;
        color: rgba(255, 255, 255, 0.7);
        margin: 0 0 16px;
      }

      .didit-wait p {
        margin: 0 0 12px;
      }

      .key-identicon {
        display: flex;
        justify-content: center;
        margin: 0 0 16px;
      }

      :host([embedded]) .key-identicon {
        justify-content: flex-start;
      }

      .key-identicon button {
        display: flex;
        padding: 0;
        background: none;
        border: none;
        border-radius: 50%;
        cursor: pointer;
      }

      .key-identicon button:focus-visible {
        outline: 2px solid #6db3f8;
        outline-offset: 2px;
      }

      .didit-state {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        min-height: 20px;
        padding: 12px 14px;
        margin: 4px 0 16px;
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 8px;
        font-size: 14px;
        line-height: 1.5;
        color: #fff;
      }

      .didit-state.needs-action {
        border-color: rgba(226, 176, 19, 0.6);
      }

      .didit-state .spinner {
        flex: none;
        width: 16px;
        height: 16px;
        border-width: 2px;
        margin: 2px 0 0;
      }

      .state-mark {
        flex: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 18px;
        height: 18px;
        margin-top: 1px;
        border-radius: 50%;
        background: #e2b013;
        color: #141419;
        font-size: 12px;
        font-weight: 700;
      }

      .resend-note,
      .retry-note {
        font-size: 13px;
        color: rgba(255, 255, 255, 0.7);
      }

      .didit-actions {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      @media (prefers-reduced-motion: reduce) {
        .spinner {
          animation-duration: 2.4s;
        }
      }

      .error-msg {
        color: rgba(255, 255, 255, 0.7);
        font-size: 13px;
        margin-bottom: 12px;
      }

      .status-msg {
        color: rgba(255, 255, 255, 0.7);
        font-size: 14px;
        margin-bottom: 16px;
      }

      .spinner {
        display: inline-block;
        width: 32px;
        height: 32px;
        border: 3px solid rgba(255, 255, 255, 0.15);
        border-top-color: #084fa2;
        border-radius: 50%;
        animation: spin 0.8s linear infinite;
        margin: 16px 0;
      }

      @keyframes spin {
        to {
          transform: rotate(360deg);
        }
      }

      .status-col {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
      }

      .status-col > .spinner {
        align-self: center;
      }

      .challenge-desc {
        font-size: 13px;
        color: rgba(255, 255, 255, 0.6);
        margin-bottom: 12px;
      }

      :host([embedded]) {
        position: relative;
        top: auto;
        left: auto;
        z-index: auto;
        height: auto;
      }

      :host([embedded]) .joining-card {
        background: transparent;
        border: none;
        border-radius: 0;
        padding: 0;
        box-shadow: none;
        max-width: none;
        width: 100%;
      }
    `,
  ];

  override connectedCallback() {
    super.connectedCallback();
    if (this.joiningServiceUrl) {
      if (this.resume) {
        void this._resumeJoin();
      } else if (this.embedded) {
        joiningService.reset();
        this._loadInfo();
      } else {
        this._resumeOrStart();
      }
    }
  }

  private async _resumeOrStart() {
    const saved = joiningService.restore();
    if (!saved) {
      console.info("[joining-view] No saved state, starting fresh");
      this._loadInfo();
      return;
    }

    console.info(`[joining-view] Resuming from saved phase=${saved.phase}`);

    if (saved.phase === "installing" || saved.phase === "provisioning") {
      console.warn(
        "[joining-view] Detected interrupted install/provision — showing install_failed"
      );
      joiningService.state.set({
        phase: "install_failed",
        error: getCopy("installation-interrupted"),
      });
      return;
    }

    if ((saved.phase === "waiting_approval" || saved.phase === "verifying") && saved.session) {
      await this._resume({
        phase: saved.phase,
        session: saved.session,
        claimedEmail: saved.claimedEmail ?? "",
      });
      return;
    }

    console.info("[joining-view] Saved phase not resumable, starting fresh");
    this._loadInfo();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._resumeRun++;
    joiningService.stopPolling();
    this._clearResendTick();
    this._removeBeforeUnloadGuard();
  }

  override willUpdate(changed: Map<PropertyKey, unknown>) {
    if (changed.has("prefillEmail") && this.prefillEmail && !this._claims["email"]) {
      this._claims = { ...this._claims, email: this.prefillEmail };
    }
  }

  /** Re-renders once a second while the email cannot be sent again yet, for its countdown. */
  override updated() {
    const challenge = diditChallenge(joiningService.state.get().challenges);
    const wait = challenge ? resendWaitMs(challenge) : 0;
    if (wait === 0 || this._resendTick !== null) return;
    this._resendTick = setTimeout(
      () => {
        this._resendTick = null;
        this.requestUpdate();
      },
      Math.min(wait, 1000)
    );
  }

  private _clearResendTick() {
    if (this._resendTick !== null) {
      clearTimeout(this._resendTick);
      this._resendTick = null;
    }
  }

  private _onBeforeUnload(e: BeforeUnloadEvent) {
    e.preventDefault();
  }

  private _addBeforeUnloadGuard() {
    if (!this._beforeUnloadActive) {
      window.addEventListener("beforeunload", this._beforeUnloadBound);
      this._beforeUnloadActive = true;
    }
  }

  private _removeBeforeUnloadGuard() {
    if (this._beforeUnloadActive) {
      window.removeEventListener("beforeunload", this._beforeUnloadBound);
      this._beforeUnloadActive = false;
    }
  }

  private async _loadInfo(): Promise<boolean> {
    try {
      await joiningService.fetchInfo(this.joiningServiceUrl, ...maybeArg(this.happId || undefined));
      return true;
    } catch (e: any) {
      this._errorMessage = e.message ?? getCopy("joining-info-failed");
      return false;
    }
  }

  private async _resume(saved: SavedJoin) {
    this._joinToResume = saved;
    if (!(await this._loadInfo())) return;
    this._joinToResume = null;
    joiningService.state.set({ ...joiningService.state.get(), ...saved });
    await this._resumeSession(saved.session);
  }

  private _collectableMethods(): AuthMethod[] {
    const info = joiningService.state.get().info;
    if (!info) return [];
    const methods: AuthMethod[] = [];
    for (const entry of info.auth_methods) {
      if (isGroup(entry)) {
        methods.push(...entry.any_of);
      } else {
        methods.push(entry);
      }
    }
    return [...new Set(methods)];
  }

  private _requiredClaimFields(): { field: string; label: string; placeholder: string }[] {
    const methods = this._collectableMethods();
    const fields: { field: string; label: string; placeholder: string }[] = [];
    const seen = new Set<string>();
    for (const m of methods) {
      const claim = claimsForMethod(m);
      if (claim && !seen.has(claim)) {
        seen.add(claim);
        if (claim === "email")
          fields.push({
            field: "email",
            label: getCopy("email-address"),
            placeholder: "you@example.com",
          });
        else if (claim === "phone")
          fields.push({
            field: "phone",
            label: getCopy("phone-number"),
            placeholder: "+1 555 123 4567",
          });
        else if (claim === "invite_code")
          fields.push({
            field: "invite_code",
            label: getCopy("auth-method-invite"),
            placeholder: getCopy("invite-code-placeholder"),
          });
      }
    }
    return fields;
  }

  private async _resolveAgentKey(adoptIfUnset = false) {
    const agentKey = await networkManager.ensureAgentKey();
    if ((this.agentKey || !adoptIfUnset) && agentKey !== this.agentKey) {
      throw new Error(getCopy("join-key-changed"));
    }
    this.agentKey = agentKey;
  }

  private async _handleJoin() {
    this._isSubmitting = true;
    this._retrying = false;
    this._errorMessage = "";
    this._resendNotice = "";
    this._resendError = "";
    try {
      await this._resolveAgentKey(true);
    } catch (e: any) {
      this._errorMessage = e.message ?? getCopy("agent-key-generate-failed");
      this._isSubmitting = false;
      return;
    }
    try {
      let result;
      try {
        result = await joiningService.startJoin(
          this.joiningServiceUrl,
          this.agentKey,
          this._claims,
          {
            ...(this.happId ? { network: this.happId } : {}),
            ...(this._collectableMethods().includes("didit_with_email")
              ? {
                  signTimestamp: (ts, purpose) => networkManager.signTimestamp(ts, purpose),
                }
              : {}),
            ...(this.joinRecord ? { record: this.joinRecord } : {}),
          }
        );
      } catch (e: unknown) {
        if (e instanceof JoiningServiceError && e.code === "agent_already_joined") {
          if (this.authOnly) {
            await this._completeAuthOnly();
          } else {
            await this._recoverAndInstall();
          }
          return;
        }
        throw e;
      }
      if (result.status === "ready") {
        await this._finishJoin(result.session);
      } else if (result.status === "pending") {
        await this._continuePending(result.session);
      }
    } catch (e: any) {
      console.error("[joining-view] join failed:", e);
      this._errorMessage = e.message ?? getCopy("join-failed");
    } finally {
      this._isSubmitting = false;
    }
  }

  private async _handleVerify() {
    this._isSubmitting = true;
    this._errorMessage = "";
    try {
      const state = joiningService.state.get();
      const challenge = challengeToAnswer(state.challenges);
      if (!challenge) return;

      const result = await joiningService.verifyChallenge(
        this.joiningServiceUrl,
        state.session!,
        challenge.id,
        this._verifyCode
      );
      this._verifyCode = "";

      if (result.status === "ready") {
        await this._finishJoin(state.session!);
      } else if (result.status === "pending") {
        const newState = joiningService.state.get();
        if (newState.phase === "waiting_approval") {
          await this._waitForApproval(state.session!);
        }
      }
    } catch (e: any) {
      this._errorMessage = e.message ?? getCopy("verification-failed");
    } finally {
      this._isSubmitting = false;
    }
  }

  private async _waitForApproval(sessionId: string) {
    this._errorMessage = "";
    try {
      const result = await joiningService.startPolling(this.joiningServiceUrl, sessionId);
      if (result.status === "ready") await this._finishJoin(sessionId);
    } catch (e: any) {
      if (e instanceof JoiningServiceError && e.code === POLLING_ABORTED) return;
      this._errorMessage = e.message ?? getCopy("approval-polling-failed");
    }
  }

  private async _resumeSession(sessionId: string) {
    this._errorMessage = "";
    try {
      const result = await joiningService.pollStatus(this.joiningServiceUrl, sessionId);
      if (result.status === "ready") {
        await this._finishJoin(sessionId);
      } else if (result.status === "pending") {
        await this._continuePending(sessionId);
      }
    } catch (e: any) {
      this._errorMessage = e.message ?? getCopy("approval-polling-failed");
    }
  }

  /** An identity verification can take hours, so its wait is not awaited. */
  private async _continuePending(sessionId: string) {
    const { challenges, phase } = joiningService.state.get();
    if (diditChallenge(challenges)) {
      void this._waitForVerification(sessionId);
    } else if (!challengeToAnswer(challenges)) {
      if (phase !== "waiting_approval") joiningService.updatePhase({ phase: "waiting_approval" });
      await this._waitForApproval(sessionId);
    }
  }

  private async _waitForVerification(sessionId: string) {
    const run = this._resumeRun;
    try {
      const result = await joiningService.startPolling(this.joiningServiceUrl, sessionId, () => {
        this._pollFailures = 0;
        this._retrying = false;
      });
      if (result.status === "ready") await this._finishJoin(sessionId);
    } catch (e) {
      if (e instanceof JoiningServiceError && e.code === POLLING_ABORTED) return;
      if (joiningService.state.get().phase === "rejected") return;
      if (!isRetryableJoiningError(e)) return this._stopOn(e);
      if (this._challengeExpired()) return this._endJoin();
      console.warn("[joining-view] verification poll failed, resuming the join:", e);
      // A 401 or 404 is a dropped session, not a failing service: resume finds the join again.
      this._retrying = e.status !== 401 && e.status !== 404;
      await waitBeforeAsking(e, this._pollFailures++);
      if (run === this._resumeRun) void this._resumeJoin(true);
    }
  }

  private _challengeExpired(): boolean {
    const expiresAt = diditChallenge(joiningService.state.get().challenges)?.expires_at;
    return expiresAt !== undefined && Date.parse(expiresAt) <= Date.now();
  }

  private _endJoin() {
    this._errorMessage = getCopy("join-ended");
    joiningService.updatePhase({ phase: "collecting_claims" });
  }

  private _stopOn(e: unknown) {
    console.error("[joining-view] the join cannot go on:", e);
    this._refused = true;
    joiningService.updatePhase({ phase: "error", error: refusalMessage(e) });
  }

  /** Finds the join by agent key, for a start with no session token for _resumeSession to poll.
   * With `keepView` the join on screen stays up while it does. */
  private async _resumeJoin(keepView = false) {
    const run = ++this._resumeRun;
    this._errorMessage = "";
    this._refused = false;
    if (!keepView) {
      this._resuming = true;
      joiningService.reset();
      if (this.prefillEmail) {
        this._claims = { ...this._claims, email: this.prefillEmail };
        joiningService.updatePhase({ claimedEmail: this.prefillEmail });
      }
    }
    for (let attempt = 0; run === this._resumeRun; attempt++) {
      try {
        await this._resumeOnce(run, !joiningService.state.get().info, keepView);
        break;
      } catch (e) {
        if (run !== this._resumeRun) return;
        if (!isRetryableJoiningError(e)) {
          this._stopOn(e);
          break;
        }
        if (this._challengeExpired()) {
          this._endJoin();
          break;
        }
        console.warn("[joining-view] the resume got no answer, asking again:", e);
        this._retrying = true;
        await waitBeforeAsking(e, attempt);
      }
    }
    if (run === this._resumeRun) {
      this._resuming = false;
      // Mid-wait, the note stays until the wait's own poll answers.
      if (!keepView) this._retrying = false;
    }
  }

  private async _resumeOnce(run: number, loadInfo: boolean, midWait: boolean) {
    const url = this.joiningServiceUrl;
    const network = this.happId || undefined;
    if (loadInfo) {
      const info = await joiningService.readInfo(url, ...maybeArg(network));
      if (run !== this._resumeRun) return;
      joiningService.updatePhase({ info });
    }
    await this._resolveAgentKey();
    const ready = await networkManager.tryReconnect(url, this.agentKey, ...maybeArg(network));
    if (run !== this._resumeRun) return;
    if (ready) return this._installResumed(ready);

    let resumed: ResumeResponse;
    try {
      resumed = await joiningService.resumeJoin(
        url,
        this.agentKey,
        (ts, purpose) => networkManager.signTimestamp(ts, purpose),
        ...maybeArg(network)
      );
    } catch (e) {
      if (!(e instanceof JoiningServiceError) || run !== this._resumeRun) throw e;
      if (e.status === 404) {
        if (midWait) return this._endJoin();
        joiningService.updatePhase({ phase: "collecting_claims" });
        return;
      }
      if (e.code === "agent_already_joined") {
        const joined = await networkManager.recoverAlreadyJoined(
          url,
          this.agentKey,
          ...maybeArg(network)
        );
        if (run === this._resumeRun) await this._installResumed(joined);
        return;
      }
      throw e;
    }
    if (run !== this._resumeRun) return;
    joiningService.enterResumed(resumed);
    if (resumed.status === "pending") void this._continuePending(resumed.session);
  }

  private async _installResumed(provision: ProvisionResponse) {
    this._resuming = false;
    await this._finishJoin(provision);
  }

  private async _handleResend(challenge: Challenge) {
    const session = joiningService.state.get().session;
    if (!session) return;
    this._resending = true;
    this._resendNotice = "";
    this._resendError = "";
    try {
      await joiningService.resendChallenge(this.joiningServiceUrl, session, challenge.id);
      this._resendNotice = getCopy("email-sent-again");
    } catch (e) {
      console.error("[joining-view] resend failed:", e);
      this._resendError = e instanceof Error ? e.message : String(e);
    } finally {
      this._resending = false;
    }
  }

  /** Back to the form, whose next join replaces this one with a new email. */
  private async _useDifferentEmail() {
    this._resumeRun++;
    joiningService.stopPolling();
    this._resuming = false;
    this._retrying = false;
    this._resendNotice = "";
    this._resendError = "";
    if (joiningService.state.get().info) {
      joiningService.updatePhase({ phase: "collecting_claims" });
    } else if (!(await this._loadInfo())) {
      return;
    }
    this.requestUpdate();
    await this.updateComplete;
    const email = this.shadowRoot?.querySelector<HTMLInputElement>("#claim-email");
    email?.focus();
    email?.select();
  }

  private async _finishJoin(join: string | ProvisionResponse) {
    const { claimedEmail } = joiningService.state.get();
    await recordJoinEmail(this.joiningServiceUrl, this.happId, this.agentKey, claimedEmail ?? "");
    if (this.authOnly) {
      await this._completeAuthOnly();
    } else if (typeof join === "string") {
      await this._provision(join);
    } else {
      await this._installFromProvision(join);
    }
  }

  private async _completeAuthOnly() {
    this._completionError = "";
    try {
      joiningService.updatePhase({ phase: "installing" });
      const { status } = await invoke<{ status: string }>(
        BACKEND_COMMANDS.COMPLETE_HC_AUTH_AND_RESTART
      );
      console.info("[joining-view] Auth-only: hc-auth restart status:", status);
      clearPendingJoin();
      joiningService.updatePhase({ phase: "ready" });
      this.dispatchEvent(
        new CustomEvent("auth-verification-complete", {
          bubbles: true,
          composed: true,
        })
      );
    } catch (e) {
      console.error("[joining-view] Auth-only: restart failed:", e);
      const kind = commandErrorKind(e);
      if (kind === "unreachable" || kind === "blocked") {
        // The backend published the restore's status, whose screen replaces this one.
        joiningService.reset();
        return;
      }
      this._completionError =
        kind === "not_admitted"
          ? getCopy("restore-not-admitted")
          : getCopy("account-action-failed");
      joiningService.updatePhase({ phase: "error", error: this._completionError });
    }
  }

  private _completeAgain() {
    if (joiningService.state.get().phase !== "error") return;
    void this._completeAuthOnly();
  }

  private async _provision(sessionId: string) {
    try {
      console.info("[joining-view] Starting provision");
      const provision = await joiningService.fetchProvision(this.joiningServiceUrl, sessionId);
      await this._installFromProvision(provision);
    } catch (e: any) {
      console.error("[joining-view] Installation failed:", e);
      this._removeBeforeUnloadGuard();
      joiningService.updatePhase({
        phase: "install_failed",
        error: e.message ?? getCopy("installation-failed"),
      });
      this._errorMessage = e.message ?? getCopy("installation-failed");
    }
  }

  private async _recoverAndInstall() {
    console.info("[joining-view] _recoverAndInstall: starting", {
      joiningServiceUrl: this.joiningServiceUrl,
      agentKey: this.agentKey,
    });
    joiningService.updatePhase({ phase: "provisioning" });
    let provision: ProvisionResponse;
    try {
      provision = await networkManager.recoverAlreadyJoined(
        this.joiningServiceUrl,
        this.agentKey,
        ...maybeArg(this.happId || undefined)
      );
    } catch (e: any) {
      console.error("[joining-view] _recoverAndInstall: could not recover a provision:", e);
      this._errorMessage = e.message ?? getCopy("agent-key-already-registered");
      joiningService.updatePhase({ phase: "error", error: this._errorMessage });
      return;
    }

    await this._installFromProvision(provision);
  }

  private async _installFromProvision(provision: ProvisionResponse) {
    const proofs = collectMembraneProofs(provision.roles);
    const modifiers = roleDnaModifiers(provision.roles, ROLE_NAME);

    if (this.embedded) {
      this._handedOver = true;
      joiningService.updatePhase({ phase: "ready" });
      this.dispatchEvent(
        new CustomEvent("joining-provision-ready", {
          detail: { provision },
          bubbles: true,
          composed: true,
        })
      );
      return;
    }

    if (!modifiers?.network_seed) {
      const error = getCopy("joining-service-no-network-seed");
      console.error("[joining-view] Installation failed:", error);
      this._removeBeforeUnloadGuard();
      joiningService.updatePhase({ phase: "install_failed", error });
      this._errorMessage = error;
      return;
    }

    joiningService.updatePhase({ phase: "installing" });
    this._addBeforeUnloadGuard();

    const jsInfo = joiningService.state.get().info;
    const installInput = {
      name: jsInfo?.happ?.name || "network",
      network_seed: modifiers.network_seed,
      properties: modifiers.properties ? normalizeAllianceProperties(modifiers.properties) : null,
      membrane_proofs: proofs,
    };
    console.info("[joining-view] Invoking install_network_app:", {
      membrane_proof_keys: Object.keys(installInput.membrane_proofs),
      has_properties: installInput.properties != null,
    });

    try {
      const result = await invoke<InstallNetworkAppResult>(BACKEND_COMMANDS.INSTALL_NETWORK_APP, {
        input: installInput,
      });
      console.info("[joining-view] install_network_app succeeded:", result.installed_app_id);
      clearPendingJoin();
      await saveJoinEmail(result.installed_app_id, this.joiningServiceUrl);
      this._removeBeforeUnloadGuard();
      joiningService.updatePhase({ phase: "ready" });
    } catch (e: any) {
      console.error("[joining-view] Installation failed:", e);
      this._removeBeforeUnloadGuard();
      joiningService.updatePhase({
        phase: "install_failed",
        error: e.message ?? getCopy("installation-failed"),
      });
      this._errorMessage = e.message ?? getCopy("installation-failed");
    }
  }

  override render() {
    const jstate = joiningService.state.get();
    const phase = jstate.phase === "idle" && this._handedOver ? "ready" : jstate.phase;

    if (this._resuming) {
      return html`
        ${!this.embedded ? html`<div class="translucent-overlay"></div>` : nothing}
        <div class="joining-card">${this._renderResuming()}</div>
      `;
    }

    return html`
      ${!this.embedded ? html`<div class="translucent-overlay"></div>` : nothing}
      <div class="joining-card">
        ${phase === "idle" || phase === "loading_info" ? this._renderLoading() : nothing}
        ${phase === "collecting_claims" ? this._renderClaimsForm(jstate.info!) : nothing}
        ${phase === "joining" ? this._renderJoining() : nothing}
        ${phase === "verifying" || phase === "waiting_approval"
          ? this._renderPending(jstate.challenges ?? [])
          : nothing}
        ${phase === "provisioning" || phase === "installing" ? this._renderInstalling() : nothing}
        ${phase === "ready" ? this._renderReady() : nothing}
        ${phase === "rejected" ? this._renderRejected(jstate.reason) : nothing}
        ${phase === "install_failed" ? this._renderInstallFailed(jstate.error) : nothing}
        ${phase === "error"
          ? this._completionError && jstate.error === this._completionError
            ? this._renderCompletionFailed()
            : this._renderError(jstate.error)
          : nothing}
      </div>
    `;
  }

  private _renderResuming() {
    const email = this._claims["email"];
    return html`
      <div class="status-col" data-testid="unyt-join-resuming">
        <h2>${getCopy("joining-network-title")}</h2>
        <p class="status-msg">${getCopy("resuming-join")}</p>
        ${email ? html`<p class="status-msg">${maskEmail(email)}</p>` : nothing}
        ${this._retrying
          ? html`<p class="retry-note" role="status">${getCopy("joining-service-retrying")}</p>`
          : nothing}
        <div class="spinner"></div>
        ${this._renderCancel("unyt-join-change-email")}
      </div>
    `;
  }

  /** Back to the email form. Embedded, the host dialog offers its own way out. */
  private _renderCancel(testid: string, disabled = false) {
    if (this.embedded) return nothing;
    return html`<button
      class="secondary-btn"
      data-testid=${testid}
      ?disabled=${disabled}
      @click=${this._useDifferentEmail}
    >
      ${getCopy("cancel")}
    </button>`;
  }

  private _renderLoading() {
    return html`
      <div class="status-col">
        <h2>${getCopy("joining-network-title")}</h2>
        <p>${getCopy("connecting-to-joining-service")}</p>
        <div class="spinner"></div>
      </div>
    `;
  }

  private _renderClaimsForm(info: JoiningServiceInfo) {
    const fields = this._requiredClaimFields();
    const methods = this._collectableMethods();

    return html`
      <h2>${fillCopy("join-happ", { name: info.happ.name })}</h2>
      ${info.happ.description ? html`<p>${info.happ.description}</p>` : nothing}
      ${methods.includes("didit_with_email")
        ? html`<p class="method-note">${getCopy("didit-before-join")}</p>`
        : nothing}
      ${fields.map(
        f => html`
          <div class="form-field">
            ${f.field === "email"
              ? nothing
              : html`<label for="claim-${f.field}">${f.label}</label>`}
            <input
              id="claim-${f.field}"
              type="${f.field === "email" ? "email" : "text"}"
              aria-label=${f.field === "email" ? f.label : nothing}
              placeholder="${f.placeholder}"
              .value=${this._claims[f.field] ?? ""}
              @input=${(e: Event) => {
                this._claims = { ...this._claims, [f.field]: (e.target as HTMLInputElement).value };
              }}
            />
          </div>
        `
      )}
      ${this._errorMessage ? html`<div class="error-msg">${this._errorMessage}</div>` : nothing}

      <button
        class="submit-btn"
        data-testid="unyt-join-claims-submit"
        ?disabled=${this._isSubmitting}
        @click=${this._handleJoin}
      >
        ${this._isSubmitting ? getCopy("joining") : getCopy("continue")}
      </button>
    `;
  }

  private _renderJoining() {
    return html`
      <div class="status-col">
        <h2>${getCopy("joining")}</h2>
        <div class="spinner"></div>
      </div>
    `;
  }

  private _renderPending(challenges: Challenge[]) {
    const didit = diditChallenge(challenges);
    if (didit) return this._renderDiditWait(didit);
    const challenge = challengeToAnswer(challenges);
    if (!challenge) return this._renderWaitingApproval();
    if (challenge.type !== "email_code") return this._renderUnsupportedChallenge();

    return html`
      <h2>${getCopy("verify-your-identity")}</h2>
      <div class="challenge-desc">${challenge.description}</div>

      <div class="form-field">
        <label for="verification-code">${getCopy("verification-code")}</label>
        <input
          id="verification-code"
          type="text"
          placeholder=${getCopy("verification-code-placeholder")}
          maxlength="6"
          .value=${this._verifyCode}
          @input=${(e: Event) => {
            this._verifyCode = (e.target as HTMLInputElement).value;
          }}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === "Enter" && this._verifyCode.length === 6) this._handleVerify();
          }}
        />
      </div>

      ${this._errorMessage ? html`<div class="error-msg">${this._errorMessage}</div>` : nothing}

      <button
        class="submit-btn"
        ?disabled=${this._isSubmitting || this._verifyCode.length < 6}
        @click=${this._handleVerify}
      >
        ${this._isSubmitting ? getCopy("verifying") : getCopy("verify")}
      </button>
    `;
  }

  private _renderUnsupportedChallenge() {
    return html`
      <div class="status-col" data-testid="unyt-join-unsupported">
        <h2>${getCopy("verify-your-identity")}</h2>
        <p class="status-msg">${getCopy("challenge-needs-newer-app")}</p>
      </div>
    `;
  }

  /** Never shows a link or a code: the email is the only way into the verification. */
  private _renderDiditWait(challenge: Challenge) {
    const state = (challenge.metadata as Partial<DiditWithEmailMetadata> | undefined)?.state;
    const stateCopy = state ? DIDIT_STATE_COPY[state] : undefined;
    const needsAction = state === "declined" || state === "expired";
    const email = this._claims["email"];
    const wait = resendWaitMs(challenge);
    // Cancel waits out a resend, whose answer would land on the new join.
    return html`
      <div class="didit-wait" data-testid="unyt-didit-wait">
        <h2>${getCopy("verify-your-identity")}</h2>
        <p>
          ${email
            ? fillCopy("didit-link-sent", { email: maskEmail(email) })
            : challenge.description}
        </p>
        <div class="key-identicon">
          <sl-tooltip
            content=${this._copy.copied ? getCopy("copied") : getCopy("click-to-copy")}
            placement="bottom"
            hoist
          >
            <button
              data-testid="unyt-didit-identicon"
              aria-label=${getCopy("copy-agent-key")}
              @click=${() => this._copy.copy(this.agentKey, { context: "agent key" })}
            >
              <identicon-component
                .pubkey=${this.agentKey}
                .copied=${this._copy.copied}
                size="120"
                static
              ></identicon-component>
            </button>
          </sl-tooltip>
        </div>
        ${stateCopy
          ? html`<div
              class="didit-state ${needsAction ? "needs-action" : ""}"
              role="status"
              data-testid="unyt-didit-state"
              data-state=${state}
            >
              ${needsAction
                ? html`<span class="state-mark" aria-hidden="true">!</span>`
                : html`<span class="spinner" aria-hidden="true"></span>`}
              <span>${getCopy(stateCopy)}</span>
            </div>`
          : nothing}
        ${this._retrying
          ? html`<p class="retry-note" role="status">${getCopy("joining-service-retrying")}</p>`
          : nothing}
        ${state === "approved"
          ? nothing
          : html`
              ${this._resendNotice
                ? html`<p class="resend-note" role="status">${this._resendNotice}</p>`
                : nothing}
              ${this._resendError
                ? html`<div class="error-msg" role="alert">${this._resendError}</div>`
                : nothing}
              <div class="didit-actions">
                <button
                  class="secondary-btn"
                  data-testid="unyt-didit-resend"
                  ?disabled=${wait > 0 || this._resending}
                  @click=${() => this._handleResend(challenge)}
                >
                  ${wait > 0
                    ? fillCopy("send-email-again-in", { time: formatCountdown(wait) })
                    : getCopy("send-email-again")}
                </button>
                ${this._renderCancel("unyt-didit-change-email", this._resending)}
              </div>
            `}
      </div>
    `;
  }

  private _renderWaitingApproval() {
    const session = joiningService.state.get().session;
    const checkFailed = session && this._errorMessage && !joiningService.polling.get();
    return html`
      <div class="status-col">
        <h2>${getCopy("awaiting-approval")}</h2>
        <p class="status-msg">${getCopy("awaiting-approval-body")}</p>
        ${checkFailed
          ? html`
              <div class="error-msg">${this._errorMessage}</div>
              <button class="submit-btn" @click=${() => this._resumeSession(session)}>
                ${getCopy("retry")}
              </button>
            `
          : html`<div class="spinner"></div>`}
      </div>
    `;
  }

  private _renderInstalling() {
    return html`
      <div class="status-col">
        <h2>${getCopy("network-setup")}</h2>
        <p class="status-msg">${getCopy("setting-up-network-identity")}</p>
        <div class="spinner"></div>
        <p class="status-msg" style="color: #e2b013; font-weight: 500; margin-top: 12px;">
          ${getCopy("do-not-close-during-setup")}
        </p>
      </div>
    `;
  }

  private _renderReady() {
    return html`
      <div class="status-col">
        <h2>${getCopy("welcome-exclaim")}</h2>
        <p class="status-msg">${getCopy("approved-starting")}</p>
      </div>
    `;
  }

  private _renderRejected(reason?: string) {
    return html`
      <h2>${getCopy("request-rejected")}</h2>
      <p class="status-msg">${reason ?? getCopy("join-request-not-approved")}</p>
      <button
        class="submit-btn"
        data-testid="unyt-join-start-again"
        @click=${() => {
          joiningService.reset();
          this._loadInfo();
        }}
      >
        ${getCopy("try-again")}
      </button>
    `;
  }

  private async _fullReset() {
    console.info("[joining-view] Full reset triggered — generating new agent key");
    joiningService.reset();
    try {
      const result = await invoke<{ agent_key: string }>(BACKEND_COMMANDS.GENERATE_AGENT_KEY);
      console.info("[joining-view] New agent key generated:", result.agent_key.slice(0, 20) + "…");
      this.agentKey = result.agent_key;
      networkManager.setSetupData(result.agent_key);
    } catch (e: any) {
      console.error("[joining-view] Failed to generate new agent key:", e);
      this._errorMessage = e.message ?? getCopy("agent-key-generate-new-failed");
    }
    this._loadInfo();
  }

  private _renderInstallFailed(error?: string) {
    return html`
      <div class="status-col">
        <h2>${getCopy("installation-failed-title")}</h2>
        <p class="status-msg">${error ?? getCopy("verification-expired")}</p>
        <p class="status-msg">${getCopy("restart-verification-process")}</p>
        <button class="submit-btn" @click=${this._fullReset}>${getCopy("start-over")}</button>
      </div>
    `;
  }

  private _renderCompletionFailed() {
    return html`
      <h2>${getCopy("verify-your-identity")}</h2>
      <div class="error-msg" role="alert">${this._completionError}</div>
      <button
        class="submit-btn"
        data-testid="unyt-join-complete-again"
        @click=${this._completeAgain}
      >
        ${getCopy("try-again")}
      </button>
    `;
  }

  private _renderError(error?: string) {
    return html`
      <h2>${getCopy("something-went-wrong")}</h2>
      <div class="error-msg">
        ${error ?? this._errorMessage ?? getCopy("unknown-error-occurred")}
      </div>
      ${this._refused && this.embedded
        ? nothing
        : html`<button
            class="submit-btn"
            data-testid=${this._refused ? "unyt-join-start-again" : "unyt-join-retry"}
            @click=${() => {
              if (this._joinToResume && !this._refused) {
                void this._resume(this._joinToResume);
                return;
              }
              this._refused = false;
              joiningService.reset();
              this._loadInfo();
            }}
          >
            ${this._refused ? getCopy("start-again") : getCopy("retry")}
          </button>`}
    `;
  }
}
