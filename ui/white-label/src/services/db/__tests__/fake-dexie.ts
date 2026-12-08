// An in-memory stand-in for Dexie, shared by every database test: happy-dom has no IndexedDB.
// Databases are addressed by name, so one can be opened in dynamic mode the way the legacy import
// opens an older build's.
//
// It does NOT model transaction rollback: the fake commits as it goes.

type Row = Record<string, any>;

const byKey = (a: unknown, b: unknown): number =>
  (a as any) < (b as any) ? -1 : (a as any) > (b as any) ? 1 : 0;

/** A compound key is held under its JSON form, which sorts by its parts in order, as IndexedDB does. */
const mapKey = (key: unknown): unknown => (Array.isArray(key) ? JSON.stringify(key) : key);

/** A collection over rows already selected, supporting what the databases here actually call. */
class FakeCollection {
  constructor(
    private readonly selected: Row[],
    private readonly remove: (row: Row) => void
  ) {}

  async toArray(): Promise<Row[]> {
    return this.selected.map(row => structuredClone(row));
  }

  async sortBy(field: string): Promise<Row[]> {
    return (await this.toArray()).sort((a, b) => byKey(a[field], b[field]));
  }

  async count(): Promise<number> {
    return this.selected.length;
  }

  async first(): Promise<Row | undefined> {
    const [first] = this.selected;
    return first === undefined ? undefined : structuredClone(first);
  }

  async delete(): Promise<number> {
    for (const row of this.selected) this.remove(row);
    return this.selected.length;
  }
}

export class FakeTable {
  rows = new Map<any, Row>();
  nextId = 1;

  readonly keyPaths: string[];
  readonly autoIncrement: boolean;

  constructor(spec: string) {
    const primary = spec.split(",")[0]!.trim();
    this.autoIncrement = primary.startsWith("++");
    const named = this.autoIncrement ? primary.slice(2) : primary;
    this.keyPaths = named.startsWith("[")
      ? named
          .slice(1, -1)
          .split("+")
          .map(part => part.trim())
      : [named];
  }

  /** The single key path, for the tables that have one. */
  get keyPath(): string {
    return this.keyPaths[0]!;
  }

  private get compound(): boolean {
    return this.keyPaths.length > 1;
  }

  private keyOf(row: Row): unknown {
    return this.compound ? this.keyPaths.map(path => row[path]) : row[this.keyPath];
  }

  _reset(): void {
    this.rows.clear();
    this.nextId = 1;
  }

  private keys(): unknown[] {
    return [...this.rows.keys()].sort(byKey);
  }

  async get(key: unknown): Promise<Row | undefined> {
    const row = this.rows.get(mapKey(key));
    return row === undefined ? undefined : structuredClone(row);
  }

  async add(obj: Row): Promise<unknown> {
    const key = this.autoIncrement ? (this.keyOf(obj) ?? this.nextId) : this.keyOf(obj);
    if (this.rows.has(mapKey(key))) {
      throw new Error(`ConstraintError: Key already exists in the object store: ${String(key)}`);
    }
    if (this.autoIncrement) {
      this.nextId = Math.max(this.nextId, Number(key) + 1);
      obj[this.keyPath] = key; // Dexie writes the generated key back onto the source object.
    }
    const stored = structuredClone(obj);
    if (!this.compound) stored[this.keyPath] = key;
    this.rows.set(mapKey(key), stored);
    return key;
  }

  async put(obj: Row): Promise<unknown> {
    const key = this.keyOf(obj);
    this.rows.set(mapKey(key), structuredClone(obj));
    return key;
  }

  async update(key: unknown, changes: Row): Promise<number> {
    const existing = this.rows.get(mapKey(key));
    if (!existing) return 0;
    const updated = { ...existing, ...structuredClone(changes) };
    if (!this.compound) updated[this.keyPath] = key;
    this.rows.set(mapKey(key), updated);
    return 1;
  }

  async delete(key: unknown): Promise<void> {
    this.rows.delete(mapKey(key));
  }

  async clear(): Promise<void> {
    this.rows.clear();
  }

  async toArray(): Promise<Row[]> {
    return this.keys().map(key => structuredClone(this.rows.get(key)!));
  }

  private ordered(): Row[] {
    return this.keys().map(key => this.rows.get(key)!);
  }

  orderBy(field: string) {
    return {
      toArray: async (): Promise<Row[]> =>
        (await this.toArray()).sort((a, b) => byKey(a[field], b[field])),
    };
  }

  private readonly removeRow = (row: Row): void => {
    this.rows.delete(mapKey(this.keyOf(row)));
  };

