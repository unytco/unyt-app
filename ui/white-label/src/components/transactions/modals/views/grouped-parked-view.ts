import { Task } from "@lit/task";
import { css, html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { getCopy } from "../../../../copy/copy";
import { agreementService } from "../../../../services/components/agreement/agreement-service";
import { customStyles } from "../../../../styles/custom-css";
import { sharedStyles } from "../../../../styles/global-css";
import { SmartAgreement } from "../../../../types/agreement";
import { UnitDetail } from "../../../../types/lane";
import { AgreementRequiredAction, Transaction } from "../../../../types/transactions";
import { truncateHash, addDecimalStrings } from "../../../../utils/formatters";
import { getSpendersAndReceivers, isDetailsVariant } from "../../../../utils/transaction-helpers";
import "../../../contacts/contact-label";
import "../../../error-message";
import "../../../identicon/identicon-component";

@customElement("grouped-parked-view")
export class GroupedParkedView extends LitElement {
  @property({ type: Object }) transaction!: Transaction;
  @property({ type: Array }) units: UnitDetail[] = [];
  @state() private error: string | [string, string] | null = null;
  @state() private transactionsExpanded: boolean = true;
  @state() private fetchedAgreement: SmartAgreement | null = null;
  @state() private spenderFields: Object = {};

  private _fetchAgreementTask = new Task(this, {
    args: () => [this.transaction?.id] as const,
    task: async ([agreementId]) => {
      if (!agreementId) return;
      try {
        const res = await agreementService.getAgreementSimple(agreementId);
        if (res) {
          this.fetchedAgreement = res;
        } else {
          console.error("Failed to fetch agreement details for ", agreementId);
        }
      } catch (e) {
        console.error("Error fetching agreement details for", agreementId, e);
      }
    },
    autoRun: true,
  });

  static override styles = [
    sharedStyles,
    customStyles,
    css`
      .amount-label {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-600);
        text-transform: uppercase;
        letter-spacing: 0.05em;
        margin-bottom: 0.25rem;
      }

      .transactions-section {
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border-radius: 6px;
        border: 1px solid var(--sl-color-neutral-200);
        margin-bottom: 1rem;
        overflow: hidden;
      }

      .transactions-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0.75rem;
        background: var(--sl-color-neutral-50);
        cursor: pointer;
        border: none;
        width: 100%;
        transition: background-color 0.2s ease;
      }

      .transactions-header:hover {
        background: var(--sl-color-neutral-100);
      }

      .transactions-content {
        padding: 0.75rem;
        border-top: 1px solid var(--sl-color-neutral-200);
      }

      .transaction-item {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        padding: 0.75rem;
        margin-bottom: 0.5rem;
        background: var(--sl-color-neutral-25);
        border-radius: 4px;
        border: 1px solid var(--sl-color-neutral-200);
      }

      .transaction-item:last-child {
        margin-bottom: 0;
      }

      .transaction-info {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }

      .transaction-id {
        color: var(--sl-color-neutral-500);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 200px;
        font-family: monospace;
        font-size: 0.875rem;
      }

      .transaction-id-container {
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }

      .transaction-participants {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        font-size: 0.875rem;
        flex-wrap: wrap;
      }

      .transaction-amount {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        font-size: 0.875rem;
        color: var(--sl-color-neutral-700);
      }

      .chevron-icon {
        transition: transform 0.2s ease;
      }

      .chevron-icon.expanded {
        transform: rotate(180deg);
      }

      .spender-fields {
        margin-top: 1rem;
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        margin-bottom: 1rem;
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border-radius: 6px;
        padding: 0.75rem;
        border: 1px solid var(--sl-color-neutral-200);
      }
    `,
  ];

  private calculateInvoicedAmount(): Record<string, string> {
    if (!isDetailsVariant(this.transaction.details, "GroupedParked")) return {};
    const transactions = this.transaction.details.GroupedParked.attached_transactions || [];
    const invoiced: Record<string, string> = {};

    transactions.forEach((tx: Transaction) => {
      // Parked transactions are invoices
      if (isDetailsVariant(tx.details, "Parked")) {
        Object.entries(tx.amount).forEach(([key, value]) => {
          invoiced[key] = addDecimalStrings(invoiced[key] || "0", value);
        });
      }
    });

    return invoiced;
  }

  private calculateSpentAmount(): Record<string, string> {
    if (!isDetailsVariant(this.transaction.details, "GroupedParked")) return {};
    const transactions = this.transaction.details.GroupedParked.attached_transactions || [];
    const spent: Record<string, string> = {};

    transactions.forEach((tx: Transaction) => {
      // ParkedSpend transactions are spends
      if (isDetailsVariant(tx.details, "ParkedSpend")) {
        Object.entries(tx.amount).forEach(([key, value]) => {
          spent[key] = addDecimalStrings(spent[key] || "0", value);
        });
      }
    });

    return spent;
  }

  renderSpenderFields() {
    const spenderInputs = this.fetchedAgreement?.input_rules.filter(
      input =>
        input.instruction &&
        typeof input.instruction === "object" &&
        "ProvidedBy" in input.instruction &&
        input.instruction.ProvidedBy === "spender" &&
        input.name != "spender_allocations"
    );
    return spenderInputs?.map(input => {
      return html`
        <sl-input
          class="spender-input"
          label=${input.name || getCopy("unknown-input")}
          placeholder=${input?.name || getCopy("enter-value")}
          .value=${(this.spenderFields as Record<string, string>)[input.name || ""] || ""}
          @sl-input=${(e: any) => {
            this.spenderFields = {
              ...this.spenderFields,
              [input.name || ""]: e.target.value,
            };
          }}
        ></sl-input>
      `;
    });
  }

  renderExecutorFields() {
    const executorInputs = this.fetchedAgreement?.input_rules.filter(
      input =>
        input.instruction &&
        typeof input.instruction === "object" &&
        ("ExecutorProvided" in input.instruction || "ExecutorProvidedPerLink" in input.instruction)
    );
    console.log("Executor inputs:", executorInputs);
    return executorInputs?.map(input => {
      return html`
        <sl-input
          class="executor-input"
          label=${input.name || getCopy("unknown-input")}
          placeholder=${input?.name || getCopy("enter-value")}
          .value=${(this.spenderFields as Record<string, string>)[input.name || ""] || ""}
          @sl-input=${(e: any) => {
            this.spenderFields = {
              ...this.spenderFields,
              [input.name || ""]: e.target.value,
            };
          }}
        ></sl-input>
      `;
    });
  }

  override render() {
    if (!isDetailsVariant(this.transaction.details, "GroupedParked")) {
      return html`<div>${getCopy("no-grouped-parked-data-available")}</div>`;
    }
    const groupedDetails = (
      this.transaction.details as {
        GroupedParked: {
          attached_transactions: Transaction[];
          required_action: AgreementRequiredAction;
        };
      }
    ).GroupedParked;
    return html`
      ${this.error
        ? html`
            <error-message
              .toastMessage=${this.error}
              @error-dismissed=${() => (this.error = null)}
            ></error-message>
          `
        : ""}

      <div class="transactions-section">
        <button
          class="transactions-header"
          @click=${() => (this.transactionsExpanded = !this.transactionsExpanded)}
          type="button"
        >
          <div class="amount-label" style="margin-bottom: 0;">
            ${getCopy("attached-interactions")} (${groupedDetails.attached_transactions.length})
          </div>
          <sl-icon
            library="material"
            name="expand_more"
            class="chevron-icon ${this.transactionsExpanded ? "expanded" : ""}"
          ></sl-icon>
        </button>
        ${this.transactionsExpanded
          ? html`
              <div class="transactions-content">
                ${groupedDetails.attached_transactions.map(tx => {
                  const { spenders, receivers } = getSpendersAndReceivers(tx);
                  return html`
                    <div class="transaction-item">
                      <div class="transaction-info">
                        <div class="transaction-id-container">
                          <identicon-component
                            .pubkey=${tx.id}
                            size="20"
                            avatarType="discs"
                            shape="square"
                          ></identicon-component>
                          <div class="transaction-id">${truncateHash(tx.id)}</div>
                        </div>
                        <div class="transaction-participants">
                          <span>${getCopy("from")}:</span>
                          ${spenders.map(
                            spender => html` <contact-label pubkey=${spender}></contact-label> `
                          )}
                          <span>${getCopy("to")}:</span>
                          ${receivers.map(
                            receiver => html` <contact-label pubkey=${receiver}></contact-label> `
                          )}
                        </div>
                        <div class="transaction-amount">
                          ${Object.entries(tx.amount).map(([key, value]) => {
                            const unit = this.units.find(u => u.index == parseInt(key));
                            return html`<div>
                              ${value} ${unit?.unit_symbol || getCopy("units")}
                            </div>`;
                          })}
                        </div>
                      </div>
                    </div>
                  `;
                })}
              </div>
            `
          : ""}
      </div>

      ${this.fetchedAgreement
        ? html`<div class="spender-fields">
            ${this.renderSpenderFields()}${this.renderExecutorFields()}
          </div>`
        : ""}
    `;
  }
}
