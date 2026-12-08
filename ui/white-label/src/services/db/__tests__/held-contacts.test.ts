import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Contact } from "../../../types/contacts";

/**
 * The guard seven components rely on to never render another value network's contacts. Both
 * windows it closes are driven here: a switch during the read, and a switch after it. Overlapping
 * reads are covered for the networks they read, never for the order they were issued in, which the
 * scope does not promise.
 */

const { openNetwork, rows, switches, parked, baseRead, readContactsMock } = vi.hoisted(() => {
  const openNetwork = { value: "alpha" as string | undefined };
  const rows: Record<string, { pubkey: string; name: string }[]> = {};
  /** Switches a test lands inside the read, at the two points `contacts-db` can be interrupted. */
  const switches = {
    beforeResolve: undefined as (() => void) | undefined,
    duringQuery: undefined as (() => void) | undefined,
  };
  /** Reads wait here while `hold` is on, so a test can settle overlapping loads out of order.
   * `release` is in the order the reads parked, which nothing here awaits before. */
  const parked = { hold: false, release: [] as (() => void)[] };
  // Modelled on `contacts-db`: the store resolves which partition to query itself, so the rows it
  // answers with and the network it names are one decision taken at one moment.
  const baseRead = async () => {
    switches.beforeResolve?.();
    const valueNetwork = openNetwork.value;
    const contacts = rows[valueNetwork ?? ""] ?? [];
    switches.duringQuery?.();
    if (parked.hold) await new Promise<void>(resolve => parked.release.push(resolve));
    return { valueNetwork, contacts };
  };
  return { openNetwork, rows, switches, parked, baseRead, readContactsMock: vi.fn(baseRead) };
});

vi.mock("../../client/current-value-network", () => ({
  currentValueNetwork: async () => openNetwork.value,
  valueNetworkNow: () => openNetwork.value,
  valueNetworksKnown: () => true,
  installedValueNetworks: async () => new Set([openNetwork.value].filter(Boolean)),
  currentNetwork: () => undefined,
}));

vi.mock("../contacts-db", () => ({ contactsDB: { readContacts: readContactsMock } }));

import { HeldContactsScope } from "../held-contacts";

const names = (contacts: Contact[]): string[] => contacts.map(c => c.name);

beforeEach(() => {
  openNetwork.value = "alpha";
  rows["alpha"] = [{ pubkey: "uhCAk-alice", name: "Alice" }];
  rows["beta"] = [{ pubkey: "uhCAk-bob", name: "Bob" }];
  switches.beforeResolve = undefined;
  switches.duringQuery = undefined;
  parked.hold = false;
  parked.release = [];
  // Reset, not clear: a `...Once` a test queued and did not consume would otherwise be waiting for
  // the next one. Reset drops the base implementation with it, so put it back.
  readContactsMock.mockReset();
  readContactsMock.mockImplementation(baseRead);
});

