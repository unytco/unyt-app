// The ordering guarantee the deletion of the unscoped store rests on: `ContactsDatabase-v2` appears
// in the database listing only once the app has actually stored a contact in it, so its presence is
// proof that the partitioned store was built. Against a REAL Dexie and a real IndexedDB, because
// the question is what Dexie does on disk.

import "fake-indexeddb/auto";
import { describe, it, expect, vi, beforeEach } from "vitest";
import Dexie from "dexie";

const { openNetwork } = vi.hoisted(() => ({
  openNetwork: { value: undefined as string | undefined },
}));

vi.mock("../../client/current-value-network", () => ({
  currentValueNetwork: async () => openNetwork.value,
  valueNetworkNow: () => openNetwork.value,
  valueNetworksKnown: () => true,
  installedValueNetworks: async () => new Set([openNetwork.value].filter(Boolean)),
  currentNetwork: () => undefined,
}));

const listed = async (): Promise<string[]> =>
  (await indexedDB.databases()).map(d => d.name).filter((n): n is string => typeof n === "string");

describe("the partitioned store exists only once the app has used it", () => {
  beforeEach(async () => {
    for (const { name } of await indexedDB.databases()) {
      if (name) await Dexie.delete(name);
    }
    vi.resetModules();
    openNetwork.value = undefined;
  });

  it("is absent after a launch that never opened a value network", async () => {
    const { contactsDB } = await import("../contacts-db");

    expect(await contactsDB.getContacts()).toEqual([]);
    expect(await contactsDB.getContact("uhCAk-alice")).toBeUndefined();
    await expect(contactsDB.addContact({ pubkey: "uhCAk-alice", name: "Alice" })).rejects.toThrow();
    await expect(contactsDB.clearContacts()).rejects.toThrow();

    expect(await listed()).not.toContain("ContactsDatabase-v2");
    contactsDB.close();
  });

  it("is present once a value network is open and the store is read", async () => {
    const { contactsDB } = await import("../contacts-db");
    openNetwork.value = "uhC0k-alliance-alpha";

    await contactsDB.getContacts();

    expect(await listed()).toContain("ContactsDatabase-v2");
    contactsDB.close();
  });
});
