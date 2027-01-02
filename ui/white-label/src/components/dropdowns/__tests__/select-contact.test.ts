import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from "vitest";
import type { Contact } from "../../../types/contacts";

/**
 * Component tests for <select-contact> (happy-dom).
 *
 * The real Lit component is mounted; contactsDB / agentSettingsDB /
 * connectionService / statusService are mocked (contacts-db's own logic is
 * covered by services/db/__tests__/contacts-db.test.ts). Pubkeys are real
 * 39-byte agent hashes so validatePubkey / isHolochainAgentKey run for real.
 *
 * happy-dom limitations (honest notes):
 * - <sl-dropdown>, <sl-input>, <sl-menu>, <sl-menu-item> and <sl-dialog> are the
 *   real Shoelace elements, so the dropdown, menu and dialog the picker drives
 *   are Shoelace's own; sl-button renders as an inert unknown element. A
 *   dispatched keydown is untrusted and never inserts text, so typing is driven
 *   by setting `.value` and dispatching `sl-input`, and a key test reads whether
 *   the key was cancelled. A menu pick dispatches `sl-select` with
 *   `detail.item = { value }`, the shape a real <sl-menu-item> provides.
 * - <identicon-component> paints onto a canvas; happy-dom has no 2D context,
 *   so we install the same absorbing Proxy stub as transfer-credits.test.ts.
 */

const {
  contactsState,
  connState,
  openNetwork,
  agentDataPresentMock,
  addContactMock,
  updateContactMock,
  getContactsMock,
  storeState,
} = vi.hoisted(() => {
  const contactsState = { rows: [] as Array<Record<string, unknown>> };
  return {
    contactsState,
    openNetwork: { value: "uhC0k-alliance-alpha" as string | undefined },
    // Mutable container read lazily by the connectionService mock getter.
    connState: { client: null as unknown },
    agentDataPresentMock: vi.fn(),
    // The app wide signal store, which carries no value network of its own. Undefined by default
    // so the contactsDB path stays the one under test.
    storeState: { unytStore: undefined as unknown },
    getContactsMock: vi.fn(async () => contactsState.rows.map(r => ({ ...r }))),
    addContactMock: vi.fn(async (c: Record<string, unknown>) => {
      contactsState.rows.push({ ...c });
      return true;
    }),
    updateContactMock: vi.fn(async (c: Record<string, unknown>) => {
      const index = contactsState.rows.findIndex(r => r["pubkey"] === c["pubkey"]);
      if (index < 0) return false;
      contactsState.rows[index] = { ...contactsState.rows[index], ...c };
      return true;
    }),
  };
});

vi.mock("@holochain/client", async importOriginal => {
  const client = await importOriginal<typeof import("@holochain/client")>();
  return { ...client, decodeHashFromBase64: vi.fn(client.decodeHashFromBase64) };
});

// The value network the app is in. `HeldContactsScope` reads it to decide whether a list the
// component loaded is still this network's.
vi.mock("../../../services/client/current-value-network", () => ({
  currentValueNetwork: async () => openNetwork.value,
  valueNetworkNow: () => openNetwork.value,
  valueNetworksKnown: () => true,
  installedValueNetworks: async () => new Set([openNetwork.value].filter(Boolean)),
  currentNetwork: () => undefined,
}));

vi.mock("../../../services/db/contacts-db", () => ({
  contactsDB: {
    // Rows and stamp taken at one moment, as the real read does. Resolving the network before
    // awaiting the rows would rebuild the very window the read exists to close.
    readContacts: async () => {
      const contacts = await getContactsMock();
      return { valueNetwork: openNetwork.value, contacts };
    },
    getContacts: getContactsMock,
    getContact: vi.fn(async (pubkey: string) => {
      const row = contactsState.rows.find(r => r["pubkey"] === pubkey);
      return row ? { ...row } : undefined;
    }),
    addContact: addContactMock,
    updateContact: updateContactMock,
    deleteContact: vi.fn().mockResolvedValue(true),
    clearContacts: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../../../services/db/agent-settings-db", () => ({
  agentSettingsDB: {
    getSettings: vi.fn().mockResolvedValue({}),
    getName: vi.fn().mockResolvedValue(""),
    setName: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../../../services/client/connection-service", () => ({
  ConnectionService: class {},
  connectionService: {
    get client() {
      return connState.client;
    },
    get myPubKeyB64() {
      return connState.client ? encodeHashToBase64((connState.client as any).myPubKey) : null;
    },
    // Undefined by default: render() then falls back to this.contacts (the
    // contactsDB-driven path under test) instead of the signal store.
    get unytStore() {
      return storeState.unytStore;
    },
    enqueueZomeCall: vi.fn(),
  },
}));

// Only the singleton is swapped: `toAgentPresence` is a pure narrowing of what
// `agentDataPresent` returned, so the component is tested against the real one.
vi.mock("../../../services/client/agent-status-service", async importActual => ({
  ...(await importActual<typeof import("../../../services/client/agent-status-service")>()),
  statusService: {
    agentDataPresent: agentDataPresentMock,
    validRecord: vi.fn().mockResolvedValue(true),
  },
}));

import "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import "@shoelace-style/shoelace/dist/components/input/input.js";
import "@shoelace-style/shoelace/dist/components/menu/menu.js";
import "@shoelace-style/shoelace/dist/components/menu-item/menu-item.js";
import "../select-contact";
import { encodeHashToBase64, decodeHashFromBase64 } from "@holochain/client";
import { getCopy } from "../../../copy/copy";

// sl-icon fetches SVGs against happy-dom's default origin; short-circuit the
// network with an always-404.
globalThis.fetch = (async () => new Response("", { status: 404 })) as any;

// happy-dom has no canvas 2D context; the identicon children paint onto a
// canvas during render, so give them an absorbing context stub.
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

// Real 39-byte agent hashes (0x84 0x20 0x24 prefix) so encodeHashToBase64
// yields "uhCAk…" keys that pass isHolochainAgentKey for real.
const agentKey = (fill: number) =>
  encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(fill)]));
