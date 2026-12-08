// /**
//  * @deprecated This component is not currently used in the UI and would need significant updates
//  * to work with the new Transaction type structure. It's kept for reference but should not be
//  * imported or used. The component is already commented out in transactions-view.ts.
//  *
//  * To update this component:
//  * - Replace tx_state with tx_type (TransactionType enum)
//  * - Replace spenders/receivers with counterparty array and getSpendersAndReceivers() helper
//  * - Update TransactionData interface to match new Transaction type
//  */

// import { AppClient, encodeHashToBase64 } from "@holochain/client";
// import { css, html, LitElement } from "lit";
// import { customElement, property, state } from "lit/decorators.js";
// import { UnitDetail } from "../../../types/lane";
// import { sharedStyles } from "../../../styles/global-css";
// import { customStyles } from "../../../styles/custom-css";
// import { agreementService } from "../../../services/components/agreement/agreement-service";
// import { transactionService } from "../../../services/components/transaction/transaction-service";
// import "../../contacts/contact-label";
// import { extractErrorMessage } from "../../../utils/formatters";
// import "../../error-message";

// interface TransactionData {
//   id: string;
//   amount: { [key: string]: string };
//   spenders: string[];
//   receivers: string[];
//   tx_state: string;
//   status: string;
//   direction: string;
//   timestamp: number;
//   creator: string;
//   details: {
//     Invoice?: {
//       spender: string;
//       receiver: string;
//       payload: string;
//     };
//   };
//   possible_action?: string;
// }

// @customElement("transaction-confirmation")
// export class ConfirmTransaction extends LitElement {
//   @property({ type: Object }) client!: AppClient;
//   @property({ type: Boolean }) isOpen: boolean = false;
//   @property({ type: Object }) transaction: TransactionData | null = null;
//   @property({ type: String }) action: "accept" | "reject" | "execute" | null = null;
//   @state() private error: [string, string] | null = null;
//   @state() private units: UnitDetail[] = [];
//   @state() private spinning: boolean = false;
//   @state() private _transaction: TransactionData = {
//     id: "",
//     amount: {},
//     spenders: [],
//     receivers: [],
//     tx_state: "",
//     status: "",
//     direction: "",
//     timestamp: 0,
//     creator: "",
//     details: {},
//   };

//   constructor() {
//     super();
//   }

//   async updated(changedProperties: Map<string, any>) {
//     if (changedProperties.has("transaction") && this.transaction) {
//       this._transaction = this.transaction;
//     }
//   }

//   async confirmTransaction(txId: string) {
//     console.log("Confirming transaction with possible action:", this._transaction?.possible_action);
//     this.spinning = true;
//     try {
//       if (this._transaction?.possible_action === "AcceptTx") {
//         this.action = "accept";
//         await transactionService!.acceptTransaction(txId);
//         this.spinning = false;
//         this.dispatchEvent(new CustomEvent("refresh", { bubbles: true, composed: true }));
//       } else if (this._transaction?.possible_action === "Execute") {
//         this.action = "execute";
//         // Extract amount from transaction to get lane_definitions
//         const amount =
//           this._transaction?.amount ||
//           (this._transaction?.details?.ParkedSpend as any)?.new_balance ||
//           (this._transaction?.details?.Parked as any)?.amount;
//         await agreementService!.executeRave(this._transaction?.id || "", {}, amount);
//         this.spinning = false;
//         this.dispatchEvent(new CustomEvent("refresh", { bubbles: true, composed: true }));
//       }
//     } catch (error) {
//       this.spinning = false;
//       console.error("Error confirming transaction:", error);
//       const extracted = extractErrorMessage(error);
//       if (extracted) {
//         console.error("Error details:", extracted);
//         this.error = extracted as [string, string];
//       }
//     }
//   }

//   async rejectTransaction(transaction: TransactionData) {
//     this.spinning = true;
//     try {
//       await transactionService!.rejectTransaction(transaction);
//       this.spinning = false;
//       this.dispatchEvent(new CustomEvent("refresh", { bubbles: true, composed: true }));
//     } catch (error) {
//       this.spinning = false;
//       console.error("Error rejecting transaction:", error);
//       const extracted = extractErrorMessage(error);
//       if (extracted) {
//         console.error("Error details:", extracted);
//         this.error = extracted as [string, string];
//       }
//     }
//   }

//   private _handleDialogOpen() {
//     // Dialog opened
//   }

//   private _handleDialogClose(e: Event) {
//     // Check if the event originated from a copy button
//     const target = e.target as Element;
//     if (target?.tagName === "SL-COPY-BUTTON" || target?.closest("sl-copy-button")) {
//       return; // Don't close dialog if copy button was clicked
//     }

//     // Reset the error state when dialog closes
//     this.error = null;

//     // prevent default close behavior
//     e.preventDefault();
//     e.stopPropagation();
//     this.dispatchEvent(new CustomEvent("close-dialog", { bubbles: true, composed: true }));
//   }

//   public setTransactionData(data: TransactionData) {
//     this.transaction = data;
//   }

//   static styles = [
//     sharedStyles,
//     css`
//       .transaction-content {
//         display: flex;
//         flex-direction: column;
//         gap: 0.9rem;
//       }

//       .transaction-header {
//         text-align: center;
//         padding: 0.2rem 0;
//       }

//       .action-text {
//         font-size: 1.125rem;
//       }

//       .action-accept {
//         font-weight: bold;
//         color: var(--sl-color-success-600);
//       }

//       .action-reject {
//         font-weight: bold;
//         color: var(--sl-color-danger-600);
//       }

//       .transaction-details {
//         display: flex;
//         gap: 1.5rem;
//         align-items: stretch;
//         min-height: 120px;
//       }

