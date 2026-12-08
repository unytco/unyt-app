// Deletes the IndexedDB databases no build reads any more: those named after a build version, of
// which every release orphans a set, and those a later storage generation has replaced.

import {
  legacyDatabaseNamePattern,
  compareBuildVersions,
  readCopiedDatabases,
  AGENT_SETTINGS_LEGACY_IMPORT_KEY,
} from "./legacy-import";

/**
 * The generation that replaced every contacts store before it. Nothing that held contacts is
 * deleted unless it is present: a database exists only once the app has created it, so its presence
 * in the listing is the proof that what replaced it was built. A launch that never opened it
 * destroys none of them.
 */
const CONTACTS_SUCCESSOR = "ContactsDatabase-v2";

/**
 * Where `importRecordKey` is set, only a database the record names may be deleted: the copy into
 * the fixed-name successor fires on first access, which may be long after this runs, and can
 * abandon itself on a deadline having recorded nothing. An unrecorded database may still hold the
 * only copy of rows that exist nowhere else.
 */
interface VersionNamedDatabase {
  prefix: string;
  importRecordKey?: string;
  /** Deleted only where this database is present, the same guarantee `SupersededDatabase` gives. */
  requires?: string;
}

/**
 * Every database the UI has ever named after the build version. Contacts and agent settings have
 * since moved to fixed-name generations, but what their older builds left behind is still on disk.
 */
const VERSION_NAMED_DATABASES: readonly VersionNamedDatabase[] = [
  // Contacts have no import record: nothing feeds them, so nothing is waiting to be taken out of
  // an older build's database before it goes. They are still gated on the partitioned store, so
  // that every contacts database from before it is destroyed on the same terms.
  { prefix: "ContactsDatabase", requires: CONTACTS_SUCCESSOR },
  { prefix: "AgentSettingsDatabase", importRecordKey: AGENT_SETTINGS_LEGACY_IMPORT_KEY },
  { prefix: "AgreementDatabase" },
  { prefix: "RecentAgreementsDatabase" },
  { prefix: "LaneDatabase" },
  { prefix: "ZomeCallHistory" },
  { prefix: "WatchedTransactionsDB" },
  { prefix: "ExCodeDatabase" },
  { prefix: "TransferInRequests" },
];

/** A fixed-name store a later generation has replaced, deleted whole once that one is present. */
interface SupersededDatabase {
  name: string;
  requires: string;
}

const SUPERSEDED_DATABASES: readonly SupersededDatabase[] = [
  { name: "ContactsDatabase-v1", requires: CONTACTS_SUCCESSOR },
];

/**
 * A record of which databases had been copied, kept by a build that no longer imports from them.
 * `prefix` is what it described, so it can be dropped only once all of those are gone.
 */
const RETIRED_RECORDS: readonly { key: string; prefix: string }[] = [
  { key: "unyt_contacts_legacy_import:v1", prefix: "ContactsDatabase" },
];

const DELETE_TIMEOUT_MS = 5_000;

const DELETE_BATCH_SIZE = 6;

const IDLE_TIMEOUT_MS = 10_000;

/**
 * The version this build's own databases are named for, applying the same `|| "0.0.0"` fallback
 * they do: read any other way, the sweep would disagree with the names on disk about which are
 * live. Empty when the build define is missing altogether.
 */
function runningVersion(): string {
  return typeof __APP_VERSION__ === "string" ? __APP_VERSION__ || "0.0.0" : "";
}

/**
 * Which of `present` belong to a build that is finished with, meaning strictly OLDER than
 * `currentVersion`. A NEWER build's databases are left alone as well: a user who has downgraded may
 * go back up, and having run that build they can have left only the single set behind.
 */
export function abandonedDatabaseNames(
  present: readonly string[],
  currentVersion: string
): string[] {
  // Without a version there is nothing to tell a live database from a dead one, and what the
  // comparator makes of an empty string is not something to stake that on. Refused here rather
  // than at the caller, because this is what decides what gets destroyed.
  if (!currentVersion) {
    console.error("The running version is unknown, so no database can be told from a live one.");
    return [];
  }

  const abandoned: string[] = [];

  for (const { name, requires } of SUPERSEDED_DATABASES) {
    if (present.includes(name) && present.includes(requires)) abandoned.push(name);
  }

  for (const { prefix, importRecordKey, requires } of VERSION_NAMED_DATABASES) {
    if (requires !== undefined && !present.includes(requires)) continue;

    let copied: string[] | undefined;
    if (importRecordKey !== undefined) {
      const record = readCopiedDatabases(importRecordKey);
      if (!record) {
        console.error(
          `${prefix}: its legacy-import record could not be read, so its older databases are left in place.`
        );
        continue;
      }
      copied = record;
    }

    const pattern = legacyDatabaseNamePattern(prefix);
    for (const name of present) {
      if (!pattern.test(name)) continue;
      if (compareBuildVersions(name.slice(prefix.length + 1), currentVersion) >= 0) continue;
      if (copied !== undefined && !copied.includes(name)) continue;
      abandoned.push(name);
    }
  }

  return abandoned;
}

