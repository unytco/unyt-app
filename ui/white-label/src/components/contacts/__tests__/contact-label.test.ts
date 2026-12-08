import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Component tests for <contact-label> (happy-dom).
 *
 * What is under test is where the label gets a name and a role from. The app wide contacts signal carries no
 * value network of its own and replays a cached list when it is watched again, so it can answer
 * for a network the app has left. Only the scoped read may name a contact.
 */

const { openNetwork, rows, signal, connState, readContactsMock, getSettingsMock } = vi.hoisted(
  () => {
    const openNetwork = { value: "alpha" as string | undefined };
    const rows: Record<string, { pubkey: string; name: string }[]> = {};
    /** What the app wide contacts and agent-settings signals are currently answering with. */
    const signal = {
      contacts: [] as { pubkey: string; name: string }[],
      agentSettings: [{}] as Record<string, unknown>[],
    };
    const connState = { myPubKey: new Uint8Array() };
    return {
      openNetwork,
      rows,
      signal,
      connState,
      readContactsMock: vi.fn(async () => ({
        valueNetwork: openNetwork.value,
        contacts: rows[openNetwork.value ?? ""] ?? [],
      })),
      getSettingsMock: vi.fn().mockResolvedValue({}),
    };
  }
);

vi.mock("../../../services/client/current-value-network", () => ({
  currentValueNetwork: async () => openNetwork.value,
  valueNetworkNow: () => openNetwork.value,
  valueNetworksKnown: () => true,
  installedValueNetworks: async () => new Set([openNetwork.value].filter(Boolean)),
  currentNetwork: () => undefined,
}));

vi.mock("../../../services/db/contacts-db", () => ({
  contactsDB: { readContacts: readContactsMock },
}));

vi.mock("../../../services/db/agent-settings-db", () => ({
  agentSettingsDB: { getSettings: getSettingsMock },
}));

vi.mock("../../../services", () => ({
  connectionService: {
    get client() {
      return { myPubKey: connState.myPubKey };
    },
    unytStore: {
      contacts: { get: () => ({ status: "completed", value: signal.contacts }) },
      lanes: { get: () => ({ status: "completed", value: [] }) },
      // An empty list stands for the signal not having answered, which is what a label
      // sees before the first fetch lands and again while a reconnect replaces the store.
      agentSettings: {
        get: () =>
          signal.agentSettings.length > 0
            ? { status: "completed", value: signal.agentSettings }
            : { status: "pending" },
      },
    },
    weaveClient: undefined,
    enqueueZomeCall: vi.fn(),
  },
  statusService: {
    agentDataPresent: vi.fn().mockResolvedValue(true),
    validRecord: vi.fn().mockResolvedValue(true),
  },
}));

import "../contact-label";
import { encodeHashToBase64 } from "@holochain/client";
import { syncStateService } from "../../../services/client/sync-state-service";

// happy-dom has no canvas 2D context; <identicon-component> paints onto one during render.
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

if (!(globalThis.Element.prototype as any).animate) {
  (globalThis.Element.prototype as any).animate = () => ({
    addEventListener: (type: string, cb: () => void) => {
      if (type === "finish") setTimeout(cb, 0);
    },
    removeEventListener: () => {},
    cancel: () => {},
    finished: Promise.resolve(),
  });
}
if (!(globalThis.Element.prototype as any).getAnimations) {
  (globalThis.Element.prototype as any).getAnimations = () => [];
}

const agentKey = (fill: number) =>
  encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(fill)]));
const ALICE = agentKey(1);
const DANA = agentKey(2);
const ME = new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]);

function flush(): Promise<void> {
  return new Promise(r => setTimeout(r, 0));
}

// The label chains two awaits inside its own load before it sets `contact`, and the first mount in
// a file also pays module init, so settle drains several rounds rather than a fixed two.
async function settle(el: any): Promise<void> {
  for (let round = 0; round < 6; round++) {
    await flush();
    await el.updateComplete;
  }
}

async function mount(pubkey: string): Promise<any> {
  const el: any = document.createElement("contact-label");
  el.pubkey = pubkey;
  document.body.appendChild(el);
  await settle(el);
  // The label's last render can land before its read does, and a read that names no contact
  // leaves `contact` null, which is no change and so schedules nothing. Render once more so what
  // is asserted is the settled output rather than whatever was on screen mid load.
  el.requestUpdate();
  await settle(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
  openNetwork.value = "alpha";
  rows["alpha"] = [{ pubkey: ALICE, name: "Alice" }];
  rows["beta"] = [{ pubkey: DANA, name: "Dana" }];
  signal.contacts = rows["alpha"]!;
  signal.agentSettings = [{}];
  connState.myPubKey = ME;
  readContactsMock.mockClear();
  getSettingsMock.mockClear();
});