const MY_PUBKEY = new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]);
const MY_B64 = encodeHashToBase64(MY_PUBKEY);
const ALICE_B64 = agentKey(1);
const BOB_B64 = agentKey(2);
const STRANGER_B64 = agentKey(9); // valid key, not in contacts
const ETH_ADDRESS = "0x" + "ab".repeat(20); // valid ethereum key

const fixtures = (): Contact[] => [
  { pubkey: ALICE_B64, name: "Alice", avatarType: "discs", avatarFile: null },
  { pubkey: BOB_B64, name: "Bob", avatarType: "discs", avatarFile: null, chain: "hot-bridge" },
];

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
  const el: any = document.createElement("select-contact");
  Object.assign(el, props);
  document.body.appendChild(el);
  await settle(el); // connectedCallback awaits updateContacts
  return el;
}

function captureSelections(el: HTMLElement): CustomEvent[] {
  const events: CustomEvent[] = [];
  el.addEventListener("contact-selected", e => events.push(e as CustomEvent));
  return events;
}

function menuItemValues(el: any): string[] {
  return Array.from(el.shadowRoot.querySelectorAll("sl-menu-item")).map(
    item => (item as Element).getAttribute("value") ?? ""
  );
}

/** Dispatch the sl-select a real <sl-menu> would emit for an item with `.value`. */
function selectMenuValue(el: any, value: string): void {
  const menu = el.shadowRoot.querySelector("sl-menu");
  menu.dispatchEvent(new CustomEvent("sl-select", { detail: { item: { value } } }));
}

/** Type into the trigger sl-input the way Shoelace reports it (sl-input event). */
function typeIntoTrigger(el: any, value: string): void {
  const input = el.shadowRoot.querySelector('sl-input[slot="trigger"]');
  (input as any).value = value;
  input.dispatchEvent(new CustomEvent("sl-input"));
}

/** The pasted key in full, under the field that shows only a slice of it. */
const fullKey = (el: any): Element | null =>
  el.shadowRoot.querySelector('[data-testid="unyt-recipient-full-key"]');

function holdLookups(): Array<(present: boolean) => void> {
  const answers: Array<(present: boolean) => void> = [];
  agentDataPresentMock.mockImplementation(() => new Promise(resolve => answers.push(resolve)));
  return answers;
}

function nameInlineContact(el: any, name: string): Element {
  const nameInput = el.shadowRoot.querySelector(".unfound-contact-row .contact-row sl-input");
  nameInput.value = name;
  nameInput.dispatchEvent(new CustomEvent("sl-input"));
  return nameInput;
}

