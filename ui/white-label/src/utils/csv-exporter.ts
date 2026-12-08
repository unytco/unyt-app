import { AppClient, encodeHashToBase64 } from "@holochain/client";
import { Transaction, TransactionType, Units } from "../types/transactions";
import { LaneResponse, UnitDetail } from "../types/lane";
import { contactsDB } from "../services/db/contacts-db";
import {
  getNoteFromTransaction,
  getSmartAgreementTitle,
  formatAgreementDisplayTitle,
  getLaneDefsFromTransaction,
  isCreditOrDebit,
  isDetailsVariant,
  getInteractionCategory,
  getInteractionType,
  isRequestTransaction,
} from "./transaction-helpers";
import { TableType, getAllMyRoles } from "./general";
import { addDecimalStrings } from "./formatters";
import { formatFeesOwed } from "./fees";

export interface CSVExportOptions {
  filename?: string;
  includeHeaders?: boolean;
  dateFormat?: "iso" | "readable";
}

export class CSVExporter {
  private client: AppClient;
  private units: UnitDetail[];
  private swimlanes: LaneResponse[];

  constructor(client: AppClient, units: UnitDetail[], swimlanes: LaneResponse[]) {
    this.client = client;
    this.units = units;
    this.swimlanes = swimlanes;
  }

