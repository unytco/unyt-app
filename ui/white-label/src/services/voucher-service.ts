import { encodeHashToBase64 } from "@holochain/client";
import { invoke } from "@tauri-apps/api/core";
import { BACKEND_COMMANDS } from "../types/runtime";
import type { PaginationParams, Transaction } from "../types/transactions";
import { isDecimalText } from "../utils/decimal-text";
import { isDetailsVariant } from "../utils/transaction-helpers";
import { isHoloFuelNetwork } from "../utils/holofuel-network";
import { isHolochainAgentKey } from "../utils/validation";
import { valueNetworkOf } from "./client/current-value-network";
import { networkManager, type NetworkInfo } from "./client/network-manager";
import type { PaginatedItems } from "./client/signal-store/signal";
import { voucherDB } from "./db/voucher-db";
import { launchValues } from "./launch-values";

/** A claimed amount of a voucher, `open` until the payer agent pays it. */
export interface VoucherClaim {
  claim_id: string;
  amount: string;
  status: "open" | "paid";
  /** Goes unchanged into the payment request's note. */
  payload: string;
}

export interface Voucher {
  id: string;
  type: string;
  unit_index: string;
  amount: string;
  remaining: string;
  /** The agent the payment request for a claim goes to. */
  payer_agent: string;
  claims: VoucherClaim[];
}

export interface VoucherClaimResult {
  claim: VoucherClaim;
  voucher: Voucher;
}

/** A failed voucher request. `code` is the service's own error code, or one of the app's:
 * `invalid_email`, `invalid_amount`, `signing_failed`, `request_timeout`, `unreachable`,
 * `unreadable_reply`, `claim_mismatch`, or `unknown` for a failed reply with no code of its own.
 * `status` is the HTTP status of a failed reply, and undefined when there was none. */
export class VoucherServiceError extends Error {
  readonly code: string;
  readonly status: number | undefined;
  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = "VoucherServiceError";
    this.code = code;
    this.status = status;
  }
}

function voucherServiceUrl(): string {
  return launchValues().VITE_VOUCHER_SERVICE_URL;
}

export function voucherPageUrl(id: string): string {
  return `${voucherServiceUrl()}/?certid=${encodeURIComponent(id)}`;
}

export function offersVoucherRedemption(networkName: string): boolean {
  return voucherServiceUrl() !== "" && isHoloFuelNetwork(networkName);
}

/** The email as the service receives and the agent signs it: trimmed, with ASCII A to Z lower
 * cased and nothing else changed. Null when that is empty or has no `@`. */
export function normalizeEmail(email: string): string | null {
  const normalized = email.trim().replace(/[A-Z]/g, letter => letter.toLowerCase());
  return normalized.includes("@") ? normalized : null;
}

/** Compared as exact decimals, not floats, so an amount at the limit of a unit's precision is
 * never let through or held back by rounding. */
function compareDecimals(a: string, b: string): number {
  const [aWhole = "", aFraction = ""] = a.split(".");
  const [bWhole = "", bFraction = ""] = b.split(".");
  const places = Math.max(aFraction.length, bFraction.length);
  const x = BigInt(aWhole + aFraction.padEnd(places, "0"));
  const y = BigInt(bWhole + bFraction.padEnd(places, "0"));
  return x < y ? -1 : x > y ? 1 : 0;
}

/** A decimal more than 0 with no sign, exponent, spaces or leading zeros. */
const CANONICAL = /^(0|[1-9]\d*)(\.\d+)?$/;

function isCanonicalAmount(amount: string): boolean {
  return CANONICAL.test(amount) && compareDecimals(amount, "0") > 0;
}

/** Whether any of the voucher is left to claim. */
export function hasRemaining(voucher: Voucher): boolean {
  return compareDecimals(voucher.remaining, "0") > 0;
}

/** Whether `amount` is a canonical decimal more than 0 and at most `remaining`. Canonical, since
 * the amount claimed is the amount the payment request then carries. */
export function isClaimableAmount(amount: string, remaining: string): boolean {
  return (
    isCanonicalAmount(amount) && isDecimalText(remaining) && compareDecimals(amount, remaining) <= 0
  );
}