beforeEach(() => {
  storeState.unytStore = undefined;
  contactsState.rows = fixtures() as unknown as Array<Record<string, unknown>>;
  connState.client = { myPubKey: MY_PUBKEY };
  openNetwork.value = "uhC0k-alliance-alpha";
  agentDataPresentMock.mockReset().mockResolvedValue(true);
  // Restored, not just cleared: a test that holds a read open would otherwise hold the next one's.
  getContactsMock.mockImplementation(async () => contactsState.rows.map(r => ({ ...r })));
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("select-contact list rendering (component)", () => {
  it("renders the contactsDB contacts as menu items with 'me' prepended", async () => {
    const el = await mount();

    expect(getContactsMock).toHaveBeenCalled();
    expect(menuItemValues(el)).toEqual([MY_B64, ALICE_B64, BOB_B64]);
    const text = el.shadowRoot.textContent;
    expect(text).toContain("Alice");
    expect(text).toContain("Bob");
    // Bob's bridged network is rendered as context on his row.
    expect(text).toContain("on hot-bridge");
  });

  it("internalOnly=true filters out bridged contacts and shows the internal-only note", async () => {
    const el = await mount({ internalOnly: true });

    // Bob (chain: hot-bridge) is excluded; 'me' (no chain) and Alice remain.
    expect(menuItemValues(el)).toEqual([MY_B64, ALICE_B64]);
    expect(el.contacts.map((c: Contact) => c.pubkey)).toEqual([MY_B64, ALICE_B64]);

    const note = el.shadowRoot.querySelector(".internal-only-note");
    expect(note).toBeTruthy();
    expect(note.textContent).toContain(getCopy("internal-contacts-note"));
  });

  it("filterByChain shows only that chain's contacts ('me' is tagged with the chain)", async () => {
    const el = await mount({ filterByChain: "hot-bridge" });

    expect(menuItemValues(el)).toEqual([MY_B64, BOB_B64]);
    const me = el.contacts.find((c: Contact) => c.pubkey === MY_B64);
    expect(me.chain).toBe("hot-bridge");
  });
});

describe("select-contact selection via menu (component)", () => {
  it("selecting a contact sets selectedPubkey and emits contact-selected twice (pre- and post-agent-check)", async () => {
    const el = await mount({ infrastructure: "holochain" });
    const events = captureSelections(el);

    selectMenuValue(el, ALICE_B64);
    await settle(el);

    expect(el.selectedPubkey).toBe(ALICE_B64);
    expect(events.map(e => e.detail)).toEqual([
      { pubkey: ALICE_B64, isFound: false, isSaved: true },
      { pubkey: ALICE_B64, isFound: true, isSaved: true },
    ]);
    // The holochain agent check ran against the decoded hash.
    expect(agentDataPresentMock).toHaveBeenCalledTimes(1);
    expect(agentDataPresentMock).toHaveBeenCalledWith(decodeHashFromBase64(ALICE_B64));
    // The trigger input now shows the contact's name.
    const input = el.shadowRoot.querySelector('sl-input[slot="trigger"]');
    expect((input as any).value).toBe("Alice");
  });

  it("selecting an invalid value is blocked: error toast, no event, no selection", async () => {
    const el = await mount();
    const events = captureSelections(el);

    selectMenuValue(el, "not-a-valid-pubkey");
    await settle(el);

    expect(el.selectedPubkey).toBeNull();
    expect(events).toHaveLength(0);
    expect(el.toastMessage).toEqual([
      getCopy("invalid-pubkey-selected"),
      getCopy("invalid-pubkey-selected"),
    ]);
    const toastEl = el.shadowRoot.querySelector("error-message");
    expect(toastEl).toBeTruthy();
    expect((toastEl as any).toastMessage).toEqual(el.toastMessage);
  });

  it("selecting a contact whose check could not complete does not report it as not found", async () => {
    agentDataPresentMock.mockResolvedValue(new Error("Client is not connected"));
    const el = await mount({ infrastructure: "holochain" });
    const events = captureSelections(el);

    selectMenuValue(el, ALICE_B64);
    await settle(el);

    expect(events.map(e => e.detail)).toEqual([
      { pubkey: ALICE_B64, isFound: false, isSaved: true },
      { pubkey: ALICE_B64, isFound: true, isSaved: true },
    ]);
    const warning = el.shadowRoot.querySelector(".inline-warning");
    expect(warning.textContent).toContain(getCopy("agent-check-unavailable"));
    expect(warning.textContent).not.toContain(getCopy("agent-not-found-on-network"));
  });
});

describe("select-contact typing a saved contact (component)", () => {
  it.each([
    ["name", "Alice"],
    ["pubkey", ALICE_B64],
  ])(
    "a saved contact typed by its exact %s whose agent is absent is not found",
    async (_, typed) => {
      agentDataPresentMock.mockResolvedValue(false);
      const el = await mount({ infrastructure: "holochain" });
      const events = captureSelections(el);

      typeIntoTrigger(el, typed);
      await settle(el);

      expect(agentDataPresentMock).toHaveBeenCalledWith(decodeHashFromBase64(ALICE_B64));
      expect(events.map(e => e.detail)).toEqual([
        { pubkey: ALICE_B64, isFound: false, isSaved: true },
        { pubkey: ALICE_B64, isFound: false, isSaved: true },
      ]);
      expect(el.shadowRoot.querySelector(".inline-warning").textContent).toContain(
        getCopy("agent-not-found-on-network")
      );
      expect(el.shadowRoot.querySelector(".status-icon.valid")).toBeNull();
    }
  );

  it("a saved contact typed by name whose agent is present is found once it has been checked", async () => {
    const el = await mount({ infrastructure: "holochain" });
    const events = captureSelections(el);

    typeIntoTrigger(el, "Alice");
    await settle(el);

    expect(agentDataPresentMock).toHaveBeenCalledWith(decodeHashFromBase64(ALICE_B64));
    expect(events.map(e => e.detail)).toEqual([
      { pubkey: ALICE_B64, isFound: false, isSaved: true },
      { pubkey: ALICE_B64, isFound: true, isSaved: true },
    ]);
    const trigger = el.shadowRoot.querySelector('sl-input[slot="trigger"]');
    expect((trigger as any).value).toBe("Alice");
    expect(el.shadowRoot.querySelector(".status-icon.valid")).toBeTruthy();
  });

  it("typing on past one contact's name keeps the list open", async () => {
    contactsState.rows.push({ pubkey: agentKey(12), name: "Al", avatarType: "discs" });
    const el = await mount({ infrastructure: "holochain" });

    typeIntoTrigger(el, "Al");
    await settle(el);
    typeIntoTrigger(el, "Ali");
    await settle(el);
    await new Promise(resolve => setTimeout(resolve, 600));

    expect(el.dropdownOpen).toBe(true);
  });
});

describe("select-contact manual pubkey entry (component)", () => {
  it("a valid unknown uhCAk key is accepted on the holochain branch (agent present)", async () => {
    const el = await mount({ infrastructure: "holochain" });
    const events = captureSelections(el);

    typeIntoTrigger(el, STRANGER_B64);
    await settle(el);

    expect(el.selectedPubkey).toBe(STRANGER_B64);
    expect(events.map(e => e.detail)).toEqual([
      { pubkey: STRANGER_B64, isFound: false, isSaved: false },
      { pubkey: STRANGER_B64, isFound: true, isSaved: false },
    ]);
    expect(agentDataPresentMock).toHaveBeenCalledWith(decodeHashFromBase64(STRANGER_B64));
    // The valid checkmark icon is shown once the agent check completed.
    expect(el.shadowRoot.querySelector(".status-icon.valid")).toBeTruthy();
    expect(el.shadowRoot.querySelector(".inline-warning")).toBeNull();
    expect(fullKey(el)?.textContent?.trim()).toBe(STRANGER_B64);
  });

  it("a valid uhCAk key whose agent is absent re-emits isFound:false and warns", async () => {
    agentDataPresentMock.mockResolvedValue(false);
    const el = await mount({ infrastructure: "holochain" });
    const events = captureSelections(el);

    typeIntoTrigger(el, STRANGER_B64);
    await settle(el);

    // Selection still happens (the key is syntactically valid)…
    expect(el.selectedPubkey).toBe(STRANGER_B64);
    expect(events.map(e => e.detail)).toEqual([
      { pubkey: STRANGER_B64, isFound: false, isSaved: false },
      { pubkey: STRANGER_B64, isFound: false, isSaved: false },
    ]);
    // …but the not-found warning is rendered and no valid checkmark appears.
    const warning = el.shadowRoot.querySelector(".inline-warning");
    expect(warning).toBeTruthy();
    expect(warning.textContent).toContain(getCopy("agent-not-found-on-network"));
    expect(warning.textContent).not.toContain(getCopy("agent-check-unavailable"));
    expect(el.shadowRoot.querySelector(".status-icon.valid")).toBeNull();
  });

  /**
   * `agentDataPresent` reports a failed lookup by returning an `Error` rather than
   * throwing it, so a check that could not run and an agent that is genuinely not
   * there arrive as different values. Under zero arc the check is a remote fetch on
   * every call, which makes "could not ask" the ordinary case rather than the rare one.
   */
  it("a lookup that could not complete says so, instead of reporting the agent absent", async () => {
    agentDataPresentMock.mockResolvedValue(new Error("Client is not connected"));
    const el = await mount({ infrastructure: "holochain" });
    const events = captureSelections(el);

    typeIntoTrigger(el, STRANGER_B64);
    await settle(el);

    const warning = el.shadowRoot.querySelector(".inline-warning");
    expect(warning).toBeTruthy();
    expect(warning.textContent).toContain(getCopy("agent-check-unavailable"));
    expect(warning.textContent).not.toContain(getCopy("agent-not-found-on-network"));
    // Not knowing must not block the action the way a definitive absence does.
    expect(events.map(e => e.detail)).toEqual([
      { pubkey: STRANGER_B64, isFound: false, isSaved: false },
      { pubkey: STRANGER_B64, isFound: true, isSaved: false },
    ]);
    // Nor may it claim the agent was found.
    expect(el.shadowRoot.querySelector(".status-icon.valid")).toBeNull();
  });

  it("logs a check that did not complete without the agent key", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    agentDataPresentMock.mockResolvedValue(new Error(`No answer about ${STRANGER_B64}`));
    const el = await mount({ infrastructure: "holochain" });

    typeIntoTrigger(el, STRANGER_B64);
    await settle(el);

    expect(warn).toHaveBeenCalledWith("An agent presence check did not complete:", "Error");
    expect(warn.mock.calls.flat().filter(arg => String(arg).includes(STRANGER_B64))).toEqual([]);
  });

  it("logs a key that does not decode without the key", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { decodeHashFromBase64: decode } =
      await vi.importActual<typeof import("@holochain/client")>("@holochain/client");
    onTestFinished(() => {
      vi.mocked(decodeHashFromBase64).mockImplementation(decode);
      error.mockRestore();
    });
    vi.mocked(decodeHashFromBase64).mockImplementation(hash => {
      if (hash === STRANGER_B64) throw new TypeError("malformed base64.");
      return decode(hash);
    });
    const el = await mount({ infrastructure: "holochain" });

    typeIntoTrigger(el, STRANGER_B64);
    await settle(el);

    expect(error).toHaveBeenCalledWith(
      "An agent key passed the shape test but did not decode:",
      expect.any(TypeError)
    );
    expect(error.mock.calls.flat().filter(arg => String(arg).includes(STRANGER_B64))).toEqual([]);
  });

  it("a lookup that throws is also a check that did not complete", async () => {
    agentDataPresentMock.mockRejectedValue(new Error("conductor is not up yet"));
    const el = await mount({ infrastructure: "holochain" });
    const events = captureSelections(el);

    typeIntoTrigger(el, STRANGER_B64);
    await settle(el);

    const warning = el.shadowRoot.querySelector(".inline-warning");
    expect(warning.textContent).toContain(getCopy("agent-check-unavailable"));
    expect(warning.textContent).not.toContain(getCopy("agent-not-found-on-network"));
    expect(events.map(e => e.detail)).toEqual([
      { pubkey: STRANGER_B64, isFound: false, isSaved: false },
      { pubkey: STRANGER_B64, isFound: true, isSaved: false },
    ]);
  });

  /**
   * A transfer modal skips the network check for a pubkey that is not a known contact on
   * this network. That path renders as if the address were fine while still reporting
   * `isFound: false`, which is what these modals have always done. Pinned because the
   * three-outcome refactor runs straight through it and could quietly flip either half.
   */
  it("a transfer modal skips the check, showing no warning but still reporting isFound:false", async () => {
    const el = await mount({
      infrastructure: "holochain",
      transferModalMode: true,
      filterByChain: "hot-bridge",
    });
    const events = captureSelections(el);

    typeIntoTrigger(el, STRANGER_B64);
    await settle(el);

    // Skipped, not answered: no zome call and no warning of either kind.
    expect(agentDataPresentMock).not.toHaveBeenCalled();
    expect(el.shadowRoot.querySelector(".inline-warning")).toBeNull();
    expect(events.map(e => e.detail)).toEqual([
      { pubkey: STRANGER_B64, isFound: false, isSaved: false },
      { pubkey: STRANGER_B64, isFound: false, isSaved: false },
    ]);
    expect(el.dropdownOpen).toBe(false);
  });

  it("a key's answer says nothing about a key typed while it ran", async () => {
    const answers = holdLookups();
    const el = await mount({ infrastructure: "holochain" });
    const events = captureSelections(el);
    const typedSecond = agentKey(10);

    typeIntoTrigger(el, STRANGER_B64);
    await settle(el);
    typeIntoTrigger(el, typedSecond);
    await settle(el);
    answers[1]!(false);
    await settle(el);
    answers[0]!(true);
    await settle(el);

    expect(el.selectedPubkey).toBe(typedSecond);
    expect(events.map(e => e.detail)).toEqual([
      { pubkey: STRANGER_B64, isFound: false, isSaved: false },
      { pubkey: typedSecond, isFound: false, isSaved: false },
      { pubkey: typedSecond, isFound: false, isSaved: false },
    ]);
    expect(el.shadowRoot.querySelector(".inline-warning").textContent).toContain(
      getCopy("agent-not-found-on-network")
    );
  });

  it("a picker taken off the screen while its check runs reports no answer", async () => {
    const answers = holdLookups();
    const el = await mount({ infrastructure: "holochain" });
    const events = captureSelections(el);

    typeIntoTrigger(el, STRANGER_B64);
    await settle(el);
    el.remove();
    answers[0]!(true);
    await settle(el);

    expect(events.map(e => e.detail)).toEqual([
      { pubkey: STRANGER_B64, isFound: false, isSaved: false },
    ]);
  });

  it("an invalid string clears the selection, emits pubkey:null, and shows the inline danger", async () => {
    const el = await mount({ infrastructure: "holochain" });
    const events = captureSelections(el);

    typeIntoTrigger(el, "definitely-not-a-key");
    await settle(el);

    expect(el.selectedPubkey).toBeNull();
    expect(events).toHaveLength(1);
    expect(events[0]!.detail).toEqual({ pubkey: null, isFound: false, isSaved: false });
    expect(agentDataPresentMock).not.toHaveBeenCalled();
    // No contact matches the garbage, so the unfound branch renders the
    // agent-key-not-found danger note.
    const danger = el.shadowRoot.querySelector(".inline-danger");
    expect(danger).toBeTruthy();
    expect(danger.textContent).toContain(getCopy("agent-key-not-found"));
    expect(fullKey(el)).toBeNull();
  });

  it("infrastructure branches: holochain rejects an ethereum address; ethereum accepts it without a holochain lookup", async () => {
    // holochain branch: the eth address passes validatePubkey (so it selects)
    // but is not a holochain key → agent not found.
    const hc = await mount({ infrastructure: "holochain" });
    const hcEvents = captureSelections(hc);
    typeIntoTrigger(hc, ETH_ADDRESS);
    await settle(hc);
    expect(hc.selectedPubkey).toBe(ETH_ADDRESS);
    expect(hcEvents[hcEvents.length - 1]!.detail).toEqual({
      pubkey: ETH_ADDRESS,
      isFound: false,
      isSaved: false,
    });
    expect(agentDataPresentMock).not.toHaveBeenCalled();
    expect(hc.shadowRoot.querySelector(".inline-warning")).toBeTruthy();

    // ethereum branch: same address is found purely by key shape — no zome call.
    const eth = await mount({ infrastructure: "ethereum" });
    const ethEvents = captureSelections(eth);
    typeIntoTrigger(eth, ETH_ADDRESS);
    await settle(eth);
    expect(ethEvents[ethEvents.length - 1]!.detail).toEqual({
      pubkey: ETH_ADDRESS,
      isFound: true,
      isSaved: false,
    });
    expect(agentDataPresentMock).not.toHaveBeenCalled();
    expect(eth.shadowRoot.querySelector(".inline-warning")).toBeNull();
  });
});

