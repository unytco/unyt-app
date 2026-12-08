import { AgentPubKeyB64, HoloHashB64, Link } from "@holochain/client";
import type { UnitDetail } from "./lane";

export type PaginationParams = {
  high_boundary?: number;
  per_page: number;
};

// Common base types matching Rust exactly
export interface Ledger {
  balance: Units; // UnitMap in Rust
  fees_owed: Units; // UnitMap in Rust, keyed by unit index
  proposed_balance?: Units | null; // Option<UnitMap> in Rust
}

/** Rust's `UnitMap`: each key is a unit's INDEX, never its name or symbol. */
export interface Units {
  [key: string]: string;
}

// Payload enum in Rust: SimpleNote(String) | JSON(String) | YAML(String) | None
export type Payload = { SimpleNote: string } | { JSON: string } | { YAML: string } | "None";

// PaymentSource enum from Rust: Accept(ActionHashB64) | ExecutionInstance(ActionHashB64)
// Backend sends only the action hash (string) for both variants, not a full Transaction.
export type Source = { Accept: string } | { ExecutionInstance: string };

export interface InteractionStatus {
  id: string;
  status: WatchStatus;
  initial_amount?: Units;
  action_message: string;
  related_transaction: Transaction[];
  validation_receipts?: any[];
}

export type WatchStatus =
  | OutstandingActionBy
  | "ActiveAgreement"
  | "TransferringOut"
  | "AwaitingCoupon"
  | "Completed"
  | "Unavailable"
  | "WarrantFound"
  | { RAVEExecuted: Transaction };
type OutstandingActionBy = { OutstandingActionBy: AgentPubKeyB64[] };

// TransactionType enum matching Rust exactly
export enum TransactionType {
  Proposal = "Proposal",
  Commitment = "Commitment",
  Accept = "Accept",
  Reject = "Reject",
  Reclaim = "Reclaim",
  Receipt = "Receipt",
  Parked = "Parked",
  ParkedSpend = "ParkedSpend",
  RAVE = "RAVE",
  GroupedParked = "GroupedParked",
}

// AgreementRequiredAction enum matching Rust exactly
export enum AgreementRequiredAction {
  AcceptPayingParkedInvoice = "AcceptPayingParkedInvoice",
  Execute = "Execute",
  CollectFromRAVE = "CollectFromRAVE",
  None = "None",
}

// New common type for transactions (updated to match new Rust structure)
// UI-specific fields are optional and used for UI state management (not in Rust Transaction type)
export interface Transaction {
  id: HoloHashB64;
  tx_type: TransactionType;
  amount: Units;
  fee: Units;
  counterparty: string[]; // Vec<AgentPubKeyB64>
  history: Transaction[]; // Vec<Transaction>
  timestamp: number; // Timestamp
  creator: string; // AgentPubKeyB64
  details: TransactionDetails;
  // UI-specific fields for notification links workflow
  completeness?: "Complete" | "Incomplete" | "Publishing" | "Unverified";
  link_type?: string;
  links?: Link[];
}

// TransactionDetails as discriminated union (enum in Rust)
export interface TransactionDetails {
  Proposal: ProposalDetails;
  Commitment: CommitmentDetails;
  Accept: AcceptDetails;
  Reject: RejectDetails;
  Reclaim: ReclaimDetails;
  Receipt: ReceiptDetails;
  Parked: ParkedDetails;
  ParkedSpend: ParkedSpendDetails;
  RAVE: RAVEDetails;
  GroupedParked: GroupedParkedDetails;
}

// Detail types matching Rust structure exactly
interface ProposalDetails {
  payload: Payload;
  ledger: Ledger;
  previous_proposal: string | null; // Option<ActionHashB64>
  global_definition: string; // ActionHashB64
  lane_definitions: string[]; // Vec<ActionHashB64>
}

interface CommitmentDetails {
  proposal_hash: string | null; // Option<ActionHashB64>
  payload: Payload;
  ledger: Ledger;
  global_definition: string; // ActionHashB64
  lane_definitions: string[]; // Vec<ActionHashB64>
}

interface AcceptDetails {
  payload: Payload;
  ledger: Ledger;
  global_definition: string; // ActionHashB64
  lane_definitions: string[]; // Vec<ActionHashB64>
}

// RejectHash enum in Rust: Proposal(ActionHash) | Commitment(ActionHash)
export type RejectHash =
  | { Proposal: string } // ActionHash serializes as ActionHashB64
  | { Commitment: string };

// Reject struct in Rust
interface RejectDetails {
  rejected_hash: RejectHash;
  payload: Payload;
  ledger: Ledger;
}

interface ReclaimDetails {
  reject: Reject; // Reject struct
  payload: Payload;
  ledger: Ledger;
}

interface ReceiptDetails {
  source: Source; // PaymentSource in Rust: Accept(ActionHash) | ExecutionInstance(ActionHash)
  payload: Payload;
  ledger: Ledger;
}

