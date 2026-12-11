import { AppClient, encodeHashToBase64 } from "@holochain/client";
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/dropdown/dropdown.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/menu-item/menu-item.js";
import "@shoelace-style/shoelace/dist/components/menu/menu.js";
import "@shoelace-style/shoelace/dist/components/spinner/spinner.js";
import "@shoelace-style/shoelace/dist/components/tag/tag.js";
import "@shoelace-style/shoelace/dist/components/tooltip/tooltip.js";
import { css, html, nothing } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import page from "page";
import { connectionService } from "../../services/client/connection-service";
import {
  deepLinkService,
  type LinkHost,
  type LinkOpening,
  type OpenLink,
} from "../../services/deep-link-service";
import type { AgreementPrefill } from "../../services/deep-link-agreement";
import { isAlreadyHandled } from "../../services/dht-retry";
import { migrationModeService } from "../../services/migration-mode-service";
import { LiveLitElement, type UnytStore } from "../../services/client/signal-store/store";
import { transactionService } from "../../services/components/transaction-service";
import { agentSettingsDB } from "../../services/db/agent-settings-db";
import {
  transferInRequestsDB,
  type TransferInRequest,
} from "../../services/db/transfer-in-requests-db";
import { customStyles } from "../../styles/custom-css";
import { sharedStyles } from "../../styles/global-css";
import { UnitDetail } from "../../types/lane";
import { Transaction } from "../../types/transactions";
import { IS_RIDESHARE_RELEASE } from "../../utils/conts";
import { agreementsMenu } from "../../utils/agreements-menu";
import {
  extractErrorMessage,
  isTimeoutError,
  truncateHash,
  unitByIndex,
} from "../../utils/formatters";
import { fireAndForget } from "../../utils/fire-and-forget";
import "../contacts/contact-label";
import { CodeTemplate } from "../dev/code-template";
import "../identicon/identicon-component";
import "./modals/act-on-agreement";
import "./modals/action-choice";
import "./modals/agreement-actions";
import "./modals/propose-transfer";
import type { TradePrefill } from "./modals/propose-transfer";
import "./modals/select-structured-transaction";
import "./modals/structured-transaction";
import "./modals/transaction-confirmation";
import "./modals/transaction-view";
import "./modals/transfer-credits";
import type { PayRequestPrefill } from "./modals/transfer-credits";
import "./modals/transfer-in";
import "./modals/transfer-out";
import "./modals/swap-hot-to-hf";
import "./shared/dot-grid";

import { fillCopy, getCopy } from "../../copy/copy";
import { registerForLocaleRefresh } from "../../copy/locale-refresh";
import { agreementService } from "../../services/components/agreement/agreement-service";
import { AgreementRequiredAction, TransactionType } from "../../types/transactions";
import { determineRole, TableType } from "../../utils/general";
import {
  getAgreementIdFromTransaction,
  getInteractionCategory,
  getInteractionType,
  getNoteFromTransaction,
  getSmartAgreementTitle,
  formatAgreementDisplayTitle,
  getLaneDefsFromTransaction,
  getEarliestTransaction,
  getSpendersAndReceivers,
  isCreditOrDebit,
  isDetailsVariant,
  agreementFundsVisibleForViewerInFlow,
  transactionForHistoryParentAmount,
  historyParentAmountStrikethroughClass,
  isTransferInteraction,
  getPossibleActionsForTransaction,
} from "../../utils/transaction-helpers";
import { ActOnData } from "./modals/act-on-agreement";
import { ResponsiveController } from "../../utils/responsive-controller";
import { ReserveSwapController } from "./shared/reserve-swap";
import {
  adjustSmartEllipsis,
  formatAmount,
  formatBalance,
  formatTransferInRequestAmount,
  renderDate,
  renderInteractionTypeStageDirection,
  renderParties,
  renderSkeletonRows,
} from "./shared/shared-render";
import { transactionStyles } from "./shared/transaction-table-css";
import "./shared/history-table-v2";
import type { HistoryTableV2 } from "./shared/history-table-v2";
import "./shared/watch-table-v2";
import type { WatchTableV2, ClaimableWatchItem } from "./shared/watch-table-v2";
import { UiMode, showDeveloperFeatures } from "../../services/ui-mode";

if (IS_RIDESHARE_RELEASE()) {
  fireAndForget(import("../rideshare/rideshare-modal"), "load the rideshare modal");
}

@customElement("transactions-view")
export class TransactionsView extends LiveLitElement implements LinkHost {
  private _responsive = new ResponsiveController(this);
  private _reserveSwap = new ReserveSwapController(this);
  @property({ type: Number }) uiMode: UiMode = UiMode.Basic;
  @state() private _hasConnected: boolean = false;
  @state() private _showTransactionDialog: boolean = false;
  @state() private _showTransactionConfirmation: boolean = false;
  @state() private _currentInteraction: Transaction | null = null;
  @state() private _currentTableType: TableType = TableType.Action;
  @state() private _fromWatchList: boolean = false;
  @state() private _currentAction: "accept" | "reject" | "execute" | null = null;
  @state() private _currentCodeTemplate: CodeTemplate | null = null;
  @state() private _transactionRole: "spender" | "receiver" = "spender";
  @state() private _showTransferCredits: boolean = false;
  @state() private _transferCreditsMode: "pay" | "request" = "pay";
  @state() private _showActOnAgreement: boolean = false;
  @state() private _showProposeTransfer: boolean = false;
  @state() private _showRideshareModal: boolean = false;
  @state() private _showSwapModal: boolean = false;
  @state() private _currentActOn: ActOnData | null = null;
  @state() private _payRequestPrefill: PayRequestPrefill | null = null;
  @state() private _tradePrefill: TradePrefill | null = null;
  @state() private _agreementPrefill: AgreementPrefill | null = null;
  @state() private _linkTransaction: Transaction | null = null;
  @state() private _continueToAcceptAll: boolean = false;
  @state() private _showAllActionItems: boolean = false;
  @state() private _showActionable: boolean = true;
  @state() private _showStructuredDialog: boolean = false;
  @state() private _showSelectStructuredDialog: boolean = false;
  @state() private _showAgreementActions: boolean = false;
  @state() private _agreementMode: "send" | "collect" | "execute" | null = null;
  @state() private _showTransferOutModal: boolean = false;
  @state() private _showTransferInModal: boolean = false;
  @state() private _toastMessage: [string, string] | null = null;
  @state() private _toastMessageVariant: "error" | "success" | "warning" = "error";
  @state() private _transactionToast: string | null = null;
  @state() private _showToast: false | string = false;
  @state() private _toastVariant: "success" | "danger" = "success";
  private _toastTimeout: ReturnType<typeof setTimeout> | null = null;
  @state() private _transactionsRefresh: boolean = false;
  @state() private _actionSpinActive: boolean = false;
  private _actionShouldSpin = false;
  private _onActionSpinIter = () => {
    if (!this._actionShouldSpin) this._actionSpinActive = false;
  };
  @state() private _showCompletedV2: boolean = true;
  @state() private _historyV2Refresh: boolean = false;
  @state() private _historyV2SpinActive: boolean = false;
  private _historyV2ShouldSpin = false;
  private _onHistoryV2SpinIter = () => {
    if (!this._historyV2ShouldSpin) this._historyV2SpinActive = false;
  };
  @state() private _showWatchedV2: boolean = true;
  @state() private _watchV2Refresh: boolean = false;
  @state() private _watchV2SpinActive: boolean = false;
  private _watchV2ShouldSpin = false;
  private _onWatchV2SpinIter = () => {
    if (!this._watchV2ShouldSpin) this._watchV2SpinActive = false;
  };
  @state() private _prepopulatedTransferOutData: {
    laneId?: string;
    unitIndex?: number;
    amount?: string;
    withdrawToAddress?: string;
    withdrawContractAddress?: string;
  } | null = null;
  @state() private _currentTransferInRequestId: string | null = null;
  @state() private _processingId: string | null = null;
  @state() private _timeoutPollingId: string | null = null;
  @state() private _deletingId: string | null = null;
  @state() private _unsubLocale: (() => void) | null = null;
  @state() private _autoCompleteEnabled: boolean = true;

  // NB: Lit detects @state() changes by reference equality.
  //  In-place `.add()`/`.delete()` on a Set does NOT trigger a re-render.
  //  Every mutation site MUST call `this.requestUpdate()` (directly or via a finally block).
  @state() private _autoProcessing: Set<string> = new Set();
  @state() private _autoProcessingFailed: Set<string> = new Set();
  @state() private _minLoadElapsed: boolean = false;
  private _minLoadElapsedTimer: ReturnType<typeof setTimeout> | null = null;
  @query("#actionable-gliding-container") private _actionableGlidingContainer!: HTMLElement;
  @query("#actionable-content") private _actionableContent!: HTMLElement;
  @query("history-table-v2") private _historyTableV2!: HistoryTableV2;
  @query("watch-table-v2") private _watchTableV2!: WatchTableV2;

  private _unsubV2Refresh: (() => void) | null = null;
  private _unsubWatchV2Refresh: (() => void) | null = null;
  private _resizeObserver: ResizeObserver | null = null;
  private _partiesColResizeObserver: ResizeObserver | null = null;
  private _partiesColObserved: Element | null = null;
  @state() private _partiesColWidth: number | null = null;
  private _scrollContainer: HTMLElement | null = null;
  private _boundScrollHandler: (() => void) | null = null;
  private _watchThresholdHandler: (() => void) | null = null;

  // Helper getters to access connectionService properties
  get client(): AppClient {
    return connectionService.client!;
  }

  get unytStore(): UnytStore {
    return connectionService.unytStore!;
  }

  constructor() {
    super();
  }

  static override styles = [
    sharedStyles,
    transactionStyles,
    customStyles,
    css`
      .coupon-expired-open {
        display: inline-flex;
        padding: 0;
        margin: 0;
        border: 0;
        background: none;
        cursor: pointer;
        border-radius: var(--sl-border-radius-medium);
      }
      .coupon-expired-open:focus-visible {
        outline: var(--sl-focus-ring);
        outline-offset: var(--sl-focus-ring-offset);
      }
    `,
  ];

  protected getTitle(): string {
    return "Action Items";
  }

  protected renderHeaderActions() {
    return html`
      ${this._renderSwapButton()}
      <!-- Desktop actions -->
      <div class="actions">
        ${agreementsMenu(this.uiMode) === "shown"
          ? html`
              <sl-dropdown hoist class="agreements-dropdown" @sl-show=${this._syncDropdownWidth}>
                <sl-button slot="trigger" variant="secondary" caret>
                  <sl-icon slot="prefix" library="material" name="action_key"></sl-icon>
                  ${getCopy("agreements")}
                  <sl-icon slot="suffix" library="material" name="action_key"></sl-icon>
                </sl-button>
                <sl-menu>
                  <sl-menu-item @click=${() => this._handleSelectAgreementActions("execute")}>
                    ${getCopy("execute-short")}
                  </sl-menu-item>
                  <sl-menu-item @click=${() => this._handleSelectAgreementActions("send")}>
                    ${getCopy("send-to-short")}
                  </sl-menu-item>
                  <sl-menu-item @click=${() => this._handleSelectAgreementActions("collect")}>
                    ${getCopy("collect-from-short")}
                  </sl-menu-item>
                  ${showDeveloperFeatures(this.uiMode)
                    ? html`
                        <sl-menu-item @click=${() => page("/dev")}>
                          ${getCopy("create-short")}
                        </sl-menu-item>
                      `
                    : html``}
                </sl-menu>
              </sl-dropdown>
            `
          : html``}
        ${IS_RIDESHARE_RELEASE()
          ? html`
              <sl-button variant="secondary" @click=${this._handleRideshare}>
                <sl-icon slot="prefix" library="material" name="local_taxi"></sl-icon>
                Rideshare
              </sl-button>
            `
          : html``}
        <sl-dropdown hoist class="bridges-dropdown" @sl-show=${this._syncDropdownWidth}>
          <sl-button slot="trigger" variant="success" caret>
            <sl-icon slot="prefix" library="material" name="looks"></sl-icon>
            ${getCopy("bridges")}
          </sl-button>
          <sl-menu>
            <sl-menu-item @click=${this._handleTransferOut}>
              <sl-icon slot="prefix" library="material" name="box-arrow-up-right"></sl-icon>
              ${getCopy("transfer-out")}
            </sl-menu-item>
            <sl-menu-item @click=${this._handleTransferIn}>
              <sl-icon slot="prefix" library="material" name="box-arrow-in-down-left"></sl-icon>
              ${getCopy("transfer-in")}
            </sl-menu-item>
          </sl-menu>
        </sl-dropdown>
        <sl-dropdown hoist class="transaction-dropdown" @sl-show=${this._syncDropdownWidth}>
          <sl-button slot="trigger" variant="primary" caret>
            <sl-icon slot="prefix" library="material" name="toll"></sl-icon>
            ${getCopy("transactions")}
          </sl-button>
          <sl-menu>
            <sl-menu-item @click=${this._handlePay}>
              <sl-icon slot="prefix" library="material" name="box-arrow-right"></sl-icon>
              ${getCopy("pay")}
            </sl-menu-item>
            <sl-menu-item @click=${this._handleRequest}>
              <sl-icon slot="prefix" library="material" name="box-arrow-in-left"></sl-icon>
              ${getCopy("request")}
            </sl-menu-item>
            <sl-menu-item @click=${this._handleTrade}>
              <sl-icon slot="prefix" library="material" name="arrow-left-right"></sl-icon>
              ${getCopy("trade")}
            </sl-menu-item>
          </sl-menu>
        </sl-dropdown>
      </div>
      <!-- Mobile dropdown -->
      <div class="mobile-actions">
        ${agreementsMenu(this.uiMode) === "shown"
          ? html`
              <sl-tooltip hoist content=${getCopy("agreements")} placement="top">
                <sl-dropdown hoist class="agreements-dropdown">
                  <sl-button slot="trigger" variant="secondary" caret>
                    <sl-icon library="material" name="action_key"></sl-icon>
                    <sl-icon slot="suffix" library="material" name="action_key"></sl-icon>
                    <span class="visually-hidden">${getCopy("agreements")}</span>
                  </sl-button>
                  <sl-menu>
                    <sl-menu-item @click=${() => this._handleSelectAgreementActions("execute")}>
                      ${getCopy("execute-short")}
                    </sl-menu-item>
                    <sl-menu-item @click=${() => this._handleSelectAgreementActions("send")}>
                      ${getCopy("send-to-short")}
                    </sl-menu-item>
                    <sl-menu-item @click=${() => this._handleSelectAgreementActions("collect")}>
                      ${getCopy("collect-from-short")}
                    </sl-menu-item>
                    ${showDeveloperFeatures(this.uiMode)
                      ? html`
                          <sl-menu-item @click=${() => page("/dev")}>
                            ${getCopy("create-short")}
                          </sl-menu-item>
                        `
                      : html``}
                  </sl-menu>
                </sl-dropdown>
              </sl-tooltip>
            `
          : ""}
        <sl-tooltip hoist content=${getCopy("bridges")} placement="top">
          <sl-dropdown hoist class="bridges-dropdown">
            <sl-button slot="trigger" variant="success" caret>
              <sl-icon slot="prefix" library="material" name="looks"></sl-icon>
              <span class="action-word">${getCopy("transfer")}</span>
            </sl-button>
            <sl-menu>
              <sl-menu-item @click=${this._handleTransferOut}>
                <sl-icon slot="prefix" library="material" name="box-arrow-up-right"></sl-icon>
                ${getCopy("transfer-out")}
              </sl-menu-item>
              <sl-menu-item @click=${this._handleTransferIn}>
                <sl-icon slot="prefix" library="material" name="box-arrow-in-down-left"></sl-icon>
                ${getCopy("transfer-in")}
              </sl-menu-item>
            </sl-menu>
          </sl-dropdown>
        </sl-tooltip>
        <sl-tooltip hoist content=${getCopy("transactions")} placement="top">
          <sl-dropdown hoist class="transaction-dropdown">
            <sl-button slot="trigger" variant="primary" caret>
              <sl-icon slot="prefix" library="material" name="toll"></sl-icon>
              <span class="action-word">${getCopy("pay")}</span>
            </sl-button>
            <sl-menu>
              ${IS_RIDESHARE_RELEASE()
                ? html`
                    <sl-menu-item @click=${this._handleRideshare}>
                      <sl-icon slot="prefix" library="material" name="local_taxi"></sl-icon>
                      Rideshare
                    </sl-menu-item>
                  `
                : html``}
              <sl-menu-item @click=${this._handlePay}>
                <sl-icon slot="prefix" library="material" name="box-arrow-right"></sl-icon>
                ${getCopy("pay")}
              </sl-menu-item>
              <sl-menu-item @click=${this._handleRequest}>
                <sl-icon slot="prefix" library="material" name="box-arrow-in-left"></sl-icon>
                ${getCopy("request")}
              </sl-menu-item>
              <sl-menu-item @click=${this._handleTrade}>
                <sl-icon slot="prefix" library="material" name="arrow-left-right"></sl-icon>
                ${getCopy("trade")}
              </sl-menu-item>
            </sl-menu>
          </sl-dropdown>
        </sl-tooltip>
      </div>
    `;
  }

