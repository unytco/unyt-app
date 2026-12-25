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
import type { UnitDetail } from "../../../types/lane";
import type { LedgerStatus } from "../../../types/transactions";
import { isDecimalText } from "../../../utils/decimal-text";
import {
  addDecimalStrings,
  compareDecimals,
  extractErrorMessage,
  formatNumberExact,
  getUnitPrecision,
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
import type { HotExit, ReserveSwap } from "../shared/reserve-swap";
import "../../error-message";

const RESERVE_EMPTY = "The HOT Reserve holds no HOT to swap";

const unavailable = (message: string) =>
  html`<div class="unavailable-message" data-testid="unyt-swap-unavailable">${message}</div>`;

/** A swap in pays HOT for HF, and a swap out pays HF back for HOT. */
export type SwapDirection = "in" | "out";

@customElement("hot-reserve-swap")
export class HotReserveSwap extends LiveLitElement {
  @property({ type: Boolean }) isOpen: boolean = false;
  @property({ attribute: false }) swap: ReserveSwap | null = null;
  @property() direction: SwapDirection = "in";
  @property({ attribute: false }) exit: HotExit | null = null;

  private transactionService = new TransactionService();

  @state() private isSubmitting: boolean = false;
  @state() private toastMessage: [string, string] | null = null;
  @state() private _isConnected: boolean = false;
  @state() private sent: SwapDirection | null = null;
  @state() private _debitAmount: string = "";
  @state() private _warningAccepted: boolean = false;

  private _keyboard = new KeyboardSubmitController(this, {
    isActive: () => this.isOpen && !this.sent && !this.showWarning,
    onSubmit: e => this.handleSubmit(e),
  });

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

  /** The unit indexes the person is debited and credited. */
  private get indexes(): [debit: string, credit: string] | undefined {
    const units = this.swap?.units;
    if (!units) return undefined;
    const { debit_unit_index: debit, credit_unit_index: credit } = units;
    return (this.sent ?? this.direction) === "out" ? [credit, debit] : [debit, credit];
  }

  private get debitUnit(): UnitDetail | undefined {
    const debit = this.indexes?.[0];
    return debit === undefined ? undefined : unitByIndex(debit, this.globalUnits);
  }

  private get creditUnit(): UnitDetail | undefined {
    const credit = this.indexes?.[1];
    return credit === undefined ? undefined : unitByIndex(credit, this.globalUnits);
  }

  private get cap(): string | null {
    if (this.direction !== "out" || !this.exit) return null;
    const { allowance, reserve } = this.exit;
    return compareDecimals(reserve, allowance) < 0 ? reserve : allowance;
  }

  private get blockedReason(): string | null {
    if (this.reserveEmpty) return RESERVE_EMPTY;
    return this.hasBalance ? null : "No balance available to swap";
  }

  private get reserveEmpty(): boolean {
    return this.direction === "out" && !!this.exit && compareDecimals(this.exit.reserve, "0") <= 0;
  }

  private get overCap(): boolean {
    return this.cap !== null && this.amountAbove(this.cap);
  }

  private get overCapMessage(): string {
    const symbol = this.debitUnit?.unit_symbol ?? "";
    return `More than you can swap now (allowed: ${formatNumberExact(this.cap!)} ${symbol})`;
  }

  private unitPrecision(unit: UnitDetail | undefined): number {
    return getUnitPrecision(unit) ?? 6;
  }

  private get creditAmountDisplay(): string {
    return formatNumberExact(this._debitAmount, this.unitPrecision(this.creditUnit));
  }

  /** Spendable debit: raw balance plus proposed_balance (negative when reserved in proposals). */
  private get spendable(): string {
    const debit = this.indexes?.[0];
    const ledger = this.ledgerStatus;
    if (!ledger || !debit) return "0";
    const sum = addDecimalStrings(
      ledger.balance[debit] || "0",
      ledger.proposed_balance?.[debit] || "0"
    );
    return compareDecimals(sum, "0") < 0 ? "0" : sum;
  }

  private get hasBalance(): boolean {
    return compareDecimals(this.spendable, "0") > 0;
  }

  private get overBalance(): boolean {
    return this.amountAbove(this.spendable);
  }

  private amountAbove(limit: string): boolean {
    return isDecimalText(this._debitAmount) && compareDecimals(this._debitAmount, limit) > 0;
  }

  private get refusal(): string | null {
    const symbol = this.debitUnit?.unit_symbol ?? "";
    if (this.swapUnavailable) return "Swap not activated";
    if (this.blockedReason) return this.blockedReason;
    if (!this.amountAbove("0")) return "Enter an amount to swap";
    if (this.overCap) return this.overCapMessage;
    if (this.overBalance) return `Amount exceeds available ${symbol} balance`;
    return null;
  }

  /** The warning comes first only where the swap form would show. */
  private get showWarning(): boolean {
    return (
      this.direction !== "out" &&
      !this.sent &&
      !this.swapUnavailable &&
      this.hasBalance &&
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
    if (changedProperties.has("isOpen") && this.isOpen) {
      this.resetForm();
    }
  }

  private resetForm() {
    this.toastMessage = null;
    this.sent = null;
    const cap = this.cap;
    const spendable = this.spendable;
    this._debitAmount = cap !== null && compareDecimals(cap, spendable) < 0 ? cap : spendable;
    this._warningAccepted = false;
  }

  private validateForm(): boolean {
    const refusal = this.refusal;
    this.toastMessage = refusal ? [refusal, refusal] : null;
    return refusal === null;
  }

  private async handleSubmit(e: Event) {
    e.preventDefault();
    if (migrationModeService.guardAction()) return;
    if (guardMigrationPaused("swap")) return;
    if (this.isSubmitting || this.sent) return;
    if (!this.validateForm()) return;
    this.isSubmitting = true;

    try {
      const { reserver } = this.swap!;
      const [debit, credit] = this.indexes!;
      const swapAmount = this._debitAmount;
      const direction = this.direction;
      const amountObject: Record<string, string> = {
        [debit]: `-${swapAmount}`,
        [credit]: swapAmount,
      };

      const res = await this.transactionService.createCommitment(amountObject, reserver);

      fireAndForget(
        watchedTransactionsDB.watchItem(
          res.id,
          direction === "out" ? "HF to HOT Swap" : "HOT to HF Swap"
        ),
        "watch swap commitment"
      );
      this.sent = direction;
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
    const precision = this.unitPrecision(this.debitUnit);
    const dot = value.indexOf(".");
    if (isDecimalText(value) && dot !== -1 && value.length - dot - 1 > precision) {
      value = value.slice(0, dot + 1 + precision);
      input.value = value;
    }
    this._debitAmount = value;
  }

  private get swapUnavailable(): boolean {
    return (
      !this.swap || !this.debitUnit || !this.creditUnit || (this.direction === "out" && !this.exit)
    );
  }

  private renderDebitNote(debitSymbol: string) {
    const available = formatNumberExact(this.spendable);
    if (this.overCap) {
      return html`<div class="swap-insufficient-warning" data-testid="unyt-swap-amount-note">
        ${this.overCapMessage}
      </div>`;
    }
    if (this.overBalance) {
      return html`<div class="swap-insufficient-warning" data-testid="unyt-swap-amount-note">
        Insufficient balance (available: ${available} ${debitSymbol})
      </div>`;
    }
    return html`<div class="swap-available-balance" data-testid="unyt-swap-amount-note">
      ${this.cap === null
        ? `Available: ${available} ${debitSymbol}`
        : `Allowed: ${formatNumberExact(this.cap)} ${debitSymbol}`}
    </div>`;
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
        ${this.sent
          ? html`
              <div class="success-message" data-testid="unyt-swap-sent">
                <sl-icon library="material" name="check_circle"></sl-icon>
                <h2>Swap Initiated</h2>
                <p>
                  ${this.sent === "out"
                    ? "Your HF has been deducted from your balance and is undergoing a secure swap into HOT. Your HOT should appear in a few minutes."
                    : "Your HOT has been deducted from your balance and undergoing a secure swap into HF. Your HF should appear in a few minutes."}
                </p>
              </div>
            `
          : this.swapUnavailable
            ? unavailable("Swap is not currently activated")
            : this.blockedReason
              ? unavailable(this.blockedReason)
              : this.showWarning
                ? html`
                    <div class="modal-notice" data-testid="unyt-swap-warning">
                      <sl-icon library="material" name="info"></sl-icon>
                      <p>
                        At this time, we recommend only swapping to HoloFuel if you want to purchase
                        hosting or services in the Decent Marketplace.
                      </p>
                    </div>
                  `
                : html`
                    <div class="swap-sections" data-testid="unyt-swap-form">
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
                            data-testid="unyt-swap-amount"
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
                        ${this.renderDebitNote(debitSymbol)}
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
                    <div class="swap-rate-description" data-testid="unyt-swap-rate">
                      <sl-icon library="material" name="info"></sl-icon>
                      Swapping ${debitSymbol} for ${creditSymbol} at 1:1 rate with the HOT Reserve
                      ${truncateHash(this.swap!.reserver)}
                    </div>
                  `}
        ${this.sent
          ? ""
          : this.showWarning
            ? html`
                <div slot="footer" class="swap-warning-footer">
                  <sl-button
                    variant="primary"
                    class="maintain-capitalization"
                    data-testid="unyt-swap-continue"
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
                      data-testid="unyt-swap-submit"
                      ?loading=${this.isSubmitting}
                      ?disabled=${this.isSubmitting || this.refusal !== null}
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