describe("select-contact inline add (component)", () => {
  it("inlineAdd=true: naming the unknown pubkey and clicking add saves via contactsDB.addContact and selects it", async () => {
    const el = await mount({ inlineAdd: true, infrastructure: "holochain" });
    typeIntoTrigger(el, STRANGER_B64);
    await settle(el);

    // The inline-add affordance appears: a name field + the add button,
    // enabled because the agent check completed.
    const nameInput = el.shadowRoot.querySelector(".unfound-contact-row .contact-row sl-input");
    expect(nameInput).toBeTruthy();
    expect(nameInput.getAttribute("placeholder")).toBe(getCopy("enter-name-for-contact"));
    const addBtn = el.shadowRoot.querySelector("#add-contact-button");
    expect(addBtn).toBeTruthy();
    expect(addBtn.hasAttribute("disabled")).toBe(false);

    const events = captureSelections(el);

    nameInlineContact(el, "Carol");
    (addBtn as HTMLElement).click();
    await settle(el);

    expect(addContactMock).toHaveBeenCalledTimes(1);
    expect(addContactMock).toHaveBeenCalledWith({
      pubkey: STRANGER_B64,
      name: "Carol",
      chain: undefined,
      updatedAt: expect.any(Number),
    });
    expect(el.selectedPubkey).toBe(STRANGER_B64);
    expect(events).toHaveLength(1);
    expect(events[0]!.detail).toEqual({ pubkey: STRANGER_B64, isFound: true, isSaved: true });
    // The refreshed list now contains the new contact and the trigger shows its name.
    expect(menuItemValues(el)).toContain(STRANGER_B64);
    const trigger = el.shadowRoot.querySelector('sl-input[slot="trigger"]');
    expect((trigger as any).value).toBe("Carol");
    expect(el.dropdownOpen).toBe(false);
  });

  it("a contact saved before its agent check has answered is not reported found", async () => {
    const answers = holdLookups();
    const el = await mount({ inlineAdd: true, infrastructure: "holochain" });
    typeIntoTrigger(el, STRANGER_B64);
    await settle(el);
    const events = captureSelections(el);

    // Enter, because the add button stays disabled until the check answers.
    nameInlineContact(el, "Carol").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await settle(el);

    expect(addContactMock).toHaveBeenCalledTimes(1);
    expect(events.map(e => e.detail)).toEqual([
      { pubkey: STRANGER_B64, isFound: false, isSaved: true },
    ]);

    answers[0]!(true);
    await settle(el);

    expect(events[events.length - 1]!.detail).toEqual({
      pubkey: STRANGER_B64,
      isFound: true,
      isSaved: true,
    });
    expect(el.dropdownOpen).toBe(false);
  });

  it("a contact saved elsewhere whose list will not reload is left unchecked", async () => {
    const el = await mount({ infrastructure: "holochain" });
    typeIntoTrigger(el, STRANGER_B64);
    await settle(el);
    expect(el.shadowRoot.querySelector(".status-icon.valid")).toBeTruthy();
    const events = captureSelections(el);
    getContactsMock.mockRejectedValueOnce(new Error("the list read failed"));

    await expect(el.selectSaved(agentKey(13), () => true)).rejects.toThrow("the list read failed");
    await settle(el);

    expect(events).toEqual([]);
    expect(el.shadowRoot.querySelector(".status-icon.valid")).toBeNull();
  });

  it("a document-level contact-saved event refreshes the list and swaps a selected raw pubkey for the saved name", async () => {
    const el = await mount({ infrastructure: "holochain" });
    typeIntoTrigger(el, STRANGER_B64);
    await settle(el);
    expect(el.selectedPubkey).toBe(STRANGER_B64);
    expect(menuItemValues(el)).not.toContain(STRANGER_B64);

    // Another surface (e.g. the contacts modal) saved the contact and
    // announced it on document — the dropdown must pick it up.
    contactsState.rows.push({ pubkey: STRANGER_B64, name: "Dave" });
    document.dispatchEvent(new CustomEvent("contact-saved", { detail: { pubkey: STRANGER_B64 } }));
    await settle(el);

    expect(el.contacts.map((c: Contact) => c.pubkey)).toContain(STRANGER_B64);
    expect(menuItemValues(el)).toContain(STRANGER_B64);
    const trigger = el.shadowRoot.querySelector('sl-input[slot="trigger"]');
    expect((trigger as any).value).toBe("Dave");
  });
});

