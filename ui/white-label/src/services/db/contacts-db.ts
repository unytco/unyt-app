import { BaseDB } from "./base-db";
import {
  currentValueNetwork,
  installedValueNetworks,
  valueNetworksKnown,
} from "../client/current-value-network";
import { isMintedDnaHash } from "../../utils/validation";
import type { Contact, StoredContact } from "../../types/contacts";

export interface ContactsRead {
  valueNetwork: string | undefined;
  contacts: Contact[];
}

export interface ContactRead {
  valueNetwork: string | undefined;
  contact: Contact | undefined;
}

/** What a carry did: three outcomes, of which only the last is worth trying again. */
export type CarryOutcome =
  | "carried"
  | "already-carried"
  /** Malformed, or naming a value network this device does not have. Recorded nowhere, so the next
   * restore of this successor tries again. */
  | "predecessor-unknown";

/**
 * That one value network's contacts have been carried into another. It rides the copy's own
 * transaction, so a carry that threw leaves no claim to have happened, and it lives beside the rows
 * it describes rather than in `localStorage`, so it cannot outlive them.
 */
interface ContactsCarry {
  valueNetwork: string;
  from: string;
  carriedAt: number;
}

/**
 * Storage generation, never the app version, which put the user's contacts out of reach on every
 * release: they exist nowhere but this device, with no conductor to refetch them from. `v2` is the
 * generation that partitions contacts by value network; `v1` held them unscoped and is read by
 * nothing.
 */
const DB_NAME = "ContactsDatabase-v2";

/**
 * A write attempted with no value network open. Thrown rather than returned, because a contact with
 * no `valueNetwork` cannot exist and a caller that ignored a `false` would tell the user it saved.
 * The booleans below answer the domain question instead: whether the row was written.
 */
export class NoValueNetworkError extends Error {
  constructor(action: string) {
    super(`No value network is open, so a contact cannot be ${action}.`);
    this.name = "NoValueNetworkError";
  }
}

class ContactsDatabase extends BaseDB {
  // Private so no caller can reach across partitions: every method below scopes itself.
  private contacts: import("dexie").Table<StoredContact, [string, string]>;
  private carries: import("dexie").Table<ContactsCarry, string>;

  constructor() {
    super(DB_NAME);
    this.version(1).stores({
      contacts: "[valueNetwork+pubkey], valueNetwork, name, updatedAt",
      carries: "valueNetwork",
    });
    this.contacts = this.table("contacts");
    this.carries = this.table("carries");
  }

  /**
   * The rows and the partition they came from, resolved once. A caller that holds contacts past
   * the read needs both from the same resolution: a network resolved separately can have moved,
   * and moved back, while this one was in flight.
   */
  async readContacts(): Promise<ContactsRead> {
    const valueNetwork = await currentValueNetwork();
    if (!valueNetwork) return { valueNetwork, contacts: [] };
    return {
      valueNetwork,
      contacts: await this.contacts.where("valueNetwork").equals(valueNetwork).sortBy("name"),
    };
  }

  async getContacts(): Promise<Contact[]> {
    return (await this.readContacts()).contacts;
  }

  /**
   * The row and the partition it came from, resolved once, for the same reason `readContacts`
   * answers in pairs. A caller holding a row past the read is holding half of a key: the other
   * half is which network it came from, and resolving that separately can name a different one.
   */
  async readContact(pubkey: string): Promise<ContactRead> {
    const valueNetwork = await currentValueNetwork();
    if (!valueNetwork) return { valueNetwork, contact: undefined };
    return { valueNetwork, contact: await this.contacts.get([valueNetwork, pubkey]) };
  }

  async getContact(pubkey: string): Promise<Contact | undefined> {
    return (await this.readContact(pubkey)).contact;
  }

