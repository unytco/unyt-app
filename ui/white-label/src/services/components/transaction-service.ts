import { encodeHashToBase64, Link } from "@holochain/client";
import type {
  CreateCommitmentPayload,
  CreateParkedSpendInput,
  CreateProposalPayload,
  InteractionStatus,
  PaginationParams,
  Transaction,
} from "../../types/transactions";
import {
  isCreditOrDebit,
  isDetailsVariant,
  getInteractionCategory,
} from "../../utils/transaction-helpers";
import { connectionService } from "../client/connection-service";
import { PaginatedItems } from "../client/signal-store/signal";
import { errorMessage, isLinkConsumedError, retryOnDHTPropagation } from "../dht-retry";
import { TTLCache } from "../ttl-cache";

export interface ActionableTransactions {
  invoice_actionable: Transaction[];
  spend_actionable: Transaction[];
}

// New Actionable structure matching Rust Actionable type
export interface Actionable {
  proposal_actionable: Transaction[];
  commitment_actionable: Transaction[];
  accept_actionable: Transaction[];
  reject_actionable: Transaction[];
}

const TRANSACTION_CACHE_TTL_MS = 30_000;
const STATUS_CACHE_TTL_MS = 15_000;

/**
 * Transaction types whose entries the backend's `get_status` zome function
 * does not support. Calling `get_status` with one of these types produces a
 * WasmError: "Status for entry type is not supported".
 *
 * Single source of truth — import this constant wherever a guard is needed
 * instead of hard-coding type lists.
 */
export const STATUS_UNSUPPORTED_TX_TYPES = new Set(["Reject", "Reclaim", "Receipt"]);

export class TransactionService {
  private _txCache = new TTLCache<Transaction>(TRANSACTION_CACHE_TTL_MS);
  private _statusCache = new TTLCache<InteractionStatus>(STATUS_CACHE_TTL_MS);

  constructor() {}

  /** Invalidate cached transaction/status for one id or all (e.g. after accept/reject/collect). */
  invalidateTransactionCache(transactionId?: string): void {
    this._txCache.invalidate(transactionId ?? undefined);
    this._statusCache.invalidate(transactionId ?? undefined);
  }

  /** Clear all caches (used on network switch to prevent stale cross-network data). */
  clearCache(): void {
    this._txCache.invalidate();
    this._statusCache.invalidate();
  }

  // Helper to get unytStore from connectionService
  private get unytStore() {
    return connectionService.unytStore;
  }

  // Helper to wait for unytStore to be available
  private async ensureUnytStore(): Promise<void> {
    if (this.unytStore) {
      return; // Already available
    }

    // Wait for unytStore to be initialized (max 30 seconds)
    const maxAttempts = 60; // 60 attempts * 500ms = 30 seconds
    let attempts = 0;

    while (attempts < maxAttempts) {
      if (this.unytStore) {
        return; // Now available
      }

      // Wait 500ms before checking again
      await new Promise(resolve => setTimeout(resolve, 500));
      attempts++;
    }

    throw new Error(
      "UnytStore not initialized after 30 seconds: connection may have failed. " +
        "Please check your connection to Holochain."
    );
  }

