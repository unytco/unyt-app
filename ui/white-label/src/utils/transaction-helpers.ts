import {
  AgreementRequiredAction,
  Transaction,
  TransactionDetails,
  Payload,
  TransactionType,
  Units,
} from "../types/transactions";
import type { Reject, RejectHash } from "../types/transactions";
import { UnitDetail, LaneResponse } from "../types/lane";
import { TableType } from "./general";

/**
 * Whether this transaction has reached a terminal stage in its flow — i.e. the
 * transition map for its flow type has `actions: []` for the current stage.
 * `Reject` is always treated as terminal even though Reclaim can follow.
 *
 * Derives from the same transition maps that power `transaction-flow-tree.ts`,
 * making the flow diagram the single source of truth for "is this flow done?".
 */
export function isFlowAtTerminalStage(tx: Transaction, viewerPubKeyB64?: string): boolean {
  if (tx.tx_type === "Reject") return true;
  const map = getTransitionMap(tx);
  const steps = getTransactionFlowSteps(tx, viewerPubKeyB64);
  const lastActive = [...steps]
    .reverse()
    .find(s => s.status === "completed" || s.status === "current");
  if (!lastActive) return false;
  const entry = map[lastActive.label];
  return !!entry && entry.actions.length === 0;
}

export type EndStateReason =
  | "reject-or-reclaim"
  | "authored-negative-commitment"
  | "authored-commitment-needs-receipt"
  | "authored-commitment-receipt"
  | "authored-positive-proposal-without-accept"
  | "authored-positive-proposal-accept"
  | "authored-positive-proposal-accept-mixed-needs-receipt"
  | "authored-positive-proposal-receipt"
  | "single-step"
  | "payment-complete-for-viewer"
  | "trade-committer-at-commitment"
  | "terminal-stage"
  | "non-terminal-fallback-completed"
  | "viewer-authored-accept"
  | "in-progress";

export type EndStateDecision = {
  ended: boolean;
  reason: EndStateReason;
  /**
   * Timestamp to treat as flow-end for display when available.
   * Some viewer-perspective completions intentionally end before terminal tx.
   */
  endedAtTimestamp?: number;
  details?: Record<string, unknown>;
};

type EndStateOptions = {
  /**
   * History-only authored rules:
   * - authored negative Commitment => ended
   * - authored positive Proposal => ended at Accept (or Receipt for mixed-sign Accept)
   */
  applyAuthoredRules?: boolean;
  /** Emit debug details in one place while reconciling status/funds/timing behavior. */
  debugLog?: boolean;
};

function amountSigns(amount: Record<string, string> | undefined): {
  hasPositive: boolean;
  hasNegative: boolean;
} {
  const values = Object.values(amount || {})
    .map(v => parseFloat(v))
    .filter(v => Number.isFinite(v) && v !== 0);
  return {
    hasPositive: values.some(v => v > 0),
    hasNegative: values.some(v => v < 0),
  };
}

function hasStrictlyNegativeAmount(amount: Record<string, string> | undefined): boolean {
  const { hasPositive, hasNegative } = amountSigns(amount);
  return hasNegative && !hasPositive;
}

function hasStrictlyPositiveAmount(amount: Record<string, string> | undefined): boolean {
  const { hasPositive, hasNegative } = amountSigns(amount);
  return hasPositive && !hasNegative;
}

function hasMixedSignAmount(amount: Record<string, string> | undefined): boolean {
  const { hasPositive, hasNegative } = amountSigns(amount);
  return hasPositive && hasNegative;
}

function getFlowTransactionsForEndState(flowHead: Transaction): Transaction[] {
  return collectTransactionsInFlowTree(flowHead);
}

function getInitialFlowTransactionForEndState(flowHead: Transaction): Transaction {
  const all = getFlowTransactionsForEndState(flowHead);
  return all.reduce((earliest, current) =>
    current.timestamp < earliest.timestamp ? current : earliest
  );
}

function latestByType(flowTxs: Transaction[], txType: TransactionType): Transaction | undefined {
  const matches = flowTxs.filter(t => t.tx_type === txType);
  if (matches.length === 0) return undefined;
  return matches.reduce((a, b) => (a.timestamp >= b.timestamp ? a : b));
}

function maybeLogEndState(
  _flowHead: Transaction,
  _viewerPubKeyB64: string | undefined,
  _decision: EndStateDecision
) {
  // console.log("[tx-end-state]", {
  //   txId: flowHead.id,
  //   txType: flowHead.tx_type,
  //   viewerPubKeyB64,
  //   ended: decision.ended,
  //   reason: decision.reason,
  //   endedAtTimestamp: decision.endedAtTimestamp,
  //   ...(decision.details || {}),
  // });
}

const warnedUnexpectedAcceptCreators = new Set<string>();

/**
 * Shared source of truth for viewer-aware "is this flow ended?" decisions.
 * Aligns history/watch status, funds visibility, and end-time semantics.
 */
export function getTransactionEndStateForViewer(
  flowHead: Transaction,
  viewerPubKeyB64?: string,
  opts?: EndStateOptions
): EndStateDecision {
  const applyAuthoredRules = opts?.applyAuthoredRules === true;

  if (flowHead.tx_type === "Reject" || flowHead.tx_type === "Reclaim") {
    const decision: EndStateDecision = {
      ended: true,
      reason: "reject-or-reclaim",
      endedAtTimestamp: flowHead.timestamp,
    };
    if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
    return decision;
  }

  if (flowHead.tx_type === "Receipt") {
    const decision: EndStateDecision = {
      ended: true,
      reason: "single-step",
      endedAtTimestamp: flowHead.timestamp,
    };
    if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
    return decision;
  }

  const flowTxs = getFlowTransactionsForEndState(flowHead);
  const initialTx = getInitialFlowTransactionForEndState(flowHead);

  if (applyAuthoredRules && viewerPubKeyB64 && initialTx.creator === viewerPubKeyB64) {
    if (initialTx.tx_type === "Commitment" && hasStrictlyNegativeAmount(initialTx.amount)) {
      const decision: EndStateDecision = {
        ended: true,
        reason: "authored-negative-commitment",
        endedAtTimestamp: initialTx.timestamp,
        details: { initialTxId: initialTx.id, initialTxType: initialTx.tx_type },
      };
      if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
      return decision;
    }

    if (initialTx.tx_type === "Commitment" && !hasStrictlyNegativeAmount(initialTx.amount)) {
      const receiptByViewer = flowTxs.find(
        t => t.tx_type === TransactionType.Receipt && t.creator === viewerPubKeyB64
      );
      if (!receiptByViewer) {
        const decision: EndStateDecision = {
          ended: false,
          reason: "authored-commitment-needs-receipt",
          details: { initialTxId: initialTx.id, initialTxType: initialTx.tx_type },
        };
        if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
        return decision;
      }
      const decision: EndStateDecision = {
        ended: true,
        reason: "authored-commitment-receipt",
        endedAtTimestamp: receiptByViewer.timestamp,
        details: {
          initialTxId: initialTx.id,
          receiptTxId: receiptByViewer.id,
        },
      };
      if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
      return decision;
    }

    if (initialTx.tx_type === "Proposal" && hasStrictlyPositiveAmount(initialTx.amount)) {
      const acceptTx = latestByType(flowTxs, TransactionType.Accept);
      if (!acceptTx) {
        const decision: EndStateDecision = {
          ended: false,
          reason: "authored-positive-proposal-without-accept",
          details: { initialTxId: initialTx.id, initialTxType: initialTx.tx_type },
        };
        if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
        return decision;
      }

      if (hasMixedSignAmount(acceptTx.amount)) {
        const receiptTx = latestByType(flowTxs, TransactionType.Receipt);
        if (!receiptTx) {
          const decision: EndStateDecision = {
            ended: false,
            reason: "authored-positive-proposal-accept-mixed-needs-receipt",
            details: {
              initialTxId: initialTx.id,
              acceptTxId: acceptTx.id,
            },
          };
          if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
          return decision;
        }
        const decision: EndStateDecision = {
          ended: true,
          reason: "authored-positive-proposal-receipt",
          endedAtTimestamp: receiptTx.timestamp,
          details: {
            initialTxId: initialTx.id,
            acceptTxId: acceptTx.id,
            receiptTxId: receiptTx.id,
          },
        };
        if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
        return decision;
      }

      const decision: EndStateDecision = {
        ended: true,
        reason: "authored-positive-proposal-accept",
        endedAtTimestamp: acceptTx.timestamp,
        details: {
          initialTxId: initialTx.id,
          acceptTxId: acceptTx.id,
          acceptCreator: acceptTx.creator,
        },
      };
      if (acceptTx.creator !== viewerPubKeyB64) {
        const warnKey = `${initialTx.id}:${acceptTx.id}`;
        if (!warnedUnexpectedAcceptCreators.has(warnKey)) {
          warnedUnexpectedAcceptCreators.add(warnKey);
          console.warn("Unexpected Accept creator for authored positive Proposal", {
            proposalId: initialTx.id,
            proposalCreator: initialTx.creator,
            acceptId: acceptTx.id,
            acceptCreator: acceptTx.creator,
            viewerPubKeyB64,
          });
        }
      }
      if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
      return decision;
    }
  }

  if (applyAuthoredRules && viewerPubKeyB64) {
    const acceptByViewer = flowTxs.find(
      t => t.tx_type === TransactionType.Accept && t.creator === viewerPubKeyB64
    );
    if (acceptByViewer) {
      const decision: EndStateDecision = {
        ended: true,
        reason: "viewer-authored-accept",
        endedAtTimestamp: acceptByViewer.timestamp,
      };
      if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
      return decision;
    }
  }

  const historiesLen = flowHead.history?.length ?? 0;
  const multiStep =
    historiesLen > 0 ||
    flowHead.tx_type === TransactionType.Commitment ||
    flowHead.tx_type === TransactionType.Proposal;
  if (!multiStep) {
    const decision: EndStateDecision = {
      ended: true,
      reason: "single-step",
      endedAtTimestamp: flowHead.timestamp,
    };
    if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
    return decision;
  }

  if (isPaymentFlowCompleteForViewer(flowHead, viewerPubKeyB64)) {
    const ref = getReferenceTransactionForReceivedPaymentRequest(flowHead);
    const endedAtTimestamp =
      ref?.timestamp ??
      (flowHead.tx_type === TransactionType.Commitment ? flowHead.timestamp : undefined);
    const decision: EndStateDecision = {
      ended: true,
      reason: "payment-complete-for-viewer",
      ...(endedAtTimestamp != null ? { endedAtTimestamp } : {}),
    };
    if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
    return decision;
  }

  if (viewerPubKeyB64 && getInteractionCategory(flowHead) === "trade") {
    const commitment = latestByType(flowTxs, TransactionType.Commitment);
    const hasProposal = flowTxs.some(t => t.tx_type === TransactionType.Proposal);
    if (hasProposal && commitment && commitment.creator === viewerPubKeyB64) {
      if (hasStrictlyNegativeAmount(commitment.amount)) {
        const terminal = isFlowAtTerminalStage(flowHead, viewerPubKeyB64);
        const decision: EndStateDecision = {
          ended: true,
          reason: "trade-committer-at-commitment",
          endedAtTimestamp: terminal ? flowHead.timestamp : commitment.timestamp,
        };
        if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
        return decision;
      }
      const receiptByViewer = flowTxs.find(
        t => t.tx_type === TransactionType.Receipt && t.creator === viewerPubKeyB64
      );
      if (!receiptByViewer) {
        const decision: EndStateDecision = {
          ended: false,
          reason: "authored-commitment-needs-receipt",
          details: {
            commitmentTxId: commitment.id,
            commitmentCreator: commitment.creator,
          },
        };
        if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
        return decision;
      }
      const decision: EndStateDecision = {
        ended: true,
        reason: "authored-commitment-receipt",
        endedAtTimestamp: receiptByViewer.timestamp,
        details: {
          commitmentTxId: commitment.id,
          receiptTxId: receiptByViewer.id,
        },
      };
      if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
      return decision;
    }
  }

  if (isFlowAtTerminalStage(flowHead, viewerPubKeyB64)) {
    const decision: EndStateDecision = {
      ended: true,
      reason: "terminal-stage",
      endedAtTimestamp: flowHead.timestamp,
    };
    if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
    return decision;
  }

  const isCommitFirstTradePending =
    flowHead.tx_type === "Commitment" &&
    getInteractionCategory(flowHead) === "trade" &&
    !(flowHead.history || []).some(h => h.tx_type === TransactionType.Proposal);
  if (
    historiesLen === 0 &&
    flowHead.tx_type !== TransactionType.Proposal &&
    !isCommitFirstTradePending
  ) {
    const decision: EndStateDecision = {
      ended: true,
      reason: "non-terminal-fallback-completed",
      endedAtTimestamp: flowHead.timestamp,
    };
    if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
    return decision;
  }

  const decision: EndStateDecision = {
    ended: false,
    reason: "in-progress",
    details: {
      isCommitFirstTradePending,
      interactionCategory: getInteractionCategory(flowHead),
      historiesLen,
    },
  };
  if (opts?.debugLog) maybeLogEndState(flowHead, viewerPubKeyB64, decision);
  return decision;
}

export function isTransactionEndedForViewer(
  flowHead: Transaction,
  viewerPubKeyB64?: string,
  opts?: EndStateOptions
): boolean {
  return getTransactionEndStateForViewer(flowHead, viewerPubKeyB64, opts).ended;
}

/**
 * Get the transaction type name from Transaction
 * Returns the variant name matching the DNA naming: Proposal, Commitment, Accept, etc.
 */
export function getTransactionType(tx: Transaction): string {
  return tx.tx_type;
}

/**
 * Determine the interaction type (Transaction vs Agreement)
 * Possible variants for TransactionDetails:
 * - Proposal, Commitment, Accept, Reject, Reclaim, Receipt (Transaction types)
 * - Parked, ParkedSpend, RAVE, GroupedParked (Agreement types)
 */
export function getInteractionType(tx: Transaction): "transaction" | "agreement" {
  if (
    isDetailsVariant(tx.details, "Parked") ||
    isDetailsVariant(tx.details, "ParkedSpend") ||
    isDetailsVariant(tx.details, "RAVE") ||
    isDetailsVariant(tx.details, "GroupedParked")
  ) {
    return "agreement";
  }
  return "transaction";
}

