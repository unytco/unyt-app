import { Ledger, Units } from "../../types/transactions";
import { connectionService } from "../client/connection-service";

/**
 * Interface for the ledger status
 */
export interface LedgerStatus {
  balance: Units;
  fees_owed: Units;
  proposed_balance?: Units | null;
  isLoading: boolean;
  error: string | null;
}

/**
 * Service for handling ledger-related operations
 */
export class LedgerService {
  /**
   * Fetches the current ledger status
   */

  async getLedgerStatus(): Promise<LedgerStatus> {
    try {
      // Fetch the ledger data from the transactor zome
      const ledger: Ledger = await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_ledger",
        payload: null,
      });

      // Ensure base unit exists in balance
      if (!ledger.balance["0"]) {
        ledger.balance["0"] = "0";
      }

      return {
        balance: ledger.balance,
        fees_owed: ledger.fees_owed,
        proposed_balance: ledger.proposed_balance || null,
        isLoading: false,
        error: null,
      };
    } catch (error) {
      console.error("Error fetching ledger status:", error);
      throw error instanceof Error
        ? error
        : new Error("Failed to fetch ledger data: " + String(error));
    }
  }

  /**
   * Fetches the current applied credit limit
   */
  async getCreditLimit(): Promise<any> {
    try {
      // Fetch the credit limit from the transactor zome
      const limit: string = await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_my_current_applied_credit_limit",
        payload: { input: [], local: true },
      });
      return limit;
    } catch (error) {
      console.error("Error fetching credit limit:", error);
      throw error instanceof Error
        ? error
        : new Error("Failed to fetch credit limit: " + String(error));
    }
  }
}

// Create a singleton instance
export const ledgerService = new LedgerService();
