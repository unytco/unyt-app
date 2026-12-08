import { Signal } from "@tnesh-stack/signals";
import { currentNetwork, valueNetworkOf } from "../../services/client/current-value-network";
import type { NetworkInfo } from "../../services/client/network-manager";
import { TransactionService } from "../../services/components/transaction-service";
import { voucherDB } from "../../services/db/voucher-db";
import { migrationModeService } from "../../services/migration-mode-service";
import { isMigrationRequired } from "../../services/migration-update-service";
import {
  claimVoucher,
  hasRemaining,
  isClaimRequested,
  listVouchers,
  newRequestId,
  normalizeEmail,
  openClaimProblem,
  proposalsOnChain,
  VoucherServiceError,
  type Voucher,
  type VoucherClaim,
} from "../../services/voucher-service";

/** What the Vouchers tab shows. `email`: the prompt, holding `email`, `unverified` when the service
 * does not hold that email as verified. `offline`: the service did not answer, or answered that it
 * is unavailable, which is expected while it is not yet running. `list` with an `error`: the list
 * shown, and why the load after it failed. */
export type VouchersView =
  | { kind: "loading" }
  | { kind: "email"; email: string; unverified: boolean }
  | { kind: "offline" }
  | { kind: "error"; message: string }
  | { kind: "list"; error?: string };

export interface VoucherSessionState {
  view: VouchersView;
  /** The listed vouchers with an amount left to claim, in list order. */
  vouchers: Voucher[];
}

/** A claim the service granted, and what its payment request carries. */
export interface GrantedClaim {
  voucher: Voucher;
  amount: string;
  claim: VoucherClaim;
}

/** How a claim ended. `offline`: the service did not answer. `unsent`: the service granted the
 * claim, and its payment request failed; `requestPayment` sends it again. */
export type ClaimOutcome =
  | { kind: "requested" | "unverified" | "offline" }
  | { kind: "failed"; message: string }
  | { kind: "unsent"; granted: GrantedClaim };

/** What the tab and the modal say when the service did not answer a request. */
export const SERVICE_UNAVAILABLE =
  "The voucher redemption service is currently unavailable. Contact customer support or try again later.";

/** Codes for a service that is not online: no answer, no answer in time, or its own `unavailable`. */
const OFFLINE_CODES = ["unreachable", "request_timeout", "unavailable"];

/** What a proxy answers, with no error of the service's own, while the service behind it is down. */
const GATEWAY_DOWN = [502, 503, 504];

const isNotVerified = (e: unknown) =>
  e instanceof VoucherServiceError && e.code === "email_not_verified";

const isOffline = (e: unknown) =>
  e instanceof VoucherServiceError &&
  (OFFLINE_CODES.includes(e.code) ||
    (e.code === "unknown" && GATEWAY_DOWN.includes(e.status ?? 0)));

/** Codes after which the list the user sees is out of date. A mismatched answer may still have
 * made a claim, which the list then shows. */
const STALE_LIST_CODES = [
  "unknown_voucher",
  "voucher_canceled",
  "exceeds_remaining",
  "claim_mismatch",
];

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A claim's end inside the queue. `stale`: it failed in a way that dates the list. */
type ClaimAttempt = ClaimOutcome | { kind: "stale"; message: string };

/**
 * The user's HoloFuel vouchers on the open value network, and the claims made from them. A claim
 * the service grants is paid by a payment request to the voucher's payer agent, carrying the
 * claim's payload as its note. After each list load the session sends that request by itself for
 * each open claim whose request this agent's own chain does not hold, and sends nothing while the
 * chain cannot be read.
 */
export class VoucherSession {
  readonly state = new Signal.State<VoucherSessionState>({
    view: { kind: "loading" },
    vouchers: [],
  });

  /** The network the session reads and writes for, fixed when the tab opens, so a network switch
   * while a claim runs cannot file its records under another. */
  private _network: NetworkInfo | undefined;
  private _networkKey = "";
  private _email = "";
  /** A typed email waiting for the service to list vouchers for it before it is saved, so a typo is
   * never kept and the tab asks again next time. */
  private _emailToSave = false;
  /** Every listed voucher, including those with nothing left to claim: their open claims are sent
   * too. */
  private _listed: Voucher[] = [];
  /** Counts tab openings and list loads. A load's answer and its background send are dropped once a
   * newer one has started. */
  private _load = 0;
  /** Open claims whose payment request this load tried, sent or not: each is tried at most once a
   * load, and one that failed is tried again on the next. */
  private _attempted = new Set<string>();
  /** A claim the service may already have made, kept until it answers, so a retry repeats its
   * `request_id` and claims nothing more. Kept across loads for the same reason. */
  private _pending = new Map<string, { amount: string; requestId: string }>();
  /** Claims and payment requests run one at a time: each signs and writes this agent's chain. */
  private _queue: Promise<unknown> = Promise.resolve();
  private _transactionService = new TransactionService();