export function isTransferInteraction(tx: Transaction): boolean {
  const agreementTx = findAgreementTransactionInFlow(tx);
  const rawTitle = agreementTx ? getSmartAgreementTitle(agreementTx) : null;
  return isBridgingSmartAgreementRawTitle(rawTitle);
}

/**
 * Find the agreement-type transaction within a flow.
 * Checks the transaction itself, the earliest transaction, and all history items.
 * Returns the first agreement-type transaction found, or null.
 */
export function findAgreementTransactionInFlow(tx: Transaction): Transaction | null {
  if (getInteractionType(tx) === "agreement") return tx;
  const earliest = getEarliestTransaction(tx);
  if (getInteractionType(earliest) === "agreement") return earliest;
  for (const h of tx.history || []) {
    if (getInteractionType(h as Transaction) === "agreement") return h as Transaction;
  }
  return null;
}

/**
 * Determine the interaction category (Payment vs Trade)
 */
export function getInteractionCategory(tx: Transaction): "payment" | "trade" {
  return hasMixedSignAmounts(tx.amount) ? "trade" : "payment";
}

function hasMixedSignAmounts(amount: Record<string, string> | undefined): boolean {
  const nonZero = Object.values(amount || {}).filter((v: string) => v && parseFloat(v) !== 0);
  const hasDebit = nonZero.some((v: string) => v.startsWith("-"));
  const hasCredit = nonZero.some((v: string) => !v.startsWith("-"));
  return hasDebit && hasCredit;
}

function hasNegativeAmount(amount: Record<string, string> | undefined): boolean {
  const nonZero = Object.values(amount || {}).filter((v: string) => v && parseFloat(v) !== 0);
  return nonZero.some((v: string) => v.startsWith("-"));
}

/**
 * Whether the amount record represents a request (no negative amounts = request for payment)
 * vs an offer (has negative amounts = offer to pay). Used for display labels (Request vs Offer).
 */
export function isRequestFromAmount(amount: Record<string, string> | undefined): boolean {
  return !hasNegativeAmount(amount);
}

/**
 * Determine whether a transaction originated from a request flow.
 * - Request = Proposal with no negative amount (request for payment). Offer = has negative (offer to pay).
 * - For derived stages (Commitment, Accept, Receipt, Reject, Reclaim), the presence of a
 *   Proposal with no negative amount in tx.history indicates a request-originated chain.
 * - Genuine 2-way trade proposals (mixed-sign amounts) are excluded.
 */
export function isRequestTransaction(tx: Transaction): boolean {
  const stage = getTransactionType(tx);

  if (stage === "Proposal") {
    return !hasNegativeAmount(tx.amount);
  }

  const requestDerivedStages = ["Commitment", "Accept", "Receipt", "Reject", "Reclaim"];
  if (requestDerivedStages.includes(stage)) {
    return (
      tx.history?.some(
        h => h.tx_type === TransactionType.Proposal && !hasNegativeAmount(h.amount)
      ) ?? false
    );
  }

  return false;
}

/**
 * Extract spenders and receivers from transaction
 * Handles RAVE transactions specially (spenders/receivers are in RAVE details)
 * For other transactions, derives from counterparty array and sign of amount
 */
export function getSpendersAndReceivers(tx: Transaction): {
  spenders: string[];
  receivers: string[];
} {
  // RAVE transactions have spenders and receivers in the details
  if (isDetailsVariant(tx.details, "RAVE")) {
    return {
      spenders: tx.details.RAVE.spenders || [],
      receivers: tx.details.RAVE.receivers || [],
    };
  }

  // Handle Receipts by looking at their source if needed (only when source is a full Transaction object)
  if (isDetailsVariant(tx.details, "Receipt") && tx.counterparty.length === 0) {
    const source = tx.details.Receipt.source;
    if (
      "ExecutionInstance" in source &&
      typeof source.ExecutionInstance === "object" &&
      source.ExecutionInstance !== null
    ) {
      return getSpendersAndReceivers(source.ExecutionInstance);
    }
  }

  const counterparty = tx.counterparty || [];

  // Find the first non-zero amount across all unit indices (not just "0")
  // so that transactions with amounts only in non-base units are handled correctly.
  const amountEntries = tx.amount
    ? Object.entries(tx.amount).sort(([a], [b]) => parseInt(a, 10) - parseInt(b, 10))
    : [];
  const firstNonZero = amountEntries.find(([, val]) => val && parseFloat(val) !== 0);
  const amount = firstNonZero ? firstNonZero[1] : amountEntries[0]?.[1] || "0";
  let isNegative = amount.startsWith("-");

  // Invert the interpretation of the sign for agreement-based transactions
  // to match the UI display logic (negative = Incoming/Positive, positive = Outgoing/Negative)
  if (
    isDetailsVariant(tx.details, "ParkedSpend") ||
    isDetailsVariant(tx.details, "GroupedParked")
  ) {
    isNegative = !isNegative;
  }

  // For most transaction types, the sign of the amount determines the roles of the creator and counterparty
  // - Negative: Creator is spender, counterparty are receivers
  // - Positive: Creator is receiver, counterparty are spenders
  if (
    tx.tx_type === TransactionType.Commitment ||
    tx.tx_type === TransactionType.Proposal ||
    tx.tx_type === TransactionType.Accept ||
    tx.tx_type === TransactionType.Reclaim ||
    tx.tx_type === TransactionType.Receipt ||
    tx.tx_type === TransactionType.Reject ||
    tx.tx_type === TransactionType.Parked ||
    tx.tx_type === TransactionType.ParkedSpend ||
    tx.tx_type === TransactionType.GroupedParked
  ) {
    if (isNegative) {
      return {
        spenders: [tx.creator],
        receivers: counterparty,
      };
    } else {
      return {
        spenders: counterparty,
        receivers: [tx.creator],
      };
    }
  }

  // Fallback (though RAVE is handled above and other types should be covered by the list)
  return {
    spenders: [tx.creator],
    receivers: counterparty,
  };
}

/**
 * Split transaction amount entries by role (debit vs credit) for display in party boxes.
 * Handles undefined/empty/all-zero amount safely (returns empty arrays).
 * Uses the same sign convention as getSpendersAndReceivers: for ParkedSpend and GroupedParked,
 * invert interpretation (negative = credit, positive = debit).
 */
export function getAmountEntriesByRole(tx: Transaction): {
  debit: [string, string][];
  credit: [string, string][];
} {
  const amount = tx.amount;
  if (!amount || typeof amount !== "object") {
    return { debit: [], credit: [] };
  }
  const entries = (Object.entries(amount) as [string, string][])
    .sort(([a], [b]) => parseInt(a, 10) - parseInt(b, 10))
    .filter(([, val]) => val != null && val !== "" && parseFloat(val) !== 0);
  if (entries.length === 0) {
    return { debit: [], credit: [] };
  }

  const invertSign =
    isDetailsVariant(tx.details, "ParkedSpend") || isDetailsVariant(tx.details, "GroupedParked");

  const debit: [string, string][] = [];
  const credit: [string, string][] = [];
  for (const entry of entries) {
    const isNegative = entry[1].startsWith("-");
    const asDebit = invertSign ? !isNegative : isNegative;
    if (asDebit) {
      debit.push(entry);
    } else {
      credit.push(entry);
    }
  }
  // For single-sided transfers (all debit or all credit), show the same amount on the other
  // role so both party boxes display the transfer (spender: -X, receiver: +X).
  if (debit.length > 0 && credit.length === 0) {
    for (const [key, val] of debit) {
      credit.push([key, String(Math.abs(parseFloat(val)))]);
    }
  } else if (credit.length > 0 && debit.length === 0) {
    for (const [key, val] of credit) {
      debit.push([key, String(-Math.abs(parseFloat(val)))]);
    }
  }
  return { debit, credit };
}

/**
 * Determine whether a transaction is a credit or debit relative to an agent.
 * "credit" = agent is a receiver, "debit" = agent is a spender.
 */
export function isCreditOrDebit(tx: Transaction, agentPubKey: string): "credit" | "debit" {
  // ParkedSpend withdrawer (bridging transfer out): amount sign is inverted in
  // {@link getSpendersAndReceivers}; the withdrawer is always the party whose balance decreases.
  if (
    isDetailsVariant(tx.details, "ParkedSpend") &&
    tx.details.ParkedSpend.ct_role_id === "withdrawer"
  ) {
    const d = tx.details.ParkedSpend;
    if (tx.creator === agentPubKey || d.executor === agentPubKey || d.spender === agentPubKey) {
      return "debit";
    }
  }
  const { receivers } = getSpendersAndReceivers(tx);
  return receivers.includes(agentPubKey) ? "credit" : "debit";
}

/**
 * For agreement flows: true when the viewer is a spender or receiver (same parties as isCreditOrDebit).
 * Non-agreement transactions return true so callers can use one check with getInteractionType.
 */
export function agreementFlowInvolvesViewerFunds(
  tx: Transaction,
  viewerPubKeyB64: string | undefined | null
): boolean {
  if (getInteractionType(tx) !== "agreement") {
    return true;
  }
  if (!viewerPubKeyB64) {
    return false;
  }
  const { spenders, receivers } = getSpendersAndReceivers(tx);
  return spenders.includes(viewerPubKeyB64) || receivers.includes(viewerPubKeyB64);
}

/**
 * For table rows keyed by a flow head (e.g. Receipt): use the agreement record inside the flow
 * (RAVE / Parked / …) for party checks, so we do not treat the head as a non-agreement and skip hiding.
 */
export function agreementFundsVisibleForViewerInFlow(
  tx: Transaction,
  viewerPubKeyB64: string | undefined | null
): boolean {
  const agreementTx = findAgreementTransactionInFlow(tx);
  if (!agreementTx) {
    return true;
  }
  return agreementFlowInvolvesViewerFunds(agreementTx, viewerPubKeyB64);
}

/**
 * History / list rows: for RAVE, show amounts and balance when the viewer is on the Collect path
 * (same notion as {@link extractBadgeText}) or is a spender/receiver on the agreement — i.e. when
 * the flow can affect their balance. Otherwise hide. Non-RAVE agreements use
 * {@link agreementFlowInvolvesViewerFunds} on the flow agreement only.
 */
export function agreementHistoryAmountVisibleForViewer(
  flowHeadTx: Transaction,
  viewerPubKeyB64: string | undefined | null
): boolean {
  const agreementTx = findAgreementTransactionInFlow(flowHeadTx);
  if (!agreementTx) {
    return true;
  }
  if (!viewerPubKeyB64) {
    return false;
  }

  if (viewerIsBridgingTransferOutWithdrawerInFlow(flowHeadTx, viewerPubKeyB64)) {
    return true;
  }

  if (isDetailsVariant(agreementTx.details, "RAVE")) {
    const rave = agreementTx.details.RAVE;
    const isCollectByRequiredAction =
      rave.required_action === AgreementRequiredAction.CollectFromRAVE;
    const { receivers } = getSpendersAndReceivers(agreementTx);
    const isReceiver = receivers.includes(viewerPubKeyB64);
    const isExecutor = agreementTx.creator === viewerPubKeyB64;
    const isCollect = isCollectByRequiredAction || (isReceiver && !isExecutor);
    const inFundsParties = agreementFlowInvolvesViewerFunds(agreementTx, viewerPubKeyB64);
    return isCollect || inFundsParties;
  }

  return agreementFlowInvolvesViewerFunds(agreementTx, viewerPubKeyB64);
}

/**
 * CSS class for a **flow parent** amount cell: reject uses line-through; if the flow contains a
 * Reclaim, style from the **latest** Reclaim and viewer role (debit = reclaimed, credit = cancelled).
 * Use for grouped heads whose `tx_type` is not necessarily `Reclaim`.
 */
export function historyParentAmountStrikethroughClass(
  flowHead: Transaction,
  viewerPubKeyB64: string | undefined | null
): "rejected-amount" | "reclaimed-amount" | "cancelled-amount" | "" {
  if (flowHead.tx_type === TransactionType.Reject) return "rejected-amount";
  if (!viewerPubKeyB64) return "";
  const reclaims = collectTransactionsInFlowTree(flowHead).filter(
    t => t.tx_type === TransactionType.Reclaim
  );
  if (reclaims.length === 0) return "";
  const latest = reclaims.reduce((a, b) => (a.timestamp >= b.timestamp ? a : b));
  const cd = isCreditOrDebit(latest, viewerPubKeyB64);
  if (cd === "debit") return "reclaimed-amount";
  if (cd === "credit") return "cancelled-amount";
  return "";
}

/**
 * Get details from the new enum structure
 * Helper to access details in a type-safe way
 */
export function getTransactionDetails(tx: Transaction): TransactionDetails {
  return tx.details;
}

/**
 * Check if details is a specific variant
 * Handles undefined/null cases safely
 * Works with TransactionDetails as an interface (all properties may exist, but only one is set)
 * Returns true if the variant exists and is defined
 */
export function isDetailsVariant<T extends keyof TransactionDetails>(
  details: TransactionDetails | undefined | null,
  variant: T
): boolean {
  if (!details) return false;
  return variant in details && details[variant] !== undefined;
}

/**
 * True when the transaction is a Receipt whose source is an ExecutionInstance
 * (e.g. receipt for a RAVE execution), not an Accept.
 */
export function isReceiptFromExecutionInstance(tx: Transaction): boolean {
  return (
    isDetailsVariant(tx.details, "Receipt") &&
    !!tx.details.Receipt.source &&
    "ExecutionInstance" in tx.details.Receipt.source
  );
}

/**
 * Get payload from transaction details (works with new enum structure)
 * Returns Payload type (SimpleNote | JSON | YAML | None) for standard transactions,
 * or serde_json::Value for Parked/ParkedSpend attached_payload
 */
export function getPayloadFromDetails(details: TransactionDetails): Payload | any | null {
  if (isDetailsVariant(details, "Proposal")) return details.Proposal.payload;
  if (isDetailsVariant(details, "Commitment")) return details.Commitment.payload;
  if (isDetailsVariant(details, "Accept")) return details.Accept.payload;
  if (isDetailsVariant(details, "Reject")) return details.Reject.payload;
  if (isDetailsVariant(details, "Reclaim")) return details.Reclaim.payload;
  if (isDetailsVariant(details, "Receipt")) return details.Receipt.payload;
  if (isDetailsVariant(details, "Parked")) return details.Parked.attached_payload; // serde_json::Value
  if (isDetailsVariant(details, "ParkedSpend")) return details.ParkedSpend.attached_payload; // serde_json::Value
  if (isDetailsVariant(details, "RAVE")) return details.RAVE.required_inputs; // RAVEInput
  if (isDetailsVariant(details, "GroupedParked")) {
    // For grouped parked, get payload from first transaction if available
    const firstTx = details.GroupedParked.attached_transactions[0];
    if (firstTx) {
      return getPayloadFromDetails(firstTx.details);
    }
  }
  return null;
}