describe("contact-label", () => {
  it("names a contact this value network holds", async () => {
    const el = await mount(ALICE);

    expect(el.shadowRoot.textContent).toContain("Alice");
  });

  it("drops a deleted contact's name without the element being recreated", async () => {
    const el = await mount(ALICE);
    expect(el.shadowRoot.textContent).toContain("Alice");

    // Deleted from somewhere else on screen. This element is not recreated and its pubkey has not
    // changed, so the announcement is the only thing that can tell it.
    rows["alpha"] = [];
    document.dispatchEvent(new CustomEvent("contacts-changed"));
    await settle(el);

    expect(el.shadowRoot.textContent).not.toContain("Alice");
  });

  it("stops listening once it is off the screen", async () => {
    const el = await mount(ALICE);
    el.remove();
    await flush();
    const before = readContactsMock.mock.calls.length;

    document.dispatchEvent(new CustomEvent("contacts-changed"));
    await flush();

    // A label that is gone must not go on re-reading, or one announcement pays for every label
    // the user ever scrolled past.
    expect(readContactsMock.mock.calls.length).toBe(before);
  });

  it("reloads through its own scoped read, so an announcement cannot carry another network in", async () => {
    openNetwork.value = "beta";
    const el = await mount(DANA);
    expect(el.shadowRoot.textContent).toContain("Dana");

    // Alpha gains a contact under this element's pubkey and the signal still answers for alpha.
    // The reload is beta's, so neither can reach the screen.
    rows["alpha"] = [{ pubkey: DANA, name: "Dana on alpha" }];
    signal.contacts = rows["alpha"];
    document.dispatchEvent(new CustomEvent("contacts-changed"));
    await settle(el);

    expect(el.shadowRoot.textContent).toContain("Dana");
    expect(el.shadowRoot.textContent).not.toContain("Dana on alpha");
  });

  it("withdraws the name it holds once the app moves to another network", async () => {
    const el = await mount(ALICE);
    expect(el.shadowRoot.textContent).toContain("Alice");

    openNetwork.value = "beta";
    el.requestUpdate();
    await settle(el);

    // Alpha's list says nothing about beta, so the name it named is withdrawn rather than carried
    // across, even though the label still holds it.
    expect(el._heldScope.resolved).toBe(false);
    expect(el.shadowRoot.textContent).not.toContain("Alice");
  });

  it("keeps naming a contact this network holds while the signal answers for another", async () => {
    // The inverse leak: the signal still lists alpha's contacts, and Dana is absent from it
    // because she is beta's. Retiring her on that evidence blanks a name beta really holds.
    openNetwork.value = "beta";
    signal.contacts = rows["alpha"]!;

    const el = await mount(DANA);

    expect(el._heldScope.resolved).toBe(true);
    expect(el.shadowRoot.textContent).toContain("Dana");
  });

  it("takes the agent's own name off the shared signal rather than the settings store", async () => {
    // A screen carries dozens of labels and each one asked its own load three times over.
    // The settings store's read migrates and writes back, so every one of them was a
    // read-write transaction on a single object store, serialised behind all the others,
    // before a table could be laid out.
    signal.agentSettings = [{ name: "Zoe" }];
    getSettingsMock.mockResolvedValue({ name: "the settings store's own answer" });

    const el = await mount(encodeHashToBase64(ME));

    expect(el.setName).toBe("Zoe");
    expect(el.shadowRoot.textContent).toContain("Zoe");
    expect(getSettingsMock).not.toHaveBeenCalled();
  });

  it("keeps the name it holds while the signal has yet to answer", async () => {
    // A reconnect puts the signal back to pending, and a label that blanked its own name
    // on that would flash the placeholder at everyone who has one on screen.
    signal.agentSettings = [{ name: "Zoe" }];
    const el = await mount(encodeHashToBase64(ME));
    expect(el.setName).toBe("Zoe");

    signal.agentSettings = [];
    document.dispatchEvent(new CustomEvent("contacts-changed"));
    await settle(el);

    expect(el.setName).toBe("Zoe");
    expect(el.shadowRoot.textContent).toContain("Zoe");
  });

  it("offers agent settings on the user's own key rather than naming it as a contact", async () => {
    // `_updateContactInfo` synthesises a row for the user's own key so a name exists, but naming
    // it takes the branch with no way into agent settings.
    const me = encodeHashToBase64(ME);

    const el = await mount(me);

    expect(el.shadowRoot.querySelector("sl-dropdown")).toBeTruthy();
  });

  it("does not name a contact from the network the app left", async () => {
    // The signal was filled on alpha and still answers with Alice. The app is in beta, whose own
    // read has landed and does not have her, so she is not this network's contact to name.
    openNetwork.value = "beta";

    const el = await mount(ALICE);

    expect(el._heldScope.resolved).toBe(true);
    expect(el.shadowRoot.textContent).not.toContain("Alice");
  });
});

describe("contact-label: the HOT Reserve role", () => {
  const RESERVE_ROLE = "HOT Reserve";

  function nameReserver(pub_key: string | null): void {
    syncStateService.state.set({
      ...syncStateService.state.get(),
      globalDefinition: {
        lane_def: {
          special_agents: { reserver: pub_key && { pub_key, address_book_data: {} } },
        },
      } as any,
    });
  }

  afterEach(() => nameReserver(null));

  it("marks the key the global lane names as its reserver, and no other", async () => {
    nameReserver(DANA);

    const reserver = await mount(DANA);
    const other = await mount(ALICE);

    expect(reserver.shadowRoot.querySelector(".bridging-agent")?.textContent).toBe(RESERVE_ROLE);
    expect(other.shadowRoot.textContent).not.toContain(RESERVE_ROLE);
  });

  it("marks no key on a network that names no reserver", async () => {
    nameReserver(null);

    const el = await mount(DANA);

    expect(el.shadowRoot.textContent).not.toContain(RESERVE_ROLE);
  });
});