  /** The tab opened: the network it is on, then its saved email, then the list. */
  async open(): Promise<void> {
    const load = ++this._load;
    this._listed = [];
    this._emailToSave = false;
    this._set({ view: { kind: "loading" }, vouchers: [] });
    this._network = currentNetwork();
    if (!this._network) {
      this._set({ view: { kind: "error", message: "This value network is not open" } });
      return;
    }
    this._networkKey = valueNetworkOf(this._network);
    let saved: string | undefined;
    try {
      saved = await voucherDB.getEmail(this._networkKey);
    } catch (e) {
      console.warn("[vouchers] Could not read this network's email:", e);
    }
    if (load !== this._load) return;
    const email = normalizeEmail(saved ?? "");
    if (!email) {
      this._set({ view: { kind: "email", email: "", unverified: false } });
      return;
    }
    this._email = email;
    await this.reload();
  }

  /** Lists with a typed email, which is saved for this network, in place of any saved one, once the
   * service lists vouchers for it. */
  async submitEmail(input: string): Promise<void> {
    const email = normalizeEmail(input);
    if (!email || !this._network) return;
    this._email = email;
    this._emailToSave = true;
    await this.reload();
  }

  /** The list again, with the email in use, then the background send. A list on screen stays up
   * while the next one loads, and stays if that load fails. */
  async reload(): Promise<void> {
    if (!this._network) return this.open();
    const load = ++this._load;
    this._attempted = new Set();
    if (this.state.get().view.kind !== "list") this._set({ view: { kind: "loading" } });
    let listed: Voucher[];
    try {
      listed = await listVouchers(this._network, this._email);
    } catch (e) {
      if (load !== this._load) return;
      if (isNotVerified(e)) {
        this._showUnverified();
      } else if (this.state.get().view.kind === "list") {
        this._set({
          view: { kind: "list", error: isOffline(e) ? SERVICE_UNAVAILABLE : errorText(e) },
        });
      } else if (isOffline(e)) {
        this._set({ view: { kind: "offline" } });
      } else {
        this._set({ view: { kind: "error", message: errorText(e) } });
      }
      return;
    }
    if (load !== this._load) return;
    this._listed = listed;
    this._set({ view: { kind: "list" }, vouchers: listed.filter(hasRemaining) });
    if (this._emailToSave) await this._saveTypedEmail();
    void this._sendOpenRequests(load);
  }

  /**
   * Claims `amount` of `voucher`, then sends the payment request for the claim. The amount, unit and
   * agent the request carries are the ones the app checked, never read afresh from the answer.
   */
  async claim(voucher: Voucher, amount: string): Promise<ClaimOutcome> {
    const outcome = await this._exclusive(() => this._claim(voucher, amount));
    if (outcome.kind !== "stale") return outcome;
    await this.reload();
    const view = this.state.get().view;
    return view.kind === "email" && view.unverified
      ? { kind: "unverified" }
      : { kind: "failed", message: outcome.message };
  }

  /**
   * Sends the payment request of a granted claim again, and never claims. Reads the chain first, so
   * a request the conductor took from a call that failed is not sent twice. True once the request
   * is on the chain.
   */
  async requestPayment(granted: GrantedClaim): Promise<boolean> {
    return this._exclusive(async () => {
      const { voucher, amount, claim } = granted;
      try {
        if (isClaimRequested(await this._readChain(), voucher, claim)) return true;
        await this._proposePayment(voucher, amount, claim);
        return true;
      } catch (e) {
        console.warn(`[vouchers] The payment request for ${voucher.id} was not sent:`, e);
        return false;
      }
    });
  }