/**
 * Extract a note string from a raw Payload value.
 */
export function getNoteFromPayload(payload: Payload | any): string | null {
  if (payload && typeof payload === "object") {
    if ("SimpleNote" in payload) return payload.SimpleNote;
    if (payload.note) return payload.note;
  }
  return null;
}

/**
 * Get note from transaction (SimpleNote from payload)
 * Payload is an enum: SimpleNote(String) | JSON(String) | YAML(String) | None
 */
export function getNoteFromTransaction(tx: Transaction): string | null {
  return getNoteFromPayload(getPayloadFromDetails(tx.details));
}

/**
 * Get smart agreement title from transaction
 */
export function getSmartAgreementTitle(tx: Transaction): string | null {
  const details = tx.details;
  if (isDetailsVariant(details, "Parked")) return details.Parked.smart_agreement_title;
  if (isDetailsVariant(details, "ParkedSpend")) return details.ParkedSpend.smart_agreement_title;
  if (isDetailsVariant(details, "RAVE")) return details.RAVE.smart_agreement_title;
  if (isDetailsVariant(details, "GroupedParked")) {
    const firstTx = details.GroupedParked.attached_transactions[0];
    if (firstTx) {
      return getSmartAgreementTitle(firstTx);
    }
  }
  return null;
}

/**
 * Extract lane_definitions from a single transaction's details.
 * Works for ParkedSpend, RAVE, Proposal, Commitment, Accept, and GroupedParked (recursing into
 * the first attached transaction).  Returns an empty array for types without lane_definitions
 * (e.g. Parked, Receipt, Reject, Reclaim) or when the field is empty on-chain (e.g. RAVE collect).
 */
function getLaneDefsFromSingleTransaction(tx: Transaction): string[] {
  const details = tx.details;
  if (isDetailsVariant(details, "ParkedSpend")) return details.ParkedSpend.lane_definitions;
  if (isDetailsVariant(details, "RAVE")) {
    const raveDefs = details.RAVE.lane_definitions;
    if (raveDefs.length) return raveDefs;
    const smartAgreement = details.RAVE.smart_agreement;
    if (smartAgreement) return [smartAgreement];
    return raveDefs;
  }
  if (isDetailsVariant(details, "Proposal")) return details.Proposal.lane_definitions;
  if (isDetailsVariant(details, "Commitment")) return details.Commitment.lane_definitions;
  if (isDetailsVariant(details, "Accept")) return details.Accept.lane_definitions;
  if (isDetailsVariant(details, "GroupedParked")) {
    const firstTx = details.GroupedParked.attached_transactions[0];
    if (firstTx) return getLaneDefsFromSingleTransaction(firstTx);
  }
  return [];
}

/**
 * Extract lane_definitions from a transaction, searching the flow tree (history chain) when the
 * transaction itself has none.  RAVE collect transactions have empty `lane_definitions` on-chain
 * but the ParkedSpend in their history carries them.
 */
export function getLaneDefsFromTransaction(tx: Transaction): string[] {
  const direct = getLaneDefsFromSingleTransaction(tx);
  if (direct.length) return direct;
  for (const h of tx.history ?? []) {
    const defs = getLaneDefsFromSingleTransaction(h);
    if (defs.length) return defs;
  }
  return [];
}

/**
 * Raw `smart_agreement_title` prefixes for lane bridge RAVE agreements.
 * Keep in sync with bridging templates (e.g. smart_agreement_library_reader, rave-agreement-service).
 */
export const BRIDGING_SMART_AGREEMENT_TITLE_PREFIXES: readonly string[] = [
  "_lane_bridging_unyt",
  "_lane_bridging_yf",
];

/**
 * On-chain RAVE/ParkedSpend records carry the agreement **display** title (e.g. from
 * `agreement_rules_1.json`), not the library template id — see debug `watchStatus` RAVEExecuted
 * payloads with `smart_agreement_title`: "Lane: blockchain bridge (HOT Token)".
 */
const BRIDGING_SMART_AGREEMENT_DISPLAY_MARKERS: readonly string[] = ["lane: blockchain bridge"];

export function isBridgingSmartAgreementRawTitle(rawTitle: string | null | undefined): boolean {
  if (!rawTitle) return false;
  if (BRIDGING_SMART_AGREEMENT_TITLE_PREFIXES.some(prefix => rawTitle.startsWith(prefix))) {
    return true;
  }
  const lower = rawTitle.trim().toLowerCase();
  return BRIDGING_SMART_AGREEMENT_DISPLAY_MARKERS.some(m => lower.includes(m));
}

/**
 * Lane-bridging flow where the viewer is on the ParkedSpend **withdrawer** leg (symmetric to
 * {@link isBridgingTransferInCollectForBadge}). Used so history matches amounts for
 * the same flow when RAVE party rules would otherwise hide the row.
 */
export function viewerIsBridgingTransferOutWithdrawerInFlow(
  flowHeadTx: Transaction,
  viewerPubKeyB64: string | undefined | null
): boolean {
  if (!viewerPubKeyB64) return false;
  const union = collectTransactionsInFlowTreeUnion(flowHeadTx);
  const agreementTx =
    findAgreementTransactionInFlow(flowHeadTx) ??
    union.find(t => getInteractionType(t) === "agreement") ??
    null;
  const rawTitle = agreementTx ? getSmartAgreementTitle(agreementTx) : null;
  if (!isBridgingSmartAgreementRawTitle(rawTitle)) return false;
  return union.some(t => {
    if (!isDetailsVariant(t.details, "ParkedSpend")) return false;
    if (t.details.ParkedSpend.ct_role_id !== "withdrawer") return false;
    const d = t.details.ParkedSpend;
    return (
      t.creator === viewerPubKeyB64 ||
      d.executor === viewerPubKeyB64 ||
      d.spender === viewerPubKeyB64
    );
  });
}

/**
 * RAVE head for a blockchain-bridge **withdraw** execution: matches history/watch when the
 * unified bridging RAVE processed at least one withdrawal (non-empty `computed_values.coupons`).
 */
export function raveBridgingWithdrawTransferOutBadge(
  tx: Transaction,
  viewerPubKeyB64: string | undefined | null
): boolean {
  if (!viewerPubKeyB64) return false;
  if (getTransactionType(tx) !== TransactionType.RAVE || !isDetailsVariant(tx.details, "RAVE")) {
    return false;
  }
  if (!isBridgingSmartAgreementRawTitle(getSmartAgreementTitle(tx))) return false;
  const coupons = tx.details.RAVE.output?.computed_values?.coupons;
  const hasWithdrawals = coupons && typeof coupons === "object" && Object.keys(coupons).length > 0;
  if (!hasWithdrawals) return false;
  const rave = tx.details.RAVE;
  const isCollectByRequiredAction =
    rave.required_action === AgreementRequiredAction.CollectFromRAVE;
  const { receivers } = getSpendersAndReceivers(tx);
  const isReceiver = receivers.includes(viewerPubKeyB64);
  const isExecutor = tx.creator === viewerPubKeyB64;
  const isCollect = isCollectByRequiredAction || (isReceiver && !isExecutor);
  return !isCollect;
}

/**
 * True when the transaction is a RAVE on the viewer's "collect" side for a lane-bridging agreement.
 * Used by `extractBadgeText` (shared-render) to show "Transfer In" symmetrically with
 * ParkedSpend/withdrawer "Transfer Out".
 */
export function isBridgingTransferInCollectForBadge(
  tx: Transaction,
  viewerPubKeyB64: string | undefined
): boolean {
  if (!viewerPubKeyB64) return false;
  if (getTransactionType(tx) !== TransactionType.RAVE || !isDetailsVariant(tx.details, "RAVE")) {
    return false;
  }
  const rawTitle = getSmartAgreementTitle(tx);
  if (!isBridgingSmartAgreementRawTitle(rawTitle)) return false;

  const rave = tx.details.RAVE;
  const isCollectByRequiredAction =
    rave.required_action === AgreementRequiredAction.CollectFromRAVE;
  const { receivers } = getSpendersAndReceivers(tx);
  const isReceiver = receivers.includes(viewerPubKeyB64);
  const isExecutor = tx.creator === viewerPubKeyB64;
  // Lane-bridging RAVE: anyone listed as receiver is on the "Transfer In" leg, even if they
  // also authored the execution (reciprocal to ParkedSpend "Transfer Out").
  const isCollect =
    isCollectByRequiredAction ||
    (isReceiver && !isExecutor) ||
    (isReceiver && isBridgingSmartAgreementRawTitle(rawTitle));
  return isCollect;
}

/**
 * Format a raw smart_agreement_title for display by replacing internal prefixes
 * with user-friendly folder names (e.g. "__system_foo" → "SYS: foo",
 * "_lane_Holo_bar" → "Holo Hosting: bar",
 * "Lane: blockchain bridge" → "<lane name>: blockchain bridge").
 */
export function formatAgreementDisplayTitle(
  rawTitle: string,
  lanes?: LaneResponse[],
  laneDefs?: string[]
): string {
  if (rawTitle.startsWith("__system_")) {
    return "SYS: " + rawTitle.slice("__system_".length).replace(/_/g, " ");
  }
  const laneMatch = rawTitle.match(/^_lane_([^_]+)_(.+)$/);
  if (laneMatch) {
    const [, abbrev, rest] = laneMatch;
    const lane = lanes?.find(l => l.basic_properties.abbreviation === abbrev);
    const prefix = lane ? lane.basic_properties.name : abbrev;
    return prefix + ": " + rest!.replace(/_/g, " ");
  }
  if (rawTitle.startsWith("Lane: ") && lanes?.length && laneDefs?.length) {
    const lane = lanes.find(l => {
      const def = l.definition;
      const ra = def.rave_agreements;
      const allLaneHashes = [
        def.definition_hash,
        def.origin_id,
        ra?.bridging_agreement,
        ra?.credit_limit_adjustment,
        ra?.proof_of_service,
        ...(def.additional_rave_agreements ?? []),
      ].filter(Boolean);
      return laneDefs.some(d => allLaneHashes.includes(d));
    });
    if (lane) {
      return lane.basic_properties.name + ": " + rawTitle.slice("Lane: ".length);
    }
  }
  return rawTitle;
}

/**
 * Historical transaction item extracted from Transaction[] history
 */
export interface HistoricalTransaction {
  type: "Proposal" | "Commitment" | "Accept" | "Reject" | "Reclaim" | "Receipt";
  id: string;
  author: string;
  timestamp: number;
  amount: Record<string, string>;
  payload: Payload;
  historyType: string; // The transaction type (e.g., "Proposal", "Commitment", "Accept")
  /** When true, UI should show a tilde (~) before the time to indicate a derived row, not a real tx record */
  approximateTime?: boolean;
  /** True when this Proposal is a response to a previous proposal (counter-proposal). */
  isCounterProposal?: boolean;
}

/**
 * Convert a single Transaction to HistoricalTransaction (all types including Reclaim, Receipt).
 */
export function transactionToHistorical(tx: Transaction): HistoricalTransaction {
  let type: HistoricalTransaction["type"] = "Proposal";
  if (tx.tx_type === "Commitment") type = "Commitment";
  else if (tx.tx_type === "Accept") type = "Accept";
  else if (tx.tx_type === "Reject") type = "Reject";
  else if (tx.tx_type === "Reclaim") type = "Reclaim";
  else if (tx.tx_type === "Receipt") type = "Receipt";
  else if (tx.tx_type === "Proposal") type = "Proposal";

  const payloadResult = getPayloadFromDetails(tx.details);
  const payload: Payload = payloadResult != null ? (payloadResult as Payload) : "None";

  const hasProposalDetails = type === "Proposal" && isDetailsVariant(tx.details, "Proposal");
  const isCounterProposal = hasProposalDetails && !!tx.details.Proposal.previous_proposal;

  return {
    type,
    id: tx.id,
    author: tx.creator,
    timestamp: tx.timestamp,
    amount: tx.amount ?? {},
    payload,
    historyType: tx.tx_type,
    ...(isCounterProposal ? { isCounterProposal: true } : {}),
  };
}

/**
 * Extract all historical transactions from Transaction[] array
 * Returns a flat array of historical transactions in descending order (most recent first)
 */
export function extractHistoryFromTransactions(history: Transaction[]): HistoricalTransaction[] {
  if (!history || history.length === 0) {
    return [];
  }

  // Convert Transaction[] to HistoricalTransaction[] format
  const results: HistoricalTransaction[] = history.map(tx => transactionToHistorical(tx));

  // Sort by timestamp (most recent first)
  return results.sort((a, b) => b.timestamp - a.timestamp);
}

/**
 * History list including the current transaction (most recent first).
 * Use this in the interaction modal so the current step (e.g. Reclaim) appears in the list.
 * Does not invent rows: use {@link mergeHistoricalFromRelatedChain} with real `related_transaction`
 * data (e.g. from the watch list) when the modal should show the full chain.
 */
export function getHistoryWithCurrent(tx: Transaction): HistoricalTransaction[] {
  // Deduplicate history by id
  const seen = new Set<string>();
  if (tx.id) seen.add(tx.id);
  const dedupedHistory = (tx.history || []).filter(h => {
    if (!h.id || seen.has(h.id)) return false;
    seen.add(h.id);
    return true;
  });
  const fromHistory = extractHistoryFromTransactions(dedupedHistory);
  return [transactionToHistorical(tx), ...fromHistory];
}

/**
 * Appends historical rows for each related transaction not already in the list (by id).
 * Used so the interaction modal can show the same real chain as the watch list.
 */
export function mergeHistoricalFromRelatedChain(
  list: HistoricalTransaction[],
  existingIds: Set<string>,
  related?: Transaction[] | null
): void {
  if (!related?.length) return;
  for (const rtx of related) {
    if (rtx?.id && !existingIds.has(rtx.id)) {
      list.push(transactionToHistorical(rtx));
      existingIds.add(rtx.id);
    }
  }
}

/** Watched (or similar) envelope carrying full chain txs not always present in paginated history. */
export interface RelatedTransactionCarrier {
  related_transaction?: Transaction[] | null;
}

