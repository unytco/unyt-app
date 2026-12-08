import { Signal } from "@tnesh-stack/signals";
import {
  readPendingJoin,
  recordPendingJoin,
  type PendingJoin,
} from "../../utils/pending-join-store";
import { getCopy } from "../../copy/copy";

// ---------------------------------------------------------------------------
// Types mirroring the joining service API contract
// ---------------------------------------------------------------------------

export interface HttpGateway {
  url: string;
  dna_hashes: string[];
  status: "available" | "degraded" | "offline";
  expires_at?: string;
}

export interface DnaModifiers {
  network_seed?: string;
  properties?: Record<string, unknown>;
}

export interface NetworkConfig {
  auth_server_url?: string;
  bootstrap_url?: string;
  relay_url?: string;
}

/** Per-role provision data, mirroring the service's `hc` roles-settings shape. */
export interface RoleProvision {
  /** Base64 membrane proof for this role's DNA. Absent when the role's config
   * declared no `dna_hash`, so the service had nothing to sign. */
  membrane_proof?: string;
  dna_modifiers?: DnaModifiers;
}

export interface JoiningServiceInfo {
  happ: {
    id: string;
    name: string;
    description?: string;
    icon_url?: string;
  };
  network_name?: string;
  http_gateways?: HttpGateway[];
  auth_methods: AuthMethodEntry[];
  linker_info?: {
    selection_mode: "assigned" | "client_choice";
    region_hints?: string[];
  };
  happ_bundle_url?: string;
  /** Nobody is authenticated yet at `/v1/info`, so no role here ever carries a proof. */
  roles?: Record<string, { dna_hash?: string; dna_modifiers?: DnaModifiers }>;
  /** Only present when `network.reveal_in_info` is set; always present on
   * `ProvisionResponse` regardless of that flag. */
  network_config?: NetworkConfig;
}

/** `JoiningServiceInfo.roles` and `ProvisionResponse.roles` both key by role
 * name and carry the same `dna_modifiers` shape, so one reader covers both. */
export function roleDnaModifiers(
  roles: Record<string, { dna_modifiers?: DnaModifiers }> | undefined,
  role: string
): DnaModifiers | undefined {
  return roles?.[role]?.dna_modifiers;
}

/** Flattens a provision's per-role proofs into the `Record<string, string>`
 * the Tauri install command expects, keyed by role name. Roles with no
 * `membrane_proof` (no `dna_hash` configured for them) are omitted. */
export function collectMembraneProofs(
  roles?: Record<string, RoleProvision>
): Record<string, string> {
  const proofs: Record<string, string> = {};
  if (!roles) return proofs;
  for (const [role, data] of Object.entries(roles)) {
    if (data.membrane_proof) proofs[role] = data.membrane_proof;
  }
  return proofs;
}

export type AuthMethod =
  | "open"
  | "email_code"
  | "sms_code"
  | "evm_signature"
  | "solana_signature"
  | "invite_code"
  | "agent_allow_list"
  | "hc_auth_approval"
  | "delegated_verification"
  | "didit_with_email"
  | `x-${string}`;

export interface AuthMethodGroup {
  any_of: AuthMethod[];
}

export type AuthMethodEntry = AuthMethod | AuthMethodGroup;

export interface Challenge {
  id: string;
  type: AuthMethod;
  description: string;
  expires_at?: string;
  metadata?: Record<string, unknown>;
  completed?: boolean;
  group?: string;
}

export type DiditWithEmailState =
  | "link_sent"
  | "in_progress"
  | "in_review"
  | "declined"
  | "expired"
  | "approved";

export interface DiditWithEmailMetadata {
  state: DiditWithEmailState;
  resend_available_at: string;
}

export interface JoinResponse {
  session: string;
  status: "ready" | "pending" | "rejected";
  challenges?: Challenge[];
  reason?: string;
  poll_interval_ms?: number;
}

/** `POST /v1/join/resume`. A ready join answers `409 agent_already_joined` instead. */
export interface ResumeResponse {
  session: string;
  status: "pending" | "rejected";
  challenges?: Challenge[];
  reason?: string;
  poll_interval_ms?: number;
}

export interface ResendResponse {
  status: "pending";
  challenges?: Challenge[];
  poll_interval_ms?: number;
}

export interface VerifyResponse {
  status: "ready" | "pending" | "rejected";
  challenges_remaining?: Challenge[];
  reason?: string;
  poll_interval_ms?: number;
}

