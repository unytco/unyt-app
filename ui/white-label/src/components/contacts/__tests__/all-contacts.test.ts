import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Contact } from "../../../types/contacts";

/**
 * Component tests for <all-contacts> (happy-dom), covering what the contact form writes.
 *
 * The real Lit component is mounted; contactsDB and connectionService are mocked. Pubkeys are real
 * 39-byte agent hashes so validatePubkey runs for real, and the ethereum address is a real one so
 * validatePubkeyForNetwork accepts it on a bridged chain.
 */

const {
  contactsState,
  connState,
  openNetwork,
  duringRead,
  addContactMock,
  updateContactMock,
  getContactsMock,
  clearContactsMock,
} = vi.hoisted(() => {
  // Keyed by value network and pubkey together, as the store is: the same address is a separate
  // contact in each network. A row left unstamped belongs to whichever network is open, so tests
  // that never switch can ignore the field.
  const contactsState = { rows: [] as (Contact & { valueNetwork?: string | undefined })[] };
  const openNetwork = { value: "uhC0k-alliance-alpha" as string | undefined };
  /** A switch landing the instant a read has resolved which partition to look in, once. */
  const duringRead = { switchTo: undefined as string | undefined };
  const here = (row: Contact & { valueNetwork?: string | undefined }) =>
    (row.valueNetwork ?? openNetwork.value) === openNetwork.value;
  return {
    contactsState,
    openNetwork,
    duringRead,
    connState: { client: null as unknown },
    addContactMock: vi.fn(async (c: Contact) => {
      contactsState.rows.push({ ...c, valueNetwork: openNetwork.value });
      return true;
    }),
    updateContactMock: vi.fn(async (c: Contact) => {
      const index = contactsState.rows.findIndex(r => r.pubkey === c.pubkey && here(r));
      if (index < 0) return false;
      contactsState.rows[index] = { ...contactsState.rows[index]!, ...c };
      return true;
    }),
    getContactsMock: vi.fn(async () => contactsState.rows.map(r => ({ ...r }))),
    clearContactsMock: vi.fn(async () => undefined),
  };
});

vi.mock("../../../services/client/current-value-network", () => ({
  currentValueNetwork: async () => openNetwork.value,
  valueNetworkNow: () => openNetwork.value,
  valueNetworksKnown: () => true,
  installedValueNetworks: async () => new Set([openNetwork.value].filter(Boolean)),
  currentNetwork: () => undefined,
}));

vi.mock("../../../services/db/contacts-db", () => ({
  contactsDB: {
    // The partition is resolved first and the rows are taken from it, as the real read does, so
    // the pair it answers with is coherent however the network moves while it is in flight.
    readContacts: async () => {
      const valueNetwork = openNetwork.value;
      const rows = await getContactsMock();
      return {
        valueNetwork,
        contacts: rows.filter(r => (r.valueNetwork ?? valueNetwork) === valueNetwork),
      };
    },
    getContacts: async () => {
      const valueNetwork = openNetwork.value;
      const rows = await getContactsMock();
      return rows.filter(r => (r.valueNetwork ?? valueNetwork) === valueNetwork);
    },
    readContact: vi.fn(async (pubkey: string) => {
      const valueNetwork = openNetwork.value;
      const row = contactsState.rows.find(
        r => r.pubkey === pubkey && (r.valueNetwork ?? valueNetwork) === valueNetwork
      );
      if (duringRead.switchTo !== undefined) {
        openNetwork.value = duringRead.switchTo;
        duringRead.switchTo = undefined;
      }
      return { valueNetwork, contact: row ? { ...row } : undefined };
    }),
    getContact: vi.fn(async (pubkey: string) => {
      const row = contactsState.rows.find(
        r => r.pubkey === pubkey && (r.valueNetwork ?? openNetwork.value) === openNetwork.value
      );
      return row ? { ...row } : undefined;
    }),
    addContact: addContactMock,
    updateContact: updateContactMock,
    deleteContact: vi.fn(async (pubkey: string) => {
      contactsState.rows = contactsState.rows.filter(
        r => !(r.pubkey === pubkey && (r.valueNetwork ?? openNetwork.value) === openNetwork.value)
      );
    }),
    clearContacts: clearContactsMock,
  },
}));