/**
 * Union of flat history + related_transaction from carrier items so sub-row augmentation can
 * find Rejects the history API never returned as top-level rows.
 */
export function mergeTransactionsForHistorySubrowLookup(
  flatHistory: Transaction[],
  carriers?: RelatedTransactionCarrier[] | null
): Transaction[] {
  const byId = new Map<string, Transaction>();
  for (const tx of flatHistory) {
    if (tx?.id) byId.set(String(tx.id), tx);
  }
  if (carriers?.length) {
    for (const c of carriers) {
      for (const rtx of c.related_transaction ?? []) {
        if (rtx?.id && !byId.has(String(rtx.id))) byId.set(String(rtx.id), rtx);
      }
    }
  }
  return [...byId.values()];
}

function reclaimAlreadyLinkedInOut(out: Transaction[], reclaim: Transaction): boolean {
  return out.some(rj => {
    if (rj.tx_type !== "Reject") return false;
    if (!isDetailsVariant(reclaim.details, "Reclaim")) {
      return historyNegotiationOverlap(rj, reclaim);
    }
    return rejectReclaimPartyConsistent(rj, reclaim);
  });
}

/**
 * Expanded history-table stages use `headTx.history` + `headTx` only. A Reclaim that is the
 * grouped parent often omits the Reject from `history` even though the real Reject is still in
 * the flat history feed — or only on watched `related_transaction`. Merge those rejects in
 * (real records only; no synthetic rows).
 */
export function augmentHistorySubrowsWithLinkedRejects(
  headTx: Transaction,
  flatLookup: Transaction[]
): Transaction[] {
  const base = [...(headTx.history || []), headTx];
  if (!flatLookup?.length) {
    return base.sort((a, b) => b.timestamp - a.timestamp);
  }
  const out: Transaction[] = [...base];
  const ids = new Set(out.filter(t => t?.id).map(t => String(t.id)));

  for (const t of base) {
    if (t.tx_type !== "Reclaim") continue;
    if (reclaimAlreadyLinkedInOut(out, t)) continue;

    const emb = isDetailsVariant(t.details, "Reclaim")
      ? getEmbeddedRejectFromReclaim(t)
      : undefined;
    const embKey = emb ? rejectHashKey(normalizeRejectHashStruct(emb.hash)) : null;
    let added: Transaction | undefined;

    if (embKey) {
      for (const cand of flatLookup) {
        if (cand.tx_type !== "Reject" || !cand.id || ids.has(String(cand.id))) continue;
        if (rejectHashKey(getRejectDetailRejectedHash(cand)) === embKey) {
          added = cand;
          break;
        }
      }
    }
    if (!added && emb) {
      for (const cand of flatLookup) {
        if (cand.tx_type !== "Reject" || !cand.id || ids.has(String(cand.id))) continue;
        if (rejectReclaimPartyConsistent(cand, t)) {
          added = cand;
          break;
        }
      }
    }
    if (!added) {
      for (const cand of flatLookup) {
        if (cand.tx_type !== "Reject" || !cand.id || ids.has(String(cand.id))) continue;
        if (historyNegotiationOverlap(cand, t)) {
          added = cand;
          break;
        }
      }
    }
    if (added) {
      out.push(added);
      ids.add(String(added.id));
    }
  }

  return out.sort((a, b) => b.timestamp - a.timestamp);
}

/**
 * Extracts the agreement ID (ActionHash) from a transaction based on its type.
 * Only certain transaction types contain agreement information:
 * - Parked: uses ea_id
 * - ParkedSpend: uses ea_id
 * - RAVE: uses smart_agreement
 * - GroupedParked: extracts ea_id from first attached transaction
 * Returns null if the transaction type doesn't have agreement information.
 */
export function getAgreementIdFromTransaction(tx: Transaction): string | null {
  if (isDetailsVariant(tx.details, "Parked")) {
    return tx.details.Parked.ea_id;
  }

  if (isDetailsVariant(tx.details, "ParkedSpend")) {
    return tx.details.ParkedSpend.ea_id;
  }

  if (isDetailsVariant(tx.details, "RAVE")) {
    return tx.details.RAVE.smart_agreement;
  }

  if (isDetailsVariant(tx.details, "GroupedParked")) {
    // Extract ea_id from the first attached transaction
    const attachedTransactions = tx.details.GroupedParked.attached_transactions;
    if (attachedTransactions.length > 0) {
      const firstTx = attachedTransactions[0];
      if (firstTx) {
        if (isDetailsVariant(firstTx.details, "Parked")) {
          return firstTx.details.Parked.ea_id;
        }
        if (isDetailsVariant(firstTx.details, "ParkedSpend")) {
          return firstTx.details.ParkedSpend.ea_id;
        }
      }
    }
  }

  // Transaction type doesn't have agreement information
  return null;
}

/**
 * Get the executor from a transaction if it exists (for Parked, ParkedSpend, GroupedParked)
 */
export function getExecutorFromTransaction(tx: Transaction): string | null {
  if (isDetailsVariant(tx.details, "Parked")) {
    return tx.details.Parked.executor;
  }
  if (isDetailsVariant(tx.details, "ParkedSpend")) {
    return tx.details.ParkedSpend.executor;
  }
  if (isDetailsVariant(tx.details, "GroupedParked")) {
    const transactions = tx.details.GroupedParked.attached_transactions;
    for (const t of transactions) {
      if (isDetailsVariant(t.details, "Parked")) {
        return t.details.Parked.executor;
      }
      if (isDetailsVariant(t.details, "ParkedSpend")) {
        return t.details.ParkedSpend.executor;
      }
    }
  }
  if (isDetailsVariant(tx.details, "RAVE")) {
    return tx.creator;
  }
  return null;
}

/**
 * Extract all parties involved in a transaction (creator, counterparty, and executor)
 */
export function getAllParties(tx: Transaction): Set<string> {
  const counterparty = Array.isArray(tx.counterparty)
    ? tx.counterparty
    : tx.counterparty
      ? [tx.counterparty as string]
      : [];
  const parties = new Set([...counterparty, tx.creator]);

  // Add executor for parked transactions
  if (isDetailsVariant(tx.details, "Parked")) {
    parties.add(tx.details.Parked.executor);
  } else if (isDetailsVariant(tx.details, "ParkedSpend")) {
    parties.add(tx.details.ParkedSpend.executor);
  } else if (isDetailsVariant(tx.details, "GroupedParked")) {
    let transactions = tx.details.GroupedParked.attached_transactions;
    for (const t of transactions) {
      if (isDetailsVariant(t.details, "Parked")) {
        parties.add(t.details.Parked.executor);
      } else if (isDetailsVariant(t.details, "ParkedSpend")) {
        parties.add(t.details.ParkedSpend.executor);
      }
    }
  } else if (isDetailsVariant(tx.details, "RAVE")) {
    const rave = tx.details.RAVE;
    if (rave.spenders) rave.spenders.forEach(s => parties.add(s));
    if (rave.receivers) rave.receivers.forEach(r => parties.add(r));
  }

  return parties;
}

/**
 * Step in a transaction flow for the wizard-like step map.
 */
export interface FlowStep {
  label: string;
  status: "completed" | "current" | "pending" | "skipped";
  count?: number;
  altLabel?: string;
}

/**
 * Possible action the current user can take in a transaction flow (for watch list modal).
 */
export interface PossibleFlowAction {
  actionId: string;
  labelKey: string;
  variant?: "success" | "danger" | "primary" | "default";
}

/**
 * Return the list of possible actions the current user can take for a transaction.
 * Matches the semantics of action buttons in the action table and transaction-view footer.
 */
export function getPossibleActionsForTransaction(
  tx: Transaction,
  myPubKeyB64: string | undefined,
  roleFromDetermineRole?: string | null
): PossibleFlowAction[] {
  const out: PossibleFlowAction[] = [];
  if (!tx || !myPubKeyB64) return out;

  if (isDetailsVariant(tx.details, "Proposal")) {
    if (Object.keys(tx.amount || {}).length > 1) {
      out.push({ actionId: "counter", labelKey: "counter", variant: "default" });
    }
    out.push({ actionId: "commit", labelKey: "commit", variant: "success" });
    out.push({ actionId: "reject", labelKey: "reject", variant: "danger" });
    return out;
  }

  if (isDetailsVariant(tx.details, "Commitment")) {
    out.push({ actionId: "accept", labelKey: "accept", variant: "success" });
    out.push({ actionId: "reject", labelKey: "reject", variant: "danger" });
    return out;
  }

  if (isDetailsVariant(tx.details, "Accept")) {
    if (isCreditOrDebit(tx, myPubKeyB64) === "credit" || getInteractionCategory(tx) === "trade") {
      out.push({ actionId: "receipt", labelKey: "collect", variant: "success" });
    }
    return out;
  }

  if (isDetailsVariant(tx.details, "RAVE")) {
    const { receivers } = getSpendersAndReceivers(tx);
    const isReceiver = receivers.includes(myPubKeyB64);
    const isExecutor = roleFromDetermineRole === "executor" || tx.creator === myPubKeyB64;
    if (isReceiver) {
      out.push({ actionId: "collect", labelKey: "collect", variant: "success" });
    }
    if (isExecutor) {
      out.push({ actionId: "execute", labelKey: "execute", variant: "primary" });
    }
    return out;
  }

  if (isDetailsVariant(tx.details, "GroupedParked")) {
    const { required_action } = tx.details.GroupedParked;
    if (required_action === AgreementRequiredAction.AcceptPayingParkedInvoice) {
      out.push({ actionId: "pay-invoices", labelKey: "pay", variant: "success" });
    } else if (required_action === AgreementRequiredAction.Execute) {
      out.push({ actionId: "execute", labelKey: "execute", variant: "primary" });
    }
    return out;
  }

  if (isDetailsVariant(tx.details, "Reject")) {
    out.push({ actionId: "reclaim", labelKey: "reclaim", variant: "success" });
    return out;
  }

  return out;
}

/**
 * Copy key for possible-action tags so labels match {@link getTransactionFlowSteps} / step-map wording.
 */
export function getFlowAlignedPossibleActionCopyKey(
  tx: Transaction,
  action: PossibleFlowAction,
  viewerPubKeyB64?: string
): string {
  switch (action.actionId) {
    case "commit":
      return "send";
    case "counter":
      return "counter";
    case "receipt":
    case "collect": {
      const steps = getTransactionFlowSteps(tx, viewerPubKeyB64);
      const receiptStep = steps.find(s => s.label === "Receipt");
      if (receiptStep && (receiptStep.status === "current" || receiptStep.status === "pending")) {
        return "receipt";
      }
      return "collect";
    }
    default:
      return action.labelKey;
  }
}

/**
 * Pubkeys to show as "awaiting action by …" in the history status column when the row would
 * otherwise show the in-progress completion pie. Uses only local transaction + viewer context
 * (no Holochain / watch envelope).
 *
 * **Returns `[]` when:**
 * - Viewer is missing, or the history row would not show the pie (completed, terminal, etc.).
 * - It is the viewer's turn (same role rules as action buttons: proposer vs counterparty on Proposal,
 *   creditor on Commitment, collector on Accept).
 * - The HEAD is an agreement variant (RAVE, Parked, GroupedParked, etc.) — inference is unsafe; keep pie.
 *
 * **May return multiple pubkeys** for multi-party flows; UI shows an identicon per entry.
 */
export function getOutstandingActionAgentsForDisplay(
  tx: Transaction,
  viewerPubKeyB64?: string
): string[] {
  if (!viewerPubKeyB64 || !tx) return [];

  if (tx.tx_type === "Reject" || tx.tx_type === "Reclaim") return [];

  const historiesLen = tx.history?.length ?? 0;
  const multiStep =
    historiesLen > 0 ||
    tx.tx_type === TransactionType.Commitment ||
    tx.tx_type === TransactionType.Proposal;
  if (!multiStep) return [];

  if (isTransactionEndedForViewer(tx, viewerPubKeyB64, { applyAuthoredRules: true })) return [];

  const isCommitFirstTradePending =
    tx.tx_type === "Commitment" &&
    getInteractionCategory(tx) === "trade" &&
    !(tx.history || []).some(h => h.tx_type === TransactionType.Proposal);

  if (historiesLen === 0 && tx.tx_type !== TransactionType.Proposal && !isCommitFirstTradePending)
    return [];

  return inferOutstandingAgentsWhenHistoryWouldShowPie(tx, viewerPubKeyB64);
}

/**
 * Prefer backend/envelope `outstandingActionByAgents` when non-empty; otherwise local inference
 * (same rules as {@link getOutstandingActionAgentsForDisplay}) so watch list matches history.
 *
 * The backend `get_status` is not viewer-aware, so it may return `OutstandingActionBy` even
 * when the viewer has already completed their part (e.g. authored the Accept). Guard with
 * the same viewer-aware check the history table uses before trusting the backend response.
 */
export function mergeBackendOrInferredOutstandingAgents(
  tx: Transaction,
  viewerPubKeyB64: string | undefined,
  envOutstanding: string[] | null | undefined
): string[] | undefined {
  if (
    viewerPubKeyB64 &&
    isTransactionEndedForViewer(tx, viewerPubKeyB64, { applyAuthoredRules: true })
  ) {
    return undefined;
  }
  if (envOutstanding != null && envOutstanding.length > 0) return envOutstanding;
  const inferred = getOutstandingActionAgentsForDisplay(tx, viewerPubKeyB64);
  return inferred.length > 0 ? inferred : undefined;
}

