import { AppClient, encodeHashToBase64 } from "@holochain/client";
// import { isWeaveContext } from "@theweave/api";
import { AsyncResult } from "@tnesh-stack/signals";
import { css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { getCopy } from "../../../copy/copy";
import { connectionService } from "../../../services";
import { LiveLitElement } from "../../../services/client/signal-store/store";
import { migrationModeService } from "../../../services/migration-mode-service";
import { TransactionService } from "../../../services/components/transaction-service";
import type { FilledAmount } from "../../../services/deep-link-amounts";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import type { UnitDetail } from "../../../types/lane";
import type { AmountUnitData, Transaction } from "../../../types/transactions";
import { isDecimalText, signedAmounts } from "../../../utils/decimal-text";
import { extractErrorMessage } from "../../../utils/formatters";
import { KeyboardSubmitController } from "../../../utils/keyboard-submit-controller";
import { LinkSubmitGuard } from "../../../utils/link-submit-guard";
import { isDetailsVariant } from "../../../utils/transaction-helpers";
import { watchedTransactionsDB } from "../../../services/db/watched-transactions-db";
import { fireAndForget } from "../../../utils/fire-and-forget";
import { validatePubkey } from "../../../utils/validation";
import "../../contacts/contact-label";
import "../../dropdowns/select-contact";
import type { SelectContact } from "../../dropdowns/select-contact";
import "../../dropdowns/select-unit";
import "../../error-message";
import "../../inputs/multi-amount-unit-input";
import type { AmountRow } from "../../inputs/multi-amount-unit-input";
import "../shared/link-agent-key";
import { renderLinkFormNotice } from "../shared/link-form-notice";

export type TradePrefill = {
  to?: string;
  give: FilledAmount[];
  get: FilledAmount[];
  memo?: string;
};

@customElement("propose-transfer")
export class ProposeTransfer extends LiveLitElement {
  @property({ type: Object }) client!: AppClient;
  @property({ type: Boolean }) isOpen: boolean = false;
  @property({ type: Boolean }) standalone: boolean = false;
  @property({ type: String }) previousProposalId: string | null = null; // For counter proposals
  @property({ type: Object }) originalTransaction: Transaction | null = null; // Original proposal transaction
  /** Applied once, when the form next opens, in place of its reset. */
  @property({ attribute: false }) prefill: TradePrefill | null = null;
  /** The prefill this open applied, so the form stays a link form until it closes. */
  @state() private _linkFill: TradePrefill | null = null;
  private _appliedPrefill: TradePrefill | null = null;
  private transactionService: TransactionService;
  @state() private counterparty: string = "";
  @state() private counterpartyFound: boolean = true;
  @state() private counterpartySaved: boolean = false;
  @state() private note: string = "";
  @state() private isSubmitting: boolean = false;
  @state() private toastMessage: [string, string] | null = null;
  @state() private transfers: AmountRow[] = [{ amount: "", unit: null, type: "debit" }];
  @state() private originalTransfers: AmountUnitData[] = []; // Original proposal amounts
  private get globalUnitsResult(): AsyncResult<UnitDetail[] | unknown> | undefined {
    return this._isConnected ? connectionService.unytStore?.globalUnits.get() : undefined;
  }
  @state() private _isConnected: boolean = false;
  @state() private hasEnoughUnits: boolean = true;
  @state() private addToWatchedItems: boolean = true;
  @state() private _isAlreadyTracked: boolean = false;

  constructor() {
    super();
    this.transactionService = new TransactionService();
  }

  private _keyboard = new KeyboardSubmitController(this, {
    isActive: () => this.isOpen && !this._linkFill,
    onSubmit: e => this.handleSubmit(e),
  });

  private _linkSubmit = new LinkSubmitGuard(this, () => this.handleSubmit());

  private _contactSavedHandler = (e: Event) => {
    const pubkey = (e as CustomEvent<{ pubkey?: string }>).detail?.pubkey?.trim();
    if (!pubkey || !this.isOpen) return;
    if (pubkey !== this.counterparty) {
      const picker = this.renderRoot.querySelector<SelectContact>("select-contact#contact-address");
      if (!picker) return;
      this.counterparty = pubkey;
      this.counterpartyFound = false;
      fireAndForget(
        picker.selectSaved(pubkey, () => this.isOpen && this.counterparty === pubkey),
        "look up saved recipient"
      );
    }
    this.counterpartySaved = true;
  };

  override connectedCallback() {
    super.connectedCallback();
    // if (isWeaveContext()) {
    //   this.isMobile = false;
    // }
    this._isConnected = true;
    document.addEventListener("contact-saved", this._contactSavedHandler);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._isConnected = false;
    document.removeEventListener("contact-saved", this._contactSavedHandler);
  }

  override willUpdate(changedProperties: Map<string, any>) {
    if (changedProperties.has("client")) {
      this.transactionService = new TransactionService();
    }

    if (changedProperties.has("isOpen")) {
      const fresh = this.isOpen && this.prefill !== this._appliedPrefill;
      this._linkFill = fresh ? this.prefill : null;
      if (this._linkFill) this._appliedPrefill = this._linkFill;
      else this._linkSubmit.stop();
    }
    if (this._linkFill) {
      // A link never counters a proposal, whatever the host still holds.
      this.previousProposalId = null;
      this.originalTransaction = null;
    }

    // Check if this is a counter proposal BEFORE resetting form
    const isCounterProposal =
      this.previousProposalId &&
      this.originalTransaction &&
      isDetailsVariant(this.originalTransaction.details, "Proposal");

    if (changedProperties.has("isOpen") && this.isOpen) {
      // Check if we have enough units for bi-directional transactions
      const units =
        this.globalUnitsResult?.status === "completed"
          ? (this.globalUnitsResult.value as UnitDetail[])
          : [];
      this.hasEnoughUnits = units.length >= 2;

      if (this._linkFill) {
        this.applyPrefill(this._linkFill);
      } else if (!isCounterProposal) {
        this.resetForm();
      }
    }

    // When opening for counter proposal, extract original proposal data
    // Check both when props change AND when modal opens (if props are already set)
    if (
      (changedProperties.has("originalTransaction") ||
        changedProperties.has("previousProposalId") ||
        (changedProperties.has("isOpen") && this.isOpen)) &&
      isCounterProposal
    ) {
      const units =
        this.globalUnitsResult?.status === "completed"
          ? (this.globalUnitsResult.value as UnitDetail[])
          : [];

      // Set counterparty to the creator of the original proposal (locked)
      this.counterparty = this.originalTransaction!.creator;
      this.counterpartyFound = true;
      this.counterpartySaved = true;

      // Convert original proposal amount to AmountUnitData format
      // For incoming proposals: negative values are credits, positive values are debits
      const originalAmounts: AmountUnitData[] = [];
      const originalAmount = this.originalTransaction!.amount;
      if (originalAmount) {
        Object.keys(originalAmount).forEach(key => {
          const unit = units.find(u => u.index == parseInt(key));
          const amountValue = originalAmount[key];
          if (unit && amountValue) {
            const isCredit = amountValue.startsWith("-");
            originalAmounts.push({
              amount: isCredit ? amountValue.slice(1) : amountValue,
              unit: unit,
              type: isCredit ? "credit" : "debit", // Incoming: negative = credit, positive = debit
            });
          }
        });
      }
      // Store original amounts (keep absolute values, preserve type)
      this.originalTransfers = originalAmounts.map(t => ({
        ...t,
        amount: t.amount || "",
      }));

      // Pre-fill editable amounts with absolute values and correct types
      this.transfers =
        originalAmounts.length > 0
          ? originalAmounts.map(t => ({
              ...t,
              amount: t.amount || "",
            }))
          : units.length >= 2
            ? [
                { amount: "0", unit: units[0] || null, type: "debit" },
                { amount: "0", unit: units[1] || null, type: "credit" },
              ]
            : [{ amount: "0", unit: units[0] || null, type: "debit" }];

      // Check if the original proposal in this chain is already in the watch list
      const prevProposalId = this.originalTransaction!.details.Proposal?.previous_proposal;
      if (prevProposalId) {
        watchedTransactionsDB.isWatched(prevProposalId).then(isWatched => {
          if (isWatched) {
            this._isAlreadyTracked = true;
            this.addToWatchedItems = false;
          }
        });
      }
    }
  }

  private _handleDialogOpen() {
    // Dialog opened
  }

  private _handleDialogClose() {
    this.toastMessage = null;
    this.dispatchEvent(new CustomEvent("close-dialog", { bubbles: true, composed: true }));
  }

  static override styles = [
    sharedStyles,
    css`
      sl-dialog::part(panel) {
        min-width: 700px;
        background: var(--gray-0);
        border-radius: 16px !important;
        box-shadow:
          0 8px 32px rgba(0, 0, 0, 0.08),
          0 2px 8px rgba(0, 0, 0, 0.04);
      }

      sl-dialog.counter-proposal-dialog::part(panel) {
        min-width: 800px;
        max-width: 95vw;
      }

      .counter-proposal-container {
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }

      .counter-proposal-container .arrow-container {
        transform: rotate(90deg);
      }

      .original-proposal-summary {
        font-size: 0.9rem;
        color: var(--sl-color-neutral-600);
        padding: 0.5rem 0.75rem;
        background: var(--sl-color-neutral-50);
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: var(--sl-border-radius-medium);
        display: flex;
        align-items: center;
        gap: 0.5rem;
        flex-wrap: wrap;
      }

      .original-proposal-summary .summary-item {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
      }

      .counter-proposal-form-body {
        max-height: 60vh;
        overflow-y: auto;
        touch-action: manipulation;
      }

      .counter-proposal-form-body sl-form-group {
        background: none;
        border: none;
        box-shadow: none;
        padding: 0;
      }

      sl-form {
        display: flex;
        flex-direction: column;
        gap: 0.75em;
      }

      .buttons {
        gap: 16px;
      }

      .inline-warning {
        display: flex;
        align-items: flex-start;
        gap: 0.4rem;
        color: var(--sl-color-warning-600);
        font-size: var(--sl-font-size-small);
        margin: 0.25rem 0;
      }
      .inline-warning sl-icon {
        flex-shrink: 0;
        margin-top: 2px;
      }

      sl-button[variant="text"] {
        width: fit-content;
      }

      sl-dialog::part(header) {
        background-color: var(--gray-0);
        border-radius: 16px 16px 0 0;
        border-bottom: none !important;
        text-align: left;
      }

      [slot="label"] {
        padding-left: var(--sl-spacing-small);
      }

      [slot="label"] > div:first-child {
        font-size: var(--sl-font-size-x-large);
        font-weight: var(--sl-font-weight-bold);
        letter-spacing: var(--sl-letter-spacing-dense);
        line-height: var(--sl-line-height-denser);
        color: var(--sl-color-neutral-900);
      }

      sl-dialog::part(body) {
        background-color: var(--gray-0);
        padding: 0.75em 1.5em;
      }

      sl-dialog::part(footer) {
        background-color: var(--gray-0);
        border-radius: 0 0 16px 16px;
        border-top: none;
      }

      .modal-description {
        color: var(--gray-5);
        font-size: var(--sl-font-size-small);
        font-weight: var(--sl-font-weight-light);
        letter-spacing: var(--sl-letter-spacing-normal);
      }

      .footer-flex {
        display: flex;
        flex-direction: row;
        justify-content: space-between;
        align-items: center;
        gap: 24px;
        width: 100%;
      }

      sl-form-group {
        width: 100%;
        background: var(--sl-color-neutral-0);
        border: 1px solid var(--gray-2);
        border-radius: 12px;
        padding: 1em;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.06);
      }

      sl-form-group::part(label) {
        color: var(--sl-color-neutral-900);
        font-weight: 600;
      }

      sl-label {
        color: var(--sl-color-neutral-900);
        font-weight: 400;
      }

      .footer-flex sl-form-group {
        width: fit-content;
        background: none;
        border: none;
        border-radius: 0;
        padding: 0;
        box-shadow: none;
      }

      .footer-flex sl-form-group::part(label) {
        font-weight: 400;
      }

      @media (max-width: 768px) {
        sl-dialog::part(panel),
        sl-dialog.counter-proposal-dialog::part(panel) {
          min-width: unset;
          width: 100vw;
          max-width: 100vw;
          border-radius: 16px 16px 0 0 !important;
        }

        sl-dialog::part(body) {
          padding: 0.75em 1em;
        }

        .buttons {
          gap: 8px;
        }
      }

      .counter-proposal-section {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        min-width: 0;
      }

      .counter-proposal-section.counter-editable {
        flex: 1;
        padding: 0.75rem 1rem;
        background: var(--sl-color-neutral-50);
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: var(--sl-border-radius-medium);
      }

      .section-label {
        font-size: 0.875rem;
        font-weight: 600;
        color: var(--sl-color-neutral-700);
        margin-bottom: 0.25rem;
      }

      .arrow-container {
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        width: 2rem;
        padding: 0 0.5rem;
        align-self: center; /* Center the arrow vertically */
      }

      .arrow-icon {
        font-size: 1.25rem;
        color: var(--sl-color-primary-600);
      }

      .locked-counterparty {
        padding: 0.5rem;
        background: var(--sl-color-neutral-50);
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: var(--sl-border-radius-medium);
      }

      @media (max-width: 768px) {
        sl-dialog.counter-proposal-dialog::part(panel) {
          min-width: unset;
          width: 100vw;
          max-width: 100vw;
        }

        .counter-proposal-form-body {
          max-height: 55vh;
        }
      }

      .already-tracked-message {
        display: flex;
        align-items: center;
        gap: 0.4rem;
        color: var(--sl-color-neutral-500);
        font-size: var(--sl-font-size-small);
      }

      .already-tracked-message sl-icon {
        flex-shrink: 0;
      }

      .modal-disabled {
        opacity: 0.35;
        pointer-events: none;
        user-select: none;
      }
    `,
    customStyles,
  ];

  private handleTransfersChange = (e: CustomEvent) => {
    this.transfers = e.detail.amounts;
  };

  private validateForm(): boolean {
    // Check if we have at least 2 units available
    const units =
      this.globalUnitsResult?.status === "completed"
        ? (this.globalUnitsResult.value as UnitDetail[])
        : [];
    if (units.length < 2) {
      this.toastMessage = [
        "Cannot use since proposed can only be used for bi-directional tx",
        "Cannot use since proposed can only be used for bi-directional tx",
      ];
      return false;
    }

    for (const t of this.transfers) {
      if (!isDecimalText(t.amount) || parseFloat(t.amount) <= 0) {
        this.toastMessage = [
          getCopy("please-enter-valid-amounts"),
          getCopy("please-enter-valid-amounts"),
        ];
        return false;
      }
      if (!t.unit) {
        this.toastMessage = [getCopy("please-select-currency"), getCopy("please-select-currency")];
        return false;
      }
    }

    // Ensure at least 2 different unit indices are used (bi-directional requirement)
    const usedIndices = new Set(
      this.transfers
        .map(t => t.unit?.index)
        .filter((id): id is number => id !== undefined && id !== null)
    );
    if (usedIndices.size < 2) {
      this.toastMessage = [
        "At least 2 different units must be used for bi-directional transactions",
        "At least 2 different units must be used for bi-directional transactions",
      ];
      return false;
    }

    // Ensure no unit index is both credit and debit
    const creditIndices = new Set(
      this.transfers
        .filter(t => t.type === "credit")
        .map(t => t.unit?.index)
        .filter((id): id is number => id !== undefined && id !== null)
    );
    const debitIndices = new Set(
      this.transfers
        .filter(t => t.type === "debit")
        .map(t => t.unit?.index)
        .filter((id): id is number => id !== undefined && id !== null)
    );
    for (const index of creditIndices) {
      if (debitIndices.has(index)) {
        this.toastMessage = [
          "A unit cannot be both credit and debit in the same transaction",
          "A unit cannot be both credit and debit in the same transaction",
        ];
        return false;
      }
    }

    // For counter proposals, counterparty is already set and locked
    if (!this.previousProposalId) {
      if (!this.counterparty) {
        this.toastMessage = [
          getCopy("please-select-counterparty"),
          getCopy("please-select-counterparty"),
        ];
        return false;
      }
      if (!validatePubkey(this.counterparty)) {
        this.toastMessage = [
          getCopy("counterparty-pubkey-invalid"),
          getCopy("counterparty-pubkey-invalid"),
        ];
        return false;
      }
      if (!this.counterpartyFound) return false;
    }
    if (this.previousProposalId && this.originalTransfers.length > 0) {
      const isSameAmount =
        this.originalTransfers.length === this.transfers.length &&
        this.originalTransfers.every(orig => {
          const match = this.transfers.find(
            t => t.unit?.index === orig.unit?.index && t.type === orig.type
          );
          return match && parseFloat(match.amount) === parseFloat(orig.amount);
        });
      if (isSameAmount) {
        this.toastMessage = [
          getCopy("counter-proposal-same-amount"),
          getCopy("counter-proposal-same-amount"),
        ];
        return false;
      }
    }

    this.toastMessage = null;
    return true;
  }

  private resetForm() {
    const units =
      this.globalUnitsResult?.status === "completed"
        ? (this.globalUnitsResult.value as UnitDetail[])
        : [];
    // For bi-directional transactions, default to 2 rows: first debit, second credit
    if (units.length >= 2) {
      this.transfers = [
        { amount: "0", unit: null, type: "debit" },
        { amount: "0", unit: null, type: "credit" },
      ];
    } else {
      this.transfers = [{ amount: "0", unit: null, type: "debit" }];
    }
    this.originalTransfers = [];
    this.counterparty = "";
    this.counterpartyFound = true;
    this.counterpartySaved = false;
    this.note = "";
    this._isAlreadyTracked = false;
  }

  private applyPrefill({ to, give, get, memo }: TradePrefill) {
    this.resetForm();
    this.transfers = [...linkRows(give, "debit"), ...linkRows(get, "credit")];
    this.counterparty = to ?? "";
    this.counterpartyFound = !to;
    this.note = memo ?? "";
    if (to) fireAndForget(this._lookUpCounterparty(to), "look up linked recipient");
    this._linkSubmit.start();
  }

  private async _lookUpCounterparty(pubkey: string) {
    await this.updateComplete;
    await this.renderRoot.querySelector<SelectContact>("select-contact")?.select(pubkey);
  }

  private async handleSubmit(e?: Event) {
    e?.preventDefault();
    if (migrationModeService.guardAction()) return;
    if (this.isSubmitting) return;
    this.isSubmitting = true;
    if (!this.validateForm()) {
      this.isSubmitting = false;
      return;
    }
    try {
      const amountObject = signedAmounts(this.transfers);

      let res: { id: string };
      if (this.previousProposalId) {
        // Counter proposal
        const resultId = await this.transactionService.counterProposal(
          this.previousProposalId,
          amountObject,
          this.note || undefined
        );
        res = { id: resultId };
      } else {
        // New proposal
        res = await this.transactionService.createProposal(
          amountObject,
          this.counterparty,
          this.note || undefined
        );
      }
      if (this.addToWatchedItems) {
        fireAndForget(
          watchedTransactionsDB.watchItem(res.id, getCopy("proposal-created")),
          "watch proposal"
        );
      }
      this.resetForm();
      this.dispatchEvent(
        new CustomEvent("transaction-created", {
          bubbles: true,
          composed: true,
          detail: {
            id: res.id,
            modal: this.previousProposalId ? "counter-proposal" : "proposal",
            originalProposalId: this.previousProposalId || null,
          },
        })
      );
    } catch (e: any) {
      const extracted = extractErrorMessage(e);
      console.log("Extracted error message:", extracted);
      if (extracted) {
        this.toastMessage = extracted;
      } else if (e.message) {
        this.toastMessage = [e.message, e.message];
      } else {
        this.toastMessage = [getCopy("failed-to-create-proposal") + ": " + e, JSON.stringify(e)];
      }
      console.error("Error creating proposal:", e);
      this.dispatchEvent(
        new CustomEvent("notification", {
          detail: { message: e.message || getCopy("failed-to-create-proposal"), type: "error" },
          bubbles: true,
          composed: true,
        })
      );
    } finally {
      this.isSubmitting = false;
    }
  }

  override render() {
    const globalUnitsResult = this.globalUnitsResult;
    const globalUnits =
      globalUnitsResult?.status === "completed" ? (globalUnitsResult.value as UnitDetail[]) : [];
    this.transfers = this.transfers.map(t => {
      return { ...t, unit: t.unit ?? null, type: t.type || "credit" };
    });

    // Check if we have enough units for bi-directional transactions
    this.hasEnoughUnits = globalUnits.length >= 2;

    return html`
      <sl-dialog
        ?open=${this.isOpen}
        @sl-show=${this._handleDialogOpen}
        @sl-hide=${this._handleDialogClose}
        @sl-request-close=${this.standalone ? (e: CustomEvent) => e.preventDefault() : undefined}
        class=${this.previousProposalId ? "counter-proposal-dialog" : ""}
      >
        <div slot="label">
          <div>
            ${this.previousProposalId ? getCopy("counter-proposal") : getCopy("propose-units")}
          </div>
          ${!this.previousProposalId
            ? html`<div class="modal-description">${getCopy("trade-modal-desc")}</div>`
            : ""}
        </div>
        ${this.isOpen && !this.hasEnoughUnits
          ? html`
              <sl-alert variant="warning" open style="margin-bottom: 0.5rem;">
                <sl-icon slot="icon" library="material" name="exclamation"></sl-icon>
                <strong>Cannot use trade modal</strong><br />
                Trades can only be used for bi-directional transactions. At least 2 units are
                required.
              </sl-alert>
            `
          : ""}
        <sl-form class=${!this.hasEnoughUnits ? "modal-disabled" : ""}>
          ${this._linkFill ? renderLinkFormNotice() : ""}
          ${this.toastMessage
            ? html`<error-message
                .toastMessage=${this.toastMessage}
                @error-dismissed=${() => {
                  this.toastMessage = null;
                }}
              ></error-message>`
            : ""}

          <sl-form-group>
            <sl-label for="contact-address">${getCopy("recipient")}</sl-label>
            ${this.previousProposalId
              ? html`
                  <!-- Locked counterparty for counter proposals -->
                  <div class="locked-counterparty">
                    <contact-label pubkey=${this.counterparty}></contact-label>
                  </div>
                `
              : html`
                  <select-contact
                    id="contact-address"
                    .selectedPubkey=${this.counterparty}
                    .hideMyContact=${true}
                    .inlineAdd=${true}
                    ?internalOnly=${true}
                    @contact-selected=${(e: CustomEvent) => {
                      this.counterparty = e.detail.pubkey;
                      this.counterpartyFound = e.detail.isFound !== false;
                      this.counterpartySaved = e.detail.isSaved || false;
                      // Enter on a focused submit button submits a form a link filled.
                      if (this._linkFill) return;
                      const submitButton = this.renderRoot.querySelector(
                        "sl-button[variant='primary']"
                      );
                      if (submitButton) (submitButton as HTMLElement).focus();
                    }}
                  ></select-contact>
                `}
            ${this._linkFill?.to && this.counterparty === this._linkFill.to
              ? html`<link-agent-key .agentKey=${this._linkFill.to}></link-agent-key>`
              : ""}
            ${this.counterparty &&
            this.client?.myPubKey &&
            this.counterparty ===
              (this.client?.myPubKey ? encodeHashToBase64(this.client.myPubKey) : "")
              ? html`
                  <div class="inline-warning">
                    <sl-icon library="material" name="info"></sl-icon>
                    <span>${getCopy("cannot-send-to-self")}</span>
                  </div>
                `
              : ""}
          </sl-form-group>

          ${this.isOpen
            ? this.previousProposalId &&
              this.originalTransaction &&
              "Proposal" in this.originalTransaction.details
              ? html`
                  <!-- Counter proposal view: compact original summary, then editable counterproposal -->
                  <div class="counter-proposal-form-body">
                    <sl-form-group label=${getCopy("amounts")}>
                      <div class="counter-proposal-container">
                        <div class="original-proposal-summary">
                          <span class="section-label" style="margin: 0; flex-shrink: 0"
                            >${getCopy("original-proposal")}:</span
                          >
                          ${this.originalTransfers.map(
                            t => html`
                              <span class="summary-item">
                                ${t.type === "debit"
                                  ? html`<sl-tag size="small" variant="danger"
                                      >${t.amount} ${t.unit?.unit_symbol ?? "—"}</sl-tag
                                    >`
                                  : html`<sl-tag size="small" variant="success"
                                      >${t.amount} ${t.unit?.unit_symbol ?? "—"}</sl-tag
                                    >`}
                              </span>
                            `
                          )}
                        </div>
                        <div class="arrow-container">
                          <sl-icon
                            library="material"
                            name="arrow_forward"
                            class="arrow-icon"
                          ></sl-icon>
                        </div>
                        <div class="counter-proposal-section counter-editable">
                          <div class="section-label">${getCopy("new-proposal")}</div>
                          <multi-amount-unit-input
                            .amounts=${this.transfers}
                            ?filterOutMeasurementUnits=${true}
                            addButtonText=${getCopy("add-another-credit")}
                            amountPlaceholder=${getCopy("enter-amount")}
                            ?required=${true}
                            ?allowMultiple=${true}
                            ?requireBothCreditAndDebit=${true}
                            @amounts-change=${this.handleTransfersChange}
                          ></multi-amount-unit-input>
                        </div>
                      </div>
                    </sl-form-group>
                  </div>
                `
              : html`
                  <sl-form-group>
                    <sl-label>${getCopy("mode-of-payment")}</sl-label>
                    <multi-amount-unit-input
                      .amounts=${this.transfers}
                      ?filterOutMeasurementUnits=${true}
                      ?fromLink=${!!this._linkFill}
                      addButtonText=${getCopy("add-another-credit")}
                      amountPlaceholder=${getCopy("enter-amount")}
                      ?required=${true}
                      ?allowMultiple=${true}
                      ?requireBothCreditAndDebit=${true}
                      @amounts-change=${this.handleTransfersChange}
                    ></multi-amount-unit-input>
                  </sl-form-group>
                `
            : ""}

          <sl-form-group label=${getCopy("note-optional")}>
            <sl-label for="note">${getCopy("notes")}</sl-label>
            <sl-textarea
              id="note"
              .value=${this.note}
              resize="auto"
              @sl-input=${(e: CustomEvent) => (this.note = (e.target as HTMLInputElement).value)}
            ></sl-textarea>
          </sl-form-group>
        </sl-form>

        <div slot="footer" class=${!this.hasEnoughUnits ? "modal-disabled" : ""}>
          <div class="footer-flex">
            ${this._isAlreadyTracked
              ? html`<span class="already-tracked-message">
                  <sl-icon library="material" name="info"></sl-icon>
                  ${getCopy("already-tracking-watched")}
                </span>`
              : html`<sl-switch
                  ?checked=${this.addToWatchedItems}
                  @sl-change=${(e: CustomEvent) => {
                    this.addToWatchedItems = (e.target as HTMLInputElement).checked;
                  }}
                  >${getCopy("add-to-watched-items")}</sl-switch
                >`}
            <div class="row-right buttons">
              <sl-button
                variant="primary"
                submit
                ?loading=${this.isSubmitting}
                ?disabled=${this.isSubmitting ||
                migrationModeService.state.get().locked ||
                !this.hasEnoughUnits ||
                !this.counterpartyFound ||
                (this._linkFill && !this._linkSubmit.armed) ||
                (this.client?.myPubKey &&
                  this.counterparty ===
                    (this.client?.myPubKey ? encodeHashToBase64(this.client.myPubKey) : ""))}
                @click=${this._linkFill ? this._linkSubmit.onClick : this.handleSubmit}
                @keydown=${this._linkFill ? this._linkSubmit.onKeydown : undefined}
              >
                <sl-icon slot="prefix" library="material" name="check"></sl-icon>
                ${this.previousProposalId ? getCopy("counter-propose") : getCopy("propose")}
              </sl-button>
            </div>
          </div>
        </div>
      </sl-dialog>
    `;
  }
}

/** A side the link leaves empty keeps one blank row, as the form needs one on each side. */
function linkRows(rows: FilledAmount[], type: "debit" | "credit"): AmountRow[] {
  return rows.length > 0 ? rows.map(row => ({ ...row, type })) : [{ amount: "", unit: null, type }];
}
