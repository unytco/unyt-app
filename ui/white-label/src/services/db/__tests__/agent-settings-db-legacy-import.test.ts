import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { UiMode } from "../../ui-mode";
import type { AgentSettings } from "../agent-settings-db";

/**
 * Agent settings surviving an app version change. They carry no timestamp of their own, so where
 * several builds have them the newest build's win, which is what makes the build ordering worth
 * testing here.
 */
vi.mock("dexie", async () => (await import("./fake-dexie")).fakeDexieModule());

const SCHEMA = { agentSettings: "++id" };
const CURRENT_DB = "AgentSettingsDatabase-v1";
const COPIED_KEY = "unyt_agent_settings_legacy_import:v1";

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

/** The legacy databases recorded as copied. */
const copied = (): string[] => JSON.parse(localStorage.getItem(COPIED_KEY) ?? "[]");

async function fake() {
  return await import("./fake-dexie");
}

async function launch() {
  vi.resetModules();
  const { agentSettingsDB } = await import("../agent-settings-db");
  return agentSettingsDB;
}

async function seedSettings(dbName: string, settings: Partial<AgentSettings>): Promise<void> {
  await (await fake()).seedDatabase(dbName, SCHEMA, { agentSettings: [settings] });
}

describe("agent-settings-db legacy import", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    (await fake()).resetDatabases();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    errorSpy.mockRestore();
    (await fake()).removeDatabaseListing();
  });

  it("carries settings across an app version change", async () => {
    await seedSettings("AgentSettingsDatabase-0.100.0", {
      locale: "de-DE",
      uiMode: UiMode.Developer,
      referenceCurrency: "EUR",
      name: "Anna",
      adminMode: true,
      devMode: true,
    });
    (await fake()).installDatabaseListing();

    const agentSettingsDB = await launch();

    const settings = await agentSettingsDB.getSettings();
    expect(settings.locale).toBe("de-DE");
    expect(settings.uiMode).toBe(UiMode.Developer);
    expect(settings.referenceCurrency).toBe("EUR");
    expect(settings.name).toBe("Anna");
    expect(agentSettingsDB.name).toBe(CURRENT_DB);
  });

  it("backfills the fields an older build never stored", async () => {
    await seedSettings("AgentSettingsDatabase-0.100.0", {
      locale: "fr-FR",
      adminMode: true,
      devMode: false,
    });
    (await fake()).installDatabaseListing();

    const settings = await (await launch()).getSettings();

    expect(settings.locale).toBe("fr-FR");
    expect(settings.uiMode).toBe(UiMode.Developer); // Migrated from the legacy boolean.
    expect(settings.referenceCurrency).toBe("USD");
    expect(settings.autoCompleteTransactions).toBe(true);
    expect(settings.showBalancesInPreferredCurrency).toBe(false);
  });

  it("takes the newest build's settings when several builds have them", async () => {
    // Seeded out of order, and with versions that only sort correctly when compared numerically.
    await seedSettings("AgentSettingsDatabase-0.101.0-dev.3", { locale: "ja-JP" });
    await seedSettings("AgentSettingsDatabase-0.9.0", { locale: "fr-FR" });
    await seedSettings("AgentSettingsDatabase-0.100.0", { locale: "pt-BR" });
    await seedSettings("AgentSettingsDatabase-0.101.0-dev.10", { locale: "en-GB" });
    (await fake()).installDatabaseListing();

    expect(await (await launch()).getLocale()).toBe("en-GB");
  });

  it("skips past newer builds that only ever held the defaults", async () => {
    // The ordinary upgrade path: configured on 0.100.0, reset by 0.101.0, never reconfigured, now
    // upgrading again. Every build wrote a defaults record on its first boot.
    await seedSettings("AgentSettingsDatabase-0.100.0", {
      locale: "de-DE",
      uiMode: UiMode.Developer,
      referenceCurrency: "EUR",
      name: "Anna",
    });
    await seedSettings("AgentSettingsDatabase-0.101.0-dev.3", { ...DEFAULTS });
    await seedSettings("AgentSettingsDatabase-0.101.0", { ...DEFAULTS });
    (await fake()).installDatabaseListing();

    const settings = await (await launch()).getSettings();

    expect(settings.locale).toBe("de-DE");
    expect(settings.uiMode).toBe(UiMode.Developer);
    expect(settings.referenceCurrency).toBe("EUR");
    expect(settings.name).toBe("Anna");
  });

  it("takes the newest when no build was ever configured", async () => {
    await seedSettings("AgentSettingsDatabase-0.100.0", { ...DEFAULTS });
    await seedSettings("AgentSettingsDatabase-0.101.0", { ...DEFAULTS });
    (await fake()).installDatabaseListing();

    const settings = await (await launch()).getSettings();

    expect(settings).toMatchObject(DEFAULTS);
    expect(copied()).toContain("AgentSettingsDatabase-0.101.0");
  });

  it("fills an old record out against the defaults, so required fields are never undefined", async () => {
    // A record from before uiMode / referenceCurrency existed.
    await seedSettings("AgentSettingsDatabase-0.100.0", { name: "Anna" } as Partial<AgentSettings>);
    (await fake()).installDatabaseListing();

    const settings = await (await launch()).getSettings();

    expect(settings.name).toBe("Anna");
    expect(settings.locale).toBe("en-US");
    expect(settings.adminMode).toBe(false);
    expect(settings.devMode).toBe(false);
    expect(settings.uiMode).toBe(UiMode.Basic);
  });

  it("prefers a release over its own prereleases", async () => {
    await seedSettings("AgentSettingsDatabase-0.101.0", { locale: "en-GB" });
    await seedSettings("AgentSettingsDatabase-0.101.0-dev.10", { locale: "ja-JP" });
    (await fake()).installDatabaseListing();

    expect(await (await launch()).getLocale()).toBe("en-GB");
  });

  it("leaves settings already saved on this build alone", async () => {
    await (
      await fake()
    ).seedDatabase(CURRENT_DB, SCHEMA, {
      agentSettings: [{ locale: "en-GB", uiMode: UiMode.Basic }],
    });
    await seedSettings("AgentSettingsDatabase-0.100.0", {
      locale: "de-DE",
      uiMode: UiMode.Developer,
    });
    (await fake()).installDatabaseListing();

    const settings = await (await launch()).getSettings();

    expect(settings.locale).toBe("en-GB");
    expect(settings.uiMode).toBe(UiMode.Basic);
  });

  it("imports once: a change made after the import survives the next launch", async () => {
    await seedSettings("AgentSettingsDatabase-0.100.0", { locale: "de-DE" });
    (await fake()).installDatabaseListing();

    const agentSettingsDB = await launch();
    expect(await agentSettingsDB.getLocale()).toBe("de-DE");
    await agentSettingsDB.saveLocale("ja-JP");
    expect(copied()).toContain("AgentSettingsDatabase-0.100.0");

    const relaunched = await launch();

    expect(await relaunched.getLocale()).toBe("ja-JP");
  });

  it("waits for the import before the first write, not just the first read", async () => {
    await seedSettings("AgentSettingsDatabase-0.100.0", {
      locale: "de-DE",
      referenceCurrency: "EUR",
    });
    (await fake()).installDatabaseListing();

    // saveLocale is the launch's first call: it must land on the imported settings.
    const agentSettingsDB = await launch();
    await agentSettingsDB.saveLocale("ja-JP");

    const settings = await agentSettingsDB.getSettings();
    expect(settings.locale).toBe("ja-JP");
    expect(settings.referenceCurrency).toBe("EUR");
  });

  it("carries on without throwing when indexedDB.databases() is unavailable, and says so", async () => {
    const { removeDatabaseListing, readDatabase } = await fake();
    await seedSettings("AgentSettingsDatabase-0.100.0", { locale: "de-DE" });
    removeDatabaseListing();

    const agentSettingsDB = await launch();

    expect(await agentSettingsDB.getLocale()).toBe("en-US");
    expect(copied()).toEqual([]);
    expect(errorSpy).toHaveBeenCalled();
    // Handed out but not written down: a record here would step around a copy a later build makes.
    expect(await readDatabase(CURRENT_DB, "agentSettings")).toEqual([]);
  });

  it("copies the database it can read even when another one is unreadable", async () => {
    const { installDatabaseListing } = await fake();
    await seedSettings("AgentSettingsDatabase-0.100.0", { locale: "de-DE" });
    installDatabaseListing(["AgentSettingsDatabase-0.99.0"]);

    const agentSettingsDB = await launch();

    expect(await agentSettingsDB.getLocale()).toBe("de-DE");
    expect(copied()).toEqual(["AgentSettingsDatabase-0.100.0"]);
    expect(errorSpy).toHaveBeenCalled();
  });

  it("keeps a setting the user changed while nothing could be copied", async () => {
    const { installDatabaseListing } = await fake();
    // Only an unreadable database, so the first launch has nothing to import.
    installDatabaseListing(["AgentSettingsDatabase-0.99.0"]);

    const failed = await launch();
    expect(await failed.getLocale()).toBe("en-US");
    await failed.saveLocale("ja-JP");

    await seedSettings("AgentSettingsDatabase-0.99.0", { locale: "de-DE" });
    installDatabaseListing();
    const retried = await launch();

    // The user's own answer outranks the older build's, and the retry steps around it.
    expect(await retried.getLocale()).toBe("ja-JP");
    expect(copied()).toContain("AgentSettingsDatabase-0.99.0");
  });

  it("leaves the legacy databases in place", async () => {
    await seedSettings("AgentSettingsDatabase-0.100.0", { locale: "de-DE" });
    (await fake()).installDatabaseListing();

    await (await launch()).getSettings();

    const legacy = await (
      await fake()
    ).readDatabase("AgentSettingsDatabase-0.100.0", "agentSettings");
    expect(legacy).toHaveLength(1);
    expect(legacy[0]?.["locale"]).toBe("de-DE");
  });

  it("ignores databases belonging to other stores", async () => {
    await (
      await fake()
    ).seedDatabase(
      "ContactsDatabase-0.100.0",
      { contacts: "pubkey, name" },
      { contacts: [{ pubkey: "uhCAk-alice", name: "Alice" }] }
    );
    await seedSettings("AgentSettingsDatabase-0.100.0", { locale: "de-DE" });
    (await fake()).installDatabaseListing();

    expect(await (await launch()).getLocale()).toBe("de-DE");
  });
});