function uniqueNonViewerPubkeys(
  pubkeys: Iterable<string | undefined | null>,
  viewer: string
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const p of pubkeys) {
    if (!p || p === viewer || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

function inferPartiesOtherThanViewer(tx: Transaction, viewer: string): string[] {
  const pool: string[] = [];
  for (const c of tx.counterparty || []) pool.push(c);
  if (tx.creator) pool.push(tx.creator);
  const { spenders, receivers } = getSpendersAndReceivers(tx);
  pool.push(...spenders, ...receivers);
  return uniqueNonViewerPubkeys(pool, viewer);
}

function inferOutstandingAgentsWhenHistoryWouldShowPie(tx: Transaction, viewer: string): string[] {
  if (
    isDetailsVariant(tx.details, "Parked") ||
    isDetailsVariant(tx.details, "ParkedSpend") ||
    isDetailsVariant(tx.details, "RAVE") ||
    isDetailsVariant(tx.details, "GroupedParked")
  ) {
    return [];
  }

  // Commit-first trade: waiting on the other party (no Proposal in chain yet).
  if (
    tx.tx_type === TransactionType.Commitment &&
    getInteractionCategory(tx) === "trade" &&
    !(tx.history || []).some(h => h.tx_type === TransactionType.Proposal)
  ) {
    const others = inferPartiesOtherThanViewer(tx, viewer);
    return others.length > 0 ? others : [];
  }

  if (tx.tx_type === TransactionType.Proposal && isDetailsVariant(tx.details, "Proposal")) {
    if (tx.creator === viewer) {
      const fromCp = uniqueNonViewerPubkeys(tx.counterparty || [], viewer);
      if (fromCp.length > 0) return fromCp;
      const { receivers } = getSpendersAndReceivers(tx);
      return uniqueNonViewerPubkeys(receivers, viewer);
    }
    return [];
  }

  if (tx.tx_type === TransactionType.Commitment && isDetailsVariant(tx.details, "Commitment")) {
    if (isCreditOrDebit(tx, viewer) === "credit") return [];
    const { receivers } = getSpendersAndReceivers(tx);
    const fromReceivers = uniqueNonViewerPubkeys(receivers, viewer);
    if (fromReceivers.length > 0) return fromReceivers;
    return uniqueNonViewerPubkeys(tx.counterparty || [], viewer);
  }

  if (tx.tx_type === TransactionType.Accept && isDetailsVariant(tx.details, "Accept")) {
    if (isCreditOrDebit(tx, viewer) === "credit") return [];
    const { receivers } = getSpendersAndReceivers(tx);
    return uniqueNonViewerPubkeys(receivers, viewer);
  }

  if (getPossibleActionsForTransaction(tx, viewer, null).length > 0) return [];

  return inferPartiesOtherThanViewer(tx, viewer);
}

/**
 * Determine whether the original proposal in a transaction chain has any
 * negative (spending) amount component among its non-zero values.
 */
function proposalHasNegativeAmount(tx: Transaction): boolean {
  const proposals = (tx.history || [])
    .filter(h => h.tx_type === TransactionType.Proposal)
    .sort((a, b) => a.timestamp - b.timestamp);
  const earliest = proposals[0] || (tx.tx_type === TransactionType.Proposal ? tx : null);
  if (!earliest) return false;
  const vals = Object.values(earliest.amount || {}).filter(v => v && parseFloat(v) !== 0);
  return vals.some(v => v.startsWith("-"));
}

/**
 * Determine the canonical flow steps and their status for a transaction.
 * Produces user-facing step labels per transaction type:
 *   Payment Offer:       Send (sender) | Send -> Accept (receiver)
 *   Payment Request:     Invoice -> Send -> Accept
 *   Commit-first Trade:  Send -> Accept -> Receipt  (e.g., HOT to HF swap)
 *   2-Way Trade:         Propose -> Counter -> Send
 *   Agreement:           Spend -> Execute -> Collect
 *   Rejection:           Invoice/Propose -> Send -> Reject -> Reclaim
 */
export function getTransactionFlowSteps(tx: Transaction, viewerPubKeyB64?: string): FlowStep[] {
  if (!tx) return [];

  const isAgreementType =
    tx.tx_type === TransactionType.Parked ||
    tx.tx_type === TransactionType.ParkedSpend ||
    tx.tx_type === TransactionType.RAVE ||
    tx.tx_type === TransactionType.GroupedParked;

  if (isAgreementType) {
    const agreementOrder = ["Spend", "Execute", "Collect"];
    let currentIdx: number;
    if (tx.tx_type === TransactionType.Parked) currentIdx = 0;
    else if (
      tx.tx_type === TransactionType.ParkedSpend ||
      tx.tx_type === TransactionType.GroupedParked
    )
      currentIdx = 1;
    else currentIdx = 2; // RAVE

    return agreementOrder.map((label, i) => ({
      label,
      status:
        i < currentIdx
          ? ("completed" as const)
          : i === currentIdx
            ? ("current" as const)
            : ("pending" as const),
    }));
  }

  // --- Agreement-flow sub-payment (e.g. Receipt from an ExecutionInstance) ---
  // Build wizard steps from actual history so labels match the history section.
  if (findAgreementTransactionInFlow(tx)) {
    const agreementTxTypes = new Set<string>([
      TransactionType.Parked,
      TransactionType.ParkedSpend,
      TransactionType.RAVE,
      TransactionType.GroupedParked,
    ]);

    const historyItems = (tx.history || [])
      .slice()
      .sort((a, b) => a.timestamp - b.timestamp)
      .filter(h => !agreementTxTypes.has(h.tx_type));

    const seen = new Set<string>();
    const uniqueTypes: string[] = [];
    for (const h of historyItems) {
      if (!seen.has(h.tx_type)) {
        seen.add(h.tx_type);
        uniqueTypes.push(h.tx_type);
      }
    }
    if (!agreementTxTypes.has(tx.tx_type) && !seen.has(tx.tx_type)) {
      uniqueTypes.push(tx.tx_type);
    }

    const isRequest = isRequestTransaction(tx);

    return uniqueTypes.map((txType, i) => {
      let label: string;
      if (txType === TransactionType.Proposal) {
        label = isRequest ? "Request" : "Offer";
      } else if (txType === TransactionType.Commitment) {
        label = "Send";
      } else if (txType === TransactionType.Reclaim) {
        const isReclaimer = !!viewerPubKeyB64 && isCreditOrDebit(tx, viewerPubKeyB64) === "debit";
        label = isReclaimer ? TransactionType.Reclaim : "Cancelled";
      } else {
        label = txType; // Accept, Reject, Receipt, etc.
      }

      const isLast = i === uniqueTypes.length - 1;
      return {
        label,
        status: isLast ? ("current" as const) : ("completed" as const),
      };
    });
  }

  // --- Build history list ---
  const allTxTypes: string[] = (tx.history || [])
    .slice()
    .sort((a, b) => a.timestamp - b.timestamp)
    .map(h => h.tx_type);
  allTxTypes.push(tx.tx_type);

  const hasReject = allTxTypes.includes(TransactionType.Reject);
  const hasReclaim = allTxTypes.includes(TransactionType.Reclaim);
  const proposalCount = allTxTypes.filter(t => t === TransactionType.Proposal).length;

  // --- Rejection flow: [Invoice|Propose] -> (Send if present) -> Reject (-> Reclaim only if it occurred) ---
  if (hasReject || hasReclaim) {
    const isTradeTx = getInteractionCategory(tx) === "trade";
    const isPaymentRequest = isRequestTransaction(tx);
    const steps: FlowStep[] = [];
    if (isTradeTx || isPaymentRequest) {
      const firstLabel = isPaymentRequest ? "Request" : "Propose";
      steps.push({
        label: firstLabel,
        status: "completed",
        ...(proposalCount > 1 ? { count: proposalCount } : {}),
      });
    }

    const hasCommitment = allTxTypes.includes(TransactionType.Commitment);
    const hasAccept = allTxTypes.includes(TransactionType.Accept);
    if (hasCommitment || hasAccept) {
      steps.push({ label: "Send", status: "completed" });
    }

    if (hasReclaim) {
      steps.push({ label: TransactionType.Reject, status: "completed" });
      const isReclaimer = !!viewerPubKeyB64 && isCreditOrDebit(tx, viewerPubKeyB64) === "debit";
      const reclaimLabel = isReclaimer ? TransactionType.Reclaim : "Cancelled";
      steps.push({
        label: reclaimLabel,
        status: tx.tx_type === TransactionType.Reclaim ? "current" : "completed",
      });
    } else {
      steps.push({
        label: TransactionType.Reject,
        status: tx.tx_type === TransactionType.Reject ? "completed" : "current",
      });
    }
    return steps;
  }

  const isTrade = getInteractionCategory(tx) === "trade";

  if (isTrade) {
    const pastCommitment =
      tx.tx_type === TransactionType.Commitment ||
      tx.tx_type === TransactionType.Accept ||
      tx.tx_type === TransactionType.Receipt;
    const pastAccept =
      tx.tx_type === TransactionType.Accept || tx.tx_type === TransactionType.Receipt;

    // --- Commit-first trade (e.g., HOT to HF swap): no proposal phase ---
    if (proposalCount === 0) {
      const pastReceipt = tx.tx_type === TransactionType.Receipt;
      const sendStatus: FlowStep["status"] = "completed";
      const acceptStatus: FlowStep["status"] = pastAccept ? "completed" : "current";
      const receiptStatus: FlowStep["status"] = pastReceipt
        ? "completed"
        : pastAccept
          ? "current"
          : "pending";
      return [
        { label: "Send", status: sendStatus },
        { label: "Accept", status: acceptStatus },
        { label: "Receipt", status: receiptStatus },
      ];
    }

    // --- Regular trade flow ---
    const counterCount = proposalCount - 1;
    const proposeStatus: FlowStep["status"] = "completed";

    let counterStatus: FlowStep["status"];
    if (pastCommitment) {
      counterStatus = counterCount > 0 ? "completed" : "skipped";
    } else {
      counterStatus = "current";
    }

    // The agent who received the proposal and agreed (Commitment) — their
    // flow ends at Agree. The Accept belongs to the other party.
    const allTxs = [...(tx.history || []), tx];
    const commitment = allTxs.find(t => t.tx_type === TransactionType.Commitment);
    const isViewerCommitter = !!(
      viewerPubKeyB64 &&
      commitment &&
      commitment.creator === viewerPubKeyB64
    );

    if (isViewerCommitter && pastCommitment) {
      if (pastAccept) {
        const pastReceipt = tx.tx_type === TransactionType.Receipt;
        const steps: FlowStep[] = [{ label: "Propose", status: "completed" as const }];
        if (counterCount > 0) {
          steps.push({ label: "Counter", status: "completed" as const, count: counterCount });
        }
        steps.push(
          { label: "Send", status: "completed" as const },
          { label: "Accept", status: "completed" as const },
          { label: "Receipt", status: pastReceipt ? ("completed" as const) : ("current" as const) }
        );
        return steps;
      }
      return [
        { label: "Propose", status: "completed" as const },
        {
          label: "Counter",
          status: counterStatus,
          ...(counterCount > 0 ? { count: counterCount } : {}),
        },
        { label: "Send", status: "completed" as const },
      ];
    }

    // Proposer's flow: Propose -> Counter -> Send -> Accept
    const sendStatus: FlowStep["status"] = pastCommitment ? "completed" : "pending";

    const acceptStatus: FlowStep["status"] = pastAccept
      ? "completed"
      : pastCommitment
        ? "current"
        : "pending";

    return [
      { label: "Propose", status: proposeStatus },
      {
        label: "Counter",
        status: counterStatus,
        ...(counterCount > 0 ? { count: counterCount } : {}),
      },
      { label: "Send", status: sendStatus },
      { label: "Accept", status: acceptStatus },
    ];
  }

  // Use isRequestTransaction so we classify correctly when history omits the Proposal (e.g. Accept with history [Commitment] only).
  const isPaymentRequest = isRequestTransaction(tx);
  if (isPaymentRequest) {
    // --- Payment Request flow ---
    // Recipient of the request (who received the invoice / will pay) = spender = debit. Sees 2 stages: Request -> Send; completion = Commitment.
    // Sender of the request (who sent the invoice / will receive payment) = receiver = credit. Sees 3 stages: Request -> Send -> Accept; completion = Accept/Receipt.
    const isRecipient = !!viewerPubKeyB64 && isCreditOrDebit(tx, viewerPubKeyB64) === "debit";

    if (isRecipient) {
      const stepMap: [string, TransactionType][] = [
        ["Request", TransactionType.Proposal],
        ["Send", TransactionType.Commitment],
      ];
      const atSendOrLater =
        tx.tx_type === TransactionType.Commitment ||
        tx.tx_type === TransactionType.Accept ||
        tx.tx_type === TransactionType.Receipt;
      if (atSendOrLater) {
        return stepMap.map(([label]) => ({ label, status: "completed" as const }));
      }
      const backendOrder = stepMap.map(([, t]) => t);
      const currentIndex = backendOrder.indexOf(tx.tx_type as TransactionType);
      return stepMap.map(([label], i) => ({
        label,
        status:
          i <= currentIndex
            ? ("completed" as const)
            : i === currentIndex + 1
              ? ("current" as const)
              : ("pending" as const),
      }));
    }

    const stepMap: [string, TransactionType][] = [
      ["Request", TransactionType.Proposal],
      ["Send", TransactionType.Commitment],
      ["Accept", TransactionType.Accept],
    ];
    if (tx.tx_type === TransactionType.Accept || tx.tx_type === TransactionType.Receipt) {
      return stepMap.map(([label]) => ({ label, status: "completed" as const }));
    }
    const backendOrder = stepMap.map(([, t]) => t);
    const currentIndex = backendOrder.indexOf(tx.tx_type as TransactionType);
    return stepMap.map(([label], i) => ({
      label,
      status:
        i <= currentIndex
          ? ("completed" as const)
          : i === currentIndex + 1
            ? ("current" as const)
            : ("pending" as const),
    }));
  }

  // --- Payment Offer flow ---
  // Sender (debit) sees: Send (single step; their path ends at Commitment)
  const isSender = !!viewerPubKeyB64 && isCreditOrDebit(tx, viewerPubKeyB64) === "debit";

  if (isSender) {
    const atSendOrLater =
      tx.tx_type === TransactionType.Commitment ||
      tx.tx_type === TransactionType.Accept ||
      tx.tx_type === TransactionType.Receipt;
    return [
      { label: "Send", status: atSendOrLater ? ("completed" as const) : ("current" as const) },
    ];
  }

  // Receiver (credit) sees: Send → Accept
  const stepMap: [string, TransactionType][] = [
    ["Send", TransactionType.Commitment],
    ["Accept", TransactionType.Accept],
  ];
  const atAcceptOrReceipt =
    tx.tx_type === TransactionType.Accept || tx.tx_type === TransactionType.Receipt;
  if (atAcceptOrReceipt) {
    return stepMap.map(([label]) => ({ label, status: "completed" as const }));
  }
  const backendOrder = stepMap.map(([, t]) => t);
  const currentIndex = backendOrder.indexOf(tx.tx_type as TransactionType);
  return stepMap.map(([label], i) => ({
    label,
    status:
      i <= currentIndex
        ? ("completed" as const)
        : i === currentIndex + 1
          ? ("current" as const)
          : ("pending" as const),
  }));
}

/**
 * For a received Payment Request (invoice) at Accept or Receipt, returns the Commitment (Agree) transaction
 * from history so the UI can use the agreement stage as the reference for completed status and time.
 */
export function getReferenceTransactionForReceivedPaymentRequest(
  tx: Transaction
): Transaction | null {
  if (!tx.history || tx.history.length === 0) return null;
  if (tx.tx_type !== TransactionType.Accept && tx.tx_type !== TransactionType.Receipt) return null;
  const commitment = tx.history.find(h => h.tx_type === TransactionType.Commitment);
  return commitment ?? null;
}

/**
 * True when the flow is complete from the viewer's perspective (for table status and end time).
 * For the debit (spending) side of any non-trade payment, completion = Commitment or later.
 * This covers both Payment Requests (received invoice) and Payment Offers (sent payment).
 */
export function isPaymentFlowCompleteForViewer(tx: Transaction, viewerPubKeyB64?: string): boolean {
  if (!viewerPubKeyB64) return false;
  if (getInteractionCategory(tx) === "trade") return false;
  if (isCreditOrDebit(tx, viewerPubKeyB64) !== "debit") return false;
  return (
    tx.tx_type === TransactionType.Commitment ||
    tx.tx_type === TransactionType.Accept ||
    tx.tx_type === TransactionType.Receipt
  );
}

/**
 * Returns the timestamp to show as "End" in the table for this transaction and viewer.
 * For recipient of Payment Request at Commitment+, returns the Commitment (agreement) timestamp.
 */
export function getFlowEndTimestampForDisplay(
  tx: Transaction,
  viewerPubKeyB64?: string
): number | null {
  const endState = getTransactionEndStateForViewer(tx, viewerPubKeyB64, {
    applyAuthoredRules: true,
  });
  if (endState.ended && endState.endedAtTimestamp != null) return endState.endedAtTimestamp;
  if (endState.ended) return tx.timestamp;
  return null;
}

/**
 * Return the earliest (oldest) transaction in a flow.
 * Searches tx.history and tx itself, returning whichever has the smallest timestamp.
 */
export function getEarliestTransaction(tx: Transaction): Transaction {
  if (!tx.history || tx.history.length === 0) return tx;
  return [...tx.history, tx].reduce((earliest, h) =>
    h.timestamp < earliest.timestamp ? h : earliest
  );
}

function transactionHasNonZeroAmount(t: Transaction): boolean {
  const amt = t.amount;
  if (!amt || typeof amt !== "object") return false;
  for (const v of Object.values(amt)) {
    if (v == null || String(v).trim() === "") continue;
    const n = parseFloat(String(v).replace(/^[-+]/, ""));
    if (!Number.isNaN(n) && n !== 0) return true;
  }
  return false;
}

/** Deduped walk of `flowHead` plus nested `history` (same tree history-table uses for reclaim checks). */
export function collectTransactionsInFlowTree(flowHead: Transaction): Transaction[] {
  const seen = new Set<string>();
  const walk = (tx: Transaction): Transaction[] => {
    if (tx?.id) {
      const id = String(tx.id);
      if (seen.has(id)) return [];
      seen.add(id);
    }
    const out: Transaction[] = [tx];
    for (const h of tx.history ?? []) {
      out.push(...walk(h as Transaction));
    }
    return out;
  };
  return walk(flowHead);
}

/** Prefer the copy that yields more nested txs when walked as its own root (handles duplicate ids). */
function pickRicherTransactionCopy(a: Transaction, b: Transaction): Transaction {
  const wa = collectTransactionsInFlowTree(a).length;
  const wb = collectTransactionsInFlowTree(b).length;
  if (wb !== wa) return wb > wa ? b : a;
  const ah = a.history?.length ?? 0;
  const bh = b.history?.length ?? 0;
  return bh > ah ? b : a;
}

/**
 * Like {@link collectTransactionsInFlowTree}, but also unions txs reachable from optional
 * `flowHead.related_transaction` (watch payloads). When the same `id` appears twice, keeps the
 * graphically richer copy so a shallow parent embedded in `history` does not hide a **ParkedSpend**
 * subtree that only exists on the related copy — matching what Recent History shows.
 */
export function collectTransactionsInFlowTreeUnion(flowHead: Transaction): Transaction[] {
  const byId = new Map<string, Transaction>();
  const put = (t: Transaction) => {
    if (t?.id == null || t.id === "") return;
    const id = String(t.id);
    const prev = byId.get(id);
    byId.set(id, prev ? pickRicherTransactionCopy(prev, t) : t);
  };
  for (const t of collectTransactionsInFlowTree(flowHead)) {
    put(t);
  }
  const related = (flowHead as Transaction & { related_transaction?: Transaction[] })
    .related_transaction;
  if (related?.length) {
    for (const r of related) {
      for (const t of collectTransactionsInFlowTree(r)) {
        put(t);
      }
    }
  }
  return [...byId.values()];
}

/**
 * When `related_transaction` holds stages not linked under `root.history` (common on watch items),
 * append missing entries so {@link collectTransactionsInFlowTree} and badge/amount helpers see the
 * full flow (e.g. ParkedSpend withdrawer after a RAVE parent).
 */
export function flowRootWithRelatedTransactions(
  root: Transaction,
  related: Transaction[] | null | undefined
): Transaction {
  if (!related?.length) return root;
  const inTree = new Set(
    collectTransactionsInFlowTree(root)
      .map(t => t.id)
      .filter((id): id is string => id != null && id !== "")
      .map(String)
  );
  const extra = related.filter(t => t.id != null && t.id !== "" && !inTree.has(String(t.id)));
  const next =
    extra.length === 0
      ? root
      : {
          ...root,
          history: [...(root.history ?? []), ...extra],
        };
  return { ...next, related_transaction: related } as Transaction;
}

/** True when any tx in `all` (typically from {@link collectTransactionsInFlowTree}) is a two-way trade. */
function flowContainsTradeTransaction(all: Transaction[]): boolean {
  return all.some(t => getInteractionCategory(t) === "trade");
}

/**
 * For a grouped flow row, pick the transaction whose amount/sign {@link formatAmount} should use.
 *
 * - Lane-bridging **Transfer Out** uses the latest **ParkedSpend withdrawer** in the tree (same leg as
 *   {@link transactionForHistoryParentBalance}).
 * - **Two-way trade** flows (any stage with mixed-sign amounts) use the **latest** stage with a
 *   non-zero amount so parent rows show the current deal, not the opening proposal.
 * - Otherwise: the **earliest** stage with a non-zero amount, else the flow head. Avoids history
 *   showing RAVE-signed "+" when the watch list shows the withdrawer leg as "-" for the same flow.
 */
export function transactionForHistoryParentAmount(flowHead: Transaction): Transaction {
  const all = collectTransactionsInFlowTree(flowHead);
  const agreementForBridge = findAgreementTransactionInFlow(flowHead);
  const bridgeTitle = agreementForBridge ? getSmartAgreementTitle(agreementForBridge) : null;
  if (isBridgingSmartAgreementRawTitle(bridgeTitle)) {
    const withdrawers = all.filter(
      t =>
        isDetailsVariant(t.details, "ParkedSpend") &&
        t.details.ParkedSpend.ct_role_id === "withdrawer" &&
        transactionHasNonZeroAmount(t)
    );
    if (withdrawers.length > 0) {
      return withdrawers.reduce((a, b) => (a.timestamp >= b.timestamp ? a : b));
    }
  }
  if (flowContainsTradeTransaction(all)) {
    const candidates = all.filter(transactionHasNonZeroAmount);
    if (candidates.length > 0) {
      return candidates.reduce((a, b) => (a.timestamp >= b.timestamp ? a : b));
    }
  }
  const earliest = getEarliestTransaction(flowHead);
  return transactionHasNonZeroAmount(earliest) ? earliest : flowHead;
}

/**
 * Ledger snapshots live on payment-style txs (Receipt, Accept, Reclaim, …), not on agreement
 * records (RAVE / Parked / …). Each tx's `ledger.balance` reflects its **creator's** ledger —
 * so when `viewerPubKeyB64` is provided, prefer the viewer-authored tx to show the viewer's
 * own balance rather than the counterparty's.
 *
 * Priority: latest viewer Reclaim > latest Reclaim > bridge withdrawer >
 *           viewer's latest balance-bearing tx > flowHead / latest non-agreement stage.
 */
export function transactionForHistoryParentBalance(
  flowHead: Transaction,
  viewerPubKeyB64?: string
): Transaction {
  const all = collectTransactionsInFlowTree(flowHead);

  const reclaims = all.filter(t => t.tx_type === TransactionType.Reclaim);
  if (reclaims.length > 0) {
    if (viewerPubKeyB64) {
      const viewerReclaims = reclaims.filter(t => t.creator === viewerPubKeyB64);
      if (viewerReclaims.length > 0) {
        return viewerReclaims.reduce((a, b) => (a.timestamp >= b.timestamp ? a : b));
      }
    }
    return reclaims.reduce((a, b) => (a.timestamp >= b.timestamp ? a : b));
  }

  const agreementForBridge = findAgreementTransactionInFlow(flowHead);
  const bridgeTitle = agreementForBridge ? getSmartAgreementTitle(agreementForBridge) : null;
  if (isBridgingSmartAgreementRawTitle(bridgeTitle)) {
    const withdrawers = all.filter(
      t =>
        isDetailsVariant(t.details, "ParkedSpend") &&
        t.details.ParkedSpend.ct_role_id === "withdrawer"
    );
    if (withdrawers.length > 0) {
      return withdrawers.reduce((a, b) => (a.timestamp >= b.timestamp ? a : b));
    }
  }

  if (viewerPubKeyB64) {
    const viewerBalanceTx = pickViewerBalanceTx(all, viewerPubKeyB64);
    if (viewerBalanceTx) {
      if (
        !isTransactionEndedForViewer(viewerBalanceTx, viewerPubKeyB64, {
          applyAuthoredRules: true,
        }) &&
        isTransactionEndedForViewer(flowHead, viewerPubKeyB64, { applyAuthoredRules: true })
      ) {
        // Flow is completed but viewer only has a non-terminal tx with balance;
        // prefer the terminal flow head so the acceptNoBalance fallback can apply.
      } else {
        return viewerBalanceTx;
      }
    }
  }

  if (getInteractionType(flowHead) !== "agreement") {
    return flowHead;
  }
  const hist = flowHead.history || [];
  const pool: Transaction[] = hist.length > 0 ? [...hist, flowHead] : [flowHead];
  const nonAgreement = pool.filter(t => getInteractionType(t) !== "agreement");
  if (nonAgreement.length === 0) {
    return flowHead;
  }
  const latest = nonAgreement.reduce((a, b) => (a.timestamp >= b.timestamp ? a : b));
  return latest;
}

/**
 * Among all txs in a flow tree, find the viewer's latest transaction that carries a
 * non-empty `ledger.balance` map. Returns `null` when the viewer has no balance-bearing tx.
 */
function pickViewerBalanceTx(all: Transaction[], viewerPubKeyB64: string): Transaction | null {
  const BALANCE_VARIANTS = [
    "Accept",
    "Commitment",
    "Proposal",
    "Reclaim",
    "Receipt",
    "Reject",
  ] as const;
  const candidates = all.filter(t => {
    if (t.creator !== viewerPubKeyB64) return false;
    const d = t.details as Record<string, any>;
    return BALANCE_VARIANTS.some(v => {
      const bal = d?.[v]?.ledger?.balance;
      return bal && typeof bal === "object" && Object.keys(bal).length > 0;
    });
  });

  if (candidates.length === 0) return null;
  return candidates.reduce((a, b) => (a.timestamp >= b.timestamp ? a : b));
}

function rejectHashKey(h: RejectHash | undefined): string | null {
  if (!h) return null;
  if ("Proposal" in h) return `P:${h["Proposal"]}`;
  if ("Commitment" in h) return `C:${h["Commitment"]}`;
  return null;
}

function normalizeRejectHashStruct(v: unknown): RejectHash | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o["Proposal"] === "string") return { Proposal: o["Proposal"] };
  if (typeof o["Commitment"] === "string") return { Commitment: o["Commitment"] };
  return undefined;
}

