import { BaseDB } from "./base-db";
import type { ZomeCallHistoryEntry } from "../client/connection-service";

const MAX_COLD_HISTORY = 2000;

class ZomeCallHistoryDB extends BaseDB {
  history: import("dexie").Table<ZomeCallHistoryEntry, string>;

  constructor() {
    // @ts-ignore
    const version = __APP_VERSION__ || "0.0.0";
    const dbName = `ZomeCallHistory-${version}`;
    super(dbName);
    this.version(1).stores({
      history: "id, timestamp, fn_name, success",
    });
    this.history = this.table("history");
  }

  async addEntry(record: ZomeCallHistoryEntry): Promise<void> {
    try {
      await this.rw(this.history, async () => {
        await this.history.put(record);
        const count = await this.history.count();
        if (count > MAX_COLD_HISTORY) {
          const excess = count - MAX_COLD_HISTORY;
          const oldest = await this.history.orderBy("timestamp").limit(excess).primaryKeys();
          await this.history.bulkDelete(oldest);
        }
      });
    } catch (e) {
      console.error("ZomeCallHistoryDB: Error adding entry:", e);
      throw e;
    }
  }

  async getAll(): Promise<ZomeCallHistoryEntry[]> {
    return this.history.orderBy("timestamp").reverse().toArray();
  }

  async getRecent(limit: number): Promise<ZomeCallHistoryEntry[]> {
    return this.history.orderBy("timestamp").reverse().limit(limit).toArray();
  }

  async clearHistory(): Promise<void> {
    await this.history.clear();
  }
}

export const zomeCallHistoryDB = new ZomeCallHistoryDB();
