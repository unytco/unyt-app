import { AppClient } from "@holochain/client";
import type { SlInput } from "@shoelace-style/shoelace";
import { AsyncResult } from "@tnesh-stack/signals";
import { css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { connectionService } from "../../../services";
import { LiveLitElement } from "../../../services/client/signal-store/store";
import { migrationModeService } from "../../../services/migration-mode-service";
import { TransactionService } from "../../../services/components/transaction-service";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import { type UnitDetail, getUnytTypeProperties } from "../../../types/lane";
import type { LedgerStatus } from "../../../types/transactions";
import {
  extractErrorMessage,
  formatNumberExact,
  truncateHash,
  unitByIndex,
} from "../../../utils/formatters";
import { KeyboardSubmitController } from "../../../utils/keyboard-submit-controller";
import { watchedTransactionsDB } from "../../../services/db/watched-transactions-db";
import { fireAndForget } from "../../../utils/fire-and-forget";
import { getCopy } from "../../../copy/copy";
import {
  guardMigrationPaused,
  isMigrationRequired,
  renderMigrationPausedDialog,
} from "../shared/migration-paused";
import type { ReserveSwap } from "../shared/reserve-swap";
import "../../error-message";

@customElement("swap-hot-to-hf")
export class SwapHotToHf extends LiveLitElement {
  @property({ type: Object }) client!: AppClient;
  @property({ type: Boolean }) isOpen: boolean = false;
  @property({ attribute: false }) swap: ReserveSwap | null = null;

  private transactionService: TransactionService;

  @state() private isSubmitting: boolean = false;
  @state() private toastMessage: [string, string] | null = null;
  @state() private _isConnected: boolean = false;
  @state() private swapSuccess: boolean = false;
  @state() private swapCreditSymbol: string = "";
  @state() private _debitAmount: string = "";
  @state() private _warningAccepted: boolean = false;

  private _keyboard = new KeyboardSubmitController(this, {
    isActive: () => this.isOpen && !this.swapSuccess && !this.showWarning,
    onSubmit: e => this.handleSubmit(e),
  });

  constructor() {
    super();
    this.transactionService = new TransactionService();
  }

  private get globalUnitsResult(): AsyncResult<UnitDetail[] | unknown> | undefined {
    return this._isConnected ? connectionService.unytStore?.globalUnits.get() : undefined;
  }

  private get globalUnits(): UnitDetail[] {
    const result = this.globalUnitsResult;
    return result?.status === "completed" ? (result.value as UnitDetail[]) : [];
  }

  private get ledgerStatus(): LedgerStatus | null {
    const result = connectionService.unytStore?.ledger.get();
    if (result?.status === "completed") {
      const ledgerArray = result.value as LedgerStatus[];
      return ledgerArray[0] || null;
    }
    return null;
  }

  private get debitUnit(): UnitDetail | undefined {
    const units = this.swap?.units;
    return units && unitByIndex(units.debit_unit_index, this.globalUnits);
  }

  private get creditUnit(): UnitDetail | undefined {
    const units = this.swap?.units;
    return units && unitByIndex(units.credit_unit_index, this.globalUnits);
  }

  private unitPrecision(unit: UnitDetail | undefined): number {
    if (!unit) return 6;
    const props = getUnytTypeProperties(unit.unit_type);
    return "precision" in props ? props.precision : 6;
  }

  private get creditAmountDisplay(): string {
    return formatNumberExact(this._debitAmount, this.unitPrecision(this.creditUnit));
  }

  /** Spendable debit: raw balance plus proposed_balance (negative when reserved in proposals). */
  private get swappableDebitBalanceNum(): number {
    const debit = this.swap?.units.debit_unit_index;
    if (!this.ledgerStatus || !debit) return 0;
    const balance = parseFloat(this.ledgerStatus.balance[debit] || "0");
    const proposed = parseFloat(this.ledgerStatus.proposed_balance?.[debit] || "0");
    return Math.max(0, balance + proposed);
  }

  private truncateToMaxDecimals(num: number, maxDecimals = 6): string {
    const str = num.toString();
    const dot = str.indexOf(".");
    if (dot === -1) return str;
    return str.slice(0, dot + 1 + maxDecimals);
  }

  private get swappableDebitBalanceStr(): string {
    return this.truncateToMaxDecimals(this.swappableDebitBalanceNum);
  }

  /** The warning comes first only where the swap form would show. */
  private get showWarning(): boolean {
    return (
      !this.swapSuccess &&
      !this.swapUnavailable &&
      this.swappableDebitBalanceNum > 0 &&
      !this._warningAccepted
    );
  }

  override connectedCallback() {
    super.connectedCallback();
    this._isConnected = true;
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._isConnected = false;
  }

  override willUpdate(changedProperties: Map<string, any>) {
    if (changedProperties.has("client")) {
      this.transactionService = new TransactionService();
    }
    if (changedProperties.has("isOpen") && this.isOpen) {
      this.resetForm();
    }
  }

  private resetForm() {
    this.toastMessage = null;
    this.isSubmitting = false;
    this.swapSuccess = false;
    this.swapCreditSymbol = "";
    this._debitAmount = this.swappableDebitBalanceStr;
    this._warningAccepted = false;
  }

  private validateForm(): boolean {
    if (this.swapUnavailable) {
      this.toastMessage = ["Swap not activated", "Swap not activated"];
      return false;
    }
    if (this.swappableDebitBalanceNum <= 0) {
      this.toastMessage = [
        `No ${this.debitUnit?.unit_symbol || "unit"} balance to swap`,
        `No ${this.debitUnit?.unit_symbol || "unit"} balance to swap`,
      ];
      return false;
    }
    const debitNum = parseFloat(this._debitAmount);
    if (!this._debitAmount || isNaN(debitNum) || debitNum <= 0) {
      this.toastMessage = ["Enter an amount to swap", "Enter an amount to swap"];
      return false;
    }
    if (debitNum > this.swappableDebitBalanceNum) {
      const symbol = this.debitUnit?.unit_symbol || "unit";
      this.toastMessage = [
        `Amount exceeds available ${symbol} balance`,
        `Amount exceeds available ${symbol} balance`,
      ];
      return false;
    }
    this.toastMessage = null;
    return true;
  }

  private async handleSubmit(e: Event) {
    e.preventDefault();
    if (migrationModeService.guardAction()) return;
    if (guardMigrationPaused("swap")) return;
    if (this.isSubmitting || this.swapSuccess) return;
    this.isSubmitting = true;

    if (!this.validateForm()) {
      this.isSubmitting = false;
      return;
    }

    try {
      const { reserver, units } = this.swap!;
      const swapAmount = this._debitAmount;
      const amountObject: Record<string, string> = {
        [units.debit_unit_index]: `-${swapAmount}`,
        [units.credit_unit_index]: swapAmount,
      };

      const res = await this.transactionService.createCommitment(amountObject, reserver);

      fireAndForget(
        watchedTransactionsDB.watchItem(res.id, "HOT to HF Swap"),
        "watch swap commitment"
      );
      this.swapCreditSymbol = this.creditUnit?.unit_symbol ?? "";
      this.swapSuccess = true;
      this.isSubmitting = false;
      this.dispatchEvent(
        new CustomEvent("transaction-created", {
          bubbles: true,
          composed: true,
          detail: { id: res.id, modal: "swap" },
        })
      );
    } catch (e: any) {
      const extracted = extractErrorMessage(e);
      if (extracted) {
        this.toastMessage = extracted;
      } else if (e.message) {
        this.toastMessage = [e.message, e.message];
      } else {
        this.toastMessage = ["Failed to complete swap: " + e, JSON.stringify(e)];
      }
      console.error("Error creating swap commitment:", e);
    } finally {
      this.isSubmitting = false;
    }
  }

  private _handleDialogClose() {
    this.toastMessage = null;
    this.dispatchEvent(new CustomEvent("close-dialog", { bubbles: true, composed: true }));
  }

  /** The pressed button is gone once the form renders, so focus moves to the amount
   * instead of falling out of the dialog. */
  private async _acknowledgeWarning() {
    this._warningAccepted = true;
    await this.updateComplete;
    const amount = this.renderRoot.querySelector<SlInput>(".swap-section.debit sl-input");
    await amount?.updateComplete;
    amount?.focus();
  }

  private _handleDebitInput(e: CustomEvent) {
    const input = e.target as HTMLInputElement;
    let value = input.value;
    const numValue = parseFloat(value);
    if (!isNaN(numValue) && numValue < 0) return;
    const dot = value.indexOf(".");
    if (dot !== -1 && value.length - dot - 1 > this.unitPrecision(this.debitUnit)) {
      value = value.slice(0, dot + 1 + this.unitPrecision(this.debitUnit));
      input.value = value;
    }
    this._debitAmount = value;
  }

  private get swapUnavailable(): boolean {
    return !this.swap || !this.debitUnit || !this.creditUnit;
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

      [slot="label"] > div {
        font-size: var(--sl-font-size-x-large);
        font-weight: var(--sl-font-weight-bold);
        letter-spacing: var(--sl-letter-spacing-dense);
        line-height: var(--sl-line-height-denser);
        color: var(--sl-color-neutral-900);
        padding-left: var(--sl-spacing-small);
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

      .swap-sections {
        display: flex;
        flex-direction: row;
        gap: 0.75rem;
      }

      .swap-sections > .swap-section {
        flex: 1;
        min-width: 0;
      }

      .swap-section {
        display: flex;
        flex-direction: column;
        gap: 0.5em;
        padding: 0.75em;
        border-radius: var(--sl-border-radius-medium);
        border: 1px solid var(--sl-color-neutral-200);
      }

      .swap-section.debit {
        background-color: var(--unyt-debit-bg);
        border-color: var(--unyt-debit-border);
      }

      .swap-section.credit {
        background-color: var(--unyt-credit-bg);
        border-color: var(--unyt-credit-border);
      }

      .swap-section-header {
        display: flex;
        align-items: center;
        margin-bottom: 0.25em;
        min-height: 1.75rem;
      }

      .swap-section-title {
        display: flex;
        align-items: center;
        gap: 0.375em;
        font-size: 0.875rem;
        font-weight: 600;
      }

      .swap-section-title.debit {
        color: var(--unyt-debit-text);
      }

      .swap-section-title.credit {
        color: var(--unyt-credit-text);
      }

      .swap-section-icon {
        font-size: 1rem;
      }

      .swap-column-headers {
        display: grid;
        grid-template-columns: 75% 25%;
        gap: 0.5em;
        padding: 0 0.5em 0.25em 0.5em;
        font-size: 0.75rem;
        font-weight: 600;
        color: var(--sl-color-neutral-600);
      }

      .swap-row {
        display: grid;
        grid-template-columns: 75% 25%;
        gap: 0.5em;
        align-items: center;
        padding: 0 0.5em;
      }

      .swap-row sl-input {
        --sl-input-background-color: var(--sl-color-neutral-0);
        --sl-input-border-color: var(--sl-color-neutral-300);
        width: 100%;
        min-width: 0;
      }

      .swap-row sl-input::part(base) {
        height: var(--sl-input-height-small);
      }

      .swap-credit-value {
        font-size: 0.875rem;
        font-weight: 600;
        color: var(--sl-color-neutral-700);
        padding: 0 0.5em;
        min-height: var(--sl-input-height-small);
        display: flex;
        align-items: center;
        word-break: break-all;
        min-width: 0;
      }

      .swap-insufficient-warning {
        color: var(--sl-color-danger-600);
        font-size: 0.75rem;
        padding: 0.25em 0.5em 0;
      }

      .swap-available-balance {
        color: var(--sl-color-neutral-500);
        font-size: 0.75rem;
        padding: 0.25em 0.5em 0;
      }

      .swap-rate-description {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 0.375em;
        white-space: nowrap;
        color: var(--sl-color-neutral-700);
        font-size: var(--sl-font-size-small);
        margin-top: 0.5rem;
      }

      .swap-rate-description sl-icon {
        flex-shrink: 0;
      }

      .swap-warning-footer {
        display: flex;
        justify-content: center;
      }

      .unavailable-message {
        text-align: center;
        padding: 2rem 1rem;
        color: var(--sl-color-neutral-600);
        font-size: var(--sl-font-size-medium);
      }

      .success-message {
        display: flex;
        flex-direction: column;
        align-items: center;
        padding: 2rem 1rem;
        text-align: center;
      }

      .success-message sl-icon {
        font-size: 3rem;
        color: var(--yellow-7);
        margin-bottom: 1rem;
      }

      .success-message h2 {
        font-size: var(--sl-font-size-x-large);
        color: var(--sl-color-neutral-900);
        margin: 0 0 0.5rem 0;
      }

      .success-message p {
        font-size: var(--sl-font-size-medium);
        color: var(--sl-color-neutral-700);
        line-height: 1.5;
      }

      @media (max-width: 768px) {
        sl-dialog::part(panel) {
          min-width: unset;
          width: 100vw;
          max-width: 100vw;
          border-radius: 16px 16px 0 0 !important;
        }
      }

      @media (max-width: 480px) {
        .swap-sections {
          flex-direction: column;
        }

        .swap-rate-description {
          white-space: normal;
          text-align: center;
        }
      }
    `,
    customStyles,
  ];

  override render() {
    const creditSymbol = this.creditUnit?.unit_symbol ?? "...";
    const debitSymbol = this.debitUnit?.unit_symbol ?? "...";
    if (isMigrationRequired()) {
      return renderMigrationPausedDialog({
        open: this.isOpen,
        label: `Swap ${debitSymbol} to ${creditSymbol}`,
        agent: "swap",
        onClose: () => this._handleDialogClose(),
      });
    }
    const hasBalance = this.swappableDebitBalanceNum > 0;
    const debitNum = parseFloat(this._debitAmount);
    const hasValidAmount =
      !isNaN(debitNum) && debitNum > 0 && debitNum <= this.swappableDebitBalanceNum;
    const isReadyForSwap = !this.swapUnavailable && hasBalance && hasValidAmount;

    return html`
      <sl-dialog ?open=${this.isOpen} @sl-hide=${this._handleDialogClose}>
        <div slot="label">
          <div>Swap ${debitSymbol} to ${creditSymbol}</div>
        </div>

        ${this.toastMessage
          ? html`<error-message
              .toastMessage=${this.toastMessage}
              @blur=${() => {
                this.toastMessage = null;
              }}
            ></error-message>`
          : ""}
        ${this.swapSuccess
          ? html`
              <div class="success-message">
                <sl-icon library="material" name="check_circle"></sl-icon>
                <h2>Swap Initiated</h2>
                <p>
                  Your HOT has been deducted from your balance and undergoing a secure swap into HF.
                  Your HF should appear in a few minutes.
                </p>
              </div>
            `
          : this.swapUnavailable
            ? html`<div class="unavailable-message">Swap is not currently activated</div>`
            : !hasBalance
              ? html`<div class="unavailable-message">No balance available to swap</div>`
              : this.showWarning
                ? html`
                    <div class="modal-notice">
                      <sl-icon library="material" name="info"></sl-icon>
                      <p>
                        At this time, we recommend only swapping to HoloFuel if you want to purchase
                        hosting or services in the Decent Marketplace.
                      </p>
                    </div>
                  `
                : html`
                    <div class="swap-sections">
                      <div class="swap-section debit">
                        <div class="swap-section-header">
                          <div class="swap-section-title debit">
                            <sl-icon
                              library="material"
                              name="send_money"
                              class="swap-section-icon"
                            ></sl-icon>
                            ${getCopy("debit")}
                          </div>
                        </div>
                        <div class="swap-column-headers">
                          <div>${getCopy("amount")}</div>
                          <div>${getCopy("unit")}</div>
                        </div>
                        <div class="swap-row">
                          <sl-input
                            type="number"
                            inputmode="decimal"
                            min="0"
                            step="any"
                            .value=${this._debitAmount}
                            placeholder="0"
                            @sl-input=${this._handleDebitInput}
                            size="small"
                          ></sl-input>
                          <span class="swap-credit-value">${debitSymbol}</span>
                        </div>
                        ${debitNum > this.swappableDebitBalanceNum
                          ? html`<div class="swap-insufficient-warning">
                              Insufficient balance (available:
                              ${formatNumberExact(this.swappableDebitBalanceStr)} ${debitSymbol})
                            </div>`
                          : html`<div class="swap-available-balance">
                              Available: ${formatNumberExact(this.swappableDebitBalanceStr)}
                              ${debitSymbol}
                            </div>`}
                      </div>
                      <div class="swap-section credit">
                        <div class="swap-section-header">
                          <div class="swap-section-title credit">
                            <sl-icon
                              library="material"
                              name="toll"
                              class="swap-section-icon"
                            ></sl-icon>
                            ${getCopy("credit")}
                          </div>
                        </div>
                        <div class="swap-column-headers">
                          <div>${getCopy("amount")}</div>
                          <div>${getCopy("unit")}</div>
                        </div>
                        <div class="swap-row">
                          <span class="swap-credit-value">${this.creditAmountDisplay}</span>
                          <span class="swap-credit-value">${creditSymbol}</span>
                        </div>
                      </div>
                    </div>
                    <div class="swap-rate-description">
                      <sl-icon library="material" name="info"></sl-icon>
                      Swapping ${debitSymbol} for ${creditSymbol} at 1:1 rate with the HOT Reserve
                      ${truncateHash(this.swap!.reserver)}
                    </div>
                  `}
        ${this.swapSuccess
          ? ""
          : this.showWarning
            ? html`
                <div slot="footer" class="swap-warning-footer">
                  <sl-button
                    variant="primary"
                    class="maintain-capitalization"
                    @click=${this._acknowledgeWarning}
                  >
                    Okay, got it!
                  </sl-button>
                </div>
              `
            : html`
                <div slot="footer">
                  <div style="display: flex; justify-content: flex-end;">
                    <sl-button
                      variant="primary"
                      ?loading=${this.isSubmitting}
                      ?disabled=${this.isSubmitting || !isReadyForSwap}
                      @click=${this.handleSubmit}
                    >
                      <sl-icon slot="prefix" library="material" name="swap_horiz"></sl-icon>
                      Swap
                    </sl-button>
                  </div>
                </div>
              `}
      </sl-dialog>
    `;
  }
}
