import { AppClient, encodeHashToBase64 } from "@holochain/client";
// import { isWeaveContext } from "@theweave/api";
import { AsyncResult } from "@tnesh-stack/signals";
import { css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { getCopy } from "../../../copy/copy";
import { connectionService } from "../../../services";
import { migrationModeService } from "../../../services/migration-mode-service";
import { LiveLitElement, UnytStore } from "../../../services/client/signal-store/store";
import { TransactionService } from "../../../services/components/transaction-service";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import type { UnitDetail } from "../../../types/lane";
import type { AmountUnitData } from "../../../types/transactions";
import { TransactionType } from "../../../types/transactions";
import { extractErrorMessage, mayHaveCommitted } from "../../../utils/formatters";
import {
  beginTransactionAttempt,
  matchesTransactionAttempt,
  type TransactionAttempt,
} from "../../../utils/transaction-helpers";
import { KeyboardSubmitController } from "../../../utils/keyboard-submit-controller";
import { validatePubkey } from "../../../utils/validation";
import { watchedTransactionsDB } from "../../../services/db/watched-transactions-db";
import { fireAndForget } from "../../../utils/fire-and-forget";
import "../../dropdowns/select-contact";
import type { SelectContact } from "../../dropdowns/select-contact";
import "../../dropdowns/select-unit";
import "../../error-message";
import "../../inputs/multi-amount-unit-input";
import type { MultiAmountUnitInput } from "../../inputs/multi-amount-unit-input";

@customElement("transfer-credits")
export class TransferCredits extends LiveLitElement {
  @property({ type: Object }) client!: AppClient;
  @property({ type: Boolean }) isOpen: boolean = false;
  @property({ type: Boolean }) standalone: boolean = false;
  @property({ type: String }) transactionMode: "pay" | "request" = "pay";
  @property() unytStore: UnytStore | null = null;
  private transactionService: TransactionService;
  @state() private counterparty: string = "";
  @state() private counterpartyFound: boolean = true;
  @state() private counterpartySaved: boolean = false;
  @state() private note: string = "";
  @state() private isSubmitting: boolean = false;
  @state() private toastMessage: [string, string] | null = null;
  @state() private transfers: AmountUnitData[] = [{ amount: "", unit: null, type: "debit" }];
  @state() private addToWatchedItems: boolean = false;

  // When set, the next open-transition will skip `resetForm()` so that
  // deep-link preload values survive. Cleared after one use. See preload().
  private _skipNextReset: boolean = false;

  // private get isMobile(): boolean {
  //   if (isWeaveContext()) return false;
  //   return window.innerWidth <= 768;
  // }

  @state() private _isConnected: boolean = false;
  private get globalUnitsResult(): AsyncResult<UnitDetail[] | unknown> | undefined {
    return this._isConnected ? connectionService.unytStore?.globalUnits.get() : undefined;
  }

  constructor() {
    super();
    this.transactionService = new TransactionService();
  }

  private _keyboard = new KeyboardSubmitController(this, {
    isActive: () => this.isOpen,
    onSubmit: e => this.handleSubmit(e),
  });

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
    this._isConnected = true;
    document.addEventListener("contact-saved", this._contactSavedHandler);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._isConnected = false;
    document.removeEventListener("contact-saved", this._contactSavedHandler);
  }

  override updated(changed: Map<string, unknown>) {
    super.updated(changed);
    if (changed.has("isOpen")) {
      if (this.isOpen) {
        this.style.display = "";
      } else if (this.style.display === "none") {
        this.toastMessage = null;
        this.resetForm();
      }
    }
  }

  private _handleDialogOpen() {
    // Dialog opened
  }

  private _handleDialogClose() {
    console.log("Dialog closed from transfer-credits");
    this.toastMessage = null;
    // Reset form when dialog is closed
    this.resetForm();
    // Dialog closed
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

      sl-form {
        display: flex;
        flex-direction: column;
        gap: 0.75em;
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

      .buttons {
        gap: 16px;
      }

      sl-button[variant="text"] {
        width: fit-content;
      }

      .footer-flex {
        display: flex;
        flex-direction: row;
        justify-content: space-between;
        align-items: center;
        gap: 24px;
        width: 100%;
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
        sl-dialog::part(panel) {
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
    `,
    customStyles,
  ];

  private handleTransfersChange = (e: CustomEvent) => {
    this.transfers = e.detail.amounts;
  };

  private validateForm(): boolean {
    for (const t of this.transfers) {
      if (!t.amount || isNaN(Number(t.amount))) {
        this.toastMessage = [
          getCopy("please-enter-valid-amounts"),
          getCopy("please-enter-valid-amounts"),
        ];
        return false;
      }
      // Ensure amount is positive
      const amount = parseFloat(t.amount);
      if (amount <= 0) {
        this.toastMessage = [
          getCopy("please-enter-valid-amounts"),
          getCopy("amount-must-be-positive"),
        ];
        return false;
      }
      if (!t.unit) {
        this.toastMessage = [getCopy("please-select-currency"), getCopy("please-select-currency")];
        return false;
      }
    }
    if (!this.counterparty) {
      this.toastMessage = [getCopy("please-select-receiver"), getCopy("please-select-receiver")];
      return false;
    }
    if (!validatePubkey(this.counterparty)) {
      this.toastMessage = [getCopy("receiver-pubkey-invalid"), getCopy("receiver-pubkey-invalid")];
      return false;
    }
    if (!this.counterpartyFound) return false;
    // Self-send guard. The Pay/Request button is disabled for self-send in the
    // template, but the KeyboardSubmitController routes Enter straight to
    // handleSubmit → validateForm, bypassing that disabled state; without this
    // check a commitment to oneself would be submitted.
    if (
      this.client?.myPubKey &&
      this.counterparty === (this.client?.myPubKey ? encodeHashToBase64(this.client.myPubKey) : "")
    ) {
      this.toastMessage = [getCopy("cannot-send-to-self"), getCopy("cannot-send-to-self")];
      return false;
    }
    this.toastMessage = null;
    return true;
  }

  private resetForm() {
    const units =
      this.globalUnitsResult?.status === "completed"
        ? (this.globalUnitsResult.value as UnitDetail[])
        : [];
    const defaultType = this.transactionMode === "pay" ? "debit" : "credit";
    this.transfers = [{ amount: "", unit: null, type: defaultType }];
    this.counterparty = "";
    this.counterpartyFound = true;
    this.counterpartySaved = false;
    this.note = "";
  }

  /**
   * Preload fields from a deep link (or any external caller) before the modal
   * is opened. Also flags the next open-transition to skip the usual reset so
   * these values survive. Call this first, then set `isOpen = true` on the
   * parent.
   *
   * Units are matched by `unit_symbol` (case-insensitive) against the set of
   * global units the conductor is currently aware of. If the symbol can't be
   * resolved the amount is still preloaded and the user just needs to pick a
   * unit manually.
   */
  public preload(params: {
    mode: "pay" | "request";
    to?: string;
    note?: string;
    transfers?: Array<{ amount: string; unit: string }>;
  }) {
    this._skipNextReset = true;
    this.transactionMode = params.mode;
    const defaultType = params.mode === "pay" ? "debit" : "credit";

    const globalUnits =
      this.globalUnitsResult?.status === "completed"
        ? (this.globalUnitsResult.value as UnitDetail[])
        : [];

    const preloaded: AmountUnitData[] =
      params.transfers && params.transfers.length > 0
        ? params.transfers.map(t => {
            const match = t.unit
              ? (globalUnits.find(u => u.unit_symbol.toLowerCase() === t.unit.toLowerCase()) ??
                null)
              : null;
            return { amount: t.amount, unit: match, type: defaultType };
          })
        : [{ amount: "", unit: null, type: defaultType }];

    this.transfers = preloaded;
    this.counterparty = params.to ?? "";
    this.counterpartyFound = !params.to;
    this.counterpartySaved = false;
    this.note = params.note ?? "";
    this.toastMessage = null;
    if (params.to) fireAndForget(this._lookUpCounterparty(params.to), "look up linked recipient");
  }

  /** Sets nothing itself: the `contact-selected` handler in `render` marks the recipient found. */
  private async _lookUpCounterparty(pubkey: string) {
    await this.updateComplete;
    await this.renderRoot.querySelector<SelectContact>("select-contact")?.select(pubkey);
  }

  /** `watch` is the toggle as it stood at submit: on the recovered paths this runs up to 35
   * seconds later, by which time reopening the modal in the other mode has rewritten it. */
  private finishCreatedTransaction(id: string, watch: boolean) {
    if (watch) {
      fireAndForget(
        watchedTransactionsDB.watchItem(id, getCopy("commitment-created")),
        "watch commitment"
      );
    }
    this.toastMessage = null;
    this.resetForm();
    this.dispatchEvent(
      new CustomEvent("transaction-created", {
        bubbles: true,
        composed: true,
        detail: { id, modal: "spend" },
      })
    );
  }

  private async handleSubmit(e: Event) {
    e.preventDefault();
    if (migrationModeService.guardAction()) return;
    if (this.isSubmitting) return;
    this.isSubmitting = true;
    if (!this.validateForm()) {
      this.isSubmitting = false;
      return;
    }
    const watch = this.addToWatchedItems;
    let attempt: TransactionAttempt | undefined;
    try {
      console.log("Submitting transfers:", this.transfers);

      // Get signed amount object from the component
      const amountInput = this.shadowRoot?.querySelector(
        "multi-amount-unit-input"
      ) as MultiAmountUnitInput;
      const amountObject = amountInput?.getSignedAmountObject() || {};

      console.log("Amount object to transfer:", amountObject);

      attempt = beginTransactionAttempt(
        this.transactionMode === "pay" ? TransactionType.Commitment : TransactionType.Proposal,
        this.counterparty,
        amountObject
      );

      let res;
      if (this.transactionMode === "pay") {
        res = await this.transactionService.createCommitment(
          amountObject,
          this.counterparty,
          this.note || undefined
        );
      } else {
        res = await this.transactionService.createProposal(
          amountObject,
          this.counterparty,
          this.note || undefined
        );
      }

      console.log("Commitment created successfully:", res);
      this.finishCreatedTransaction(res.id, watch);
    } catch (e: any) {
      if (attempt && mayHaveCommitted(e)) {
        const verifying = attempt;
        this.toastMessage = [getCopy("action-timeout-verifying"), (e as Error).message];

        // getHistorySafe swallows errors to an empty page, so the recheck below
        // never throws — no surrounding try/catch (it would be dead scaffolding).
        await new Promise(resolve => setTimeout(resolve, 5000));
        const historyResult = await this.transactionService.getHistorySafe({ per_page: 10 });
        const found = historyResult.items.find(tx => matchesTransactionAttempt(tx, verifying));

        if (found) {
          this.finishCreatedTransaction(found.id, watch);
          return;
        }

        await new Promise(resolve => setTimeout(resolve, 30_000));
        const recheckResult = await this.transactionService.getHistorySafe({ per_page: 10 });
        const recheckFound = recheckResult.items.find(tx =>
          matchesTransactionAttempt(tx, verifying)
        );

        if (recheckFound) {
          this.finishCreatedTransaction(recheckFound.id, watch);
          return;
        }

        this.toastMessage = [getCopy("action-timeout-unverified-creation"), (e as Error).message];
        this.dispatchEvent(
          new CustomEvent("notification", {
            detail: { message: getCopy("action-timeout-unverified-creation"), type: "warning" },
            bubbles: true,
            composed: true,
          })
        );
      } else {
        const extracted = extractErrorMessage(e);
        if (extracted) {
          this.toastMessage = extracted;
        } else if (e.message) {
          this.toastMessage = [e.message, e.message];
        } else {
          this.toastMessage = [
            getCopy("failed-to-create-transaction") + ": " + e,
            JSON.stringify(e),
          ];
        }
        console.error("Error creating transaction:", e);
        this.dispatchEvent(
          new CustomEvent("notification", {
            detail: {
              message: e.message || getCopy("failed-to-create-transaction"),
              type: "error",
            },
            bubbles: true,
            composed: true,
          })
        );
      }
    } finally {
      this.isSubmitting = false;
    }
  }

  override willUpdate(changedProperties: Map<string, any>) {
    if (changedProperties.has("client")) {
      this.transactionService = new TransactionService();
    }
    if (changedProperties.has("isOpen") && this.isOpen) {
      if (this._skipNextReset) {
        this._skipNextReset = false;
      } else {
        this.resetForm();
      }
    }

    if (changedProperties.has("transactionMode") || changedProperties.has("_isConnected")) {
      this.transfers = this.transfers.map(t => {
        const defaultType = this.transactionMode === "pay" ? "debit" : "credit";
        return { ...t, unit: t.unit ?? null, type: t.type || defaultType };
      });
    }

    if (changedProperties.has("transactionMode")) {
      this.addToWatchedItems = this.transactionMode === "request";
    }
  }

  override render() {
    return html`
      <sl-dialog
        ?open=${this.isOpen}
        @sl-show=${this._handleDialogOpen}
        @sl-hide=${this._handleDialogClose}
        @sl-request-close=${this.standalone ? (e: CustomEvent) => e.preventDefault() : undefined}
      >
        <div slot="label">
          <div>${this.transactionMode === "pay" ? getCopy("pay") : getCopy("request")}</div>
          <div class="modal-description">
            ${this.transactionMode === "pay"
              ? getCopy("pay-modal-desc")
              : getCopy("request-modal-desc")}
          </div>
        </div>
        <sl-form>
          ${this.toastMessage
            ? html`
                <error-message
                  .toastMessage=${this.toastMessage}
                  @error-dismissed=${() => {
                    this.toastMessage = null;
                  }}
                ></error-message>
              `
            : ""}
          <sl-form-group>
            <sl-label for="contact-address">${getCopy("recipient")}</sl-label>
            <select-contact
              id="contact-address"
              .selectedPubkey=${this.counterparty}
              .hideMyContact=${true}
              .inlineAdd=${true}
              ?internalOnly=${true}
              .transactionMode=${this.transactionMode}
              @contact-selected=${(e: CustomEvent) => {
                this.counterparty = e.detail.pubkey;
                this.counterpartyFound = e.detail.isFound !== false;
                this.counterpartySaved = e.detail.isSaved || false;
              }}
            ></select-contact>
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
            ? html`
                <sl-form-group>
                  <sl-label>${getCopy("mode-of-payment")}</sl-label>
                  <multi-amount-unit-input
                    .amounts=${this.transfers}
                    ?filterOutMeasurementUnits=${true}
                    .visibleSections=${this.transactionMode === "pay" ? "debit" : "credit"}
                    addButtonText=${this.transactionMode === "pay"
                      ? getCopy("add-another-debit")
                      : getCopy("add-another-credit")}
                    amountPlaceholder=${getCopy("enter-amount")}
                    ?required=${true}
                    ?allowMultiple=${true}
                    min="0"
                    step="1"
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
        <div slot="footer">
          <div class="footer-flex">
            <sl-switch
              ?checked=${this.addToWatchedItems}
              @sl-change=${(e: CustomEvent) => {
                this.addToWatchedItems = (e.target as HTMLInputElement).checked;
              }}
              >${getCopy("add-to-watched-items")}</sl-switch
            >
            <div class="row-right buttons">
              <sl-button
                variant="primary"
                submit
                ?loading=${this.isSubmitting}
                ?disabled=${this.isSubmitting ||
                !this.counterpartyFound ||
                (this.client?.myPubKey &&
                  this.counterparty ===
                    (this.client?.myPubKey ? encodeHashToBase64(this.client.myPubKey) : ""))}
                @click=${this.handleSubmit}
              >
                ${this.transactionMode === "pay" ? getCopy("pay") : getCopy("request")}
                <sl-icon slot="prefix" library="material" name="check"></sl-icon>
              </sl-button>
            </div>
          </div>
        </div>
      </sl-dialog>
    `;
  }
}
