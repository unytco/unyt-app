import type { Table } from "dexie";
import { BaseDB } from "./base-db";

/**
 * The email a voucher service request names, kept on this device per value network. Keyed by
 * `valueNetworkOf`, the same partition contacts use, and carried into a migration's successor as
 * contacts are.
 */
interface StoredEmail {
  valueNetwork: string;
  email: string;
}

/** That one value network's email has been carried into another, so the carry runs once. */
interface VoucherCarry {
  valueNetwork: string;
  from: string;
  carriedAt: number;
}

/** Keyed by where the claim went, not by installed network: the claim is sent before any network
 * is installed, and the install can come later through a reconnect, which sends no claim. */
interface JoinEmail {
  service: string;
  happId: string;
  agent: string;
  email: string;
  handedTo?: string;
}

/** Storage generation, never the app version, as for every store that exists only on this device.
 * A schema change bumps `version()`, which keeps every table it still lists; a new name abandons
 * the whole store. */
const DB_NAME = "VoucherDatabase-v1";

class VoucherDatabase extends BaseDB {
  private emails: Table<StoredEmail, string>;
  private carries: Table<VoucherCarry, string>;
  private joins: Table<JoinEmail, [string, string, string]>;

  constructor() {
    super(DB_NAME);
    this.version(2).stores({
      emails: "valueNetwork",
      carries: "valueNetwork",
      joins: "[service+happId+agent]",
    });
    this.emails = this.table("emails");
    this.carries = this.table("carries");
    this.joins = this.table("joins");
  }

  /** The hc-auth claim names no network, so its email goes to the first named network with no
   * join of its own, and to no second one: the claim was made for one network. */
  async takeJoinEmail(service: string, happId: string, agent: string): Promise<string | undefined> {
    return this.rw(this.joins, async () => {
      const own = await this.joins.get([service, happId, agent]);
      if (own) return own.email;
      const unnamed = await this.joins.get([service, "", agent]);
      if (!unnamed || (unnamed.handedTo ?? happId) !== happId) return undefined;
      await this.joins.put({ ...unnamed, handedTo: happId });
      return unnamed.email;
    });
  }

  async recordJoinEmail(
    service: string,
    happId: string,
    agent: string,
    email: string
  ): Promise<void> {
    await this.joins.upsert([service, happId, agent], { email });
  }

  async getEmail(valueNetwork: string): Promise<string | undefined> {
    return (await this.emails.get(valueNetwork))?.email;
  }

  async saveEmail(valueNetwork: string, email: string): Promise<void> {
    await this.emails.put({ valueNetwork, email });
  }

  /** A successor takes its predecessor's email over the join's, as the carry would: the carry
   * runs only once a restore opens the chain, which can time out. */
  async fillEmail(valueNetwork: string, email: string, carriedFrom?: string): Promise<void> {
    await this.rw(this.emails, async () => {
      if (await this.emails.get(valueNetwork)) return;
      const carried = carriedFrom ? (await this.emails.get(carriedFrom))?.email : undefined;
      await this.emails.put({ valueNetwork, email: carried ?? email });
    });
  }

  /**
   * Copies a migrated network's email into its successor, unless the successor already has one, so
   * the carry never overwrites what the user did there first. Recorded once done, in the same
   * transaction, so it runs once.
   */
  async carryForward(from: string, to: string): Promise<"carried" | "already-carried"> {
    return this.rw([this.emails, this.carries], async () => {
      if (await this.carries.get(to)) return "already-carried";
      const email = await this.emails.get(from);
      if (email && !(await this.emails.get(to))) {
        await this.emails.put({ valueNetwork: to, email: email.email });
      }
      await this.carries.put({ valueNetwork: to, from, carriedAt: Date.now() });
      return "carried";
    });
  }
}

export const voucherDB = new VoucherDatabase();