  private async _claim(voucher: Voucher, amount: string): Promise<ClaimAttempt> {
    const network = this._network;
    if (!network) return { kind: "failed", message: "This value network is not open" };
    const pendingKey = `${this._networkKey}\n${voucher.id}`;
    let pending = this._pending.get(pendingKey);
    if (pending?.amount !== amount) {
      pending = { amount, requestId: newRequestId() };
      this._pending.set(pendingKey, pending);
    }
    let claimed;
    try {
      claimed = await claimVoucher(network, this._email, voucher, amount, pending.requestId);
    } catch (e) {
      const code = e instanceof VoucherServiceError ? e.code : "";
      if (isNotVerified(e)) {
        this._showUnverified();
        return { kind: "unverified" };
      }
      // The claim may have been made, so `pending` keeps its `request_id` for the next try.
      if (isOffline(e)) return { kind: "offline" };
      // Reused for another voucher or amount, so it can never succeed: the next try takes a new one.
      if (code === "request_id_reused") this._pending.delete(pendingKey);
      return { kind: STALE_LIST_CODES.includes(code) ? "stale" : "failed", message: errorText(e) };
    }
    this._pending.delete(pendingKey);
    // The background send leaves this claim to this call, failed or not, until the next load.
    this._attempted.add(claimed.claim.claim_id);
    this._listed = this._listed.map(listed =>
      listed.id === voucher.id ? claimed.voucher : listed
    );
    this._set({ vouchers: this._listed.filter(hasRemaining) });
    // Answered as already paid: there is nothing left to request.
    if (claimed.claim.status === "paid") return { kind: "requested" };
    try {
      await this._proposePayment(voucher, amount, claimed.claim);
    } catch (e) {
      console.warn(`[vouchers] The payment request for ${voucher.id} was not sent:`, e);
      return { kind: "unsent", granted: { voucher, amount, claim: claimed.claim } };
    }
    return { kind: "requested" };
  }

  /** The service does not hold the email in use as verified: the prompt shows it, to correct. */
  private _showUnverified() {
    this._set({ view: { kind: "email", email: this._email, unverified: true } });
  }

  /** The payment request a claim is paid by: to the voucher's payer agent, in its unit, with
   * the claim's payload as the note. */
  private _proposePayment(voucher: Voucher, amount: string, claim: VoucherClaim) {
    return this._transactionService.createProposal(
      { [voucher.unit_index]: amount },
      voucher.payer_agent,
      claim.payload
    );
  }

  /** The payment requests on this agent's own chain, read to its end. */
  private _readChain(): Promise<Set<string>> {
    return proposalsOnChain(params => this._transactionService.getHistory(params));
  }

  private _set(change: Partial<VoucherSessionState>) {
    this.state.set({ ...this.state.get(), ...change });
  }

  private _exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this._queue.then(task);
    this._queue = run.catch(() => undefined);
    return run;
  }

  private async _saveTypedEmail() {
    try {
      await voucherDB.saveEmail(this._networkKey, this._email);
      this._emailToSave = false;
    } catch (e) {
      console.warn("[vouchers] Could not save the email; it is asked for next time:", e);
    }
  }

  /**
   * Sends the payment request for each open claim the chain says was not sent, one at a time in
   * list order, reading the chain afresh before each: a request committed since, or by a call that
   * failed after the conductor took it, must not go out twice. Stops while the chain cannot be read,
   * while a migration is required or its lock is on, and once a newer load starts. Failures are
   * logged; the next load tries again.
   */
  private async _sendOpenRequests(load: number) {
    let more = true;
    while (more) {
      more = await this._exclusive(async () => {
        // A migration takes the payer agent down, so a request now would never be paid.
        const migrating = isMigrationRequired() || migrationModeService.isLocked();
        if (load !== this._load || migrating) return false;
        // No claim is waiting, so there is no chain to read.
        if (!this._nextUnsent(new Set())) return false;
        let onChain: Set<string>;
        try {
          onChain = await this._readChain();
        } catch (e) {
          console.warn("[vouchers] Could not read this agent's payment requests:", e);
          return false;
        }
        const next = this._nextUnsent(onChain);
        if (!next) return false;
        const { voucher, claim } = next;
        this._attempted.add(claim.claim_id);
        const problem = openClaimProblem(voucher, claim);
        if (problem) {
          console.warn(`[vouchers] Not sending the payment request for ${voucher.id}:`, problem);
          return true;
        }
        try {
          await this._proposePayment(voucher, claim.amount, claim);
        } catch (e) {
          console.warn(`[vouchers] The payment request for ${voucher.id} was not sent:`, e);
        }
        return true;
      });
    }
  }

  /** The first open claim in list order not tried in this load and with no request on the chain. */
  private _nextUnsent(onChain: Set<string>): { voucher: Voucher; claim: VoucherClaim } | undefined {
    for (const voucher of this._listed) {
      for (const claim of voucher.claims) {
        if (claim.status !== "open" || this._attempted.has(claim.claim_id)) continue;
        if (!isClaimRequested(onChain, voucher, claim)) return { voucher, claim };
      }
    }
    return undefined;
  }
}