vi.mock("../../../services", () => ({
  connectionService: {
    get client() {
      return connState.client;
    },
    get myPubKeyB64() {
      return connState.client ? encodeHashToBase64((connState.client as any).myPubKey) : null;
    },
    unytStore: undefined,
    weaveClient: undefined,
    enqueueZomeCall: vi.fn(),
  },
  statusService: {
    agentDataPresent: vi.fn().mockResolvedValue(true),
    validRecord: vi.fn().mockResolvedValue(true),
  },
}));

import "../all-contacts";
import { encodeHashToBase64 } from "@holochain/client";
import { getCopy } from "../../../copy/copy";

const canvasCtxStub: any = new Proxy(
  {},
  {
    get: (target: any, prop: string | symbol) => {
      if (prop === "then") return undefined;
      return (target[prop] ??= () => canvasCtxStub);
    },
    set: () => true,
  }
);
(globalThis.HTMLCanvasElement.prototype as any).getContext = () => canvasCtxStub;

const MY_PUBKEY = new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]);
const ALICE_B64 = encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(1)]));
const ETH_ADDRESS = "0x" + "ab".repeat(20);

function flush(): Promise<void> {
  return new Promise(r => setTimeout(r, 0));
}

async function settle(el: any): Promise<void> {
  await flush();
  await el.updateComplete;
  await flush();
  await el.updateComplete;
}

async function mount(props: Record<string, unknown> = {}): Promise<any> {
  const el: any = document.createElement("all-contacts");
  Object.assign(el, { embedded: true, isOpen: true, ...props });
  document.body.appendChild(el);
  await settle(el);
  return el;
}

/** Type into the form's real inputs, which `_handleSubmit` reads back, then submit. */
async function submitForm(
  el: any,
  fields: { pubkey: string; name: string; notes?: string }
): Promise<void> {
  const keyInput = el.shadowRoot.querySelector(".agent-key-input");
  const nameInput = el.shadowRoot.querySelector(".name-input");
  keyInput.value = fields.pubkey;
  nameInput.value = fields.name;
  el._notes = fields.notes ?? "";
  await settle(el);
  // `_handleSubmit` reads the inputs back itself, so nothing here sets the fields it validates.
  await el._handleSubmit();
  expect(el._toastMessage).toBeNull();
}