describe("select-contact internalOnly bridged-contact blocking (component)", () => {
  it("typing a bridged contact's pubkey under internalOnly emits isFound:false and shows the bridged warning", async () => {
    const el = await mount({ internalOnly: true, infrastructure: "holochain" });
    const events = captureSelections(el);

    // Bob is a saved contact on a bridged network; he's filtered from the
    // visible list but his pubkey can still be pasted.
    typeIntoTrigger(el, BOB_B64);
    await settle(el);

    expect(el.selectedPubkey).toBe(BOB_B64);
    const last = events[events.length - 1]!;
    expect(last.detail).toEqual({ pubkey: BOB_B64, isFound: false, isSaved: false });
    const warning = el.shadowRoot.querySelector(".inline-warning");
    expect(warning).toBeTruthy();
    expect(warning.textContent).toContain(getCopy("cannot-select-bridged-contact"));
    // The dropdown was force-closed for the bridged selection.
    expect(el.dropdownOpen).toBe(false);
  });
});

describe("select-contact announces the contacts it writes", () => {
  it("announces an inline add, so a list held elsewhere reloads", async () => {
    const el = await mount({ inlineAdd: true });
    el.selectedPubkey = STRANGER_B64;
    el.newContactName = "Dana";
    let announcements = 0;
    const handler = () => (announcements += 1);
    document.addEventListener("contacts-changed", handler);

    await el._submitNewContact();

    expect(announcements).toBe(1);
    document.removeEventListener("contacts-changed", handler);
  });

  it("says nothing when the write did not happen", async () => {
    const el = await mount({ inlineAdd: true });
    el.selectedPubkey = STRANGER_B64;
    el.newContactName = "Dana";
    addContactMock.mockResolvedValueOnce(false);
    let announcements = 0;
    const handler = () => (announcements += 1);
    document.addEventListener("contacts-changed", handler);

    await el._submitNewContact();

    expect(announcements).toBe(0);
    document.removeEventListener("contacts-changed", handler);
  });
});

