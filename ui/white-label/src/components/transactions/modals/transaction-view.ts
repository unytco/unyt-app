import { AppClient, encodeHashToBase64 } from "@holochain/client";
import { css, html, nothing, svg, type TemplateResult } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import type { SlDialog, SlTooltip } from "@shoelace-style/shoelace";
import { UnitDetail } from "../../../types/lane";
import { sharedStyles } from "../../../styles/global-css";
import { customStyles } from "../../../styles/custom-css";
import { fillCopy, getCopy } from "../../../copy/copy";
import { getLocale } from "../../../copy/locale-store";
import "../../contacts/contact-label";
import "../../identicon/identicon-component";
import "./views/proposal-view";
import "./views/commitment-view";
import "./views/parked-view";
import "./views/parked-spend-view";
import "./views/rave-view";
import "./views/accept-view";
import "./views/grouped-parked-view";
import "./views/reject-view";
import "./views/reclaim-view";
import "./views/transfer-in-request-view";
import type { TransferInRequest } from "../../../services/db/transfer-in-requests-db";
import "../shared/interaction-title-pretty";
import "../shared/transaction-flow-tree";
import { generateWAL, TableType, determineRole } from "../../../utils/general";
import {
  InteractionStatus,
  Transaction,
  AgreementRequiredAction,
  type Units,
} from "../../../types/transactions";
import { LiveLitElement } from "../../../services/client/signal-store/store";
import { connectionService, agreementService } from "../../../services";
import {
  transactionService,
  STATUS_UNSUPPORTED_TX_TYPES,
} from "../../../services/components/transaction-service";
import { isWeaveContext, WAL } from "@theweave/api";
import { badge, extractBadgeText, renderDate } from "../shared/shared-render";
import {
  formatNumber,
  formatNumberExact,
  getUnitPrecision,
  truncateHash,
} from "../../../utils/formatters";
import { convertFromSheetReference } from "../../../constants/fiat-currencies";
import { feeEntries } from "../../../utils/fees";
import { getCachedFxRate, referenceUnitCode } from "../../../services/fx-rates-service";
import type { ConversionSheetExt } from "../../../types/conversion";
import { fireAndForget } from "../../../utils/fire-and-forget";
import { CopyController } from "../../../utils/copy-controller";
import { watchedTransactionsDB } from "../../../services/db/watched-transactions-db";
import { claimCoupon } from "../shared/claim-coupon";
import {
  couponClaimUrl,
  couponFromClaimUrl,
  couponFromStatus,
  couponState,
  fetchCouponStatuses,
  settlementFromRoute,
  strongerSettlement,
  type CouponSettlement,
  type CouponState,
} from "../../../services/claim-coupons";
import {
  getSpendersAndReceivers,
  getAmountEntriesByRole,
  getHistoryWithCurrent,
  mergeHistoricalFromRelatedChain,
  augmentHistorySubrowsWithLinkedRejects,
  mergeTransactionsForHistorySubrowLookup,
  getReferenceTransactionForReceivedPaymentRequest,
  HistoricalTransaction,
  isDetailsVariant,
  getAgreementIdFromTransaction,
  getInteractionType,
  findAgreementTransactionInFlow,
  isCreditOrDebit,
  isRequestTransaction,
  getSmartAgreementTitle,
  formatAgreementDisplayTitle,
  getLaneDefsFromTransaction,
  getExecutorFromTransaction,
  getEarliestTransaction,
  isRequestFromAmount,
  transactionToHistorical,
  getDisplaySymbol,
  getInteractionCategory,
  isTransactionEndedForViewer,
  getAllParties,
  getNoteFromPayload,
} from "../../../utils/transaction-helpers";

const COUPON_CONTROL = "coupon";
const WITHDRAW_CONTROL = "withdraw";

/** Material Symbols' outlined `hub`, public/assets/icons/material/outlined/hub.svg, inlined
 * because the validation status clips its segments to the shape and an sl-icon cannot be
 * a clip path. Drawn in its own 0 -960 960 960 box, with its centre node at (480, -460). */
const MESH_PATH =
  "M240-40q-50 0-85-35t-35-85q0-50 35-85t85-35q14 0 26 3t23 8l57-71q-28-31-39-70t-5-78l-81-27q-17 25-43 40t-58 15q-50 0-85-35T0-580q0-50 35-85t85-35q50 0 85 35t35 85v8l81 28q20-36 53.5-61t75.5-32v-87q-39-11-64.5-42.5T360-840q0-50 35-85t85-35q50 0 85 35t35 85q0 42-26 73.5T510-724v87q42 7 75.5 32t53.5 61l81-28v-8q0-50 35-85t85-35q50 0 85 35t35 85q0 50-35 85t-85 35q-32 0-58.5-15T739-515l-81 27q6 39-5 77.5T614-340l57 70q11-5 23-7.5t26-2.5q50 0 85 35t35 85q0 50-35 85t-85 35q-50 0-85-35t-35-85q0-20 6.5-38.5T624-232l-57-71q-41 23-87.5 23T392-303l-56 71q11 15 17.5 33.5T360-160q0 50-35 85t-85 35ZM120-540q17 0 28.5-11.5T160-580q0-17-11.5-28.5T120-620q-17 0-28.5 11.5T80-580q0 17 11.5 28.5T120-540Zm120 420q17 0 28.5-11.5T280-160q0-17-11.5-28.5T240-200q-17 0-28.5 11.5T200-160q0 17 11.5 28.5T240-120Zm240-680q17 0 28.5-11.5T520-840q0-17-11.5-28.5T480-880q-17 0-28.5 11.5T440-840q0 17 11.5 28.5T480-800Zm0 440q42 0 71-29t29-71q0-42-29-71t-71-29q-42 0-71 29t-29 71q0 42 29 71t71 29Zm240 240q17 0 28.5-11.5T760-160q0-17-11.5-28.5T720-200q-17 0-28.5 11.5T680-160q0 17 11.5 28.5T720-120Zm120-420q17 0 28.5-11.5T880-580q0-17-11.5-28.5T840-620q-17 0-28.5 11.5T800-580q0 17 11.5 28.5T840-540ZM480-840ZM120-580Zm360 120Zm360-120ZM240-160Zm480 0Z";
const MESH_SCALE = 28 / 960;
const MESH_CENTER = { x: 14, y: 28 - 460 * MESH_SCALE };
/** Past the mesh's farthest edge from its centre, so a wedge covers all it spans. */
const MESH_REACH = 16;

/** A wedge from the mesh's centre, between two angles clockwise from 3 o'clock. */
function meshWedge(startDeg: number, endDeg: number): string {
  const edge = (deg: number) => {
    const rad = (deg * Math.PI) / 180;
    return `${MESH_CENTER.x + MESH_REACH * Math.cos(rad)} ${MESH_CENTER.y + MESH_REACH * Math.sin(rad)}`;
  };
  return `M ${MESH_CENTER.x} ${MESH_CENTER.y} L ${edge(startDeg)} A ${MESH_REACH} ${MESH_REACH} 0 0 1 ${edge(endDeg)} Z`;
}

@customElement("transaction-view")
export class TransactionView extends LiveLitElement {
  @property({ type: Object }) client!: AppClient;
  @property({ type: Boolean }) isOpen: boolean = false;
  @property({ type: Boolean }) standalone: boolean = false;
  @property({ type: Object }) transaction: Transaction | null = null;
  @property({ type: String }) tableType: TableType = TableType.Action;
  @property({ type: Boolean }) fromWatchList: boolean = false;
  @property({ type: Function }) handleAccept!: (transaction: Transaction) => Promise<void>;
  @property({ type: Function }) handleReject!: (transaction: Transaction) => Promise<void>;
  @property({ type: Function }) handleCollect!: (transaction: Transaction) => Promise<void>;
  @state() private _isConnected: boolean = false;
  @state() private _interactionStatus: InteractionStatus | null = null;
  /** Validation receipts the header status draws, which spins while this is null. Once the
   * interaction status is known this is empty until the receipts arrive. */
  @state() private _validationReceipts: any[] | null = null;
  /** Proposal fetched by proposal_hash when tx.history doesn't include it (Commitment without embedded history). */
  @state() private _fetchedProposalForHistory: Transaction | null = null;
  /** Related transactions from get_status (sender path only: Accept, Receipt). */
  @state() private _relatedFromStatus: Transaction[] = [];
  @state() private _processing: boolean = false;
  @state() private _deleting: boolean = false;
  @state() private _couponUrl: string | null = null;
  /** What the coupon's watch entry records, or what the HOT bridge answered while this was open. */
  @state() private _couponSettlement: CouponSettlement | undefined = undefined;
  @state() private _showCouponDismissConfirm: boolean = false;
  private _copy = new CopyController(this);
  @query("sl-dialog") private _dialog?: SlDialog;

  private get _busy(): boolean {
    return this._processing || this._deleting;
  }

  constructor() {
    super();
  }

  /**
   * Compute linked Reject transactions from the history store signal.
   * Called once per render and passed to both the flow tree and the
   * history/initiating-transaction sections to avoid duplicate work.
   */
  private _computeLinkedRejects(txData: Transaction): Transaction[] {
    const store = connectionService.unytStore;
    if (!store) return [];
    const hRes = store.history.get();
    const historyFlat = hRes.status === "completed" ? (hRes.value as Transaction[]) : [];
    const flatLookup = mergeTransactionsForHistorySubrowLookup(historyFlat);
    const flowTxs = augmentHistorySubrowsWithLinkedRejects(txData, flatLookup);
    return flowTxs.filter(t => t.tx_type === "Reject" && !!t.id);
  }

  /**
   * Same reject linking as history-table expanded rows: pull real Reject txs from the
   * history related_transaction union when they are missing from modal lists.
   */
  private _mergeLinkedRejectsForModal(
    linkedRejects: Transaction[],
    historicalTransactions: HistoricalTransaction[],
    existingIds: Set<string>
  ): void {
    for (const t of linkedRejects) {
      const id = String(t.id);
      if (existingIds.has(id)) continue;
      historicalTransactions.push(transactionToHistorical(t));
      existingIds.add(id);
    }
  }

  /**
   * Collect Transaction objects from the same enrichment sources used by
   * renderHistorySection so the flow diagram stays in sync with history.
   */
  private _getAdditionalHistoryForFlow(
    txData: Transaction,
    linkedRejects: Transaction[]
  ): Transaction[] {
    const existingIds = new Set((txData.history || []).map(h => h.id));
    existingIds.add(txData.id);
    const result: Transaction[] = [];

    if (
      this._fetchedProposalForHistory?.id &&
      !existingIds.has(this._fetchedProposalForHistory.id)
    ) {
      result.push(this._fetchedProposalForHistory);
      existingIds.add(this._fetchedProposalForHistory.id);
    }

    for (const t of this._relatedFromStatus) {
      if (t?.id && !existingIds.has(t.id)) {
        result.push(t);
        existingIds.add(t.id);
      }
    }

    const chain = (txData as Transaction & { related_transaction?: Transaction[] })
      .related_transaction;
    if (chain?.length) {
      for (const t of chain) {
        if (t?.id && !existingIds.has(t.id)) {
          result.push(t);
          existingIds.add(t.id);
        }
      }
    }

    for (const t of linkedRejects) {
      const id = String(t.id);
      if (!existingIds.has(id)) {
        result.push(t);
        existingIds.add(id);
      }
    }

    return result;
  }

  override connectedCallback() {
    super.connectedCallback();
    this._isConnected = true;
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._isConnected = false;
  }

  private get _isStatusCompleted(): boolean {
    const s = this._interactionStatus?.status;
    if (s === "Completed" || (typeof s === "object" && s !== null && "RAVEExecuted" in s))
      return true;
    if (!this.transaction) return false;
    const myPubKeyB64 = connectionService.client?.myPubKey
      ? (connectionService.myPubKeyB64 ?? "")
      : undefined;
    return isTransactionEndedForViewer(this.transaction, myPubKeyB64, { applyAuthoredRules: true });
  }

  private get _terminalStatusKey():
    | "completed"
    | "rejected"
    | "reclaimed"
    | "cancelled"
    | "pending"
    | "awaiting-collection" {
    if (!this._isStatusCompleted) return "pending";
    const s = this._interactionStatus?.status;
    if (typeof s === "object" && s !== null && "RAVEExecuted" in s && this._couponClaimable) {
      return "awaiting-collection";
    }
    const t = this.transaction?.tx_type;
    if (t === "Reject") return "rejected";
    if (t === "Reclaim") {
      const myPubKeyB64 = connectionService.client?.myPubKey
        ? (connectionService.myPubKeyB64 ?? "")
        : undefined;
      const isReclaimer =
        myPubKeyB64 && isCreditOrDebit(this.transaction!, myPubKeyB64) === "debit";
      return isReclaimer ? "reclaimed" : "cancelled";
    }
    return "completed";
  }

  private get _couponState(): CouponState | null {
    if (!this._couponUrl) return null;
    return couponState(couponFromClaimUrl(this._couponUrl), this._couponSettlement);
  }

  /** History and the Watch List show a coupon as a record; only the Action List acts on it. */
  private get _offersCouponActions(): boolean {
    return this.tableType !== TableType.History;
  }

  /** Claim is offered, and the transfer still awaits collection. */
  private get _couponClaimable(): boolean {
    return this._offersCouponActions && this._couponState?.kind === "unredeemed";
  }

  /** The coupon still asks something of the user here, so it sits above the flow. */
  private get _couponAwaitsUser(): boolean {
    const kind = this._couponState?.kind;
    return this._offersCouponActions && (kind === "unredeemed" || kind === "expired");
  }

  private _handleDialogOpen() {
    this._processing = false;
    this._deleting = false;
    this.requestUpdate();
  }