//       .participants-card,
//       .amounts-card {
//         flex: 1;
//         display: flex;
//         flex-direction: column;
//         min-height: 120px;
//       }

//       .participants-card::part(base),
//       .amounts-card::part(base) {
//         display: flex;
//         flex-direction: column;
//         height: 100%;
//       }

//       .participants-card::part(body),
//       .amounts-card::part(body) {
//         flex: 1;
//         display: flex;
//         flex-direction: column;
//       }

//       .amount-section {
//         flex: 1;
//         display: flex;
//         flex-direction: column;
//         align-items: flex-end;
//         justify-content: center;
//       }

//       .amount-display {
//         font-size: 2rem;
//         font-weight: 600;
//         text-align: right;
//       }

//       .participants-section {
//         display: flex;
//         flex-direction: column;
//         gap: 0.5rem;
//         flex: 1;
//         justify-content: center;
//       }

//       .participant-group {
//         display: flex;
//         flex-direction: column;
//         gap: 0.2rem;
//       }

//       .participant-label {
//         font-weight: 500;
//         color: var(--sl-color-neutral-700);
//         font-size: 0.875rem;
//       }

//       .action-buttons {
//         display: flex;
//         gap: 1rem;
//         justify-content: center;
//       }

//       sl-button {
//         min-width: 120px;
//       }
//     `,
//     customStyles,
//   ];

//   override render() {
//     const txData = this.transaction || this._transaction;

//     if (!txData) {
//       return html`
//         <sl-dialog
//           ?open=${this.isOpen}
//           @sl-show=${this._handleDialogOpen}
//           @sl-hide=${this._handleDialogClose}
//           label="Transaction Confirmation"
//           no-header
//         >
//           <div class="transaction-content">
//             <sl-alert variant="neutral" open>
//               <sl-icon slot="icon" name="info-circle"></sl-icon>
//               No transaction data available.
//             </sl-alert>
//           </div>

//           <div slot="footer" class="action-buttons">
//             <sl-button variant="default" @click=${this._handleDialogClose}> Close </sl-button>
//           </div>
//         </sl-dialog>
//       `;
//     }

//     return html`
//       <sl-dialog
//         ?open=${this.isOpen}
//         @sl-show=${this._handleDialogOpen}
//         @sl-hide=${this._handleDialogClose}
//         label="Transaction Confirmation"
//         no-header
//       >
//         ${this.error
//           ? html`<error-message
//               .toastMessage=${this.error}
//               @blur=${(this.error = null)}
//             ></error-message>`
//           : ""}

//         <div class="transaction-content">
//           <div class="transaction-header">
//             <div class="action-text">
//               Do you want to
//               <span class="action-${this.action}"
//                 >${this.action == "accept" &&
//                 txData.spenders.includes(encodeHashToBase64(this.client.myPubKey))
//                   ? "approve"
//                   : this.action}</span
//               >
//               this?
//             </div>
//           </div>

//           <div class="transaction-details">
//             <sl-card class="participants-card">
//               <div class="participants-section">
//                 <div class="participant-group">
//                   <div class="participant-label">From:</div>
//                   ${txData.spenders.map(
//                     (spender: string) => html` <contact-label pubkey=${spender}></contact-label> `
//                   )}
//                 </div>

//                 <div class="participant-group">
//                   <div class="participant-label">To:</div>
//                   ${txData.receivers.map(
//                     (receiver: string) => html` <contact-label pubkey=${receiver}></contact-label> `
//                   )}
//                 </div>
//               </div>
//             </sl-card>

//             <sl-card class="amounts-card">
//               <div class="amount-section">
//                 ${Object.keys(txData.amount).map(key => {
//                   const unit = this.units.find(u => u.index === parseInt(key));
//                   return html`
//                     <div class="amount-display">
//                       <sl-format-number
//                         value="${txData.amount[key]}"
//                         type="decimal"
//                       ></sl-format-number>
//                       ${unit?.unit_symbol || ""}
//                     </div>
//                   `;
//                 })}
//               </div>
//             </sl-card>
//           </div>

//           <!-- <pre class="transaction-data">${JSON.stringify(txData, null, 2)}</pre> -->

//           <!-- warn users they cannot change their mind later -->
//           <sl-alert variant="warning" open>
//             <sl-icon slot="icon" name="exclamation-triangle"></sl-icon>
//             <span>
//               Once you
//               ${this.action == "accept" &&
//               txData.spenders.includes(encodeHashToBase64(this.client.myPubKey))
//                 ? "approve"
//                 : this.action},
//               you cannot change your mind later.
//             </span>
//           </sl-alert>

//           ${txData.possible_action && txData.status === "Actionable"
//             ? html`
//                 <div class="action-buttons">
//                   <sl-button variant="default" @click=${() => (this.isOpen = false)}>
//                     <sl-icon slot="prefix" library="material" name="close"></sl-icon>
//                     Cancel
//                   </sl-button>

//                   <sl-button
//                     variant=${this.action != "reject" ? "success" : "danger"}
//                     ?loading=${this.spinning}
//                     @click=${() =>
//                       this.action == "reject"
//                         ? this.rejectTransaction(txData)
//                         : this.confirmTransaction(txData.id)}
//                   >
//                     <sl-icon slot="prefix" library="material" name="check"></sl-icon>
//                     ${this.action == "accept" &&
//                     txData.spenders.includes(encodeHashToBase64(this.client.myPubKey))
//                       ? "approve"
//                       : this.action}
//                   </sl-button>
//                 </div>
//               `
//             : ""}
//         </div>
//       </sl-dialog>
//     `;
//   }
// }
