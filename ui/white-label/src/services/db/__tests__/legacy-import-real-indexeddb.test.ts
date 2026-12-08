// The legacy import against a REAL IndexedDB and a REAL Dexie, with no `dexie` mock anywhere in
// this file. The in-memory fake cannot answer the question the whole change hangs on: whether
// `new Dexie(name).open()` with no `.version()` call really does take the schema off disk.
//
// Agent settings are the only caller of the shared gate. Contacts appear here to prove the
// opposite: no database feeds them, whatever an older build left on disk.

import "fake-indexeddb/auto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import Dexie from "dexie";
import { UiMode } from "../../ui-mode";

// The contacts store resolves the open value network for itself. Stubbed here so importing it does
// not drag the session and its signal store, and their Lit elements, into a database test.
vi.mock("../../client/current-value-network", () => ({
  currentValueNetwork: async () => "uhC0k-alliance-alpha",
  valueNetworkNow: () => "uhC0k-alliance-alpha",
  valueNetworksKnown: () => true,
  installedValueNetworks: async () => new Set(["uhC0k-alliance-alpha"].filter(Boolean)),
  currentNetwork: () => undefined,
}));

const CONTACTS_SCHEMA = { contacts: "pubkey, name, createdAt, updatedAt" };
const SETTINGS_SCHEMA = { agentSettings: "++id" };
const CONTACTS_COPIED_KEY = "unyt_contacts_legacy_import:v1";
const SETTINGS_COPIED_KEY = "unyt_agent_settings_legacy_import:v1";

const copied = (key: string): string[] => JSON.parse(localStorage.getItem(key) ?? "[]");

/** Databases opened by a launch, so they can be closed before the next test deletes them. */
const opened: { close: () => void }[] = [];

async function seedDatabase(
  name: string,
  schema: Record<string, string>,
  tableName: string,
  rows: Record<string, unknown>[]
): Promise<void> {
  const db = new Dexie(name);
  db.version(1).stores(schema);
  await db.table(tableName).bulkAdd(rows);
  db.close();
}

/** Reads a database back through a fresh dynamic-mode open, the same way the import does. */
async function readDatabase(name: string, tableName: string): Promise<Record<string, unknown>[]> {
  const db = new Dexie(name);
  await db.open();
  try {
    return await db.table(tableName).toArray();
  } finally {
    db.close();
  }
}

async function launchContacts() {
  vi.resetModules();
  const { contactsDB } = await import("../contacts-db");
  opened.push(contactsDB);
  return contactsDB;
}

async function launchSettings() {
  vi.resetModules();
  const { agentSettingsDB } = await import("../agent-settings-db");
  opened.push(agentSettingsDB);
  return agentSettingsDB;
}

const configuredSettings = (name: string, locale: string) => ({
  locale,
  uiMode: UiMode.Developer,
  referenceCurrency: "EUR",
  name,
  adminMode: true,
  devMode: true,
});