  override async updated(changedProperties: Map<string, any>) {
    super.updated(changedProperties);

    if (changedProperties.has("isOpen") && this.isOpen) {
      this._processing = false;
      this._deleting = false;
    }

    if (changedProperties.has("transaction")) {
      const prevTx = changedProperties.get("transaction") as Transaction | undefined;
      const prevId = prevTx?.id;
      const newId = this.transaction?.id;
      this._fetchedProposalForHistory = null;
      this._relatedFromStatus = [];
      this._couponUrl = null;
      this._couponSettlement = undefined;
      this._processing = false;
      this._deleting = false;
      if (!newId) return;
      if (prevId === newId && this._interactionStatus != null && this._isStatusCompleted) return;
      this._interactionStatus = null;
      this._validationReceipts = null;
      if (this.transaction?.id) {
        const currentId = this.transaction.id;

        // Backfill Proposal into history when tx.history doesn't include it.
        // Accept: tx.history = [Commitment, Proposal?] — Proposal is usually there.
        // Commitment with proposal_hash: tx.history = [Proposal] — Proposal is there.
        // DirectCommitment (no proposal): tx.history = [] — nothing to backfill.
        this._backfillProposalForHistory(currentId);

        const myPubKeyB64 = connectionService.client?.myPubKey
          ? (connectionService.myPubKeyB64 ?? "")
          : undefined;
        // Debit side at Accept/Receipt: flow is done from their side.
        // For Commitment: only short-circuit non-trade txs (simple payments where the
        // sender committed and is done). Trade Commitments may still require the
        // debit-side viewer to Accept/Reject, so let getStatus determine the real state.
        const isTradeCommitment =
          this.transaction.tx_type === "Commitment" &&
          getInteractionCategory(this.transaction) === "trade";
        if (
          myPubKeyB64 &&
          !isTradeCommitment &&
          (this.transaction.tx_type === "Commitment" ||
            this.transaction.tx_type === "Accept" ||
            this.transaction.tx_type === "Receipt") &&
          isCreditOrDebit(this.transaction, myPubKeyB64) === "debit"
        ) {
          this._interactionStatus = {
            id: this.transaction.id,
            status: "Completed",
            action_message: "",
            related_transaction: [],
          };
          this._validationReceipts = [];
          this._loadValidationReceipts(currentId);
          return;
        }
        if (STATUS_UNSUPPORTED_TX_TYPES.has(this.transaction.tx_type)) {
          // No status is asked for these types, so only the receipts are read, for the
          // header status that only the creator sees.
          if (myPubKeyB64 && this.transaction.creator === myPubKeyB64) {
            this._loadValidationReceipts(currentId);
          }
          return;
        }
        // For Commitments, use Proposal hash for get_status so it returns the full interaction chain.
        // Proposal backfill for the history section is handled by _backfillProposalForHistory above.
        let statusPayload: string = this.transaction.id;
        if (
          this.transaction.tx_type === "Commitment" &&
          isDetailsVariant(this.transaction.details, "Commitment")
        ) {
          const ph = this.transaction.details.Commitment.proposal_hash ?? null;
          if (ph) {
            statusPayload = ph;
          }
        } else if (this.transaction.tx_type === "Commitment") {
          try {
            const full = await transactionService.getTransaction(this.transaction.id);
            const ph =
              (full as any)?.details?.Commitment?.proposal_hash ??
              (full as any)?.history?.find((h: any) => h?.tx_type === "Proposal")?.id;
            if (ph) {
              statusPayload = ph;
            }
          } catch {
            /* fall back to this.transaction.id */
          }
        }
        try {
          const result = await transactionService.getStatus(
            statusPayload,
            this.transaction.tx_type
          );
          if (result.id === statusPayload || result.id === this.transaction.id) {
            this._interactionStatus = result;
            this._validationReceipts = [];
            // Merge related transactions (Accept, Receipt) from get_status for History display.
            const related: Transaction[] = (result as any).related_transaction || [];
            if (related.length > 0) this._relatedFromStatus = related;
            const TERMINAL = new Set(["Receipt", "Accept", "Reclaim", "Reject"]);
            if (
              this.tableType !== TableType.History &&
              this._isStatusCompleted &&
              !TERMINAL.has(this.transaction.tx_type)
            ) {
              const terminalRelated = related.filter(
                (t: any) => t?.tx_type && TERMINAL.has(t.tx_type)
              );
              this.dispatchEvent(
                new CustomEvent("interaction-completed", {
                  bubbles: true,
                  composed: true,
                  detail: { relatedTransactions: terminalRelated },
                })
              );
            }
            this._loadValidationReceipts(this.transaction.id);
          }
        } catch (e) {
          console.warn("Could not fetch interaction status:", e);
          // The receipts do not depend on the status, so the header status still draws them.
          this._loadValidationReceipts(currentId);
        }

        this._extractCouponFromStatus(currentId);
      }
    }
  }

  /** A failed read leaves the receipts empty, so the header status stops loading rather than
   * spin for good: it has no failed state of its own. */
  private _loadValidationReceipts(txId: string): void {
    fireAndForget(
      transactionService.getValidationReceipts(txId).then(
        receipts => {
          if (this.transaction?.id === txId) this._validationReceipts = receipts;
        },
        (e: unknown) => {
          if (this.transaction?.id === txId) this._validationReceipts ??= [];
          throw e;
        }
      ),
      "transaction-view: validation receipts"
    );
  }

  private _extractCouponFromStatus(txId: string): void {
    const coupon = couponFromStatus(this._interactionStatus?.status, txId);
    this._couponUrl = coupon ? couponClaimUrl(coupon) : null;
    if (coupon) {
      fireAndForget(this._loadCouponStatus(txId, coupon), "transaction-view: coupon status");
    }
  }

  /** Read what the coupon's watch entry records, then ask the HOT bridge unless a redemption or
   * an expiry is recorded (see CouponSettlement). A bridge that cannot be reached changes
   * nothing. */
  private async _loadCouponStatus(txId: string, coupon: string): Promise<void> {
    const entry = await watchedTransactionsDB.getEntry(txId);
    if (this.transaction?.id !== txId) return;
    if (entry && !entry.couponUrl) {
      fireAndForget(
        watchedTransactionsDB.updateCouponUrl(txId, couponClaimUrl(coupon)),
        "transaction-view: persist coupon URL"
      );
    }
    const recorded = entry?.couponStatus;
    if (recorded) {
      this._couponSettlement = strongerSettlement(this._couponSettlement, recorded);
      if (recorded !== "dismissed") return;
    }
    const answer = (await fetchCouponStatuses([coupon])).get(coupon);
    const settlement = settlementFromRoute(answer, coupon);
    if (!settlement || this.transaction?.id !== txId) return;
    if (recorded && strongerSettlement(recorded, settlement) === recorded) return;
    await this._settleCoupon(txId, settlement);
  }

  /** Record what became of the coupon on its watch entry, and tell the watch list, which holds
   * the Action List's coupons. With no entry watching it, this view still shows what it learned. */
  private async _settleCoupon(txId: string, settlement: CouponSettlement): Promise<void> {
    const held = await watchedTransactionsDB.settleCoupon(txId, settlement);
    if (held) {
      this.dispatchEvent(new CustomEvent("coupon-settled", { bubbles: true, composed: true }));
    }
    if (this.transaction?.id === txId) {
      this._couponSettlement = held ?? strongerSettlement(this._couponSettlement, settlement);
    }
  }

  private _renderClaimInfoBlock() {
    const state = this._couponState;
    if (!state) return nothing;

    const withdrawAddress =
      this.transaction && isDetailsVariant(this.transaction.details, "ParkedSpend")
        ? this.transaction.details.ParkedSpend.attached_payload?.withdraw_to_address
        : null;

    return html`
      <div class="coupon-section">
        <div class="coupon-header">
          <div class="coupon-section-title">${getCopy("claim-coupon")}</div>
          <div class="coupon-actions">
            ${!this._couponAwaitsUser
              ? nothing
              : html`
                  <sl-tooltip hoist style="--sl-tooltip-max-width: 320px;">
                    <div slot="content" style="text-align: left;">
                      ${getCopy("coupon-instructions-3a")}
                    </div>
                    <sl-button
                      class="action-button-dismiss"
                      size="small"
                      variant="default"
                      @click=${(e: Event) => {
                        // A tooltip paints above dialogs, so left open it would cover the
                        // confirmation it led to.
                        ((e.currentTarget as HTMLElement).parentElement as SlTooltip).hide();
                        this._showCouponDismissConfirm = true;
                      }}
                    >
                      ${getCopy("dismiss")}
                      <sl-icon library="material" name="block" slot="suffix"></sl-icon>
                    </sl-button>
                  </sl-tooltip>
                `}
            ${state.kind !== "unredeemed" && state.kind !== "dismissed"
              ? nothing
              : html`
                  <sl-button
                    class="action-button-copy"
                    size="small"
                    variant="default"
                    data-testid="copy-claim-url"
                    @click=${this._handleCouponCopy}
                  >
                    ${this._copy.copiedIs(COUPON_CONTROL)
                      ? getCopy("copied")
                      : getCopy("copy-claim-url")}
                    <sl-icon
                      library="material"
                      name=${this._copy.copiedIs(COUPON_CONTROL) ? "check" : "content_copy"}
                      slot="suffix"
                    ></sl-icon>
                  </sl-button>
                `}
            ${!this._couponClaimable
              ? nothing
              : html`
                  <sl-button
                    class="action-button-claim-code"
                    variant="primary"
                    size="small"
                    @click=${this._handleCouponClaim}
                  >
                    ${getCopy("claim")}
                    <sl-icon library="material" name="box-arrow-up-right" slot="suffix"></sl-icon>
                  </sl-button>
                `}
          </div>
        </div>
        ${this._renderCouponDescription(state)}
        ${withdrawAddress
          ? html`
              <div class="receiving-address-row">
                <span class="receiving-address-label">Receiving Address</span>
                <span class="receiving-address-value">${withdrawAddress}</span>
                <span
                  class="copy-icon ${this._copy.copiedIs(WITHDRAW_CONTROL) ? "copied" : ""}"
                  data-testid="copy-withdraw-address"
                  @click=${() => this._handleCopyWithdrawAddress(withdrawAddress)}
                >
                  <sl-icon
                    library="material"
                    name=${this._copy.copiedIs(WITHDRAW_CONTROL) ? "check" : "content_copy"}
                  ></sl-icon>
                </span>
              </div>
            `
          : nothing}
        <sl-dialog
          ?open=${this._showCouponDismissConfirm}
          @sl-after-hide=${(e: Event) => {
            e.stopPropagation();
            this._showCouponDismissConfirm = false;
          }}
          label=${getCopy("coupon-dismiss-title")}
          class="dismiss-confirm-dialog"
        >
          <div class="dismiss-confirm-content">
            <p>${getCopy("coupon-dismiss-confirm")}</p>
            <p class="warning-text">${getCopy("coupon-instructions-3b")}</p>
          </div>
          <div class="row-right buttons" slot="footer">
            <sl-button
              variant="default"
              @click=${() => {
                this._showCouponDismissConfirm = false;
              }}
            >
              ${getCopy("cancel")}
            </sl-button>
            <sl-button variant="danger" @click=${this._handleCouponDismissConfirm}>
              <sl-icon slot="prefix" name="block" library="material"></sl-icon>
              ${getCopy("dismiss")}
            </sl-button>
          </div>
        </sl-dialog>
      </div>
    `;
  }