beforeEach(() => {
  contactsState.rows = [];
  connState.client = { myPubKey: MY_PUBKEY };
  openNetwork.value = "uhC0k-alliance-alpha";
  duringRead.switchTo = undefined;
  getContactsMock.mockImplementation(async () => contactsState.rows.map(r => ({ ...r })));
  clearContactsMock.mockImplementation(async () => undefined);
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("all-contacts saves the chain and nothing that restates it", () => {
  it("an agent on the value network is saved with no chain", async () => {
    const el = await mount({ forceFormView: true });

    await submitForm(el, { pubkey: ALICE_B64, name: "Alice" });

    expect(addContactMock).toHaveBeenCalledTimes(1);
    const saved = addContactMock.mock.calls[0]![0];
    expect(saved.pubkey).toBe(ALICE_B64);
    expect("chain" in saved).toBe(false);
    expect("isBridged" in saved).toBe(false);
    expect("network" in saved).toBe(false);
  });

  it("a prefilled chain is the whole of what makes the contact bridged", async () => {
    const el = await mount({ forceFormView: true, prefillChain: "ethereum" });

    await submitForm(el, { pubkey: ETH_ADDRESS, name: "Bridge account" });

    expect(addContactMock).toHaveBeenCalledTimes(1);
    const saved = addContactMock.mock.calls[0]![0];
    expect(saved.chain).toBe("ethereum");
    expect("isBridged" in saved).toBe(false);
    expect("network" in saved).toBe(false);
  });

  it("clearing the chain on an existing contact counts as a change", async () => {
    contactsState.rows = [{ pubkey: ETH_ADDRESS, name: "Bridge account", chain: "ethereum" }];
    const el = await mount({ forceFormView: true, editContactPubkey: ETH_ADDRESS });
    await settle(el);

    expect(el._selectedChain).toBe("ethereum");
    expect(el._hasChanges).toBe(false);

    el._selectedChain = "";

    expect(el._hasChanges).toBe(true);
  });
});

describe("all-contacts across a network switch", () => {
  it("renders none of the previous network's contacts, on the list and on every count", async () => {
    contactsState.rows = [
      { pubkey: ALICE_B64, name: "Alice" },
      { pubkey: ETH_ADDRESS, name: "Bridge account", chain: "ethereum" },
    ];
    const el = await mount();
    await settle(el);
    expect(el.shadowRoot.textContent).toContain("Alice");

    // The app is now in another value network and this dialog's reload has not landed.
    openNetwork.value = "uhC0k-alliance-beta";
    el.requestUpdate();
    await settle(el);

    expect(el.shadowRoot.textContent).not.toContain("Alice");
    expect(el.shadowRoot.textContent).not.toContain("Bridge account");
    // The delete-all affordance counts the contacts it would destroy, so it must count none.
    expect(el._heldContacts).toEqual([]);
    expect(el._heldFilteredContacts).toEqual([]);
  });
});

describe("all-contacts reports a write that did not write", () => {
  it("does not announce a save when the row is not in the partition that is open", async () => {
    contactsState.rows = [{ pubkey: ALICE_B64, name: "Alice" }];
    const el = await mount({ forceFormView: true, editContactPubkey: ALICE_B64 });
    await settle(el);
    const saved: Event[] = [];
    el.addEventListener("contact-saved", (e: Event) => saved.push(e));

    // The row was there when the form opened and is gone by the time the save runs, on a network
    // that never moved.
    contactsState.rows = [];
    el._contactName = "Renamed";
    await el._handleSubmit();

    expect(saved).toEqual([]);
    expect(el._toastMessage).not.toBeNull();
    expect(el._toastMessage[1]).toBe(getCopy("contact-not-saved"));
  });

  it("a save that lands is still announced when the list reload afterwards fails", async () => {
    const el = await mount({ forceFormView: true });
    const saved: Event[] = [];
    el.addEventListener("contact-saved", (e: Event) => saved.push(e));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    getContactsMock.mockRejectedValueOnce(new Error("the list read failed"));

    await submitForm(el, { pubkey: ALICE_B64, name: "Alice" });

    // The contact is written; only the reload after it failed. Reporting that as a failed save is
    // what the split try exists to prevent.
    expect(addContactMock).toHaveBeenCalledTimes(1);
    expect(saved).toHaveLength(1);
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe("all-contacts refuses a form that outlived the network it was opened on", () => {
  const ALPHA = "uhC0k-alliance-alpha";
  const BETA = "uhC0k-alliance-beta";

  /** Both networks hold this address. Alpha's row is opened, then the app moves to beta. */
  async function staleAlphaForm(): Promise<any> {
    contactsState.rows = [
      { pubkey: ALICE_B64, name: "Alice on alpha", valueNetwork: ALPHA },
      { pubkey: ALICE_B64, name: "Alice on beta", valueNetwork: BETA },
    ] as any;
    const el = await mount();
    // The list itself is alpha's, so the double is partitioning reads and not just single rows.
    expect(el._contacts.map((c: Contact) => c.name)).toEqual(["Alice on alpha"]);
    await el._openForm(ALICE_B64);
    await settle(el);
    expect(el._editExisting).toBe(ALICE_B64);
    expect(el._contactName).toBe("Alice on alpha");

    openNetwork.value = BETA;
    await settle(el);
    return el;
  }

  const rowOn = (network: string) =>
    contactsState.rows.find(r => (r as any).valueNetwork === network) as any;

  it("stamps the form with the network the read used, not the one open when it returned", async () => {
    contactsState.rows = [
      { pubkey: ALICE_B64, name: "Alice on alpha", valueNetwork: ALPHA },
      { pubkey: ALICE_B64, name: "Alice on beta", valueNetwork: BETA },
    ] as any;
    const el = await mount();
    // The app moves while the row is being fetched, so the row in hand is alpha's and beta is
    // open by the time the form has it. Asking which network is open now would answer beta.
    duringRead.switchTo = BETA;
    await el._openForm(ALICE_B64);
    await settle(el);
    expect(el._contactName).toBe("Alice on alpha");

    el._contactName = "Renamed from alpha";
    await el._handleSubmit();

    expect(rowOn(BETA).name).toBe("Alice on beta");
    expect(updateContactMock).not.toHaveBeenCalled();
  });

  it("still saves after the app leaves the network and comes back", async () => {
    const el = await staleAlphaForm();
    el._contactName = "Alice Renamed";

    openNetwork.value = ALPHA;
    await settle(el);
    await el._handleSubmit();

    // The row is alpha's and alpha is open again, so there is nothing stale about it.
    expect(rowOn(ALPHA).name).toBe("Alice Renamed");
    expect(rowOn(BETA).name).toBe("Alice on beta");
  });

  it("still saves an edit made on the network that is open", async () => {
    contactsState.rows = [
      { pubkey: ALICE_B64, name: "Alice on alpha", valueNetwork: ALPHA },
      { pubkey: ALICE_B64, name: "Alice on beta", valueNetwork: BETA },
    ] as any;
    const el = await mount();
    await el._openForm(ALICE_B64);
    el._contactName = "Alice Renamed";

    await el._handleSubmit();

    // The refusal is about the network moving, never about editing an existing row as such.
    expect(rowOn(ALPHA).name).toBe("Alice Renamed");
    expect(rowOn(BETA).name).toBe("Alice on beta");
  });

  it("does not write the stale form over the row this network holds", async () => {
    const el = await staleAlphaForm();
    el._contactName = "Renamed from alpha";

    await el._handleSubmit();

    // A contact is keyed by network and pubkey together, so beta's row at this address is a
    // different contact. Alpha's form must not reach it.
    expect(rowOn(BETA).name).toBe("Alice on beta");
    expect(rowOn(ALPHA).name).toBe("Alice on alpha");
    expect(updateContactMock).not.toHaveBeenCalled();
  });

  it("does not delete the row this network holds from the stale form", async () => {
    const el = await staleAlphaForm();

    await el._deleteContact();

    // Deletion is irreversible, and this form cannot say which network's row it is naming.
    expect(rowOn(BETA)).toBeDefined();
    expect(rowOn(ALPHA)).toBeDefined();
  });
});

describe("all-contacts announces every change to the contacts", () => {
  /** Counts the announcement a held list elsewhere reloads on. */
  function countAnnouncements(): { calls: number; stop: () => void } {
    const seen = { calls: 0, stop: () => {} };
    const handler = () => (seen.calls += 1);
    document.addEventListener("contacts-changed", handler);
    seen.stop = () => document.removeEventListener("contacts-changed", handler);
    return seen;
  }

  it("announces a save", async () => {
    const el = await mount({ forceFormView: true });
    const seen = countAnnouncements();

    await submitForm(el, { pubkey: ALICE_B64, name: "Alice" });

    expect(seen.calls).toBe(1);
    seen.stop();
  });

  it("announces a delete", async () => {
    contactsState.rows = [{ pubkey: ALICE_B64, name: "Alice" }];
    const el = await mount();
    await el._openForm(ALICE_B64);
    const seen = countAnnouncements();

    await el._deleteContact();

    expect(seen.calls).toBe(1);
    seen.stop();
  });

  it("announces a delete of everything", async () => {
    contactsState.rows = [{ pubkey: ALICE_B64, name: "Alice" }];
    const el = await mount();
    await settle(el);
    const seen = countAnnouncements();

    await el.deleteAllContacts();

    expect(seen.calls).toBe(1);
    seen.stop();
  });

  it("announces an import", async () => {
    const el = await mount();
    el._newContacts = [{ pubkey: ALICE_B64, name: "Alice" }];
    el._duplicateContacts = [];
    const seen = countAnnouncements();

    await el._executeImport(false);

    expect(seen.calls).toBe(1);
    seen.stop();
  });

  it("says nothing when an import writes no rows", async () => {
    const el = await mount();
    // "Skip duplicates" on a file whose every row is already here: both loops write nothing.
    el._newContacts = [];
    el._duplicateContacts = [{ pubkey: ALICE_B64, name: "Alice" }];
    const seen = countAnnouncements();

    await el._executeImport(false);

    expect(seen.calls).toBe(0);
    seen.stop();
  });

  it("says nothing when every imported row was already there", async () => {
    const el = await mount();
    el._newContacts = [{ pubkey: ALICE_B64, name: "Alice" }];
    el._duplicateContacts = [];
    addContactMock.mockResolvedValueOnce(false);
    const seen = countAnnouncements();

    await el._executeImport(false);

    expect(seen.calls).toBe(0);
    seen.stop();
  });

  it("says nothing when the write itself failed", async () => {
    contactsState.rows = [{ pubkey: ALICE_B64, name: "Alice" }];
    const el = await mount();
    await settle(el);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    clearContactsMock.mockRejectedValueOnce(new Error("No value network is open"));
    const seen = countAnnouncements();

    await el.deleteAllContacts();

    // Nothing changed, so announcing would send every held list to re-read for nothing.
    expect(seen.calls).toBe(0);
    seen.stop();
    errorSpy.mockRestore();
  });
});

describe("all-contacts renders a list-view failure where the list view is", () => {
  it("closes the delete-all dialog and shows why, when the clear is refused", async () => {
    contactsState.rows = [{ pubkey: ALICE_B64, name: "Alice" }];
    const el = await mount();
    await settle(el);
    el._deleteAllDialog = true;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    clearContactsMock.mockRejectedValueOnce(new Error("No value network is open"));

    await el.deleteAllContacts();
    await settle(el);

    // The form's inline message is off-screen from the list, so this one renders at the root.
    expect(el._deleteAllDialog).toBe(false);
    expect(el._failureMessage).not.toBeNull();
    expect(el.shadowRoot.querySelector("error-message")).toBeTruthy();
    errorSpy.mockRestore();
  });
});

describe("all-contacts never claims the list is empty before it knows", () => {
  it("shows no empty state while the read has not resolved", async () => {
    // The device has not answered which networks it has, so the read never settles.
    let release: (() => void) | null = null;
    getContactsMock.mockImplementationOnce(
      () => new Promise(resolve => (release = () => resolve([])))
    );

    const el = await mount();
    await settle(el);

    expect(el._heldScope.resolved).toBe(false);
    expect(el.shadowRoot.textContent).not.toContain(getCopy("no-contacts"));

    release!();
    await settle(el);

    // Once it is genuinely known and genuinely empty, saying so is a fact.
    expect(el._heldScope.resolved).toBe(true);
    expect(el.shadowRoot.textContent).toContain(getCopy("no-contacts"));
  });

  it("stops claiming it once the app moves to another value network", async () => {
    const el = await mount();
    await settle(el);
    expect(el.shadowRoot.textContent).toContain(getCopy("no-contacts"));

    openNetwork.value = "uhC0k-alliance-beta";
    el.requestUpdate();
    await settle(el);

    // Nothing is known about beta yet, so nothing is asserted about it.
    expect(el.shadowRoot.textContent).not.toContain(getCopy("no-contacts"));
  });
});