describe("select-contact and the app wide contacts signal", () => {
  /**
   * The signal's answer. It carries no value network of its own and replays a cached list when it
   * is watched again, so it can be answering for a network the app has left. Nothing in the
   * contacts render path may consult it.
   */
  const storeHolding = (rows: Contact[]) => ({
    contacts: { get: () => ({ status: "completed", value: rows }) },
  });

  it("does not fall back to the signal on a network the user has no contacts on", async () => {
    // The most ordinary shape of the bug: beta is a network the user knows nobody on, so its own
    // read truthfully answers with nothing and an empty list is the very thing a cache is
    // tempting to fill in. The signal still holds alpha's.
    storeState.unytStore = storeHolding(fixtures());
    contactsState.rows = [];
    openNetwork.value = "uhC0k-alliance-beta";

    // `hideMyContact` so the list is genuinely empty: otherwise the synthesised "me" row keeps it
    // non-empty and an empty-list fallback would never be reached.
    const el = await mount({ hideMyContact: true });

    expect(el._heldScope.resolved).toBe(true);
    expect(menuItemValues(el)).not.toContain(ALICE_B64);
    expect(menuItemValues(el)).not.toContain(BOB_B64);
  });

  it("does not fall back to the signal before its own read has answered", async () => {
    storeState.unytStore = storeHolding(fixtures());
    // No read has landed, so the component has established nothing and the signal is the only
    // list there is. Reaching for it would put a list of unknown provenance on screen as though
    // this network had answered with it.
    getContactsMock.mockImplementation(() => new Promise(() => {}));

    const el = await mount();

    expect(el._heldScope.resolved).toBe(false);
    expect(menuItemValues(el)).not.toContain(ALICE_B64);
  });

  it("does not show the network the app left once this one's read has answered", async () => {
    // The store was filled while alpha was open and carries no value network of its own, so it
    // still answers with alpha's contacts after the app has moved to beta.
    storeState.unytStore = storeHolding(fixtures());
    contactsState.rows = [
      { pubkey: STRANGER_B64, name: "Dana", avatarType: "discs", avatarFile: null },
    ] as unknown as Array<Record<string, unknown>>;
    openNetwork.value = "uhC0k-alliance-beta";

    const el = await mount();

    // Beta's own read has landed, so beta's contacts are known and are the only ones that may
    // show. Alpha's are a different network's, whatever the store still holds.
    expect(el._heldScope.resolved).toBe(true);
    expect(menuItemValues(el)).toContain(STRANGER_B64);
    expect(menuItemValues(el)).not.toContain(ALICE_B64);
    expect(menuItemValues(el)).not.toContain(BOB_B64);
  });
});

