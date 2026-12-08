import { AgentPubKeyB64 } from "@holochain/client";

export interface SpecialAgents {
  bridging_agent: AddressBook;
  reserver?: AddressBook | null;
  ops_accounts: AddressBook[];
  service_infrastructure_account?: AddressBook;
  unit_issuers?: Record<string, AgentPubKeyB64[]>;
}
export interface AddressBook {
  pub_key: AgentPubKeyB64;
  address_book_data: object;
}

export interface CommonRAVEAgreements {
  credit_limit_adjustment?: string | null;
  bridging_agreement?: string | null;
  proof_of_service: string;
}

export interface LaneBasicProperties {
  id: string;
  name: string;
  abbreviation: string;
  description: string;
  url: string;
  theme: string;
  lane_editors: string[];
}
export type LaneBasicPropertiesExt = Omit<LaneBasicProperties, "id">;

export interface LaneDefinition {
  origin_id: string;
  definition_hash: string;
  effective_start_date: number;
  expiration_date: number;
  special_agents: SpecialAgents;
  rave_agreements: CommonRAVEAgreements;
  service_units: Map<string, string>;
  additional_special_agents: AddressBook[];
  additional_rave_agreements: string[];
}
export type LaneDefinitionInput = Omit<LaneDefinition, "id">;

export interface LaneResponse {
  basic_properties: LaneBasicProperties;
  definition: LaneDefinition;
}

export interface Lane extends LaneResponse {
  unit_definitions: number[];
  definition: LaneDefinition;
}

export interface UnitDetail {
  index: number;
  unit_type: UnytType;
  unit_symbol: string;
  unit_name: string;
  unit_description: string;
  unit_color: string;
}

// Summary function options for RatedUnit unit types.
// Average is specified but not implemented, and the DNA refuses a unit definition
// that declares it.
export enum StateSummaryFunction {
  Balance = "Balance",
  Average = "Average",
  List = "List",
  Links = "Links",
  Verbose = "Verbose",
}

// Unit type properties
export interface MonetaryUnitProperties {
  precision: number; // 0-6
  is_external: boolean;
}

export interface MeasurementUnitProperties {
  precision: number; // 0-6
}

export interface RatedUnitProperties {
  range?: [number, number]; // Optional min, max
  summary_function: StateSummaryFunction;
}

/** Dictionary entry for NameableUnit: display name and optional badge (image/icon URL). */
export interface NameableDictionaryEntry {
  name: string;
  badge?: string;
}

export interface NameableUnitProperties {
  dictionary: Record<string, NameableDictionaryEntry>; // number keys as strings -> { name, badge? }
  carry_forward: boolean;
  expiration_duration?: number;
}

// Main UnytType discriminated union
export type UnytType =
  | {
      MonetaryUnit: MonetaryUnitProperties;
    }
  | {
      MeasurementUnit: MeasurementUnitProperties;
    }
  | {
      RatedUnit: RatedUnitProperties;
    }
  | {
      NameableUnit: NameableUnitProperties;
    };

// Helper type to extract the unit type name
export type UnytTypeName = "MonetaryUnit" | "MeasurementUnit" | "RatedUnit" | "NameableUnit";

// Helper function to get unit type name
export function getUnytTypeName(unitType: UnytType): UnytTypeName {
  if ("MonetaryUnit" in unitType) return "MonetaryUnit";
  if ("MeasurementUnit" in unitType) return "MeasurementUnit";
  if ("RatedUnit" in unitType) return "RatedUnit";
  if ("NameableUnit" in unitType) return "NameableUnit";
  throw new Error("Unknown unit type");
}

// Helper function to get unit type properties
export function getUnytTypeProperties(
  unitType: UnytType
):
  | MonetaryUnitProperties
  | MeasurementUnitProperties
  | RatedUnitProperties
  | NameableUnitProperties {
  if ("MonetaryUnit" in unitType) return unitType.MonetaryUnit;
  if ("MeasurementUnit" in unitType) return unitType.MeasurementUnit;
  if ("RatedUnit" in unitType) return unitType.RatedUnit;
  if ("NameableUnit" in unitType) return unitType.NameableUnit;
  throw new Error("Unknown unit type");
}

// Helper to create a unit type object
export function createUnytType(typeName: UnytTypeName, properties: any): UnytType {
  switch (typeName) {
    case "MonetaryUnit":
      return { MonetaryUnit: properties as MonetaryUnitProperties };
    case "MeasurementUnit":
      return { MeasurementUnit: properties as MeasurementUnitProperties };
    case "RatedUnit":
      return { RatedUnit: properties as RatedUnitProperties };
    case "NameableUnit":
      return { NameableUnit: properties as NameableUnitProperties };
  }
}

export type GlobalUnit = Omit<UnitDetail, "index">;

// Unit configuration data for modal forms
export interface UnitConfigModalData {
  unit_symbol: string;
  unit_name: string;
  unit_description: string;
  unit_color: string;
  unit_type: UnytType; // UnytType from backend
}

export interface LaneConfig {
  id: string;
  displayName: string;
  basic_properties: {
    name: string;
    abbreviation: string;
    description: string;
    url: string;
    theme: string;
  };
  unit_definitions: GlobalUnit[];
  definition: {
    duration_days: number;
  };
}

export interface LaneConfigMetadata {
  id: string;
  displayName: string;
}
