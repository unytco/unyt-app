// The sweep against a REAL IndexedDB: this feature deletes user data permanently, so no rule that
// keeps a database alive is left to a stub.
//
// `indexedDB` is stubbed only where the failure cannot be provoked otherwise: a deletion that
// blocks (`fake-indexeddb` deletes straight through an open connection instead of firing
// `blocked`), a deletion that errors, and a webview that cannot list its databases.

import "fake-indexeddb/auto";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import Dexie from "dexie";
import { abandonedDatabaseNames, sweepAbandonedDatabases } from "../abandoned-database-sweep";
import { AGENT_SETTINGS_LEGACY_IMPORT_KEY, legacyDatabaseNamePattern } from "../legacy-import";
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

const CURRENT = "0.101.0-dev.3";
const PREVIOUS = "0.101.0-dev.2";
const OLD = "0.100.0";
/** Builds the running one has not reached: its own release, and a later one. */
const NEWER = ["0.101.0", "0.102.0"];

/** The prefixes with no legacy import behind them, which sweep with no record needed. */
const SWEPT_WITHOUT_A_RECORD = [
  "AgreementDatabase",
  "RecentAgreementsDatabase",
  "LaneDatabase",
  "ZomeCallHistory",
  "WatchedTransactionsDB",
  "ExCodeDatabase",
  "TransferInRequests",
];

const opened: Dexie[] = [];

async function seed(name: string): Promise<void> {
  const db = new Dexie(name);
  db.version(1).stores({ rows: "++id" });
  await db.table("rows").add({ marker: name });
  db.close();
}

/** Seeds `name` and leaves the connection open, as a running app would hold its own databases. */
async function seedAndHoldOpen(name: string): Promise<void> {
  const db = new Dexie(name);
  db.version(1).stores({ rows: "++id" });
  await db.open();
  opened.push(db);
}

async function present(): Promise<string[]> {
  return (await indexedDB.databases())
    .map(info => info.name)
    .filter((name): name is string => typeof name === "string")
    .sort();
}

function record(key: string, names: string[]): void {
  localStorage.setItem(key, JSON.stringify(names));
}

/** A `deleteDatabase` that behaves normally except for `name`, which gets `request` instead. */
function breakDeletionOf(name: string, request: () => IDBOpenDBRequest) {
  const real = indexedDB.deleteDatabase.bind(indexedDB);
  return vi
    .spyOn(indexedDB, "deleteDatabase")
    .mockImplementation((target: string) => (target === name ? request() : real(target)));
}

