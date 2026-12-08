// One-time copy of the rows left behind in the version-named databases earlier builds opened. It
// never deletes them. That is abandoned-database-sweep.ts, gated on the record written here.

import Dexie from "dexie";
import { escapeRegExp } from "../../utils/escape-reg-exp";

/**
 * A key belongs to a storage generation: bump it in the same change that bumps its database's `-v1`
 * suffix. A record left pointing at the old generation would tell the sweep those sources are
 * finished with when the new generation has never read them.
 */
export const AGENT_SETTINGS_LEGACY_IMPORT_KEY = "unyt_agent_settings_legacy_import:v1";

export interface LegacySource<T> {
  dbName: string;
  rows: T[];
}

export interface LegacyImportSpec<T> {
  namePrefix: string;
  currentDbName: string;
  tableName: string;
  /** `localStorage` key recording which legacy databases have been copied. */
  flagKey: string;
  /**
   * Copies the rows in, **oldest build first**. Must not replace data this build already holds, and
   * must commit in one transaction: the copy is recorded as done the moment this resolves.
   */
  mergeInTransaction: (sources: LegacySource<T>[]) => Promise<void>;
}

/**
 * Matches `${namePrefix}-<build version>` and nothing else: the version must start with a digit, so
 * a fixed `-v1` name can never match its own legacy pattern.
 */
export function legacyDatabaseNamePattern(namePrefix: string): RegExp {
  return new RegExp(`^${escapeRegExp(namePrefix)}-\\d[0-9A-Za-z.+-]*$`);
}

/**
 * Build order without a semver implementation: numeric where both parts are numbers, and a version
 * that is a prefix of the other sorts last, so `0.101.0` follows its own `0.101.0-dev.3`.
 */
export function compareBuildVersions(a: string, b: string): number {
  const left = a.split(/[.-]/);
  const right = b.split(/[.-]/);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const l = left[i];
    const r = right[i];
    if (l === undefined) return 1;
    if (r === undefined) return -1;
    const ln = Number(l);
    const rn = Number(r);
    const order = Number.isNaN(ln) || Number.isNaN(rn) ? (l < r ? -1 : l > r ? 1 : 0) : ln - rn;
    if (order !== 0) return order;
  }
  return 0;
}

const GATE_TIMEOUT_MS = 10_000;

/**
 * A gate the database's own methods await before touching a row, so the copy has finished, or been
 * given up on, first. It resolves `false` while a retry is still pending: a caller must not write a
 * placeholder row then, because a row already in the database counts as "the user has this here"
 * and would step around that retry for good.
 */
export function createLegacyImportGate<T>(spec: LegacyImportSpec<T>): () => Promise<boolean> {
  let gate: Promise<boolean> | null = null;
  return () => (gate ??= openGate(spec));
}

/**
 * Resolves when the copy finishes or on the deadline, whichever is first: a copy that hangs must
 * not hang the boot, which awaits agent settings. A deadline reached before the copy writes
 * abandons it, recording nothing, so the next launch starts over. Once the callers are released
 * they act, and a copy landing behind them would undo what they just did and then record itself as
 * done.
 */
function openGate<T>(spec: LegacyImportSpec<T>): Promise<boolean> {
  let abandoned = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const copy = importLegacyRows(spec, () => abandoned).catch((e: unknown) => {
    console.error(`Legacy import into ${spec.currentDbName} failed; it will be retried:`, e);
    return false;
  });

  const deadline = new Promise<boolean>(resolve => {
    timer = setTimeout(() => {
      abandoned = true;
      console.error(
        `Legacy import into ${spec.currentDbName} is taking too long; abandoning it for this launch.`
      );
      resolve(false);
    }, GATE_TIMEOUT_MS);
  });

  return Promise.race([copy.finally(() => clearTimeout(timer)), deadline]);
}

