import { BaseDB } from "./base-db";
import type { Lane } from "../../types/lane";
import { StateSummaryFunction } from "../../types/lane";
import { MICROSECONDS_PER_DAY } from "../../utils/definition-window";

// Define the Lane draft schema
export interface LaneDraft {
  id?: number;
  name: string;
  shortCode: string;
  description: string;
  themeColor: string;
  webAddress: string;
  outsideCurrency: CurrencyItem;
  serviceUnits: CurrencyItem[];
  laneEditors: string[];
  bridgingAgent?: Agent;
  opsAccounts: Agent[];
  serviceInfrastructureAccount?: Agent;
  currentStep: number;
  /**
   * 3 = current 6-step wizard (basic, units, special agents, ops, editors, completion).
   * 2 = Basic | Units | Agent Keys (combined) | Completion.
   * Omitted/<2 = legacy 3-step layout.
   */
  wizardLayoutVersion?: number;
  lastUpdated: number;
}

// Unit type definition for UI forms (simplified flat structure)
export type NameableDictionaryEntry = { name: string; badge?: string };

export type UnytTypeUI =
  | { type: "MonetaryUnit"; precision: number; is_external: boolean }
  | { type: "MeasurementUnit"; precision: number }
  | { type: "RatedUnit"; range?: [number, number]; summary_function: StateSummaryFunction }
  | {
      type: "NameableUnit";
      dictionary: Record<string, NameableDictionaryEntry>;
      carry_forward: boolean;
      expiration_duration?: number;
    };

export interface CurrencyItem {
  shortCode: string;
  name: string;
  description: string;
  unit_type: UnytTypeUI;
  unit_color: string;
}

export interface Agent {
  pubKey: string;
  addressBookData: Record<string, any>;
}

// Create the database class
class LaneDatabase extends BaseDB {
  laneDrafts: import("dexie").Table<LaneDraft, number>;

  constructor() {
    // @ts-ignore
    const version = __APP_VERSION__ || "0.0.0";
    const dbName = `LaneDatabase-${version}`;
    super(dbName);

    // Define the schema for the database
    this.version(1).stores({
      laneDrafts: "++id, name, shortCode, lastUpdated",
    });

    // Define the tables
    this.laneDrafts = this.table("laneDrafts");
  }

  // Get the current draft (there should only be one)
  async getCurrentDraft(): Promise<LaneDraft | undefined> {
    return this.rw(this.laneDrafts, async () => {
      const draft = await this.laneDrafts.toCollection().first();

      if (!draft) return undefined;

      let needsUpdate = false;

      // Ensure theme color is set
      if (!draft.themeColor) {
        console.warn("Draft from DB is missing theme color, adding default");
        draft.themeColor = "#084fa2";
        needsUpdate = true;
      }

      // Migrate old currency items that don't have unit_type or unit_color set
      if (draft.outsideCurrency && !draft.outsideCurrency.unit_type) {
        draft.outsideCurrency.unit_type = {
          type: "MonetaryUnit",
          precision: 2,
          is_external: false,
        };
        draft.outsideCurrency.unit_color = "#b2d680";
        needsUpdate = true;
      }

      if (draft.serviceUnits) {
        let unitsNeedsMigration = false;
        draft.serviceUnits = draft.serviceUnits.map((unit, index) => {
          if (!unit.unit_type) {
            unitsNeedsMigration = true;
            return {
              ...unit,
              unit_type:
                index === 0
                  ? { type: "MonetaryUnit", precision: 2, is_external: false }
                  : { type: "MeasurementUnit", precision: 2 },
              unit_color: unit.unit_color || "#b2d680",
            };
          }
          // Migrate old NameableUnit: dictionary was Record<string, string>, now Record<string, { name, badge? }>; add carry_forward
          if (unit.unit_type.type === "NameableUnit") {
            const nu = unit.unit_type as any;
            const dict = nu.dictionary ?? {};
            const hasOldShape = Object.values(dict).some(v => typeof v === "string");
            const missingCarryForward = nu.carry_forward === undefined;
            if (hasOldShape || missingCarryForward) {
              unitsNeedsMigration = true;
            }
            const migratedDict: Record<string, NameableDictionaryEntry> = {};
            for (const [k, v] of Object.entries(dict)) {
              if (typeof v === "string") {
                migratedDict[k] = { name: v };
              } else if (v && typeof v === "object" && "name" in v) {
                migratedDict[k] = {
                  name: (v as NameableDictionaryEntry).name,
                  ...((v as NameableDictionaryEntry).badge
                    ? { badge: (v as NameableDictionaryEntry).badge }
                    : {}),
                };
              }
            }
            const carry_forward = nu.carry_forward !== undefined ? nu.carry_forward : true;
            const expiration_duration = nu.expiration_duration;
            return {
              ...unit,
              unit_type: {
                type: "NameableUnit" as const,
                dictionary: migratedDict,
                carry_forward,
                ...(expiration_duration != null ? { expiration_duration } : {}),
              },
            };
          }
          return unit;
        });
        if (unitsNeedsMigration) needsUpdate = true;
      }

      // Remove ops accounts with empty pubkeys (spurious contact-selected / legacy bad rows)
      if (draft.opsAccounts?.length) {
        const cleanedOps = draft.opsAccounts.filter(
          a => a?.pubKey && String(a.pubKey).trim().length > 0
        );
        if (cleanedOps.length !== draft.opsAccounts.length) {
          draft.opsAccounts = cleanedOps;
          needsUpdate = true;
        }
      }
      if (draft.laneEditors?.length) {
        const cleanedEditors = draft.laneEditors.filter(
          k => k != null && String(k).trim().length > 0
        );
        if (cleanedEditors.length !== draft.laneEditors.length) {
          draft.laneEditors = cleanedEditors;
          needsUpdate = true;
        }
      }

      // Legacy 3-step → 4-step (unit definitions split from basic)
      if (draft.wizardLayoutVersion == null || draft.wizardLayoutVersion < 2) {
        if (draft.currentStep >= 2) {
          draft.currentStep += 1;
        }
        draft.wizardLayoutVersion = 2;
        needsUpdate = true;
      }
      // 4-step → 6-step (special agents / ops / editors split)
      if (draft.wizardLayoutVersion === 2) {
        if (draft.currentStep >= 4) {
          draft.currentStep += 2;
        }
        draft.wizardLayoutVersion = 3;
        needsUpdate = true;
      }

      if (needsUpdate) {
        await this.saveDraft(draft);
      }

      return draft;
    });
  }