/** A random version 4 UUID, from `getRandomValues` rather than `crypto.randomUUID`, which
 * older system WebKitGTK builds, the ones release Linux builds run on, do not have. */
export function newRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

type SignedRequest =
  | { kind: "list"; email: string; timestamp: string }
  | {
      kind: "claim";
      email: string;
      timestamp: string;
      voucher_id: string;
      amount: string;
      request_id: string;
    };

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** `request`'s fields with the authentication fields the service checks. The backend signs with
 * the network's own cell and says which it used, checked here so a request never goes out
 * naming one agent and signed by another. */
async function signed(
  network: NetworkInfo,
  request: SignedRequest
): Promise<Record<string, string>> {
  let result: { agent_key: string; dna_hash: string; signature: string };
  try {
    result = await invoke(BACKEND_COMMANDS.SIGN_VOUCHER_REQUEST, {
      installedAppId: network.installedAppId,
      request,
    });
  } catch (e) {
    throw new VoucherServiceError("signing_failed", `Signing failed: ${errorText(e)}`);
  }
  const [dnaHash, agentKey] = network.cellId;
  if (
    result.agent_key !== encodeHashToBase64(agentKey) ||
    result.dna_hash !== encodeHashToBase64(dnaHash)
  ) {
    throw new VoucherServiceError(
      "signing_failed",
      `Signed as ${result.agent_key} on ${result.dna_hash}, not this network's agent`
    );
  }
  const { kind: _kind, ...fields } = request;
  return {
    agent_key: result.agent_key,
    dna_hash: result.dna_hash,
    ...fields,
    signature: result.signature,
  };
}

/** Longest one request may take, reply included. Built from AbortController and a timer, not
 * AbortSignal.timeout: release Linux builds run on the system WebKitGTK, and older ones do not
 * have it. */
const REQUEST_TIMEOUT_MS = 30_000;

const CLOCK_OFF = "This computer's clock is more than 5 minutes off. Set the clock and try again.";

const unreadable = () =>
  new VoucherServiceError("unreadable_reply", "The voucher service's reply is unreadable");

async function post(path: string, body: Record<string, string>): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${voucherServiceUrl()}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const reply = await response.json().catch(() => null);
    if (!response.ok) {
      const error = reply?.error;
      const code = typeof error?.code === "string" ? error.code : "unknown";
      throw new VoucherServiceError(
        code,
        code === "timestamp_out_of_range"
          ? CLOCK_OFF
          : typeof error?.message === "string"
            ? error.message
            : `HTTP ${response.status}`,
        response.status
      );
    }
    if (reply === null || typeof reply !== "object") throw unreadable();
    return reply;
  } catch (e) {
    if (e instanceof VoucherServiceError) throw e;
    if (controller.signal.aborted) {
      throw new VoucherServiceError(
        "request_timeout",
        "The voucher service did not answer in time"
      );
    }
    throw new VoucherServiceError(
      "unreachable",
      `The voucher service cannot be reached: ${errorText(e)}`
    );
  } finally {
    clearTimeout(timer);
  }
}

const isText = (value: unknown): value is string => typeof value === "string";

/** A string the pattern matches. `RegExp.test` alone would pass a number by coercing it. */
const isTextMatching = (pattern: RegExp, value: unknown): value is string =>
  isText(value) && pattern.test(value);

function isClaim(value: any): value is VoucherClaim {
  return (
    isText(value?.claim_id) &&
    isText(value?.amount) &&
    (value?.status === "open" || value?.status === "paid") &&
    isText(value?.payload)
  );
}

/** A reply is checked before any of it is shown or acted on: a voucher missing a field, or with an
 * amount, unit or payer agent the app could not send a payment request with, makes the reply
 * unreadable, not a row with a hole in it. */
function isVoucher(value: any): value is Voucher {
  return (
    isText(value?.id) &&
    isText(value?.type) &&
    isTextMatching(/^\d+$/, value?.unit_index) &&
    isDecimalText(value?.amount) &&
    isDecimalText(value?.remaining) &&
    isText(value?.payer_agent) &&
    isHolochainAgentKey(value.payer_agent) &&
    Array.isArray(value?.claims) &&
    value.claims.every(isClaim)
  );
}

