import { html, nothing, type TemplateResult } from "lit";
import { getCopy } from "../../../copy/copy";
import { truncateHash } from "../../../utils/formatters";
import { connectionService } from "../../../services/client/connection-service";
import type { Transaction, WatchStatus } from "../../../types/transactions";
import "@shoelace-style/shoelace/dist/components/tooltip/tooltip.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "../../contacts/contact-label";
import {
  getTransactionEndStateForViewer,
  isTransactionEndedForViewer,
  getTransactionFlowSteps,
  isCreditOrDebit,
  type FlowStep,
} from "../../../utils/transaction-helpers";
import { handleStatusTooltipHide, handleStatusTooltipShow } from "./status-tooltip-coordinator";

/** Same rule as history-table: multi-step row expansion / flow UI. */
export function isMultiStep(tx: Transaction): boolean {
  if (tx.tx_type === "Reclaim") return (tx.history?.length ?? 0) > 0;
  if ((tx.history?.length ?? 0) > 0) return true;
  return tx.tx_type === "Commitment" || tx.tx_type === "Proposal";
}

export function renderCompletionPie(
  tx: Transaction,
  viewerPubKeyB64?: string
): TemplateResult | typeof nothing {
  const steps = getTransactionFlowSteps(tx, viewerPubKeyB64);
  if (steps.length <= 1) return nothing;

  const completed = steps.filter(
    (s: FlowStep) => s.status === "completed" || s.status === "current"
  ).length;
  const total = steps.length;
  const ratio = completed / total;
  const size = 18;
  const r = 7;
  const circumference = 2 * Math.PI * r;
  const filled = circumference * ratio;
  const gap = circumference - filled;

  return html`
    <svg class="completion-pie" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      <circle
        cx="${size / 2}"
        cy="${size / 2}"
        r="${r}"
        fill="none"
        stroke="var(--sl-color-neutral-200)"
        stroke-width="3"
      />
      <circle
        cx="${size / 2}"
        cy="${size / 2}"
        r="${r}"
        fill="none"
        stroke="var(--yellow-7)"
        stroke-width="3"
        stroke-dasharray="${filled} ${gap}"
        stroke-dashoffset="${circumference * 0.25}"
        stroke-linecap="round"
      />
    </svg>
  `;
}

export type TransactionStatusBackendOverrides = {
  outstandingActionByAgents?: string[];
  /** History table: always use short inline copy ("Awaiting" / "Awaiting you"); full phrase stays in tooltip. */
  compactOutstandingStatusLabels?: boolean;
};

export function renderCompletedStatusBlock(): TemplateResult {
  return html`<sl-tooltip
    content=${getCopy("status-completed")}
    placement="top"
    hoist
    trigger="hover"
    @sl-show=${handleStatusTooltipShow}
    @sl-hide=${handleStatusTooltipHide}
  >
    <span class="status-with-label">
      <sl-icon library="material" name="check_circle" class="status-icon success"></sl-icon>
      <span class="status-label">${getCopy("status-completed")}</span>
    </span>
  </sl-tooltip>`;
}

function renderInProgressStatusBlock(_tx: Transaction, _viewerPubKeyB64?: string): TemplateResult {
  const label = getCopy("in-progress");
  return html`<sl-tooltip
    content=${label}
    placement="top"
    hoist
    trigger="hover"
    @sl-show=${handleStatusTooltipShow}
    @sl-hide=${handleStatusTooltipHide}
  >
    <span class="status-with-label">
      <sl-icon
        class="status-icon outstanding"
        library="material"
        name="info"
        title=${label}
      ></sl-icon>
      <span class="status-label">${label}</span>
    </span>
  </sl-tooltip>`;
}

function logHistoryInProgressReason(
  _reason: string,
  _tx: Transaction,
  _viewerPubKeyB64: string | undefined,
  _details?: Record<string, unknown>
): void {
  // console.log("[history-status] in-progress", {
  //   reason,
  //   txId: tx.id,
  //   txType: tx.tx_type,
  //   txCreator: tx.creator,
  //   viewerPubKeyB64,
  //   historyLength: tx.history?.length ?? 0,
  //   amount: tx.amount,
  //   ...(details || {}),
  // });
}