describe("sweeping the databases left by earlier builds", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let infoSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    for (const db of opened.splice(0)) db.close();
    for (const { name } of await indexedDB.databases()) {
      if (name) await Dexie.delete(name);
    }
    localStorage.clear();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("what it leaves alone", () => {
    it("never deletes a fixed-name database no later generation has replaced", async () => {
      await seedAndHoldOpen("ContactsDatabase-v2");
      await seedAndHoldOpen("AgentSettingsDatabase-v1");
      // Recorded as copied, so the record gate is deliberately not what is relied on here.
      record(AGENT_SETTINGS_LEGACY_IMPORT_KEY, ["AgentSettingsDatabase-v1"]);

      expect(await sweepAbandonedDatabases(CURRENT)).toEqual([]);
      expect(await present()).toEqual(["AgentSettingsDatabase-v1", "ContactsDatabase-v2"]);
    });

    it("takes its name rule from the shared legacy pattern, which no `-v1` name can match", () => {
      // The sweep must not carry a pattern of its own: a second copy is how this feature would come
      // to delete the live databases. Asserted on the shared function directly, because `-v1` is
      // protected twice over, sorting as newer than any digit as well, so the sweep's own answer
      // cannot show which rule did the work.
      expect(legacyDatabaseNamePattern("ContactsDatabase").test("ContactsDatabase-v1")).toBe(false);
      expect(legacyDatabaseNamePattern("ContactsDatabase").test("ContactsDatabase-0.100.0")).toBe(
        true
      );
      // `LaneDatabase` has no import record behind it, so this is the name and version rules alone
      // keeping a `-v1` database.
      expect(abandonedDatabaseNames(["LaneDatabase-v1"], "9.9.9")).toEqual([]);
    });

    it("cannot reach the live databases under the names they actually use", async () => {
      // Read off the running modules rather than restated, so a schema bump from `-v1` to `-2`,
      // which the pattern WOULD match, fails here rather than on the user's next launch.
      const { contactsDB } = await import("../contacts-db");
      const { agentSettingsDB } = await import("../agent-settings-db");
      const live = [contactsDB.name, agentSettingsDB.name];
      opened.push(contactsDB, agentSettingsDB);
      record(AGENT_SETTINGS_LEGACY_IMPORT_KEY, live);

      expect(abandonedDatabaseNames(live, "9999.0.0")).toEqual([]);
    });

    it("never deletes the running build's own databases", async () => {
      const live = [...SWEPT_WITHOUT_A_RECORD, "ContactsDatabase", "AgentSettingsDatabase"].map(
        prefix => `${prefix}-${CURRENT}`
      );
      for (const name of live) await seedAndHoldOpen(name);
      // Recorded, so only the current-version rule protects them.
      record(AGENT_SETTINGS_LEGACY_IMPORT_KEY, [`AgentSettingsDatabase-${CURRENT}`]);

      expect(await sweepAbandonedDatabases(CURRENT)).toEqual([]);
      expect(await present()).toEqual([...live].sort());
    });

    it("leaves a newer build's databases in place", async () => {
      const newer = NEWER.flatMap(v => SWEPT_WITHOUT_A_RECORD.map(p => `${p}-${v}`));
      for (const name of newer) await seed(name);

      expect(await sweepAbandonedDatabases(CURRENT)).toEqual([]);
      expect(await present()).toEqual([...newer].sort());
    });
  });

  describe("agent settings, whose rows may not be copied yet", () => {
    it("deletes only the recorded ones, leaving the rest for a later launch", async () => {
      await seed("AgentSettingsDatabase-0.99.0");
      await seed(`AgentSettingsDatabase-${OLD}`);
      record(AGENT_SETTINGS_LEGACY_IMPORT_KEY, [`AgentSettingsDatabase-${OLD}`]);

      expect(await sweepAbandonedDatabases(CURRENT)).toEqual([`AgentSettingsDatabase-${OLD}`]);
      expect(await present()).toEqual(["AgentSettingsDatabase-0.99.0"]);
    });

    it("keeps agent settings until they are recorded, then deletes them", async () => {
      await seed(`AgentSettingsDatabase-${OLD}`);

      expect(await sweepAbandonedDatabases(CURRENT)).toEqual([]);
      expect(await present()).toEqual([`AgentSettingsDatabase-${OLD}`]);

      record(AGENT_SETTINGS_LEGACY_IMPORT_KEY, [`AgentSettingsDatabase-${OLD}`]);

      expect(await sweepAbandonedDatabases(CURRENT)).toEqual([`AgentSettingsDatabase-${OLD}`]);
      expect(await present()).toEqual([]);
    });

    it("leaves agent settings alone when the record cannot be read, and sweeps the rest", async () => {
      await seed(`AgentSettingsDatabase-${OLD}`);
      await seed(`LaneDatabase-${OLD}`);
      vi.stubGlobal("localStorage", {
        getItem: () => {
          throw new Error("storage is unavailable");
        },
        removeItem: () => undefined,
      });

      try {
        expect(await sweepAbandonedDatabases(CURRENT)).toEqual([`LaneDatabase-${OLD}`]);
      } finally {
        vi.unstubAllGlobals();
      }

      expect(await present()).toEqual([`AgentSettingsDatabase-${OLD}`]);
      expect(errorSpy).toHaveBeenCalled();
    });
  });

  describe("the seven with no import behind them", () => {
    it("deletes every one of them, with no record needed", async () => {
      const stale = SWEPT_WITHOUT_A_RECORD.map(prefix => `${prefix}-${OLD}`);
      for (const name of stale) await seed(name);

      expect((await sweepAbandonedDatabases(CURRENT)).sort()).toEqual([...stale].sort());
      expect(await present()).toEqual([]);
    });

    it("sheds every earlier build at once, keeping only the running one", async () => {
      for (const version of ["0.94.0", "0.95.0-dev.1", OLD, PREVIOUS, CURRENT]) {
        for (const prefix of SWEPT_WITHOUT_A_RECORD) await seed(`${prefix}-${version}`);
      }

      const deleted = await sweepAbandonedDatabases(CURRENT);

      expect(deleted).toHaveLength(SWEPT_WITHOUT_A_RECORD.length * 4);
      expect(await present()).toEqual(
        SWEPT_WITHOUT_A_RECORD.map(prefix => `${prefix}-${CURRENT}`).sort()
      );
    });
  });

  describe("failure is per-database and never fatal", () => {
    it("does not hang or stop the rest when one deletion never completes", async () => {
      // A blocked deletion as the caller sees it: the request stays pending rather than failing.
      await seed(`LaneDatabase-${OLD}`);
      await seed(`ZomeCallHistory-${OLD}`);
      await seed(`ExCodeDatabase-${OLD}`);
      const deleteSpy = breakDeletionOf(
        `LaneDatabase-${OLD}`,
        () => ({ onsuccess: null, onerror: null, onblocked: null }) as unknown as IDBOpenDBRequest
      );

      vi.useFakeTimers();
      try {
        const sweep = sweepAbandonedDatabases(CURRENT);
        await vi.advanceTimersByTimeAsync(30_000);

        expect((await sweep).sort()).toEqual([`ExCodeDatabase-${OLD}`, `ZomeCallHistory-${OLD}`]);
      } finally {
        vi.useRealTimers();
        deleteSpy.mockRestore();
      }

      expect(await present()).toEqual([`LaneDatabase-${OLD}`]);
      expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining(`LaneDatabase-${OLD}`));
    });

    it("says so when a deletion lands after the sweep gave up on it", async () => {
      await seed(`LaneDatabase-${OLD}`);
      let request: IDBOpenDBRequest | undefined;
      const deleteSpy = breakDeletionOf(`LaneDatabase-${OLD}`, () => {
        request = {
          onsuccess: null,
          onerror: null,
          onblocked: null,
        } as unknown as IDBOpenDBRequest;
        return request;
      });

      vi.useFakeTimers();
      try {
        const sweep = sweepAbandonedDatabases(CURRENT);
        await vi.advanceTimersByTimeAsync(30_000);
        expect(await sweep).toEqual([]);

        request?.onsuccess?.(new Event("success"));
      } finally {
        vi.useRealTimers();
        deleteSpy.mockRestore();
      }

      expect(infoSpy).toHaveBeenCalledWith(
        expect.stringContaining("after the sweep had stopped waiting")
      );
    });

    it("reports a blocked deletion as blocked", async () => {
      await seed(`LaneDatabase-${OLD}`);
      let request: IDBOpenDBRequest | undefined;
      const deleteSpy = breakDeletionOf(`LaneDatabase-${OLD}`, () => {
        request = {
          onsuccess: null,
          onerror: null,
          onblocked: null,
        } as unknown as IDBOpenDBRequest;
        queueMicrotask(() => request?.onblocked?.(new Event("blocked") as IDBVersionChangeEvent));
        return request;
      });

      vi.useFakeTimers();
      try {
        const sweep = sweepAbandonedDatabases(CURRENT);
        await vi.advanceTimersByTimeAsync(30_000);
        expect(await sweep).toEqual([]);
      } finally {
        vi.useRealTimers();
        deleteSpy.mockRestore();
      }

      expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining("held open by another"));
    });

    it("carries on when a deletion errors", async () => {
      await seed(`LaneDatabase-${OLD}`);
      await seed(`ZomeCallHistory-${OLD}`);
      const deleteSpy = breakDeletionOf(`LaneDatabase-${OLD}`, () => {
        const request = {
          onsuccess: null,
          onerror: null,
          error: new Error("deletion refused"),
        } as unknown as IDBOpenDBRequest;
        queueMicrotask(() => request.onerror?.(new Event("error")));
        return request;
      });

      try {
        expect(await sweepAbandonedDatabases(CURRENT)).toEqual([`ZomeCallHistory-${OLD}`]);
      } finally {
        deleteSpy.mockRestore();
      }

      expect(errorSpy).toHaveBeenCalled();
      expect(await present()).toEqual([`LaneDatabase-${OLD}`]);
    });

    it("does nothing when the webview cannot list its databases", async () => {
      await seed(`LaneDatabase-${OLD}`);
      const factory = indexedDB as unknown as {
        databases?: (() => Promise<IDBDatabaseInfo[]>) | undefined;
      };
      const databases = factory.databases;
      factory.databases = undefined;

      try {
        expect(await sweepAbandonedDatabases(CURRENT)).toEqual([]);
      } finally {
        factory.databases = databases;
      }

      expect(await present()).toEqual([`LaneDatabase-${OLD}`]);
    });

    it("does nothing when the database list cannot be read", async () => {
      await seed(`LaneDatabase-${OLD}`);
      const listSpy = vi
        .spyOn(indexedDB, "databases")
        .mockRejectedValue(new Error("cannot enumerate"));

      try {
        expect(await sweepAbandonedDatabases(CURRENT)).toEqual([]);
      } finally {
        listSpy.mockRestore();
      }

      expect(errorSpy).toHaveBeenCalled();
      expect(await present()).toEqual([`LaneDatabase-${OLD}`]);
    });
  });

  describe("what it says it did", () => {
    it("names every database it deleted, and says nothing when there was none", async () => {
      await seed(`LaneDatabase-${OLD}`);

      await sweepAbandonedDatabases(CURRENT);
      expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining(`LaneDatabase-${OLD}`));

      infoSpy.mockClear();
      await sweepAbandonedDatabases(CURRENT);
      expect(infoSpy).not.toHaveBeenCalled();
    });
  });

  describe("the decision, without touching a database", () => {
    it("matches a prefix only where the whole name is that prefix and a version", () => {
      const names = [
        `LaneDatabase-${OLD}`,
        `LaneDatabaseExtra-${OLD}`,
        `PrefixedLaneDatabase-${OLD}`,
        "LaneDatabase",
        "LaneDatabase-v1",
        "LaneDatabase-",
      ];

      expect(abandonedDatabaseNames(names, CURRENT)).toEqual([`LaneDatabase-${OLD}`]);
    });

    it("does not confuse two prefixes that share a beginning", () => {
      const names = [`AgreementDatabase-${OLD}`, `RecentAgreementsDatabase-${OLD}`];

      expect(abandonedDatabaseNames(names, CURRENT).sort()).toEqual([...names].sort());
    });

    it("orders versions numerically, and a prerelease before its own release", () => {
      const names = [
        "LaneDatabase-0.9.0",
        "LaneDatabase-0.99.0",
        "LaneDatabase-0.101.0-dev.2",
        "LaneDatabase-0.101.0-dev.10",
        "LaneDatabase-0.101.0",
      ];

      // `0.9` and `0.99` precede `0.101` numerically, where a string compare would not; and the
      // plain `0.101.0` follows all its prereleases, so it is newer than the running build.
      expect(abandonedDatabaseNames(names, CURRENT)).toEqual([
        "LaneDatabase-0.9.0",
        "LaneDatabase-0.99.0",
        "LaneDatabase-0.101.0-dev.2",
      ]);
    });

    it("sweeps nothing when the running version is unknown", () => {
      // The dangerous case: on this version scheme an empty string sorts below every real version,
      // so without the guard the running build's OWN databases would go first.
      const names = [`LaneDatabase-${OLD}`, `LaneDatabase-${CURRENT}`];

      expect(abandonedDatabaseNames(names, "")).toEqual([]);
      // The superseded rule reads no version, so nothing but this guard's position keeps it from
      // destroying the unscoped store on the one launch where nothing is trusted.
      expect(abandonedDatabaseNames(["ContactsDatabase-v1", "ContactsDatabase-v2"], "")).toEqual(
        []
      );
      expect(errorSpy).toHaveBeenCalled();
      // The `0.0.0` fallback reaches the same answer by a different route: nothing sorts below it.
      expect(abandonedDatabaseNames(names, "0.0.0")).toEqual([]);
    });
  });

  describe("an import record it cannot make sense of", () => {
    it.each([
      ["unparseable", "{not json"],
      ["not an array", '{"AgentSettingsDatabase-0.100.0":true}'],
      ["a bare string", '"AgentSettingsDatabase-0.100.0"'],
    ])("keeps the database when the record is %s", async (_case, raw) => {
      await seed(`AgentSettingsDatabase-${OLD}`);
      localStorage.setItem(AGENT_SETTINGS_LEGACY_IMPORT_KEY, raw);

      await expect(sweepAbandonedDatabases(CURRENT)).resolves.toEqual([]);
      expect(await present()).toEqual([`AgentSettingsDatabase-${OLD}`]);
    });

    it("ignores non-string entries and still deletes the names it can read", async () => {
      await seed(`AgentSettingsDatabase-${OLD}`);
      localStorage.setItem(
        AGENT_SETTINGS_LEGACY_IMPORT_KEY,
        JSON.stringify([42, null, { a: 1 }, `AgentSettingsDatabase-${OLD}`])
      );

      await expect(sweepAbandonedDatabases(CURRENT)).resolves.toEqual([
        `AgentSettingsDatabase-${OLD}`,
      ]);
      expect(await present()).toEqual([]);
    });
  });

  describe("databases that are none of its business", () => {
    it("leaves every unrelated database in the origin alone", async () => {
      // The real webview origin also carries Holochain's stores and anything else keyed here.
      const foreign = ["holochain-keyval", "keyval-store", "localforage", "ContactsDatabase-v2"];
      for (const name of foreign) await seed(name);
      await seed(`LaneDatabase-${OLD}`);

      expect(await sweepAbandonedDatabases(CURRENT)).toEqual([`LaneDatabase-${OLD}`]);
      expect(await present()).toEqual([...foreign].sort());
    });

    it("is idempotent, and a record naming a database that is already gone costs nothing", async () => {
      await seed(`AgentSettingsDatabase-${OLD}`);
      record(AGENT_SETTINGS_LEGACY_IMPORT_KEY, [
        `AgentSettingsDatabase-${OLD}`,
        "AgentSettingsDatabase-0.1.0",
      ]);

      expect(await sweepAbandonedDatabases(CURRENT)).toEqual([`AgentSettingsDatabase-${OLD}`]);

      infoSpy.mockClear();
      await expect(sweepAbandonedDatabases(CURRENT)).resolves.toEqual([]);
      expect(infoSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    });
  });

  describe("running alongside the live legacy import", () => {
    // The invariant the user's settings hang on, and the only one spanning both modules: the
    // import records a database only after the rows it took have committed, and the sweep deletes
    // only recorded names. Were the record ever written first, the sweep would delete the source
    // mid-copy with nothing to recover the settings from.
    //
    // Contacts import from nothing, so they record nothing and this sweep never reaches them.
    const SETTINGS_SCHEMA = { agentSettings: "++id" };
    const LEGACY = `AgentSettingsDatabase-${OLD}`;

    async function seedLegacySettings(): Promise<void> {
      const db = new Dexie(LEGACY);
      db.version(1).stores(SETTINGS_SCHEMA);
      await db.table("agentSettings").add({
        locale: "de-DE",
        uiMode: UiMode.Developer,
        referenceCurrency: "EUR",
        name: "Anna",
        adminMode: true,
        devMode: true,
      });
      db.close();
    }

    /** Never neither: the row is still in the legacy database, or it is in the new one. */
    async function expectSettingsSomewhere(): Promise<void> {
      const names = await present();
      if (names.includes(LEGACY)) return;
      const db = new Dexie("AgentSettingsDatabase-v1");
      await db.open();
      try {
        expect((await db.table("agentSettings").toArray()).map(s => s.name)).toEqual(["Anna"]);
      } finally {
        db.close();
      }
    }

    it("cannot delete the legacy database out from under an import that is still copying", async () => {
      await seedLegacySettings();
      vi.resetModules();
      const { agentSettingsDB } = await import("../agent-settings-db");
      opened.push(agentSettingsDB);

      // Neither awaited first, so the sweep's read of the record interleaves with the import's
      // write of it.
      const [settings] = await Promise.all([
        agentSettingsDB.getSettings(),
        sweepAbandonedDatabases(CURRENT),
      ]);

      expect(settings.name).toBe("Anna");
      await expectSettingsSomewhere();
    });

    it("holds the same when the sweep goes first", async () => {
      await seedLegacySettings();
      vi.resetModules();
      const { agentSettingsDB } = await import("../agent-settings-db");
      opened.push(agentSettingsDB);

      const sweep = sweepAbandonedDatabases(CURRENT);
      const settings = await agentSettingsDB.getSettings();
      await sweep;

      expect(settings.name).toBe("Anna");
      await expectSettingsSomewhere();
    });

    it("deletes the legacy database on the launch after the import recorded it", async () => {
      await seedLegacySettings();
      vi.resetModules();
      const { agentSettingsDB } = await import("../agent-settings-db");
      opened.push(agentSettingsDB);
      await agentSettingsDB.getSettings();

      expect(await sweepAbandonedDatabases(CURRENT)).toEqual([LEGACY]);
      await expectSettingsSomewhere();
      expect(await present()).toEqual(["AgentSettingsDatabase-v1"]);
    });

    it("waits on no contacts import, because there is none to wait on", async () => {
      const legacyContacts = `ContactsDatabase-${OLD}`;
      const db = new Dexie(legacyContacts);
      db.version(1).stores({ contacts: "pubkey, name, createdAt, updatedAt" });
      await db.table("contacts").add({ pubkey: "uhCAk-alice", name: "Alice" });
      db.close();
      vi.resetModules();
      const { contactsDB } = await import("../contacts-db");
      opened.push(contactsDB);

      await contactsDB.getContacts();

      expect(await sweepAbandonedDatabases(CURRENT)).toEqual([legacyContacts]);
      expect(await present()).not.toContain(legacyContacts);
    });
  });

  describe("scheduling it off the critical path", () => {
    /** A launch of the module, so the once-per-launch guard starts fresh. */
    async function launch() {
      vi.resetModules();
      return await import("../abandoned-database-sweep");
    }

    /** Schedules, then lets the idle deadline elapse and the sweep it starts run to completion. */
    async function reachTheIdleDeadline(schedule: () => void): Promise<void> {
      vi.useFakeTimers();
      try {
        schedule();
        await vi.advanceTimersByTimeAsync(30_000);
      } finally {
        vi.useRealTimers();
      }
    }

    it("sweeps only after the app has had its idle moment, and only once", async () => {
      // `0.0.1` precedes any version this repo will carry, so the running build's own databases are
      // identified without restating what `__APP_VERSION__` happens to be.
      await seed("LaneDatabase-0.0.1");
      await seed(`LaneDatabase-${__APP_VERSION__}`);
      const { scheduleAbandonedDatabaseSweep } = await launch();

      vi.useFakeTimers();
      try {
        scheduleAbandonedDatabaseSweep();
        scheduleAbandonedDatabaseSweep();
        // Nothing may have happened before the app has had its idle moment.
        expect(await present()).toEqual(["LaneDatabase-0.0.1", `LaneDatabase-${__APP_VERSION__}`]);

        await vi.advanceTimersByTimeAsync(30_000);
      } finally {
        vi.useRealTimers();
      }

      expect(await present()).toEqual([`LaneDatabase-${__APP_VERSION__}`]);
    });

    it("does not sweep again once it already has", async () => {
      // A second call long after the first sweep finished, not two in one tick. Dexie's own opens
      // need real timers, so only the wait for the idle deadline is faked.
      await seed("LaneDatabase-0.0.1");
      const { scheduleAbandonedDatabaseSweep } = await launch();

      await reachTheIdleDeadline(scheduleAbandonedDatabaseSweep);
      expect(await present()).toEqual([]);

      await seed("LaneDatabase-0.0.2");
      await reachTheIdleDeadline(scheduleAbandonedDatabaseSweep);

      expect(await present()).toEqual(["LaneDatabase-0.0.2"]);
    });

    it("asks for an idle moment but not an indefinite one", async () => {
      // happy-dom has no `requestIdleCallback`, so the scheduling tests above take the fallback;
      // this covers the branch the shipping webviews take.
      await seed("LaneDatabase-0.0.1");
      const idle = vi.fn();
      vi.stubGlobal("requestIdleCallback", idle);

      const { scheduleAbandonedDatabaseSweep } = await launch();
      scheduleAbandonedDatabaseSweep();

      expect(idle).toHaveBeenCalledWith(expect.any(Function), { timeout: 10_000 });
      expect(await present()).toEqual(["LaneDatabase-0.0.1"]);

      await (idle.mock.calls[0]?.[0] as () => void)();
      await vi.waitFor(async () => expect(await present()).toEqual([]));
    });
  });

  describe("the list of version-named databases", () => {
    it("covers every database this folder still names after the build version", () => {
      // A database added later is swept only if it is added to VERSION_NAMED_DATABASES too, so the
      // prefixes are read off the constructors that build the names, matching an interpolated
      // suffix whatever the constant holding it is called.
      const dir = resolve(process.cwd(), "src/services/db");
      const prefixes = new Set<string>();
      for (const file of readdirSync(dir).filter(name => name.endsWith(".ts"))) {
        const source = readFileSync(join(dir, file), "utf8");
        const constants = new Map(
          [...source.matchAll(/const (\w+) = "([^"]+)";/g)].map(([, name, value]) => [
            name as string,
            value as string,
          ])
        );
        for (const [, viaConstant, literal] of source.matchAll(
          /`(?:\$\{(\w+)\}|(\w+))-\$\{\w+\}`/g
        )) {
          const prefix = literal ?? constants.get(viaConstant as string);
          if (prefix) prefixes.add(prefix);
        }
      }

      expect([...prefixes].sort()).toEqual([...SWEPT_WITHOUT_A_RECORD].sort());
      for (const prefix of prefixes) {
        expect(abandonedDatabaseNames([`${prefix}-0.1.0`], "9.9.9")).toEqual([`${prefix}-0.1.0`]);
      }
    });
  });
});