  private _renderCouponDescription(state: CouponState) {
    if (state.kind === "redeemed") {
      return html`<p class="coupon-description coupon-outcome">
        <sl-icon library="material" name="check_circle"></sl-icon>${getCopy("coupon-redeemed")}
      </p>`;
    }
    if (state.kind === "expired") {
      const date = new Date(state.expiresAt * 1000).toLocaleDateString(getLocale(), {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
      return html`<p class="coupon-description">${fillCopy("coupon-expired", { date })}</p>`;
    }
    if (this._couponClaimable) {
      return html`<p class="coupon-description">
        ${getCopy("coupon-instructions-1")}<br />${getCopy("coupon-instructions-2")}${this
          .fromWatchList
          ? html`<br /><br />${getCopy("coupon-instructions-2b")}`
          : nothing}
      </p>`;
    }
    return html`<p class="coupon-description">${getCopy("coupon-claimed-description")}</p>`;
  }

  private async _handleCouponClaim() {
    if (this._couponUrl) await claimCoupon(this._couponUrl);
  }

  private async _handleCouponCopy() {
    if (!this._couponUrl) return;
    await this._copy.copy(this._couponUrl, { key: COUPON_CONTROL, context: "claim URL" });
  }

  private async _handleCopyWithdrawAddress(address: string) {
    await this._copy.copy(address, { key: WITHDRAW_CONTROL, context: "withdraw address" });
  }

  private async _handleCouponDismissConfirm() {
    try {
      this._showCouponDismissConfirm = false;
      if (!this.transaction) return;
      await this._settleCoupon(this.transaction.id, "dismissed");
    } catch (e) {
      console.warn("transaction-view: coupon dismiss failed", e);
    }
  }

  /**
   * Single strategy for backfilling Proposal into the history section:
   * 1. Check tx.history (backend populates this for Accept and Commitment-with-proposal).
   * 2. If empty and we have proposal_hash from details, fetch that Proposal.
   * 3. If no proposal_hash (DirectCommitment), there's nothing to backfill.
   */
  private _backfillProposalForHistory(currentId: string): void {
    if (!this.transaction) return;
    const baseList = getHistoryWithCurrent(this.transaction);
    if (baseList.some(h => h.type === "Proposal")) return;
    if (this.transaction.tx_type !== "Commitment" && this.transaction.tx_type !== "Accept") return;

    // For Accept, tx.history should include [Commitment, Proposal?]. If Proposal is missing,
    // try to resolve it via the Commitment's proposal_hash.
    const resolveProposalHash = (): Promise<string | null> => {
      if (this.transaction?.tx_type === "Commitment") {
        if (isDetailsVariant(this.transaction.details, "Commitment")) {
          const hash = this.transaction.details.Commitment.proposal_hash ?? null;
          if (hash) return Promise.resolve(hash);
        }
        return transactionService
          .getTransaction(this.transaction.id)
          .then((full: any) => full?.details?.Commitment?.proposal_hash ?? null);
      }
      if (this.transaction?.tx_type === "Accept" && this.transaction.history?.length) {
        const commitmentEntry = this.transaction.history.find(h => h.tx_type === "Commitment");
        if (!commitmentEntry) return Promise.resolve(null);
        return transactionService
          .getTransaction(commitmentEntry.id)
          .then((full: any) => full?.details?.Commitment?.proposal_hash ?? null);
      }
      return Promise.resolve(null);
    };

    fireAndForget(
      resolveProposalHash()
        .then(proposalHash => {
          if (!proposalHash || this.transaction?.id !== currentId) return null;
          return transactionService.getTransaction(proposalHash);
        })
        .then(proposalTx => {
          if (this.transaction?.id === currentId && proposalTx?.tx_type === "Proposal") {
            this._fetchedProposalForHistory = proposalTx;
            this.requestUpdate();
          }
        }),
      "transaction-view: backfill proposal for history"
    );
  }

  /** Close hides the dialog as its X does, so every close takes the one sl-hide path below. */
  private _hideDialog() {
    void this._dialog?.hide();
  }

  private _handleDialogClose(e: Event) {
    const target = e.target as Element;
    // Check if the event originated from a copy button — bail early
    // WITHOUT resetting state so the dialog remains functional.
    if (target?.tagName === "SL-COPY-BUTTON" || target?.closest("sl-copy-button")) {
      return; // Don't close dialog if copy button was clicked
    }
    // Ignore sl-hide that bubbled from a child (e.g. sl-dropdown/sl-tooltip in contact-label, or
    // the claim coupon's Dismiss confirmation, which is an sl-dialog itself).
    // Only close when the dialog itself triggered hide (overlay click, escape, close button).
    if (target?.localName !== "sl-dialog" || target !== e.currentTarget) {
      return;
    }

    // Reset state only when actually closing
    this._processing = false;
    this._deleting = false;
    this._interactionStatus = null;
    this._validationReceipts = null;

    // prevent default close behavior
    e.preventDefault();
    e.stopPropagation();
    this.dispatchEvent(new CustomEvent("close-dialog", { bubbles: true, composed: true }));
  }

  public setTransactionData(data: Transaction) {
    this.transaction = data;
  }

  private getTransactionStateName(tx: Transaction): string {
    return tx.tx_type;
  }

  private renderStateSpecificView(txData: Transaction) {
    const globalUnitsResult = this._isConnected
      ? connectionService.unytStore?.globalUnits.get()
      : undefined;
    const units =
      globalUnitsResult?.status === "completed" ? (globalUnitsResult.value as UnitDetail[]) : [];
    const txState = this.getTransactionStateName(txData);
    switch (txState) {
      case "Proposal":
        return html`
          <proposal-view
            .transaction=${txData}
            .units=${units}
            .tableType=${this.tableType}
            @transaction-completed=${(e: CustomEvent) =>
              this.dispatchEvent(new CustomEvent("transaction-completed", { detail: e.detail }))}
            @transaction-rejected=${(e: CustomEvent) =>
              this.dispatchEvent(new CustomEvent("transaction-rejected", { detail: e.detail }))}
          ></proposal-view>
        `;

      case "Commitment":
        return html`
          <commitment-view
            .transaction=${txData}
            .units=${units}
            .tableType=${this.tableType}
            @transaction-completed=${(e: CustomEvent) =>
              this.dispatchEvent(new CustomEvent("transaction-completed", { detail: e.detail }))}
            @transaction-rejected=${(e: CustomEvent) =>
              this.dispatchEvent(new CustomEvent("transaction-rejected", { detail: e.detail }))}
          ></commitment-view>
        `;

      case "Accept":
        return html`
          <accept-view
            .transaction=${txData}
            .units=${units}
            @transaction-completed=${(e: CustomEvent) =>
              this.dispatchEvent(new CustomEvent("transaction-completed", { detail: e.detail }))}
            @transaction-rejected=${(e: CustomEvent) =>
              this.dispatchEvent(new CustomEvent("transaction-rejected", { detail: e.detail }))}
          ></accept-view>
        `;

      case "Parked":
        return html`
          <parked-view
            .transaction=${txData}
            .units=${units}
            @transaction-completed=${(e: CustomEvent) =>
              this.dispatchEvent(new CustomEvent("transaction-completed", { detail: e.detail }))}
            @transaction-rejected=${(e: CustomEvent) =>
              this.dispatchEvent(new CustomEvent("transaction-rejected", { detail: e.detail }))}
          ></parked-view>
        `;

      case "ParkedSpend":
        return html`
          <parked-spend-view
            .transaction=${txData}
            .units=${units}
            @transaction-completed=${(e: CustomEvent) =>
              this.dispatchEvent(new CustomEvent("transaction-completed", { detail: e.detail }))}
            @transaction-rejected=${(e: CustomEvent) =>
              this.dispatchEvent(new CustomEvent("transaction-rejected", { detail: e.detail }))}
          ></parked-spend-view>
        `;

      case "RAVE":
        return html`
          <rave-view
            .transaction=${txData}
            .units=${units}
            .interactionStatus=${this._interactionStatus}
            @transaction-completed=${(e: CustomEvent) =>
              this.dispatchEvent(new CustomEvent("transaction-completed", { detail: e.detail }))}
            @transaction-rejected=${(e: CustomEvent) =>
              this.dispatchEvent(new CustomEvent("transaction-rejected", { detail: e.detail }))}
          ></rave-view>
        `;

      case "GroupedParked":
        return html`
          <grouped-parked-view
            .transaction=${txData}
            .units=${units}
            @transaction-completed=${(e: CustomEvent) =>
              this.dispatchEvent(new CustomEvent("transaction-completed", { detail: e.detail }))}
            @transaction-rejected=${(e: CustomEvent) =>
              this.dispatchEvent(new CustomEvent("transaction-rejected", { detail: e.detail }))}
          ></grouped-parked-view>
        `;

      case "Reject":
        return html`
          <reject-view
            .transaction=${txData}
            .units=${units}
            .tableType=${this.tableType}
            @transaction-reclaimed=${(e: CustomEvent) =>
              this.dispatchEvent(new CustomEvent("transaction-reclaimed", { detail: e.detail }))}
          ></reject-view>
        `;

      case "Reclaim":
        return html`
          <reclaim-view
            .transaction=${txData}
            .units=${units}
            .tableType=${this.tableType}
          ></reclaim-view>
        `;

      case "Receipt":
        return nothing;

      default:
        // Fallback to original view for other states not handled above
        return this.renderFallbackView(txData);
    }
  }

  private getHistoryItemDisplayName(historyItem: HistoricalTransaction): string {
    if (historyItem.type === "Proposal") {
      if (historyItem.isCounterProposal) return getCopy("counter");
      if (Object.keys(historyItem.amount || {}).length > 1) return getCopy("propose");
      return getCopy(isRequestFromAmount(historyItem.amount) ? "request" : "offer");
    }
    if (historyItem.type === "Commitment") return getCopy("agree");
    if (historyItem.type === "Accept") return getCopy("accept");
    if (historyItem.type === "Reject") return getCopy("reject");
    if (historyItem.type === "Reclaim") {
      const myPubKey = connectionService.client?.myPubKey
        ? (connectionService.myPubKeyB64 ?? "")
        : undefined;
      const isReclaimer = myPubKey && historyItem.author === myPubKey;
      return getCopy(isReclaimer ? "reclaim" : "cancelled");
    }
    return historyItem.type;
  }

  private renderHistoryItem(
    historyItem: HistoricalTransaction,
    units: UnitDetail[],
    hideAmount?: boolean,
    myKey?: string
  ) {
    const amountEntries = Object.entries(historyItem.amount || {});
    const formattedDate = renderDate(historyItem.timestamp);
    const displayName = this.getHistoryItemDisplayName(historyItem);

    const iconMap: Record<string, string> = {
      Proposal: isRequestFromAmount(historyItem.amount) ? "box-arrow-in-left" : "box-arrow-right",
      Commitment: "handshake",
      Accept: "check_circle",
      Reject: "cancel",
      Reclaim: "replay",
      Receipt: "receipt_long",
    };
    const icon = iconMap[historyItem.type] || "description";

    const amountContent = (() => {
      if (historyItem.type === "Reject") return html`&mdash;`;
      if (amountEntries.length === 0) return html`&mdash;`;
      const nonZero = amountEntries
        .filter(([, v]) => v && parseFloat(v) !== 0)
        .sort(([a], [b]) => parseInt(a, 10) - parseInt(b, 10));
      if (nonZero.length === 0) return html`&mdash;`;

      const isReclaim = historyItem.type === "Reclaim";
      let debitSide: [string, string][] = [];
      let creditSide: [string, string][] = [];
      for (const entry of nonZero) {
        (entry[1].startsWith("-") ? debitSide : creditSide).push(entry);
      }

      if (myKey && historyItem.author !== myKey) {
        [debitSide, creditSide] = [creditSide, debitSide];
      }

      const renderGroup = (entries: [string, string][], showNeg: boolean) => {
        const first = entries[0]!;
        const unit = units.find(u => u.index === parseInt(first[0], 10));
        const absVal = first[1].replace(/^[-+]/, "");
        const sign = isReclaim ? "" : showNeg ? "- " : "";
        const extra = entries.length - 1;
        return html`<span class="amount-entry">${sign}${absVal} ${unit?.unit_symbol || ""}</span
          >${extra > 0 ? html`<span class="other-amounts">+${extra}</span>` : ""}`;
      };

      const isTrade = debitSide.length > 0 && creditSide.length > 0;
      if (isTrade) {
        return html`${renderGroup(debitSide, true)}<sl-icon
            class="trade-separator"
            library="material"
            name="arrow-left-right"
          ></sl-icon
          >${renderGroup(creditSide, false)}`;
      }
      return nonZero.length === 1
        ? renderGroup(nonZero, nonZero[0]![1].startsWith("-"))
        : renderGroup(debitSide.length > 0 ? debitSide : creditSide, debitSide.length > 0);
    })();

    const showIdenticon = historyItem.id != null && historyItem.id !== "";

    return html`
      <div class="history-item">
        <span class="history-badge-col">
          <sl-tag class="history-badge" variant="neutral" title=${displayName}>
            ${showIdenticon
              ? html`<span style="margin-right: 6px; display: inline-flex;">
                  <identicon-component
                    .pubkey=${historyItem.id}
                    size="16"
                    avatarType="discs"
                    shape="diamond"
                  ></identicon-component>
                </span>`
              : html`<sl-icon
                  style="font-size: 16px; margin-right: 6px;"
                  library="material"
                  name=${icon}
                ></sl-icon>`}
            <span class="badge-label">${displayName}</span>
          </sl-tag>
        </span>
        <span class="history-item-connector-cell"
          ><span class="history-item-connector">${getCopy("history-by")}</span></span
        >
        <span class="history-item-party">
          <contact-label pubkey=${historyItem.author} .hideRole=${true}></contact-label>
        </span>
        ${hideAmount
          ? ""
          : html`
              <span class="history-item-connector-cell"
                ><span class="history-item-connector">${getCopy("history-for")}</span></span
              >
              <span class="history-item-amount">${amountContent}</span>
            `}
        <span class="history-item-connector-cell"
          ><span class="history-item-connector"
            >${historyItem.approximateTime
              ? getCopy("history-around")
              : getCopy("history-at")}</span
          ></span
        >
        <span class="history-item-timestamp">${formattedDate}</span>
      </div>
    `;
  }

  /** Map wizard fork / possible-action clicks to the same events as the modal footer. */
  private _emitFlowActionFromWizard(tx: Transaction, actionId: string) {
    const opts = { detail: tx, bubbles: true as const, composed: true as const };
    switch (actionId) {
      case "commit":
        this.dispatchEvent(new CustomEvent("proposal-committed", opts));
        break;
      case "reject":
        if (isDetailsVariant(tx.details, "Proposal")) {
          this.dispatchEvent(new CustomEvent("proposal-rejected", opts));
        } else {
          this.dispatchEvent(new CustomEvent("commitment-rejected", opts));
        }
        break;
      case "counter":
        this.dispatchEvent(new CustomEvent("counter-proposal-initiated", opts));
        break;
      case "accept":
        this.dispatchEvent(new CustomEvent("commitment-accepted", opts));
        break;
      case "receipt":
        this.dispatchEvent(new CustomEvent("receipt-created", opts));
        break;
      case "collect":
        void (async () => {
          this._processing = true;
          try {
            await this.handleCollect(tx);
            this.dispatchEvent(new CustomEvent("transaction-completed", opts));
          } catch (e) {
            console.error("collect from wizard failed:", e);
          } finally {
            this._processing = false;
          }
        })();
        break;
      case "execute":
      case "pay-invoices":
        void this._handleExecuteAction(tx);
        break;
      case "reclaim":
        this.dispatchEvent(new CustomEvent("transaction-reclaimed", opts));
        break;
      default:
        console.warn("Unknown wizard flow action:", actionId);
    }
  }

  private renderTransactionFlowSection(txData: Transaction, linkedRejects: Transaction[]) {
    const myPubKeyB64 = connectionService.client?.myPubKey
      ? (connectionService.myPubKeyB64 ?? "")
      : "";

    return html`
      <transaction-flow-tree
        .transaction=${txData}
        .additionalHistory=${this._getAdditionalHistoryForFlow(txData, linkedRejects)}
        .viewerPubKeyB64=${myPubKeyB64 || ""}
        .isCompleted=${this._isStatusCompleted && !this._couponClaimable}
      ></transaction-flow-tree>
    `;
  }

  private renderHistorySection(txData: Transaction, linkedRejects: Transaction[]) {
    const globalUnitsResult = this._isConnected
      ? connectionService.unytStore?.globalUnits.get()
      : undefined;
    const units =
      globalUnitsResult?.status === "completed" ? (globalUnitsResult.value as UnitDetail[]) : [];
    let historicalTransactions = getHistoryWithCurrent(txData);
    const existingIds = new Set(historicalTransactions.map(h => h.id));

    if (
      this._fetchedProposalForHistory &&
      !historicalTransactions.some(h => h.type === "Proposal")
    ) {
      historicalTransactions = [
        transactionToHistorical(this._fetchedProposalForHistory),
        ...historicalTransactions,
      ];
      if (this._fetchedProposalForHistory.id) existingIds.add(this._fetchedProposalForHistory.id);
    }
    // Merge related transactions from get_status (sender path only) — e.g. Accept, Receipt.
    for (const tx of this._relatedFromStatus) {
      if (tx?.id && !existingIds.has(tx.id)) {
        historicalTransactions.push(transactionToHistorical(tx));
        existingIds.add(tx.id);
      }
    }
    mergeHistoricalFromRelatedChain(
      historicalTransactions,
      existingIds,
      (txData as Transaction & { related_transaction?: Transaction[] }).related_transaction
    );
    this._mergeLinkedRejectsForModal(linkedRejects, historicalTransactions, existingIds);
    historicalTransactions = historicalTransactions.sort((a, b) => b.timestamp - a.timestamp);

    if (historicalTransactions.length === 0) {
      return html``;
    }

    return html`
      <div class="details-section">
        <sl-details
          summary=${getCopy("history")}
          @sl-hide=${(e: Event) => {
            e.stopPropagation();
          }}
        >
          <div class="history-list">
            ${historicalTransactions.map(item => {
              const myKey = connectionService.client?.myPubKey
                ? (connectionService.myPubKeyB64 ?? "")
                : undefined;
              return this.renderHistoryItem(item, units, undefined, myKey);
            })}
          </div>
        </sl-details>
      </div>
    `;
  }

  private renderInitiatingTransactionSection(txData: Transaction, linkedRejects: Transaction[]) {
    if (getInteractionType(txData) !== "agreement" && !findAgreementTransactionInFlow(txData))
      return html``;

    const globalUnitsResult = this._isConnected
      ? connectionService.unytStore?.globalUnits.get()
      : undefined;
    const units =
      globalUnitsResult?.status === "completed" ? (globalUnitsResult.value as UnitDetail[]) : [];

    let historicalTransactions = getHistoryWithCurrent(txData);
    const existingIds = new Set(historicalTransactions.map(h => h.id));

    if (
      this._fetchedProposalForHistory &&
      !historicalTransactions.some(h => h.type === "Proposal")
    ) {
      historicalTransactions = [
        transactionToHistorical(this._fetchedProposalForHistory),
        ...historicalTransactions,
      ];
      if (this._fetchedProposalForHistory.id) existingIds.add(this._fetchedProposalForHistory.id);
    }
    for (const tx of this._relatedFromStatus) {
      if (tx?.id && !existingIds.has(tx.id)) {
        historicalTransactions.push(transactionToHistorical(tx));
        existingIds.add(tx.id);
      }
    }
    mergeHistoricalFromRelatedChain(
      historicalTransactions,
      existingIds,
      (txData as Transaction & { related_transaction?: Transaction[] }).related_transaction
    );
    this._mergeLinkedRejectsForModal(linkedRejects, historicalTransactions, existingIds);
    historicalTransactions = historicalTransactions.sort((a, b) => b.timestamp - a.timestamp);

    if (historicalTransactions.length === 0) return html``;

    const initiatingTx = historicalTransactions[historicalTransactions.length - 1];
    if (!initiatingTx || initiatingTx.id === txData.id) return html``;

    return html`
      <div class="details-section initiating-tx-section">
        <div class="section-title">${getCopy("initiating-transaction")}</div>
        <div class="history-list">
          ${(() => {
            const myKey = connectionService.client?.myPubKey
              ? (connectionService.myPubKeyB64 ?? "")
              : undefined;
            return this.renderHistoryItem(initiatingTx, units, true, myKey);
          })()}
        </div>
      </div>
    `;
  }

  private renderFallbackView(txData: Transaction) {
    const globalUnitsResult = this._isConnected
      ? connectionService.unytStore?.globalUnits.get()
      : undefined;
    const units =
      globalUnitsResult?.status === "completed" ? (globalUnitsResult.value as UnitDetail[]) : [];
    // Get spenders and receivers for display using table type context
    const { spenders, receivers } = getSpendersAndReceivers(txData);
    // Keep the original view structure for states not yet implemented
    return html`
      <!-- Transaction Header and Participants Side by Side -->
      <div class="header-participants-grid">
        <!-- Participants -->
        <div class="participants-section">
          <div class="participants">
            ${spenders && spenders.length > 0
              ? html`
                  <div class="participant-section">
                    <h4>${getCopy("spenders")}</h4>
                    ${spenders.map(
                      (spender: string) => html`
                        <div style="display: flex; align-items: center; gap: 0.5rem;">
                          <contact-label pubkey=${spender} .hideRole=${true}></contact-label>
                          ${spender === txData.creator
                            ? html`
                                <sl-tag variant="neutral" size="small"
                                  >${getCopy("creator")}</sl-tag
                                >
                              `
                            : ""}
                        </div>
                      `
                    )}
                  </div>
                `
              : ""}
            ${receivers && receivers.length > 0
              ? html`
                  <div class="participant-section">
                    <h4>${getCopy("receivers")}</h4>
                    ${receivers.map(
                      (receiver: string) => html`
                        <div style="display: flex; align-items: center; gap: 0.5rem;">
                          <contact-label pubkey=${receiver} .hideRole=${true}></contact-label>
                          ${receiver === txData.creator
                            ? html`
                                <sl-tag variant="neutral" size="small"
                                  >${getCopy("creator")}</sl-tag
                                >
                              `
                            : ""}
                        </div>
                      `
                    )}
                  </div>
                `
              : ""}
          </div>
        </div>

        <!-- Transaction Header -->
        <sl-card class="transaction-header">
          <div slot="header" class="header-content"></div>

          <div class="transaction-summary">
            <h3>${this.getTransactionStateName(txData) || getCopy("transaction")}</h3>
            <div class="amount-display">
              ${(() => {
                const myPubKey = connectionService.client?.myPubKey
                  ? (connectionService.myPubKeyB64 ?? "")
                  : "";
                const isCredit = isCreditOrDebit(txData, myPubKey) === "credit";
                return Object.keys(txData.amount).map(key => {
                  let amount = txData.amount[key];
                  if (isCredit) {
                    amount = (-Number(amount)).toString();
                  }
                  const unit = units.find(u => u.index == parseInt(key));
                  return html` <div>${amount} ${unit?.unit_symbol}</div> `;
                });
              })()}
            </div>
          </div>
        </sl-card>
      </div>
    `;
  }

  private async _handleExecuteAction(tx: Transaction) {
    const agreementId = getAgreementIdFromTransaction(tx);
    if (!agreementId) {
      console.error("Cannot get agreement ID from transaction:", tx);
      return;
    }
    try {
      const agreement = await agreementService.getAgreementSimple(agreementId);
      const roleString = determineRole(tx);
      // Find the matching role object from the agreement's roles array (if any)
      const roleObject =
        roleString === "executor"
          ? "executor"
          : roleString
            ? agreement.roles?.find((r: any) => r.ct_role_id === roleString) || roleString
            : null;

      this.dispatchEvent(
        new CustomEvent("act-on-agreement", {
          detail: {
            agreement: agreement,
            role: roleObject,
          },
        })
      );
    } catch (err) {
      console.error("Failed to load agreement for execute action:", err);
    }
  }

  private _renderUnwatchButton(txData: Transaction | TransferInRequest) {
    if (!this.fromWatchList) return nothing;
    return html`
      <sl-button
        variant="default"
        size="medium"
        @click=${() => this.dispatchEvent(new CustomEvent("unwatch", { detail: txData }))}
      >
        <sl-icon slot="prefix" library="material" name="visibility_off"></sl-icon>
        ${getCopy("unwatch")}
      </sl-button>
    `;
  }

  private renderFooterActions(txData: Transaction) {
    const isActionTable = this.tableType === TableType.Action && !this.standalone;

    const actions = [];

    if (!isActionTable && !this.fromWatchList) return null;

    if (isActionTable) {
      // Proposal
      if (isDetailsVariant(txData.details, "Proposal")) {
        actions.push(html`
          ${Object.keys(txData.amount).length > 1
            ? html`
                <sl-button
                  variant="default"
                  size="medium"
                  @click=${() =>
                    this.dispatchEvent(
                      new CustomEvent("counter-proposal-initiated", { detail: txData })
                    )}
                  ?disabled=${this._busy}
                >
                  <sl-icon slot="prefix" library="material" name="arrow-left-right"></sl-icon>
                  ${getCopy("counter")}
                </sl-button>
              `
            : ""}
          <sl-button
            class="unyt-accept-action"
            variant="success"
            size="medium"
            @click=${async () => {
              this._processing = true;
              this.dispatchEvent(new CustomEvent("proposal-committed", { detail: txData }));
            }}
            ?loading=${this._processing}
            ?disabled=${this._busy}
          >
            <sl-icon slot="prefix" library="material" name="check"></sl-icon>
            ${getCopy("commit")}
          </sl-button>
          <sl-button
            variant="danger"
            size="medium"
            @click=${async () => {
              this._deleting = true;
              this.dispatchEvent(new CustomEvent("proposal-rejected", { detail: txData }));
            }}
            ?loading=${this._deleting}
            ?disabled=${this._busy}
          >
            <sl-icon slot="prefix" library="material" name="close"></sl-icon>
            ${getCopy("reject")}
          </sl-button>
        `);
      }

      // Commitment
      if (isDetailsVariant(txData.details, "Commitment")) {
        actions.push(html`
          <sl-button
            class="unyt-accept-action"
            variant="success"
            size="medium"
            @click=${async () => {
              this._processing = true;
              this.dispatchEvent(new CustomEvent("commitment-accepted", { detail: txData }));
            }}
            ?loading=${this._processing}
            ?disabled=${this._busy}
          >
            <sl-icon slot="prefix" library="material" name="check"></sl-icon>
            ${getCopy("accept")}
          </sl-button>
          <sl-button
            variant="danger"
            size="medium"
            @click=${async () => {
              this._deleting = true;
              this.dispatchEvent(new CustomEvent("commitment-rejected", { detail: txData }));
            }}
            ?loading=${this._deleting}
            ?disabled=${this._busy}
          >
            <sl-icon slot="prefix" library="material" name="close"></sl-icon>
            ${getCopy("reject")}
          </sl-button>
        `);
      }

      // Accept (Receipt)
      if (isDetailsVariant(txData.details, "Accept")) {
        actions.push(html`
          <sl-button
            class="unyt-accept-action"
            variant="success"
            size="medium"
            @click=${async () => {
              this._processing = true;
              this.dispatchEvent(new CustomEvent("receipt-created", { detail: txData }));
            }}
            ?loading=${this._processing}
            ?disabled=${this._busy}
          >
            <sl-icon slot="prefix" library="material" name="check"></sl-icon>
            ${getCopy("collect")}
          </sl-button>
        `);
      }

      // RAVE
      if (isDetailsVariant(txData.details, "RAVE")) {
        const { receivers } = getSpendersAndReceivers(txData);
        const myPubKey = connectionService.client?.myPubKey;
        const myPubKeyBase64 = myPubKey ? encodeHashToBase64(myPubKey) : "";
        const isReceiver = receivers.includes(myPubKeyBase64);
        const roleString = determineRole(txData);
        const isExecutor = roleString === "executor" || txData.creator === myPubKeyBase64;

        if (isReceiver) {
          actions.push(html`
            <sl-button
              class="unyt-accept-action"
              variant="success"
              size="medium"
              @click=${async () => {
                this._processing = true;
                try {
                  await this.handleCollect(txData);
                  this.dispatchEvent(new CustomEvent("transaction-completed", { detail: txData }));
                } finally {
                  this._processing = false;
                }
              }}
              ?loading=${this._processing}
            >
              <sl-icon slot="prefix" library="material" name="task_alt"></sl-icon>
              ${getCopy("collect")}
            </sl-button>
          `);
        } else if (isExecutor) {
          actions.push(html`
            <sl-button
              variant="primary"
              size="medium"
              @click=${() => this._handleExecuteAction(txData)}
            >
              <sl-icon slot="prefix" library="material" name="bolt"></sl-icon>
              ${getCopy("execute")}
            </sl-button>
          `);
        }
      }

      // GroupedParked
      if (isDetailsVariant(txData.details, "GroupedParked")) {
        const requiredAction = txData.details.GroupedParked.required_action;
        if (requiredAction === AgreementRequiredAction.AcceptPayingParkedInvoice) {
          actions.push(html`
            <sl-button
              class="unyt-accept-action"
              variant="success"
              size="medium"
              @click=${() => this._handleExecuteAction(txData)}
            >
              <sl-icon slot="prefix" library="material" name="task_alt"></sl-icon>
              ${getCopy("pay")}
            </sl-button>
          `);
        } else if (requiredAction === AgreementRequiredAction.Execute) {
          actions.push(html`
            <sl-button
              variant="primary"
              size="medium"
              @click=${() => this._handleExecuteAction(txData)}
            >
              <sl-icon slot="prefix" library="material" name="bolt"></sl-icon>
              ${getCopy("execute")}
            </sl-button>
          `);
        }
      }

      // Parked / ParkedSpend
      if (
        isDetailsVariant(txData.details, "Parked") ||
        isDetailsVariant(txData.details, "ParkedSpend")
      ) {
        const isWithdrawalRequest = (txData as any)._isWithdrawalRequest === true;
        if (isWithdrawalRequest) {
          actions.push(html`
            <sl-button
              variant="primary"
              size="medium"
              @click=${() =>
                this.dispatchEvent(new CustomEvent("withdrawal-transfer-out", { detail: txData }))}
            >
              <sl-icon slot="prefix" library="material" name="arrow_upward"></sl-icon>
              Transfer Out
            </sl-button>
            <sl-button
              variant="default"
              size="medium"
              @click=${() =>
                this.dispatchEvent(new CustomEvent("withdrawal-dismiss", { detail: txData }))}
            >
              <sl-icon slot="prefix" library="material" name="close"></sl-icon>
              Dismiss
            </sl-button>
          `);
        } else {
          const roleString = determineRole(txData);
          if (roleString === "executor") {
            actions.push(html`
              <sl-button
                variant="primary"
                size="medium"
                @click=${() => this._handleExecuteAction(txData)}
              >
                <sl-icon slot="prefix" library="material" name="bolt"></sl-icon>
                ${getCopy("execute")}
              </sl-button>
            `);
          }
        }
      }

      // Reject (Reclaim)
      if (isDetailsVariant(txData.details, "Reject")) {
        actions.push(html`
          <sl-button
            class="unyt-accept-action"
            variant="success"
            size="medium"
            @click=${async () => {
              this._processing = true;
              this.dispatchEvent(new CustomEvent("transaction-reclaimed", { detail: txData }));
            }}
            ?loading=${this._processing}
            ?disabled=${this._busy}
          >
            <sl-icon slot="prefix" library="material" name="check"></sl-icon>
            ${getCopy("reclaim")}
          </sl-button>
        `);
      }
    } // end if (isActionTable)

    const unwatchBtn = this._renderUnwatchButton(txData);
    if (actions.length === 0 && unwatchBtn === nothing) return null;

    return html`
      <div slot="footer" class="dialog-footer">
        <div class="dialog-footer-left">${unwatchBtn}</div>
        <div class="dialog-footer-right">${actions}</div>
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    css`
      .input-output-pre {
        margin: 0;
        font-size: 0.675rem;
        white-space: pre-wrap;
        background: var(--sl-color-neutral-50);
        padding: 0.5rem;
        border-radius: 4px;
        border: 1px solid var(--sl-color-neutral-200);
      }

      sl-details::part(base) {
        background: var(--sl-color-neutral-50);
      }

      sl-details::part(header) {
        padding: 0.5rem var(--sl-spacing-medium);
        font-size: 0.75rem;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--sl-color-neutral-600);
      }

      sl-details::part(content) {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        padding: 0 var(--sl-spacing-x-small);
      }

      sl-dialog::part(panel) {
        max-height: 90vh;
        min-width: 700px;
        margin: auto;
      }

      @media (max-width: 768px) {
        sl-dialog::part(panel) {
          min-width: unset;
          width: 100vw;
          max-width: 100vw;
        }
      }

      .agreement-title {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        font-size: 1rem;
        margin-bottom: 0.5rem;
      }

      .transaction-metadata {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        margin-bottom: 1rem;
        padding-bottom: 1rem;
        border-bottom: 1px solid var(--sl-color-neutral-200);
      }

      .agreement-section {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        margin-top: 1rem;
        padding-top: 1rem;
        border-top: 1px solid var(--sl-color-neutral-200);
      }

      .input-output-section {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        margin-top: 0.5rem;
      }

      .detail-label {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-600);
        text-transform: uppercase;
        letter-spacing: 0.05em;
        font-weight: 600;
      }

      .transaction-content {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        max-width: 100%;
        padding: 0;
      }

      .header-content {
        display: flex;
        gap: 0.25rem;
        align-items: center;
        flex-wrap: wrap;
      }

      .transaction-summary {
        display: flex;
        flex-direction: row;
        justify-content: space-between;
        align-items: center;
        gap: 0.5rem;
      }

      .transaction-summary h3 {
        margin: 0;
        font-size: 1rem;
      }

      .amount-display {
        font-size: 1.1rem;
        font-weight: bold;
        color: var(--sl-color-neutral-400);
        text-align: right;
      }

      .header-participants-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 1rem;
      }