const MISMATCH = "The voucher service's answer did not match the claim";

/** Why a claim answer cannot be paid as asked, or null when it can. The service answers for money
 * the app then requests, so the answer must be the claim the app made, on the voucher it listed. */
function claimAnswerProblem(reply: any, listed: Voucher, amount: string): string | null {
  if (!isClaim(reply?.claim) || !isVoucher(reply?.voucher)) return "its reply is malformed";
  const { claim, voucher } = reply as VoucherClaimResult;
  if (voucher.id !== listed.id) return `it names voucher ${voucher.id}, not ${listed.id}`;
  if (!isCanonicalAmount(claim.amount) || compareDecimals(claim.amount, amount) !== 0) {
    return `it claims ${JSON.stringify(claim.amount)}, not ${amount}`;
  }
  // The payload paid is the claim's own, so the claim must be one its voucher lists, as answered.
  const listedClaim = voucher.claims.find(other => other.claim_id === claim.claim_id);
  if (
    !listedClaim ||
    !isDecimalText(listedClaim.amount) ||
    compareDecimals(listedClaim.amount, claim.amount) !== 0 ||
    listedClaim.status !== claim.status ||
    listedClaim.payload !== claim.payload
  ) {
    return `its voucher does not list claim ${claim.claim_id} as it answered it`;
  }
  if (voucher.unit_index !== listed.unit_index) return "it names another unit";
  if (voucher.payer_agent !== listed.payer_agent) return "it names another payer agent";
  if (!claim.payload) return "it carries no payload";
  if (compareDecimals(voucher.remaining, listed.remaining) > 0) return "its remaining amount grew";
  return null;
}

/** Why an open claim the list returned cannot be sent a payment request, or null when it can. The
 * request takes its unit and agent from the claim's own voucher, which the list check vouched for. */
export function openClaimProblem(voucher: Voucher, claim: VoucherClaim): string | null {
  if (!isCanonicalAmount(claim.amount) || compareDecimals(claim.amount, voucher.amount) > 0) {
    return `${MISMATCH}: it claims ${JSON.stringify(claim.amount)} of a voucher for ${voucher.amount}`;
  }
  if (!claim.payload) return `${MISMATCH}: it carries no payload`;
  return null;
}

function emailToSend(email: string): string {
  const normalized = normalizeEmail(email);
  if (!normalized) throw new VoucherServiceError("invalid_email", "Enter an email address");
  return normalized;
}

/** The vouchers the service holds for this agent and email. */
export async function listVouchers(network: NetworkInfo, email: string): Promise<Voucher[]> {
  const body = await signed(network, {
    kind: "list",
    email: emailToSend(email),
    timestamp: new Date().toISOString(),
  });
  const reply = await post("/v1/vouchers/list", body);
  if (!Array.isArray(reply.vouchers) || !reply.vouchers.every(isVoucher)) throw unreadable();
  return reply.vouchers;
}

/** Claims `amount` of a listed voucher. `requestId` makes a retry claim nothing more: the service
 * answers a repeated request with the claim it already made. Fails with `claim_mismatch` when the
 * answer is not that claim. */
export async function claimVoucher(
  network: NetworkInfo,
  email: string,
  voucher: Voucher,
  amount: string,
  requestId: string
): Promise<VoucherClaimResult> {
  if (!isClaimableAmount(amount, voucher.remaining)) {
    throw new VoucherServiceError(
      "invalid_amount",
      `Claim more than 0 and at most ${voucher.remaining}`
    );
  }
  const body = await signed(network, {
    kind: "claim",
    email: emailToSend(email),
    timestamp: new Date().toISOString(),
    voucher_id: voucher.id,
    amount,
    request_id: requestId,
  });
  const reply = await post("/v1/vouchers/claim", body);
  const problem = claimAnswerProblem(reply, voucher, amount);
  if (problem) throw new VoucherServiceError("claim_mismatch", `${MISMATCH}: ${problem}`);
  return reply;
}