describe("legacy import against a real IndexedDB", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    for (const db of opened.splice(0)) db.close();
    for (const { name } of await indexedDB.databases()) {
      if (name) await Dexie.delete(name);
    }
    localStorage.clear();
    vi.resetModules();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  it("opens a real legacy database in dynamic mode and reports its schema", async () => {
    await seedDatabase("AgentSettingsDatabase-0.100.0", SETTINGS_SCHEMA, "agentSettings", [
      configuredSettings("Anna", "de-DE"),
    ]);

    const db = new Dexie("AgentSettingsDatabase-0.100.0");
    await db.open();
    try {
      expect(db.tables.map(t => t.name)).toEqual(["agentSettings"]);
      expect(await db.table("agentSettings").toArray()).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it("still reports its object store when the legacy database holds no rows", async () => {
    // Why `readLegacyTable` can treat "no object stores" as a schema it failed to read.
    const db = new Dexie("AgentSettingsDatabase-0.100.0");
    db.version(1).stores(SETTINGS_SCHEMA);
    await db.open();
    db.close();

    const reopened = new Dexie("AgentSettingsDatabase-0.100.0");
    await reopened.open();
    try {
      expect(reopened.tables.map(t => t.name)).toEqual(["agentSettings"]);
      expect(await reopened.table("agentSettings").toArray()).toEqual([]);
    } finally {
      reopened.close();
    }
  });

  it("carries agent settings across an app version change", async () => {
    await seedDatabase("AgentSettingsDatabase-0.100.0", SETTINGS_SCHEMA, "agentSettings", [
      configuredSettings("Anna", "de-DE"),
    ]);

    const agentSettingsDB = await launchSettings();

    const settings = await agentSettingsDB.getSettings();
    expect(settings.locale).toBe("de-DE");
    expect(settings.uiMode).toBe(UiMode.Developer);
    expect(settings.referenceCurrency).toBe("EUR");
    expect(settings.name).toBe("Anna");
    // Not just readable through the singleton: actually written into the fixed-name database.
    expect(await readDatabase("AgentSettingsDatabase-v1", "agentSettings")).toHaveLength(1);
    expect(copied(SETTINGS_COPIED_KEY)).toEqual(["AgentSettingsDatabase-0.100.0"]);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("reads several real legacy databases, the newest configured one winning", async () => {
    await seedDatabase("AgentSettingsDatabase-0.9.0", SETTINGS_SCHEMA, "agentSettings", [
      configuredSettings("Older", "fr-FR"),
    ]);
    await seedDatabase("AgentSettingsDatabase-0.101.0", SETTINGS_SCHEMA, "agentSettings", [
      configuredSettings("Newer", "de-DE"),
    ]);

    const agentSettingsDB = await launchSettings();

    expect((await agentSettingsDB.getSettings()).name).toBe("Newer");
    expect(copied(SETTINGS_COPIED_KEY).sort()).toEqual([
      "AgentSettingsDatabase-0.101.0",
      "AgentSettingsDatabase-0.9.0",
    ]);
  });

  it("records nothing for a database whose schema it cannot read, and copies it once it can", async () => {
    // A real database carrying no object stores at all.
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("AgentSettingsDatabase-0.100.0", 1);
      request.onupgradeneeded = () => undefined;
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });

    const failed = await launchSettings();

    expect((await failed.getSettings()).name).toBeUndefined();
    expect(copied(SETTINGS_COPIED_KEY)).toEqual([]);
    expect(errorSpy).toHaveBeenCalled();

    // The same database, now carrying its store and rows: the retry has to still happen.
    for (const db of opened.splice(0)) db.close();
    await Dexie.delete("AgentSettingsDatabase-0.100.0");
    await Dexie.delete("AgentSettingsDatabase-v1");
    await seedDatabase("AgentSettingsDatabase-0.100.0", SETTINGS_SCHEMA, "agentSettings", [
      configuredSettings("Anna", "de-DE"),
    ]);

    const retried = await launchSettings();

    expect((await retried.getSettings()).name).toBe("Anna");
    expect(copied(SETTINGS_COPIED_KEY)).toEqual(["AgentSettingsDatabase-0.100.0"]);
  });

  it("leaves the legacy database on disk", async () => {
    await seedDatabase("AgentSettingsDatabase-0.100.0", SETTINGS_SCHEMA, "agentSettings", [
      configuredSettings("Anna", "de-DE"),
    ]);

    await (await launchSettings()).getSettings();

    const names = (await indexedDB.databases()).map(d => d.name);
    expect(names).toContain("AgentSettingsDatabase-0.100.0");
    expect(await readDatabase("AgentSettingsDatabase-0.100.0", "agentSettings")).toHaveLength(1);
  });
});

describe("contacts import from nothing", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    for (const db of opened.splice(0)) db.close();
    for (const { name } of await indexedDB.databases()) {
      if (name) await Dexie.delete(name);
    }
    localStorage.clear();
    vi.resetModules();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  it("takes no row from a version named contacts database, and records nothing", async () => {
    await seedDatabase("ContactsDatabase-0.100.0", CONTACTS_SCHEMA, "contacts", [
      { pubkey: "uhCAk-alice", name: "Alice", createdAt: 100, updatedAt: 100 },
      { pubkey: "uhCAk-bob", name: "Bob", createdAt: 200, updatedAt: 200 },
    ]);

    const contactsDB = await launchContacts();

    expect(await contactsDB.getContacts()).toEqual([]);
    expect(copied(CONTACTS_COPIED_KEY)).toEqual([]);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("leaves the version named database untouched, rows and all", async () => {
    await seedDatabase("ContactsDatabase-0.100.0", CONTACTS_SCHEMA, "contacts", [
      { pubkey: "uhCAk-alice", name: "Alice", createdAt: 100, updatedAt: 100 },
    ]);

    await (await launchContacts()).getContacts();

    const names = (await indexedDB.databases()).map(d => d.name);
    expect(names).toContain("ContactsDatabase-0.100.0");
    expect(await readDatabase("ContactsDatabase-0.100.0", "contacts")).toHaveLength(1);
  });

  it("a contact deleted on one launch stays deleted on the next", async () => {
    const contactsDB = await launchContacts();
    await contactsDB.addContact({ pubkey: "uhCAk-alice", name: "Alice" });
    await contactsDB.addContact({ pubkey: "uhCAk-bob", name: "Bob" });
    await seedDatabase("ContactsDatabase-0.100.0", CONTACTS_SCHEMA, "contacts", [
      { pubkey: "uhCAk-alice", name: "Alice", createdAt: 100, updatedAt: 100 },
    ]);

    await contactsDB.deleteContact("uhCAk-alice");
    const relaunched = await launchContacts();

    expect((await relaunched.getContacts()).map(c => c.name)).toEqual(["Bob"]);
  });
});
