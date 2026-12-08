import { BaseDB } from "./base-db";
import {
  createLegacyImportGate,
  AGENT_SETTINGS_LEGACY_IMPORT_KEY,
  type LegacySource,
} from "./legacy-import";
import { UiMode } from "../ui-mode";
import { devFeaturesEnabled } from "../dev-features";

const NAME_PREFIX = "AgentSettingsDatabase";

/**
 * Deliberately not the app version, which reset the user's settings on every release. `v1` is a
 * storage generation: bump it by hand only if settings have to be stored differently.
 */
const DB_NAME = `${NAME_PREFIX}-v1`;

export interface AgentSettings {
  id?: number;
  locale: string;
  uiMode: UiMode;
  /** @deprecated Use uiMode instead. Kept for migration only. */
  adminMode: boolean;
  /** @deprecated Use uiMode instead. Kept for migration only. */
  devMode: boolean;
  prototypeMode?: boolean;
  prototypeAccessGranted?: boolean;
  name?: string;
  showZomeCallQueues?: boolean;
  autoCompleteTransactions?: boolean;
  avatarType?: string;
  avatarFile?: File | Blob | null;
  /** ISO 4217 currency code, e.g. USD, EUR. */
  referenceCurrency?: string;
  showBalancesInPreferredCurrency?: boolean;
}

const DEFAULT_SETTINGS: AgentSettings = {
  uiMode: UiMode.Basic,
  adminMode: false,
  devMode: false,
  prototypeMode: false,
  prototypeAccessGranted: false,
  locale: "en-US",
  autoCompleteTransactions: true,
  referenceCurrency: "USD",
  showBalancesInPreferredCurrency: false,
};

function isConfigured(settings: AgentSettings): boolean {
  return Object.entries(settings).some(
    ([key, value]) => key !== "id" && value !== DEFAULT_SETTINGS[key as keyof AgentSettings]
  );
}

/**
 * The settings of the newest build the user actually configured. Every build wrote a defaults
 * record on its first boot, so taking the newest database on age alone would reset the very
 * settings this is here to rescue.
 *
 * `rows[0]` is the record that build was using: it read with `toCollection().first()`, and rows
 * arrive in primary-key order.
 */
function newestConfigured(sources: LegacySource<AgentSettings>[]): AgentSettings | undefined {
  for (let i = sources.length - 1; i >= 0; i--) {
    const settings = sources[i]?.rows[0];
    if (settings && isConfigured(settings)) return settings;
  }
  return sources[sources.length - 1]?.rows[0];
}

class AgentSettingsDatabase extends BaseDB {
  // Private so every path goes through the methods that await the legacy-import gate first.
  private agentSettings: import("dexie").Table<AgentSettings, number>;

  private readonly ensureLegacyImport: () => Promise<boolean>;

  constructor() {
    super(DB_NAME);

    this.version(2).stores({
      agentSettings: "++id",
    });
    this.agentSettings = this.table("agentSettings");
    this.ensureLegacyImport = createLegacyImportGate<AgentSettings>({
      namePrefix: NAME_PREFIX,
      currentDbName: DB_NAME,
      tableName: "agentSettings",
      flagKey: AGENT_SETTINGS_LEGACY_IMPORT_KEY,
      mergeInTransaction: sources => this._importLegacySettings(sources),
    });
  }

  /** Only when this database holds none: anything saved on this build is the user's answer. */
  private async _importLegacySettings(sources: LegacySource<AgentSettings>[]): Promise<void> {
    await this.rw(this.agentSettings, async () => {
      if (await this.agentSettings.toCollection().first()) return;
      const settings = newestConfigured(sources);
      if (!settings) return;
      // An old record predates the fields added since. `uiMode` is derived rather than defaulted:
      // defaulting it would mask the legacy-boolean migration for a record that predates `uiMode`.
      const filled: AgentSettings = { ...DEFAULT_SETTINGS, ...settings };
      if (settings.uiMode === undefined) filled.uiMode = this._migrateToUiMode(filled);
      await this.agentSettings.add(filled);
    });
  }

  /** Without the developer features every saved developer setting reads as off but stays saved. */
  async getSettings(): Promise<AgentSettings> {
    const settings = await this._readSettings(await this.ensureLegacyImport());
    if (devFeaturesEnabled()) return settings;
    return {
      ...settings,
      uiMode: UiMode.Basic,
      prototypeMode: false,
      prototypeAccessGranted: false,
      showZomeCallQueues: false,
    };
  }