/** Whether the copy left nothing for a later launch to bring across. */
async function importLegacyRows<T>(
  spec: LegacyImportSpec<T>,
  isAbandoned: () => boolean
): Promise<boolean> {
  const copied = readCopiedDatabases(spec.flagKey);
  if (!copied) return true;

  const names = await legacyDatabaseNames(spec);
  if (!names) return false;

  const pending = names.filter(name => !copied.includes(name));
  if (pending.length === 0) return true;

  // Every source is read before any is written, so the merge resolves conflicts across all of them
  // at once. An unreadable database is skipped rather than failing the rest, and stays unrecorded
  // so only it is tried again.
  const sources: LegacySource<T>[] = [];
  const read: string[] = [];
  let failed = false;
  for (const dbName of pending) {
    try {
      const rows = await readLegacyTable<T>(dbName, spec.tableName);
      read.push(dbName);
      if (rows.length > 0) sources.push({ dbName, rows });
    } catch (e) {
      failed = true;
      console.error(
        `Legacy database ${dbName} could not be read; its rows stay where they are:`,
        e
      );
    }
  }

  if (isAbandoned()) return false;

  if (sources.length > 0) await spec.mergeInTransaction(sources);
  markCopied(spec.flagKey, [...copied, ...read]);
  return !failed;
}

/** The legacy database names present, oldest build first, or `null` when they cannot be listed. */
async function legacyDatabaseNames<T>(spec: LegacyImportSpec<T>): Promise<string[] | null> {
  // `indexedDB.databases()` is Baseline 2024 and present in every webview the app ships on
  // (WebView2, WKWebView, WebKitGTK, Android WebView). Where it is missing the old names cannot be
  // discovered at all, so nothing is copied and nothing is recorded.
  const factory = globalThis.indexedDB;
  if (typeof factory?.databases !== "function") {
    console.error(
      `${spec.currentDbName}: this webview cannot list its databases, so rows left by older builds cannot be found.`
    );
    return null;
  }

  const pattern = legacyDatabaseNamePattern(spec.namePrefix);
  const names = (await factory.databases())
    .map(info => info.name)
    .filter(
      (name): name is string =>
        typeof name === "string" && name !== spec.currentDbName && pattern.test(name)
    );
  const version = (name: string): string => name.slice(spec.namePrefix.length + 1);
  return names.sort((a, b) => compareBuildVersions(version(a), version(b)));
}

async function readLegacyTable<T>(dbName: string, tableName: string): Promise<T[]> {
  // No `.version()` call, so Dexie opens in dynamic mode and takes the schema that is on disk.
  const db = new Dexie(dbName);
  try {
    await db.open();
    // A database that exists reports its object stores whether or not they hold anything, so none
    // at all means the schema was not read. Reading it as "empty" would record the database as
    // copied, which is the sweep's licence to delete it, rows and all.
    if (db.tables.length === 0) {
      throw new Error(`${dbName} opened but reported no object stores; its schema was not read`);
    }
    if (!db.tables.some(table => table.name === tableName)) return [];
    return (await db.table(tableName).toArray()) as T[];
  } finally {
    db.close();
  }
}

/**
 * The legacy databases already copied, or `null` when `localStorage` cannot be read. Without the
 * record the copy would run on every launch and bring back contacts the user has since deleted, so
 * an unreadable store skips the import entirely.
 *
 * A name lands here once the import has FINISHED with that database, its rows read and its merge
 * committed. Not once every row was copied, since the merge is entitled to keep nothing. It says
 * nothing will ever be taken from that database again, which is what a caller deciding to delete
 * it needs.
 */
export function readCopiedDatabases(key: string): string[] | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(key);
  } catch (e) {
    console.error(`Legacy import record ${key} could not be read; skipping the import:`, e);
    return null;
  }
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((n): n is string => typeof n === "string") : [];
  } catch {
    return [];
  }
}

function markCopied(key: string, names: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify([...new Set(names)]));
  } catch (e) {
    console.error(
      `Legacy import record ${key} could not be written, so the copy will run again on the next launch and may bring back rows deleted in the meantime:`,
      e
    );
  }
}