  async getCompleted(): Promise<Transaction[]> {
    try {
      const result = await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_completed_transactions",
        payload: null,
      });
      if (!result) {
        console.warn("Received empty result from getCompletedTransactions");
        return [];
      }
      return result as Transaction[];
    } catch (e) {
      // Return empty array if there's an error
      return [];
    }
  }

  async getActionableLinks(local?: boolean): Promise<Transaction[]> {
    try {
      const result = await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_all_notification_links",
        payload: local ? "Local" : null,
      });
      // const skeletons = result.map((links: Link[]): Transaction => {

      // });
      const extractLinks = (linkType: string, linksArray: Link[]) => {
        return linksArray.map((link: Link) => {
          return {
            id:
              linkType === "Execute"
                ? encodeHashToBase64(link.tag)
                : encodeHashToBase64(link.target),
            completeness: "Incomplete",
            link_type: linkType,
            timestamp: link.timestamp,
            creator: encodeHashToBase64(link.author),
            links: [link],
          } as Transaction;
        });
      };
      let skeletons = [
        ...extractLinks("Proposal", result.proposal || []),
        ...extractLinks("Commitment", result.commitment || []),
        ...extractLinks("Accept", result.accept || []),
        ...extractLinks("Reject", result.reject || []),
        ...extractLinks("Collect", result.incoming_collect_requests || []),
        ...extractLinks("Execute", result.requests_to_execute_agreements || []),
        ...extractLinks("SpendReq", result.requests_to_commit || []),
      ];
      return skeletons as Transaction[];
    } catch (e) {
      throw e;
    }
  }

  async completeNotificationLinks(
    links: Transaction[],
    local: boolean = false
  ): Promise<Transaction[]> {
    const proposalLinks = links
      .filter(link => link.link_type === "Proposal")
      .map(link => link.links)
      .flat();
    const commitmentLinks = links
      .filter(link => link.link_type === "Commitment")
      .map(link => link.links)
      .flat();
    const acceptLinks = links
      .filter(link => link.link_type === "Accept")
      .map(link => link.links)
      .flat();
    const rejectLinks = links
      .filter(link => link.link_type === "Reject")
      .map(link => link.links)
      .flat();
    const collectLinks = links
      .filter(link => link.link_type === "Collect")
      .map(link => link.links)
      .flat();
    const executeLinks = links
      .filter(link => link.link_type === "Execute")
      .map(link => link.links)
      .flat();
    const spendReqLinks = links
      .filter(link => link.link_type === "SpendReq")
      .map(link => link.links)
      .flat();

    const allActionableLinks = [
      ...proposalLinks,
      ...commitmentLinks,
      ...acceptLinks,
      ...rejectLinks,
    ];

    console.debug("execute links", executeLinks);

    // Use Promise.allSettled so a single zome call failure doesn't discard all results
    const [actionableSettled, collectsSettled, executesSettled, spendReqsSettled] =
      await Promise.allSettled([
        allActionableLinks.length > 0
          ? connectionService.enqueueZomeCall({
              cap_secret: null,
              role_name: "alliance",
              zome_name: "transactor",
              fn_name: "get_actionable_transactions",
              payload: { local, input: allActionableLinks },
            })
          : Promise.resolve(null),
        collectLinks.length > 0
          ? connectionService.enqueueZomeCall({
              cap_secret: null,
              role_name: "alliance",
              zome_name: "transactor",
              fn_name: "get_incoming_raves",
              payload: { local, input: collectLinks },
            })
          : Promise.resolve([]),
        executeLinks.length > 0
          ? connectionService.enqueueZomeCall({
              cap_secret: null,
              role_name: "alliance",
              zome_name: "transactor",
              fn_name: "get_requests_to_execute_agreements",
              payload: { local, input: executeLinks },
            })
          : Promise.resolve([]),
        spendReqLinks.length > 0
          ? connectionService.enqueueZomeCall({
              cap_secret: null,
              role_name: "alliance",
              zome_name: "transactor",
              fn_name: "get_sorted_requests_to_spend",
              payload: { local, input: spendReqLinks },
            })
          : Promise.resolve([]),
      ]);

    const actionableResult: Actionable | null =
      actionableSettled.status === "fulfilled" ? actionableSettled.value : null;
    if (actionableSettled.status === "rejected") {
      console.warn("get_actionable_transactions failed:", actionableSettled.reason);
    }

    const completedCollects: Transaction[] =
      collectsSettled.status === "fulfilled" ? (collectsSettled.value as Transaction[]) : [];
    if (collectsSettled.status === "rejected") {
      console.warn("get_incoming_raves failed:", collectsSettled.reason);
    }

    const completedExecutes: Transaction[] =
      executesSettled.status === "fulfilled" ? (executesSettled.value as Transaction[]) : [];
    console.debug("completed executes", completedExecutes);
    if (executesSettled.status === "rejected") {
      console.warn("get_requests_to_execute_agreements failed:", executesSettled.reason);
    }

    const rawSpendReqs = spendReqsSettled.status === "fulfilled" ? spendReqsSettled.value : [];
    if (spendReqsSettled.status === "rejected") {
      console.warn("get_sorted_requests_to_spend failed:", spendReqsSettled.reason);
    }

    // Use flat(Infinity) + type guard to handle any nesting depth from DNA
    const completedSpendReqs: Transaction[] = Array.isArray(rawSpendReqs)
      ? (rawSpendReqs as any[])
          .flat(Infinity)
          .filter(
            (item: any): item is Transaction =>
              item != null && typeof item === "object" && "id" in item
          )
      : rawSpendReqs
        ? [rawSpendReqs as Transaction]
        : [];

    // Deduplicate by transaction ID — the same transaction can appear in
    // multiple zome call results.
    const seenIds = new Set<string>();
    const allCompleted: Transaction[] = [
      ...(actionableResult?.proposal_actionable || []),
      ...(actionableResult?.commitment_actionable || []),
      ...(actionableResult?.accept_actionable || []),
      ...(actionableResult?.reject_actionable || []),
      ...completedCollects,
      ...completedExecutes,
      ...completedSpendReqs,
    ].filter(tx => {
      if (!tx?.id) return false;
      if (seenIds.has(tx.id)) return false;
      seenIds.add(tx.id);
      return true;
    });

    console.debug("Completed notification links:", allCompleted);

    // NB: All data returned from this fn is explciitly for the Action List table.
    // Filter out non-actionable transactions.
    const myPubKey = connectionService.client?.myPubKey;
    const myPubKeyB64 = myPubKey ? encodeHashToBase64(myPubKey) : undefined;
    const allActionable = allCompleted.filter((tx: Transaction) => {
      if (!tx || !tx.tx_type) return false;

      // Receipt and Reclaim are terminal -> they belong in History, not Action List table
      if (tx.tx_type === "Receipt" || tx.tx_type === "Reclaim") return false;

      // RAVE: only keep if user is receiver or executor (ie: user can collect or execute).
      if (tx.tx_type === "RAVE") {
        if (!myPubKeyB64) {
          console.warn("TransactionService: myPubKeyB64 is unavailable, skipping RAVE filtering");
          // Can't determine user's role since pubkey is unavailable, so default to hiding the RAVE to avoid prematurely showing the RAVE as an actionable item
          return false;
        }
        const details = tx.details as any;
        const raveDetails = details?.RAVE;
        if (raveDetails) {
          const receivers: string[] = Array.isArray(raveDetails.receivers)
            ? raveDetails.receivers
            : [];
          const isReceiver = receivers.includes(myPubKeyB64);
          const isExecutor = tx.creator === myPubKeyB64;
          if (!isReceiver && !isExecutor) return false;
        }
      }

      // Accept: only keep if user is the receiver (credit direction) OR the
      // transaction has mixed-sign amounts (trade) meaning the user also has
      // credit lanes they can collect.
      if (tx.tx_type === "Accept" && myPubKeyB64) {
        if (isCreditOrDebit(tx, myPubKeyB64) !== "credit" && getInteractionCategory(tx) !== "trade")
          return false;
      }

      // GroupedParked: only keep if required_action isn't `None`
      if (tx.tx_type === "GroupedParked") {
        const details = tx.details as any;
        const groupedParked = details?.GroupedParked;
        if (groupedParked && groupedParked.required_action === "None") return false;
      }

      return true;
    });

    console.debug("Actionable notification links:", allActionable);
    return allActionable;
  }

  async getHistory(paginationParams?: PaginationParams): Promise<PaginatedItems<Transaction>> {
    try {
      // Backend Pagination requires per_page (u32); null causes Deserialize error
      const payload = paginationParams ?? { per_page: 10 };
      const result = await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_history",
        payload,
      });
      if (!result) {
        console.warn("Received empty result from getHistory");
        return {
          items: [],
          lastChunkId: null,
          endOfDataReached: false,
        };
      }
      const items = result.items as Transaction[];
      return {
        items,
        lastChunkId: result.low_boundary,
        endOfDataReached: result.end_of_chain,
      };
    } catch (e) {
      // Re-throw: a failed fetch must NOT masquerade as a successful empty
      // page. Swallowing it here returned `{ items: [], endOfDataReached: true }`,
      // which the history view rendered as the definitive "No interactions have
      // been completed yet." on an account that HAS history (e.g. right after a
      // reconnect) and suppressed "Load more". Callers that display history
      // catch this and show an error/retry state; polling/verification callers
      // that want "not visible yet → keep waiting" use getHistorySafe below.
      console.warn("getHistory failed:", e);
      throw e;
    }
  }

  /** getHistory for POLLING callers (post-action verification), where a fetch
   * error means "not visible yet, keep polling" rather than a failure to show.
   * Returns an empty page on error instead of throwing — the pre-honest-empty
   * behavior, kept deliberately for these two-phase recheck flows so a
   * transient error right after a reconnect doesn't report a succeeded
   * transaction as unverifiable. */
  async getHistorySafe(paginationParams?: PaginationParams): Promise<PaginatedItems<Transaction>> {
    try {
      return await this.getHistory(paginationParams);
    } catch (_) {
      return { items: [], lastChunkId: null, endOfDataReached: false };
    }
  }

  async createProposal(
    amount: Record<string, string>,
    counterparty: string,
    note?: string
  ): Promise<{ id: string }> {
    try {
      await this.ensureUnytStore();

      const laneDefinitions = await this.unytStore!.getLaneDefinitionsForUnitMap(amount);

      const payload: CreateProposalPayload = {
        counterparty: counterparty,
        amount,
        note: note || null,
        lane_definitions: laneDefinitions,
      };
      if (import.meta.env.DEV) console.debug("createProposal payload:", payload);

      const result = await retryOnDHTPropagation(async () => {
        const callParams = {
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "create_proposal",
          payload,
        };
        // Queued, never called directly: one call at a time is what keeps this write off a
        // source chain another write has already moved. Every DNA commit is
        // ChainTopOrdering::Strict, so the loser of an overlap is refused with HeadMoved, and
        // nothing retries that.
        const res = await connectionService.enqueueZomeCall(callParams);
        return res as string;
      }, "createProposal");

      // The zome call returns ActionHashB64 (a string), so we wrap it in an object with id
      return { id: result };
    } catch (error) {
      throw error; // Let calling code handle the specific error
    }
  }

  async createCommitment(
    amount: Record<string, string>,
    counterparty: string,
    note?: string
  ): Promise<{ id: string }> {
    try {
      await this.ensureUnytStore();

      const laneDefinitions = await this.unytStore!.getLaneDefinitionsForUnitMap(amount);

      const payload: CreateCommitmentPayload = {
        counterparty: counterparty,
        amount,
        note: note || null,
        lane_definitions: laneDefinitions,
      };
      if (import.meta.env.DEV) console.debug("createCommitment payload:", payload);

      const result = await retryOnDHTPropagation(async () => {
        const callParams = {
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "create_commitment",
          payload,
        };
        // Queued for the reason on create_proposal above.
        const res = await connectionService.enqueueZomeCall(callParams);
        return res as string;
      }, "createCommitment");

      // The zome call returns ActionHash (converted to string), so we wrap it in an object with id
      return { id: result };
    } catch (error) {
      throw error; // Let calling code handle the specific error
    }
  }

  async acceptTransaction(transaction: Transaction): Promise<Transaction | string> {
    try {
      // For proposals, we need to commit to them first (creates a commitment)
      if (transaction.tx_type === "Proposal") {
        return await retryOnDHTPropagation(async () => {
          const payload = {
            proposal: transaction.id,
            note: null,
          };
          if (import.meta.env.DEV) console.debug("commitToProposal payload:", payload);

          const result = await connectionService.enqueueZomeCall({
            cap_secret: null,
            role_name: "alliance",
            zome_name: "transactor",
            fn_name: "create_commit_to_proposal",
            payload,
          });

          if (import.meta.env.DEV) console.debug("commitToProposal result:", result);
          this.invalidateTransactionCache(transaction.id);
          return result as string;
        }, `acceptTransaction/commitToProposal(${transaction.id})`);
      } else if (transaction.tx_type === "Commitment") {
        // For commitments, we just accept them
        return await retryOnDHTPropagation(async () => {
          const payload = {
            commitment: transaction.id,
            note: null,
          };
          if (import.meta.env.DEV) console.debug("accept payload:", payload);

          const result = await connectionService.enqueueZomeCall({
            cap_secret: null,
            role_name: "alliance",
            zome_name: "transactor",
            fn_name: "create_accept",
            payload,
          });

          if (import.meta.env.DEV) console.debug("accept result:", result);
          this.invalidateTransactionCache(transaction.id);
          return result as Transaction;
        }, `acceptTransaction/accept(${transaction.id})`);
      } else {
        throw new Error(`Cannot accept transaction of type: ${transaction.tx_type}`);
      }
    } catch (error) {
      throw error; // Let calling code handle the specific error
    }
  }

  async create_collect_from_rave(transaction: Transaction): Promise<Transaction> {
    try {
      return await retryOnDHTPropagation(async () => {
        const payload = transaction;
        if (import.meta.env.DEV) console.debug("create_collect_from_rave payload:", payload);

        const result = await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "create_collect_from_rave",
          payload,
        });

        this.invalidateTransactionCache(transaction.id);
        return result as Transaction;
      }, `create_collect_from_rave(${transaction.id})`);
    } catch (error) {
      throw error; // Let calling code handle the specific error
    }
  }

  async rejectTransaction(
    transaction: Transaction | { id: string; [key: string]: any }
  ): Promise<Transaction> {
    try {
      if (import.meta.env.DEV) console.debug("rejectTransaction payload:", transaction);

      const result = await retryOnDHTPropagation(async () => {
        const res = await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "ignore_notification",
          payload: transaction,
        });
        return res as Transaction;
      }, `rejectTransaction(${transaction.id})`);

      this.invalidateTransactionCache(transaction.id);
      return result;
    } catch (error) {
      throw error;
    }
  }

  /**
   * Reclaim balance after rejection
   */
  async reclaimBalance(rejectTransaction: Transaction): Promise<Transaction> {
    try {
      return await retryOnDHTPropagation(async () => {
        const payload = {
          rejection: rejectTransaction.id,
          note: null,
        };

        if (import.meta.env.DEV) console.debug("reclaimBalance payload:", payload);

        const result = await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "create_reclaim_balance",
          payload,
        });

        if (import.meta.env.DEV) console.debug("reclaimBalance result:", result);
        this.invalidateTransactionCache(rejectTransaction.id);
        return result as Transaction;
      }, `reclaimBalance(${rejectTransaction.id})`);
    } catch (error) {
      throw error;
    }
  }

  /**
   * Counter proposal - create a counter-proposal to an existing proposal
   */
  async counterProposal(
    proposalId: string,
    amount: Record<string, string>,
    note?: string
  ): Promise<string> {
    try {
      const result = await retryOnDHTPropagation(async () => {
        const payload = {
          previous_proposal: proposalId,
          amount,
          note: note || null,
        };

        if (import.meta.env.DEV) console.debug("counterProposal payload:", payload);

        const res = await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "create_counter_proposal",
          payload,
        });

        if (import.meta.env.DEV) console.debug("counterProposal result:", res);
        return res as string;
      }, `counterProposal(${proposalId})`);
      this.invalidateTransactionCache(proposalId);
      return result;
    } catch (error) {
      throw error;
    }
  }

  /**
   * Commit to proposal - agree to a proposal
   */
  async commitToProposal(proposalId: string, note?: string): Promise<string> {
    try {
      const result = await retryOnDHTPropagation(async () => {
        const payload = {
          proposal: proposalId,
          note: note || null,
        };

        if (import.meta.env.DEV) console.debug("commitToProposal payload:", payload);

        const res = await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "create_commit_to_proposal",
          payload,
        });

        if (import.meta.env.DEV) console.debug("commitToProposal result:", res);
        return res as string;
      }, `commitToProposal(${proposalId})`);
      this.invalidateTransactionCache(proposalId);
      return result;
    } catch (error) {
      throw error;
    }
  }

  /**
   * Reject proposal - reject a proposal (works for both proposals and commitments)
   */
  async rejectProposal(proposalId: string, note?: string): Promise<string> {
    try {
      const result = await retryOnDHTPropagation(async () => {
        const payload = {
          proposal: proposalId,
          note: note || null,
        };

        if (import.meta.env.DEV) console.debug("rejectProposal payload:", payload);

        const res = await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "create_reject_proposal",
          payload,
        });

        if (import.meta.env.DEV) console.debug("rejectProposal result:", res);
        return res as string;
      }, `rejectProposal(${proposalId})`);
      this.invalidateTransactionCache(proposalId);
      return result;
    } catch (error) {
      throw error;
    }
  }

  /**
   * accept a commitment
   */
  async create_accept(commitmentId: string, note?: string): Promise<string> {
    try {
      const result = await retryOnDHTPropagation(
        async () => {
          const payload = {
            commitment: commitmentId,
            note: note || null,
          };

          if (import.meta.env.DEV) console.debug("accept payload:", payload);

          const res = await connectionService.enqueueZomeCall({
            cap_secret: null,
            role_name: "alliance",
            zome_name: "transactor",
            fn_name: "create_accept",
            payload,
          });

          if (import.meta.env.DEV) console.debug("accept result:", res);
          return res as string;
        },
        `accept(${commitmentId})`,
        // The accept button exists only because the commitment's notification link
        // was already read locally, so a missing link here means the accept is
        // already made. Retrying spends 30s to arrive at the same answer.
        { terminal: isLinkConsumedError }
      );
      return result;
    } finally {
      // An accept that was refused as already made has moved the chain just as
      // much as one that succeeded, so the cached view of it is stale either way.
      this.invalidateTransactionCache(commitmentId);
    }
  }

  /**
   * Receipt - register a receipt for a accept
   */
  async receipt(acceptId: string, note?: string): Promise<string> {
    try {
      const result = await retryOnDHTPropagation(async () => {
        const payload = {
          hash: acceptId,
          note: note || null,
        };

        if (import.meta.env.DEV) console.debug("create_receipt_for_accept payload:", payload);

        const res = await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "create_receipt_for_accept",
          payload,
        });

        if (import.meta.env.DEV) console.debug("create_receipt_for_accept result:", res);
        return res as string;
      }, `receipt(${acceptId})`);
      this.invalidateTransactionCache(acceptId);
      return result;
    } catch (error) {
      throw error;
    }
  }

  /**
   * Fetch a single transaction by ID. Returns { id: null } if not yet propagated.
   * Results are cached briefly (see TRANSACTION_CACHE_TTL_MS) and in-flight requests are deduplicated.
   */
  async getTransaction(transactionId: string): Promise<Transaction> {
    const cached = this._txCache.get(transactionId);
    if (cached) return cached;
    const inFlight = this._txCache.getInFlight(transactionId);
    if (inFlight) return inFlight;

    const gen = this._txCache.gen;
    const promise = (async (): Promise<Transaction> => {
      try {
        const result = await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "get_transaction",
          payload: transactionId,
        });
        console.debug("get_transaction result:", result);
        const tx = result as Transaction;
        this._txCache.set(transactionId, tx, gen);
        return tx;
      } catch (e) {
        const errorStr = String(e);
        if (
          errorStr.includes("Failed to get Record") ||
          errorStr.includes("Unable to get a record") ||
          errorStr.includes("must_get_valid_record") ||
          errorStr.includes("not found")
        ) {
          console.debug("Transaction not yet propagated, will retry...", transactionId);
          return { id: null } as any;
        }
        console.warn("Error fetching transaction:", e);
        throw e;
      } finally {
        this._txCache.deleteInFlight(transactionId);
      }
    })();
    this._txCache.setInFlight(transactionId, promise);
    return promise;
  }

  /** @deprecated Use getTransaction() instead */
  async getCompletedTransaction(transactionId: string): Promise<Transaction> {
    return this.getTransaction(transactionId);
  }

  async getStatus(transactionId: string, txType?: string): Promise<InteractionStatus> {
    // Proactive guard: if the caller provides a txType that the backend doesn't
    // support, return a synthetic "Completed" status immediately — zero network calls.
    if (txType && STATUS_UNSUPPORTED_TX_TYPES.has(txType)) {
      return {
        id: transactionId,
        status: "Completed",
        action_message: "",
        related_transaction: [],
        validation_receipts: [],
      } as InteractionStatus;
    }

    const cached = this._statusCache.get(transactionId);
    if (cached) return cached;
    const inFlight = this._statusCache.getInFlight(transactionId);
    if (inFlight) return inFlight;

    const gen = this._statusCache.gen;
    const promise = (async (): Promise<InteractionStatus> => {
      try {
        let result = await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "get_status",
          payload: transactionId,
        });
        // Guard a null/undefined result (like the sibling readers) before
        // writing fields onto it — otherwise an empty backend response throws a
        // TypeError instead of a meaningful error the caller can handle.
        if (!result) {
          throw new Error(`No status returned for transaction ${transactionId}`);
        }
        // Return status immediately so UI can show Completed without waiting for DHT.
        // Validation receipts are supplementary — fetch separately for progress bar.
        result.validation_receipts = [];
        result.id = transactionId;
        const status = result as InteractionStatus;
        this._statusCache.set(transactionId, status, gen);
        return status;
      } catch (e) {
        throw e;
      } finally {
        this._statusCache.deleteInFlight(transactionId);
      }
    })();
    this._statusCache.setInFlight(transactionId, promise);
    return promise;
  }

  async getValidationReceipts(transactionId: string): Promise<any[]> {
    try {
      const result = await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "check_validation_receipts",
        payload: transactionId,
      });
      if (import.meta.env.DEV) console.debug("getValidationReceipts result:", result);
      return result as any[];
    } catch (e) {
      throw e;
    }
  }

  /**
   * Extract lane definitions from transaction amounts
   * Collects all unit indices from amounts and gets unique lane definitions
   * Uses unytStore to map unit indices to lane definitions
   */
  private async getLaneDefinitionsFromTransactions(transactions: Transaction[]): Promise<string[]> {
    await this.ensureUnytStore();

    const allAmounts: Record<string, string> = {};

    // Collect all amounts from transactions
    transactions.forEach(tx => {
      // Check transaction amount (primary source)
      if (tx.amount) {
        Object.assign(allAmounts, tx.amount);
      }

      // Check details for additional amounts using discriminated union
      if (isDetailsVariant(tx.details, "ParkedSpend")) {
        const parkedSpend = tx.details.ParkedSpend;
        // ParkedSpend may have amount in new_balance
        if (parkedSpend.new_balance) {
          Object.assign(allAmounts, parkedSpend.new_balance);
        }
      } else if (isDetailsVariant(tx.details, "RAVE")) {
        const rave = tx.details.RAVE;
        if (rave.total_amount) {
          Object.assign(allAmounts, rave.total_amount);
        }
      }
    });

    // Get unique lane definitions from all amounts using unytStore
    // This automatically deduplicates since getLaneDefinitionsForUnitMap returns unique values
    return await this.unytStore!.getLaneDefinitionsForUnitMap(allAmounts);
  }

  /**
   * Create a parked spend
   */
  async createParkedSpend(
    ea_id: string,
    executor: string | null,
    ct_role_id: string | null,
    amount: Record<string, string>,
    spender_payload: any,
    lane_definitions?: string[]
  ): Promise<string> {
    try {
      await this.ensureUnytStore();

      // Use provided lane_definitions if given, otherwise auto-detect from unit map
      const laneDefinitions =
        lane_definitions !== undefined
          ? lane_definitions
          : await this.unytStore!.getLaneDefinitionsForUnitMap(amount);

      const payload: CreateParkedSpendInput = {
        ea_id,
        executor: executor || null,
        ct_role_id: ct_role_id || null,
        amount,
        spender_payload,
        lane_definitions: laneDefinitions,
      };
      // if (import.meta.env.DEV) console.debug("createParkedSpend payload:", payload);

      const result: string = await retryOnDHTPropagation(async () => {
        const res = await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "create_parked_spend",
          payload,
        });
        return res as string;
      }, `createParkedSpend(${ea_id})`);
      this.invalidateTransactionCache();
      return result;
    } catch (error) {
      throw error;
    }
  }

  /**
   * Trigger Transfer In request (formerly "withdrawal request")
   */
  async triggerTransferInRequest(
    id: string,
    mirroring_agent_address: string,
    source_agent_address: string,
    amount: Record<string, string>,
    contract_address: string,
    mirroring_bridging_agent: string,
    source_bridging_agent: string,
    source_dna_hash: string
  ): Promise<void> {
    try {
      const payload = {
        id,
        mirroring_agent_address,
        source_agent_address,
        amount,
        contract_address,
        mirroring_bridging_agent,
        source_bridging_agent,
        source_dna_hash,
      };
      if (import.meta.env.DEV) console.debug("triggerTransferInRequest payload:", payload);

      await retryOnDHTPropagation(async () => {
        await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "trigger_transfer_in_request",
          payload,
        });
      }, `triggerTransferInRequest(${id})`);
    } catch (error) {
      throw error;
    }
  }

  /**
   * Accept paying parked invoice
   */
  async acceptPayingParkedInvoice(
    transactions: Transaction[],
    spender_payload: any
  ): Promise<void> {
    try {
      const laneDefinitions = await this.getLaneDefinitionsFromTransactions(transactions);

      const payload = {
        payload: transactions,
        spender_payload,
        lane_definitions: laneDefinitions,
      };

      const ids = transactions
        .map(tx => tx.id)
        .filter(Boolean)
        .join(",");

      await retryOnDHTPropagation(async () => {
        await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "accept_paying_parked_invoice",
          payload,
        });
      }, `acceptPayingParkedInvoice(${ids})`);

      for (const tx of transactions) {
        if (tx.id) this.invalidateTransactionCache(tx.id);
      }
    } catch (error) {
      throw error;
    }
  }

  /**
   * Execute RAVE
   */
  async executeRave(
    ea_id: string,
    executor_inputs: any,
    links: Transaction[] = [],
    amount?: Record<string, string>
  ): Promise<any> {
    try {
      const { globalDefinitionService } = await import("./global-definition-service");
      const globalDef = await globalDefinitionService.getCurrentGlobalDefinition();
      const globalDefinitionHash = globalDef?.id;
      if (!globalDefinitionHash) {
        throw new Error("Could not retrieve global definition");
      }

      await this.ensureUnytStore();

      let laneDefinitions: string[] = [];
      if (amount) {
        laneDefinitions = await this.unytStore!.getLaneDefinitionsForUnitMap(amount);
      } else if (links.length > 0) {
        laneDefinitions = await this.getLaneDefinitionsFromTransactions(links);
      }

      const payload = {
        executor_inputs: this.deepParseInputs(executor_inputs ?? {}),
        ea_id,
        links,
        lane_definitions: laneDefinitions,
      };

      const run = (global_definition: string) =>
        retryOnDHTPropagation(
          () =>
            connectionService.enqueueZomeCall({
              cap_secret: null,
              role_name: "alliance",
              zome_name: "transactor",
              fn_name: "execute_rave",
              payload: { ...payload, global_definition },
            }),
          `executeRave(${ea_id})`
        );
      let result;
      try {
        result = await run(globalDefinitionHash);
      } catch (error) {
        // The cache can still hold a definition its successor has replaced. The refusal
        // is matched only as far as the hash: the DNA's reason after it carries a source path.
        const refusal = `RAVE names global definition ${globalDefinitionHash}`;
        if (!errorMessage(error).includes(refusal)) throw error;
        globalDefinitionService.invalidateGlobalDefCache();
        const inForce = await globalDefinitionService.getCurrentGlobalDefinition().then(
          definition => definition?.id,
          readError => {
            console.warn(
              `executeRave(${ea_id}): could not read the definition in force`,
              readError
            );
            return undefined;
          }
        );
        if (!inForce || inForce === globalDefinitionHash) throw error;
        result = await run(inForce);
      }

      // A run can change any number of transactions.
      this.invalidateTransactionCache();
      return result;
    } catch (error) {
      throw error;
    }
  }

  private deepParseInputs(value: any): any {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (
        (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]"))
      ) {
        try {
          return this.deepParseInputs(JSON.parse(value));
        } catch {
          return value;
        }
      }
      return value;
    }
    if (Array.isArray(value)) {
      return value.map(item => this.deepParseInputs(item));
    }
    if (typeof value === "object" && value !== null) {
      const result: Record<string, any> = {};
      for (const [key, val] of Object.entries(value)) {
        result[key] = this.deepParseInputs(val);
      }
      return result;
    }
    return value;
  }
}

export const transactionService = new TransactionService();