/** 1e15 microseconds is 2001, so anything below it is a millisecond value rather than an
 * early timestamp. */
const EARLIEST_MICROS_TIMESTAMP = 1e15;

function coerceTimestampToMicros(ts: number | undefined): number | undefined {
  if (ts == null || !Number.isFinite(ts)) return undefined;
  if (ts < EARLIEST_MICROS_TIMESTAMP) return Math.round(ts * 1000);
  return Math.round(ts);
}

function transactionTimestampsLikelyEqual(a: Transaction, b: Transaction): boolean {
  const ta = coerceTimestampToMicros(a.timestamp);
  const tb = coerceTimestampToMicros(b.timestamp);
  if (ta != null && tb != null && ta === tb) return true;
  return false;
}

/**
 * What identifies one attempt at creating a transaction. A write that fails without an id
 * leaves its caller searching history for its own result, and every field here exists to
 * stop an earlier transaction that looks the same from answering that search.
 */
export interface TransactionAttempt {
  readonly txType: TransactionType.Commitment | TransactionType.Proposal;
  readonly counterparty: string;
  readonly amount: Units;
  /** Microseconds since the epoch, the unit of `Transaction.timestamp`. */
  readonly startedAtMicros: number;
}

/**
 * When an attempt began, in the microseconds `Transaction.timestamp` uses.
 *
 * The clock is read here rather than passed in because `Date.now()` is milliseconds: a start
 * time a thousand times too small sits below every transaction ever written, so it would
 * match all of them instead of none.
 */
function attemptStartMicros(): number {
  return Date.now() * 1000;
}

/** Undefined when the arguments identify nothing. */
export function beginTransactionAttempt(
  txType: TransactionAttempt["txType"],
  counterparty: string,
  amount: Units
): TransactionAttempt | undefined {
  if (!counterparty || Object.keys(amount).length === 0) return undefined;
  return { txType, counterparty, amount, startedAtMicros: attemptStartMicros() };
}

/**
 * Whether `tx` is a first move rather than a response to somebody else's. Committing to a
 * proposal names that proposal's author as the counterparty and inverts the amount into the
 * committer's own perspective, so accepting a request for 10 from Alice is, field for field,
 * a direct payment of 10 to Alice. The absence of a parent is what separates them.
 */
