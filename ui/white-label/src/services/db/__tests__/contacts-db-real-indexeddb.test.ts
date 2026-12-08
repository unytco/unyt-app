// The contacts store against a REAL Dexie and a real IndexedDB, with no `dexie` mock in this file.
// The in-memory fake commits as it goes and filters linearly whatever schema is declared, so it can
// answer neither of the questions here: whether a carry that fails part way leaves anything behind,
// and whether the declared indexes are the ones the queries need.

import "fake-indexeddb/auto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import Dexie from "dexie";
import { encodeHashToBase64 } from "@holochain/client";
import type { Contact } from "../../../types/contacts";

const { openNetwork, installed } = vi.hoisted(() => ({
  openNetwork: { value: undefined as string | undefined },
  installed: { value: new Set<string>() },
}));

vi.mock("../../client/current-value-network", () => ({
  currentValueNetwork: async () => openNetwork.value,
  valueNetworkNow: () => openNetwork.value,
  valueNetworksKnown: () => true,
  installedValueNetworks: async () => installed.value,
  currentNetwork: () => undefined,
}));

/** Real DNA hashes, because the carry refuses any predecessor key the app could not have minted. */
const dnaHash = (fill: number) =>
  encodeHashToBase64(new Uint8Array([0x84, 0x2d, 0x24, ...Array(36).fill(fill)]));
const PREDECESSOR = dnaHash(1);
const SUCCESSOR = dnaHash(2);

const opened: { close: () => void }[] = [];

async function launch() {
  vi.resetModules();
  const { contactsDB } = await import("../contacts-db");
  opened.push(contactsDB);
  return contactsDB;
}

/** Runs `fn` with `network` open, then restores whatever was open before. */
async function inNetwork<T>(network: string, fn: () => Promise<T>): Promise<T> {
  const held = openNetwork.value;
  openNetwork.value = network;
  try {
    return await fn();
  } finally {
    openNetwork.value = held;
  }
}

describe("the contacts store against a real IndexedDB", () => {
  beforeEach(async () => {
    for (const db of opened.splice(0)) db.close();
    for (const { name } of await indexedDB.databases()) {
      if (name) await Dexie.delete(name);
    }
    vi.resetModules();
    openNetwork.value = PREDECESSOR;
    installed.value = new Set([PREDECESSOR, SUCCESSOR]);
  });

  afterEach(() => {
    for (const db of opened.splice(0)) db.close();
  });

  it("every scoped query runs against the declared indexes", async () => {
    const contactsDB = await launch();

    await contactsDB.addContact({ pubkey: "uhCAk-alice", name: "Alice" });
    await contactsDB.addContact({ pubkey: "uhCAk-bob", name: "Bob", chain: "solana" });

    expect((await contactsDB.getContacts()).map(c => c.name)).toEqual(["Alice", "Bob"]);
    expect((await contactsDB.getContact("uhCAk-bob"))!.chain).toBe("solana");
    expect(await contactsDB.updateContact({ pubkey: "uhCAk-bob", name: "Bobby" })).toBe(true);
    await contactsDB.deleteContact("uhCAk-alice");
    expect(await contactsDB.getContact("uhCAk-alice")).toBeUndefined();
    await contactsDB.clearContacts();
    expect(await contactsDB.getContacts()).toEqual([]);
  });

  it("carries a predecessor's partition across in one transaction", async () => {
    const contactsDB = await launch();
    await contactsDB.addContact({ pubkey: "uhCAk-alice", name: "Alice" });
    await contactsDB.addContact({ pubkey: "uhCAk-bob", name: "Bob" });

    expect(await contactsDB.carryForward(PREDECESSOR, SUCCESSOR)).toBe("carried");

    const carried = await inNetwork(SUCCESSOR, () => contactsDB.getContacts());
    expect(carried.map(c => c.name)).toEqual(["Alice", "Bob"]);
    expect(await contactsDB.carryForward(PREDECESSOR, SUCCESSOR)).toBe("already-carried");
  });

  it("a carry that fails part way copies nothing, and the next one carries the lot", async () => {
    const contactsDB = await launch();
    await contactsDB.addContact({ pubkey: "uhCAk-alice", name: "Alice" });
    await contactsDB.addContact({ pubkey: "uhCAk-bob", name: "Bob" });

    const table = (contactsDB as unknown as { contacts: Dexie.Table<Contact, [string, string]> })
      .contacts;
    const add = table.add.bind(table);
    let writes = 0;
    const failing = vi.spyOn(table, "add").mockImplementation(((row: Contact) => {
      if (++writes === 2) return Dexie.Promise.reject(new Error("the disk went away mid-carry"));
      return add(row);
    }) as typeof table.add);

    await expect(contactsDB.carryForward(PREDECESSOR, SUCCESSOR)).rejects.toThrow(
      "the disk went away mid-carry"
    );

    // Rolled back whole: no half-carried partition, and no record claiming it was done.
    failing.mockRestore();
    expect(await inNetwork(SUCCESSOR, () => contactsDB.getContacts())).toEqual([]);

    expect(await contactsDB.carryForward(PREDECESSOR, SUCCESSOR)).toBe("carried");
    expect((await inNetwork(SUCCESSOR, () => contactsDB.getContacts())).map(c => c.name)).toEqual([
      "Alice",
      "Bob",
    ]);
  });
});