describe("HeldContactsScope", () => {
  it("holds nothing, and is not stale, before anything is loaded", () => {
    expect(new HeldContactsScope().stale).toBe(false);
  });

  it("is not stale while the app stays in the network it loaded for", async () => {
    const scope = new HeldContactsScope();

    expect(names(await scope.load())).toEqual(["Alice"]);

    expect(scope.stale).toBe(false);
  });

  it("is stale once the app moves to another value network", async () => {
    const scope = new HeldContactsScope();
    await scope.load();

    openNetwork.value = "beta";

    expect(scope.stale).toBe(true);
  });

  it("is stale once the app leaves every value network", async () => {
    const scope = new HeldContactsScope();
    await scope.load();

    openNetwork.value = undefined;

    expect(scope.stale).toBe(true);
  });

  it("is stale when it loaded outside a network and one has since opened", async () => {
    openNetwork.value = undefined;
    const scope = new HeldContactsScope();
    expect(await scope.load()).toEqual([]);

    openNetwork.value = "alpha";

    expect(scope.stale).toBe(true);
  });

  it("stops being stale once it reloads for the network that is open", async () => {
    const scope = new HeldContactsScope();
    await scope.load();
    openNetwork.value = "beta";

    expect(names(await scope.load())).toEqual(["Bob"]);

    expect(scope.stale).toBe(false);
  });

  it("a first read the app switched network during establishes nothing at all", async () => {
    const scope = new HeldContactsScope();
    // The rows are alpha's and the app is in beta, so there is nothing this read can say about
    // beta. Reporting it as beta's answer is what the scope must not do.
    switches.duringQuery = () => {
      openNetwork.value = "beta";
    };

    expect(await scope.load()).toEqual([]);

    // Holding nothing, which is not the same as holding a list the app has moved past: consumers
    // read `stale` to decide whether an unscoped source may outrank what they hold.
    expect(scope.stale).toBe(false);
    expect(scope.resolved).toBe(false);
  });

  it("establishes nothing from a read that resolved outside every network", async () => {
    openNetwork.value = undefined;
    const scope = new HeldContactsScope();
    // The read answered for no network at all and one opened while it was in flight, so it says
    // nothing about the one that is now open.
    switches.duringQuery = () => {
      openNetwork.value = "alpha";
    };

    expect(await scope.load()).toEqual([]);

    expect(scope.stale).toBe(false);
    expect(scope.resolved).toBe(false);
  });

  it("lets an older read of the same network land last, one read out of date", async () => {
    const scope = new HeldContactsScope();
    parked.hold = true;
    const earlier = scope.load();
    // A contact is added between the two reads, so they answer differently for the same network.
    rows["alpha"] = [...rows["alpha"]!, { pubkey: "uhCAk-dana", name: "Dana" }];
    const later = scope.load();

    parked.release[1]!();
    expect(names(await later)).toEqual(["Alice", "Dana"]);

    parked.release[0]!();

    // Deliberate: reads of the network that is open are not ordered against each other, so the
    // list falls one read behind until the next one corrects it. Both answers are alpha's.
    expect(names(await earlier)).toEqual(["Alice"]);
    expect(scope.resolved).toBe(true);
  });

  it("says nothing is resolved until a load has landed", async () => {
    const scope = new HeldContactsScope();

    // An empty list here is a screen that has not been told, not a network with nobody in it.
    expect(scope.resolved).toBe(false);

    await scope.load();

    expect(scope.resolved).toBe(true);
  });

  it("is unresolved again once the app moves to another value network", async () => {
    const scope = new HeldContactsScope();
    await scope.load();

    openNetwork.value = "beta";

    // The held list is alpha's, so it answers nothing about beta, empty or otherwise.
    expect(scope.resolved).toBe(false);
  });

  it("is unresolved after a read the app switched network during", async () => {
    const scope = new HeldContactsScope();
    switches.duringQuery = () => {
      openNetwork.value = "beta";
    };

    expect(await scope.load()).toEqual([]);

    expect(scope.resolved).toBe(false);
  });

  it("disowns what it holds when a read lands for the network the app just left", async () => {
    const scope = new HeldContactsScope();
    expect(names(await scope.load())).toEqual(["Alice"]);
    // The switch lands while the read is in flight, so the rows that come back are alpha's while
    // the app is already in beta. Restamping the scope beta is what it must not do.
    switches.duringQuery = () => {
      openNetwork.value = "beta";
    };

    // What stands is alpha's list, handed back rather than blanked; `stale` is what stops a
    // consumer showing it.
    expect(names(await scope.load())).toEqual(["Alice"]);

    // Still alpha's stamp, so every consumer withholds the list it is holding.
    expect(scope.stale).toBe(true);
    expect(scope.resolved).toBe(false);
  });

  it("keeps the open network's list when a read for the one it left settles after it", async () => {
    const scope = new HeldContactsScope();
    parked.hold = true;
    // Two reads in flight at once, the second issued after a switch, as a component's reload
    // racing its own refresh produces.
    const older = scope.load();
    openNetwork.value = "beta";
    const newer = scope.load();

    // Settled one at a time, so the alpha read is provably answering after the beta read landed.
    parked.release[1]!();
    expect(names(await newer)).toEqual(["Bob"]);

    parked.release[0]!();
    // The alpha read answers long after the app left alpha, so it may neither hand back its own
    // rows nor restamp the scope with the network it read.
    expect(names(await older)).toEqual(["Bob"]);
    expect(scope.stale).toBe(false);
    expect(scope.resolved).toBe(true);
    expect(readContactsMock).toHaveBeenCalledTimes(2);
  });

  it("lands a read of the open network even when newer reads failed around it", async () => {
    const scope = new HeldContactsScope();
    parked.hold = true;
    const older = scope.load();
    readContactsMock
      .mockRejectedValueOnce(new Error("the second read failed"))
      .mockRejectedValueOnce(new Error("the third read failed"));
    // Two reads fail around the one that is still outstanding, so if a failure could stop a read
    // landing, this is where it would show.
    const second = scope.load();
    const third = scope.load();

    await expect(second).rejects.toThrow("the second read failed");
    await expect(third).rejects.toThrow("the third read failed");
    parked.release[0]!();

    // The read that answered read the network that is still open, and nothing about the two that
    // failed changes that.
    expect(names(await older)).toEqual(["Alice"]);
    expect(scope.resolved).toBe(true);
  });

  it("holds the new network's list when the switch lands before the read resolves", async () => {
    const scope = new HeldContactsScope();
    // The complement of the case below: the store resolved beta and answered with beta's rows,
    // and beta is where the app still is, so holding them is right and rejecting them would
    // leave the screen claiming a network the user is in has nobody in it.
    switches.beforeResolve = () => {
      openNetwork.value = "beta";
    };

    expect(names(await scope.load())).toEqual(["Bob"]);

    expect(scope.resolved).toBe(true);
  });

  it("holds nothing from a read the app switched away and back during", async () => {
    const scope = new HeldContactsScope();
    // Alpha is open when the load starts and open again when it finishes, so the network the app
    // is in cannot tell this apart from an uninterrupted alpha read. Beta is what the store was
    // asked for and beta's rows are what came back, and only the network the read itself names
    // says so.
    switches.beforeResolve = () => {
      openNetwork.value = "beta";
    };
    switches.duringQuery = () => {
      openNetwork.value = "alpha";
    };

    expect(await scope.load()).toEqual([]);

    expect(scope.resolved).toBe(false);
  });
});