  where(index: string) {
    return {
      equals: (value: unknown) =>
        new FakeCollection(
          this.ordered().filter(row => row[index] === value),
          this.removeRow
        ),
    };
  }

  toCollection(): FakeCollection {
    return new FakeCollection(this.ordered(), this.removeRow);
  }
}

/**
 * The disk the fake databases live on. Held on `globalThis` so it outlives `vi.resetModules()`, the
 * way a real disk outlives the relaunch a test simulates with one.
 */
const stores: Map<string, Map<string, FakeTable>> = ((globalThis as any).__fakeDexieStores ??=
  new Map());

function tablesFor(dbName: string): Map<string, FakeTable> {
  let tables = stores.get(dbName);
  if (!tables) {
    tables = new Map();
    stores.set(dbName, tables);
  }
  return tables;
}

/**
 * How many transactions are in flight. Real Dexie commits a transaction early once it awaits a
 * promise that settles outside its own chain; the fake cannot reproduce that, so it refuses the
 * operations instead.
 */
let depth = 0;

function assertOutsideTransaction(what: string): void {
  if (depth > 0) {
    throw new Error(
      `${what} inside a transaction: real Dexie would commit it early. Await the import gate first.`
    );
  }
}

export class FakeDexie {
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  version(_n: number) {
    return {
      // Declaring a schema keeps the rows already there, as opening a real database does.
      stores: (schema: Record<string, string>) => {
        const tables = tablesFor(this.name);
        for (const [tableName, spec] of Object.entries(schema)) {
          if (!tables.has(tableName)) tables.set(tableName, new FakeTable(spec));
        }
      },
    };
  }

  /** Dynamic mode: succeeds only for a database that already exists. */
  async open(): Promise<this> {
    assertOutsideTransaction(`opening ${this.name}`);
    if (!stores.has(this.name)) throw new Error(`NoSuchDatabaseError: ${this.name}`);
    return this;
  }

  close(): void {}

  get tables(): { name: string }[] {
    return [...tablesFor(this.name).keys()].map(name => ({ name }));
  }

  table(name: string): FakeTable {
    const table = tablesFor(this.name).get(name);
    if (!table) throw new Error(`Unknown table ${name} in ${this.name}`);
    return table;
  }

  async transaction(_mode: string, _table: unknown, fn: () => Promise<unknown>): Promise<unknown> {
    depth++;
    try {
      return await fn();
    } finally {
      depth--;
    }
  }
}

/** What `vi.mock("dexie", ...)` should return. */
export const fakeDexieModule = () => ({
  default: FakeDexie,
  Dexie: FakeDexie,
  Table: class {},
});

export async function seedDatabase(
  name: string,
  schema: Record<string, string>,
  rows: Record<string, Row[]>
): Promise<void> {
  const db = new FakeDexie(name);
  db.version(1).stores(schema);
  for (const [tableName, tableRows] of Object.entries(rows)) {
    for (const row of tableRows) await db.table(tableName).add(row);
  }
}

/** The rows a database holds, in primary-key order. */
export async function readDatabase(name: string, tableName: string): Promise<Row[]> {
  return new FakeDexie(name).table(tableName).toArray();
}

/** The stored table, for a test that needs one of its operations to fail. */
export function tableOf(name: string, tableName: string): FakeTable {
  return new FakeDexie(name).table(tableName);
}

export function resetDatabases(): void {
  stores.clear();
}

/** Removes one database, so opening it by name fails the way a vanished one would. */
export function deleteDatabase(name: string): void {
  stores.delete(name);
}

/**
 * Lists the databases that exist, plus any `phantom` names that are listed but cannot be opened.
 * Counts its calls, so a test can prove the import runs once however many callers race.
 */
export function installDatabaseListing(phantom: string[] = []): { calls: number } {
  const listing = { calls: 0 };
  (globalThis as any).indexedDB = {
    databases: async () => {
      assertOutsideTransaction("listing databases");
      listing.calls++;
      return [...stores.keys(), ...phantom].map(name => ({ name, version: 1 }));
    },
  };
  return listing;
}

/** Delays the listing, so a test can let the import gate's deadline pass mid-copy. */
export function installSlowDatabaseListing(delayMs: number): void {
  (globalThis as any).indexedDB = {
    databases: () =>
      new Promise(resolve =>
        setTimeout(() => resolve([...stores.keys()].map(name => ({ name, version: 1 }))), delayMs)
      ),
  };
}

/** Takes `indexedDB` away entirely: the webview that cannot enumerate its databases. */
export function removeDatabaseListing(): void {
  delete (globalThis as any).indexedDB;
}