function isDirectCreate(tx: Transaction, txType: TransactionAttempt["txType"]): boolean {
  if (txType === TransactionType.Commitment) {
    return (
      isDetailsVariant(tx.details, "Commitment") && tx.details.Commitment.proposal_hash == null
    );
  }
  return isDetailsVariant(tx.details, "Proposal") && tx.details.Proposal.previous_proposal == null;
}

/**
 * An amount on the six decimal places ZFuel stores, which is where two of them have to be
 * compared: the sent string can carry a seventh digit the DNA truncates away and the float
 * noise of summing two rows of one unit, while the stored string is always already on the
 * grid. Rounding at 1e9 clears that noise before the truncation, which would otherwise turn
 * 10.123456 into 10.123455. Undefined for anything that is not a number, including the empty
 * string, which `Number` reads as zero.
 */
function inStoredUnits(value: unknown): number | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.trunc(Math.round(parsed * 1e9) / 1e3);
}

/**
 * Both sides go through the same coercion, so a start time handed over in the wrong unit is
 * refused or corrected rather than quietly sitting below every timestamp there is.
 */
function createdAfterAttemptStart(tx: Transaction, startedAtMicros: number): boolean {
  const startedAt = coerceTimestampToMicros(startedAtMicros);
  const createdAt = coerceTimestampToMicros(tx.timestamp);
  if (startedAt == null || startedAt < EARLIEST_MICROS_TIMESTAMP) return false;
  return createdAt != null && createdAt >= startedAt;
}

/**
 * Whether two amounts are the same value once both are on the grid the DNA stores.
 *
 * The amount survives the round trip numerically but not textually: the DNA parses each
 * value into fixed-point ZFuel and re-serializes it in a canonical minimal form, so "5.50"
 * comes back "5.5". Hence numeric comparison rather than string equality.
 */
function amountsMatchInStoredUnits(
  expectedAmount: Units,
  actualAmount: Units | undefined
): boolean {
  const expected = Object.entries(expectedAmount ?? {});
  if (expected.length === 0) return false;
  const actual = actualAmount ?? {};
  if (Object.keys(actual).length !== expected.length) return false;
  return expected.every(([unitIndex, value]) => {
    const sent = inStoredUnits(value);
    return sent != null && sent === inStoredUnits(actual[unitIndex]);
  });
}

/**
 * Biased to false: a write that never ran must be reported as failed rather than credited
 * with an earlier one's success.
 */
export function matchesTransactionAttempt(tx: Transaction, attempt: TransactionAttempt): boolean {
  // An attempt with no counterparty identifies nothing, so nothing may satisfy it.
  if (!attempt.counterparty) return false;

  if (tx.tx_type !== attempt.txType) return false;
  if (!isDirectCreate(tx, attempt.txType)) return false;
  if (!tx.counterparty?.includes(attempt.counterparty)) return false;
  if (!createdAfterAttemptStart(tx, attempt.startedAtMicros)) return false;

  return amountsMatchInStoredUnits(attempt.amount, tx.amount);
}

/**
 * What identifies one attempt at parking a spend, which is how a transfer out leaves the
 * network.
 *
 * `TransactionAttempt`'s counterparty cannot serve here. The DNA sets a ParkedSpend's
 * counterparty to `[creator]`, the spender themself
 * (`crates/rave_engine/src/types/ext_types/transaction.rs:617,693`), so every parked spend
 * this agent ever wrote carries the same one and it separates nothing.
 *
 * `details.ParkedSpend.executor` is no better: under `ExecutorRules::AuthorizedExecutor` the
 * agreement's own executor is the only one that can be stored, since a different one is
 * refused and an absent one is filled in with it
 * (`dnas/alliance/.../entries/rave/parked_link.rs:11-31`). It is a property of the
 * agreement rather than of the attempt.
 */
export interface ParkedSpendAttempt {
  /** `details.ParkedSpend.ea_id`: which bridging agreement the spend is parked against. */
  readonly agreementId: string;
  readonly ctRoleId: string;
  /** Where the funds were told to go, echoed back inside `attached_payload`. */
  readonly withdrawToAddress: string;
  readonly amount: Units;
  /** Microseconds since the epoch, the unit of `Transaction.timestamp`. */
  readonly startedAtMicros: number;
}

/** Undefined when the arguments identify nothing. */
export function beginParkedSpendAttempt(
  agreementId: string,
  ctRoleId: string,
  withdrawToAddress: string,
  amount: Units
): ParkedSpendAttempt | undefined {
  if (!agreementId || !ctRoleId || !withdrawToAddress) return undefined;
  if (Object.keys(amount).length === 0) return undefined;
  return {
    agreementId,
    ctRoleId,
    withdrawToAddress,
    amount,
    startedAtMicros: attemptStartMicros(),
  };
}

/** The spender payload round trips as an opaque JSON value, so read it defensively. */
function parkedSpendWithdrawToAddress(tx: Transaction): string | undefined {
  if (!isDetailsVariant(tx.details, "ParkedSpend")) return undefined;
  const payload: unknown = tx.details.ParkedSpend.attached_payload;
  if (!payload || typeof payload !== "object") return undefined;
  const address = (payload as Record<string, unknown>)["withdraw_to_address"];
  return typeof address === "string" ? address : undefined;
}

/**
 * Biased to false: a transfer out that never ran must be reported as unverified rather than
 * credited with an earlier withdrawal's success.
 *
 * One case is deliberately left unseparated. A timed-out zome call keeps running in the
 * conductor and settles up to 65s late (`connection-service.ts`, `_isCurrentCall`), and the
 * unverified copy invites a retry, so a first attempt's write can land inside a second
 * attempt's window and satisfy it. Two withdrawals, one confirmation. Closing that needs an
 * id minted per attempt and carried in `spender_payload`, which changes what the DNA stores.
 */
export function matchesParkedSpendAttempt(tx: Transaction, attempt: ParkedSpendAttempt): boolean {
  // An attempt missing any of its identifying fields identifies nothing.
  if (!attempt.agreementId || !attempt.ctRoleId || !attempt.withdrawToAddress) return false;

  if (tx.tx_type !== TransactionType.ParkedSpend) return false;
  if (!isDetailsVariant(tx.details, "ParkedSpend")) return false;
  if (tx.details.ParkedSpend.ea_id !== attempt.agreementId) return false;
  if (tx.details.ParkedSpend.ct_role_id !== attempt.ctRoleId) return false;
  if (parkedSpendWithdrawToAddress(tx) !== attempt.withdrawToAddress) return false;
  if (!createdAfterAttemptStart(tx, attempt.startedAtMicros)) return false;

  return amountsMatchInStoredUnits(attempt.amount, tx.amount);
}

function getRejectDetailRejectedHash(tx: Transaction): RejectHash | undefined {
  if (!isDetailsVariant(tx.details, "Reject")) return undefined;
  return tx.details.Reject.rejected_hash;
}

function getEmbeddedRejectFromReclaim(tx: Transaction): Reject | undefined {
  if (!isDetailsVariant(tx.details, "Reclaim")) return undefined;
  return tx.details.Reclaim.reject;
}

function negotiationHistoryIds(tx: Transaction): Set<string> {
  const ids = new Set<string>();
  for (const h of tx.history || []) {
    if (h?.id) ids.add(String(h.id));
  }
  return ids;
}

function historyNegotiationOverlap(a: Transaction, b: Transaction): boolean {
  const idsA = negotiationHistoryIds(a);
  for (const h of b.history || []) {
    if (h?.id && idsA.has(String(h.id))) return true;
  }
  return false;
}

function rejectReclaimPartyConsistent(rejectTx: Transaction, reclaimTx: Transaction): boolean {
  const embedded = getEmbeddedRejectFromReclaim(reclaimTx);
  if (!embedded) return true;
  const rejectFromEmbeddedHash = normalizeRejectHashStruct(embedded.hash);
  const rejectTopHash = rejectHashKey(getRejectDetailRejectedHash(rejectTx));
  const embeddedKey = rejectHashKey(rejectFromEmbeddedHash);
  if (rejectTopHash && embeddedKey && rejectTopHash === embeddedKey) return true;
  if (transactionTimestampsLikelyEqual(rejectTx, { timestamp: embedded.timestamp } as Transaction))
    return true;
  return historyNegotiationOverlap(rejectTx, reclaimTx);
}

/**
 * When history is flat (Reject row + Reclaim row), nest each reclaim under its reject parent
 * so {@link groupTransactionsByFlow} treats the reclaim as a child row.
 */
export function attachReclaimsToRejectParents(history: Transaction[]): Transaction[] {
  const reclaims = history.filter(t => t.tx_type === "Reclaim");
  if (reclaims.length === 0) return history;

  const rejectById = new Map<string, Transaction>();
  for (const tx of history) {
    if (tx.tx_type === "Reject" && tx.id) rejectById.set(String(tx.id), tx);
  }

  const linkedReclaimIds = new Set<string>();

  for (const reclaim of reclaims) {
    if (!reclaim.id) continue;
    let matchedReject: Transaction | undefined;

    for (const [rid, rj] of rejectById) {
      if (reclaim.history?.some(h => String(h.id) === rid)) {
        matchedReject = rj;
        break;
      }
    }

    if (!matchedReject) {
      const emb = getEmbeddedRejectFromReclaim(reclaim);
      const embHashKey = rejectHashKey(normalizeRejectHashStruct(emb?.hash));
      if (embHashKey) {
        for (const rj of rejectById.values()) {
          if (
            rejectHashKey(getRejectDetailRejectedHash(rj)) === embHashKey &&
            rejectReclaimPartyConsistent(rj, reclaim)
          ) {
            matchedReject = rj;
            break;
          }
        }
      }
    }

    if (!matchedReject) {
      for (const rj of rejectById.values()) {
        if (rejectReclaimPartyConsistent(rj, reclaim)) {
          matchedReject = rj;
          break;
        }
      }
    }

    if (matchedReject && !matchedReject.history?.some(h => String(h.id) === String(reclaim.id))) {
      const next: Transaction = {
        ...matchedReject,
        history: [...(matchedReject.history || []), reclaim],
      };
      rejectById.set(String(matchedReject.id), next);
      linkedReclaimIds.add(String(reclaim.id));
    }
  }

  if (linkedReclaimIds.size === 0) return history;

  return history
    .filter(t => !linkedReclaimIds.has(String(t.id)))
    .map(t => (t.tx_type === "Reject" && t.id ? (rejectById.get(String(t.id)) ?? t) : t));
}

/**
 * Group a flat list of history transactions by flow.
 * Returns only the "parent" transactions (most advanced in each flow) and
 * a Set of child IDs that should be hidden from the top-level list.
 */
export function groupTransactionsByFlow(history: Transaction[]): {
  parentTransactions: Transaction[];
  childTxIds: Set<string>;
} {
  if (!history || history.length === 0) {
    return { parentTransactions: [], childTxIds: new Set() };
  }

  const childTxIds = new Set<string>();
  for (const tx of history) {
    if (tx.history && tx.history.length > 0) {
      for (const child of tx.history) {
        childTxIds.add(child.id);
      }
    }
  }

  const parentTransactions = history.filter(tx => !childTxIds.has(tx.id));

  return { parentTransactions, childTxIds };
}

/**
 * When `childId` is nested inside another transaction's `history`, return that
 * parent — the same "head" row {@link groupTransactionsByFlow} keeps in history.
 * Watch items are often keyed by a child hash (e.g. Proposal) while status should
 * match the parent flow (e.g. Commitment) already loaded in `knownTxById`.
 */
export function findGroupedHistoryParentTx(
  childId: string,
  knownTxById: Map<string, Transaction>
): Transaction | undefined {
  let best: Transaction | undefined;
  for (const candidate of knownTxById.values()) {
    if (candidate.history?.some(h => h.id === childId)) {
      if (!best || candidate.timestamp > best.timestamp) {
        best = candidate;
      }
    }
  }
  return best;
}

/**
 * Find the most recent stage authored by the given agent across a set of
 * related transactions and their history chains.
 */
export function findLatestAuthoredStage(
  transactions: Transaction[],
  agentPubKey: string
): Transaction | undefined {
  if (!transactions?.length || !agentPubKey) return undefined;

  const seen = new Set<string>();
  let myLatestTx: Transaction | undefined;

  for (const tx of transactions) {
    if (!seen.has(tx.id)) {
      seen.add(tx.id);
      if (tx.creator === agentPubKey) {
        if (!myLatestTx || tx.timestamp > myLatestTx.timestamp) myLatestTx = tx;
      }
    }
    if (tx.history?.length) {
      for (const h of tx.history) {
        if (seen.has(h.id)) continue;
        seen.add(h.id);
        if (h.creator === agentPubKey) {
          if (!myLatestTx || h.timestamp > myLatestTx.timestamp) myLatestTx = h;
        }
      }
    }
  }

  return myLatestTx;
}

// ---------------------------------------------------------------------------
// Decision-tree data model for the D3-based transaction flow diagram.
// ---------------------------------------------------------------------------

/**
 * A single node in the transaction flow decision tree.
 * The tree alternates: agent -> stage -> agent -> stage …
 */
export interface FlowTreeNode {
  type: "agent" | "stage";
  /** Agent pubkey (for agent nodes, used by identicon-component). */
  pubkey?: string;
  /** Transaction action hash (for stage nodes, used by identicon-component). */
  txId?: string;
  /** Display label (e.g. "Send", "Accept"). */
  label: string;
  /** completed = happened, current = active decision point, future = remaining branches. */
  status: "completed" | "current" | "future";
  /** Collapsed counter-proposal count. */
  count?: number;
  children?: FlowTreeNode[];
}

/** Label used for each FlowStep ↔ TransactionType mapping. */
const LABEL_TO_TX_TYPE: Record<string, string> = {
  Request: TransactionType.Proposal,
  Propose: TransactionType.Proposal,
  Offer: TransactionType.Proposal,
  Counter: TransactionType.Proposal,
  Send: TransactionType.Commitment,
  Accept: TransactionType.Accept,
  Reject: TransactionType.Reject,
  Reclaim: TransactionType.Reclaim,
  Cancelled: TransactionType.Reclaim,
  Receipt: TransactionType.Receipt,
  Spend: TransactionType.Parked,
  Execute: TransactionType.ParkedSpend,
  Collect: TransactionType.RAVE,
};

// -- State-machine transition maps (flow-type → stage → valid next actions) -