  /**
   * [`getSettings`] without the import gate, for callers already inside a transaction.
   * `persistDefaults` is false while a retry is pending: the defaults are handed out either way,
   * only writing them down waits.
   */
  private async _readSettings(persistDefaults: boolean): Promise<AgentSettings> {
    return this.rw(this.agentSettings, async () => {
      let settings = await this.agentSettings.toCollection().first();
      if (!settings) {
        settings = { ...DEFAULT_SETTINGS };
        if (persistDefaults) await this._writeSettings(settings);
      } else {
        let needsSave = false;

        if (settings.uiMode === undefined) {
          settings.uiMode = this._migrateToUiMode(settings);
          needsSave = true;
        }

        if (settings.prototypeMode === undefined) {
          settings.prototypeMode = false;
          needsSave = true;
        }
        if (settings.prototypeAccessGranted === undefined) {
          settings.prototypeAccessGranted = false;
          needsSave = true;
        }
        if (settings.autoCompleteTransactions === undefined) {
          settings.autoCompleteTransactions = true;
          needsSave = true;
        }
        if (settings.referenceCurrency === undefined) {
          settings.referenceCurrency = "USD";
          needsSave = true;
        }
        if (settings.showBalancesInPreferredCurrency === undefined) {
          settings.showBalancesInPreferredCurrency = false;
          needsSave = true;
        }
        if (needsSave) {
          await this._writeSettings(settings);
        }
      }
      return settings;
    });
  }

  private _migrateToUiMode(settings: AgentSettings): UiMode {
    if (settings.prototypeMode) return UiMode.Prototype;
    if (settings.devMode || settings.adminMode) return UiMode.Developer;
    return UiMode.Basic;
  }

  async saveSettings(settings: AgentSettings): Promise<number> {
    await this.ensureLegacyImport();
    return this._writeSettings(settings);
  }

  /** [`saveSettings`] without the import gate, for callers already inside a transaction. */
  private async _writeSettings(settings: AgentSettings): Promise<number> {
    return this.rw(this.agentSettings, async () => {
      if (settings.id) {
        return this.agentSettings.update(settings.id, settings);
      } else {
        await this.agentSettings.clear();
        return this.agentSettings.add(settings);
      }
    });
  }

  private async _updateField(updater: (s: AgentSettings) => void): Promise<number> {
    // Awaited outside the transaction: Dexie commits a transaction early once it awaits a promise
    // that settles outside its own chain, and the first call here waits on real I/O.
    await this.ensureLegacyImport();
    return this.rw(this.agentSettings, async () => {
      // The user is setting something, so their answer is written down whatever the import did.
      const settings = await this._readSettings(true);
      updater(settings);
      return this._writeSettings(settings);
    });
  }

  async saveLocale(locale: string): Promise<number> {
    return this._updateField(s => {
      s.locale = locale;
    });
  }

  async getLocale(): Promise<string> {
    const settings = await this.getSettings();
    return settings.locale;
  }

  async setUiMode(mode: UiMode): Promise<number> {
    return this._updateField(s => {
      s.uiMode = mode;
      s.adminMode = mode >= UiMode.Developer;
      s.devMode = mode >= UiMode.Developer;
      s.prototypeMode = mode >= UiMode.Prototype;
    });
  }

  async getUiMode(): Promise<UiMode> {
    const settings = await this.getSettings();
    return settings.uiMode;
  }

  async savePrototypeAccessGranted(value: boolean): Promise<number> {
    return this._updateField(s => {
      s.prototypeAccessGranted = value;
    });
  }

  async hasPrototypeAccess(): Promise<boolean> {
    const settings = await this.getSettings();
    return settings.prototypeAccessGranted || false;
  }

  async saveName(name: string): Promise<number> {
    return this._updateField(s => {
      s.name = name;
    });
  }

  async getName(): Promise<string | undefined> {
    const settings = await this.getSettings();
    return settings.name;
  }

  async toggleZomeCallQueues(): Promise<number> {
    return this._updateField(s => {
      s.showZomeCallQueues = !s.showZomeCallQueues;
    });
  }

  async toggleAutoCompleteTransactions(value: boolean): Promise<number> {
    return this._updateField(s => {
      s.autoCompleteTransactions = value;
    });
  }

  async toggleShowBalancesInPreferredCurrency(value: boolean): Promise<number> {
    return this._updateField(s => {
      s.showBalancesInPreferredCurrency = value;
    });
  }

  async isAutoCompleteEnabled(): Promise<boolean> {
    const settings = await this.getSettings();
    return settings.autoCompleteTransactions ?? true;
  }

  async saveReferenceCurrency(code: string): Promise<number> {
    return this._updateField(s => {
      s.referenceCurrency = code;
    });
  }

  async getReferenceCurrency(): Promise<string> {
    const settings = await this.getSettings();
    return settings.referenceCurrency ?? "USD";
  }
}

export const agentSettingsDB = new AgentSettingsDatabase();
