import type { AgentPubKey, DnaHash } from "@holochain/client";
import type { LaneDefinition } from "./lane";
import type { GlobalUnit } from "./lane";

/** A definition as the DNA answers it. Its oracle and migration keys are raw hashes on the
 * DNA side, so they arrive as bytes rather than the b64 strings an input carries. */
export interface GlobalDefinition extends Omit<GlobalDefinitionInput, "oracles" | "migration"> {
  id: string;
  oracles: {
    pricing_oracle: AgentPubKey | null;
  };
  migration?: MigrationConfig;
}

/** Mirrors rave_engine `MigrationConfig` as a read returns it. */
export interface MigrationConfig {
  closing_notaries: AgentPubKey[];
  closing_threshold: number;
  upgrade_targets: DnaHash[];
  opening_predecessors: {
    dna_hash: DnaHash;
    notaries: AgentPubKey[];
    threshold: number;
  }[];
}

/** One predecessor's inbound trust on a TARGET network — mirrors rave_engine
 * PredecessorTrust. A close authored on `dna_hash` opens here iff it carries
 * `threshold` signatures from `notaries`. All hashes are b64 strings. */
export interface PredecessorTrustInput {
  dna_hash: string;
  notaries: string[];
  threshold: number;
}

/** The GD MigrationConfig the progenitor sets — mirrors rave_engine MigrationConfig.
 * `closing_*` = this network's own notary pair (who signs a close LEAVING it);
 * `upgrade_targets` = the DNAs it may upgrade TO; `opening_predecessors` = the inbound
 * trust, one entry per predecessor whose closes this network opens. All hashes are b64. */
export interface MigrationConfigInput {
  closing_notaries: string[];
  closing_threshold: number;
  upgrade_targets: string[];
  opening_predecessors: PredecessorTrustInput[];
}

/** zfuel's `Fraction`. Never widened to a JS number where the result is an amount
 * the DNA will commit. */
export interface Fraction {
  numerator: number;
  denominator: number;
}

/** Mirrors rave_engine `UnitFee`. A null `fee_cap` is uncapped, and `fee_trigger` is
 * the accumulated amount owed at which collection fires. */
export interface UnitFee {
  unit_definition: string;
  unit_index: number;
  spender_pay_percent: Fraction;
  fee_cap: string | null;
  fee_trigger: string;
  exempt_agents: string[];
}

/** Mirrors rave_engine `TransactionFeeCompute`. There is no `#[serde(default)]` on
 * the DNA side, so a payload omitting `unit_fees` is rejected outright. */
export interface TransactionFeeCompute {
  agreement: string;
  unit_fees: UnitFee[];
}

/** Mirrors rave_engine `FeeTerms`: the fee on a unit the same write creates, which
 * nothing can name until the write has made it. */
export type FeeTerms = Omit<UnitFee, "unit_definition" | "unit_index">;

/** Mirrors rave_engine `NewUnit`. A fee on a unit that already exists rides in the
 * global definition's own `unit_fees` instead. */
export interface NewUnit {
  definition: GlobalUnit;
  fee: FeeTerms | null;
}

export interface InitializeGlobalDefinition {
  global_definition: GlobalDefinitionInput;
  new_unit_definitions: NewUnit[];
  /** The migration-config override the GD-write extern reads at TOP LEVEL (not nested in
   * global_definition) — only the wizard sets it; every other write omits it so the extern
   * preserves the existing config. */
  migration?: MigrationConfigInput;
}

/** Mirrors rave_engine `ReserveUnits`, a credit limit adjustment's Fixed `reserve_units`.
 * The agent committing a swap to the lane's reserver pays the unit at `debit_unit_index` and
 * receives the same amount of the unit at `credit_unit_index`. */
export interface ReserveUnits {
  debit_unit_index: string;
  credit_unit_index: string;
}

/** Mirrors rave_engine `UnitRecovery`. */
export interface UnitRecovery {
  agent: string;
  agreement: string;
}

export interface GlobalDefinitionInput {
  lane_def: Omit<LaneDefinition, "origin_id" | "definition_hash" | "service_units">;
  /** Sent on every write: the definition written holds exactly these oracles, and the DNA
   * refuses every conversion table citing a definition with no pricing oracle. */
  oracles: {
    /** A write sends back the bytes a read gave it. The setup wizard sets a b64 key. */
    pricing_oracle: AgentPubKey | string | null;
  };
  system_rave_agreements: {
    compute_credit_limit: string;
    compute_transaction_fee: TransactionFeeCompute;
  };
  /** The wizard's migration-config holder (round-trips through convertGlobalToInput).
   * Carried to the extern's top-level override on submit; absent on every non-wizard write. */
  migration?: MigrationConfigInput;
  /** Required: the extern does not carry the recovery agent forward, so a write that omits
   * it removes the network's recovery agent. */
  unit_recovery: UnitRecovery | null;
}

// Interface for Shoelace input event target
export interface SlInputElement extends HTMLElement {
  value: string;
}
