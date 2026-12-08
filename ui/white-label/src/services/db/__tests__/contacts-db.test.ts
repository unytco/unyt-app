import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Contact, StoredContact } from "../../../types/contacts";

/**
 * The real contacts-db.ts code, running against the shared in-memory Dexie fake.
 *
 * Chain (bridged) filtering is not in this database, so it is not tested here. It lives in
 * components/dropdowns/select-contact.ts.
 */
vi.mock("dexie", async () => (await import("./fake-dexie")).fakeDexieModule());

const { openNetwork, installed, known, switchOnResolve } = vi.hoisted(() => ({
  openNetwork: { value: undefined as string | undefined },
  installed: { value: new Set<string>() },
  known: { value: true },
  /** A switch landing the instant a read has resolved which partition to query, once. */
  switchOnResolve: { to: undefined as string | undefined },
}));

vi.mock("../../client/current-value-network", () => ({
  currentValueNetwork: async () => {
    const resolved = openNetwork.value;
    if (switchOnResolve.to !== undefined) {
      openNetwork.value = switchOnResolve.to;
      switchOnResolve.to = undefined;
    }
    return resolved;
  },
  valueNetworkNow: () => openNetwork.value,
  valueNetworksKnown: () => known.value,
  installedValueNetworks: async () => installed.value,
  currentNetwork: () => undefined,
}));

import { encodeHashToBase64 } from "@holochain/client";
import { contactsDB, NoValueNetworkError } from "../contacts-db";

const T0 = new Date("2026-06-10T12:00:00Z").getTime();

/** Real DNA hashes, because the carry refuses any predecessor key the app could not have minted. */
const dnaHash = (fill: number) =>
  encodeHashToBase64(new Uint8Array([0x84, 0x2d, 0x24, ...Array(36).fill(fill)]));
const ALPHA = dnaHash(1);
const BETA = dnaHash(2);

