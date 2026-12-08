import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The defaulting / legacy-flag migration in agent-settings-db.ts and the rw wrapper in base-db.ts,
// running unmodified against the shared in-memory Dexie fake.
vi.mock("dexie", async () => (await import("./fake-dexie")).fakeDexieModule());

import { agentSettingsDB, type AgentSettings } from "../agent-settings-db";
import { UiMode } from "../../ui-mode";
import { installDatabaseListing } from "./fake-dexie";

/** The mocked in-memory table behind the singleton, for seeding / inspection. */
const table = () => (agentSettingsDB as unknown as { agentSettings: any }).agentSettings;

/** Raw record as stored, bypassing getSettings (no defaulting / migration). */
const storedRow = async (): Promise<AgentSettings | undefined> =>
  (await table().toCollection().first()) as AgentSettings | undefined;

const seed = async (record: Partial<AgentSettings>): Promise<number> => table().add(record);

const DEFAULTS = {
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

describe("agent-settings-db", () => {
  beforeEach(() => {
    // An installed app with no older build to copy from, which is what every test below is about.
    installDatabaseListing();
    table()._reset();
  });

  it("is named for a fixed storage generation, never the build version", () => {
    expect(__APP_VERSION__).toBeTruthy();
    expect(agentSettingsDB.name).toBe("AgentSettingsDatabase-v1");
    expect(agentSettingsDB.name).not.toContain(__APP_VERSION__);
  });

  describe("getSettings: cold read", () => {
    it("creates and returns the full default settings when the table is empty", async () => {
      const settings = await agentSettingsDB.getSettings();
      expect(settings).toMatchObject(DEFAULTS);
    });

    it("persists the defaults as a single record", async () => {
      await agentSettingsDB.getSettings();

      expect(table().rows.size).toBe(1);
      expect(await storedRow()).toMatchObject(DEFAULTS);
    });

    it("returns the stored record (with its id) on subsequent reads instead of recreating it", async () => {
      await agentSettingsDB.getSettings();
      const again = await agentSettingsDB.getSettings();

      expect(again.id).toBe(1);
      expect(again).toMatchObject(DEFAULTS);
      expect(table().rows.size).toBe(1);
    });
  });

  describe("getSettings: migration of legacy boolean flags to UiMode", () => {
    it("maps all-false legacy flags to UiMode.Basic", async () => {
      await seed({ locale: "en-US", adminMode: false, devMode: false });

      const settings = await agentSettingsDB.getSettings();
      expect(settings.uiMode).toBe(UiMode.Basic);
    });

    it("maps adminMode: true to UiMode.Developer", async () => {
      await seed({ locale: "en-US", adminMode: true, devMode: false });

      const settings = await agentSettingsDB.getSettings();
      expect(settings.uiMode).toBe(UiMode.Developer);
    });

    it("maps devMode: true to UiMode.Developer", async () => {
      await seed({ locale: "en-US", adminMode: false, devMode: true });

      const settings = await agentSettingsDB.getSettings();
      expect(settings.uiMode).toBe(UiMode.Developer);
    });

    it("maps prototypeMode: true to UiMode.Prototype, taking precedence over dev/admin", async () => {
      await seed({ locale: "en-US", adminMode: true, devMode: true, prototypeMode: true });

      const settings = await agentSettingsDB.getSettings();
      expect(settings.uiMode).toBe(UiMode.Prototype);
    });

    it("persists the migrated uiMode and backfills missing defaults, preserving existing fields", async () => {
      await seed({ locale: "de-DE", adminMode: false, devMode: true, name: "Anna" });

      await agentSettingsDB.getSettings();

      const row = await storedRow();
      expect(row).toMatchObject({
        uiMode: UiMode.Developer,
        locale: "de-DE",
        name: "Anna",
        // Backfilled defaults for fields missing on the legacy record.
        prototypeMode: false,
        prototypeAccessGranted: false,
        autoCompleteTransactions: true,
        referenceCurrency: "USD",
        showBalancesInPreferredCurrency: false,
        // Migration does not rewrite the legacy booleans themselves.
        adminMode: false,
        devMode: true,
      });
      expect(table().rows.size).toBe(1);
    });

    it("does not re-migrate when uiMode is already set, even to the falsy UiMode.Basic (0)", async () => {
      await seed({
        ...DEFAULTS,
        uiMode: UiMode.Basic,
        // Stale legacy flags that would map to Developer if migration re-ran.
        adminMode: true,
        devMode: true,
      });

      const settings = await agentSettingsDB.getSettings();
      expect(settings.uiMode).toBe(UiMode.Basic);
    });
  });

  describe("setUiMode / getUiMode", () => {
    it.each([
      [UiMode.Basic, { adminMode: false, devMode: false, prototypeMode: false }],
      [UiMode.Advanced, { adminMode: false, devMode: false, prototypeMode: false }],
      [UiMode.Developer, { adminMode: true, devMode: true, prototypeMode: false }],
      [UiMode.Prototype, { adminMode: true, devMode: true, prototypeMode: true }],
    ])("round-trips UiMode %d and keeps the legacy booleans in sync", async (mode, legacy) => {
      await agentSettingsDB.setUiMode(mode as UiMode);

      expect(await agentSettingsDB.getUiMode()).toBe(mode);
      expect(await storedRow()).toMatchObject({ uiMode: mode, ...legacy });
    });

    it("creates the default record first when called on an empty table, ending with one record", async () => {
      await agentSettingsDB.setUiMode(UiMode.Developer);

      expect(table().rows.size).toBe(1);
      expect(await storedRow()).toMatchObject({
        uiMode: UiMode.Developer,
        adminMode: true,
        devMode: true,
        prototypeMode: false,
        locale: "en-US",
      });
    });

    it("downgrades legacy booleans when stepping back down to Basic", async () => {
      await agentSettingsDB.setUiMode(UiMode.Prototype);
      await agentSettingsDB.setUiMode(UiMode.Basic);

      expect(await agentSettingsDB.getUiMode()).toBe(UiMode.Basic);
      expect(await storedRow()).toMatchObject({
        uiMode: UiMode.Basic,
        adminMode: false,
        devMode: false,
        prototypeMode: false,
      });
    });
  });

  describe("without the developer features", () => {
    afterEach(() => vi.unstubAllEnvs());

    it("a saved Prototype mode, grant and zome call queues read as off and stay saved", async () => {
      await seed({
        ...DEFAULTS,
        uiMode: UiMode.Prototype,
        prototypeMode: true,
        prototypeAccessGranted: true,
        showZomeCallQueues: true,
      });
      vi.stubEnv("VITE_DEV_FEATURES_ENABLED", "");

      expect(await agentSettingsDB.getSettings()).toMatchObject({
        uiMode: UiMode.Basic,
        prototypeMode: false,
        prototypeAccessGranted: false,
        showZomeCallQueues: false,
      });
      expect(await agentSettingsDB.getUiMode()).toBe(UiMode.Basic);
      expect(await agentSettingsDB.hasPrototypeAccess()).toBe(false);

      await agentSettingsDB.saveLocale("fr-FR");
      expect(await storedRow()).toMatchObject({
        uiMode: UiMode.Prototype,
        prototypeMode: true,
        prototypeAccessGranted: true,
        showZomeCallQueues: true,
      });
    });
  });

  describe("saveReferenceCurrency / getReferenceCurrency", () => {
    it("defaults to USD on a cold read", async () => {
      expect(await agentSettingsDB.getReferenceCurrency()).toBe("USD");
    });

    it("round-trips a saved currency code and persists it", async () => {
      await agentSettingsDB.saveReferenceCurrency("EUR");

      expect(await agentSettingsDB.getReferenceCurrency()).toBe("EUR");
      expect((await storedRow())?.referenceCurrency).toBe("EUR");
    });

    it("leaves unrelated settings untouched", async () => {
      await agentSettingsDB.saveLocale("fr-FR");
      await agentSettingsDB.saveReferenceCurrency("CHF");

      const row = await storedRow();
      expect(row?.locale).toBe("fr-FR");
      expect(row?.referenceCurrency).toBe("CHF");
      expect(row?.uiMode).toBe(UiMode.Basic);
    });
  });

  describe("toggleShowBalancesInPreferredCurrency", () => {
    it("defaults to false on a cold read", async () => {
      const settings = await agentSettingsDB.getSettings();
      expect(settings.showBalancesInPreferredCurrency).toBe(false);
    });

    it("sets the explicit value rather than flipping: true stays true when set twice", async () => {
      await agentSettingsDB.toggleShowBalancesInPreferredCurrency(true);
      expect((await agentSettingsDB.getSettings()).showBalancesInPreferredCurrency).toBe(true);

      await agentSettingsDB.toggleShowBalancesInPreferredCurrency(true);
      expect((await agentSettingsDB.getSettings()).showBalancesInPreferredCurrency).toBe(true);

      await agentSettingsDB.toggleShowBalancesInPreferredCurrency(false);
      expect((await agentSettingsDB.getSettings()).showBalancesInPreferredCurrency).toBe(false);
    });

    it("persists the value on the stored record", async () => {
      await agentSettingsDB.toggleShowBalancesInPreferredCurrency(true);
      expect((await storedRow())?.showBalancesInPreferredCurrency).toBe(true);
    });
  });

  describe("saveLocale / getLocale", () => {
    it("defaults to en-US on a cold read", async () => {
      expect(await agentSettingsDB.getLocale()).toBe("en-US");
    });

    it("round-trips a saved locale and persists it", async () => {
      await agentSettingsDB.saveLocale("ja-JP");

      expect(await agentSettingsDB.getLocale()).toBe("ja-JP");
      expect((await storedRow())?.locale).toBe("ja-JP");
      expect(table().rows.size).toBe(1);
    });

    it("keeps the saved locale across later default-backfilling reads", async () => {
      await agentSettingsDB.saveLocale("pt-BR");
      const settings = await agentSettingsDB.getSettings();

      expect(settings.locale).toBe("pt-BR");
      expect(settings).toMatchObject({ ...DEFAULTS, locale: "pt-BR" });
    });
  });
});