/** Shared "Awaiting action by …" row (full/short label + identicons) for watch list; history uses `compact`. */
export function renderOutstandingActionByAgentsBlock(
  outstandingAgents: readonly string[],
  opts?: { compact?: boolean }
): TemplateResult {
  const agent = outstandingAgents[0];
  const fullBy = getCopy("outstanding-action-by");
  const shortBy = getCopy("outstanding-action-by-short");
  const tooltipText = agent ? `${fullBy} ${truncateHash(agent)}` : fullBy;
  const compact = opts?.compact === true;

  if (compact) {
    return html`
      <sl-tooltip
        hoist
        content=${tooltipText}
        placement="top"
        trigger="hover"
        @sl-show=${handleStatusTooltipShow}
        @sl-hide=${handleStatusTooltipHide}
      >
        <span class="status-with-label outstanding-action-by history-compact-status">
          <sl-icon
            class="status-icon outstanding"
            library="material"
            name="info"
            title=${tooltipText}
          ></sl-icon>
          <span class="status-label">${shortBy}</span>
          ${outstandingAgents.map(
            a => html`
              <span class="identicon-outer identicon-inline">
                <contact-label pubkey=${a} .showName=${false} .hideRole=${true}></contact-label>
              </span>
            `
          )}
        </span>
      </sl-tooltip>
    `;
  }

  return html`
    <sl-tooltip
      hoist
      content=${tooltipText}
      placement="top"
      trigger="hover"
      @sl-show=${handleStatusTooltipShow}
      @sl-hide=${handleStatusTooltipHide}
    >
      <span class="status-with-label outstanding-action-by">
        <sl-icon
          class="status-icon outstanding"
          library="material"
          name="info"
          title=${tooltipText}
        ></sl-icon>
        <span class="status-label status-text-full">${fullBy}</span>
        <span class="status-label status-text-short" style="display:none">${shortBy}</span>
        ${outstandingAgents.map(
          a => html`
            <span class="identicon-outer identicon-inline">
              <contact-label pubkey=${a} .showName=${false} .hideRole=${true}></contact-label>
            </span>
          `
        )}
      </span>
    </sl-tooltip>
  `;
}

export function renderAwaitingYourActionBlock(opts?: { compact?: boolean }): TemplateResult {
  const displayStatus = getCopy("awaiting-your-action");
  const displayStatusShort = getCopy("awaiting-your-action-short");
  const compact = opts?.compact === true;

  if (compact) {
    return html`
      <sl-tooltip
        hoist
        content=${displayStatus}
        placement="top"
        trigger="hover"
        @sl-show=${handleStatusTooltipShow}
        @sl-hide=${handleStatusTooltipHide}
      >
        <span class="status-with-label history-compact-status">
          <sl-icon
            class="status-icon outstanding"
            library="material"
            name="info"
            title=${displayStatus}
          ></sl-icon>
          <span class="status-label">${displayStatusShort}</span>
        </span>
      </sl-tooltip>
    `;
  }

  return html`
    <sl-tooltip
      hoist
      content=${displayStatus}
      placement="top"
      trigger="hover"
      @sl-show=${handleStatusTooltipShow}
      @sl-hide=${handleStatusTooltipHide}
    >
      <span class="status-with-label">
        <sl-icon
          class="status-icon outstanding"
          library="material"
          name="info"
          title=${displayStatus}
        ></sl-icon>
        <span class="status-label status-text-full">${displayStatus}</span>
        <span class="status-label status-text-short" style="display:none"
          >${displayStatusShort}</span
        >
      </span>
    </sl-tooltip>
  `;
}

/** Core history-table status: transaction + viewer only (no backend envelope). */
export function renderHistoryStatusFromTransaction(
  tx: Transaction,
  viewerPubKeyB64?: string,
  opts?: { applyHistoryOnlyAuthorRules?: boolean }
): TemplateResult {
  if (tx.tx_type === "Reject") {
    return html`<sl-tooltip
      content=${getCopy("status-rejected")}
      placement="top"
      hoist
      trigger="hover"
      @sl-show=${handleStatusTooltipShow}
      @sl-hide=${handleStatusTooltipHide}
    >
      <span class="status-with-label">
        <sl-icon library="material" name="cancel" class="status-icon rejected"></sl-icon>
        <span class="status-label">${getCopy("status-rejected")}</span>
      </span>
    </sl-tooltip>`;
  }
  if (tx.tx_type === "Reclaim") {
    const isReclaimer = viewerPubKeyB64 && isCreditOrDebit(tx, viewerPubKeyB64) === "debit";
    const statusKey = isReclaimer ? "status-reclaimed" : "status-cancelled";
    return html`<sl-tooltip
      content=${getCopy(statusKey)}
      placement="top"
      hoist
      trigger="hover"
      @sl-show=${handleStatusTooltipShow}
      @sl-hide=${handleStatusTooltipHide}
    >
      <span class="status-with-label">
        <sl-icon
          library="material"
          name=${isReclaimer ? "replay_circle_filled" : "block"}
          class="status-icon ${isReclaimer ? "neutral" : "rejected"}"
        ></sl-icon>
        <span class="status-label">${getCopy(statusKey)}</span>
      </span>
    </sl-tooltip>`;
  }

  const endState = getTransactionEndStateForViewer(tx, viewerPubKeyB64, {
    applyAuthoredRules: opts?.applyHistoryOnlyAuthorRules === true,
    debugLog: opts?.applyHistoryOnlyAuthorRules === true,
  });
  if (endState.ended) {
    return renderCompletedStatusBlock();
  }

  logHistoryInProgressReason(endState.reason, tx, viewerPubKeyB64, {
    applyHistoryOnlyAuthorRules: opts?.applyHistoryOnlyAuthorRules === true,
    ...(endState.details || {}),
  });
  return renderInProgressStatusBlock(tx, viewerPubKeyB64);
}