interface ParkedDetails {
  ea_id: string; // ActionHashB64
  smart_agreement_title: string;
  executor: string; // AgentPubKeyB64
  ct_role_id: string;
  role_display_name: string;
  attached_payload: any; // serde_json::Value
  consumed_link: boolean;
}

interface ParkedSpendDetails {
  ea_id: string; // ActionHashB64
  smart_agreement_title: string;
  spender: string; // AgentPubKeyB64
  executor: string; // AgentPubKeyB64
  ct_role_id: string;
  role_display_name: string;
  global_definition: string; // ActionHashB64
  lane_definitions: string[]; // Vec<ActionHashB64>
  new_balance: Units; // UnitMap
  fees_owed: Units; // UnitMap, keyed by unit index
  attached_payload: any; // serde_json::Value
}

// RAVEInput in Rust: consumed_inputs: Box<serde_json::Value>, inputs: Box<serde_json::Value>
// Serializes as JSON object
export type RAVEInput = {
  consumed_inputs: any; // serde_json::Value
  inputs: any; // serde_json::Value
};

// RAVEOutput struct in Rust
export interface RAVEOutput {
  unyt_allocation?: UnitAllocations | null; // Option<UnitAllocations>
  credit_limit?: Units | null; // Option<UnitMap>
  locked?: Units | null; // Option<UnitMap>
  carryover?: any | null; // Option<Value>
  computed_values?: any | null; // Option<Value>
}

export type UnitAllocations = Allocation[];

export interface Allocation {
  receiver: string; // AgentPubKeyB64
  amount: Units; // UnitMap
}

interface RAVEDetails {
  total_amount: Units; // UnitMap
  spenders: string[]; // Vec<AgentPubKeyB64>
  receivers: string[]; // Vec<AgentPubKeyB64>
  code_template: string; // ActionHashB64
  smart_agreement: string; // ActionHashB64
  smart_agreement_title: string;
  required_inputs: RAVEInput; // RAVEInput
  output: RAVEOutput; // RAVEOutput
  global_definition: string; // ActionHashB64
  lane_definitions: string[]; // Vec<ActionHashB64>
  executed_timestamp: number; // Timestamp serializes as number
  required_action: AgreementRequiredAction; // AgreementRequiredAction enum from Rust
}

interface GroupedParkedDetails {
  attached_transactions: Transaction[]; // Vec<Transaction> - matches Rust field name
  required_action: AgreementRequiredAction; // AgreementRequiredAction enum from Rust
}

// Reject struct matching Rust exactly
export interface Reject {
  hash: RejectHash;
  payload: Payload;
  timestamp: number; // Timestamp serializes as number
  ledger: Ledger;
}

// Zome call payload types

export interface CreateProposalPayload {
  counterparty: string;
  amount: Record<string, string>;
  note: string | null;
  lane_definitions: string[];
}

export interface CreateCommitmentPayload {
  counterparty: string;
  amount: Record<string, string>;
  note: string | null;
  lane_definitions: string[];
}

export interface AcceptTransactionPayload {
  address: string;
}

export interface LedgerStatus {
  balance: Units;
  fees_owed: Units;
  proposed_balance?: Units | null;
}

export interface CreateParkedSpendInput {
  ea_id: string;
  executor: string | null;
  ct_role_id: string | null;
  amount: Units;
  spender_payload: any;
  lane_definitions: string[];
}

export interface CreateParkedLinkInput {
  ea_id: string;
  executor: string;
  parked_link_type: ParkedLinkType;
}

export interface ParkedLinkType {
  ParkedData?: [ParkedData, boolean];
  ParkedSpendBalance?: ParkedSpendData;
  ParkedSpendCredit?: ParkedSpendData;
}

export interface ParkedData {
  // Matches the DNA's `ParkedData` struct (rave_engine parked_link_link.rs):
  // the role is keyed by `ct_role_id` (not `role_name`), and `amount` is
  // `Option<UnitMap>` (nullable).
  ct_role_id: string;
  amount: Units | null;
  spender?: string;
  receiver?: string;
  payload: any;
}

export interface ParkedSpendData {
  role_name: string;
  amount: Units;
  new_balance: Units;
  fees_owed: Units;
  global_definition: number[]; // this is an array and if we are going to use it we should update it in the dan
  payload: any;
}

// Add ZomeCallError type
export interface ZomeCallError {
  type: string;
  data: any;
  message?: string;
}

export interface ExecutionRequests {
  ea_id: string;
  links: Transaction[];
}

// Add the new ExecutorRules type
export type ExecutorRules =
  | string
  | {
      AuthorizedExecutor: string;
    };

// Amount and unit data for transaction inputs
export interface AmountUnitData {
  amount: string;
  unit: UnitDetail | null;
  type?: "credit" | "debit";
}
