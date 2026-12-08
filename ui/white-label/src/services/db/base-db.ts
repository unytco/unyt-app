import Dexie, { Table } from "dexie";

/**
 * Shared base class for all IndexedDB stores.
 * Provides a convenience wrapper around Dexie's transaction API.
 */
export abstract class BaseDB extends Dexie {
  /** Run `fn` inside a read-write Dexie transaction on `tables`. */
  protected rw<T>(tables: Table | Table[], fn: () => Promise<T>): Promise<T> {
    return this.transaction("rw", Array.isArray(tables) ? tables : [tables], fn);
  }
}