interface TransitionEntry {
  actions: string[];
  /** Which of the two agents acts for each action ("A" = proposer, "B" = counterparty). */
  agents: Record<string, "A" | "B">;
}

const TRADE_TRANSITIONS: Record<string, TransitionEntry> = {
  Propose: {
    actions: ["Counter", "Send", "Reject"],
    agents: { Counter: "B", Send: "B", Reject: "B" },
  },
  Counter: {
    actions: ["Counter", "Send", "Reject"],
    agents: {},
  },
  Send: { actions: ["Accept", "Reject"], agents: {} },
  Accept: { actions: ["Receipt"], agents: {} },
  Reject: { actions: ["Reclaim"], agents: {} },
  Receipt: { actions: [], agents: {} },
  Reclaim: { actions: [], agents: {} },
};

const PAYMENT_REQUEST_TRANSITIONS: Record<string, TransitionEntry> = {
  Request: { actions: ["Send", "Reject"], agents: { Send: "B", Reject: "B" } },
  Send: { actions: ["Accept", "Reject"], agents: { Accept: "A", Reject: "A" } },
  Accept: { actions: [], agents: {} },
  Reject: { actions: ["Reclaim"], agents: {} },
  Receipt: { actions: [], agents: {} },
  Reclaim: { actions: [], agents: {} },
};

const PAYMENT_OFFER_TRANSITIONS: Record<string, TransitionEntry> = {
  Send: { actions: ["Accept", "Reject"], agents: { Accept: "B", Reject: "B" } },
  Accept: { actions: [], agents: {} },
  Reject: { actions: ["Reclaim"], agents: {} },
  Reclaim: { actions: [], agents: {} },
};

const AGREEMENT_TRANSITIONS: Record<string, TransitionEntry> = {
  Spend: { actions: ["Execute"], agents: { Execute: "B" } },
  Execute: { actions: ["Collect"], agents: { Collect: "B" } },
  Collect: { actions: [], agents: {} },
};

function getTransitionMap(tx: Transaction): Record<string, TransitionEntry> {
  if (findAgreementTransactionInFlow(tx) && !findAgreementTransactionInFlow(tx)?.history?.length) {
    return AGREEMENT_TRANSITIONS;
  }
  const category = getInteractionCategory(tx);
  if (category === "trade") return TRADE_TRANSITIONS;
  if (isRequestTransaction(tx)) return PAYMENT_REQUEST_TRANSITIONS;
  return PAYMENT_OFFER_TRANSITIONS;
}

/**
 * Recursively expand future branches from a given stage label using the
 * state-machine transition map.
 */
function expandFutureTree(
  stageLabel: string,
  transitionMap: Record<string, TransitionEntry>,
  agentA: string,
  agentB: string,
  lastAgentWas: "A" | "B",
  viewerPubKeyB64?: string
): FlowTreeNode[] {
  const entry = transitionMap[stageLabel];
  if (!entry || entry.actions.length === 0) return [];

  // Hide Reclaim branch when the viewer is not the reclaiming agent.
  // Reclaim is always performed by the author of the rejected entry (the
  // opposite of whoever rejected), so derive the agent dynamically from
  // lastAgentWas rather than a static map value.
  if (stageLabel === "Reject" && viewerPubKeyB64 && entry.actions.includes("Reclaim")) {
    const reclaimAgentKey: "A" | "B" =
      entry.agents["Reclaim"] ?? (lastAgentWas === "A" ? "B" : "A");
    const reclaimPubkey = reclaimAgentKey === "A" ? agentA : agentB;
    if (reclaimPubkey !== viewerPubKeyB64) return [];
  }

  const stageNodes: FlowTreeNode[] = entry.actions.map(action => {
    const actorKey = entry.agents[action] ?? (lastAgentWas === "A" ? "B" : "A");

    const stageChildren =
      action === "Counter"
        ? []
        : expandFutureTree(action, transitionMap, agentA, agentB, actorKey, viewerPubKeyB64);

    return {
      type: "stage" as const,
      label: action,
      status: "future" as const,
      ...(stageChildren.length > 0 ? { children: stageChildren } : {}),
    };
  });

  // Group stages by their acting agent. When all actions share the same
  // agent, produce a single agent node with multiple stage children instead
  // of duplicating the agent for each action.
  const actorKeys = entry.actions.map(
    action => entry.agents[action] ?? (lastAgentWas === "A" ? "B" : "A")
  );
  const allSameActor = actorKeys.every(k => k === actorKeys[0]);

  if (allSameActor && actorKeys.length > 0) {
    const actorPubkey = actorKeys[0] === "A" ? agentA : agentB;
    const agentNode: FlowTreeNode = {
      type: "agent",
      pubkey: actorPubkey,
      label: "",
      status: "future",
      children: stageNodes,
    };
    return [agentNode];
  }

  // Mixed actors: wrap each stage in its own agent node.
  return stageNodes.map((stageNode, idx) => {
    const actorPubkey = actorKeys[idx] === "A" ? agentA : agentB;
    return {
      type: "agent" as const,
      pubkey: actorPubkey,
      label: "",
      status: "future" as const,
      children: [stageNode],
    } satisfies FlowTreeNode;
  });
}

/**
 * Build the full decision-tree for a transaction flow.
 *
 * Phase 1 – completed trunk: correlate `getTransactionFlowSteps` output with
 * `tx.history` to build a linear path of Agent → Stage → Agent → …
 *
 * Phase 2 – future tree: from the current step onward, recursively expand all
 * valid next transitions using flow-type-specific state-machine maps.
 */
export function buildTransactionFlowTree(
  tx: Transaction,
  viewerPubKeyB64?: string,
  additionalHistory?: Transaction[]
): FlowTreeNode | null {
  if (!tx) return null;

  // When additional history is available, enrich the tx copy so
  // getTransactionFlowSteps sees all tx_types and matchStepsToHistory
  // can correlate steps to real Transaction entries.
  let effectiveTx = tx;
  if (additionalHistory?.length) {
    const existingIds = new Set((tx.history || []).map(h => h.id));
    existingIds.add(tx.id);
    const extra = additionalHistory.filter(h => h?.id && !existingIds.has(h.id));
    if (extra.length > 0) {
      effectiveTx = { ...tx, history: [...(tx.history || []), ...extra] };
    }
  }

  const steps = getTransactionFlowSteps(effectiveTx, viewerPubKeyB64);
  if (steps.length === 0) return null;

  // Ordered history chain (including current tx at the end).
  const historyChain = [
    ...(effectiveTx.history || []).slice().sort((a, b) => a.timestamp - b.timestamp),
    tx,
  ];

  // Identify the two principal agents.
  const earliest = getEarliestTransaction(tx);
  const agentA = earliest.creator;
  const counterparties = tx.counterparty?.filter(c => c !== agentA) ?? [];
  let agentB = counterparties[0] ?? "";

  // For agreement flows, prefer executor / receiver for agentB.
  if (isDetailsVariant(tx.details, "Parked")) {
    agentB = tx.details.Parked.executor || agentB;
  } else if (isDetailsVariant(tx.details, "ParkedSpend")) {
    agentB = tx.details.ParkedSpend.executor || agentB;
  } else if (isDetailsVariant(tx.details, "RAVE")) {
    const receivers = tx.details.RAVE.receivers || [];
    agentB = receivers[0] || agentB;
  }

  // ------------------------------------------------------------------
  // Phase 1: build the completed trunk by matching FlowSteps to history
  // ------------------------------------------------------------------
  const matchedHistory = matchStepsToHistory(steps, historyChain);

  // Build the linear trunk as a nested structure: root agent → stage → agent → stage …
  let rootNode: FlowTreeNode | null = null;
  let currentTip: FlowTreeNode | null = null;
  let lastStageLabel = "";

  for (let i = 0; i < matchedHistory.length; i++) {
    const { step, historyEntry } = matchedHistory[i]!;
    if (step.status === "pending") break;
    if (step.status === "current" && !historyEntry) break;
    const nextIsBoundary =
      matchedHistory[i + 1]?.step.status === "pending" ||
      (matchedHistory[i + 1]?.step.status === "current" && !matchedHistory[i + 1]?.historyEntry);
    const isLast = i === matchedHistory.length - 1 || nextIsBoundary;
    const stepStatus = step.status === "completed" ? ("completed" as const) : ("current" as const);

    const creator = historyEntry?.creator ?? (i === 0 ? agentA : agentB);

    // Agent node for this step's creator.
    const agentNode: FlowTreeNode = {
      type: "agent",
      pubkey: creator,
      label: "",
      status: stepStatus,
    };

    // Stage node for this step.
    const stageNode: FlowTreeNode = {
      type: "stage",
      ...(historyEntry?.id ? { txId: historyEntry.id } : {}),
      label: step.label,
      status: stepStatus,
      ...(step.count && step.count > 1 ? { count: step.count } : {}),
    };

    agentNode.children = [stageNode];

    if (!rootNode) {
      rootNode = agentNode;
      currentTip = stageNode;
    } else if (currentTip) {
      currentTip.children = [agentNode];
      currentTip = stageNode;
    }

    if (isLast) lastStageLabel = step.label;
  }

  // ------------------------------------------------------------------
  // Phase 2: append future tree from the current step onward
  // ------------------------------------------------------------------
  if (currentTip && lastStageLabel) {
    const transitionMap = getTransitionMap(tx);

    // Sender's payment without rejection: show only the counterparty
    // agent node — skip the full future tree (Accept/Reject/Reclaim).
    let senderPaymentTruncated = false;
    if (
      viewerPubKeyB64 &&
      lastStageLabel === "Send" &&
      (transitionMap === PAYMENT_OFFER_TRANSITIONS || transitionMap === PAYMENT_REQUEST_TRANSITIONS)
    ) {
      const allTxs = [...(effectiveTx.history || []), tx, ...(additionalHistory || [])];
      const hasRejectOrReclaim = allTxs.some(
        h => h.tx_type === TransactionType.Reject || h.tx_type === TransactionType.Reclaim
      );
      if (!hasRejectOrReclaim) {
        const commitmentTx = historyChain.find(h => h.tx_type === TransactionType.Commitment);
        if (commitmentTx?.creator === viewerPubKeyB64) {
          const acceptAgentKey = transitionMap["Send"]?.agents["Accept"];
          const counterpartyPubkey = acceptAgentKey === "A" ? agentA : agentB;
          currentTip.children = [
            {
              type: "agent",
              pubkey: counterpartyPubkey,
              label: "",
              status: "future",
            },
          ];
          senderPaymentTruncated = true;
        }
      }
    }

    if (!senderPaymentTruncated) {
      const lastCreator =
        matchedHistory[matchedHistory.length - 1]?.historyEntry?.creator ?? agentA;
      const lastActorKey: "A" | "B" = lastCreator === agentA ? "A" : "B";
      const futureBranches = expandFutureTree(
        lastStageLabel,
        transitionMap,
        agentA,
        agentB,
        lastActorKey,
        viewerPubKeyB64
      );
      if (futureBranches.length > 0) {
        currentTip.children = futureBranches;
      }
    }
  }

  // ------------------------------------------------------------------
  // Phase 3: promote future/current nodes that match additional history.
  // Handles viewer-specific short-circuits where getTransactionFlowSteps
  // intentionally limits the step list (e.g. sender payment offer returns
  // only [Send: completed] but Accept already happened).
  // ------------------------------------------------------------------
  if (additionalHistory?.length && rootNode) {
    const txByType = new Map<string, Transaction>();
    for (const h of additionalHistory) {
      if (!txByType.has(h.tx_type)) txByType.set(h.tx_type, h);
    }
    (function promote(node: FlowTreeNode): boolean {
      if (!node.children) return node.status !== "future";
      let anyPromoted = false;
      for (const child of node.children) {
        if (child.type === "stage" && (child.status === "future" || child.status === "current")) {
          const targetType = LABEL_TO_TX_TYPE[child.label];
          if (targetType && txByType.has(targetType)) {
            child.status = "completed";
            if (!child.txId) child.txId = txByType.get(targetType)!.id;
            anyPromoted = true;
            promote(child);
          }
        } else if (child.type === "agent" && child.status === "future") {
          if (promote(child)) anyPromoted = true;
        } else {
          promote(child);
        }
      }
      if (anyPromoted && node.type === "agent" && node.status === "future") {
        node.status = "completed";
      }
      return anyPromoted;
    })(rootNode);
  }

  return rootNode;
}

/**
 * Match each FlowStep to its corresponding history entry by tx_type.
 * Uses a forward-scanning cursor so repeated types (e.g. multiple Proposals)
 * consume entries in order.
 */
function matchStepsToHistory(
  steps: FlowStep[],
  historyChain: Transaction[]
): Array<{ step: FlowStep; historyEntry: Transaction | null }> {
  const result: Array<{ step: FlowStep; historyEntry: Transaction | null }> = [];
  let cursor = 0;

  for (const step of steps) {
    if (step.status === "skipped" || step.status === "pending") continue;
    const targetTxType = LABEL_TO_TX_TYPE[step.label];
    if (!targetTxType) {
      result.push({ step, historyEntry: null });
      continue;
    }

    // For collapsed counters (count > 1), consume all matching Proposals and use the last.
    if (step.count && step.count > 1 && targetTxType === TransactionType.Proposal) {
      let lastMatch: Transaction | null = null;
      for (let j = cursor; j < historyChain.length; j++) {
        if (historyChain[j]!.tx_type === targetTxType) {
          lastMatch = historyChain[j]!;
          cursor = j + 1;
        }
      }
      result.push({ step, historyEntry: lastMatch });
      continue;
    }

    let found: Transaction | null = null;
    for (let j = cursor; j < historyChain.length; j++) {
      if (historyChain[j]!.tx_type === targetTxType) {
        found = historyChain[j]!;
        cursor = j + 1;
        break;
      }
    }
    result.push({ step, historyEntry: found });
  }

  return result;
}

/**
 * Return the display symbol for a unit, optionally prefixing with "w" for
 * external monetary units (wrapped tokens shown on the internal ledger).
 */
export function getDisplaySymbol(
  unit: UnitDetail | null | undefined,
  wrapExternal: boolean = false
): string {
  if (!unit?.unit_symbol) return "";
  if (wrapExternal && "MonetaryUnit" in unit.unit_type && unit.unit_type.MonetaryUnit.is_external) {
    return `(w)${unit.unit_symbol}`;
  }
  return unit.unit_symbol;
}
