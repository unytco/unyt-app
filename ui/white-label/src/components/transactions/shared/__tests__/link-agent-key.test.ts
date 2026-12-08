import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { rows, openNetwork, readContactsMock } = vi.hoisted(() => {
  const rows = { contacts: [] as { pubkey: string; name: string }[] };
  const openNetwork = { value: "alpha" };
  return {
    rows,
    openNetwork,
    readContactsMock: vi.fn(async () => ({
      valueNetwork: openNetwork.value,
      contacts: rows.contacts,
    })),
  };
});

vi.mock("../../../../services/client/current-value-network", () => ({
  valueNetworkNow: () => openNetwork.value,
}));

vi.mock("../../../../services/db/contacts-db", () => ({
  contactsDB: { readContacts: readContactsMock },
}));

import "../link-agent-key";
import { iconExists } from "../../../../__test-utils__/icon-assets";
import { CONTACTS_CHANGED } from "../../../../utils/contacts-changed";

const KEY = "uhCAktHkOcfbVNJAPGlL5ATeoyYIUsfoGt9B4z9jN6Z2pYvesBxlC";

async function settle(el: any): Promise<void> {
  for (let round = 0; round < 4; round++) {
    await new Promise(r => setTimeout(r, 0));
    await el.updateComplete;
  }
}

async function mount(agentKey: string = KEY): Promise<any> {
  const el: any = document.createElement("link-agent-key");
  el.agentKey = agentKey;
  document.body.appendChild(el);
  await settle(el);
  return el;
}

const keyText = (el: any): string | undefined =>
  el.shadowRoot.querySelector(".agent-key")?.textContent?.trim();
const nameText = (el: any): string | undefined =>
  el.shadowRoot.querySelector(".contact-name")?.textContent?.trim();
const warning = (el: any): HTMLElement | null => el.shadowRoot.querySelector(".not-in-contacts");

const ALICE = { pubkey: KEY, name: "Alice" };

beforeEach(() => {
  rows.contacts = [];
  openNetwork.value = "alpha";
  readContactsMock.mockClear();
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("link-agent-key", () => {
  it("shows all 53 characters of the key, wrapped to the width", async () => {
    const el = await mount();

    expect(KEY).toHaveLength(53);
    expect(keyText(el)).toBe(KEY);
    expect(getComputedStyle(el.shadowRoot.querySelector(".agent-key")).wordBreak).toBe("break-all");
  });

  it("says a key that is not saved is not in the contacts", async () => {
    rows.contacts = [{ pubkey: "uhCAkSomeoneElse", name: "Bea" }];

    const el = await mount();

    expect(warning(el)?.textContent?.trim()).toBe("Not in your contacts");
    const icon = warning(el)?.querySelector("sl-icon");
    expect(iconExists("material", icon?.getAttribute("name"))).toBe(true);
    expect(nameText(el)).toBeUndefined();
  });

  it("names the contact of a saved key, and keeps the key in full", async () => {
    rows.contacts = [{ pubkey: KEY, name: "Alice" }];

    const el = await mount();

    expect(nameText(el)).toBe("Alice");
    expect(keyText(el)).toBe(KEY);
    expect(warning(el)).toBeNull();
  });

  it("names the contact once the person saves the key", async () => {
    const el = await mount();
    expect(warning(el)).not.toBeNull();

    rows.contacts = [{ pubkey: KEY, name: "Alice" }];
    document.dispatchEvent(new CustomEvent(CONTACTS_CHANGED));
    await settle(el);

    expect(nameText(el)).toBe("Alice");
    expect(warning(el)).toBeNull();
  });

  it("shows no name from the last key beside a new one while its read is out", async () => {
    rows.contacts = [{ pubkey: KEY, name: "Alice" }];
    const el = await mount();
    readContactsMock.mockReturnValueOnce(new Promise(() => {}));

    el.agentKey = "uhCAkOther";
    await el.updateComplete;

    expect(keyText(el)).toBe("uhCAkOther");
    expect(nameText(el)).toBeUndefined();
  });

  it("keeps the answer of the latest read when an older one lands after it", async () => {
    const el = await mount();
    let answerOlder!: (read: { valueNetwork: string; contacts: (typeof ALICE)[] }) => void;
    readContactsMock.mockImplementationOnce(() => new Promise(answer => (answerOlder = answer)));

    document.dispatchEvent(new CustomEvent(CONTACTS_CHANGED));
    document.dispatchEvent(new CustomEvent(CONTACTS_CHANGED));
    await settle(el);
    answerOlder({ valueNetwork: "alpha", contacts: [ALICE] });
    await settle(el);

    expect(nameText(el)).toBeUndefined();
    expect(warning(el)).not.toBeNull();
  });

  it("names no contact from a network the app has left", async () => {
    rows.contacts = [ALICE];
    const el = await mount();
    expect(nameText(el)).toBe("Alice");

    openNetwork.value = "beta";
    readContactsMock.mockResolvedValueOnce({ valueNetwork: "alpha", contacts: [ALICE] });
    document.dispatchEvent(new CustomEvent(CONTACTS_CHANGED));
    await settle(el);

    expect(nameText(el)).toBeUndefined();
    expect(warning(el)).not.toBeNull();
  });

  it("reads the contacts again when it comes back on screen", async () => {
    rows.contacts = [ALICE];
    const el = await mount();
    el.remove();

    rows.contacts = [];
    document.body.appendChild(el);
    await settle(el);

    expect(nameText(el)).toBeUndefined();
    expect(warning(el)).not.toBeNull();
  });

  it("says the key is not in the contacts when the read does not answer", async () => {
    vi.useFakeTimers();
    readContactsMock.mockReturnValueOnce(new Promise(() => {}));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const el: any = document.createElement("link-agent-key");
    el.agentKey = KEY;
    document.body.appendChild(el);
    await el.updateComplete;

    await vi.advanceTimersByTimeAsync(5000);
    await el.updateComplete;

    expect(warning(el)).not.toBeNull();
  });

  it("says the key is not in the contacts when they cannot be read", async () => {
    readContactsMock.mockRejectedValueOnce(new Error("store closed"));
    const reported = vi.spyOn(console, "error").mockImplementation(() => {});

    const el = await mount();

    expect(warning(el)).not.toBeNull();
    expect(reported).toHaveBeenCalled();
  });
});