  /**
   * Convert transactions to CSV format with dynamic unit columns
   */
  async convertToCSV(
    transactions: Transaction[],
    options: CSVExportOptions = {},
    ledgerState = false
  ): Promise<string> {
    if (transactions.length === 0) {
      return "";
    }

    const { includeHeaders = true, dateFormat = "iso" } = options;

    // Sort transactions by timestamp (oldest first)
    const sortedTransactions = [...transactions].sort((a, b) => a.timestamp - b.timestamp);

    // Find all unique unit types across all transactions
    const allUnitTypes = new Set<string>();
    sortedTransactions.forEach(tx => {
      if (tx.amount) {
        Object.keys(tx.amount).forEach(unitIndex => {
          allUnitTypes.add(unitIndex);
        });
      }
    });

    // Convert to sorted array for consistent column ordering
    const unitColumns = Array.from(allUnitTypes).sort((a, b) => parseInt(a) - parseInt(b));

    // Pre-index contacts and units: an O(N) lookup per row hangs the browser on lists
    // of 5k+ transactions. Safe because neither changes while an export runs.
    let contacts = await contactsDB.getContacts();
    const contactMap = new Map(contacts.map(c => [c.pubkey, c.name]));
    const unitMap = new Map(this.units.map(u => [u.index.toString(), u]));
    const unitToLaneMap = new Map<string, LaneResponse>();
    unitColumns.forEach(unitIndex => {
      const swimlane = this.swimlanes.find(lane => {
        const serviceUnits = lane.definition.service_units;
        if (serviceUnits instanceof Map) return serviceUnits.has(unitIndex);
        return (
          typeof serviceUnits === "object" && serviceUnits !== null && unitIndex in serviceUnits
        );
      });
      if (swimlane) unitToLaneMap.set(unitIndex, swimlane);
    });

    const amountHeaders = unitColumns.map(unitIndex => {
      const unitDetail = unitMap.get(unitIndex);
      const swimlane = unitToLaneMap.get(unitIndex);
      const unitSymbol = unitDetail?.unit_symbol || `Unit ${unitIndex}`;
      if (swimlane) {
        return `${swimlane.basic_properties.name} - ${unitSymbol}`;
      }
      return `${unitSymbol}`;
    });

    const balanceHeaders = unitColumns.map(unitIndex => {
      const unitDetail = unitMap.get(unitIndex);
      const swimlane = unitToLaneMap.get(unitIndex);
      const unitSymbol = unitDetail?.unit_symbol || `Unit ${unitIndex}`;
      if (swimlane) {
        return `Balance: ${swimlane.basic_properties.name} - ${unitSymbol}`;
      }
      return `Balance: ${unitSymbol}`;
    });

    // Add expected balance columns
    const expectedBalanceHeaders = unitColumns.map(unitIndex => {
      const unitDetail = unitMap.get(unitIndex);
      const swimlane = unitToLaneMap.get(unitIndex);
      const unitSymbol = unitDetail?.unit_symbol || `Unit ${unitIndex}`;
      if (swimlane) {
        return `Expected Balance: ${swimlane.basic_properties.name} - ${unitSymbol}`;
      }
      return `Expected Balance: ${unitSymbol}`;
    });

    const headers = [
      "Date",
      ...(!ledgerState ? ["Smart Agreement"] : []),
      ...amountHeaders,
      "Interaction Type",
      "Direction",
      "Stage",
      "Role",
      "Counterparty",
      ...expectedBalanceHeaders,
      ...balanceHeaders,
      ...(ledgerState ? ["Accrued fees"] : []),
      "Note",
      "Transaction ID",
    ];

    // Convert transactions to CSV rows
    const myPubKey = this.client?.myPubKey ? encodeHashToBase64(this.client.myPubKey) : "";

    // Track latest balance for each unit to handle transactions without ledger data (like Rejects)
    const runningBalances: Record<string, string> = {};
    unitColumns.forEach(unitIndex => {
      runningBalances[unitIndex] = "0";
    });

    const rows = sortedTransactions.map(tx => {
      const roles = getAllMyRoles(tx).join("; ");
      // Determine type of interaction (Payment vs Trade)
      const interactionCategory = getInteractionCategory(tx);
      const interactionType = getInteractionType(tx);
      const creditOrDebit = isCreditOrDebit(tx, myPubKey);

      const isRave = tx.tx_type === "RAVE";

      const isRequest = isRequestTransaction(tx);

      const isCounterProposal =
        tx.tx_type === "Proposal" &&
        isDetailsVariant(tx.details, "Proposal") &&
        !!tx.details.Proposal.previous_proposal;

      let stageLabel = isRave ? "Receipt" : tx.tx_type === "Accept" ? "Acceptance" : tx.tx_type;

      if (isCounterProposal && interactionCategory !== "trade") {
        stageLabel = "Counter Proposal";
      } else if (isRequest) {
        stageLabel = "Request";
      }

      // Get note and smart agreement title using helper functions
      const note = getNoteFromTransaction(tx) || "";
      const rawSmartAgreement = getSmartAgreementTitle(tx) || "";
      const smartAgreement = rawSmartAgreement
        ? formatAgreementDisplayTitle(
            rawSmartAgreement,
            this.swimlanes,
            getLaneDefsFromTransaction(tx)
          )
        : "";

      // Format date
      const date =
        dateFormat === "readable"
          ? new Date(Math.floor(tx.timestamp / 1000)).toLocaleString()
          : new Date(Math.floor(tx.timestamp / 1000)).toISOString();

      const balanceData =
        (isDetailsVariant(tx.details, "ParkedSpend") ? tx.details.ParkedSpend.new_balance : null) ||
        (isDetailsVariant(tx.details, "Accept") ? tx.details.Accept.ledger.balance : null) ||
        (isDetailsVariant(tx.details, "Commitment")
          ? tx.details.Commitment.ledger.balance
          : null) ||
        (isDetailsVariant(tx.details, "Proposal") ? tx.details.Proposal.ledger.balance : null) ||
        (isDetailsVariant(tx.details, "Reclaim") ? tx.details.Reclaim.ledger.balance : null) ||
        (isDetailsVariant(tx.details, "Receipt") ? tx.details.Receipt.ledger.balance : null) ||
        (isDetailsVariant(tx.details, "Reject") ? tx.details.Reject.ledger.balance : null) ||
        null;

      // Get counterparty (exclude current user from the list)
      const creatorIsMe = tx.creator === myPubKey;
      const counterparty = tx.counterparty.filter(party => party !== myPubKey);

      if (counterparty.length === 0) {
        if (!creatorIsMe) {
          counterparty.push(tx.creator);
        } else {
          counterparty.push("Me");
        }
      }
      // Add unit amounts (0 if not present in this transaction)
      const unitAmounts = unitColumns.map(unitIndex => {
        let amount = tx.amount?.[unitIndex] || "0";

        // MATCH UI LOGIC: Always show the raw sign from the record itself
        // (Commitments for requests are stored as +2, payments as -2)
        if (amount !== "0" && unitIndex === "0") {
          if (!amount.startsWith("-") && !amount.startsWith("+")) {
            amount = `+${amount}`;
          }
        }
        return amount;
      });

      // Add balance amounts for each unit (uses tracked running balance if transaction has no ledger data)
      const unitBalances = unitColumns.map(unitIndex => {
        if (balanceData && typeof balanceData === "object") {
          const bal = (balanceData as any)[unitIndex] || "0";
          runningBalances[unitIndex] = bal;
          return bal;
        }
        return runningBalances[unitIndex] || "0";
      });

      // Add expected balance amounts for each unit
      const unitExpectedBalances = unitColumns.map(unitIndex => {
        const actualBalance = runningBalances[unitIndex] || "0";

        // If it's an incoming commitment/proposal (request), it hasn't affected the balance yet
        if (
          (tx.tx_type === TransactionType.Commitment || tx.tx_type === TransactionType.Proposal) &&
          creditOrDebit === "credit"
        ) {
          return addDecimalStrings(actualBalance, tx.amount?.[unitIndex] || "0");
        }

        return actualBalance;
      });

      let counterpartyNames = counterparty.map(pubkey => contactMap.get(pubkey) || pubkey);

      let feesOwed: Units | undefined;
      if (isDetailsVariant(tx.details, "ParkedSpend")) {
        feesOwed = tx.details.ParkedSpend.fees_owed;
      } else if (isDetailsVariant(tx.details, "Accept")) {
        feesOwed = tx.details.Accept.ledger.fees_owed;
      } else if (isDetailsVariant(tx.details, "Reclaim")) {
        feesOwed = tx.details.Reclaim.ledger.fees_owed;
      }
      // One cell, not a column per unit: a fee can be owed on a unit this page never
      // spent, and the unit columns come from the transaction amounts.
      const fees = formatFeesOwed(
        feesOwed,
        unitIndex => unitMap.get(unitIndex)?.unit_symbol || `Unit ${unitIndex}`
      );

      return [
        date,
        ...(!ledgerState ? [smartAgreement] : []),
        ...unitAmounts,
        interactionType === "agreement"
          ? "Agreement"
          : interactionCategory === "trade"
            ? "Trade"
            : "Payment",
        isRave
          ? "Execute"
          : interactionCategory === "trade"
            ? "2-way"
            : creditOrDebit === "credit"
              ? "Inbound"
              : "Outbound",
        stageLabel,
        roles,
        counterpartyNames.join("; "),
        ...unitExpectedBalances,
        ...unitBalances,
        ...(ledgerState ? [fees] : []),
        note,
        `https://explore.unyt.co/get?tx_id=${tx.id}`,
      ];
    });

    const dataRows = includeHeaders ? [headers, ...rows] : rows;
    const csvContent = dataRows
      .map(row => row.map(field => `"${String(field).replace(/"/g, '""')}"`).join(","))
      .join("\n");

    return csvContent;
  }