export interface LinkerUrl {
  url: string;
  expires_at?: string;
}

export interface ProvisionResponse {
  linker_urls?: LinkerUrl[];
  happ_bundle_url?: string;
  network_config?: NetworkConfig;
  roles?: Record<string, RoleProvision>;
}

export interface ReconnectResponse {
  linker_urls?: LinkerUrl[];
  http_gateways?: HttpGateway[];
  /** The ready-session token for the requested scope. Absent when the agent's
   * only ready session is elsewhere, which is not an error; callers fall
   * through to `join()` for this network. */
  session?: string;
}

export interface ErrorResponse {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

export class JoiningServiceError extends Error {
  code: string;
  /** Set only when the service answered with an error status. */
  status: number | undefined;
  retryAfterMs: number | undefined;
  constructor(code: string, message: string, status?: number, retryAfterMs?: number) {
    super(message);
    this.name = "JoiningServiceError";
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

const FINAL_REFUSALS = new Set([
  "agent_revoked",
  "invalid_signature",
  "unknown_network",
  "timestamp_out_of_range",
  "invalid_agent_key",
  "insecure_url",
]);

export function isRetryableJoiningError(e: unknown): e is JoiningServiceError {
  return e instanceof JoiningServiceError && !FINAL_REFUSALS.has(e.code);
}

const MAX_RETRY_AFTER_MS = 3_600_000;

/** Delay seconds, as the joining service sends it. An HTTP date falls back to the backoff. */
function parseRetryAfter(header: string | null | undefined): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0
    ? Math.min(seconds * 1000, MAX_RETRY_AFTER_MS)
    : undefined;
}

export type SigningPurpose =
  | { kind: "join"; email: string }
  | { kind: "resume" }
  | { kind: "reconnect" };

export type SignTimestamp = (timestamp: string, purpose: SigningPurpose) => Promise<string>;

export interface StartJoinOptions {
  /** The target's `happ_id`. Omitted, the join lands on the service's own static network. */
  network?: string;
  /** A service offering `didit_with_email` refuses an unsigned email join. */
  signTimestamp?: SignTimestamp;
  record?: Pick<PendingJoin, "joiningCode" | "migration">;
}

// ---------------------------------------------------------------------------
// Joining state for the UI
// ---------------------------------------------------------------------------

export type JoiningPhase =
  | "idle"
  | "loading_info"
  | "collecting_claims"
  | "joining"
  | "verifying"
  | "waiting_approval"
  | "provisioning"
  | "installing"
  | "ready"
  | "rejected"
  | "install_failed"
  | "error";

export interface JoiningState {
  phase: JoiningPhase;
  info?: JoiningServiceInfo;
  session?: string;
  challenges?: Challenge[];
  pollIntervalMs?: number;
  reason?: string;
  error?: string;
  provision?: ProvisionResponse;
  claimedEmail?: string;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

const STORAGE_KEY = "unyt-joining-state";

/** Longest one joining-service request may take, reply included. No endpoint long-polls, so a
 * healthy reply takes well under a second; WebKitGTK sets no response timeout of its own. */
const JOINING_REQUEST_TIMEOUT_MS = 30_000;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);

/** Whether the app may talk to a joining service at `url`. Its replies define the network a user
 * joins, so it is reached over `https`, or over plain `http` on this machine for development.
 * `[::1]` is left out: a Content-Security-Policy source cannot name an IPv6 literal, so the
 * webview refuses it whatever this says. A service on `::1` is reached as `localhost`. */
export function isSecureJoiningServiceUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" ||
    (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname))
  );
}

/** A joining-service reply whose body was read within the request's timeout. Every endpoint
 * answers JSON, success or error, so the body is read once, as JSON. */
type JoiningReply = Pick<Response, "ok" | "status" | "statusText" | "json"> & {
  retryAfterMs: number | undefined;
};

/** What a stopped approval poll rejects with, so a caller can tell a deliberate stop from a
 * failure worth showing. */
export const POLLING_ABORTED = "polling_aborted";

interface PersistedJoiningState {
  phase: JoiningPhase;
  session?: string;
  joiningServiceUrl?: string;
  claimedEmail?: string;
}

class JoiningService {
  public state = new Signal.State<JoiningState>({ phase: "idle" });
  /** True from `startPolling` until that poll settles or is stopped. */
  public polling = new Signal.State(false);