  // Save or update the draft
  async saveDraft(draft: LaneDraft): Promise<number> {
    draft.lastUpdated = Date.now();
    return this.rw(this.laneDrafts, async () => {
      if (draft.id) {
        const id = draft.id;
        const { id: _, ...draftData } = draft;
        await this.laneDrafts.update(id, draftData);
        return id;
      } else {
        await this.laneDrafts.clear();
        return this.laneDrafts.add(draft);
      }
    });
  }

  // Delete the current draft
  async deleteDraft(): Promise<void> {
    await this.laneDrafts.clear();
  }

  // Helper to convert UI unit type to backend format
  private convertUnitType(unitType: UnytTypeUI): any {
    switch (unitType.type) {
      case "MonetaryUnit":
        return {
          MonetaryUnit: {
            precision: unitType.precision,
            is_external: unitType.is_external,
          },
        };
      case "MeasurementUnit":
        return {
          MeasurementUnit: {
            precision: unitType.precision,
          },
        };
      case "RatedUnit":
        return {
          RatedUnit: {
            range: unitType.range,
            summary_function: unitType.summary_function,
          },
        };
      case "NameableUnit":
        return {
          NameableUnit: {
            dictionary: unitType.dictionary,
            carry_forward: unitType.carry_forward,
            ...(unitType.expiration_duration != null
              ? { expiration_duration: unitType.expiration_duration }
              : {}),
          },
        };
    }
  }

  convertDraftToLane(draft: LaneDraft): Lane {
    const unitsUsed = draft.serviceUnits.map(unit => {
      return {
        unit_type: this.convertUnitType(unit.unit_type),
        unit_symbol: unit.shortCode,
        unit_name: unit.name,
        unit_description: unit.description,
        unit_color: unit.unit_color,
      };
    });

    console.log("Converting draft to Lane:", draft);

    if (!draft.bridgingAgent) {
      console.warn("Sales agent missing - using a placeholder");
      draft.bridgingAgent = {
        pubKey: draft.opsAccounts[0]?.pubKey ?? "placeholder-key",
        addressBookData: {},
      };
    }
    const bridgingAgent = draft.bridgingAgent!;
    const start = Date.now() * 1000;

    const result = {
      unit_definitions: unitsUsed,
      basic_properties: {
        name: draft.name,
        abbreviation: draft.shortCode,
        description: draft.description,
        url: draft.webAddress || "",
        theme: draft.themeColor,
        lane_editors: draft.laneEditors,
      },
      definition: {
        effective_start_date: start,
        expiration_date: start + 30 * MICROSECONDS_PER_DAY,
        special_agents: {
          bridging_agent: {
            pub_key: bridgingAgent.pubKey,
            address_book_data: bridgingAgent.addressBookData || {},
          },
          ops_accounts: draft.opsAccounts
            .filter((a): a is Agent => a != null)
            .map((acc: Agent) => ({
              pub_key: acc.pubKey,
              address_book_data: acc.addressBookData ?? {},
            })),
          ...(draft.serviceInfrastructureAccount
            ? (() => {
                const acc = draft.serviceInfrastructureAccount!;
                return {
                  service_infrastructure_account: {
                    pub_key: acc.pubKey,
                    address_book_data: acc.addressBookData || {},
                  },
                };
              })()
            : {}),
        },
        rave_agreements: {},
        additional_special_agents: [],
        additional_rave_agreements: [],
      },
    };

    console.log("Final Lane object:", JSON.stringify(result, null, 2));
    console.log(
      "Final RAVE agreements:",
      JSON.stringify(result.definition.rave_agreements, null, 2)
    );

    return result as unknown as Lane;
  }

  // Create a new empty draft
  createEmptyDraft(): LaneDraft {
    return {
      name: "",
      shortCode: "",
      description: "",
      themeColor: "#084fa2", // Default theme color
      webAddress: "https://",
      outsideCurrency: {
        shortCode: "",
        name: "",
        description: "",
        unit_type: { type: "MonetaryUnit", precision: 6, is_external: true },
        unit_color: "#b2d680",
      },
      serviceUnits: [
        {
          shortCode: "FUEL",
          name: "YoloFuel",
          description: "",
          unit_type: { type: "MonetaryUnit", precision: 6, is_external: false },
          unit_color: "#340082",
        },
      ],
      laneEditors: [],
      opsAccounts: [],
      currentStep: 1,
      wizardLayoutVersion: 3,
      lastUpdated: Date.now(),
    };
  }
}

// Create a singleton instance
export const laneDB = new LaneDatabase();