describe("the contacts stores from before network scoping", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let infoSpy: ReturnType<typeof vi.spyOn>;

  const RETIRED_RECORD_KEY = "unyt_contacts_legacy_import:v1";

  beforeEach(async () => {
    for (const db of opened.splice(0)) db.close();
    for (const { name } of await indexedDB.databases()) {
      if (name) await Dexie.delete(name);
    }
    localStorage.clear();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
    infoSpy.mockRestore();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("deletes the unscoped store whole, once the partitioned one exists", async () => {
    await seed("ContactsDatabase-v1");
    await seed("ContactsDatabase-v2");

    expect(await sweepAbandonedDatabases(CURRENT)).toEqual(["ContactsDatabase-v1"]);
    expect(await present()).toEqual(["ContactsDatabase-v2"]);
  });

  it("deletes nothing on a launch that has not opened the partitioned store", async () => {
    await seed("ContactsDatabase-v1");

    expect(await sweepAbandonedDatabases(CURRENT)).toEqual([]);
    expect(await present()).toEqual(["ContactsDatabase-v1"]);
  });

  it("deletes every version named contacts database, with no record needed", async () => {
    await seed(`ContactsDatabase-${OLD}`);
    await seed("ContactsDatabase-0.99.0");
    await seed("ContactsDatabase-v2");

    expect((await sweepAbandonedDatabases(CURRENT)).sort()).toEqual(
      [`ContactsDatabase-${OLD}`, "ContactsDatabase-0.99.0"].sort()
    );
    expect(await present()).toEqual(["ContactsDatabase-v2"]);
  });

  it("keeps the version named ones too on a launch that has not opened the partitioned store", async () => {
    await seed(`ContactsDatabase-${OLD}`);
    await seed("ContactsDatabase-v1");
    await seed(`LaneDatabase-${OLD}`);

    // Every contacts store from before is destroyed on the same terms: the guarantee has no
    // exception, while a database nothing was ever going to read again still goes.
    expect(await sweepAbandonedDatabases(CURRENT)).toEqual([`LaneDatabase-${OLD}`]);
    expect(await present()).toEqual([`ContactsDatabase-${OLD}`, "ContactsDatabase-v1"]);
  });

  it("never deletes the partitioned store itself", async () => {
    await seedAndHoldOpen("ContactsDatabase-v2");

    expect(await sweepAbandonedDatabases("9999.0.0")).toEqual([]);
    expect(await present()).toEqual(["ContactsDatabase-v2"]);
  });

  it("removes the record that named which contacts databases had been copied", async () => {
    localStorage.setItem(RETIRED_RECORD_KEY, JSON.stringify([`ContactsDatabase-${OLD}`]));
    await seed(`ContactsDatabase-${OLD}`);
    await seed("ContactsDatabase-v2");

    await sweepAbandonedDatabases(CURRENT);

    expect(localStorage.getItem(RETIRED_RECORD_KEY)).toBeNull();
  });

  it("removes that record on a launch with nothing left to delete", async () => {
    // The steady state after an earlier launch swept them: the record's databases are gone, so the
    // record goes too, on the very launch where `abandoned` is empty.
    localStorage.setItem(RETIRED_RECORD_KEY, JSON.stringify([`ContactsDatabase-${OLD}`]));
    await seed("ContactsDatabase-v2");

    expect(await sweepAbandonedDatabases(CURRENT)).toEqual([]);

    expect(localStorage.getItem(RETIRED_RECORD_KEY)).toBeNull();
  });

  it("keeps that record while any database it described is still on disk", async () => {
    localStorage.setItem(RETIRED_RECORD_KEY, JSON.stringify([`ContactsDatabase-${OLD}`]));
    await seed(`ContactsDatabase-${OLD}`);
    await seed("ContactsDatabase-v2");
    const deleteSpy = breakDeletionOf(`ContactsDatabase-${OLD}`, () => {
      const request = {
        onsuccess: null,
        onerror: null,
        onblocked: null,
      } as unknown as IDBOpenDBRequest;
      queueMicrotask(() => request.onerror?.(new Event("error")));
      return request;
    });

    try {
      expect(await sweepAbandonedDatabases(CURRENT)).toEqual([]);
    } finally {
      deleteSpy.mockRestore();
    }

    // A record dropped ahead of its databases would let a build rolled back to before this one
    // import them all over again.
    expect(localStorage.getItem(RETIRED_RECORD_KEY)).not.toBeNull();
  });

  it("sweeps on a webview whose localStorage refuses to be written", async () => {
    await seed("ContactsDatabase-v1");
    await seed("ContactsDatabase-v2");
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      removeItem: () => {
        throw new Error("storage is unavailable");
      },
    });

    try {
      expect(await sweepAbandonedDatabases(CURRENT)).toEqual(["ContactsDatabase-v1"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("leaves everything alone on a webview that cannot list its databases", async () => {
    await seed("ContactsDatabase-v1");
    await seed("ContactsDatabase-v2");
    const present0 = await present();
    vi.stubGlobal("indexedDB", {});

    expect(await sweepAbandonedDatabases(CURRENT)).toEqual([]);

    vi.unstubAllGlobals();
    expect(await present()).toEqual(present0);
  });
});