/**
 * Unified status for history table: transaction + viewer context for lifecycle/completion,
 * with optional outstanding-action-by override from backend.
 */
export function renderTransactionStatus(
  tx: Transaction,
  viewerPubKeyB64?: string,
  backend?: TransactionStatusBackendOverrides
): TemplateResult {
  const myPubKey = connectionService.client?.myPubKey ? (connectionService.myPubKeyB64 ?? "") : "";
  const effectiveViewer = viewerPubKeyB64 || myPubKey;

  const outstandingAgents =
    backend?.outstandingActionByAgents && backend.outstandingActionByAgents.length > 0
      ? backend.outstandingActionByAgents
      : [];
  const isAwaitingMyAction =
    outstandingAgents.length > 0 &&
    !!effectiveViewer &&
    outstandingAgents.includes(effectiveViewer);

  const compactOutstanding = backend?.compactOutstandingStatusLabels === true;

  const isLocallyEnded = isTransactionEndedForViewer(tx, effectiveViewer || undefined, {
    applyAuthoredRules: true,
  });

  if (outstandingAgents.length > 0 && !isLocallyEnded) {
    if (!isAwaitingMyAction) {
      return renderOutstandingActionByAgentsBlock(outstandingAgents, {
        compact: compactOutstanding,
      });
    }
    return renderAwaitingYourActionBlock({ compact: compactOutstanding });
  }

  return renderHistoryStatusFromTransaction(tx, viewerPubKeyB64, {
    applyHistoryOnlyAuthorRules: true,
  });
}

/**
 * Render status for WatchStatus variants not covered by renderTransactionStatus.
 * Returns null for OutstandingActionBy (handled by renderTransactionStatus) to signal fallthrough.
 */
export function renderWatchStatusBlock(status: WatchStatus): TemplateResult | null {
  if (status === "TransferringOut")
    return html`<sl-tooltip
      content=${getCopy("transferring out")}
      placement="top"
      hoist
      trigger="hover"
      @sl-show=${handleStatusTooltipShow}
      @sl-hide=${handleStatusTooltipHide}
    >
      <span class="status-with-label">
        <sl-icon library="material" name="local_shipping" class="status-icon neutral"></sl-icon>
        <span class="status-label">${getCopy("transferring out")}</span>
      </span>
    </sl-tooltip>`;

  if (status === "ActiveAgreement")
    return html`<sl-tooltip
      content=${getCopy("active-agreement")}
      placement="top"
      hoist
      trigger="hover"
      @sl-show=${handleStatusTooltipShow}
      @sl-hide=${handleStatusTooltipHide}
    >
      <span class="status-with-label">
        <sl-icon library="material" name="autorenew" class="status-icon neutral"></sl-icon>
        <span class="status-label">${getCopy("active-agreement")}</span>
      </span>
    </sl-tooltip>`;

  if (status === "AwaitingCoupon")
    return html`<sl-tooltip
      content=${getCopy("awaiting-coupon")}
      placement="top"
      hoist
      trigger="hover"
      @sl-show=${handleStatusTooltipShow}
      @sl-hide=${handleStatusTooltipHide}
    >
      <span class="status-with-label">
        <sl-icon library="material" name="info" class="status-icon outstanding"></sl-icon>
        <span class="status-label">${getCopy("awaiting-coupon")}</span>
      </span>
    </sl-tooltip>`;

  if (status === "WarrantFound")
    return html`<sl-tooltip
      content=${getCopy("warrant-found")}
      placement="top"
      hoist
      trigger="hover"
      @sl-show=${handleStatusTooltipShow}
      @sl-hide=${handleStatusTooltipHide}
    >
      <span class="status-with-label">
        <sl-icon library="material" name="gpp_bad" class="status-icon rejected"></sl-icon>
        <span class="status-label">${getCopy("warrant-found")}</span>
      </span>
    </sl-tooltip>`;

  if (status === "Unavailable")
    return html`<sl-tooltip
      content=${getCopy("unavailable")}
      placement="top"
      hoist
      trigger="hover"
      @sl-show=${handleStatusTooltipShow}
      @sl-hide=${handleStatusTooltipHide}
    >
      <span class="status-with-label">
        <sl-icon library="material" name="help_outline" class="status-icon neutral"></sl-icon>
        <span class="status-label">${getCopy("unavailable")}</span>
      </span>
    </sl-tooltip>`;

  if (typeof status === "object" && "RAVEExecuted" in status) return renderCompletedStatusBlock();

  if (status === "Completed") return renderCompletedStatusBlock();

  return null;
}