  private _historyRefreshOnce = false;
  async firstRefreshHistory() {
    const historyResult = this.unytStore.history.get();
    if (historyResult?.status !== "completed" && !this._historyRefreshOnce) {
      this._historyRefreshOnce = true;
      try {
        await this.unytStore.history.refresh({ per_page: 10 });
      } catch (e) {
        console.warn("History refresh failed:", e);
      } finally {
        this._historyRefreshOnce = false;
      }
    }
  }

  override render() {
    if (!this._hasConnected || !connectionService.unytStore) return html``;

    const transactionsResult = this.unytStore.transactions.get();
    const globalUnitsResult = this.unytStore.globalUnits.get();
    const withdrawalRequestsResult = this.unytStore.transferInRequests.get() || {
      status: "pending",
    };

    // Compute spin conditions (read signals so SignalWatcher tracks them)
    this._actionShouldSpin =
      transactionsResult.status === "pending" || this._transactionsRefresh === true;

    const allTransactions: Transaction[] =
      transactionsResult.status === "completed" ? (transactionsResult.value as Transaction[]) : [];
    const completeTransactions = allTransactions.filter(tx => tx.completeness === "Complete");
    const hasPendingValidation = allTransactions.length > completeTransactions.length;
    // TODO: Uncomment `hasPendingValidation` below whenever we have a way to handle pending validation.
    // Currently the action table will complete the call and show a null state prior filling with the action items.
    const actionableListLoading = transactionsResult.status === "pending" || !this._minLoadElapsed; // || hasPendingValidation; //  << TODO
    // A failed fetch (status "error") is neither loading nor a genuine empty —
    // show a reconnecting notice instead of the false "nothing needs attention".
    const actionsLoadError = transactionsResult.status === "error";

    // Get transfer-in requests (keep as TransferInRequest, don't convert to transactions)
    const transferInRequests: TransferInRequest[] =
      withdrawalRequestsResult.status === "completed"
        ? (withdrawalRequestsResult.value as TransferInRequest[]).filter(
            (wr: TransferInRequest) =>
              wr &&
              wr.id &&
              wr.mirroring_agent_address &&
              wr.amount &&
              wr.contract_address &&
              wr.status === "pending"
          )
        : [];

    // Define union type for actionable items
    type ActionableItem = Transaction | TransferInRequest | ClaimableWatchItem;

    const isClaimableItem = (item: ActionableItem): item is ClaimableWatchItem =>
      typeof item === "object" && "couponUrl" in item && "transaction" in item;

    // Claimable items from watched list (unclaimed coupons promoted to top of action table)
    const claimableItems: ClaimableWatchItem[] = this._watchTableV2?.claimableItems ?? [];
    const claimableTxIds = new Set<string>();
    for (const ci of claimableItems) {
      claimableTxIds.add(ci.transaction.id);
      for (const htx of ci.transaction.history ?? []) {
        claimableTxIds.add(htx.id);
      }
    }
    const myPubKeyB64 = connectionService.client?.myPubKey
      ? (connectionService.myPubKeyB64 ?? "")
      : undefined;
    const filteredTransactions = completeTransactions
      .filter(tx => !claimableTxIds.has(tx.id))
      .filter(
        tx => getPossibleActionsForTransaction(tx, myPubKeyB64, determineRole(tx)).length > 0
      );

    // Combine: claimables first, then transactions (minus dupes), then transfer-in requests
    const allActionableItems: ActionableItem[] = [
      ...claimableItems,
      ...filteredTransactions,
      ...transferInRequests,
    ];

    const ACTION_MAX_ROWS = 10;
    const visibleActionableItems =
      allActionableItems.length <= ACTION_MAX_ROWS
        ? allActionableItems
        : this._showAllActionItems
          ? allActionableItems
          : allActionableItems.slice(0, ACTION_MAX_ROWS);
    const units =
      globalUnitsResult.status === "completed"
        ? (globalUnitsResult.value as Record<number, UnitDetail>)
        : {};
    const historyViewerPubKeyB64 = connectionService.client?.myPubKey
      ? (connectionService.myPubKeyB64 ?? "")
      : "";

    // Auto-process eligible transactions — handle one at a time
    // to prevent recursive refresh loops
    if (
      this._autoCompleteEnabled &&
      transactionsResult.status === "completed" &&
      this._autoProcessing.size === 0
    ) {
      const autoMyPubKey = connectionService.client?.myPubKey
        ? (connectionService.myPubKeyB64 ?? "")
        : null;
      for (const tx of completeTransactions) {
        // Only auto-process completely loaded transactions
        if (tx.completeness === "Incomplete" || tx.completeness === "Unverified") {
          continue;
        }
        const isAccept = isDetailsVariant(tx.details, "Accept");
        const isReject = isDetailsVariant(tx.details, "Reject");

        // For Accept transactions, only the receiver (Incoming) should auto-receipt.
        // The debtor (Outgoing) has no action — remove the stale item instead.
        if (isAccept && autoMyPubKey) {
          const creditOrDebit = isCreditOrDebit(tx, autoMyPubKey);
          if (creditOrDebit !== "credit" && getInteractionCategory(tx) !== "trade") {
            this.unytStore.refreshAfterAction({
              removeTransactionId: tx.id,
              includeTransactions: true,
            });
            continue;
          }
        }

        if (
          (isAccept || isReject) &&
          !this._autoProcessing.has(tx.id) &&
          !this._autoProcessingFailed.has(tx.id)
        ) {
          this.autoProcessTransaction(tx);
          break; // Process only one per render cycle
        }
      }
    }

    // this.focusTransaction();

    // Helper functions for rendering transaction data
    // this function will represent the amount based on the agent that is viewing the transaction
    // so + if it positively affects it balance else - if it negatively affects it balance

    const getNote = (tx: Transaction) => {
      const note = getNoteFromTransaction(tx);
      if (note) return note;

      const title = getSmartAgreementTitle(tx);
      if (!title) return "";
      const lanesResult = connectionService.unytStore?.lanes.get();
      const lanes = lanesResult?.status === "completed" ? (lanesResult.value as any[]) : undefined;
      return formatAgreementDisplayTitle(title, lanes, getLaneDefsFromTransaction(tx));
    };

    // Render a row for a transfer-in request
    const renderTransferInRequestRow = (wr: TransferInRequest) => {
      return html`
        <tr
          class="viewable-transaction transfer-in-request"
          @click=${() => {
            this._showTransactionDialog = true;
            this._currentInteraction = wr as any;
          }}
        >
          <td class="basic-transaction-info">
            <div class="identicon-outer">
              <identicon-component
                pubkey=${wr.id}
                size="20"
                avatarType="discs"
                .shape=${"diamond"}
              ></identicon-component>
            </div>
            <sl-tag class="badge" variant="neutral" title=${getCopy("transfer-in-request")}>
              <sl-icon
                name="box-arrow-in-down-left"
                library="material"
                style="margin-right: 6px; font-size: 16px;"
              ></sl-icon>
              <span class="badge-label">${getCopy("transfer-in-request")}</span>
            </sl-tag>
          </td>
          <td class="c4">
            <div class="parties">
              <contact-label pubkey=${wr.mirroring_agent_address} .showName=${true}></contact-label>
            </div>
          </td>
          <td class="c2 right">${formatTransferInRequestAmount(wr.amount, units)}</td>
          <td class="c_note"></td>
          <!--<td class="c_note">${getCopy("request-to-transfer")}</td>-->
          <td class="c5 right">${renderDate(wr.timestamp)}</td>
          <td class="c6 right">
            <div class="action-actions-wrapper">
              <div class="action-buttons">${renderTransferInRequestActions(wr)}</div>
              <sl-tooltip content=${getCopy("view-details")} placement="top">
                <sl-button
                  class="action-eye-fallback action-button-icon-only"
                  size="small"
                  variant="transparent"
                  @click=${(e: Event) => {
                    e.preventDefault();
                    e.stopPropagation();
                    this._showTransactionDialog = true;
                    this._currentInteraction = wr as any;
                  }}
                >
                  <sl-icon library="material" name="visibility" slot="prefix"></sl-icon>
                </sl-button>
              </sl-tooltip>
            </div>
          </td>
        </tr>
      `;
    };

    // Render a row for a claimable (coupon) item promoted from the watch list
    const renderClaimableRow = (ci: ClaimableWatchItem) => {
      const tx = ci.transaction;
      const earliest = getEarliestTransaction(tx);
      const amountTx = transactionForHistoryParentAmount(tx);

      return html`
        <tr
          class="viewable-transaction"
          @click=${() => {
            this._showTransactionDialog = true;
            this._currentInteraction = tx;
          }}
        >
          <td class="basic-transaction-info">
            <div class="cell-content">
              <div class="identicon-outer">
                <identicon-component
                  pubkey=${earliest.id}
                  size="20"
                  avatarType="discs"
                  .shape=${getInteractionType(earliest) === "agreement" &&
                  !isTransferInteraction(earliest)
                    ? "square"
                    : "diamond"}
                ></identicon-component>
              </div>
              ${renderInteractionTypeStageDirection(earliest, TableType.Action)}
            </div>
          </td>
          <td class="c4">
            <div class="cell-content">
              ${renderParties(
                tx,
                this._responsive.isMobileNarrow,
                this._responsive.isCompact,
                this._partiesColWidth
              )}
            </div>
          </td>
          <td class="c2 right">
            <div class="cell-content">
              ${agreementFundsVisibleForViewerInFlow(tx, historyViewerPubKeyB64 || undefined)
                ? html`<span
                    class="amounts-row ${historyParentAmountStrikethroughClass(
                      tx,
                      historyViewerPubKeyB64 || undefined
                    )}"
                    >${formatAmount(amountTx, units, TableType.Action)}</span
                  >`
                : html`<span class="null-indicator">—</span>`}
            </div>
          </td>
          <td class="c_note">
            <sl-tooltip content=${getCopy("view-details")} placement="top" hoist>
              <div class="cell-content">
                ${getNote(tx) || html`<span class="null-indicator">—</span>`}
              </div>
            </sl-tooltip>
          </td>
          <td class="c5 right">
            <div class="cell-content">${renderDate(tx.timestamp)}</div>
          </td>
          <td class="c6 right">
            <div class="cell-content">
              <div class="action-actions-wrapper">
                <div class="action-buttons">${this._renderClaimableActions(ci)}</div>
                <sl-tooltip content=${getCopy("view-details")} placement="top">
                  <sl-button
                    class="action-eye-fallback action-button-icon-only"
                    size="small"
                    variant="transparent"
                    @click=${(e: Event) => {
                      e.preventDefault();
                      e.stopPropagation();
                      this._showTransactionDialog = true;
                      this._currentInteraction = tx;
                    }}
                  >
                    <sl-icon library="material" name="visibility" slot="prefix"></sl-icon>
                  </sl-button>
                </sl-tooltip>
              </div>
            </div>
          </td>
        </tr>
      `;
    };

    // Helper function to check if an item is a TransferInRequest
    const isTransferInRequest = (item: ActionableItem): item is TransferInRequest => {
      return (
        typeof item === "object" &&
        item !== null &&
        "mirroring_agent_address" in item &&
        "amount" in item &&
        "contract_address" in item &&
        !("tx_type" in item)
      );
    };

    // Render action buttons for transfer-in requests
    const renderTransferInRequestActions = (wr: TransferInRequest) => {
      const actions: any[] = [];
      // Transfer Out button for transfer-in requests
      actions.push(
        html` <sl-tooltip content=${getCopy("transfer-out")} placement="top">
          <sl-button
            class="action-button-icon-only"
            size="small"
            variant="transparent"
            @click=${(e: CustomEvent) => {
              e.preventDefault();
              e.stopPropagation();
              this._transferOutForRequest(wr);
            }}
          >
            <sl-icon
              library="material"
              style="color: var(--sl-color-primary-600)"
              name="arrow_upward"
              slot="prefix"
            ></sl-icon>
            ${getCopy("transfer-out")}
          </sl-button>
        </sl-tooltip>`
      );
      // Dismiss button for transfer-in requests
      actions.push(
        html` <sl-tooltip content=${getCopy("dismiss")} placement="top">
          <sl-button
            class="action-button-icon-only"
            size="small"
            variant="transparent"
            @click=${async (e: CustomEvent) => {
              e.preventDefault();
              e.stopPropagation();
              try {
                await transferInRequestsDB.updateTransferInRequestStatus(wr.id, "dismissed");
                this.unytStore.transferInRequests.refresh();
              } catch (err) {
                console.error("Failed to dismiss transfer-in request:", err);
              }
            }}
          >
            <sl-icon
              library="material"
              style="color: var(--sl-color-neutral-500)"
              name="close"
              slot="prefix"
            ></sl-icon>
          </sl-button>
        </sl-tooltip>`
      );
      return actions;
    };

    const actionButtons = (
      item: ActionableItem | Transaction,
      context: "transaction" | "history" = "transaction"
    ) => {
      // Handle TransferInRequest items separately
      if (isTransferInRequest(item as ActionableItem)) {
        return renderTransferInRequestActions(item as TransferInRequest);
      }

      const tx = item as Transaction;

      // From here on, we need a valid tx object.
      // Return empty instead of throwing to avoid crashing
      // if related_transaction is unexpectedly empty.
      if (!tx) {
        // This shouldn't happen in normal flow
        console.warn("actionButtons: item has no related_transaction, skipping", (item as any)?.id);
        return nothing;
      }

      // If status is unverified, display "Verifying..." spinner
      if (tx.completeness === "Unverified") {
        return html`Verifying... <sl-spinner></sl-spinner>`;
      }

      const actions: ReturnType<typeof html>[] = [];

      if (context === "history") {
        return actions;
      }

      // Check if this is a Proposal transaction that needs action buttons
      const isProposal = isDetailsVariant(tx.details, "Proposal");

      // Check if this is a Commitment transaction that needs action buttons
      const isCommitment = isDetailsVariant(tx.details, "Commitment");

      if (isProposal) {
        // Counter proposal button (only show if proposal has multiple units)
        if (Object.keys(tx.amount).length > 1) {
          actions.push(
            html` <sl-tooltip content=${getCopy("counter")} placement="top">
              <sl-button
                class="action-button-icon-only"
                size="small"
                variant="transparent"
                ?loading=${this._processingId == tx.id}
                ?disabled=${this._busy}
                @click=${(e: CustomEvent) => {
                  e.preventDefault();
                  e.stopPropagation();
                  this.handleCounterProposal(tx);
                }}
              >
                <sl-icon
                  library="material"
                  style="color: var(--sl-color-primary-600)"
                  name="arrow-left-right"
                  slot="prefix"
                ></sl-icon>
                ${getCopy("counter")}
              </sl-button>
            </sl-tooltip>`
          );
        }
        // Commit to proposal button
        actions.push(
          html` <sl-tooltip content=${getCopy("commit")} placement="top">
            <sl-button
              class="action-button-icon-only"
              size="small"
              variant="transparent"
              ?loading=${this._processingId == tx.id}
              ?disabled=${this._busy}
              @click=${(e: CustomEvent) => {
                e.preventDefault();
                e.stopPropagation();
                this.handleCommitToProposal(tx);
              }}
            >
              <sl-icon
                library="material"
                style="color: var(--unyt-accept-color)"
                name="check"
                slot="prefix"
              ></sl-icon>
              ${getCopy("commit")}
            </sl-button>
          </sl-tooltip>`
        );
        // Reject proposal button
        actions.push(
          html` <sl-tooltip content=${getCopy("reject")} placement="top">
            <sl-button
              class="action-button-icon-only"
              size="small"
              variant="transparent"
              ?loading=${this._deletingId == tx.id}
              ?disabled=${this._busy}
              @click=${(e: CustomEvent) => {
                e.preventDefault();
                e.stopPropagation();
                this.handleRejectProposal(tx);
              }}
            >
              <sl-icon
                library="material"
                style="color: var(--sl-color-danger-600)"
                name="close"
                slot="prefix"
              ></sl-icon>
              ${getCopy("reject")}
            </sl-button>
          </sl-tooltip>`
        );
        return actions;
      }

      if (isCommitment) {
        // Accept commitment button
        actions.push(
          html` <sl-tooltip content=${getCopy("accept")} placement="top">
            <sl-button
              class="action-button-icon-only"
              size="small"
              variant="transparent"
              ?loading=${this._processingId == tx.id}
              ?disabled=${this._busy}
              @click=${(e: CustomEvent) => {
                e.preventDefault();
                e.stopPropagation();
                this.handleAccept(tx);
              }}
            >
              <sl-icon
                library="material"
                style="color: var(--unyt-accept-color)"
                name="check"
                slot="prefix"
              ></sl-icon>
              ${getCopy("accept")}
            </sl-button>
          </sl-tooltip>`
        );
        // Reject commitment button
        actions.push(
          html` <sl-tooltip content=${getCopy("reject")} placement="top">
            <sl-button
              class="action-button-icon-only"
              size="small"
              variant="transparent"
              ?loading=${this._deletingId == tx.id}
              ?disabled=${this._busy}
              @click=${(e: CustomEvent) => {
                e.preventDefault();
                e.stopPropagation();
                this.handleRejectProposal(tx);
              }}
            >
              <sl-icon
                library="material"
                style="color: var(--sl-color-danger-600)"
                name="close"
                slot="prefix"
              ></sl-icon>
              ${getCopy("reject")}
            </sl-button>
          </sl-tooltip>`
        );
        return actions;
      }

      // If it's an actionable Accept transaction, show receipt button
      const isAccept = isDetailsVariant(tx.details, "Accept");
      const myPubKey = connectionService.client?.myPubKey;
      const isActionableAccept =
        isAccept &&
        (myPubKey
          ? isCreditOrDebit(tx, encodeHashToBase64(myPubKey)) === "credit" ||
            getInteractionCategory(tx) === "trade"
          : true);

      if (isActionableAccept) {
        // Check if auto-processing
        if (this._autoCompleteEnabled && this._autoProcessing.has(tx.id)) {
          return html`<sl-spinner></sl-spinner> ${getCopy("collecting")}`;
        }
        const hadError = this._autoProcessingFailed.has(tx.id);
        // Receipt button for Accept transactions (or retry if auto-process failed)
        actions.push(
          html` <sl-tooltip
            content=${hadError ? getCopy("retry-collect") : getCopy("collect")}
            placement="top"
          >
            <sl-button
              size="small"
              variant="transparent"
              class=${hadError
                ? "retry-after-error action-button-icon-only"
                : "action-button-icon-only"}
              ?loading=${this._processingId == tx.id}
              ?disabled=${this._busy}
              @click=${async (e: CustomEvent) => {
                e.preventDefault();
                e.stopPropagation();
                const savedToast = this._toastMessage;
                const ok = await this.handleReceipt(tx);
                if (ok) {
                  this._autoProcessingFailed.delete(tx.id);
                } else {
                  this._toastMessage = savedToast;
                }
              }}
            >
              ${hadError
                ? html`<sl-icon
                    library="material"
                    style="color: var(--sl-color-warning-600)"
                    name="refresh"
                    slot="prefix"
                  ></sl-icon>`
                : html`<sl-icon
                    library="material"
                    style="color: var(--unyt-accept-color)"
                    name="check"
                    slot="prefix"
                  ></sl-icon>`}
              ${hadError ? getCopy("retry-collect") : getCopy("collect")}
            </sl-button>
          </sl-tooltip>`
        );
        return actions;
      }

      // Handle RAVE transactions
      const isRAVE = isDetailsVariant(tx.details, "RAVE");
      if (isRAVE) {
        const { receivers } = getSpendersAndReceivers(tx);
        const myPubKey = connectionService.client?.myPubKey;
        const isReceiver = myPubKey && receivers.includes(encodeHashToBase64(myPubKey));
        // For RAVE, executor is determined by the agreement's executor_rules, not stored in transaction
        // Check if user is executor by checking if they're the creator (typical executor) or use determineRole
        const roleString = determineRole(tx);
        const isExecutor =
          roleString === "executor" || (myPubKey && tx.creator === encodeHashToBase64(myPubKey));

        if (isReceiver) {
          // Collect button for RAVE receivers
          actions.push(
            html` <sl-tooltip content=${getCopy("collect")} placement="top">
              <sl-button
                class="action-button-icon-only"
                size="small"
                variant="transparent"
                ?loading=${this._processingId == tx.id}
                ?disabled=${this._busy}
                @click=${(e: CustomEvent) => {
                  e.preventDefault();
                  e.stopPropagation();
                  this.handleCollect(tx);
                }}
              >
                <sl-icon
                  library="material"
                  style="color: var(--unyt-accept-color)"
                  name="check"
                  slot="prefix"
                ></sl-icon>
                ${getCopy("collect")}
              </sl-button>
            </sl-tooltip>`
          );
        } else if (isExecutor) {
          // Execute button for RAVE executors
          actions.push(
            html` <sl-tooltip content=${getCopy("execute")} placement="top">
              <sl-button
                class="action-button-icon-only"
                size="small"
                variant="transparent"
                @click=${async (e: CustomEvent) => {
                  e.preventDefault();
                  e.stopPropagation();
                  this._currentInteraction = tx;
                  const agreementId = getAgreementIdFromTransaction(tx);
                  if (!agreementId) {
                    console.error("Cannot get agreement ID from RAVE transaction:", tx);
                    return;
                  }
                  try {
                    const agreement = await agreementService.getAgreementSimple(agreementId);
                    const roleString = determineRole(tx);
                    const roleObject =
                      roleString === "executor"
                        ? "executor"
                        : roleString
                          ? agreement.roles?.find((r: any) => r.ct_role_id === roleString) ||
                            roleString
                          : null;
                    this._currentActOn = {
                      agreement: agreement,
                      role: roleObject,
                    };
                    this._showActOnAgreement = true;
                  } catch (err) {
                    console.error("Failed to load agreement for RAVE action:", err);
                  }
                }}
              >
                <sl-icon
                  library="material"
                  style="color: var(--sl-color-primary-600)"
                  name="bolt"
                  slot="prefix"
                ></sl-icon>
                ${getCopy("execute")}
              </sl-button>
            </sl-tooltip>`
          );
        }
        // View button removed (microscope/search icon)
        return actions;
      }

      // Handle GroupedParked transactions
      const isGroupedParked = isDetailsVariant(tx.details, "GroupedParked");
      if (isGroupedParked) {
        const groupedParkedDetails = (
          tx.details as {
            GroupedParked: {
              attached_transactions: Transaction[];
              required_action: AgreementRequiredAction;
            };
          }
        ).GroupedParked;
        const requiredAction = groupedParkedDetails.required_action;

        if (requiredAction === AgreementRequiredAction.AcceptPayingParkedInvoice) {
          // Accept/Pay Invoices button
          actions.push(
            html` <sl-tooltip content=${getCopy("pay")} placement="top">
              <sl-button
                class="action-button-icon-only"
                size="small"
                variant="transparent"
                ?loading=${this._processingId == tx.id}
                ?disabled=${this._busy}
                @click=${async (e: CustomEvent) => {
                  e.preventDefault();
                  e.stopPropagation();
                  this._currentInteraction = tx;
                  const agreementId = getAgreementIdFromTransaction(tx);
                  if (!agreementId) {
                    console.error("Cannot get agreement ID from GroupedParked transaction:", tx);
                    return;
                  }
                  try {
                    const agreement = await agreementService.getAgreementSimple(agreementId);
                    const roleString = determineRole(tx);
                    const roleObject =
                      roleString === "executor"
                        ? "executor"
                        : roleString
                          ? agreement.roles?.find((r: any) => r.ct_role_id === roleString) ||
                            roleString
                          : null;
                    this._currentActOn = {
                      agreement: agreement,
                      role: roleObject,
                    };
                    this._showActOnAgreement = true;
                  } catch (err) {
                    console.error("Failed to load agreement for GroupedParked action:", err);
                  }
                }}
              >
                <sl-icon
                  library="material"
                  style="color: var(--unyt-accept-color)"
                  name="task_alt"
                  slot="prefix"
                ></sl-icon>
                ${getCopy("accept")}
              </sl-button>
            </sl-tooltip>`
          );
        } else if (requiredAction === AgreementRequiredAction.Execute) {
          // Execute button
          actions.push(
            html` <sl-tooltip content=${getCopy("execute")} placement="top">
              <sl-button
                class="action-button-icon-only"
                size="small"
                variant="transparent"
                @click=${async (e: CustomEvent) => {
                  e.preventDefault();
                  e.stopPropagation();
                  this._currentInteraction = tx;
                  const agreementId = getAgreementIdFromTransaction(tx);
                  if (!agreementId) {
                    console.error("Cannot get agreement ID from transaction:", tx);
                    return;
                  }
                  try {
                    const agreement = await agreementService.getAgreementSimple(agreementId);
                    const roleString = determineRole(tx);
                    const roleObject =
                      roleString === "executor"
                        ? "executor"
                        : roleString
                          ? agreement.roles?.find((r: any) => r.ct_role_id === roleString) ||
                            roleString
                          : null;
                    this._currentActOn = {
                      agreement: agreement,
                      role: roleObject,
                    };
                    this._showActOnAgreement = true;
                  } catch (err) {
                    console.error("Failed to load agreement for execute action:", err);
                  }
                }}
              >
                <sl-icon
                  library="material"
                  style="color: var(--sl-color-primary-600)"
                  name="bolt"
                  slot="prefix"
                ></sl-icon>
                ${getCopy("execute")}
              </sl-button>
            </sl-tooltip>`
          );
        }
        // View button removed (microscope/search icon)
        return actions;
      }

      // Handle Parked transactions
      const isParked = isDetailsVariant(tx.details, "Parked");
      if (isParked) {
        const myPubKey = connectionService.client?.myPubKey;
        const parkedDetails = (tx.details as { Parked: { executor: string } }).Parked;
        const isExecutor = myPubKey && parkedDetails.executor === encodeHashToBase64(myPubKey);

        if (isExecutor) {
          // Execute button for Parked executors
          actions.push(
            html` <sl-tooltip content=${getCopy("execute")} placement="top">
              <sl-button
                class="action-button-icon-only"
                size="small"
                variant="transparent"
                @click=${async (e: CustomEvent) => {
                  e.preventDefault();
                  e.stopPropagation();
                  this._currentInteraction = tx;
                  const agreementId = getAgreementIdFromTransaction(tx);
                  if (!agreementId) {
                    console.error("Cannot get agreement ID from transaction:", tx);
                    return;
                  }
                  try {
                    const agreement = await agreementService.getAgreementSimple(agreementId);
                    const roleString = determineRole(tx);
                    const roleObject =
                      roleString === "executor"
                        ? "executor"
                        : roleString
                          ? agreement.roles?.find((r: any) => r.ct_role_id === roleString) ||
                            roleString
                          : null;
                    this._currentActOn = {
                      agreement: agreement,
                      role: roleObject,
                    };
                    this._showActOnAgreement = true;
                  } catch (err) {
                    console.error("Failed to load agreement for parked execute action:", err);
                  }
                }}
              >
                <sl-icon
                  library="material"
                  style="color: var(--sl-color-primary-600)"
                  name="bolt"
                  slot="prefix"
                ></sl-icon>
                ${getCopy("execute")}
              </sl-button>
            </sl-tooltip>`
          );
        }
        // View button removed (microscope/search icon)
        return actions;
      }

      // Handle ParkedSpend transactions
      const isParkedSpend = isDetailsVariant(tx.details, "ParkedSpend");
      if (isParkedSpend) {
        const myPubKey = connectionService.client?.myPubKey;
        const parkedSpendDetails = (tx.details as { ParkedSpend: { executor: string } })
          .ParkedSpend;
        const isExecutor = myPubKey && parkedSpendDetails.executor === encodeHashToBase64(myPubKey);

        if (isExecutor) {
          // Execute button for ParkedSpend executors
          actions.push(
            html` <sl-tooltip content=${getCopy("execute")} placement="top">
              <sl-button
                class="action-button-icon-only"
                size="small"
                variant="transparent"
                @click=${async (e: CustomEvent) => {
                  e.preventDefault();
                  e.stopPropagation();
                  this._currentInteraction = tx;
                  const agreementId = getAgreementIdFromTransaction(tx);
                  if (!agreementId) {
                    console.error("Cannot get agreement ID from transaction:", tx);
                    return;
                  }
                  try {
                    const agreement = await agreementService.getAgreementSimple(agreementId);
                    const roleString = determineRole(tx);
                    const roleObject =
                      roleString === "executor"
                        ? "executor"
                        : roleString
                          ? agreement.roles?.find((r: any) => r.ct_role_id === roleString) ||
                            roleString
                          : null;
                    this._currentActOn = {
                      agreement: agreement,
                      role: roleObject,
                    };
                    this._showActOnAgreement = true;
                  } catch (err) {
                    console.error("Failed to load agreement for parked-spend execute action:", err);
                  }
                }}
              >
                <sl-icon
                  library="material"
                  style="color: var(--sl-color-primary-600)"
                  name="bolt"
                  slot="prefix"
                ></sl-icon>
                ${getCopy("execute")}
              </sl-button>
            </sl-tooltip>`
          );
        }
        // View button removed (microscope/search icon)
        return actions;
      }

      // Handle Reject transactions - need to reclaim balance in action table
      const isReject = isDetailsVariant(tx.details, "Reject");
      if (isReject && context === "transaction") {
        // Check if auto-processing
        if (this._autoCompleteEnabled && this._autoProcessing.has(tx.id)) {
          return html`<span class="auto-reclaiming">
            ${getCopy("reclaiming")}
            <sl-icon library="material" name="replay_circle_filled"></sl-icon>
          </span>`;
        }
        // Reclaim button for action table
        actions.push(
          html` <sl-tooltip content=${getCopy("reclaim")} placement="top">
            <sl-button
              class="action-button-icon-only"
              size="small"
              variant="transparent"
              ?loading=${this._processingId == tx.id}
              ?disabled=${this._busy}
              @click=${async (e: CustomEvent) => {
                e.preventDefault();
                e.stopPropagation();
                const savedToast = this._toastMessage;
                const ok = await this.handleReclaimBalance(tx);
                if (!ok) {
                  this._toastMessage = savedToast;
                }
              }}
            >
              <sl-icon
                library="material"
                style="color: var(--unyt-accept-color)"
                name="check"
                slot="prefix"
              ></sl-icon>
              ${getCopy("reclaim")}
            </sl-button>
          </sl-tooltip>`
        );
        return actions;
      }

      // No fallback view button: microscope/search icon intentionally removed.
      return actions;
    };

    return html`
      <!-- Success toast -->
      <!-- <sl-alert
        class="toast-alert ${this._showToast ? "show" : ""}"
        variant="success"
        duration="3000"
        ?open=${this._showToast}
        @sl-after-hide=${() => {
        this._showToast = false;
        this._transactionToast = null;
        this._toastVariant = "success";
      }}
        >
        <sl-icon slot="icon" library="material" name="check_circle"></sl-icon>
        <strong>${this._transactionToast || ""}</strong>
      </sl-alert> -->
      <!-- End success toast -->

      <div class="account-overview-actions-row">${this.renderHeaderActions()}</div>

      <div class="transactions-list-outer interaction-table-view">
        <div class="section-header-outer ${this._showActionable ? "expanded" : ""}">
          <div class="section-header">
            <h3>${getCopy("interactions-table-title")}</h3>
            ${this._showActionable
              ? html`<button
                  type="button"
                  aria-label=${fillCopy("refresh-section", {
                    section: getCopy("interactions-table-title"),
                  })}
                  class="section-header-action refresh ${this._actionSpinActive ? "spinning" : ""}"
                  @click=${async (e: Event) => {
                    e.stopPropagation();
                    if (this._transactionsRefresh) return;
                    this._transactionsRefresh = true;
                    try {
                      transactionService.invalidateTransactionCache();
                      await this.unytStore.transactions.clear();
                      await Promise.all([
                        this.unytStore.transactions.refresh(),
                        this.unytStore.transferInRequests.refresh(),
                        new Promise(resolve => setTimeout(resolve, 500)),
                      ]);
                    } finally {
                      this._transactionsRefresh = false;
                    }
                  }}
                >
                  <sl-icon
                    library="material"
                    name="refresh"
                    @animationiteration=${this._onActionSpinIter}
                  ></sl-icon>
                </button>`
              : nothing}
          </div>
          <button
            type="button"
            aria-label=${getCopy("interactions-table-title")}
            aria-expanded=${this._showActionable ? "true" : "false"}
            class="section-header-action caret"
            @click=${() => (this._showActionable = !this._showActionable)}
          >
            <sl-icon
              style=${this._showActionable ? "" : "transform: rotate(270deg);"}
              library="material"
              name="arrow_drop_down"
            ></sl-icon>
          </button>
        </div>

        <!-- toast -->
        ${this._toastMessage
          ? html`<error-message
                .toastMessage=${this._toastMessage}
                .variant=${this._toastMessageVariant}
                @error-dismissed=${() => {
                  this._toastMessage = null;
                  this._toastMessageVariant = "error";
                }}
              ></error-message
              ><br />`
          : ""}
        <!-- end toast -->

        <div class="section-body ${this._showActionable ? "expanded" : ""}">
          <div class="section-body-inner">
            <div class="gliding-container" id="actionable-gliding-container">
              <div class="gliding-content" id="actionable-content">
                <table
                  class="transactions-table action-list-table ${actionableListLoading
                    ? "has-skeletons"
                    : ""} ${allActionableItems.length === 0 ? "empty-table" : ""}"
                >
                  <thead>
                    <tr>
                      <th class="c1">
                        <span class="th-text">${getCopy("interaction")}</span>
                        <span class="th-icon"
                          ><sl-tooltip content="${getCopy("interaction")}">
                            <span class="th-icon-group">
                              <sl-icon library="material" name="toll"></sl-icon>
                              <span class="th-sep">|</span>
                              <sl-icon library="material" name="looks"></sl-icon>
                              <span class="th-sep">|</span>
                              <sl-icon library="material" name="action_key"></sl-icon>
                            </span> </sl-tooltip
                        ></span>
                      </th>
                      <th class="c4">
                        <span class="th-text">${getCopy("parties")}</span>
                        <span class="th-icon"
                          ><sl-tooltip content="${getCopy("parties")}"
                            ><sl-icon library="material" name="group"></sl-icon></sl-tooltip
                        ></span>
                      </th>
                      <th class="c2">
                        <span class="th-text">${getCopy("amounts")}</span>
                        <span class="th-icon"
                          ><sl-tooltip content="${getCopy("amounts")}"
                            ><sl-icon library="material" name="paid"></sl-icon></sl-tooltip
                        ></span>
                      </th>
                      <th class="c_note">
                        <span class="th-text">${getCopy("note")}</span>
                        <span class="th-icon"
                          ><sl-tooltip content="${getCopy("note")}"
                            ><sl-icon library="material" name="text_snippet"></sl-icon></sl-tooltip
                        ></span>
                      </th>
                      <th class="c5 right">
                        <span class="th-text">${getCopy("timestamp")}</span>
                        <span class="th-icon"
                          ><sl-tooltip content="${getCopy("timestamp")}"
                            ><sl-icon library="material" name="watch_later"></sl-icon></sl-tooltip
                        ></span>
                      </th>
                      <th class="c6 right">
                        <span class="th-text">${getCopy("actions")}</span>
                        <span class="th-icon"
                          ><sl-tooltip content="${getCopy("actions")}"
                            ><sl-icon library="material" name="handshake"></sl-icon></sl-tooltip
                        ></span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    ${actionableListLoading
                      ? renderSkeletonRows(3, 6)
                      : html`
                          ${allActionableItems.length === 0
                            ? html`<tr class="empty-row">
                                <td>
                                  ${actionsLoadError
                                    ? getCopy("history-load-error")
                                    : getCopy("no-interactions")}
                                </td>
                                <td></td>
                                <td></td>
                                <td></td>
                                <td></td>
                                <td></td>
                              </tr>`
                            : html`
                                ${repeat(
                                  visibleActionableItems || [],
                                  (item: ActionableItem) =>
                                    isClaimableItem(item)
                                      ? `claim-${item.transaction.id}`
                                      : isTransferInRequest(item)
                                        ? `transfer-${item.id}`
                                        : `tx-${(item as Transaction).id}`,
                                  (item: ActionableItem) => {
                                    if (isClaimableItem(item)) {
                                      return renderClaimableRow(item);
                                    }
                                    // Handle TransferInRequest items
                                    if (isTransferInRequest(item)) {
                                      return renderTransferInRequestRow(item);
                                    }

                                    const tx = item as Transaction;
                                    const actionEarliest = getEarliestTransaction(tx);
                                    const actionAmountTx = isDetailsVariant(tx.details, "RAVE")
                                      ? tx
                                      : transactionForHistoryParentAmount(tx);

                                    // NB: Non-actionable items are filtered at the data layer
                                    const txActionButtons = actionButtons(tx);

                                    return html`
                                      <tr
                                        class="viewable-transaction ${this._processingId != null ||
                                        this._deletingId != null
                                          ? "disabled"
                                          : ""}"
                                        @click=${(e: Event) => {
                                          if ((e.target as Element).closest("sl-dropdown")) return;
                                          this._showTransactionDialog = true;
                                          this._currentInteraction = tx;
                                        }}
                                      >
                                        <td class="basic-transaction-info">
                                          <div class="cell-content">
                                            <div class="identicon-outer">
                                              <identicon-component
                                                pubkey=${actionEarliest.id}
                                                size="20"
                                                avatarType="discs"
                                                .shape=${getInteractionType(actionEarliest) ===
                                                  "agreement" &&
                                                !isTransferInteraction(actionEarliest)
                                                  ? "square"
                                                  : "diamond"}
                                              ></identicon-component>
                                            </div>
                                            ${renderInteractionTypeStageDirection(
                                              actionEarliest,
                                              TableType.Action
                                            )}
                                          </div>
                                        </td>
                                        <td class="c4">
                                          <div class="cell-content">
                                            ${renderParties(
                                              tx,
                                              this._responsive.isMobileNarrow,
                                              this._responsive.isCompact,
                                              this._partiesColWidth
                                            )}
                                          </div>
                                        </td>
                                        <td class="c2 right">
                                          <div class="cell-content">
                                            ${agreementFundsVisibleForViewerInFlow(
                                              tx,
                                              historyViewerPubKeyB64 || undefined
                                            )
                                              ? html`<span
                                                  class="amounts-row ${historyParentAmountStrikethroughClass(
                                                    tx,
                                                    historyViewerPubKeyB64 || undefined
                                                  )}"
                                                  >${formatAmount(
                                                    actionAmountTx,
                                                    units,
                                                    TableType.Action
                                                  )}</span
                                                >`
                                              : html`<span class="null-indicator">—</span>`}
                                          </div>
                                        </td>
                                        <td class="c_note">
                                          <sl-tooltip
                                            content=${getCopy("view-details")}
                                            placement="top"
                                            hoist
                                          >
                                            <div class="cell-content">
                                              ${getNote(tx) ||
                                              html`<span class="null-indicator">—</span>`}
                                            </div>
                                          </sl-tooltip>
                                        </td>
                                        <td class="c5 right">
                                          <div class="cell-content">
                                            ${renderDate(tx.timestamp)}
                                          </div>
                                        </td>
                                        <td class="c6 right">
                                          <div class="cell-content">
                                            ${this._showToast == tx.id
                                              ? html`
                                                  <span
                                                    class="transaction-toast ${this
                                                      ._toastVariant === "danger"
                                                      ? "transaction-toast--danger"
                                                      : ""}"
                                                  >
                                                    <span class="transaction-toast-text"
                                                      >${this._transactionToast}</span
                                                    >
                                                    <sl-icon
                                                      library="material"
                                                      name="check_circle"
                                                      class="transaction-toast-icon"
                                                    ></sl-icon>
                                                  </span>
                                                `
                                              : html`
                                                  <div class="action-actions-wrapper">
                                                    <div class="action-buttons">
                                                      ${txActionButtons}
                                                    </div>
                                                    <sl-tooltip
                                                      content=${getCopy("view-details")}
                                                      placement="top"
                                                    >
                                                      <sl-button
                                                        class="action-eye-fallback action-button-icon-only"
                                                        size="small"
                                                        variant="transparent"
                                                        @click=${(e: Event) => {
                                                          e.preventDefault();
                                                          e.stopPropagation();
                                                          this._showTransactionDialog = true;
                                                          this._currentInteraction = tx;
                                                        }}
                                                      >
                                                        <sl-icon
                                                          library="material"
                                                          name="visibility"
                                                          slot="prefix"
                                                        ></sl-icon>
                                                      </sl-button>
                                                    </sl-tooltip>
                                                  </div>
                                                `}
                                          </div>
                                        </td>
                                      </tr>
                                    `;
                                  }
                                )}
                                ${allActionableItems.length > ACTION_MAX_ROWS
                                  ? html`
                                      <tr
                                        class="account-overview-expand-row"
                                        @click=${() =>
                                          (this._showAllActionItems = !this._showAllActionItems)}
                                      >
                                        <td colspan="6">
                                          ${this._showAllActionItems
                                            ? getCopy("show-less")
                                            : getCopy("show-more")}
                                        </td>
                                      </tr>
                                    `
                                  : ""}
                              `}
                        `}
                  </tbody>
                </table>
              </div>
            </div>
            <div class="interaction-cards action-list-cards">
              <div class="mobile-card-header">
                <div class="mobile-card-header-col1">${getCopy("interaction-details")}</div>
                <div class="mobile-card-header-col2">${getCopy("actions")}</div>
              </div>
              ${!actionableListLoading
                ? allActionableItems.length === 0
                  ? html`<div class="empty-cards-message">
                      ${actionsLoadError
                        ? getCopy("history-load-error")
                        : getCopy("no-interactions")}
                    </div>`
                  : html`
                      ${repeat(
                        visibleActionableItems.filter(
                          (item): item is Transaction | ClaimableWatchItem =>
                            !isTransferInRequest(item)
                        ) || [],
                        item =>
                          isClaimableItem(item)
                            ? `card-claim-${item.transaction.id}`
                            : `card-${(item as Transaction).id}`,
                        item => {
                          if (isClaimableItem(item)) return this._renderClaimableCard(item, units);
                          const tx = item as Transaction;
                          const actionEarliestCard = getEarliestTransaction(tx);
                          const actionAmountTxCard = isDetailsVariant(tx.details, "RAVE")
                            ? tx
                            : transactionForHistoryParentAmount(tx);
                          return html`
                            <div
                              class="interaction-card"
                              @click=${(e: Event) => {
                                if ((e.target as Element).closest("sl-dropdown")) return;
                                this._showTransactionDialog = true;
                                this._currentInteraction = tx;
                              }}
                            >
                              <div class="card-left">
                                <div class="card-row-1">
                                  <div class="identicon-outer">
                                    <identicon-component
                                      pubkey=${actionEarliestCard.id}
                                      size="20"
                                      avatarType="discs"
                                      .shape=${getInteractionType(actionEarliestCard) ===
                                        "agreement" && !isTransferInteraction(actionEarliestCard)
                                        ? "square"
                                        : "diamond"}
                                    ></identicon-component>
                                  </div>
                                  ${renderInteractionTypeStageDirection(
                                    actionEarliestCard,
                                    TableType.Action
                                  )}
                                </div>
                                <div class="card-row-2">
                                  <span class="parties">${renderParties(tx, true)}</span>
                                  <span class="pipe-sep">|</span>
                                  <span
                                    class="amounts ${historyParentAmountStrikethroughClass(
                                      tx,
                                      historyViewerPubKeyB64 || undefined
                                    )}"
                                    >${agreementFundsVisibleForViewerInFlow(
                                      tx,
                                      historyViewerPubKeyB64 || undefined
                                    )
                                      ? formatAmount(actionAmountTxCard, units, TableType.Action)
                                      : html`<span class="null-indicator">—</span>`}</span
                                  >
                                  <span class="pipe-sep">|</span>
                                  <span class="time">${renderDate(tx.timestamp)}</span>
                                </div>
                              </div>
                              <div class="card-right">
                                <div class="card-actions">
                                  ${tx.completeness === "Unverified"
                                    ? actionButtons(tx)
                                    : html`<sl-button
                                        class="card-review"
                                        size="small"
                                        variant="primary"
                                        data-testid="unyt-action-review"
                                        >${getCopy("review")}</sl-button
                                      >`}
                                </div>
                              </div>
                            </div>
                          `;
                        }
                      )}
                    `
                : ""}
            </div>
            <div class="action-buttons">
              ${filteredTransactions.length > 2 || this._continueToAcceptAll
                ? html`
                    ${this._continueToAcceptAll
                      ? html`
                          <sl-button
                            variant="secondary"
                            @click=${() => (this._continueToAcceptAll = false)}
                          >
                            <sl-icon slot="prefix" library="material" name="close"></sl-icon>
                            ${getCopy("cancel")}
                          </sl-button>
                        `
                      : html`
                          <sl-tooltip content=${getCopy("accept-all")} placement="top">
                            <sl-button
                              variant="secondary"
                              @click=${this._handleAcceptAll}
                              ?disabled=${this._busy}
                            >
                              <sl-icon
                                slot="prefix"
                                library="material"
                                name="task_alt"
                                style="color: var(--unyt-accept-color)"
                              ></sl-icon>
                              ${getCopy("accept-all")}
                            </sl-button>
                          </sl-tooltip>
                        `}
                  `
                : ""}
            </div>
          </div>
        </div>
      </div>

      <div class="transactions-list-outer interaction-table-view">
        <div class="section-header-outer ${this._showWatchedV2 ? "expanded" : ""}">
          <div class="section-header">
            <h3>${getCopy("watched-table-title")}</h3>
            ${this._showWatchedV2
              ? html`<button
                  type="button"
                  aria-label=${fillCopy("refresh-section", {
                    section: getCopy("watched-table-title"),
                  })}
                  class="section-header-action refresh ${this._watchV2SpinActive ? "spinning" : ""}"
                  @click=${async (e: Event) => {
                    e.stopPropagation();
                    if (this._watchV2Refresh) return;
                    this._watchV2Refresh = true;
                    this._watchV2ShouldSpin = true;
                    if (!this._watchV2SpinActive) {
                      queueMicrotask(() => {
                        this._watchV2SpinActive = true;
                      });
                    }
                    try {
                      await Promise.all([
                        this._watchTableV2?.refreshAll(),
                        new Promise(resolve => setTimeout(resolve, 500)),
                      ]);
                    } finally {
                      this._watchV2Refresh = false;
                      this._watchV2ShouldSpin = false;
                    }
                  }}
                >
                  <sl-icon
                    library="material"
                    name="refresh"
                    @animationiteration=${this._onWatchV2SpinIter}
                  ></sl-icon>
                </button>`
              : nothing}
          </div>
          <button
            type="button"
            aria-label=${getCopy("watched-table-title")}
            aria-expanded=${this._showWatchedV2 ? "true" : "false"}
            class="section-header-action caret"
            @click=${() => (this._showWatchedV2 = !this._showWatchedV2)}
          >
            <sl-icon
              style=${this._showWatchedV2 ? "" : "transform: rotate(270deg);"}
              library="material"
              name="arrow_drop_down"
            ></sl-icon>
          </button>
        </div>
        <div class="section-body ${this._showWatchedV2 ? "expanded" : ""}">
          <div class="section-body-inner">
            <watch-table-v2
              .units=${units}
              .isMobile=${this._responsive.isMobileNarrow}
              .isCompactParties=${this._responsive.isCompact}
              .partiesColWidth=${this._partiesColWidth}
              .historyTransactions=${this._historyTableV2?.allTransactions ?? []}
              .historyStatusMap=${this._historyTableV2?.statusMap ?? new Map()}
              @row-select=${(e: CustomEvent<Transaction>) => {
                this._currentTableType = TableType.History;
                this._fromWatchList = true;
                this._showTransactionDialog = true;
                this._currentInteraction = e.detail;
              }}
              @watch-changed=${() => {
                this._watchTableV2?.refreshAll();
              }}
              @coupons-changed=${() => this.requestUpdate()}
            ></watch-table-v2>
          </div>
        </div>
      </div>

      <div class="transactions-list-outer interaction-table-view">
        <div class="section-header-outer ${this._showCompletedV2 ? "expanded" : ""}">
          <div class="section-header">
            <h3>${getCopy("recent-table-title")}</h3>
            ${this._showCompletedV2
              ? html`<button
                  type="button"
                  aria-label=${fillCopy("refresh-section", {
                    section: getCopy("recent-table-title"),
                  })}
                  class="section-header-action refresh ${this._historyV2SpinActive
                    ? "spinning"
                    : ""}"
                  @click=${async (e: Event) => {
                    e.stopPropagation();
                    if (this._historyV2Refresh) return;
                    this._historyV2Refresh = true;
                    this._historyV2ShouldSpin = true;
                    if (!this._historyV2SpinActive) {
                      queueMicrotask(() => {
                        this._historyV2SpinActive = true;
                      });
                    }
                    try {
                      await Promise.all([
                        this._historyTableV2?.refreshAll(),
                        new Promise(resolve => setTimeout(resolve, 500)),
                      ]);
                    } finally {
                      this._historyV2Refresh = false;
                      this._historyV2ShouldSpin = false;
                    }
                  }}
                >
                  <sl-icon
                    library="material"
                    name="refresh"
                    @animationiteration=${this._onHistoryV2SpinIter}
                  ></sl-icon>
                </button>`
              : nothing}
          </div>
          ${this._showCompletedV2
            ? html`<div class="actions">
                  <sl-button variant="secondary" size="small" @click=${() => page("/history")}>
                    ${getCopy("see-full-history")}
                    <sl-icon slot="suffix" library="material" name="chevron_right"></sl-icon>
                  </sl-button>
                </div>
                <div class="mobile-actions">
                  <sl-button variant="secondary" size="small" @click=${() => page("/history")}>
                    <sl-icon slot="suffix" library="material" name="chevron_right"></sl-icon>
                    <span slot="suffix" class="visually-hidden"
                      >${getCopy("see-full-history")}</span
                    >
                  </sl-button>
                </div>`
            : nothing}
          <button
            type="button"
            aria-label=${getCopy("recent-table-title")}
            aria-expanded=${this._showCompletedV2 ? "true" : "false"}
            class="section-header-action caret"
            @click=${() => (this._showCompletedV2 = !this._showCompletedV2)}
          >
            <sl-icon
              style=${this._showCompletedV2 ? "" : "transform: rotate(270deg);"}
              library="material"
              name="arrow_drop_down"
            ></sl-icon>
          </button>
        </div>
        <div class="section-body ${this._showCompletedV2 ? "expanded" : ""}">
          <div class="section-body-inner">
            <history-table-v2
              .units=${units}
              .isMobile=${this._responsive.isMobileNarrow}
              .isCompactParties=${this._responsive.isCompact}
              .partiesColWidth=${this._partiesColWidth}
              @history-loaded=${() => this.requestUpdate()}
              @row-select=${(e: CustomEvent<Transaction>) => {
                this._currentTableType = TableType.History;
                this._showTransactionDialog = true;
                this._currentInteraction = e.detail;
              }}
            ></history-table-v2>
          </div>
        </div>
      </div>

      <transaction-view
        .isOpen=${this._showTransactionDialog}
        .transaction=${this._currentInteraction}
        .fromLink=${this._showsLinkTransaction()}
        .tableType=${this._currentTableType}
        .fromWatchList=${this._fromWatchList}
        .client=${this.client as any}
        .handleAccept=${this.handleAcceptTransaction.bind(this)}
        .handleReject=${this.handleRejectTransaction.bind(this)}
        .handleCollect=${this.handleCollect.bind(this)}
        @close-dialog=${() => {
          this._showTransactionDialog = false;
          this._currentInteraction = null;
          this._linkTransaction = null;
          this._currentTableType = TableType.Action;
          this._fromWatchList = false;
        }}
        @coupon-settled=${() => this._watchTableV2?.reloadCoupons()}
        @unwatch=${async (e: CustomEvent) => {
          try {
            const txId = e.detail?.id;
            if (!txId) return;
            // Through the table so this deletes the row's stored DB key and re-reads the store,
            // exactly as its own unwatch button does — one unwatch path, one set of guarantees.
            await this._watchTableV2?.unwatchRow(txId);
            this._showTransactionDialog = false;
            this._currentInteraction = null;
            this._fromWatchList = false;
          } catch (err) {
            console.error("Failed to unwatch transaction:", err);
          }
        }}
        @transaction-completed=${() => {
          // Capture ID before clearing to avoid stale reference
          const interactionId = this._currentInteraction?.id;
          this._showTransactionDialog = false;
          this.unytStore.refreshAfterAction({
            removeTransactionId: interactionId || "",
          });
          this._currentInteraction = null;
        }}
        @proposal-committed=${async (e: CustomEvent) => {
          const tx = e.detail;
          try {
            await this.handleCommitToProposal(tx);
          } catch {
            /* error already handled in handler */
          }
          this._showTransactionDialog = false;
          this._currentInteraction = null;
        }}
        @counter-proposal-initiated=${(e: CustomEvent) => {
          const tx = e.detail;
          // Use the same method as the row button - it works correctly
          // Don't close transaction dialog - it will clear _currentInteraction
          // The propose transfer modal will open on top, and user can close transaction dialog manually
          this.handleCounterProposal(tx);
        }}
        @proposal-rejected=${async (e: CustomEvent) => {
          const tx = e.detail;
          try {
            await this.handleRejectProposal(tx);
          } catch {
            /* error already handled in handler */
          }
          this._showTransactionDialog = false;
          this._currentInteraction = null;
        }}
        @commitment-accepted=${async (e: CustomEvent) => {
          const tx = e.detail;
          try {
            await this.handleAccept(tx);
          } catch {
            /* error already handled in handler */
          }
          this._showTransactionDialog = false;
          this._currentInteraction = null;
        }}
        @commitment-rejected=${async (e: CustomEvent) => {
          const tx = e.detail;
          try {
            await this.handleRejectProposal(tx);
          } catch {
            /* error already handled in handler */
          }
          this._showTransactionDialog = false;
          this._currentInteraction = null;
        }}
        @transaction-reclaimed=${async (e: CustomEvent) => {
          const tx = e.detail;
          try {
            await this.handleReclaimBalance(tx);
          } catch {
            /* error already handled in handler */
          }
          this._showTransactionDialog = false;
          this._currentInteraction = null;
        }}
        @receipt-created=${async (e: CustomEvent) => {
          const tx = e.detail;
          try {
            await this.handleReceipt(tx);
          } catch {
            /* error already handled in handler */
          }
          this._showTransactionDialog = false;
          this._currentInteraction = null;
        }}
        @act-on-agreement=${(e: CustomEvent) => {
          this._handleActOnAgreement(e.detail);
        }}
        @withdrawal-transfer-out=${this._onWithdrawalTransferOut}
        @withdrawal-dismiss=${async (e: CustomEvent) => {
          const tx = e.detail;
          const wrData = tx._withdrawalRequestData;
          try {
            await transferInRequestsDB.updateTransferInRequestStatus(wrData.id, "dismissed");
            this.unytStore.transferInRequests.refresh();
          } catch (err) {
            console.error("Failed to dismiss withdrawal request:", err);
          }
          this._showTransactionDialog = false;
        }}
        @transfer-out=${(e: CustomEvent) => {
          this._transferOutForRequest(e.detail as TransferInRequest);
          this._showTransactionDialog = false;
        }}
        @dismiss=${async (e: CustomEvent) => {
          const wr = e.detail as TransferInRequest;
          try {
            await transferInRequestsDB.updateTransferInRequestStatus(wr.id, "dismissed");
            this.unytStore.transferInRequests.refresh();
          } catch (err) {
            console.error("Failed to dismiss transfer-in request:", err);
          }
          this._showTransactionDialog = false;
          this._currentInteraction = null;
        }}
        @interaction-completed=${() => {
          this._historyTableV2?.refreshAll();
          this._watchTableV2?.refreshAll();
        }}
      ></transaction-view>
      <!-- <transaction-confirmation
        .isOpen=${this._showTransactionConfirmation}
        .transaction=${this._currentInteraction}
        .action=${this._currentAction}
        .units=${units}
        .client=${this.client as any}
        @close-dialog=${() => {
        this._showTransactionConfirmation = false;
        this._currentInteraction = null;
      }}
        @refresh=${() => {
        this._handleDialogClose();
        this.unytStore.transactions.refresh();
        // this.unytStore.pending.refresh();
        this.unytStore.history.refresh();
        this.unytStore.ledger.refresh();
        this.unytStore.creditLimit.refresh();
      }}
      ></transaction-confirmation> -->
      <transfer-credits
        .client=${this.client as any}
        .unytStore=${this.unytStore}
        .transactionMode=${this._transferCreditsMode}
        .prefill=${this._payRequestPrefill}
        .isOpen=${this._showTransferCredits}
        @transaction-created=${this._handleTransactionCreated}
        @close-dialog=${() => {
          if (!this._showTransferOutModal && !this._showTransferInModal) {
            this._handleDialogClose();
          }
        }}
        @open-transfer-out=${(e: Event) => {
          (e.currentTarget as HTMLElement).style.display = "none";
          this._showTransferCredits = false;
          this._showTransferOutModal = true;
        }}
        @open-transfer-in=${(e: Event) => {
          (e.currentTarget as HTMLElement).style.display = "none";
          this._showTransferCredits = false;
          this._showTransferInModal = true;
        }}
      ></transfer-credits>
      <propose-transfer
        .client=${this.client as any}
        .prefill=${this._tradePrefill}
        .isOpen=${this._showProposeTransfer}
        .previousProposalId=${this._currentInteraction?.id || null}
        .originalTransaction=${this._currentInteraction || null}
        @close-dialog=${this._handleDialogClose}
        @transaction-created=${this._handleTransactionCreated}
      ></propose-transfer>
      <rideshare-modal
        .isOpen=${this._showRideshareModal}
        @close-dialog=${this._handleDialogClose}
        @parked-spend-created=${() => {
          // Refresh history and transactions after parked spend is created
          this.unytStore.refreshAfterAction({ includeTransactions: true });
        }}
      >
      </rideshare-modal>
      <swap-hot-to-hf
        .client=${this.client as any}
        .swap=${this._reserveSwap.swap}
        .isOpen=${this._showSwapModal}
        @close-dialog=${this._handleDialogClose}
        @transaction-created=${this._handleTransactionCreated}
      ></swap-hot-to-hf>
      <transfer-out
        .client=${this.client as any}
        .unytStore=${this.unytStore}
        .isOpen=${this._showTransferOutModal}
        .prepopulatedData=${this._prepopulatedTransferOutData}
        @close-dialog=${() => {
          this._prepopulatedTransferOutData = null;
          this._currentTransferInRequestId = null;
          this._handleDialogClose();
        }}
        @parked-spend-created=${async () => {
          // Delete transfer-in request using stored ID
          if (this._currentTransferInRequestId) {
            try {
              await transferInRequestsDB.deleteTransferInRequest(this._currentTransferInRequestId);
              // Refresh the transfer-in requests store to update the UI
              this.unytStore.transferInRequests.refresh();
              this._currentTransferInRequestId = null;
            } catch (error) {
              console.error("Error deleting transfer-in request:", error);
            }
          }
          // Clear prepopulated data
          this._prepopulatedTransferOutData = null;
          // Refresh history and transactions after parked spend is created
          this.unytStore.refreshAfterAction({ includeTransactions: true });
        }}
      ></transfer-out>
      <transfer-in
        .client=${this.client as any}
        .unytStore=${this.unytStore}
        .isOpen=${this._showTransferInModal}
        @close-dialog=${this._handleDialogClose}
        @transfer-in-requested=${() => {
          // Refresh history and transactions after transfer-in request
          this.unytStore.refreshAfterAction();
        }}
      ></transfer-in>
      <structured-transaction
        .client=${this.client as any}
        .isOpen=${this._showStructuredDialog}
        .transactionRole=${this._transactionRole}
        .codeTemplate=${this._currentCodeTemplate}
        @close-dialog=${this._handleDialogClose}
      ></structured-transaction>

      <!-- <select-structured-transaction
        .client=${this.client as any}
        .isOpen=${this._showSelectStructuredDialog}
        @close-dialog=${this._handleDialogClose}
        @template-selected=${() => {
        // this._handleStructuredTransaction(e.detail);
      }}
      ></select-structured-transaction> -->
      <agreement-actions
        .client=${this.client as any}
        .isOpen=${this._showAgreementActions}
        .mode=${this._agreementMode}
        @close-dialog=${() => {
          this._showAgreementActions = false;
          this._agreementMode = null;
        }}
        @act-on-agreement=${(e: CustomEvent) => {
          this._handleActOnAgreement(e.detail);
        }}
      ></agreement-actions>
      <act-on-agreement
        .client=${this.client as any}
        .prefill=${this._agreementPrefill}
        .isOpen=${this._showActOnAgreement}
        .unytStore=${this.unytStore}
        .currentActOn=${this._currentActOn}
        .currentInteraction=${this._currentInteraction}
        @agreement-act-submitted=${(e: CustomEvent) => {
          this._showActOnAgreement = false;
          this.unytStore.refreshAfterAction({
            removeTransactionId: e.detail?.iAmExecutor
              ? this._currentActOn?.agreement.id || ""
              : undefined,
            includeTransactions: true,
          });
        }}
        @close-dialog=${this._handleDialogClose}
      ></act-on-agreement>
    `;
  }

  /** A claim coupon's actions in the action list, on its desktop row and its mobile card. Claim
   * opens the claim page; the row leaves the list once the coupon is redeemed or dismissed. */
  private _renderClaimableActions(ci: ClaimableWatchItem) {
    const tx = ci.transaction;
    if (ci.expired) return this._renderExpiredCouponTag(tx);
    return html`
      <sl-tooltip content=${getCopy("view-claim-info")} placement="top">
        <sl-button
          class="action-button-icon-only"
          size="small"
          variant="transparent"
          @click=${(e: Event) => {
            e.preventDefault();
            e.stopPropagation();
            this._showTransactionDialog = true;
            this._currentInteraction = tx;
          }}
        >
          <sl-icon
            library="material"
            style="color: var(--sl-color-primary-600)"
            name="search"
            slot="prefix"
          ></sl-icon>
          ${getCopy("view-details")}
        </sl-button>
      </sl-tooltip>
      <sl-tooltip content=${getCopy("claim")} placement="top">
        <sl-button
          class="action-button-icon-only"
          size="small"
          variant="transparent"
          @click=${(e: Event) => {
            e.preventDefault();
            e.stopPropagation();
            fireAndForget(
              this._watchTableV2.claimCouponById(tx.id),
              "transactions-view: claim coupon"
            );
          }}
        >
          <sl-icon
            library="material"
            style="color: var(--sl-color-primary-600)"
            name="box-arrow-up-right"
            slot="prefix"
          ></sl-icon>
          ${getCopy("claim")}
        </sl-button>
      </sl-tooltip>
    `;
  }

  /** An expired coupon keeps its row, so it can still be opened and dismissed, but it can no longer
   * be claimed. The tag opens Interaction Details, so a keyboard still reaches Dismiss. */
  private _renderExpiredCouponTag(tx: Transaction) {
    return html`
      <sl-tooltip content=${getCopy("view-details")} placement="top">
        <button
          type="button"
          class="coupon-expired-open"
          @click=${(e: Event) => {
            e.preventDefault();
            e.stopPropagation();
            this._showTransactionDialog = true;
            this._currentInteraction = tx;
          }}
        >
          <sl-tag size="small" variant="warning">${getCopy("coupon-expired-tag")}</sl-tag>
        </button>
      </sl-tooltip>
    `;
  }

  private _renderClaimableCard(ci: ClaimableWatchItem, units: Record<number, UnitDetail>) {
    const tx = ci.transaction;
    const earliest = getEarliestTransaction(tx);
    return html`
      <div
        class="interaction-card"
        @click=${(e: Event) => {
          if ((e.target as Element).closest("sl-button")) return;
          this._showTransactionDialog = true;
          this._currentInteraction = tx;
        }}
      >
        <div class="card-left">
          <div class="card-row-1">
            <div class="identicon-outer">
              <identicon-component
                pubkey=${earliest.id}
                size="20"
                avatarType="discs"
                .shape=${getInteractionType(earliest) === "agreement" &&
                !isTransferInteraction(earliest)
                  ? "square"
                  : "diamond"}
              ></identicon-component>
            </div>
            ${renderInteractionTypeStageDirection(earliest, TableType.Action)}
          </div>
          <div class="card-row-2">
            <span class="parties">${renderParties(tx, true)}</span>
            <span class="pipe-sep">|</span>
            <span class="amounts"
              >${formatAmount(transactionForHistoryParentAmount(tx), units, TableType.Action)}</span
            >
            <span class="pipe-sep">|</span>
            <span class="time">${renderDate(tx.timestamp)}</span>
          </div>
        </div>
        <div class="card-right">
          <div class="card-actions">${this._renderClaimableActions(ci)}</div>
        </div>
      </div>
    `;
  }

  private _handleTrade() {
    if (migrationModeService.guardAction()) return;
    this._showProposeTransfer = true;
  }

  private _handlePay() {
    if (migrationModeService.guardAction()) return;
    this._transferCreditsMode = "pay";
    this._showTransferCredits = true;
  }

  private _handleRequest() {
    if (migrationModeService.guardAction()) return;
    this._transferCreditsMode = "request";
    this._showTransferCredits = true;
  }

  private _handleRideshare() {
    if (migrationModeService.guardAction()) return;
    this._showRideshareModal = true;
  }

  private _handleSwap() {
    if (migrationModeService.guardAction()) return;
    this._showSwapModal = true;
  }

  private _renderSwapButton() {
    const swap = this._reserveSwap.swap;
    if (!swap) return html``;
    const globalUnitsResult = this.unytStore?.globalUnits?.get();
    const units =
      globalUnitsResult?.status === "completed" ? (globalUnitsResult.value as UnitDetail[]) : [];
    const debitUnit = unitByIndex(swap.units.debit_unit_index, units);
    const creditUnit = unitByIndex(swap.units.credit_unit_index, units);
    if (!creditUnit || !debitUnit) return html``;
    const label = `Swap ${debitUnit.unit_symbol} to ${creditUnit.unit_symbol}`;
    return html`
      <sl-tooltip
        hoist
        class="swap-btn-wrapper"
        content=${label}
        placement="top"
        .disabled=${!this._responsive.isTablet}
      >
        <sl-button class="swap-btn" @click=${this._handleSwap}>
          <sl-icon slot="prefix" library="material" name="arrow-left-right"></sl-icon>
          <span class="swap-btn-label">${label}</span>
          <span class="action-word">${getCopy("swap")}</span>
        </sl-button>
      </sl-tooltip>
    `;
  }

  public _handleTransferOut() {
    if (migrationModeService.guardAction()) return;
    this._showTransferOutModal = true;
  }

  public _handleTransferIn() {
    if (migrationModeService.guardAction()) return;
    this._showTransferInModal = true;
  }

  /** Open a transfer-out prefilled from a transfer-in request (the request
   * row's action button and the transaction-view modal's transfer-out both
   * route here). Chain-mutating, so it obeys the browse-only migration lock. */
  private _transferOutForRequest(wr: TransferInRequest): void {
    if (migrationModeService.guardAction()) return;
    const amountKeys = Object.keys(wr.amount || {});
    let unitIndex: number | undefined;
    let amountValue = "0";
    if (amountKeys.length > 0 && wr.amount) {
      const firstKey = amountKeys[0];
      if (firstKey !== undefined) {
        const parsedIndex = parseInt(firstKey);
        if (!isNaN(parsedIndex)) {
          unitIndex = parsedIndex;
          amountValue = ((wr.amount as any)?.[firstKey] as string) || "0";
        }
      }
    }
    this._currentTransferInRequestId = wr.id;
    this._prepopulatedTransferOutData = {
      laneId: wr.lane_id || "global",
      amount: amountValue,
      withdrawToAddress: wr.mirroring_agent_address,
      withdrawContractAddress: wr.contract_address,
      ...(unitIndex !== undefined && { unitIndex }),
    };
    this._showTransferOutModal = true;
  }

  /** Open a transfer-out prefilled from a withdrawal request surfaced in the
   * transaction-view modal. Chain-mutating, so it obeys the browse-only lock. */
  private _transferOutForWithdrawal(wrData: {
    lane_id?: string;
    amount: Record<string, string>;
    requestor_address: string;
    contract_address: string;
  }): void {
    if (migrationModeService.guardAction()) return;
    this._prepopulatedTransferOutData = {
      laneId: wrData.lane_id || "global",
      amount: (Object.values(wrData.amount)[0] as string) || "0",
      withdrawToAddress: wrData.requestor_address,
      withdrawContractAddress: wrData.contract_address,
    };
    this._showTransferOutModal = true;
  }

  /** Render-site handler for the transaction-view modal's withdrawal
   * transfer-out event — unwraps the payload and routes to the guarded opener.
   * A bound field so the `@withdrawal-transfer-out` binding keeps `this`. */
  private _onWithdrawalTransferOut = (e: CustomEvent): void => {
    this._transferOutForWithdrawal(e.detail._withdrawalRequestData);
    this._showTransactionDialog = false;
  };

  private _handleDialogClose() {
    this._showTransferCredits = false;
    this._showProposeTransfer = false;
    this._showRideshareModal = false;
    this._showSwapModal = false;
    this._showStructuredDialog = false;
    this._showSelectStructuredDialog = false;
    this._showAgreementActions = false;
    this._showTransactionDialog = false;
    this._showTransactionConfirmation = false;
    this._showActOnAgreement = false;
    this._showTransferOutModal = false;
    this._showTransferInModal = false;
    this._toastMessage = null;
    this._currentInteraction = null;
    this._currentAction = null;
    this._currentTableType = TableType.Action;
    this._fromWatchList = false;
    this._payRequestPrefill = null;
    this._tradePrefill = null;
    this._agreementPrefill = null;
    this._linkTransaction = null;
  }

  formOpen(): boolean {
    return (
      this._showTransferCredits ||
      this._showProposeTransfer ||
      this._showActOnAgreement ||
      this._showAgreementActions ||
      this._showSwapModal ||
      this._showTransferOutModal ||
      this._showTransferInModal ||
      this._showStructuredDialog ||
      this._showRideshareModal
    );
  }

  showsLink(): boolean {
    return (
      (this._showTransferCredits && this._payRequestPrefill !== null) ||
      (this._showProposeTransfer && this._tradePrefill !== null) ||
      (this._showActOnAgreement && this._agreementPrefill !== null) ||
      (this._showTransactionDialog && this._showsLinkTransaction())
    );
  }

  private _showsLinkTransaction(): boolean {
    return this._linkTransaction !== null && this._currentInteraction === this._linkTransaction;
  }

  /** Pay, request and trade read their prefill in the update that opens them, so each prefill is
   * set with its `isOpen`. */
  openLink(link: OpenLink): LinkOpening {
    if (this.formOpen()) return "form-open";
    if (link.form !== "view" && migrationModeService.guardAction()) return "refused";
    this._showTransactionDialog = false;
    this._currentInteraction = null;
    this._currentTableType = TableType.Action;
    this._fromWatchList = false;
    switch (link.form) {
      case "pay":
      case "request":
        this._transferCreditsMode = link.form;
        this._payRequestPrefill = link.prefill;
        this._showTransferCredits = true;
        break;
      case "trade":
        this._tradePrefill = link.prefill;
        this._showProposeTransfer = true;
        break;
      case "agreement":
        this._agreementPrefill = link.prefill;
        this._showActOnAgreement = true;
        break;
      case "view":
        this._linkTransaction = link.transaction;
        this._currentInteraction = link.transaction;
        this._showTransactionDialog = true;
        break;
    }
    return "opened";
  }

  private async autoProcessTransaction(transaction: Transaction) {
    if (!this._autoCompleteEnabled) return;
    if (this._autoProcessing.has(transaction.id)) return;
    if (this._autoProcessingFailed.has(transaction.id)) return;

    // Only auto-process completely loaded transactions
    if (transaction.completeness === "Incomplete" || transaction.completeness === "Unverified") {
      return;
    }

    this._autoProcessing.add(transaction.id);
    this.requestUpdate();

    // Delay 5 seconds before auto-processing to give the user time to act
    await new Promise(resolve => setTimeout(resolve, 5000));

    // Re-check guards after the delay — also bail if component unmounted
    if (!this.isConnected || !this._autoCompleteEnabled) {
      this._autoProcessing.delete(transaction.id);
      return;
    }

    // Save current toast state so inner handler errors don't show UI notifications
    const savedToast = this._toastMessage;
    const savedToastVariant = this._toastMessageVariant;

    try {
      const isAccept = isDetailsVariant(transaction.details, "Accept");
      const isReject = isDetailsVariant(transaction.details, "Reject");

      if (isAccept) {
        // Only the receiver (Incoming) should auto-receipt. If this user is the
        // debtor (Outgoing), remove the stale action item and bail out.
        const myKey = connectionService.client?.myPubKey
          ? (connectionService.myPubKeyB64 ?? "")
          : null;
        if (
          myKey &&
          isCreditOrDebit(transaction, myKey) !== "credit" &&
          getInteractionCategory(transaction) !== "trade"
        ) {
          this.unytStore.refreshAfterAction({
            removeTransactionId: transaction.id,
            includeTransactions: true,
          });
          return;
        }
        const ok = await this.handleReceipt(transaction, true);
        if (!ok) throw new Error("auto-process receipt failed");
        this._toastVariant = "success";
        this._showToast = transaction.id;
        this._transactionToast = getCopy("auto-collected");
        await new Promise(resolve => setTimeout(resolve, 1500));
      } else if (isReject) {
        const ok = await this.handleReclaimBalance(transaction, true);
        if (!ok) throw new Error("auto-process reclaim failed");
        this._toastVariant = "success";
        this._showToast = transaction.id;
        this._transactionToast = getCopy("auto-reclaimed");
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
      // Transaction will be removed by the handler methods
    } catch (error) {
      // Suppress UI error notifications for auto-complete failures;
      // restore any prior toast and only log a warning to the console.
      this._toastMessage = savedToast;
      this._toastMessageVariant = savedToastVariant;
      console.warn("Auto-processing failed:", error);
      this._autoProcessingFailed.add(transaction.id);
    } finally {
      this._autoProcessing.delete(transaction.id);
      if (this.isConnected) this.requestUpdate();
    }
  }

  private async _handleActOnAgreement(info: ActOnData) {
    // console.log("Acting on agreement:", info);
    this._handleDialogClose();
    await new Promise(resolve => setTimeout(resolve, 1));
    this._showActOnAgreement = true;
    this._currentActOn = info;
    // Handle the action on the agreement here
    // This could involve sending a transaction, updating the UI, etc.
    // For now, just log it
    // console.log("Agreement acted upon:", info);
  }

  // private async _handleStructuredTransaction(codeTemplate: CodeTemplate) {
  // console.log("Handling structured transaction with code template:", codeTemplate);
  //   this._handleDialogClose();

  //   // add code template id to recent history
  //   recentAgreementsDB.useAgreement(codeTemplate);

  //   this.currentCodeTemplate = codeTemplate;
  //   await new Promise(resolve => setTimeout(resolve, 1));
  //   this.showStructuredDialog = true;
  // console.log("Opening structured transaction dialog");
  // }

  // private _handleSelectStructuredTransaction() {
  //   this._handleDialogClose();
  //   this.showSelectStructuredDialog = true;
  // }

  private _handleSelectAgreementActions(mode: "send" | "collect" | "execute" | null = null) {
    this._agreementMode = mode;
    this._showAgreementActions = true;
  }

  private async _handleTransactionCreated(event: CustomEvent) {
    // console.log("Transaction created event received:", event.detail);
    this._showTransferCredits = false;
    this._showProposeTransfer = false;

    // Show toast message for counter proposals
    if (event.detail.modal === "counter-proposal") {
      this._toastVariant = "success";
      this._transactionToast = getCopy("countered");
      this._showToast = event.detail.id || true;
      this._currentInteraction = null;
      setTimeout(() => {
        this._showToast = false;
        this._transactionToast = null;
        this._toastVariant = "success";
      }, 2000);

      // Remove the original proposal from actionable transactions and refresh
      if (event.detail.originalProposalId) {
        this.unytStore.refreshAfterAction({
          removeTransactionId: event.detail.originalProposalId,
          includeTransactions: true,
        });
      } else {
        this.unytStore.refreshAfterAction();
      }
    }

    if (event.detail.modal === "spend") {
      this.unytStore.refreshAfterAction();
    }

    if (event.detail.modal === "proposal") {
      this.unytStore.refreshAfterAction();
    }

    if (event.detail.modal === "swap") {
      this.unytStore.refreshAfterAction();
    }
  }

  /**
   * Detect when a "Link does not exist" error persists after service-layer
   * retries, meaning the notification link has been permanently consumed.
   */
  /** Show a success toast on a specific transaction row with a fallback auto-clear. */
  private _setToast(transactionId: string, label: string, durationMs = 3000) {
    this._toastVariant = "success";
    this._transactionToast = label;
    this._showToast = transactionId;
    if (this._toastTimeout) clearTimeout(this._toastTimeout);
    this._toastTimeout = setTimeout(() => {
      this._showToast = false;
      this._transactionToast = null;
      this._toastVariant = "success";
      this._toastTimeout = null;
    }, durationMs);
  }

  /** Any action is running, so every action control is inert. `loading` on a
   * Shoelace button only spins; `disabled` is what refuses the click. */
  private get _busy(): boolean {
    return this._processingId != null || this._deletingId != null;
  }

  /** Refuse an action that contends with one already running, and say so. */
  private _refuseWhileBusy(transaction: Transaction, fromAutoProcess = false): boolean {
    const autoRunning = !fromAutoProcess && this._autoProcessing.has(transaction.id);
    if (!this._busy && !autoRunning) return false;
    if (!fromAutoProcess) {
      this._toastMessageVariant = "warning";
      this._toastMessage = [getCopy("action-already-running"), ""];
    }
    return true;
  }

  /** Drop the stale row for an action that was already made, and say so. */
  private _reportAlreadyHandled(transaction: Transaction): void {
    console.warn("Already handled, removing stale action item:", transaction.id);
    this._toastMessageVariant = "warning";
    this._toastMessage = [getCopy("already-handled"), ""];
    this._autoProcessingFailed.delete(transaction.id);
    this.unytStore.refreshAfterAction({
      removeTransactionId: transaction.id,
      includeTransactions: true,
    });
  }

  async handleCollect(transaction: Transaction): Promise<boolean> {
    if (this._refuseWhileBusy(transaction)) return false;
    this._processingId = transaction.id;
    try {
      await transactionService.create_collect_from_rave(transaction);
      this._toastVariant = "success";
      this._transactionToast = getCopy("collected");
      this._showToast = transaction.id;
      await new Promise(resolve => setTimeout(resolve, 1000));
      this.unytStore.refreshAfterAction({
        removeTransactionId: transaction.id,
      });
      return true;
    } catch (error) {
      if (isAlreadyHandled(error)) {
        this._reportAlreadyHandled(transaction);
        return false;
      }
      if (isTimeoutError(error)) {
        const parentId = transaction.id;
        void this.handleActionTimeout({
          actionLabel: "collect",
          transactionId: parentId,
          matchFn: tx => tx.tx_type === "Receipt" && tx.history?.some(h => h.id === parentId),
          error: error as Error,
        });
      } else {
        console.error("Error collecting RAVE:", error);
        const extracted = extractErrorMessage(error);
        this._toastMessage = extracted ? extracted : [String(error), String(error)];
      }
      return false;
    } finally {
      this._processingId = null;
    }
  }

  async _handleAcceptAll() {
    this._continueToAcceptAll = true;
    const transactionsResult = this.unytStore.transactions.get();
    const interactions =
      transactionsResult.status == "completed" ? (transactionsResult.value as Transaction[]) : [];
    for (const tx of interactions) {
      // @ts-ignore
      if (this._continueToAcceptAll === false) {
        break;
      }
      if (!this.isConnected) break;
      try {
        // Determine action based on tx_type and details
        if (tx.tx_type === TransactionType.RAVE) {
          // Check if user is receiver (can collect)
          const { receivers } = getSpendersAndReceivers(tx);
          const myPubKey = connectionService.client?.myPubKey;
          if (myPubKey && receivers.includes(encodeHashToBase64(myPubKey))) {
            const ok = await this.handleCollect(tx);
            if (!ok) {
              console.warn("handleCollect failed in accept-all for tx:", tx.id);
              break;
            }
          }
        } else if (tx.tx_type === TransactionType.GroupedParked) {
          // Check required_action for GroupedParked
          const groupedParkedDetails = (
            tx.details as {
              GroupedParked: {
                attached_transactions: Transaction[];
                required_action: AgreementRequiredAction;
              };
            }
          ).GroupedParked;
          const requiredAction = groupedParkedDetails.required_action;
          if (requiredAction === AgreementRequiredAction.AcceptPayingParkedInvoice) {
            // This would trigger the act-on-agreement flow
            this._currentInteraction = tx;
            const agreementId = getAgreementIdFromTransaction(tx);
            if (!agreementId) {
              console.error("Cannot get agreement ID from GroupedParked transaction:", tx);
              continue;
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
              this._currentActOn = {
                agreement: agreement,
                role: roleObject,
              };
              this._showActOnAgreement = true;
              break;
            } catch (err) {
              console.error("Failed to load agreement for accept-all GroupedParked:", err);
              break;
            }
          }
        } else if (tx.tx_type === TransactionType.Commitment) {
          const ok = await this.handleAcceptTransaction(tx);
          if (!ok) {
            console.warn("handleAcceptTransaction failed in accept-all for tx:", tx.id);
            break;
          }
        } else if (tx.tx_type === TransactionType.Proposal) {
          await this.handleCommitToProposal(tx);
          if (!this.isConnected) break;
        } else {
          // console.log("Skipping transaction in accept all, no action available:", tx);
        }
      } catch (error) {
        console.error("Error accepting transaction in accept all:", error);
        // Stop the loop on error
        this._continueToAcceptAll = false;
        break;
      }
    }
    this._continueToAcceptAll = false;
  }

  private async handleActionTimeout(opts: {
    actionLabel: string;
    transactionId: string | null;
    matchFn: (tx: Transaction) => boolean;
    error: Error;
  }): Promise<void> {
    const { actionLabel, transactionId, matchFn, error } = opts;

    try {
      this._handleDialogClose();
      this._toastMessage = [getCopy("action-timeout-verifying"), error.message];
      if (transactionId) this._timeoutPollingId = transactionId;

      await new Promise(resolve => setTimeout(resolve, 5000));
      if (!this.isConnected) return;

      transactionService.invalidateTransactionCache(transactionId ?? undefined);
      const historyResult = await transactionService.getHistorySafe({ per_page: 10 });
      const found = historyResult.items.find(matchFn);

      if (found) {
        this._timeoutPollingId = null;
        this._toastMessage = null;
        this._toastVariant = "success";
        this._transactionToast = getCopy("action-timeout-verified");
        this._showToast = transactionId || false;
        await new Promise(resolve => setTimeout(resolve, 1000));
        this.unytStore.refreshAfterAction({
          removeTransactionId: transactionId ?? undefined,
          includeTransactions: true,
        });
        return;
      }

      await new Promise(resolve => setTimeout(resolve, 30_000));
      if (!this.isConnected) return;

      transactionService.invalidateTransactionCache(transactionId ?? undefined);
      const recheckResult = await transactionService.getHistorySafe({ per_page: 10 });
      const recheckFound = recheckResult.items.find(matchFn);

      if (recheckFound) {
        this._timeoutPollingId = null;
        this._toastMessage = null;
        this._toastVariant = "success";
        this._transactionToast = getCopy("action-timeout-verified");
        this._showToast = transactionId || false;
        await new Promise(resolve => setTimeout(resolve, 1000));
        this.unytStore.refreshAfterAction({
          removeTransactionId: transactionId ?? undefined,
          includeTransactions: true,
        });
        return;
      }

      this._toastMessage = [getCopy("action-timeout-unverified"), String(error)];
      this._timeoutPollingId = null;
      this._continueToAcceptAll = false;

      setTimeout(() => {
        if (this.isConnected) {
          this.unytStore.refreshAfterAction({ includeTransactions: true });
        }
      }, 60_000);
    } catch (verifyError) {
      console.error(`Timeout verification failed for ${actionLabel}:`, verifyError);
      this._toastMessage = [getCopy("action-timeout-unverified"), String(error)];
      this._timeoutPollingId = null;

      setTimeout(() => {
        if (this.isConnected) {
          this.unytStore.refreshAfterAction({ includeTransactions: true });
        }
      }, 60_000);
    }
  }

  async handleAcceptTransaction(transaction: Transaction): Promise<boolean> {
    if (this._refuseWhileBusy(transaction)) return false;
    this._processingId = transaction.id;
    try {
      // console.log("Accepting transaction:", transaction);
      await transactionService!.acceptTransaction(transaction);
      // console.log("Transaction accepted successfully");
      this._toastVariant = "success";
      this._transactionToast = getCopy("accepted");
      this._showToast = transaction.id;
      await new Promise(resolve => setTimeout(resolve, 1000));
      this.unytStore.refreshAfterAction({
        removeTransactionId: transaction.id,
      });
      return true;
    } catch (error) {
      if (isAlreadyHandled(error)) {
        this._reportAlreadyHandled(transaction);
        return false;
      }
      if (isTimeoutError(error)) {
        const parentId = transaction.id;
        const expectedType = transaction.tx_type === "Proposal" ? "Commitment" : "Accept";
        void this.handleActionTimeout({
          actionLabel: "acceptTransaction",
          transactionId: parentId,
          matchFn: tx => tx.tx_type === expectedType && tx.history?.some(h => h.id === parentId),
          error: error as Error,
        });
      } else {
        const extracted = extractErrorMessage(error);
        this._toastMessage = extracted ? extracted : [String(error), String(error)];
      }
      return false;
    } finally {
      this._processingId = null;
    }
  }

  async handleRejectTransaction(transaction: Transaction) {
    if (this._refuseWhileBusy(transaction)) return;
    this._deletingId = transaction.id;
    try {
      // console.log("Rejecting transaction:", transaction);
      await transactionService!.rejectTransaction(transaction);
      // console.log("Transaction rejected successfully");
      this._toastVariant = "danger";
      this._transactionToast = getCopy("rejected");
      this._showToast = transaction.id;
      await new Promise(resolve => setTimeout(resolve, 1000));
      this.unytStore.refreshAfterAction({
        removeTransactionId: transaction.id,
      });
    } catch (error) {
      if (isAlreadyHandled(error)) {
        this._reportAlreadyHandled(transaction);
      } else if (isTimeoutError(error)) {
        this._toastMessage = [getCopy("action-timeout-retry-dismiss"), (error as Error).message];
      } else {
        const extracted = extractErrorMessage(error);
        this._toastMessage = extracted ? extracted : [String(error), String(error)];
      }
    } finally {
      this._deletingId = null;
    }
  }

  async handleReclaimBalance(transaction: Transaction, fromAutoProcess = false): Promise<boolean> {
    if (this._refuseWhileBusy(transaction, fromAutoProcess)) return false;
    this._processingId = transaction.id;
    try {
      await transactionService!.reclaimBalance(transaction);
      this._toastVariant = "success";
      this._transactionToast = getCopy("reclaimed");
      this._showToast = transaction.id;
      await new Promise(resolve => setTimeout(resolve, 1000));
      this.unytStore.refreshAfterAction({
        removeTransactionId: transaction.id,
      });
      return true;
    } catch (error) {
      if (isAlreadyHandled(error)) {
        this._reportAlreadyHandled(transaction);
        return false;
      }
      if (isTimeoutError(error)) {
        const parentId = transaction.id;
        void this.handleActionTimeout({
          actionLabel: "reclaimBalance",
          transactionId: parentId,
          matchFn: tx => tx.tx_type === "Reclaim" && tx.history?.some(h => h.id === parentId),
          error: error as Error,
        });
      } else {
        const extracted = extractErrorMessage(error);
        this._toastMessage = extracted ? extracted : [String(error), String(error)];
      }
      return false;
    } finally {
      this._processingId = null;
    }
  }

  async handleCommitToProposal(transaction: Transaction) {
    if (this._refuseWhileBusy(transaction)) return;
    this._processingId = transaction.id;
    try {
      await transactionService!.commitToProposal(transaction.id);
      this._toastVariant = "success";
      this._transactionToast = getCopy("committed");
      this._showToast = transaction.id;
      await new Promise(resolve => setTimeout(resolve, 1000));
      this.unytStore.refreshAfterAction({
        removeTransactionId: transaction.id,
      });
    } catch (error) {
      if (isAlreadyHandled(error)) {
        this._reportAlreadyHandled(transaction);
        return;
      }
      if (isTimeoutError(error)) {
        const parentId = transaction.id;
        void this.handleActionTimeout({
          actionLabel: "commitToProposal",
          transactionId: parentId,
          matchFn: tx => tx.tx_type === "Commitment" && tx.history?.some(h => h.id === parentId),
          error: error as Error,
        });
      } else {
        const extracted = extractErrorMessage(error);
        this._toastMessage = extracted ? extracted : [String(error), String(error)];
      }
    } finally {
      this._processingId = null;
    }
  }

  async handleCounterProposal(transaction: Transaction) {
    if (this._refuseWhileBusy(transaction)) return;
    this._processingId = transaction.id;
    try {
      // console.log("Creating counter proposal for:", transaction);
      // Open the propose transfer modal with the current proposal as context
      this._currentInteraction = transaction;
      this._showProposeTransfer = true;
    } catch (error) {
      // console.error("Error opening counter proposal:", error);
      const extracted = extractErrorMessage(error);
      this._toastMessage = extracted ? extracted : [String(error), String(error)];
    } finally {
      this._processingId = null;
    }
  }

  async handleRejectProposal(transaction: Transaction) {
    if (this._refuseWhileBusy(transaction)) return;
    this._deletingId = transaction.id;
    try {
      // console.log("Rejecting proposal:", transaction);
      await transactionService!.rejectProposal(transaction.id);
      // console.log("Proposal rejected successfully");
      this._toastVariant = "danger";
      this._transactionToast = getCopy("rejected");
      this._showToast = transaction.id;
      await new Promise(resolve => setTimeout(resolve, 1000));
      this.unytStore.refreshAfterAction({
        removeTransactionId: transaction.id,
      });
    } catch (error) {
      if (isAlreadyHandled(error)) {
        this._reportAlreadyHandled(transaction);
      } else if (isTimeoutError(error)) {
        const parentId = transaction.id;
        void this.handleActionTimeout({
          actionLabel: "rejectProposal",
          transactionId: parentId,
          matchFn: tx => tx.tx_type === "Reject" && tx.history?.some(h => h.id === parentId),
          error: error as Error,
        });
      } else {
        const extracted = extractErrorMessage(error);
        this._toastMessage = extracted ? extracted : [String(error), String(error)];
      }
    } finally {
      this._deletingId = null;
    }
  }

  async handleAccept(transaction: Transaction): Promise<boolean> {
    if (this._refuseWhileBusy(transaction)) return false;
    this._processingId = transaction.id;
    try {
      // console.log("Accepting commitment:", transaction);
      await transactionService!.create_accept(transaction.id);
      this._toastVariant = "success";
      this._transactionToast = getCopy("accepted");
      this._showToast = transaction.id;
      await new Promise(resolve => setTimeout(resolve, 1000));
      this.unytStore.refreshAfterAction({
        removeTransactionId: transaction.id,
      });
      return true;
    } catch (error) {
      if (isAlreadyHandled(error)) {
        this._reportAlreadyHandled(transaction);
        return false;
      }
      if (isTimeoutError(error)) {
        const parentId = transaction.id;
        void this.handleActionTimeout({
          actionLabel: "accept",
          transactionId: parentId,
          matchFn: tx => tx.tx_type === "Accept" && tx.history?.some(h => h.id === parentId),
          error: error as Error,
        });
      } else {
        const extracted = extractErrorMessage(error);
        this._toastMessage = extracted ? extracted : [String(error), String(error)];
      }
      return false;
    } finally {
      this._processingId = null;
    }
  }

  async handleReceipt(transaction: Transaction, fromAutoProcess = false): Promise<boolean> {
    if (this._refuseWhileBusy(transaction, fromAutoProcess)) return false;
    this._processingId = transaction.id;
    try {
      // console.log("Creating receipt for accept:", transaction);
      await transactionService!.receipt(transaction.id);
      // console.log("Receipt created successfully");
      this._toastVariant = "success";
      this._transactionToast = getCopy("receipt");
      this._showToast = transaction.id;
      await new Promise(resolve => setTimeout(resolve, 1000));
      this.unytStore.refreshAfterAction({
        removeTransactionId: transaction.id,
      });
      return true;
    } catch (error) {
      if (isAlreadyHandled(error)) {
        this._reportAlreadyHandled(transaction);
        return false;
      }
      if (isTimeoutError(error)) {
        const parentId = transaction.id;
        void this.handleActionTimeout({
          actionLabel: "receipt",
          transactionId: parentId,
          matchFn: tx => tx.tx_type === "Receipt" && tx.history?.some(h => h.id === parentId),
          error: error as Error,
        });
      } else {
        const extracted = extractErrorMessage(error);
        this._toastMessage = extracted ? extracted : [String(error), String(error)];
      }
      return false;
    } finally {
      this._processingId = null;
    }
  }

  override async connectedCallback() {
    super.connectedCallback();
    this._hasConnected = true;
    this._unsubLocale = registerForLocaleRefresh(this);
    deepLinkService.attach(this);

    // Load auto-complete setting
    try {
      const settings = await agentSettingsDB.getSettings();
      this._autoCompleteEnabled = settings.autoCompleteTransactions ?? true;
    } catch (e) {
      console.warn("Failed to load auto-complete setting, defaulting to enabled:", e);
      this._autoCompleteEnabled = true;
    }

    // Listen for auto-complete setting changes
    window.addEventListener("auto-complete-changed", this._handleAutoCompleteChanged);

    this._watchThresholdHandler = () => {
      this._toastMessageVariant = "warning";
      this._toastMessage = [getCopy("watch-list-clear-recommendation"), ""];
    };
    document.addEventListener("watch-list-threshold-exceeded", this._watchThresholdHandler);

    this._setupResizeObserver();
    this._setupScrollBorder();

    this._unsubV2Refresh = this.unytStore.onAfterAction(() => {
      this._historyTableV2?.refreshAll();
    });
    this._unsubWatchV2Refresh = this.unytStore.onAfterAction(() => {
      this._watchTableV2?.refreshAll();
    });

    const transactionsResult = this.unytStore.transactions.get();

    if (this._minLoadElapsedTimer != null) {
      clearTimeout(this._minLoadElapsedTimer);
      this._minLoadElapsedTimer = null;
    }

    if (transactionsResult.status === "completed") {
      this._minLoadElapsed = true;
    } else {
      this._minLoadElapsedTimer = window.setTimeout(() => {
        this._minLoadElapsedTimer = null;
        this._minLoadElapsed = true;
        this.requestUpdate();
      }, 500) as unknown as ReturnType<typeof setTimeout>;
    }
  }

  private _setupResizeObserver() {
    this._resizeObserver = new ResizeObserver(entries => {
      for (const entry of entries) {
        const content = entry.target as HTMLElement;
        const containerId = content.id.replace("-content", "-gliding-container");
        const container = this.shadowRoot?.getElementById(containerId);
        if (container) {
          container.style.height = `${content.offsetHeight}px`;
        }
      }
    });
  }

  private _setupPartiesColObserver() {
    const partiesCol = this.shadowRoot?.querySelector(
      ".action-list-table th.c4, .history-table th.c4"
    );
    if (!partiesCol || partiesCol === this._partiesColObserved) return;
    if (this._partiesColObserved)
      this._partiesColResizeObserver?.unobserve(this._partiesColObserved);
    this._partiesColObserved = partiesCol;
    if (!this._partiesColResizeObserver) {
      this._partiesColResizeObserver = new ResizeObserver(entries => {
        if (!this.isConnected) return;
        for (const entry of entries) {
          const w = (entry.target as HTMLElement).offsetWidth;
          const next = w > 0 ? w : null;
          if (this._partiesColWidth !== next) this._partiesColWidth = next;
        }
      });
    }
    this._partiesColResizeObserver.observe(partiesCol);
    // const w = (partiesCol as HTMLElement).offsetWidth;
    // this._partiesColWidth = w > 0 ? w : null;
  }

  private _syncDropdownWidth(e: Event) {
    const dd = e.target as HTMLElement;
    const btn = dd.querySelector("sl-button") as HTMLElement;
    const panel = dd.shadowRoot?.querySelector('[part="panel"]') as HTMLElement;
    if (!btn || !panel) return;
    dd.style.minWidth = "";
    dd.style.removeProperty("--dd-sync-w");
    requestAnimationFrame(() => {
      const panelW = panel.scrollWidth;
      const btnW = btn.offsetWidth;
      const maxW = Math.max(panelW, btnW);
      dd.style.minWidth = maxW + "px";
      dd.style.setProperty("--dd-sync-w", maxW + "px");
    });
  }

  override updated() {
    // Activate spin when data says "should spin" -- deferred to avoid change-in-update warning.
    if (this._actionShouldSpin && !this._actionSpinActive) {
      queueMicrotask(() => {
        this._actionSpinActive = true;
      });
    }
    if (this._historyV2ShouldSpin && !this._historyV2SpinActive) {
      queueMicrotask(() => {
        this._historyV2SpinActive = true;
      });
    }
    if (this._watchV2ShouldSpin && !this._watchV2SpinActive) {
      queueMicrotask(() => {
        this._watchV2SpinActive = true;
      });
    }

    if (this._actionableContent) this._resizeObserver?.observe(this._actionableContent);
    if (this._hasConnected && !this._responsive.isMobileNarrow) this._setupPartiesColObserver();
    // Defer to avoid Lit "change-in-update" warning: refresh triggers signal update → re-render
    if (this._hasConnected && connectionService.unytStore) {
      queueMicrotask(() => this.firstRefreshHistory());
    }
    requestAnimationFrame(() => {
      if (this.renderRoot) adjustSmartEllipsis(this.renderRoot as ShadowRoot);
    });
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._hasConnected = false;
    if (this._minLoadElapsedTimer != null) {
      clearTimeout(this._minLoadElapsedTimer);
      this._minLoadElapsedTimer = null;
    }
    this._unsubLocale?.();
    this._unsubV2Refresh?.();
    this._unsubWatchV2Refresh?.();
    if (this._toastTimeout) {
      clearTimeout(this._toastTimeout);
      this._toastTimeout = null;
    }
    window.removeEventListener("auto-complete-changed", this._handleAutoCompleteChanged);
    deepLinkService.detach(this);
    if (this._watchThresholdHandler) {
      document.removeEventListener("watch-list-threshold-exceeded", this._watchThresholdHandler);
      this._watchThresholdHandler = null;
    }
    this._teardownScrollBorder();
    this._resizeObserver?.disconnect();
    if (this._partiesColObserved) {
      this._partiesColResizeObserver?.unobserve(this._partiesColObserved);
      this._partiesColObserved = null;
    }
    this._partiesColResizeObserver?.disconnect();
    this._partiesColResizeObserver = null;
    this._partiesColWidth = null;
  }

  private _findScrollContainer(): HTMLElement | null {
    let el: Element | null = this;
    while (el) {
      if (el.parentNode instanceof ShadowRoot) {
        el = (el.parentNode as ShadowRoot).host;
      } else {
        el = el.parentElement;
      }
      if (!el) break;
      const cs = getComputedStyle(el);
      if (cs.overflowY === "auto" || cs.overflowY === "scroll") {
        return el as HTMLElement;
      }
    }
    return null;
  }

  private _setupScrollBorder() {
    requestAnimationFrame(() => {
      this._scrollContainer = this._findScrollContainer();
      if (!this._scrollContainer) return;
      this._boundScrollHandler = () => this._updateScrollBorder();
      this._scrollContainer.addEventListener("scroll", this._boundScrollHandler, { passive: true });
    });
  }

  private _teardownScrollBorder() {
    if (this._scrollContainer && this._boundScrollHandler) {
      this._scrollContainer.removeEventListener("scroll", this._boundScrollHandler);
    }
    this._scrollContainer = null;
    this._boundScrollHandler = null;
  }

  private _updateScrollBorder() {
    if (!this._scrollContainer) return;
    const row = this.shadowRoot?.querySelector(".account-overview-actions-row");
    if (!row) return;
    if (this._scrollContainer.scrollTop > 0) {
      row.classList.add("scrolled");
    } else {
      row.classList.remove("scrolled");
    }
  }

  private _handleAutoCompleteChanged = (e: Event) => {
    const customEvent = e as CustomEvent;
    this._autoCompleteEnabled = customEvent.detail.enabled;
  };
}