  async addContact(contact: Contact): Promise<boolean> {
    const valueNetwork = await currentValueNetwork();
    if (!valueNetwork) throw new NoValueNetworkError("added");
    return this.rw(this.contacts, async () => {
      const existing = await this.contacts.get([valueNetwork, contact.pubkey]);
      if (existing) {
        console.warn(`Contact with pubkey ${contact.pubkey} already exists.`);
        return false;
      }
      contact.createdAt = Date.now();
      contact.updatedAt = Date.now();
      await this.contacts.add({ ...contact, valueNetwork });
      return true;
    });
  }

  async updateContact(contact: Contact): Promise<boolean> {
    const valueNetwork = await currentValueNetwork();
    if (!valueNetwork) throw new NoValueNetworkError("updated");
    return this.rw(this.contacts, async () => {
      const existing = await this.contacts.get([valueNetwork, contact.pubkey]);
      if (!existing) {
        console.warn(`Contact with pubkey ${contact.pubkey} not found.`);
        return false;
      }
      // Merged over the stored row rather than `put` verbatim: `put` replaces the whole record,
      // so a caller that rebuilt the contact without `createdAt` would wipe it.
      const merged: StoredContact = {
        ...existing,
        ...contact,
        valueNetwork,
        updatedAt: Date.now(),
      };
      await this.contacts.put(merged);
      return true;
    });
  }

  // Void, not a boolean: Dexie's delete resolves whether or not the key was there, so any
  // answer it could return would be a constant dressed as a result.
  async deleteContact(pubkey: string): Promise<void> {
    const valueNetwork = await currentValueNetwork();
    if (!valueNetwork) throw new NoValueNetworkError("deleted");
    await this.contacts.delete([valueNetwork, pubkey]);
  }

  async clearContacts(): Promise<void> {
    const valueNetwork = await currentValueNetwork();
    if (!valueNetwork) throw new NoValueNetworkError("cleared");
    await this.contacts.where("valueNetwork").equals(valueNetwork).delete();
  }

  /**
   * Copies a migrated value network's contacts into the successor it closed toward, naming both
   * partitions rather than the one that is open: the carry runs while the app is settling into the
   * successor. A contact the successor already holds under the same address is left alone, so a
   * carry never overwrites what the user did on the new network first.
   *
   * Only a completed carry is recorded, and the record is what stops it running again, so it has to
   * be worth being permanent. A predecessor this device does not have is not a predecessor with no
   * contacts: both copy zero rows, and only the first is worth trying again.
   */
  async carryForward(from: string, to: string): Promise<CarryOutcome> {
    if (!isMintedDnaHash(from)) {
      console.error(`[contacts] the predecessor named is not a DNA hash this app mints: ${from}`);
      return "predecessor-unknown";
    }
    // Refused rather than awaited, unlike every other operation here. The wait has no deadline, and
    // the caller is the restore drive, whose own recovery runs on the line after this one: waiting
    // here would hold the migration open on the very refresh that would end the wait.
    if (!valueNetworksKnown()) {
      console.error(`[contacts] the device has not answered which networks it has: ${from}`);
      return "predecessor-unknown";
    }
    if (!(await installedValueNetworks()).has(from)) {
      console.error(`[contacts] the predecessor named is not installed on this device: ${from}`);
      return "predecessor-unknown";
    }

    const copied = await this.rw([this.contacts, this.carries], async () => {
      if (await this.carries.get(to)) return null;
      const predecessor = await this.contacts.where("valueNetwork").equals(from).toArray();
      let rows = 0;
      for (const contact of predecessor) {
        if (await this.contacts.get([to, contact.pubkey])) continue;
        await this.contacts.add({ ...contact, valueNetwork: to });
        rows++;
      }
      await this.carries.put({ valueNetwork: to, from, carriedAt: Date.now() });
      return rows;
    });

    if (copied === null) {
      console.info(`[contacts] ${to} has already been carried into; nothing copied.`);
      return "already-carried";
    }
    console.info(`[contacts] carried ${copied} contact(s) from ${from} into ${to}.`);
    return "carried";
  }
}

export const contactsDB = new ContactsDatabase();