export async function sweepAbandonedDatabases(currentVersion: string): Promise<string[]> {
  const factory = globalThis.indexedDB;
  if (typeof factory?.databases !== "function") {
    console.info(
      "This webview cannot list its databases, so the ones left by earlier builds cannot be found."
    );
    return [];
  }

  let present: string[];
  try {
    present = (await factory.databases())
      .map(info => info.name)
      .filter((name): name is string => typeof name === "string");
  } catch (e) {
    console.error("The databases left by earlier builds could not be listed:", e);
    return [];
  }

  const abandoned = abandonedDatabaseNames(present, currentVersion);
  if (abandoned.length === 0) {
    forgetRetiredRecords(present, []);
    return [];
  }

  // In batches: each deletion carries its own deadline, so starting all of them in one tick would
  // race every deadline against one shared burst of disk work and time them all out.
  const deleted: string[] = [];
  for (let i = 0; i < abandoned.length; i += DELETE_BATCH_SIZE) {
    const batch = abandoned.slice(i, i + DELETE_BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async name => ((await deleteDatabase(name)) ? name : null))
    );
    deleted.push(...results.filter((name): name is string => name !== null));
  }

  if (deleted.length > 0) {
    console.info(
      `Deleted ${deleted.length} database(s) left behind by earlier builds: ${deleted.join(", ")}`
    );
  }

  forgetRetiredRecords(present, deleted);
  return deleted;
}

/**
 * Drops the records that described the databases just deleted, but only once every database each
 * one describes is gone. A record removed while its databases survive would let a build rolled back
 * to before this one copy them all over again, which is the resurrection this change exists to end.
 */
function forgetRetiredRecords(present: readonly string[], deleted: readonly string[]): void {
  for (const { key, prefix } of RETIRED_RECORDS) {
    const pattern = legacyDatabaseNamePattern(prefix);
    const survivors = present.filter(name => pattern.test(name) && !deleted.includes(name));
    if (survivors.length > 0) continue;
    try {
      localStorage.removeItem(key);
    } catch (e) {
      console.info(`The retired record ${key} could not be removed; a later sweep retries it:`, e);
    }
  }
}

function deleteDatabase(name: string): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    let timer: ReturnType<typeof setTimeout>;
    let givenUpOn = false;
    const settle = (deleted: boolean): void => {
      clearTimeout(timer);
      resolve(deleted);
    };

    // A deletion blocked by another open connection does not fail: it fires `onblocked` and stays
    // pending for as long as that connection lives, so it gets a deadline rather than being
    // awaited. Nothing cancels the request, so it can still land afterwards, and is logged when it
    // does, because a database that goes without ever being named is the one thing barred here.
    timer = setTimeout(() => {
      givenUpOn = true;
      console.info(
        `${name} has not been deleted within ${DELETE_TIMEOUT_MS}ms; something still holds it ` +
          `open. The request stays live and may yet complete; if it does not, a later launch ` +
          `sweeps it again.`
      );
      resolve(false);
    }, DELETE_TIMEOUT_MS);

    let request: IDBOpenDBRequest;
    try {
      request = globalThis.indexedDB.deleteDatabase(name);
    } catch (e) {
      console.error(`${name} could not be deleted:`, e);
      settle(false);
      return;
    }
    request.onblocked = () =>
      console.info(`${name} is held open by another connection; its deletion is queued behind it.`);
    request.onsuccess = () => {
      if (givenUpOn)
        console.info(`${name} was deleted, after the sweep had stopped waiting on it.`);
      settle(true);
    };
    request.onerror = () => {
      console.error(`${name} could not be deleted:`, request.error);
      settle(false);
    };
  });
}

let scheduled = false;

/**
 * Runs the sweep once per launch, off the critical path: an idle moment, with a deadline so a busy
 * app cannot defer it forever.
 */
export function scheduleAbandonedDatabaseSweep(): void {
  if (scheduled) return;
  scheduled = true;

  const run = (): void => {
    void sweepAbandonedDatabases(runningVersion()).catch((e: unknown) => {
      console.error("The sweep of databases left by earlier builds failed:", e);
    });
  };

  // `requestIdleCallback` is absent from older WebKit, a webview the app ships on.
  if (typeof globalThis.requestIdleCallback === "function") {
    globalThis.requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
  } else {
    setTimeout(run, IDLE_TIMEOUT_MS);
  }
}