describe("select-contact across a network switch (component)", () => {
  it("renders none of the previous network's contacts on the first render after a switch", async () => {
    const el = await mount();
    expect(menuItemValues(el)).toEqual([MY_B64, ALICE_B64, BOB_B64]);

    // The app is now in another value network, and this component's reload has not landed.
    openNetwork.value = "uhC0k-alliance-beta";
    el.requestUpdate();
    await settle(el);

    expect(menuItemValues(el)).toEqual([]);
    expect(el.shadowRoot.textContent).not.toContain("Alice");
    expect(el.shadowRoot.textContent).not.toContain("Bob");
  });

  it("typing a previous network's contact name after a switch selects nothing", async () => {
    const el = await mount();
    const events = captureSelections(el);

    openNetwork.value = "uhC0k-alliance-beta";
    typeIntoTrigger(el, "Alice");
    await settle(el);

    expect(events.filter(e => e.detail.isSaved)).toEqual([]);
    expect(el.selectedPubkey).not.toBe(ALICE_B64);
  });

  it("serves the new network's contacts once its reload lands", async () => {
    const el = await mount();

    openNetwork.value = "uhC0k-alliance-beta";
    contactsState.rows = [
      { pubkey: STRANGER_B64, name: "Dana", avatarType: "discs", avatarFile: null },
    ];
    await el.updateContacts();
    await settle(el);

    expect(menuItemValues(el)).toEqual([MY_B64, STRANGER_B64]);
    expect(el.shadowRoot.textContent).not.toContain("Alice");
  });
});

describe("select-contact inline add against an address already saved", () => {
  it("still selects the saved contact when the list reload afterwards fails", async () => {
    const el = await mount({ inlineAdd: true });
    const events = captureSelections(el);
    el.selectedPubkey = STRANGER_B64;
    el.newContactName = "Dana";
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    getContactsMock.mockRejectedValueOnce(new Error("the list read failed"));

    await el._submitNewContact();

    // The contact is written; only the reload after it failed. Dropping the selection would strand
    // the transfer flow that asked for it.
    expect(addContactMock).toHaveBeenCalledTimes(1);
    expect(events.map(e => e.detail.isSaved)).toContain(true);
    expect(el.selectedPubkey).toBe(STRANGER_B64);
    errorSpy.mockRestore();
  });

  it("renames the saved contact rather than claiming a save that changed nothing", async () => {
    const el = await mount({ inlineAdd: true });
    el.selectedPubkey = ALICE_B64;
    el.newContactName = "Alice Renamed";

    await el._submitNewContact();

    // addContact would have returned false and written nothing, while the picker still told the
    // transfer flow the contact was saved under the name the user typed.
    expect(addContactMock).not.toHaveBeenCalled();
    expect(updateContactMock).toHaveBeenCalledTimes(1);
    expect(contactsState.rows.find(r => r["pubkey"] === ALICE_B64)!["name"]).toBe("Alice Renamed");
  });
});

