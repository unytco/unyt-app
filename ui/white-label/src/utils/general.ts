import { WAL } from "@theweave/api";
import { getCopy } from "../copy/copy";
import { connectionService } from "../services";
import { Transaction } from "../types/transactions";
import { decodeHashFromBase64 } from "@holochain/client";
import { isDetailsVariant } from "./transaction-helpers";

export const generateWAL = async (id: string, context: any = ""): Promise<WAL> => {
  const appInfo = await connectionService.client?.appInfo();
  const cellInfoList = appInfo?.cell_info?.["alliance"];
  let dnaHash: Uint8Array | undefined;

  if (cellInfoList && cellInfoList.length > 0) {
    const cellAny = cellInfoList[0] as any;
    if ("provisioned" in cellAny) dnaHash = cellAny.provisioned.cell_id[0];
    else if (cellAny?.value?.cell_id) dnaHash = cellAny.value.cell_id[0];
  }

  const attachment: WAL = { hrl: [dnaHash!, decodeHashFromBase64(id)], context };
  return attachment;
};

export const getAllMyRoles = (transaction: Transaction): string[] => {
  try {
    let roles: string[] = [];
    // Use TransactionDetails directly
    if (isDetailsVariant(transaction.details, "Parked")) {
      let name = transaction.details.Parked.ct_role_id;
      // remove the underscore from the name and capitalize the first letter
      name = name.replace(/_/g, " ").replace(/\b\w/g, char => char.toUpperCase());
      roles.push(name);
    } else if (isDetailsVariant(transaction.details, "ParkedSpend")) {
      let name = transaction.details.ParkedSpend.ct_role_id;
      // remove the underscore from the name and capitalize the first letter
      name = name.replace(/_/g, " ").replace(/\b\w/g, char => char.toUpperCase());
      roles.push(name);
    } else if (isDetailsVariant(transaction.details, "RAVE")) {
      const requiredAction = transaction.details.RAVE.required_action;
      if (requiredAction === "CollectFromRAVE") {
        roles.push(getCopy("receiver"));
      } else if (requiredAction === "None") {
        roles.push(getCopy("executor"));
      }
    } else if (isDetailsVariant(transaction.details, "GroupedParked")) {
      // possible_action is no longer available - defaulting to executor
      roles.push(getCopy("executor"));
    } else {
      // For Proposal, Commitment, Accept, Reject, Reclaim, Receipt
      // Role is simply "Participant"
      roles.push(getCopy("participant"));
    }
    // remove duplicates
    roles = [...new Set(roles)];
    return roles;
  } catch (error) {
    console.warn(`unable to get all roles for ${transaction} | Error: ${error}`);
    return [];
  }
};
export const determineRole = (tx: Transaction): string | null => {
  const myPubKey = connectionService.client?.myPubKey
    ? (connectionService.myPubKeyB64 ?? "")
    : null;

  if (!myPubKey) {
    return null;
  }

  // For Parked transactions, check if user is executor first, otherwise use ct_role_id
  if (isDetailsVariant(tx.details, "Parked")) {
    // If user is the executor, return "executor"
    if (tx.details.Parked.executor === myPubKey) {
      return "executor";
    }
    // Otherwise, return the ct_role_id from the transaction (should match a role in the agreement)
    return tx.details.Parked.ct_role_id || null;
  }

  // For ParkedSpend transactions, check if user is executor or spender
  if (isDetailsVariant(tx.details, "ParkedSpend")) {
    // If user is the executor, return "executor"
    if (tx.details.ParkedSpend.executor === myPubKey) {
      return "executor";
    }
    // If user is the spender, return the ct_role_id (should match a role in the agreement)
    if (tx.details.ParkedSpend.spender === myPubKey) {
      return tx.details.ParkedSpend.ct_role_id || null;
    }
    // Fallback: return ct_role_id if available
    return tx.details.ParkedSpend.ct_role_id || null;
  }

  // For RAVE transactions, check if user is in receivers or spenders
  if (isDetailsVariant(tx.details, "RAVE")) {
    if (tx.details.RAVE.receivers?.includes(myPubKey)) {
      return "receiver";
    } else if (tx.details.RAVE.spenders?.includes(myPubKey)) {
      return "spender";
    }
    // If user is creator but not in receivers/spenders, they might be executor
    // However, for RAVE, executor is typically determined by executor_rules in the agreement
    // So we return null here and let the agreement's executor_rules determine it
  }

  // For GroupedParked, check required_action and determine role
  if (isDetailsVariant(tx.details, "GroupedParked")) {
    // For GroupedParked, we need to check the attached transactions
    // If user is executor in any of the attached transactions, return executor
    const attachedTransactions = tx.details.GroupedParked.attached_transactions;
    for (const attachedTx of attachedTransactions) {
      if (
        isDetailsVariant(attachedTx.details, "Parked") &&
        attachedTx.details.Parked.executor === myPubKey
      ) {
        return "executor";
      }
      if (
        isDetailsVariant(attachedTx.details, "ParkedSpend") &&
        attachedTx.details.ParkedSpend.executor === myPubKey
      ) {
        return "executor";
      }
    }
    // Based on required_action, determine role
    // For AcceptPayingParkedInvoice, the user is likely a spender (paying invoices)
    // For Execute, the user is likely an executor
    // However, we should check the first transaction's ct_role_id if available
    if (attachedTransactions.length > 0) {
      const firstTx = attachedTransactions[0];
      if (firstTx) {
        if (isDetailsVariant(firstTx.details, "Parked")) {
          return firstTx.details.Parked.ct_role_id || null;
        } else if (isDetailsVariant(firstTx.details, "ParkedSpend")) {
          return firstTx.details.ParkedSpend.ct_role_id || null;
        }
      }
    }
    // Fallback based on required_action
    if (tx.details.GroupedParked.required_action === "Execute") {
      return "executor";
    }
  }

  // For other transaction types, role cannot be determined
  return null;
};

/**
 * Table type enum for determining transaction context
 */
export enum TableType {
  Action = "action",
  History = "history",
}

export const isValidEnter = (e: KeyboardEvent): Boolean => {
  if (e.ctrlKey && e.key === "Enter") {
    e.preventDefault();
    return true;
  }
  if (e.altKey || e.metaKey || e.shiftKey) {
    return false;
  }
  // A listener on window sees the outermost shadow host as e.target, never the focused field.
  const target = e.composedPath()[0] as Element | undefined;
  if (target?.tagName === "TEXTAREA" || target?.tagName === "SL-TEXTAREA") {
    return false;
  }
  // A button acts on Enter itself, and a control that called preventDefault has handled the key.
  if (target?.tagName === "BUTTON" || e.defaultPrevented) {
    return false;
  }
  if (e.key === "Enter") {
    e.preventDefault();
    return true;
  }
  return false;
};