      .details-section {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        margin-top: 0.5rem;
      }

      .details-section.initiating-tx-section {
        background: var(--sl-color-neutral-50);
        padding: 0.75rem;
        border-radius: 4px;
        border: 1px solid var(--sl-color-neutral-200);
      }

      .details-grid {
        display: flex;
        gap: 0.5rem;
        font-size: 1rem;
      }

      .detail-item {
        display: flex;
        flex-direction: column;
        gap: 0.125rem;
      }

      .detail-item strong {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-600);
        text-transform: uppercase;
        letter-spacing: 0.05em;
      }

      .transaction-id {
        padding: 0.25rem;
        border-radius: var(--sl-border-radius-medium);
        font-family: monospace;
        font-size: 0.6rem;
        word-break: break-all;
        display: flex;
        align-items: center;
        gap: 0.25rem;
      }

      .participants-section {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }

      .participants {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }

      .participant-section {
        background: var(--sl-color-neutral-50);
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: var(--sl-border-radius-medium);
        padding: 0.5rem;
      }

      .participant-section h4 {
        margin: 0 0 0.25rem 0;
        font-size: 0.75rem;
        color: var(--sl-color-neutral-600);
        text-transform: uppercase;
        letter-spacing: 0.05em;
      }

      .action-section {
        display: flex;
        gap: 0.5rem;
        justify-content: center;
        margin-top: 0.5rem;
      }

      .action-section sl-button {
        font-size: 0.875rem;
        padding: 0.5rem 1rem;
      }

      .dialog-footer {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 0.5rem;
        margin-top: 0.5rem;
        width: 100%;
      }

      .dialog-footer-left {
        display: flex;
        gap: 0.5rem;
      }

      .dialog-footer-right {
        display: flex;
        gap: 0.5rem;
        margin-left: auto;
      }

      .section-title {
        font-size: 0.875rem;
        font-weight: 600;
        color: var(--sl-color-neutral-700);
        margin: 0 0 0.5rem 0;
      }

      sl-card::part(base) {
        padding: 0.75rem;
      }

      sl-format-date,
      sl-format-number {
        font-size: 0.875rem;
      }

      sl-card::part(base) {
        height: 100% !important;
      }

      .credit-debit {
        display: flex;
        width: 100%;
        justify-content: space-between;
        border: 1px solid var(--sl-color-neutral-200);
        padding: 1rem;
        gap: 1rem;
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border-radius: var(--sl-border-radius-medium);
      }

      .credit,
      .debit {
        width: 48%;
        background: var(--sl-color-neutral-0);
      }

      .credit strong,
      .debit strong {
        margin-bottom: 0.25rem;
      }

      .debit-credit-amounts {
        padding: 0.5rem;
      }

      .debit-credit-title {
        padding-bottom: 0.5rem;
        font-weight: 600;
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
      }

      .agent-details {
        width: 260px;
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }

      .transaction-outer {
        display: flex;
        flex-direction: row;
        justify-content: space-between;
        gap: 1rem;
        margin-top: 1rem;
      }

      sl-dialog::part(header) {
        border-radius: var(--sl-border-radius-large) var(--sl-border-radius-large) 0 0;
        border-bottom: none;
        align-items: center;
      }

      sl-dialog::part(header-actions) {
        align-items: center;
        gap: 0.25rem;
      }

      sl-dialog::part(footer) {
        border-top: 1px solid var(--sl-color-neutral-100);
        border-radius: 0 0 var(--sl-border-radius-large) var(--sl-border-radius-large);
      }

      sl-dialog.has-unwatch::part(footer) {
        padding-top: 0;
      }

      .history-list {
        display: flex;
        flex-direction: column;
        margin-top: 0.25rem;
      }

      .history-item {
        display: flex;
        align-items: center;
        gap: 0 0.75rem;
        border-bottom: 1px solid var(--sl-color-neutral-200);
        font-size: 12px;
      }

      .history-item:last-child {
        border-bottom: none;
      }

      .history-badge-col {
        flex: 1;
        min-width: 0;
      }

      .history-item-connector-cell {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: center;
        justify-content: center;
      }

      .history-item-connector {
        font-size: 12px;
        color: var(--sl-color-neutral-400);
        font-weight: 400;
      }

      .history-badge::part(base) {
        background: var(--sl-color-neutral-100);
        color: var(--sl-color-neutral-700);
        border: none;
        font-size: 12px;
        font-weight: 500;
        border-radius: 100px;
        height: 28px;
        padding: 0 12px;
        display: flex;
        align-items: center;
        white-space: nowrap;
      }

      .history-badge .badge-label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .history-item-amount {
        flex: 1;
        font-size: 12px;
        font-weight: 400;
        color: var(--sl-color-neutral-700);
        white-space: nowrap;
      }

      .amount-entry {
        white-space: nowrap;
      }

      .other-amounts {
        font-weight: 274;
        color: var(--sl-color-neutral-600);
        font-size: 0.74em;
        vertical-align: sub;
        margin-left: 4px;
      }

      .trade-separator {
        font-size: 12px;
        color: var(--sl-color-neutral-400);
        margin: 0 4px;
        vertical-align: middle;
      }

      .history-item-party {
        flex: 1;
        display: flex;
        align-items: center;
        gap: 0.375rem;
        min-width: 0;
        overflow: hidden;
        font-size: 12px;
        font-weight: 400;
        color: var(--sl-color-neutral-700);
      }

      .history-item-timestamp {
        flex: 1;
        font-size: 12px;
        font-weight: 400;
        color: var(--sl-color-neutral-700);
        white-space: nowrap;
        text-align: right;
      }

      .no-history-message {
        padding: 0.5rem;
        color: var(--sl-color-neutral-500);
        font-style: italic;
        text-align: center;
      }

      /* --- Transaction detail layout (vertically stacked) --- */

      .tx-detail-layout {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        width: 100%;
      }

      .tx-amount-showcased {
        display: flex;
        flex-direction: row;
        align-items: center;
        gap: 0.5rem;
        padding: 0.5rem 0 0;
      }

      .tx-amount-value {
        font-size: 1.1rem;
        font-weight: 700;
        color: var(--sl-color-neutral-900);
      }

      .tx-parties-row {
        display: flex;
        flex-direction: row;
        flex-wrap: nowrap;
        gap: 0.5rem;
      }

      .tx-party-box {
        flex: 1 1 0;
        min-width: 0;
        display: flex;
        flex-direction: column;
        border-radius: var(--sl-border-radius-medium);
        border: 2px solid var(--sl-color-neutral-200);
        padding: 0.75rem;
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
      }

      .tx-party-box.spender-box {
        border-color: var(--unyt-debit-border);
        background-color: var(--unyt-debit-bg);
      }

      .tx-party-box.receiver-box {
        border-color: var(--unyt-credit-border);
        background-color: var(--unyt-credit-bg);
      }

      .receiving-address-row {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        padding: 0.5rem 0.75rem;
        margin-top: 0.25rem;
        font-size: var(--sl-font-size-small);
      }

      .receiving-address-label {
        color: var(--sl-color-neutral-500);
        white-space: nowrap;
      }

      .receiving-address-value {
        font-family: var(--sl-font-mono);
        color: var(--sl-color-neutral-700);
        word-break: break-all;
      }

      .receiving-address-row .copy-icon {
        display: flex;
        cursor: pointer;
        color: var(--sl-color-neutral-400);
        font-size: 1rem;
        transition: color 0.2s ease;
        flex-shrink: 0;
      }

      .receiving-address-row .copy-icon:hover {
        color: var(--sl-color-primary-600);
      }

      .receiving-address-row .copy-icon.copied {
        color: var(--sl-color-primary-600);
      }

      @media (max-width: 480px) {
        .tx-parties-row {
          flex-direction: column;
          flex-wrap: nowrap;
        }

        .tx-party-box {
          width: 100%;
        }
      }

      .tx-party-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        font-size: 0.75rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        margin-bottom: 0.25rem;
      }

      .tx-party-header .tx-party-agent {
        display: flex;
        align-items: center;
        gap: 0.25rem;
        text-transform: none;
        letter-spacing: normal;
        font-weight: 500;
        color: var(--sl-color-neutral-700);
        overflow: hidden;
      }

      .spender-box .tx-party-header {
        color: var(--unyt-debit-text);
      }

      .receiver-box .tx-party-header {
        color: var(--unyt-credit-text);
      }

      .tx-party-amounts {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        font-size: 0.875rem;
        color: var(--sl-color-neutral-700);
        padding-bottom: 0.25rem;
      }

      .tx-party-amounts .tx-amount-line {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        column-gap: 1rem;
      }

      .tx-party-amounts .unit-symbol {
        font-weight: 400;
        color: var(--sl-color-neutral-800);
      }

      .tx-party-amounts .tx-amount.rejected-amount,
      .tx-party-amounts .tx-amount.reclaimed-amount {
        text-decoration: line-through;
        opacity: 0.6;
      }

      .tx-amount-fee {
        margin-left: auto;
        font-size: 0.75rem;
        color: var(--sl-color-neutral-600);
      }

      .tx-party-total {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        column-gap: 1rem;
        font-size: 0.75rem;
        color: var(--sl-color-neutral-600);
        margin-top: 0.5rem;
        padding-top: 0.5rem;
        border-top: 1px solid var(--sl-color-neutral-200);
      }

      .spender-box .tx-party-total {
        border-top-color: var(--unyt-debit-border);
      }

      .receiver-box .tx-party-total {
        border-top-color: var(--unyt-credit-border);
      }

      .tx-party-estimate {
        margin-left: auto;
        font-style: italic;
      }

      .trade-card-wrapper {
        flex: 1 1 0;
        min-width: 0;
        display: flex;
        flex-direction: column;
        border: 2px solid var(--sl-color-neutral-200);
        border-radius: var(--sl-border-radius-medium);
        padding: 0.75rem;
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        background: var(--sl-color-neutral-50);
      }

      .trade-card-agent {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 0.25rem;
        font-size: 0.75rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--sl-color-neutral-700);
        margin-bottom: 0.5rem;
        overflow: hidden;
      }

      .trade-sections-row {
        display: flex;
        gap: 0.5rem;
        flex: 1;
      }

      .trade-section {
        flex: 1 1 0;
        min-width: 0;
        padding: 0.75rem;
        display: flex;
        flex-direction: column;
      }

      .trade-section-label {
        font-size: 0.75rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        margin-bottom: 0.25rem;
      }

      .spender-section {
        background-color: var(--unyt-debit-bg);
        border: 2px solid var(--unyt-debit-border);
        border-radius: var(--sl-border-radius-medium);
      }

      .spender-section .trade-section-label {
        color: var(--unyt-debit-text);
      }

      .receiver-section {
        background-color: var(--unyt-credit-bg);
        border: 2px solid var(--unyt-credit-border);
        border-radius: var(--sl-border-radius-medium);
      }

      .receiver-section .trade-section-label {
        color: var(--unyt-credit-text);
      }

      .spender-section .tx-party-total {
        border-top-color: var(--unyt-debit-border);
        margin-top: auto;
      }

      .receiver-section .tx-party-total {
        border-top-color: var(--unyt-credit-border);
        margin-top: auto;
      }

      .tx-note-section .tx-meta-label {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-600);
        text-transform: uppercase;
        letter-spacing: 0.05em;
        font-weight: 600;
        margin-bottom: 0.375rem;
      }

      .tx-note-value {
        background: var(--sl-color-neutral-50);
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: var(--sl-border-radius-medium);
        padding: 0.625rem 0.75rem;
        font-size: 0.875rem;
        color: var(--sl-color-neutral-700);
        font-style: italic;
        word-break: break-word;
      }

      .tx-note-entry {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }

      .tx-note-entry:not(:first-child) {
        margin-top: 4px;
      }

      .tx-meta-row {
        display: grid;
        grid-template-columns: 1fr 1fr;
        grid-auto-rows: minmax(2.75rem, auto);
        border: 1px solid var(--sl-color-neutral-200);
        background: var(--sl-color-neutral-50);
        border-radius: 6px;
        overflow: hidden;
        margin-top: 0.75rem;
        font-size: 0.8125rem;
      }

      .tx-meta-item {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 0.5rem;
        padding: 0.5rem 0.75rem;
        border-bottom: 1px solid var(--sl-color-neutral-200);
        min-width: 0;
      }

      .tx-meta-item:nth-child(odd) {
        border-right: 1px solid var(--sl-color-neutral-200);
      }

      .tx-meta-item:last-child,
      .tx-meta-item:nth-last-child(2):nth-child(odd) {
        border-bottom: none;
      }

      .tx-meta-spacer {
        border: none;
      }

      .tx-meta-item .tx-meta-label {
        color: var(--sl-color-neutral-500);
        font-weight: 500;
        white-space: nowrap;
      }

      .tx-meta-value {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        color: var(--sl-color-neutral-700);
        font-weight: 600;
        white-space: normal;
        text-transform: capitalize;
        text-align: right;
        min-width: 0;
        overflow-wrap: break-word;
        word-break: break-word;
      }

      .tx-meta-value contact-label {
        --contact-label-min-width: 6rem;
      }

      .tx-meta-value .badge {
        text-transform: none;
        font-weight: 500;
        display: inline-flex;
        font-size: 14px;
      }

      .tx-meta-value sl-icon {
        font-size: 0.875rem;
      }

      /* Status row: same structure/styles as the watch list details modal */
      .tx-meta-value .detail-modal-status {
        display: inline-flex;
        align-items: flex-end;
        gap: 4px;
      }

      .tx-meta-value .detail-modal-status .status-icon {
        font-size: 0.875rem;
        flex-shrink: 0;
      }

      .tx-meta-value .detail-modal-status .status-icon-completed {
        color: var(--unyt-credit-text);
      }

      .tx-meta-value .detail-modal-status .status-icon-outstanding {
        color: var(--yellow-7);
      }

      .tx-meta-value .detail-modal-status .status-icon-rejected {
        color: var(--unyt-debit-text, #c62828);
      }

      .tx-meta-value .detail-modal-status .status-text {
        color: var(--sl-color-neutral-700);
      }

      .badge::part(base) {
        background: var(--sl-color-neutral-200);
        color: var(--sl-color-neutral-700);
        border: none;
        font-size: 14px;
        font-weight: 500;
        border-radius: 100px;
        height: 28px;
        padding: 0 12px;
        display: flex;
        align-items: center;
        overflow: hidden;
        min-width: 0;
      }

      .badge sl-icon {
        font-size: 16px !important;
        flex-shrink: 0;
      }

      .badge .badge-label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        min-width: 0;
      }

      .dht-status-block {
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }

      .dht-status-labels {
        display: flex;
        flex-direction: column;
        text-align: right;
        line-height: 1.3;
      }

      .dht-status-title {
        font-size: 0.7rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--sl-color-neutral-500);
      }

      .dht-status-subtitle {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-600);
      }

      .dht-mesh {
        display: inline-flex;
        width: 28px;
        height: 28px;
      }

      .dht-mesh.dht-spin {
        animation: dht-spin 1.2s linear infinite;
      }

      @keyframes dht-spin {
        to {
          transform: rotate(360deg);
        }
      }

      @keyframes dht-fade-in {
        from {
          opacity: 0;
        }
        to {
          opacity: 1;
        }
      }

      @keyframes dht-slice-in {
        from {
          transform: scale(0);
        }
        to {
          transform: scale(1);
        }
      }

      .dht-mesh:not(.dht-spin) {
        animation: dht-fade-in 0.4s ease-out;
      }

      .dht-segment {
        transform: scale(0);
        animation: dht-slice-in 0.3s ease-out forwards;
      }

      @media (prefers-reduced-motion: reduce) {
        .dht-mesh.dht-spin,
        .dht-segment {
          animation: none;
          transform: none;
        }
      }

      @media (max-width: 768px) {
        sl-button#close-button {
          display: none;
        }

        .tx-meta-row {
          grid-template-columns: 1fr;
        }

        .tx-meta-item:nth-child(odd) {
          border-right: none;
        }

        .tx-meta-item {
          border-bottom: 1px solid var(--sl-color-neutral-200);
        }

        .tx-meta-item:last-child {
          border-bottom: none;
        }

        .tx-meta-spacer {
          display: none;
        }
      }

      .coupon-section {
        padding: 0.75rem;
        background: var(--sl-color-primary-50);
        border-radius: 6px;
        border: 1px solid var(--sl-color-primary-200);
        margin-top: 0.5rem;
      }

      .coupon-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }

      .coupon-section-title {
        font-size: 0.75rem;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--sl-color-neutral-800);
        font-weight: 700;
      }

      .coupon-actions {
        display: flex;
        flex-direction: row;
        align-items: center;
        gap: 0.5rem;
      }

      sl-button.action-button-claim-code::part(base) {
        font-size: smaller;
      }

      sl-button.action-button-claim-code::part(base):hover {
        background: var(--sl-color-primary-500);
      }

      sl-button.action-button-copy::part(base) {
        background: var(--sl-color-neutral-600);
        color: var(--sl-color-neutral-0);
      }

      sl-button.action-button-copy::part(base):hover {
        background: var(--sl-color-neutral-500);
        border-color: var(--sl-color-neutral-500);
        color: var(--sl-color-neutral-0);
      }

      sl-button.action-button-dismiss::part(base):hover {
        background: var(--sl-color-neutral-100);
        border-color: var(--sl-color-neutral-300);
        color: var(--sl-color-neutral-700);
      }

      .coupon-description {
        font-size: 0.8rem;
        color: var(--sl-color-neutral-600);
        margin: 0.9rem 0 0.4rem;
        line-height: 1.4;
      }

      .coupon-outcome {
        display: flex;
        align-items: center;
        gap: 0.4rem;
      }

      .coupon-outcome sl-icon {
        flex: none;
        font-size: 1rem;
        color: var(--unyt-credit-text);
      }

      .coupon-section .receiving-address-row {
        padding: 0.5rem 0 0;
        font-size: 0.8rem;
        color: var(--sl-color-neutral-600);
      }

      .coupon-section .receiving-address-value {
        font-family: inherit;
        color: inherit;
      }

      .dismiss-confirm-dialog::part(overlay) {
        backdrop-filter: blur(4px);
        -webkit-backdrop-filter: blur(4px);
      }

      .dismiss-confirm-dialog::part(panel) {
        max-width: 420px;
      }

      .dismiss-confirm-dialog::part(title) {
        font-size: var(--sl-font-size-x-large);
        font-weight: 600;
        color: var(--sl-color-neutral-700);
      }

      .dismiss-confirm-content {
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        gap: 8px;
        padding: 16px 0;
      }

      .dismiss-confirm-content p {
        margin: 0;
        color: var(--sl-color-neutral-700);
      }

      .dismiss-confirm-content .warning-text {
        font-size: var(--sl-font-size-small);
        color: var(--sl-color-danger-800);
        font-weight: 600;
      }

      .dismiss-confirm-dialog .buttons {
        gap: 12px;
      }

      .dismiss-confirm-dialog sl-button[variant="danger"]::part(base) {
        background-color: var(--sl-color-danger-800);
        border-color: var(--sl-color-danger-800);
      }

      .dismiss-confirm-dialog sl-button[variant="danger"]::part(label) {
        color: var(--sl-color-neutral-100);
      }

      .dismiss-confirm-dialog sl-button[variant="danger"] sl-icon {
        color: var(--sl-color-neutral-100);
      }

      .dismiss-confirm-dialog sl-button[variant="danger"]:hover::part(base) {
        background-color: var(--sl-color-danger-900);
        border-color: var(--sl-color-danger-900);
      }
    `,
    customStyles,
  ];

  /** Shared: normalized amount entries for tx detail layout (used by agreement-detail and transaction branches). */
  private _getTxDetailAmountEntries(txData: Transaction): [string, string][] {
    if (!txData.amount) return [];
    return (Object.entries(txData.amount) as [string, string][])
      .sort(([a], [b]) => parseInt(a, 10) - parseInt(b, 10))
      .filter(([, val]) => val && parseFloat(val) !== 0);
  }

  /** Shared: conversion sheet + user ref currency and estimated fiat total (reads signals; call only from render). */
  private _getTxDetailConversion(amountEntries: [string, string][]): {
    estimatedTotal: number | null;
    userRefCode: string;
  } {
    const sheetResult = connectionService.unytStore?.latestConversionSheet.get();
    const sheet: ConversionSheetExt | null =
      sheetResult?.status === "completed" &&
      Array.isArray(sheetResult.value) &&
      sheetResult.value.length > 0
        ? (sheetResult.value[0] as ConversionSheetExt)
        : null;
    const settingsResult = connectionService.unytStore?.agentSettings.get();
    const userRefCode =
      settingsResult?.status === "completed"
        ? ((settingsResult.value as any)?.referenceCurrency ?? "USD")
        : "USD";
    const sheetRefCode = referenceUnitCode(sheet?.entry?.reference_unit);
    let estimatedTotal: number | null = null;
    let hasAnyConversion = false;
    if (sheet?.entry?.data) {
      let total = 0;
      for (const [key, val] of amountEntries) {
        const data = sheet.entry.data[key];
        if (!data) continue;
        const price = Number.parseFloat(data.current_price);
        const amount = Math.abs(Number.parseFloat(val));
        if (Number.isFinite(price) && Number.isFinite(amount)) {
          total += amount * price;
          hasAnyConversion = true;
        }
      }
      if (hasAnyConversion) {
        const converted = convertFromSheetReference(total, sheet, userRefCode);
        if (converted != null) {
          estimatedTotal = converted;
        } else {
          const fallback = getCachedFxRate(sheetRefCode, userRefCode);
          if (fallback != null) estimatedTotal = total * fallback;
        }
      }
    }
    return { estimatedTotal, userRefCode };
  }

  private _renderAgreementPartyBoxes(
    txData: Transaction,
    myKey: string,
    units: UnitDetail[]
  ): TemplateResult | string {
    const { spenders, receivers } = getSpendersAndReceivers(txData);
    if (spenders.length === 0 && receivers.length === 0) return "";

    const { debit: debitEntries, credit: creditEntries } = getAmountEntriesByRole(txData);
    const isRejected = txData.tx_type === "Reject";
    const isReclaimed = txData.tx_type === "Reclaim";
    const amountLineClass = isRejected ? "rejected-amount" : isReclaimed ? "reclaimed-amount" : "";
    const isTxTrade = getInteractionCategory(txData) === "trade";
    const isBridgeOut =
      isDetailsVariant(txData.details, "ParkedSpend") &&
      txData.details.ParkedSpend.ct_role_id === "withdrawer";

    if (isTxTrade) {
      return html`
        <div class="tx-parties-row">
          ${txData.creator === myKey
            ? this._renderTradeUserCard(
                txData.creator,
                txData.fee,
                debitEntries,
                creditEntries,
                units,
                amountLineClass
              )
            : txData.counterparty?.[0] === myKey
              ? this._renderTradeUserCard(
                  txData.counterparty[0],
                  // The entry is its creator's, so the fee it states is the creator's.
                  {},
                  // Flip signs for counterparty perspective: credits become debits (negative)
                  creditEntries.map(
                    ([k, v]) => [k, `-${v.replace(/^[+-]/, "")}`] as [string, string]
                  ),
                  // Flip signs for counterparty perspective: debits become credits (positive)
                  debitEntries.map(([k, v]) => [k, v.replace(/^[+-]/, "")] as [string, string]),
                  units,
                  amountLineClass
                )
              : ""}
        </div>
      `;
    }

    if (isBridgeOut) {
      return html`
        <div class="tx-parties-row">
          ${spenders
            .filter((key: string) => key === myKey)
            .map((key: string) =>
              this._renderTxDetailPartyBox(
                key,
                "spender",
                txData.fee,
                debitEntries,
                units,
                amountLineClass
              )
            )}
        </div>
      `;
    }

    return html`
      <div class="tx-parties-row">
        ${spenders
          .filter((key: string) => key === myKey)
          .map((key: string) =>
            this._renderTxDetailPartyBox(
              key,
              "spender",
              txData.fee,
              debitEntries,
              units,
              amountLineClass
            )
          )}
        ${receivers
          .filter((key: string) => key === myKey)
          .map((key: string) =>
            this._renderTxDetailPartyBox(
              key,
              "receiver",
              txData.fee,
              creditEntries,
              units,
              amountLineClass
            )
          )}
      </div>
    `;
  }

  private _renderTxDetailAmountLines(
    amountEntries: [string, string][],
    units: UnitDetail[],
    fee: Units,
    amountLineClass: string = "",
    showAsDebit: boolean = false,
    wrapExternalSymbol: boolean = false
  ) {
    const charged = new Map(feeEntries(fee));
    return amountEntries.map(([key, val]) => {
      const unit = units.find(u => u.index === parseInt(key, 10));
      const precision = getUnitPrecision(unit);
      const symbol = getDisplaySymbol(unit, wrapExternalSymbol);
      const formatted = formatNumberExact(val.replace(/^[+-]/, ""), precision);
      const unitFee = charged.get(key);
      return html`
        <div class="tx-amount-line">
          <span class="tx-amount ${amountLineClass}">
            ${showAsDebit ? `-${formatted}` : formatted}
            <span class="unit-symbol">${symbol}</span>
          </span>
          ${unitFee
            ? html`<span class="tx-amount-fee">
                ${getCopy("fee-charged")}: ${formatNumberExact(unitFee, precision)} ${symbol}
              </span>`
            : nothing}
        </div>
      `;
    });
  }

  private _renderTxDetailTotalLine(amountEntries: [string, string][]) {
    if (amountEntries.length === 0) return nothing;
    const { estimatedTotal, userRefCode } = this._getTxDetailConversion(amountEntries);
    return html`
      <div class="tx-party-total">
        <span class="tx-party-count">${getCopy("total-units")}: ${amountEntries.length}</span>
        ${estimatedTotal != null
          ? html`<span class="tx-party-estimate">
              ≈ ${formatNumber(estimatedTotal, 2)} ${userRefCode}
            </span>`
          : nothing}
      </div>
    `;
  }

  private _renderTxDetailPartyBox(
    key: string,
    role: "spender" | "receiver",
    fee: Units,
    amountEntries: [string, string][],
    units: UnitDetail[],
    amountLineClass: string = "",
    wrapExternalSymbol: boolean = false
  ) {
    const boxClass = role === "spender" ? "spender-box" : "receiver-box";
    const roleLabel =
      role === "spender"
        ? `${getCopy("spenders")} (${getCopy("debit")})`
        : `${getCopy("receivers")} (${getCopy("credit")})`;
    return html`
      <div class="tx-party-box ${boxClass}">
        <div class="tx-party-header">
          <span>${roleLabel}</span>
          <span class="tx-party-agent">
            <contact-label .pubkey=${key} .noTooltip=${true} .hideRole=${true}></contact-label>
          </span>
        </div>
        <div class="tx-party-amounts">
          ${this._renderTxDetailAmountLines(
            amountEntries,
            units,
            role === "spender" ? fee : {},
            amountLineClass,
            role === "spender",
            wrapExternalSymbol
          )}
        </div>
        ${this._renderTxDetailTotalLine(amountEntries)}
      </div>
    `;
  }

  private _renderTradeUserCard(
    key: string,
    fee: Units,
    debitEntries: [string, string][],
    creditEntries: [string, string][],
    units: UnitDetail[],
    amountLineClass: string = ""
  ) {
    return html`
      <div class="trade-card-wrapper">
        <div class="trade-card-agent">
          <contact-label .pubkey=${key} .noTooltip=${true} .hideRole=${true}></contact-label>
        </div>
        <div class="trade-sections-row">
          <div class="trade-section spender-section">
            <div class="trade-section-label">${getCopy("sends")} (${getCopy("debit")})</div>
            <div class="tx-party-amounts">
              ${this._renderTxDetailAmountLines(debitEntries, units, fee, amountLineClass, true)}
            </div>
            ${this._renderTxDetailTotalLine(debitEntries)}
          </div>
          <div class="trade-section receiver-section">
            <div class="trade-section-label">${getCopy("receives")} (${getCopy("credit")})</div>
            <div class="tx-party-amounts">
              ${this._renderTxDetailAmountLines(creditEntries, units, {}, amountLineClass, false)}
            </div>
            ${this._renderTxDetailTotalLine(creditEntries)}
          </div>
        </div>
      </div>
    `;
  }

  private _collectNotesFromFlow(
    txData: Transaction,
    linkedRejects: Transaction[]
  ): { item: HistoricalTransaction; note: string }[] {
    let historicalTransactions = getHistoryWithCurrent(txData);
    const existingIds = new Set(historicalTransactions.map(h => h.id));

    if (
      this._fetchedProposalForHistory &&
      !historicalTransactions.some(h => h.type === "Proposal")
    ) {
      historicalTransactions = [
        transactionToHistorical(this._fetchedProposalForHistory),
        ...historicalTransactions,
      ];
      if (this._fetchedProposalForHistory.id) existingIds.add(this._fetchedProposalForHistory.id);
    }
    for (const tx of this._relatedFromStatus) {
      if (tx?.id && !existingIds.has(tx.id)) {
        historicalTransactions.push(transactionToHistorical(tx));
        existingIds.add(tx.id);
      }
    }
    mergeHistoricalFromRelatedChain(
      historicalTransactions,
      existingIds,
      (txData as Transaction & { related_transaction?: Transaction[] }).related_transaction
    );
    this._mergeLinkedRejectsForModal(linkedRejects, historicalTransactions, existingIds);

    const notes: { item: HistoricalTransaction; note: string }[] = [];
    const seenNotes = new Set<string>();
    for (const item of historicalTransactions) {
      const note = getNoteFromPayload(item.payload);
      if (note && !seenNotes.has(note)) {
        seenNotes.add(note);
        notes.push({ item, note });
      }
    }
    return notes.sort((a, b) => b.item.timestamp - a.item.timestamp);
  }

  private _renderTxDetailNoteSection(note: string | null) {
    if (!note) return null;
    return html`
      <div class="tx-note-section">
        <div class="tx-meta-label">${getCopy("transaction-note")}:</div>
        <div class="tx-note-value">"${note}"</div>
      </div>
    `;
  }

  private _renderTxDetailNotesSection(notes: { item: HistoricalTransaction; note: string }[]) {
    if (!notes.length) return null;
    if (notes.length === 1) {
      return this._renderTxDetailNoteSection(notes[0]!.note);
    }
    return html`
      <div class="tx-note-section">
        <div class="tx-meta-label">${getCopy("transaction-note")}:</div>
        <div class="tx-note-value">
          ${notes.map(n => {
            const displayName = this.getHistoryItemDisplayName(n.item);
            const showIdenticon = n.item.id != null && n.item.id !== "";
            return html`
              <div class="tx-note-entry">
                <sl-tag class="history-badge" variant="neutral" title=${displayName}>
                  ${showIdenticon
                    ? html`<span style="margin-right: 6px; display: inline-flex;">
                        <identicon-component
                          .pubkey=${n.item.id}
                          size="16"
                          avatarType="discs"
                          shape="diamond"
                        ></identicon-component>
                      </span>`
                    : nothing}
                  <span class="badge-label">${displayName}</span>
                </sl-tag>
                : "${n.note}"
              </div>
            `;
          })}
        </div>
      </div>
    `;
  }

  /**
   * Default: Type, Transaction ID, Status, Counterparty; then extras.
   * Agreement detail: Type, Transaction ID, Author, Counterparty, Status; then extras.
   */
  private _renderTxDetailMetaRow(
    txData: Transaction,
    extraItems: TemplateResult[] = [],
    options?: { agreementLeadingFields?: boolean }
  ) {
    const statusCell = html`
      <div class="tx-meta-item">
        <span class="tx-meta-label">${getCopy("status")}:</span>
        <span class="tx-meta-value">
          <span class="detail-modal-status">
            <sl-icon
              library="material"
              name=${this._terminalStatusKey === "pending" ||
              this._terminalStatusKey === "awaiting-collection"
                ? "hourglass_empty"
                : this._terminalStatusKey === "completed"
                  ? "check_circle"
                  : this._terminalStatusKey === "reclaimed"
                    ? "replay_circle_filled"
                    : this._terminalStatusKey === "cancelled"
                      ? "block"
                      : "cancel"}
              class="status-icon ${this._terminalStatusKey === "pending" ||
              this._terminalStatusKey === "awaiting-collection"
                ? "status-icon-outstanding"
                : this._terminalStatusKey === "completed"
                  ? "status-icon-completed"
                  : "status-icon-rejected"}"
            ></sl-icon>
            <span class="status-text">${getCopy(this._terminalStatusKey)}</span>
          </span>
        </span>
      </div>
    `;
    const viewerKey = connectionService.client?.myPubKey
      ? (connectionService.myPubKeyB64 ?? "")
      : undefined;
    const allParties = getAllParties(txData);
    const counterpartyPubkey = viewerKey
      ? [...allParties].find(p => p !== viewerKey)
      : txData.counterparty?.[0];
    const counterpartyCell = html`
      <div class="tx-meta-item">
        <span class="tx-meta-label">${getCopy("counterparty")}:</span>
        <span class="tx-meta-value">
          ${counterpartyPubkey
            ? html`<contact-label
                .pubkey=${counterpartyPubkey}
                .noTooltip=${true}
                .hideRole=${true}
              ></contact-label>`
            : html`<span class="null-indicator">—</span>`}
        </span>
      </div>
    `;
    const authorCell = html`
      <div class="tx-meta-item">
        <span class="tx-meta-label">${getCopy("creator")}:</span>
        <span class="tx-meta-value">
          ${txData.creator
            ? html`<contact-label
                .pubkey=${txData.creator}
                .noTooltip=${true}
                .hideRole=${true}
              ></contact-label>`
            : html`<span class="null-indicator">—</span>`}
        </span>
      </div>
    `;

    const leading =
      options?.agreementLeadingFields === true
        ? html`
            <div class="tx-meta-item">
              <span class="tx-meta-label">${getCopy("type")}:</span>
              <span class="tx-meta-value"
                >${badge(getEarliestTransaction(txData), this.tableType)}</span
              >
            </div>
            <div class="tx-meta-item">
              <span class="tx-meta-label">${getCopy("transaction-id")}:</span>
              <span class="tx-meta-value">
                <identicon-component
                  .pubkey=${txData.id}
                  size="16"
                  avatarType="discs"
                  shape="diamond"
                ></identicon-component>
                ${truncateHash(txData.id)}
              </span>
            </div>
            ${authorCell} ${counterpartyCell} ${statusCell}
          `
        : html`
            <div class="tx-meta-item">
              <span class="tx-meta-label">${getCopy("type")}:</span>
              <span class="tx-meta-value"
                >${badge(getEarliestTransaction(txData), this.tableType)}</span
              >
            </div>
            <div class="tx-meta-item">
              <span class="tx-meta-label">${getCopy("transaction-id")}:</span>
              <span class="tx-meta-value">
                <identicon-component
                  .pubkey=${txData.id}
                  size="16"
                  avatarType="discs"
                  shape="diamond"
                ></identicon-component>
                ${truncateHash(txData.id)}
              </span>
            </div>
            ${statusCell} ${counterpartyCell}
          `;

    return html` <div class="tx-meta-row">${leading} ${extraItems}</div> `;
  }

  /** Receipt whose payment source is an execution instance (not Accept). */
  private _renderReceiptExecutionInstanceMetaItem(tx: Transaction): TemplateResult | null {
    if (!isDetailsVariant(tx.details, "Receipt") || !tx.details.Receipt.source) return null;
    const source = tx.details.Receipt.source;
    if ("Accept" in source) return null;
    const hash = source.ExecutionInstance;
    if (typeof hash !== "string") return null;
    const label = getCopy("receipt-source-execution-instance");
    return html`
      <div class="tx-meta-item">
        <span class="tx-meta-label">${label || "Executed agreement instance"}:</span>
        <span class="tx-meta-value">
          <identicon-component
            .pubkey=${hash}
            size="16"
            avatarType="discs"
            shape="square"
          ></identicon-component>
          ${truncateHash(hash)}
        </span>
      </div>
    `;
  }

  private _renderDhtValidationHeaderIcon(isCreator: boolean) {
    if (!isCreator) return null;

    const receiptSets = this._validationReceipts;
    const isLoading = receiptSets == null;
    const allReceiptInfos = receiptSets?.flatMap((set: any) => set.receipts ?? []) ?? [];
    const totalValidators = allReceiptInfos.reduce(
      (sum: number, info: any) => sum + (info.validators?.length ?? 0),
      0
    );
    const count = Math.min(totalValidators, 5);
    const filled = receiptSets?.some((s: any) => s.receipts_complete) ? 5 : count;

    const hasRejected = allReceiptInfos.some((info: any) => info.validation_status === "Rejected");
    const hasAbandoned = allReceiptInfos.some(
      (info: any) => info.validation_status === "Abandoned"
    );

    const segmentColors: string[] = Array(5).fill("var(--sl-color-neutral-200)");
    for (let i = 0; i < filled; i++) segmentColors[i] = "var(--sl-color-primary-600)";
    if (hasRejected && filled > 0) {
      segmentColors[filled - 1] = "var(--sl-color-danger-600)";
    }
    if (hasAbandoned) {
      const idx = filled - (hasRejected ? 2 : 1);
      if (idx >= 0) segmentColors[idx] = "var(--sl-color-warning-600)";
    }

    const center = `${MESH_CENTER.x}px ${MESH_CENTER.y}px`;
    // Each segment is centred on one of the mesh's five outer nodes, so a receipt colours
    // one node and its spoke.
    const fill = isLoading
      ? svg`
          <circle cx=${MESH_CENTER.x} cy=${MESH_CENTER.y} r=${MESH_REACH}
            fill="var(--sl-color-neutral-200)" />
          <path d=${meshWedge(-90, 0)} fill="var(--sl-color-primary-600)" />
        `
      : segmentColors.map(
          (color, i) => svg`<path class="dht-segment"
            style="transform-origin: ${center}; animation-delay: ${i * 0.08}s"
            d=${meshWedge(-126 + i * 72, -54 + i * 72)}
            fill=${color} />`
        );
    const indicator = html`
      <div class="dht-mesh ${isLoading ? "dht-spin" : ""}" style="transform-origin: ${center}">
        <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
          <clipPath id="dht-mesh-clip">
            <path transform="translate(0 28) scale(${MESH_SCALE})" d=${MESH_PATH} />
          </clipPath>
          <g clip-path="url(#dht-mesh-clip)">${fill}</g>
        </svg>
      </div>
    `;

    return html`
      <sl-tooltip
        slot="header-actions"
        @sl-hide=${(e: any) => {
          e.stopPropagation();
        }}
        content=${getCopy("validation-receipts-tooltip")}
        hoist
      >
        <div class="dht-status-block">
          <div class="dht-status-labels">
            <span class="dht-status-title">${getCopy("status")}</span>
            <span class="dht-status-subtitle">${getCopy("validation-receipts-number")}</span>
          </div>
          ${indicator}
        </div>
      </sl-tooltip>
    `;
  }

  override render() {
    const globalUnitsResult = this._isConnected
      ? connectionService.unytStore?.globalUnits.get()
      : undefined;
    const units =
      globalUnitsResult?.status === "completed" ? (globalUnitsResult.value as UnitDetail[]) : [];

    const txData = this.transaction;
    if (!txData) {
      return html`
        <sl-dialog
          class=${this.fromWatchList ? "has-unwatch" : ""}
          ?open=${this.isOpen}
          @sl-show=${this._handleDialogOpen}
          @sl-hide=${this._handleDialogClose}
          label=${getCopy("interaction-details")}
        >
          <div class="transaction-content">
            <p>${getCopy("no-interaction-data")}</p>
          </div>
          <div slot="footer" class="dialog-footer">
            <div class="dialog-footer-left"></div>
            <div class="dialog-footer-right">
              <sl-button variant="default" @click=${this._hideDialog}
                >${getCopy("close")}</sl-button
              >
            </div>
          </div>
        </sl-dialog>
      `;
    }

    // Check if this is a TransferInRequest (no tx_type property)
    if (!("tx_type" in txData)) {
      const transferInRequest = txData as unknown as TransferInRequest;
      return html`
        <sl-dialog
          class=${this.fromWatchList ? "has-unwatch" : ""}
          ?open=${this.isOpen}
          @sl-show=${this._handleDialogOpen}
          @sl-hide=${this._handleDialogClose}
          label=${getCopy("transfer-in-request")}
        >
          <transfer-in-request-view
            .request=${transferInRequest}
            .units=${units}
            @transfer-out=${(e: CustomEvent) =>
              this.dispatchEvent(
                new CustomEvent("transfer-out", { detail: e.detail, bubbles: true, composed: true })
              )}
            @dismiss=${(e: CustomEvent) =>
              this.dispatchEvent(
                new CustomEvent("dismiss", { detail: e.detail, bubbles: true, composed: true })
              )}
          ></transfer-in-request-view>
          <div slot="footer" class="dialog-footer">
            <div class="dialog-footer-left">${this._renderUnwatchButton(transferInRequest)}</div>
            <div class="dialog-footer-right">
              <sl-button variant="default" @click=${this._hideDialog}
                >${getCopy("close")}</sl-button
              >
            </div>
          </div>
        </sl-dialog>
      `;
    }

    const linkedRejects = this._computeLinkedRejects(txData);
    const interactionType = getInteractionType(txData);
    const myPubKeyB64 = connectionService.client?.myPubKey
      ? (connectionService.myPubKeyB64 ?? "")
      : undefined;
    // For received Payment Request at Accept/Receipt, use the agreement (Commitment) stage as reference for status and time. Recipient = spender (debit).
    const titleInteraction =
      myPubKeyB64 &&
      isRequestTransaction(txData) &&
      isCreditOrDebit(txData, myPubKeyB64) === "debit" &&
      (txData.tx_type === "Accept" || txData.tx_type === "Receipt")
        ? (getReferenceTransactionForReceivedPaymentRequest(txData) ?? txData)
        : txData;

    return html`
      <sl-dialog
        class=${this.fromWatchList ? "has-unwatch" : ""}
        ?open=${this.isOpen}
        @sl-show=${this._handleDialogOpen}
        @sl-hide=${this._handleDialogClose}
        @sl-request-close=${this.standalone ? (e: CustomEvent) => e.preventDefault() : undefined}
      >
        ${isWeaveContext()
          ? html`
              <sl-icon-button
                slot="header-actions"
                library="unyt"
                name="add-to-pocket"
                @click=${async (_e: Event) => {
                  try {
                    const attachment: WAL = await generateWAL(this.transaction!.id, {
                      assetType: "transaction",
                      title: this.transaction
                        ? extractBadgeText(this.transaction)?.label
                        : "Transaction",
                    });
                    connectionService.weaveClient?.assets.assetToPocket(attachment);
                  } catch (err) {
                    console.error("Failed to add transaction to pocket:", err);
                  }
                }}
              ></sl-icon-button>
            `
          : ""}
        ${this._renderDhtValidationHeaderIcon(txData.creator === myPubKeyB64)}

        <div slot="label">
          <interaction-title-pretty
            .interaction=${titleInteraction}
            .showcasedAmount=${null}
            .showcasedUnitSymbol=${null}
          ></interaction-title-pretty>
        </div>
        <div class="transaction-content">
          ${this._couponAwaitsUser ? this._renderClaimInfoBlock() : nothing}
          ${this.renderTransactionFlowSection(txData, linkedRejects)}
          <div class="transaction-outer">
            ${(() => {
              const isParked = isDetailsVariant(txData.details, "Parked");
              const isParkedSpend = isDetailsVariant(txData.details, "ParkedSpend");
              const isRAVE = isDetailsVariant(txData.details, "RAVE");
              const isGroupedParked = isDetailsVariant(txData.details, "GroupedParked");
              const isAgreementDetail = isParked || isParkedSpend || isRAVE || isGroupedParked;
              const agreementSourceTx = isAgreementDetail
                ? txData
                : findAgreementTransactionInFlow(txData);

              if (isAgreementDetail || agreementSourceTx) {
                const myKey = connectionService.client?.myPubKey
                  ? (connectionService.myPubKeyB64 ?? "")
                  : "";
                const allNotes = this._collectNotesFromFlow(txData, linkedRejects);

                const srcTx = agreementSourceTx!;

                const rawAgreementTitle = getSmartAgreementTitle(srcTx);
                const lanesResult = connectionService.unytStore?.lanes.get();
                const lanesForTitle =
                  lanesResult?.status === "completed" ? (lanesResult.value as any[]) : undefined;
                const laneDefs = getLaneDefsFromTransaction(srcTx);
                const agreementTitle = rawAgreementTitle
                  ? formatAgreementDisplayTitle(rawAgreementTitle, lanesForTitle, laneDefs)
                  : null;
                const agreementId = getAgreementIdFromTransaction(srcTx);
                const executor = getExecutorFromTransaction(srcTx);
                const ctRole = isDetailsVariant(srcTx.details, "Parked")
                  ? srcTx.details.Parked.ct_role_id
                  : isDetailsVariant(srcTx.details, "ParkedSpend")
                    ? srcTx.details.ParkedSpend.ct_role_id
                    : null;

                const metaExtraItems: TemplateResult[] = [];
                if (executor) {
                  const fixedItems = 5;
                  const totalBeforeExecutor = fixedItems + metaExtraItems.length;
                  const needsSpacer = totalBeforeExecutor % 2 === 0;
                  if (needsSpacer) {
                    metaExtraItems.push(html`<div class="tx-meta-item tx-meta-spacer"></div>`);
                  }
                  metaExtraItems.push(html`
                    <div class="tx-meta-item">
                      <span class="tx-meta-label">${getCopy("executor")}:</span>
                      <span class="tx-meta-value">
                        <contact-label
                          .pubkey=${executor}
                          .noTooltip=${true}
                          .hideRole=${true}
                          size=${16}
                        ></contact-label>
                      </span>
                    </div>
                  `);
                }
                metaExtraItems.push(html`
                  <div class="tx-meta-item">
                    <span class="tx-meta-label">${getCopy("time")}:</span>
                    <span class="tx-meta-value">${renderDate(txData.timestamp)}</span>
                  </div>
                `);
                if (agreementTitle) {
                  metaExtraItems.push(html`
                    <div class="tx-meta-item">
                      <span class="tx-meta-label">${getCopy("agreement-title")}:</span>
                      <span class="tx-meta-value">${agreementTitle}</span>
                    </div>
                  `);
                }
                if (laneDefs?.length) {
                  for (const lane of laneDefs) {
                    metaExtraItems.push(html`
                      <div class="tx-meta-item">
                        <span class="tx-meta-label">${getCopy("lane-definition")}:</span>
                        <span class="tx-meta-value">
                          <identicon-component
                            .pubkey=${lane}
                            size="16"
                            avatarType="discs"
                            shape="square"
                          ></identicon-component>
                          ${truncateHash(lane)}
                        </span>
                      </div>
                    `);
                  }
                }
                if (agreementId) {
                  metaExtraItems.push(html`
                    <div class="tx-meta-item">
                      <span class="tx-meta-label">${getCopy("agreement-id")}:</span>
                      <span class="tx-meta-value">
                        <identicon-component
                          .pubkey=${agreementId}
                          size="16"
                          avatarType="discs"
                          shape="square"
                        ></identicon-component>
                        ${truncateHash(agreementId)}
                      </span>
                    </div>
                  `);
                }
                if (ctRole) {
                  metaExtraItems.push(html`
                    <div class="tx-meta-item">
                      <span class="tx-meta-label">${getCopy("role")}:</span>
                      <span class="tx-meta-value">
                        ${ctRole
                          .replace(/_/g, " ")
                          .replace(/\b\w/g, (char: string) => char.toUpperCase())}
                      </span>
                    </div>
                  `);
                }
                const executionInstanceMeta = this._renderReceiptExecutionInstanceMetaItem(txData);
                if (executionInstanceMeta) {
                  metaExtraItems.push(executionInstanceMeta);
                }

                return html`
                  <div class="tx-detail-layout">
                    ${isParkedSpend || isRAVE || isDetailsVariant(txData.details, "Receipt")
                      ? this._renderAgreementPartyBoxes(txData, myKey, units)
                      : ""}
                    ${this._renderTxDetailMetaRow(txData, metaExtraItems, {
                      agreementLeadingFields: true,
                    })}
                    ${this._renderTxDetailNotesSection(allNotes)}
                    ${this.renderInitiatingTransactionSection(txData, linkedRejects)}
                    ${this._couponAwaitsUser ? nothing : this._renderClaimInfoBlock()}
                    ${this.renderStateSpecificView(txData)}
                  </div>
                `;
              } else {
                // For transaction types: vertically stacked detail layout
                const myKey = connectionService.client?.myPubKey
                  ? (connectionService.myPubKeyB64 ?? "")
                  : "";
                const { spenders, receivers } = getSpendersAndReceivers(txData);
                const allNotes = this._collectNotesFromFlow(txData, linkedRejects);
                const { debit: debitEntries, credit: creditEntries } =
                  getAmountEntriesByRole(txData);
                const isRejected = txData.tx_type === "Reject";
                const isReclaimed = txData.tx_type === "Reclaim";
                const amountLineClass = isRejected
                  ? "rejected-amount"
                  : isReclaimed
                    ? "reclaimed-amount"
                    : "";

                const isTxTrade = getInteractionCategory(txData) === "trade";
                return html`
                  <div class="tx-detail-layout">
                    ${isTxTrade
                      ? html`
                          <div class="tx-parties-row">
                            ${txData.creator === myKey
                              ? this._renderTradeUserCard(
                                  txData.creator,
                                  txData.fee,
                                  debitEntries,
                                  creditEntries,
                                  units,
                                  amountLineClass
                                )
                              : txData.counterparty?.[0] === myKey
                                ? this._renderTradeUserCard(
                                    txData.counterparty[0],
                                    // The entry is its creator's, and so is its fee.
                                    {},
                                    creditEntries.map(
                                      ([k, v]) =>
                                        [k, String(-Math.abs(parseFloat(v)))] as [string, string]
                                    ),
                                    debitEntries.map(
                                      ([k, v]) =>
                                        [k, String(Math.abs(parseFloat(v)))] as [string, string]
                                    ),
                                    units,
                                    amountLineClass
                                  )
                                : ""}
                          </div>
                        `
                      : html`
                          <div class="tx-parties-row">
                            ${spenders
                              .filter((key: string) => key === myKey)
                              .map((key: string) =>
                                this._renderTxDetailPartyBox(
                                  key,
                                  "spender",
                                  txData.fee,
                                  debitEntries,
                                  units,
                                  amountLineClass
                                )
                              )}
                            ${receivers
                              .filter((key: string) => key === myKey)
                              .map((key: string) =>
                                this._renderTxDetailPartyBox(
                                  key,
                                  "receiver",
                                  txData.fee,
                                  creditEntries,
                                  units,
                                  amountLineClass
                                )
                              )}
                          </div>
                        `}
                    ${(() => {
                      const nonAgreementMetaExtras: TemplateResult[] = [];
                      const ei = this._renderReceiptExecutionInstanceMetaItem(txData);
                      if (ei) nonAgreementMetaExtras.push(ei);
                      return this._renderTxDetailMetaRow(txData, nonAgreementMetaExtras);
                    })()}
                    ${this._renderTxDetailNotesSection(allNotes)}
                  </div>
                `;
              }
            })()}
          </div>
          ${getInteractionType(txData) !== "agreement" && !findAgreementTransactionInFlow(txData)
            ? this.renderHistorySection(txData, linkedRejects)
            : ""}
        </div>
        ${this.renderFooterActions(txData)}
      </sl-dialog>
    `;
  }
}