describe("select-contact never claims the user has nobody on a chain", () => {
  /** The transfer screens hide "me", so a chain with nobody on it really does render empty. */
  const bridged = { filterByChain: "hot-bridge", transferModalMode: true, hideMyContact: true };

  it("does not say so, and leaves the field usable, before the list has answered", async () => {
    // Every read hangs, so the held list is the same empty array a chain with nobody produces.
    const held: (() => void)[] = [];
    getContactsMock.mockImplementation(() => new Promise(resolve => held.push(() => resolve([]))));

    const el = await mount(bridged);
    await settle(el);

    expect(el._heldScope.resolved).toBe(false);
    expect(el.shadowRoot.textContent).not.toContain(getCopy("no-contacts-registered-prefix"));
    // The claim also disabled the one field the user would use to act on it.
    const input = el.shadowRoot.querySelector('sl-input[slot="trigger"]');
    expect(input?.hasAttribute("disabled")).toBe(false);

    held.forEach(release => release());
    await settle(el);

    // Once the chain has genuinely answered nobody, saying so is a fact.
    expect(el._heldScope.resolved).toBe(true);
    expect(el.shadowRoot.textContent).toContain(getCopy("no-contacts-registered-prefix"));
  });

  it("stops saying so once the app moves to another value network", async () => {
    contactsState.rows = [];
    const el = await mount(bridged);
    await settle(el);
    expect(el.shadowRoot.textContent).toContain(getCopy("no-contacts-registered-prefix"));

    openNetwork.value = "uhC0k-alliance-beta";
    el.requestUpdate();
    await settle(el);

    expect(el.shadowRoot.textContent).not.toContain(getCopy("no-contacts-registered-prefix"));
  });
});

/**
 * happy-dom never routes an event through a <slot>: its composedPath walks parentNode and shadow
 * hosts only. Every Shoelace listener that sits on a slot therefore never runs here, which is the
 * dropdown's own trigger keys and Escape, and the menu's arrows, Enter and click. These tests pin
 * what the search field does with a key before Shoelace sees it; the keys inside the list are
 * Shoelace's and need a real engine.
 */
describe("select-contact keyboard", () => {
  const ROB_104 = agentKey(21);
  const ROB_117 = agentKey(22);
  const ROBYN = agentKey(23);

  beforeEach(() => {
    contactsState.rows = [
      { pubkey: ROB_104, name: "Rob 104", avatarType: "discs", avatarFile: null },
      { pubkey: ROB_117, name: "Rob 117", avatarType: "discs", avatarFile: null },
      { pubkey: ROBYN, name: "Robyn Ash", avatarType: "discs", avatarFile: null },
    ];
  });

  /** The text field inside the trigger sl-input, which is where a typed key lands. */
  function searchField(el: any): HTMLInputElement {
    return el.shadowRoot
      .querySelector('sl-input[slot="trigger"]')
      .shadowRoot.querySelector("input");
  }

  function dropdown(el: any): any {
    return el.shadowRoot.querySelector("sl-dropdown");
  }

  function press(target: EventTarget, key: string): KeyboardEvent {
    const event = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    target.dispatchEvent(event);
    return event;
  }

  /** The contact the keyboard is on, by its pubkey, or null when focus is outside the list. */
  function focusedContact(el: any): string | null {
    const active = el.shadowRoot.activeElement;
    return active?.tagName === "SL-MENU-ITEM" ? active.getAttribute("value") : null;
  }

  it("a space typed in the search never reaches the dropdown, which would cancel it, and the spaced text filters", async () => {
    const el = await mount({ hideMyContact: true });
    searchField(el).focus();
    await dropdown(el).show();
    const reachedDropdown = vi.fn();
    dropdown(el).addEventListener("keydown", reachedDropdown);

    const space = press(searchField(el), " ");
    typeIntoTrigger(el, "Rob 1");
    await settle(el);

    expect(reachedDropdown).not.toHaveBeenCalled();
    expect(space.defaultPrevented).toBe(false);
    expect(menuItemValues(el)).toEqual([ROB_104, ROB_117]);
  });

  it("ArrowDown in the search opens the list on its first contact", async () => {
    const el = await mount({ hideMyContact: true });
    searchField(el).focus();

    const down = press(searchField(el), "ArrowDown");

    await vi.waitFor(() => expect(focusedContact(el)).toBe(ROB_104));
    expect(dropdown(el).open).toBe(true);
    expect(down.defaultPrevented).toBe(true);
  });

  it("ArrowUp in the search starts on the last contact", async () => {
    const el = await mount({ hideMyContact: true });
    searchField(el).focus();

    press(searchField(el), "ArrowUp");

    await vi.waitFor(() => expect(focusedContact(el)).toBe(ROBYN));
  });

  it("the arrows leave focus in the search when no contact matches", async () => {
    const el = await mount({ hideMyContact: true });
    searchField(el).focus();
    typeIntoTrigger(el, "Zed");
    await settle(el);

    press(searchField(el), "ArrowDown");
    await settle(el);

    expect(focusedContact(el)).toBeNull();
    expect(el.shadowRoot.activeElement).toBe(
      el.shadowRoot.querySelector('sl-input[slot="trigger"]')
    );
  });

  /** happy-dom has no `:focus-within`, so the dialog's focus trap takes focus out of the picker on
   * every focus change. This reads only what each Escape closes. */
  it("Escape in the search closes the list and not the dialog holding the picker, and the next Escape does", async () => {
    const dialog: any = document.createElement("sl-dialog");
    const el: any = document.createElement("select-contact");
    el.hideMyContact = true;
    dialog.appendChild(el);
    document.body.appendChild(dialog);
    await settle(el);
    await dialog.show();
    await dropdown(el).show();

    press(searchField(el), "Escape");

    await vi.waitFor(() => expect(dropdown(el).open).toBe(false));
    expect(dialog.open).toBe(true);

    press(searchField(el), "Escape");

    await vi.waitFor(() => expect(dialog.open).toBe(false));
  });
});