/** By origin, since the build's hc-auth URL and a join code's URL can spell one service
 * differently. Two services on one origin share a record. */
const joiningServiceOf = (url: string) => new URL(url).origin;

export async function recordJoinEmail(
  joiningServiceUrl: string,
  happId: string,
  agentKey: string,
  email: string
): Promise<void> {
  const normalized = normalizeEmail(email);
  if (!normalized || !agentKey) return;
  try {
    await voucherDB.recordJoinEmail(
      joiningServiceOf(joiningServiceUrl),
      happId,
      agentKey,
      normalized
    );
  } catch (e) {
    console.warn("[vouchers] could not record the join's email:", e);
  }
}

/**
 * Fills the installed network's email with the one its agent joined it with at `joiningServiceUrl`,
 * or on a restore with that of `carriedFrom`, its predecessor. Never rejects, since installs await
 * it: a failure is logged, and the Vouchers tab asks instead.
 */
export async function saveJoinEmail(
  installedAppId: string,
  joiningServiceUrl: string | undefined,
  carriedFrom?: string
): Promise<void> {
  if (!joiningServiceUrl) return;
  try {
    const installed = (networks: NetworkInfo[]) =>
      networks.find(network => network.installedAppId === installedAppId);
    const network =
      installed(networkManager.networks.get()) ?? installed(await networkManager.refreshNetworks());
    if (!network) {
      console.warn(`[vouchers] no network ${installedAppId} to save the join's email for`);
      return;
    }
    const email = await voucherDB.takeJoinEmail(
      joiningServiceOf(joiningServiceUrl),
      network.happId ?? "",
      encodeHashToBase64(network.cellId[1])
    );
    if (email) await voucherDB.fillEmail(valueNetworkOf(network), email, carriedFrom);
  } catch (e) {
    console.warn("[vouchers] could not save the join's email:", e);
  }
}

/** The email saved for `valueNetwork`, a network's base64 DNA hash. */
export async function savedJoinEmail(valueNetwork: string): Promise<string | undefined> {
  try {
    return await voucherDB.getEmail(valueNetwork);
  } catch (e) {
    console.warn("[vouchers] could not read the saved email:", e);
    return undefined;
  }
}

/** One payment request: the agent it asks and the note it carries. */
const requestKey = (agent: string, note: string) => `${agent}\n${note}`;

/** Whether `sent`, from `proposalsOnChain`, holds the payment request for this open claim. */
export function isClaimRequested(
  sent: Set<string>,
  voucher: Voucher,
  claim: VoucherClaim
): boolean {
  return sent.has(requestKey(voucher.payer_agent, claim.payload));
}

const HISTORY_PAGE = 100;

/**
 * Every proposal on this agent's own source chain, as the agent it asks and the note it carries,
 * whatever state it is now in. The chain, not this device, is the record of which payment requests
 * were sent: a request is sent once its proposal is committed, whatever becomes of the app after.
 * `readHistory` is the transaction service's `getHistory`, a query of the agent's own chain, read
 * to its end. Throws when the chain cannot be read in full, so a caller never takes "not found"
 * from a read that did not finish.
 */
export async function proposalsOnChain(
  readHistory: (params: PaginationParams) => Promise<PaginatedItems<Transaction>>
): Promise<Set<string>> {
  const sent = new Set<string>();
  let params: PaginationParams = { per_page: HISTORY_PAGE };
  for (;;) {
    const page = await readHistory(params);
    for (const tx of page.items) {
      if (!isDetailsVariant(tx.details, "Proposal")) continue;
      const note = tx.details.Proposal.payload;
      if (typeof note !== "object" || !("SimpleNote" in note)) continue;
      for (const agent of tx.counterparty) sent.add(requestKey(agent, note.SimpleNote));
    }
    if (page.endOfDataReached) return sent;
    const next = page.lastChunkId;
    if (next === null || (params.high_boundary !== undefined && next >= params.high_boundary)) {
      throw new Error("The source chain's history stopped before its end");
    }
    params = { per_page: HISTORY_PAGE, high_boundary: next };
  }
}