  /**
   * Download transactions as CSV file
   */
  async downloadCSV(
    transactions: Transaction[],
    options: CSVExportOptions = {},
    ledgerState = false
  ): Promise<void> {
    if (transactions.length === 0) {
      console.warn("No transaction data to export");
      return;
    }

    const { filename } = options;
    const csvContent = await this.convertToCSV(transactions, options, ledgerState);
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });

    // Create download link
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.setAttribute("href", url);

    // Generate filename
    const finalFilename = filename || this.generateFilename();
    link.setAttribute("download", finalFilename);

    // Trigger download
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    // Clean up
    URL.revokeObjectURL(url);
  }

  /**
   * Generate a default filename with current date
   */
  private generateFilename(): string {
    const now = new Date();
    const dateStr = now.toISOString().split("T")[0]; // YYYY-MM-DD format
    return `transaction-history-${dateStr}.csv`;
  }

  /**
   * Filter transactions by type
   */
  static filterTransactionsByType(
    transactions: Transaction[],
    types: TransactionType[]
  ): Transaction[] {
    return transactions.filter(tx => types.includes(tx.tx_type));
  }

  /**
   * Export filtered transactions - Completed transactions (Commitment, ParkedSpend, Accept)
   */
  downloadDetailedHistory(transactions: Transaction[], options: CSVExportOptions = {}): boolean {
    const completedTypes = [
      TransactionType.Commitment,
      TransactionType.Accept,
      TransactionType.Receipt,
      TransactionType.Reclaim,
      TransactionType.Reject,
    ];

    const filteredTransactions = CSVExporter.filterTransactionsByType(transactions, completedTypes);

    if (filteredTransactions.length === 0) {
      console.warn("No transaction data to export");
      return false;
    }

    const defaultOptions = {
      filename: `detailed-history-${new Date().toISOString().split("T")[0]}.csv`,
      ...options,
    };

    this.downloadCSV(filteredTransactions, defaultOptions, true);
    return true;
  }

  /**
   * Export filtered transactions - Actionable transactions (Parked, ParkedSpend, RAVE, Accept)
   */
  downloadASmartAgreementInteraction(
    transactions: Transaction[],
    options: CSVExportOptions = {}
  ): boolean {
    const actionableTypes = [
      TransactionType.Parked,
      TransactionType.ParkedSpend,
      TransactionType.RAVE,
      TransactionType.GroupedParked,
      TransactionType.Proposal,
    ];

    const filteredTransactions = CSVExporter.filterTransactionsByType(
      transactions,
      actionableTypes
    );

    if (filteredTransactions.length === 0) {
      console.warn("No transaction data to export");
      return false;
    }

    const defaultOptions = {
      filename: `smart-agreement-interactions-${new Date().toISOString().split("T")[0]}.csv`,
      ...options,
    };

    this.downloadCSV(filteredTransactions, defaultOptions);
    return true;
  }

  /**
   * Create a CSV exporter button component (returns HTML template)
   */
  static createExportButton(
    transactions: Transaction[],
    onExport: () => void,
    options: { disabled?: boolean; variant?: string; size?: string; label?: string } = {}
  ) {
    const {
      disabled = false,
      variant = "default",
      size = "medium",
      label = "Export CSV",
    } = options;

    // This would need to be imported in the component using it
    // Return the HTML template string that can be used in lit-html
    return `
      <sl-button
        variant="${variant}"
        size="${size}"
        ${disabled || transactions.length === 0 ? "disabled" : ""}
        @click=${onExport}>
        <sl-icon library="material" name="download" slot="prefix"></sl-icon>
        ${label}
      </sl-button>
    `;
  }
}

/**
 * Utility function to create a CSV exporter instance
 */
export function createCSVExporter(
  client: AppClient,
  units: UnitDetail[],
  swimlanes: LaneResponse[]
): CSVExporter {
  return new CSVExporter(client, units, swimlanes);
}

/**
 * Quick export function for simple use cases
 */
export function exportTransactionsToCSV(
  transactions: Transaction[],
  client: AppClient,
  units: UnitDetail[],
  swimlanes: LaneResponse[],
  options: CSVExportOptions = {}
): void {
  const exporter = new CSVExporter(client, units, swimlanes);
  exporter.downloadCSV(transactions, options);
}
