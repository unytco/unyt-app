import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * <structured-transaction> creates an AGREEMENT, not a transaction — and the watch list resolves
 * its ids through `get_transaction`, which decodes only transaction entries. So an agreement id
 * put in the watch list can never resolve: it rendered as a permanent "Details unavailable" row,
 * and because the migration gate counts every watch entry, it blocked migration until the user
 * cleared it by hand — one new blocker per structured transaction created.
 *
 * The affordance is gone. These tests pin that: the modal creates the agreement and writes NOTHING
 * to the watch list, and offers no switch that would.
 */

const { createAgreementMock, watchItemMock, storeStub } = vi.hoisted(() => {
  const units = [
    { index: 0, unit_symbol: "HF", unit_name: "HoloFuel", unit_type: { MonetaryUnit: {} } },
    { index: 1, unit_symbol: "HOT", unit_name: "HoloToken", unit_type: { MonetaryUnit: {} } },
  ];
  return {
    createAgreementMock: vi.fn(),
    watchItemMock: vi.fn(),
    storeStub: {
      globalUnits: { get: () => ({ status: "completed", value: units }) },
      contacts: { get: () => ({ status: "completed", value: [] }), refresh: async () => {} },
      agentSettings: { get: () => ({ status: "completed", value: [{}] }) },
    },
  };
});

vi.mock("../../../../services/components/agreement/agreement-service", () => ({
  agreementService: {
    createAgreement: createAgreementMock,
    convertInputRules: vi.fn().mockReturnValue([]),
    convertRoles: vi.fn().mockReturnValue([]),
    clearCache: vi.fn(),
  },
}));

vi.mock("../../../../services/db/watched-transactions-db", () => ({
  watchedTransactionsDB: {
    watchItem: watchItemMock,
    isWatched: vi.fn().mockResolvedValue(false),
    getAllWatchedIds: vi.fn().mockResolvedValue([]),
    getEntry: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../../../../services/db/contacts-db", () => ({
  contactsDB: {
    readContacts: vi.fn().mockResolvedValue({ valueNetwork: undefined, contacts: [] }),
    getContacts: vi.fn().mockResolvedValue([]),
    getContact: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../../../../services/db/agent-settings-db", () => ({
  agentSettingsDB: {
    getSettings: vi.fn().mockResolvedValue({}),
    getName: vi.fn().mockResolvedValue(""),
  },
}));

import "../structured-transaction";
import { encodeHashToBase64 } from "@holochain/client";
import { contactsDB } from "../../../../services/db/contacts-db";

const MY_PUBKEY = new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]);
const CP_PUBKEY_B64 = encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(9)]));

const canvasCtxStub: any = new Proxy(
  {},
  {
    get: (t: any, p: string | symbol) =>
      p === "then" ? undefined : (t[p] ??= () => canvasCtxStub),
    set: () => true,
  }
);
(globalThis.HTMLCanvasElement.prototype as any).getContext = () => canvasCtxStub;
(globalThis.Element.prototype as any).getAnimations ??= () => [];
(globalThis.Element.prototype as any).animate ??= () => ({
  finished: Promise.resolve(),
  cancel() {},
  finish() {},
  addEventListener() {},
  removeEventListener() {},
});

async function mount(): Promise<any> {
  const el: any = document.createElement("structured-transaction");
  el.client = { myPubKey: MY_PUBKEY };
  el.unytStore = storeStub;
  document.body.appendChild(el);
  await el.updateComplete;
  el.isOpen = true;
  await el.updateComplete;
  await new Promise(r => setTimeout(r, 0));
  await el.updateComplete;
  return el;
}

beforeEach(() => {
  createAgreementMock.mockReset().mockResolvedValue("uhCkkagreementhash");
  watchItemMock.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("structured-transaction — never mints an unwatchable watch entry", () => {
  it("creates the agreement and writes nothing to the watch list", async () => {
    const el = await mount();
    el.counterparty = CP_PUBKEY_B64;
    el.transfers = [{ amount: "5", unit: { index: 1, unit_symbol: "HOT" } }];
    // The state the removed switch used to set. Inert now — but on the old code this is exactly
    // what wrote the agreement id into the watch list, so the assertion below has real teeth.
    el.addToWatchedItems = true;
    await el.updateComplete;

    await el.handleSubmit(new Event("submit"));

    expect(createAgreementMock).toHaveBeenCalledOnce();
    expect(watchItemMock).not.toHaveBeenCalled();
  });

  it("offers no add-to-watch switch — there is nothing resolvable to watch", async () => {
    const el = await mount();
    expect(el.shadowRoot.querySelector("sl-switch")).toBeNull();
  });
});

describe("structured-transaction takes a saved contact only while it is open", () => {
  it("a contact saved just before the dialog closes does not come back when it reopens", async () => {
    const el = await mount();
    const reloads: Array<() => void> = [];
    vi.mocked(contactsDB.readContacts).mockImplementation(
      () =>
        new Promise(resolve =>
          reloads.push(() => resolve({ valueNetwork: undefined, contacts: [] }))
        )
    );

    try {
      document.dispatchEvent(
        new CustomEvent("contact-saved", { detail: { pubkey: CP_PUBKEY_B64, name: "Carol" } })
      );
      el.isOpen = false;
      await el.updateComplete;
      el.isOpen = true;
      await el.updateComplete;
      reloads.forEach(release => release());
      await new Promise(r => setTimeout(r, 0));
      await el.updateComplete;

      expect(el.counterparty).toBe("");
    } finally {
      vi.mocked(contactsDB.readContacts).mockResolvedValue({
        valueNetwork: undefined,
        contacts: [],
      });
    }
  });
});