function makeContact(overrides: Partial<Contact> = {}): Contact {
  return {
    pubkey: "uhCAk-alice",
    name: "Alice",
    ...overrides,
  };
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

describe("contacts-db", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    switchOnResolve.to = undefined;
    installed.value = new Set([ALPHA, BETA]);
    for (const network of [ALPHA, BETA]) {
      await inNetwork(network, () => contactsDB.clearContacts());
    }
    openNetwork.value = ALPHA;
  });

  afterEach(() => {
    warnSpy.mockRestore();
    vi.useRealTimers();
  });

  it("is a storage generation of its own, never the build version", () => {
    expect(__APP_VERSION__).toBeTruthy();
    expect(contactsDB.name).toBe("ContactsDatabase-v2");
    expect(contactsDB.name).not.toContain(__APP_VERSION__);
  });

  describe("addContact", () => {
    it("stores the contact and stamps createdAt/updatedAt with the current time", async () => {
      const contact = makeContact();

      const added = await contactsDB.addContact(contact);

      expect(added).toBe(true);
      const stored = await contactsDB.getContact("uhCAk-alice");
      expect(stored).toBeDefined();
      expect(stored!.name).toBe("Alice");
      expect(stored!.createdAt).toBe(T0);
      expect(stored!.updatedAt).toBe(T0);
      // Real behavior: the caller's object is mutated with the timestamps too.
      expect(contact.createdAt).toBe(T0);
      expect(contact.updatedAt).toBe(T0);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it("files the contact under the value network that is open", async () => {
      await contactsDB.addContact(makeContact());

      const stored = (await contactsDB.getContacts())[0] as StoredContact | undefined;
      expect(stored!.valueNetwork).toBe(ALPHA);
    });

    it("rejects a duplicate pubkey: returns false, warns, and keeps the original row", async () => {
      await contactsDB.addContact(makeContact({ name: "Alice" }));
      vi.setSystemTime(T0 + 5_000);

      const dup = makeContact({ name: "Alice II" });
      const added = await contactsDB.addContact(dup);

      expect(added).toBe(false);
      expect(warnSpy).toHaveBeenCalledWith("Contact with pubkey uhCAk-alice already exists.");
      const stored = await contactsDB.getContact("uhCAk-alice");
      expect(stored!.name).toBe("Alice");
      expect(stored!.createdAt).toBe(T0);
      expect(stored!.updatedAt).toBe(T0);
      // Dedupe short-circuits before timestamping, so the rejected object is untouched.
      expect(dup.createdAt).toBeUndefined();
      expect(dup.updatedAt).toBeUndefined();
      expect(await contactsDB.getContacts()).toHaveLength(1);
    });

    it("the same address is a separate contact in each value network", async () => {
      await contactsDB.addContact(makeContact({ name: "Alice on alpha", notes: "alpha" }));

      const addedOnBeta = await inNetwork(BETA, () =>
        contactsDB.addContact(makeContact({ name: "Alice on beta", notes: "beta" }))
      );

      expect(addedOnBeta).toBe(true);
      expect((await contactsDB.getContact("uhCAk-alice"))!.name).toBe("Alice on alpha");
      const onBeta = await inNetwork(BETA, () => contactsDB.getContact("uhCAk-alice"));
      expect(onBeta!.name).toBe("Alice on beta");
      expect(onBeta!.notes).toBe("beta");
    });
  });

  describe("updateContact", () => {
    it("returns false and warns when the contact does not exist", async () => {
      const updated = await contactsDB.updateContact(makeContact({ pubkey: "uhCAk-ghost" }));

      expect(updated).toBe(false);
      expect(warnSpy).toHaveBeenCalledWith("Contact with pubkey uhCAk-ghost not found.");
      expect(await contactsDB.getContact("uhCAk-ghost")).toBeUndefined();
    });

    it("updates fields and bumps updatedAt while keeping createdAt", async () => {
      const contact = makeContact();
      await contactsDB.addContact(contact); // mutates `contact` with createdAt/updatedAt = T0
      vi.setSystemTime(T0 + 60_000);

      const updated = await contactsDB.updateContact({ ...contact, name: "Alice Cooper" });

      expect(updated).toBe(true);
      const stored = await contactsDB.getContact("uhCAk-alice");
      expect(stored!.name).toBe("Alice Cooper");
      expect(stored!.createdAt).toBe(T0);
      expect(stored!.updatedAt).toBe(T0 + 60_000);
    });

    it("merges over the existing row: createdAt is preserved even when the caller omits it", async () => {
      await contactsDB.addContact(makeContact()); // createdAt = T0
      vi.setSystemTime(T0 + 60_000);

      const updated = await contactsDB.updateContact(makeContact({ name: "Alice Cooper" }));

      expect(updated).toBe(true);
      const stored = await contactsDB.getContact("uhCAk-alice");
      expect(stored!.name).toBe("Alice Cooper");
      expect(stored!.createdAt).toBe(T0);
      expect(stored!.updatedAt).toBe(T0 + 60_000);
    });

    it("cannot reach a row in another value network", async () => {
      await inNetwork(BETA, () => contactsDB.addContact(makeContact({ name: "Alice on beta" })));

      const updated = await contactsDB.updateContact(makeContact({ name: "Renamed from alpha" }));

      expect(updated).toBe(false);
      const onBeta = await inNetwork(BETA, () => contactsDB.getContact("uhCAk-alice"));
      expect(onBeta!.name).toBe("Alice on beta");
    });

    it("a stray valueNetwork on the caller's object cannot move the row", async () => {
      await contactsDB.addContact(makeContact());

      const smuggled = { ...makeContact({ name: "Moved" }), valueNetwork: BETA } as Contact;
      expect(await contactsDB.updateContact(smuggled)).toBe(true);

      expect((await contactsDB.getContact("uhCAk-alice"))!.name).toBe("Moved");
      expect(await inNetwork(BETA, () => contactsDB.getContacts())).toEqual([]);
    });
  });

  describe("getContacts", () => {
    it("returns this network's contacts ordered by name ascending", async () => {
      await contactsDB.addContact(makeContact({ pubkey: "uhCAk-carol", name: "Carol" }));
      await contactsDB.addContact(makeContact({ pubkey: "uhCAk-alice", name: "Alice" }));
      await contactsDB.addContact(makeContact({ pubkey: "uhCAk-bob", name: "Bob" }));

      const contacts = await contactsDB.getContacts();

      expect(contacts.map(c => c.name)).toEqual(["Alice", "Bob", "Carol"]);
      expect(contacts.map(c => c.pubkey)).toEqual(["uhCAk-alice", "uhCAk-bob", "uhCAk-carol"]);
    });

    it("returns an empty array when this network has no contacts", async () => {
      expect(await contactsDB.getContacts()).toEqual([]);
    });

    it("never returns another network's rows", async () => {
      await contactsDB.addContact(makeContact({ pubkey: "uhCAk-alice", name: "Alice" }));
      await inNetwork(BETA, () =>
        contactsDB.addContact(makeContact({ pubkey: "uhCAk-bob", name: "Bob" }))
      );

      expect((await contactsDB.getContacts()).map(c => c.name)).toEqual(["Alice"]);
      expect((await inNetwork(BETA, () => contactsDB.getContacts())).map(c => c.name)).toEqual([
        "Bob",
      ]);
    });

    it("answers for the network open at the moment of the read, with no stale window", async () => {
      await contactsDB.addContact(makeContact({ pubkey: "uhCAk-alice", name: "Alice" }));
      await inNetwork(BETA, () =>
        contactsDB.addContact(makeContact({ pubkey: "uhCAk-bob", name: "Bob" }))
      );

      openNetwork.value = BETA;

      expect((await contactsDB.getContacts()).map(c => c.name)).toEqual(["Bob"]);
    });
  });

  describe("readContacts", () => {
    it("queries the partition it resolved, and names that one, when the app switches mid read", async () => {
      await contactsDB.addContact(makeContact({ pubkey: "uhCAk-alice", name: "Alice" }));
      await inNetwork(BETA, () =>
        contactsDB.addContact(makeContact({ pubkey: "uhCAk-bob", name: "Bob" }))
      );
      // The switch lands the instant alpha is resolved, so anything resolving the network a
      // second time would query beta and hand its rows back under alpha's name.
      switchOnResolve.to = BETA;

      const read = await contactsDB.readContacts();

      expect(read.valueNetwork).toBe(ALPHA);
      expect(read.contacts.map(c => c.name)).toEqual(["Alice"]);
      expect(openNetwork.value).toBe(BETA);
    });
  });

  describe("readContact", () => {
    it("reads the row from the partition it resolved, and names that one, mid switch", async () => {
      await contactsDB.addContact(makeContact({ name: "Alice on alpha" }));
      await inNetwork(BETA, () => contactsDB.addContact(makeContact({ name: "Alice on beta" })));
      // Both networks hold this address. The switch lands the instant alpha is resolved, so
      // anything resolving a second time would fetch beta's row and name it alpha's.
      switchOnResolve.to = BETA;

      const read = await contactsDB.readContact("uhCAk-alice");

      expect(read.valueNetwork).toBe(ALPHA);
      expect(read.contact!.name).toBe("Alice on alpha");
      expect(openNetwork.value).toBe(BETA);
    });

    it("names no partition and finds nothing with no value network open", async () => {
      openNetwork.value = undefined;

      expect(await contactsDB.readContact("uhCAk-alice")).toEqual({
        valueNetwork: undefined,
        contact: undefined,
      });
    });
  });

  describe("getContact", () => {
    it("returns the contact for a known pubkey and undefined otherwise", async () => {
      await contactsDB.addContact(makeContact({ notes: "met at devcamp" }));

      const found = await contactsDB.getContact("uhCAk-alice");
      expect(found).toBeDefined();
      expect(found!.name).toBe("Alice");
      expect(found!.notes).toBe("met at devcamp");

      expect(await contactsDB.getContact("uhCAk-unknown")).toBeUndefined();
    });
  });

  describe("deleteContact", () => {
    it("removes the contact and leaves others intact", async () => {
      await contactsDB.addContact(makeContact());
      await contactsDB.addContact(makeContact({ pubkey: "uhCAk-bob", name: "Bob" }));

      await contactsDB.deleteContact("uhCAk-alice");

      expect(await contactsDB.getContact("uhCAk-alice")).toBeUndefined();
      expect((await contactsDB.getContacts()).map(c => c.pubkey)).toEqual(["uhCAk-bob"]);
    });

    it("is idempotent, and answers nothing either way", async () => {
      // Dexie's delete resolves whether or not the key was there, so a boolean here could only be
      // a constant, and a caller reading one would think it meant a row went.
      expect(await contactsDB.deleteContact("uhCAk-nobody")).toBeUndefined();
    });

    it("leaves the same address in another value network alone", async () => {
      await contactsDB.addContact(makeContact());
      await inNetwork(BETA, () => contactsDB.addContact(makeContact({ name: "Alice on beta" })));

      await contactsDB.deleteContact("uhCAk-alice");

      expect(await contactsDB.getContact("uhCAk-alice")).toBeUndefined();
      const onBeta = await inNetwork(BETA, () => contactsDB.getContact("uhCAk-alice"));
      expect(onBeta!.name).toBe("Alice on beta");
    });
  });

  describe("clearContacts", () => {
    it("removes every contact in this network and no other's", async () => {
      await contactsDB.addContact(makeContact());
      await contactsDB.addContact(makeContact({ pubkey: "uhCAk-bob", name: "Bob" }));
      await inNetwork(BETA, () => contactsDB.addContact(makeContact({ name: "Alice on beta" })));
      expect(await contactsDB.getContacts()).toHaveLength(2);

      await contactsDB.clearContacts();

      expect(await contactsDB.getContacts()).toEqual([]);
      expect(await inNetwork(BETA, () => contactsDB.getContacts())).toHaveLength(1);
    });
  });

  describe("carryForward", () => {
    // A carry is recorded for good, so each case needs a successor of its own: the fake database
    // outlives the test, exactly as a real one outlives a launch.
    let successors = 0;
    let SUCCESSOR = "";

    beforeEach(async () => {
      SUCCESSOR = dnaHash(100 + ++successors);
      installed.value = new Set([ALPHA, BETA, SUCCESSOR]);
      await contactsDB.addContact(makeContact({ pubkey: "uhCAk-alice", name: "Alice" }));
      await contactsDB.addContact(
        makeContact({ pubkey: "uhCAk-bob", name: "Bob", chain: "solana" })
      );
    });

    it("copies every row of the predecessor's partition into the successor's", async () => {
      expect(await contactsDB.carryForward(ALPHA, SUCCESSOR)).toBe("carried");

      const carried = await inNetwork(SUCCESSOR, () => contactsDB.getContacts());
      expect(carried.map(c => c.name)).toEqual(["Alice", "Bob"]);
      expect(carried.find(c => c.pubkey === "uhCAk-bob")!.chain).toBe("solana");
    });

    it("leaves the predecessor's partition in place", async () => {
      await contactsDB.carryForward(ALPHA, SUCCESSOR);

      expect((await contactsDB.getContacts()).map(c => c.name)).toEqual(["Alice", "Bob"]);
    });

    it("a repeat leaves the successor as it stands, so a deleted contact is never reinstated", async () => {
      await contactsDB.carryForward(ALPHA, SUCCESSOR);
      await inNetwork(SUCCESSOR, () => contactsDB.deleteContact("uhCAk-alice"));
      await inNetwork(SUCCESSOR, () =>
        contactsDB.updateContact(makeContact({ pubkey: "uhCAk-bob", name: "Bob Renamed" }))
      );

      expect(await contactsDB.carryForward(ALPHA, SUCCESSOR)).toBe("already-carried");

      const held = await inNetwork(SUCCESSOR, () => contactsDB.getContacts());
      expect(held.map(c => c.name)).toEqual(["Bob Renamed"]);
    });

    it("never overwrites a contact the successor already holds under that address", async () => {
      await inNetwork(SUCCESSOR, () =>
        contactsDB.addContact(makeContact({ pubkey: "uhCAk-alice", name: "Alice on the new one" }))
      );

      await contactsDB.carryForward(ALPHA, SUCCESSOR);

      const held = await inNetwork(SUCCESSOR, () => contactsDB.getContacts());
      expect(held.map(c => c.name)).toEqual(["Alice on the new one", "Bob"]);
    });

    it("records a predecessor that is installed and simply has no contacts", async () => {
      const empty = dnaHash(9);
      installed.value.add(empty);

      expect(await contactsDB.carryForward(empty, SUCCESSOR)).toBe("carried");
      expect(await inNetwork(SUCCESSOR, () => contactsDB.getContacts())).toEqual([]);
      expect(await contactsDB.carryForward(ALPHA, SUCCESSOR)).toBe("already-carried");
      expect(await inNetwork(SUCCESSOR, () => contactsDB.getContacts())).toEqual([]);
    });

    it("carries into a successor without needing it to be the network that is open", async () => {
      openNetwork.value = undefined;

      expect(await contactsDB.carryForward(ALPHA, SUCCESSOR)).toBe("carried");

      expect((await inNetwork(SUCCESSOR, () => contactsDB.getContacts())).map(c => c.name)).toEqual(
        ["Alice", "Bob"]
      );
    });
  });

  describe("carryForward refuses a predecessor this device cannot vouch for", () => {
    // A carry is recorded for good, so each case needs a successor of its own.
    let refusals = 0;
    let SUCCESSOR = "";
    let errorSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(async () => {
      SUCCESSOR = dnaHash(200 + ++refusals);
      installed.value = new Set([ALPHA, BETA, SUCCESSOR]);
      errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      await contactsDB.addContact(makeContact({ pubkey: "uhCAk-alice", name: "Alice" }));
    });

    afterEach(() => errorSpy.mockRestore());

    /** Nothing copied and nothing recorded, so the next restore of this successor tries again. */
    async function expectRefused(from: string): Promise<void> {
      expect(await contactsDB.carryForward(from, SUCCESSOR)).toBe("predecessor-unknown");
      expect(await inNetwork(SUCCESSOR, () => contactsDB.getContacts())).toEqual([]);
      // Not recorded, so a later carry from a predecessor it can vouch for still runs.
      expect(await contactsDB.carryForward(ALPHA, SUCCESSOR)).toBe("carried");
      expect((await inNetwork(SUCCESSOR, () => contactsDB.getContacts())).map(c => c.name)).toEqual(
        ["Alice"]
      );
    }

    it("refuses the placeholder the migration router ships", async () => {
      await expectRefused("uhC0kREPLACE_WITH_v0_1_DNA_HASH");
    });

    it("refuses a key that is not a DNA hash this app mints", async () => {
      await expectRefused("not-a-hash");
    });

    it("refuses a well formed key naming a value network this device does not have", async () => {
      // The distinction the record exists to keep: this copies zero rows exactly like a
      // predecessor with no contacts, and only this one is worth trying again.
      await expectRefused(dnaHash(77));
    });

    it("declines while the device has not answered which networks it has, and does not wait", async () => {
      known.value = false;
      try {
        // Every other operation here waits for that answer. This one cannot: the wait has no
        // deadline and the caller's own recovery runs on the line after it.
        expect(await contactsDB.carryForward(ALPHA, SUCCESSOR)).toBe("predecessor-unknown");
      } finally {
        known.value = true;
      }

      // Recorded nothing, so the next restore of this successor carries after all.
      expect(await contactsDB.carryForward(ALPHA, SUCCESSOR)).toBe("carried");
      expect((await inNetwork(SUCCESSOR, () => contactsDB.getContacts())).map(c => c.name)).toEqual(
        ["Alice"]
      );
    });

    it("never repairs a near miss into the network it resembles", async () => {
      const spaced = ` ${ALPHA}`;

      expect(await contactsDB.carryForward(spaced, SUCCESSOR)).toBe("predecessor-unknown");

      // Trimming would have moved alpha's contacts into the successor on a guess.
      expect(await inNetwork(SUCCESSOR, () => contactsDB.getContacts())).toEqual([]);
    });
  });

  describe("with no value network open", () => {
    beforeEach(async () => {
      await contactsDB.addContact(makeContact());
      openNetwork.value = undefined;
      warnSpy.mockClear();
    });

    it("reads return nothing", async () => {
      expect(await contactsDB.getContacts()).toEqual([]);
      expect(await contactsDB.getContact("uhCAk-alice")).toBeUndefined();
      expect(await contactsDB.readContacts()).toEqual({ valueNetwork: undefined, contacts: [] });
    });

    it("refuses every write, saying no value network is open", async () => {
      // Thrown rather than returned false: a caller that ignored the boolean would tell the user
      // it had saved.
      const writes = [
        contactsDB.addContact(makeContact({ pubkey: "uhCAk-bob", name: "Bob" })),
        contactsDB.updateContact(makeContact({ name: "Renamed" })),
        contactsDB.deleteContact("uhCAk-alice"),
        contactsDB.clearContacts(),
      ];

      for (const write of writes) {
        await expect(write).rejects.toThrow(NoValueNetworkError);
        await expect(write).rejects.toThrow("No value network is open");
      }
    });

    it("leaves the rows of every network untouched", async () => {
      await expect(
        contactsDB.addContact(makeContact({ pubkey: "uhCAk-bob", name: "Bob" }))
      ).rejects.toThrow(NoValueNetworkError);
      await expect(contactsDB.deleteContact("uhCAk-alice")).rejects.toThrow(NoValueNetworkError);
      await expect(contactsDB.clearContacts()).rejects.toThrow(NoValueNetworkError);

      expect((await inNetwork(ALPHA, () => contactsDB.getContacts())).map(c => c.name)).toEqual([
        "Alice",
      ]);
    });
  });
});
