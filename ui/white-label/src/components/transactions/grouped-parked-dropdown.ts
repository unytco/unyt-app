import { html, css, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { customStyles } from "../../styles/custom-css";
import { AgreementRequiredAction, Transaction } from "../../types/transactions";
import { getTransactionType, isDetailsVariant } from "../../utils/transaction-helpers";
import { UnitDetail } from "../../types/lane";
import { connectionService } from "../../services/client/connection-service";
import { LiveLitElement } from "../../services/client/signal-store/store";
import "../contacts/contact-label";
import { getCopy } from "../../copy/copy";
import { formatNumberExact, getUnitPrecision, addDecimalStrings } from "../../utils/formatters";

@customElement("grouped-parked-dropdown")
export class GroupedParkedDropdown extends LiveLitElement {
  @property({ type: Object }) transaction!: Transaction;

  @state() private isExpanded: boolean = false;
  @state() private selectedTransactions: Set<number> = new Set();

  private get units(): UnitDetail[] {
    const unitsResult = connectionService.unytStore?.globalUnits.get();
    return unitsResult?.status === "completed" ? (unitsResult.value as UnitDetail[]) : [];
  }

  override async connectedCallback() {
    super.connectedCallback();
    document.addEventListener("click", this.handleClickOutside);
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("transaction")) this.initializeSelection();
  }

  private initializeSelection() {
    if (!isDetailsVariant(this.transaction.details, "GroupedParked")) return;
    const transactions = this.transaction.details.GroupedParked.attached_transactions || [];
    this.selectedTransactions = new Set(transactions.map((_: Transaction, index: number) => index));
    this.dispatchSelectionChange();
  }

  private toggleTransactionSelection(index: number) {
    const newSelection = new Set(this.selectedTransactions);
    if (newSelection.has(index)) {
      newSelection.delete(index);
    } else {
      newSelection.add(index);
    }
    this.selectedTransactions = newSelection;
    this.dispatchSelectionChange();
  }

  private selectAll() {
    if (!isDetailsVariant(this.transaction.details, "GroupedParked")) return;
    const transactions = this.transaction.details.GroupedParked.attached_transactions || [];
    this.selectedTransactions = new Set(transactions.map((_: Transaction, index: number) => index));
    this.dispatchSelectionChange();
  }

  private dispatchSelectionChange() {
    if (!isDetailsVariant(this.transaction.details, "GroupedParked")) return;
    const transactions = this.transaction.details.GroupedParked.attached_transactions || [];
    const selectedTxs = Array.from(this.selectedTransactions)
      .map(index => transactions[index])
      .filter(Boolean);

    this.dispatchEvent(
      new CustomEvent("selection-changed", {
        detail: { selectedTransactions: selectedTxs },
        bubbles: true,
        composed: true,
      })
    );
  }

  static override styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        position: relative;
      }

      .dropdown-container {
        position: relative;
        width: 100%;
      }

      .dropdown-trigger {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0.75rem;
        background: var(--sl-color-neutral-0);
        border: 1px solid var(--sl-color-neutral-300);
        border-radius: 6px;
        cursor: pointer;
        transition: all 0.2s ease;
        min-height: 2.5rem;
      }

      .dropdown-trigger:hover {
        border-color: var(--sl-color-neutral-400);
        background: var(--sl-color-neutral-50);
      }

      .dropdown-trigger.expanded {
        border-color: var(--sl-color-primary-500);
        box-shadow: 0 0 0 1px var(--sl-color-primary-500);
      }

      .trigger-content {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        flex: 1;
        min-width: 0;
      }

      .trigger-text {
        font-size: 0.875rem;
        color: var(--sl-color-neutral-700);
        font-weight: 500;
      }

      .trigger-icon {
        color: var(--sl-color-neutral-500);
        transition: transform 0.2s ease;
      }

      .trigger-icon.expanded {
        transform: rotate(180deg);
      }

      .dropdown-content {
        display: block;
        background: var(--sl-color-neutral-50);
        border: 1px solid var(--sl-color-neutral-300);
        border-radius: 6px;
        margin-top: 0.75rem;
        padding: 1rem;
        max-height: 600px;
        overflow-y: auto;
        min-height: 100px;
      }

      .amounts-section {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 1rem;
        margin-bottom: 1rem;
      }

      .amount-card {
        background: white;
        border-radius: 6px;
        padding: 0.75rem;
        border: 1px solid var(--sl-color-neutral-200);
      }

      .amount-label {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-600);
        text-transform: uppercase;
        letter-spacing: 0.05em;
        margin-bottom: 0.25rem;
      }

      .amount-value {
        font-size: 1.1rem;
        font-weight: 600;
        color: var(--sl-color-neutral-700);
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }

      .transactions-section {
        margin-top: 1rem;
      }

      .section-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0.5rem 0;
        user-select: none;
      }

      .section-title-wrapper {
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }

      .section-title {
        font-size: 0.875rem;
        font-weight: 600;
        color: var(--sl-color-neutral-700);
      }

      .transaction-count {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-500);
        margin-left: 0.5rem;
      }

      .select-all-button {
        font-size: 0.75rem;
      }

      .toggle-icon {
        transition: transform 0.2s ease;
      }

      .toggle-icon.expanded {
        transform: rotate(180deg);
      }

      .transactions-list {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        margin-top: 0.5rem;
      }

      .transaction-item {
        background: white;
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: 4px;
        padding: 0.75rem;
        display: flex;
        gap: 0.75rem;
        transition: all 0.2s ease;
      }

      .transaction-item.selected {
        border-color: var(--sl-color-primary-500);
        background: var(--sl-color-primary-50);
      }

      .transaction-checkbox {
        flex-shrink: 0;
        display: flex;
        align-items: flex-start;
        padding-top: 0.25rem;
      }

      .transaction-content {
        flex: 1;
        min-width: 0;
      }

      .transaction-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 0.5rem;
      }

      .transaction-type {
        font-size: 0.75rem;
        font-weight: 600;
        color: var(--sl-color-neutral-700);
        text-transform: uppercase;
        letter-spacing: 0.05em;
      }

      .transaction-amount {
        font-size: 0.875rem;
        font-weight: 600;
        color: var(--sl-color-neutral-700);
      }

      .transaction-timestamp {
        font-size: 0.75rem;
        font-weight: 500;
        color: var(--sl-color-neutral-600);
      }

      .transaction-details {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        font-size: 0.75rem;
        color: var(--sl-color-neutral-600);
      }

      .detail-row {
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }

      .detail-label {
        font-weight: 500;
        min-width: 60px;
      }

      .detail-label {
        font-weight: 500;
        min-width: 60px;
      }

      .payload-value {
        word-break: break-word;
        overflow-wrap: break-word;
        max-width: 100%;
        font-family: monospace;
        font-size: 0.7rem;
        line-height: 1.4;
      }

      sl-checkbox::part(control control--checked) {
        background-color: var(--sl-color-success-500);
        border-color: var(--sl-color-success-600);
      }

      @media (max-width: 768px) {
        .amounts-section {
          grid-template-columns: 1fr;
        }
      }
    `,
    customStyles,
  ];

  private toggleDropdown(e?: Event) {
    if (e) {
      e.stopPropagation();
    }
    this.isExpanded = !this.isExpanded;
    console.log("Dropdown toggled, isExpanded:", this.isExpanded);
  }

  private formatAmount(amount: Record<string, string>) {
    const entries = Object.entries(amount);
    if (entries.length === 0) return html`<div>0 Units</div>`;

    return entries.map(([key, value]) => {
      const unit = this.units.find(u => u.index === parseInt(key));
      const formatted = formatNumberExact(value, getUnitPrecision(unit));
      return html`<div>${formatted} ${unit?.unit_symbol || "Units"}</div>`;
    });
  }

  /** Submit pays or executes only the selected transactions. */
  private selectedTotal(kind: "Parked" | "ParkedSpend"): Record<string, string> {
    if (!("GroupedParked" in this.transaction.details)) return {};
    const transactions = this.transaction.details.GroupedParked.attached_transactions || [];
    const total: Record<string, string> = {};

    for (const index of this.selectedTransactions) {
      const tx = transactions[index];
      if (!tx || !isDetailsVariant(tx.details, kind)) continue;
      Object.entries(tx.amount).forEach(([key, value]) => {
        total[key] = addDecimalStrings(total[key] || "0", value);
      });
    }

    return total;
  }

  private handleClickOutside = (event: MouseEvent) => {
    const path = event.composedPath();

    if (!path.includes(this)) {
      this.isExpanded = false;
    }
  };

  override disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("click", this.handleClickOutside);
  }

  override render() {
    if (!("GroupedParked" in this.transaction.details)) {
      return html`<div>No grouped transaction details available</div>`;
    }

    const groupedDetails = this.transaction.details.GroupedParked;
    const transactions = groupedDetails.attached_transactions || [];
    const invoicedLabel =
      groupedDetails.required_action === AgreementRequiredAction.AcceptPayingParkedInvoice
        ? getCopy("total-to-pay")
        : "Total Invoiced";

    return html`
      <div class="dropdown-container">
        <div
          class="dropdown-trigger ${this.isExpanded ? "expanded" : ""}"
          @click=${this.toggleDropdown}
          tabindex="0"
          role="button"
          aria-expanded=${this.isExpanded}
          aria-haspopup="true"
        >
          <div class="trigger-content">
            <sl-icon library="material" name="group_work"></sl-icon>
            <div class="trigger-text">
              ${getCopy("view-attached-transactions")} (${transactions.length})
            </div>
          </div>

          <sl-icon
            library="material"
            name="expand_more"
            class="trigger-icon ${this.isExpanded ? "expanded" : ""}"
          >
          </sl-icon>
        </div>

        ${this.isExpanded
          ? html`
              <div class="dropdown-content">
                <div class="amounts-section">
                  <div class="amount-card">
                    <div class="amount-label">${invoicedLabel}</div>
                    <div class="amount-value">
                      ${this.formatAmount(this.selectedTotal("Parked"))}
                    </div>
                  </div>
                  <div class="amount-card">
                    <div class="amount-label">Total Spent</div>
                    <div class="amount-value">
                      ${this.formatAmount(this.selectedTotal("ParkedSpend"))}
                    </div>
                  </div>
                </div>

                <div class="transactions-section">
                  <div class="section-header">
                    <div class="section-title-wrapper">
                      <span class="section-title">Individual Transactions</span>
                      <span class="transaction-count"
                        >(${this.selectedTransactions.size}/${transactions.length} selected)</span
                      >
                    </div>
                    ${this.selectedTransactions.size < transactions.length
                      ? html`
                          <sl-button
                            class="select-all-button"
                            size="small"
                            variant="default"
                            @click=${this.selectAll}
                          >
                            <sl-icon slot="prefix" library="material" name="check_circle"></sl-icon>
                            Select All
                          </sl-button>
                        `
                      : ""}
                  </div>

                  <div class="transactions-list">
                    ${transactions.map(
                      (tx: Transaction, index: number) => html`
                        <div
                          class="transaction-item ${this.selectedTransactions.has(index)
                            ? "selected"
                            : ""}"
                        >
                          <div class="transaction-checkbox">
                            <sl-checkbox
                              ?checked=${this.selectedTransactions.has(index)}
                              @sl-change=${() => this.toggleTransactionSelection(index)}
                            ></sl-checkbox>
                          </div>
                          <div class="transaction-content">
                            <div class="transaction-header">
                              <div class="transaction-type">${getTransactionType(tx)}</div>
                              <div class="transaction-timestamp">
                                <sl-format-date
                                  date="${new Date(Math.floor(tx.timestamp / 1000))}"
                                  month="short"
                                  day="numeric"
                                  year="numeric"
                                  hour="numeric"
                                  minute="numeric"
                                >
                                </sl-format-date>
                              </div>
                            </div>
                            <div class="transaction-details">
                              <div class="detail-row">
                                <span class="detail-label">Amount:</span>
                                <div class="transaction-amount">
                                  ${Object.entries(tx.amount).map(([key, value]) => {
                                    const unit = this.units.find(u => u.index === parseInt(key));
                                    return html`${value} ${unit?.unit_symbol || "Units"}`;
                                  })}
                                </div>
                              </div>
                              ${isDetailsVariant(tx.details, "Parked") &&
                              tx.details.Parked.attached_payload
                                ? html`
                                    <div class="detail-row">
                                      <span class="detail-label">Attached Payload:</span>
                                      <div class="payload-value">
                                        ${JSON.stringify(tx.details.Parked.attached_payload)}
                                      </div>
                                    </div>
                                  `
                                : ""}
                              ${isDetailsVariant(tx.details, "ParkedSpend") &&
                              tx.details.ParkedSpend.attached_payload
                                ? html`
                                    <div class="detail-row">
                                      <span class="detail-label">Attached Payload:</span>
                                      <div class="payload-value">
                                        ${JSON.stringify(tx.details.ParkedSpend.attached_payload)}
                                      </div>
                                    </div>
                                  `
                                : ""}
                              <div class="detail-row">
                                <span class="detail-label">Creator:</span>
                                <contact-label .pubkey=${tx.creator}></contact-label>
                              </div>
                            </div>
                          </div>
                        </div>
                      `
                    )}
                  </div>
                </div>
              </div>
            `
          : ""}
      </div>
    `;
  }
}