  private _pollTimer: ReturnType<typeof setTimeout> | null = null;
  private _abortController: AbortController | null = null;
  private _pollingRefused = 0;
  private _joiningServiceUrl?: string;

  private update(patch: Partial<JoiningState>) {
    const prev = this.state.get();
    const next = { ...prev, ...patch };
    if (next.phase !== prev.phase) {
      console.info(`[joining-service] Phase: ${prev.phase} -> ${next.phase}`);
    }
    this.state.set(next);
    this._persist(next);
  }

  updatePhase(patch: Partial<JoiningState>) {
    this.update(patch);
  }

  private _persist(s: JoiningState) {
    try {
      const data = {
        phase: s.phase,
        session: s.session,
        joiningServiceUrl: this._joiningServiceUrl,
        claimedEmail: s.claimedEmail,
      } as PersistedJoiningState;
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      console.debug(`[joining-service] Persisted to sessionStorage: phase=${s.phase}`);
    } catch {
      /* storage unavailable */
    }
  }

  restore(): PersistedJoiningState | null {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) {
        console.debug("[joining-service] No saved state in sessionStorage");
        return null;
      }
      const parsed = JSON.parse(raw) as PersistedJoiningState;
      console.info(`[joining-service] Restored from sessionStorage: phase=${parsed.phase}`);
      return parsed;
    } catch {
      return null;
    }
  }

  /** `happId` scopes discovery to a registered network via `GET /v1/info/:happ_id`
   * (JOINING_SERVICE_API.md, docs/client-integration branch, §3.1); omitted,
   * this is the bare `/v1/info`, which describes only the service's own
   * statically configured network. */
  async fetchInfo(baseUrl: string, happId?: string): Promise<JoiningServiceInfo> {
    this.update({ phase: "loading_info" });
    let info: JoiningServiceInfo;
    try {
      info = await this.readInfo(baseUrl, happId);
    } catch (e) {
      this.update({ phase: "error", error: e instanceof Error ? e.message : String(e) });
      throw e;
    }
    this.update({ phase: "collecting_claims", info });
    return info;
  }

  /** `fetchInfo` that leaves the phase alone, for a caller that may no longer be showing it. */
  async readInfo(baseUrl: string, happId?: string): Promise<JoiningServiceInfo> {
    this._joiningServiceUrl = baseUrl;
    return this.peekInfo(baseUrl, happId);
  }

  /** `readInfo` that records nothing, for a caller outside any join. */
  async peekInfo(baseUrl: string, happId?: string): Promise<JoiningServiceInfo> {
    const path = happId ? `/v1/info/${encodeURIComponent(happId)}` : "/v1/info";
    const res = await this.request(`${baseUrl}${path}`);
    if (!res.ok) throw await this.errorFrom(res);
    return res.json();
  }

  /** Records the pending join before the request goes out, so a crash mid-join can recover it.
   * The claimed email is recorded only once the service accepts the join, since until then the
   * service still holds the earlier one. */
  async startJoin(
    baseUrl: string,
    agentKey: string,
    claims: Record<string, string>,
    options: StartJoinOptions = {}
  ): Promise<JoinResponse> {
    const { network, signTimestamp, record } = options;
    if (!agentKey) {
      const err = "agent_key is required but was not provided";
      this.update({ phase: "error", error: err });
      throw new Error(err);
    }
    const pending: PendingJoin = {
      agentKey,
      joiningServiceUrl: baseUrl,
      ...(network !== undefined ? { happId: network } : {}),
      ...record,
    };
    const earlier = readPendingJoin();
    const sameJoin =
      earlier?.agentKey === agentKey &&
      earlier.joiningServiceUrl === baseUrl &&
      earlier.happId === pending.happId;
    recordPendingJoin(
      sameJoin && earlier.email !== undefined ? { ...pending, email: earlier.email } : pending
    );
    const email = claims["email"];
    const requestBody: Record<string, unknown> = { agent_key: agentKey, claims };
    if (network !== undefined) requestBody["network"] = network;
    if (signTimestamp) {
      Object.assign(
        requestBody,
        await this._signed(signTimestamp, { kind: "join", email: email ?? "" })
      );
    }
    this.update({ phase: "joining", claimedEmail: email ?? "" });
    const res = await this.requestOrShowError(`${baseUrl}/v1/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
    });
    if (!res.ok) {
      const error = await this.errorFrom(res);
      this._applyErrorState(error, { phase: "error", error: error.message });
      throw error;
    }
    const body: JoinResponse = await res.json();
    if (email !== undefined) recordPendingJoin({ ...pending, email });

    if (body.status === "rejected") {
      this.update({
        phase: "rejected",
        session: body.session,
        reason: body.reason,
      } as Partial<JoiningState>);
      return body;
    }
    if (body.status === "ready") {
      this.update({ phase: "provisioning", session: body.session });
      return body;
    }
    this._enterPending(body.session, body.challenges, body.poll_interval_ms);
    return body;
  }

  /** Finds this agent's join without its session token. It leaves the state alone, so a caller
   * whose resume was overtaken can drop the answer: `enterResumed` applies it. */
  async resumeJoin(
    baseUrl: string,
    agentKey: string,
    signTimestamp: SignTimestamp,
    network?: string
  ): Promise<ResumeResponse> {
    const requestBody: Record<string, unknown> = {
      agent_key: agentKey,
      ...(await this._signed(signTimestamp, { kind: "resume" })),
    };
    if (network !== undefined) requestBody["network"] = network;
    const res = await this.request(`${baseUrl}/v1/join/resume`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
    });
    if (!res.ok) {
      throw await this.errorFrom(res);
    }
    return await res.json();
  }

  enterResumed(body: ResumeResponse) {
    if (body.status === "rejected") {
      this.update({
        phase: "rejected",
        session: body.session,
        reason: body.reason,
      } as Partial<JoiningState>);
    } else {
      this._enterPending(body.session, body.challenges, body.poll_interval_ms);
    }
  }

  async resendChallenge(
    baseUrl: string,
    sessionId: string,
    challengeId: string
  ): Promise<ResendResponse> {
    const res = await this.request(`${baseUrl}/v1/join/${sessionId}/resend`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challenge_id: challengeId }),
    });
    if (!res.ok) {
      throw await this.errorFrom(res);
    }
    const body: ResendResponse = await res.json();
    this.update({
      challenges: body.challenges,
      pollIntervalMs: body.poll_interval_ms ?? 2000,
    } as Partial<JoiningState>);
    return body;
  }

  private _enterPending(
    session: string,
    challenges: Challenge[] | undefined,
    pollIntervalMs: number | undefined
  ) {
    const needsClientVerification = challenges?.some(
      c => !c.completed && c.type !== "hc_auth_approval"
    );
    this.update({
      phase: needsClientVerification ? "verifying" : "waiting_approval",
      session,
      challenges,
      pollIntervalMs: pollIntervalMs ?? 2000,
    } as Partial<JoiningState>);
  }

  private async _signed(
    signTimestamp: SignTimestamp,
    purpose: SigningPurpose
  ): Promise<{ timestamp: string; signature: string }> {
    const timestamp = new Date().toISOString();
    return { timestamp, signature: await signTimestamp(timestamp, purpose) };
  }

  async verifyChallenge(
    baseUrl: string,
    sessionId: string,
    challengeId: string,
    response: string
  ): Promise<VerifyResponse> {
    const res = await this.request(`${baseUrl}/v1/join/${sessionId}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challenge_id: challengeId, response }),
    });
    if (!res.ok) {
      // A transient hc-auth failure at verify time can return a bare 500 even
      // though the session already flipped to ready. Check status before
      // treating this as a failed join, so a real pass doesn't surface as one.
      if (res.status === 500) {
        const recovered = await this._recoverAfterVerify500(baseUrl, sessionId);
        if (recovered) return recovered;
        const message =
          "We could not confirm your verification. Please wait a moment and try again.";
        this.update({ error: message });
        throw new JoiningServiceError("verify_unconfirmed", message);
      }
      const error = await this.errorFrom(res);
      this._applyErrorState(error, { error: error.message });
      throw error;
    }
    const body: VerifyResponse = await res.json();

    if (body.status === "ready") {
      this.update({
        phase: "provisioning",
        challenges: undefined,
      } as unknown as Partial<JoiningState>);
    } else if (body.status === "rejected") {
      this.update({ phase: "rejected", reason: body.reason } as Partial<JoiningState>);
    } else {
      const remaining = body.challenges_remaining ?? [];
      const needsMoreClient = remaining.some(c => c.type !== "hc_auth_approval");
      this.update({
        phase: needsMoreClient ? "verifying" : "waiting_approval",
        challenges: remaining,
        pollIntervalMs: body.poll_interval_ms ?? 2000,
      });
    }
    return body;
  }

  async pollStatus(
    baseUrl: string,
    sessionId: string,
    signal?: AbortSignal
  ): Promise<JoinResponse> {
    const res = await this.request(
      `${baseUrl}/v1/join/${sessionId}/status`,
      signal ? { signal } : {}
    );
    if (!res.ok) {
      const error = await this.errorFrom(res);
      this._applyErrorState(error);
      throw error;
    }
    const body: JoinResponse = await res.json();
    if (body.status === "ready") {
      this.update({
        phase: "provisioning",
        challenges: undefined,
      } as unknown as Partial<JoiningState>);
    } else if (body.status === "rejected") {
      this.update({ phase: "rejected", reason: body.reason } as Partial<JoiningState>);
    } else {
      this.update({
        challenges: body.challenges,
        pollIntervalMs: body.poll_interval_ms ?? 2000,
      } as Partial<JoiningState>);
    }
    return body;
  }

  /**
   * Starts a polling loop that checks `/status` until the session is no longer
   * pending. Resolves with the final status. `stopPolling()` stops it, rejecting
   * with a `JoiningServiceError` coded `POLLING_ABORTED`; a poll already in flight
   * at that moment is abandoned, so its answer can no longer resolve the loop.
   */
  startPolling(baseUrl: string, sessionId: string, onPending?: () => void): Promise<JoinResponse> {
    this.stopPolling();
    if (this._pollingRefused > 0) {
      return Promise.reject(new JoiningServiceError(POLLING_ABORTED, "Polling refused"));
    }
    const controller = new AbortController();
    this._abortController = controller;
    this.polling.set(true);
    const done = () => {
      if (this._abortController !== controller) return;
      this._abortController = null;
      this.polling.set(false);
    };

    return new Promise((resolve, reject) => {
      controller.signal.addEventListener("abort", () =>
        reject(new JoiningServiceError(POLLING_ABORTED, "Polling aborted"))
      );
      const poll = async () => {
        if (controller.signal.aborted) return;
        try {
          const result = await this.pollStatus(baseUrl, sessionId, controller.signal);
          if (result.status !== "pending") {
            done();
            resolve(result);
            return;
          }
          onPending?.();
          const interval = this.state.get().pollIntervalMs ?? 2000;
          this._pollTimer = setTimeout(poll, interval);
        } catch (e) {
          done();
          reject(e);
        }
      };
      poll();
    });
  }

  stopPolling() {
    if (this._pollTimer) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
    const controller = this._abortController;
    this._abortController = null;
    this.polling.set(false);
    controller?.abort();
  }

  /** While refused, `startPolling` rejects at once with `POLLING_ABORTED`: a join that no
   * dialog watches any more must not start waiting on an approver no one can cancel. */
  refusePolling(refused: boolean) {
    this._pollingRefused += refused ? 1 : -1;
  }

  /** Leaves the phase to the caller, which may no longer be showing this join. */
  async fetchProvision(baseUrl: string, sessionId: string): Promise<ProvisionResponse> {
    console.info("[joining-service] Fetching provision");
    const res = await this.request(`${baseUrl}/v1/join/${sessionId}/provision`);
    if (!res.ok) {
      throw await this.errorFrom(res);
    }
    const body: ProvisionResponse = await res.json();
    // Roles only, never the body itself: it carries each role's base64
    // membrane proof, which has no reason to land in the console.
    console.info("[joining-service] Provision response:", {
      roles: body.roles ? Object.keys(body.roles) : [],
    });
    this.update({ provision: body });
    return body;
  }

  /**
   * Recovers an already-joined agent's session without repeating join
   * challenges. Signing the timestamp is delegated to `signTimestamp`, so
   * the private key never leaves wherever it's held (lair, via Tauri).
   */
  async reconnect(
    baseUrl: string,
    agentKey: string,
    signTimestamp: SignTimestamp,
    network?: string
  ): Promise<ReconnectResponse> {
    const body: Record<string, unknown> = {
      agent_key: agentKey,
      ...(await this._signed(signTimestamp, { kind: "reconnect" })),
    };
    if (network !== undefined) body["network"] = network;

    const res = await this.request(`${baseUrl}/v1/reconnect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw await this.errorFrom(res);
    }
    return await res.json();
  }

  /** Polls `/status` once and, if the session already resolved past pending,
   * shapes the result as a `VerifyResponse`. Used only to recover from a
   * verify call that itself returned a bare 500. `null` means the status
   * check didn't resolve anything either (still pending, or it failed too),
   * so the caller should surface the original verify failure. */
  private async _recoverAfterVerify500(
    baseUrl: string,
    sessionId: string
  ): Promise<VerifyResponse | null> {
    try {
      const status = await this.pollStatus(baseUrl, sessionId);
      if (status.status !== "pending") {
        return {
          status: status.status,
          ...(status.challenges !== undefined ? { challenges_remaining: status.challenges } : {}),
          ...(status.reason !== undefined ? { reason: status.reason } : {}),
          ...(status.poll_interval_ms !== undefined
            ? { poll_interval_ms: status.poll_interval_ms }
            : {}),
        };
      }
    } catch (e) {
      // The status check failed too: fall through to the original 500, but
      // keep the specific reason visible for diagnosis rather than losing it.
      console.warn("[joining-service] _recoverAfterVerify500: status check also failed:", e);
    }
    return null;
  }

  /** A `403 join_rejected` ends the join as a rejection in a status reply does. Any other code
   * gets `genericPatch`, if given. */
  private _applyErrorState(error: JoiningServiceError, genericPatch?: Partial<JoiningState>) {
    if (error.code === "join_rejected") {
      this.update({ phase: "rejected", reason: error.message });
    } else if (genericPatch) {
      this.update(genericPatch);
    }
  }

  /** Keeps the pending-join record: only an install or a cancel ends the join it describes. */
  reset() {
    console.info("[joining-service] Resetting joining state, clearing sessionStorage");
    this.stopPolling();
    this.state.set({ phase: "idle" });
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      /* noop */
    }
  }

  /** `fetch`, bounded by JOINING_REQUEST_TIMEOUT_MS from the request until its body is read.
   * `init.signal` still stops it early, and a stop that way is not reported as a timeout.
   * Built from AbortController and a timer, not AbortSignal.timeout or AbortSignal.any:
   * release Linux builds run on the system WebKitGTK, and older ones have neither. */
  private async request(url: string, init: RequestInit = {}): Promise<JoiningReply> {
    if (!isSecureJoiningServiceUrl(url)) {
      throw new JoiningServiceError("insecure_url", getCopy("joining-service-not-secure"));
    }
    const controller = new AbortController();
    const outer = init.signal;
    const abort = () => controller.abort();
    outer?.addEventListener("abort", abort);
    const timer = setTimeout(abort, JOINING_REQUEST_TIMEOUT_MS);
    const timedOut = () => controller.signal.aborted && !outer?.aborted;
    try {
      const res = await fetch(url, { ...init, signal: controller.signal });
      const body = await res.json().then(
        (value: unknown) => ({ value }),
        (error: unknown) => ({ error })
      );
      if (controller.signal.aborted) throw new Error("request stopped before its reply was read");
      if (res.ok && "error" in body) {
        throw new JoiningServiceError(
          "unreadable_reply",
          getCopy("joining-service-unreadable-reply")
        );
      }
      return {
        ok: res.ok,
        status: res.status,
        statusText: res.statusText,
        retryAfterMs: parseRetryAfter(res.headers?.get("Retry-After")),
        json: async () => {
          if ("error" in body) throw body.error;
          return body.value;
        },
      };
    } catch (e) {
      if (timedOut()) {
        throw new JoiningServiceError("request_timeout", getCopy("request-timed-out"));
      }
      if (e instanceof JoiningServiceError || outer?.aborted) throw e;
      throw new JoiningServiceError(
        "network_unreachable",
        e instanceof Error ? e.message : String(e)
      );
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener("abort", abort);
    }
  }

  private async requestOrShowError(url: string, init?: RequestInit): Promise<JoiningReply> {
    try {
      return await this.request(url, init);
    } catch (e) {
      this.update({ phase: "error", error: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  }

  private async errorFrom(res: JoiningReply): Promise<JoiningServiceError> {
    let code = "unknown";
    let message = `HTTP ${res.status}: ${res.statusText}`;
    try {
      const body: ErrorResponse = await res.json();
      code = body.error?.code ?? code;
      message = body.error?.message ?? `HTTP ${res.status}`;
    } catch {
      /* not JSON: the status line stands */
    }
    return new JoiningServiceError(code, message, res.status, res.retryAfterMs);
  }
}

export const joiningService = new JoiningService();
