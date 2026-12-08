import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { copyToClipboardMock, getDnaInfoMock } = vi.hoisted(() => ({
  copyToClipboardMock: vi.fn(async (_text: string, _context?: string) => true),
  getDnaInfoMock: vi.fn(),
}));

const DNA_INFO = {
  version: "0.1.0",
  dnaHash: "uhC0k_dna",
  fullDnaHash: null,
  appName: "Unyt App",
};

vi.mock("../../utils/clipboard", () => ({ copyToClipboard: copyToClipboardMock }));

/**
 * The settings screen is where a person reads their own agent key. It resolved the
 * key from `connectionService.client?.myPubKey || new Uint8Array()`, and an empty
 * hash encodes to the single character "u", which `truncateHash` then leaves whole.
 * One character sat where 53 belong, and the identicon was seeded with it.
 */

// `health` is a REAL signal, so the dialog's re-resolve is proven through the
// subscription it actually depends on and not a hand-driven requestUpdate.
const { connState, conversionSheet, health } = await vi.hoisted(async () => {
  const { Signal } = await import("@tnesh-stack/signals");
  return {
    connState: {
      client: null as unknown,
      myPubKeyB64: null as string | null,
    },
    conversionSheet: {
      status: "pending" as string,
      refresh: vi.fn(async () => {}),
    },
    health: new Signal.State<string>("connected"),
  };
});

vi.mock("../../services", () => ({
  connectionService: {
    get client() {
      return connState.client;
    },
    get myPubKeyB64() {
      return connState.myPubKeyB64;
    },
    connectionHealth: health,
    unytStore: {
      latestConversionSheet: {
        get: () => ({ status: conversionSheet.status, value: [] }),
        refresh: () => conversionSheet.refresh(),
      },
      agentSettings: { refresh: async () => {} },
    },
  },
  dnaService: { getDnaInfo: getDnaInfoMock },
}));

vi.mock("../../services/db/agent-settings-db", () => ({
  agentSettingsDB: {
    getSettings: vi.fn().mockResolvedValue({}),
    setUiMode: vi.fn().mockResolvedValue(undefined),
    saveLocale: vi.fn().mockResolvedValue(undefined),
    saveReferenceCurrency: vi.fn().mockResolvedValue(undefined),
    savePrototypeAccessGranted: vi.fn().mockResolvedValue(undefined),
    toggleAutoCompleteTransactions: vi.fn().mockResolvedValue(undefined),
    toggleShowBalancesInPreferredCurrency: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../../services/db/contacts-db", () => ({
  contactsDB: {
    getContacts: vi.fn().mockResolvedValue([]),
    getContact: vi.fn().mockResolvedValue(undefined),
    addContact: vi.fn().mockResolvedValue(undefined),
    updateContact: vi.fn().mockResolvedValue(undefined),
    deleteContact: vi.fn().mockResolvedValue(undefined),
  },
}));

import "../settings-dialog";
import { VoucherSession } from "../vouchers/voucher-session";
import { agentSettingsDB } from "../../services/db/agent-settings-db";
import { encodeHashToBase64 } from "@holochain/client";
import { getCopy } from "../../copy/copy";
import { clickAndSettle } from "../../__test-utils__/settle";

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
(globalThis.Element.prototype as any).getAnimations = () => [];
(globalThis.Element.prototype as any).animate = () => ({
  addEventListener: (_type: string, listener: () => void) => listener(),
  cancel: () => {},
});

/** A real 39-byte agent hash, so the base64 is the 53 characters the UI shows. */
const MY_PUBKEY = new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]);
const MY_PUBKEY_B64 = encodeHashToBase64(MY_PUBKEY);

/** What an empty hash renders as, and what the screen used to show. */
const EMPTY_HASH = encodeHashToBase64(new Uint8Array());

async function open(): Promise<any> {
  const el: any = document.createElement("settings-dialog");
  document.body.appendChild(el);
  await el.updateComplete;
  el.isOpen = true;
  await el.updateComplete;
  await el.updateComplete;
  return el;
}

function identiconSeed(el: any): string {
  return el.shadowRoot?.querySelector(".profile-identicon identicon-component")?.pubkey ?? "";
}

function shownKey(el: any): string {
  return el.shadowRoot?.querySelector(".hash-full")?.textContent?.trim() ?? "";
}

beforeEach(() => {
  copyToClipboardMock.mockReset().mockResolvedValue(true);
  getDnaInfoMock.mockReset().mockResolvedValue(DNA_INFO);
  connState.client = null;
  connState.myPubKeyB64 = null;
  health.set("connected");
  conversionSheet.status = "completed";
  conversionSheet.refresh = vi.fn(async () => {});
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("settings-dialog Prototype password prompt", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["true", true],
    ["false", false],
    ["", false],
  ])("with VITE_DEV_FEATURES_ENABLED %j, Ctrl six times opens it: %j", async (flag, opens) => {
    vi.stubEnv("VITE_DEV_FEATURES_ENABLED", flag);
    const el = await open();

    for (let i = 0; i < 6; i++) {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Control" }));
    }
    await el.updateComplete;

    expect(el.shadowRoot.querySelector("prototype-password-modal").isOpen).toBe(opens);
  });
});

describe("settings-dialog agent key", () => {
  it("renders the resolved key even when the client is gone", async () => {
    connState.client = null;
    connState.myPubKeyB64 = MY_PUBKEY_B64;

    const el = await open();

    expect(el.agentAddress).toBe(MY_PUBKEY_B64);
    expect(shownKey(el)).toBe(MY_PUBKEY_B64);
    expect(identiconSeed(el)).toBe(MY_PUBKEY_B64);
    expect(el.agentAddress).not.toBe(EMPTY_HASH);
    expect(el.agentAddress).not.toBe("");
  });

  it("holds the key it already showed when the connection drops", async () => {
    connState.client = { myPubKey: MY_PUBKEY };
    connState.myPubKeyB64 = MY_PUBKEY_B64;
    const el = await open();
    expect(shownKey(el)).toBe(MY_PUBKEY_B64);

    connState.client = null;
    connState.myPubKeyB64 = null;
    health.set("reconnecting");
    await el.updateComplete;

    expect(el.agentAddress).toBe(MY_PUBKEY_B64);
    expect(shownKey(el)).toBe(MY_PUBKEY_B64);
    expect(identiconSeed(el)).toBe(MY_PUBKEY_B64);
  });

  it("does not wait on the conversion sheet to show the key", async () => {
    connState.client = { myPubKey: MY_PUBKEY };
    connState.myPubKeyB64 = MY_PUBKEY_B64;
    conversionSheet.status = "pending";
    conversionSheet.refresh = vi.fn(() => new Promise<void>(() => {}));

    const el = await open();

    expect(conversionSheet.refresh).toHaveBeenCalled();
    expect(shownKey(el)).toBe(MY_PUBKEY_B64);
    expect(identiconSeed(el)).toBe(MY_PUBKEY_B64);
  });

  it("shows nothing rather than a fabricated key before one resolves", async () => {
    const el = await open();

    expect(el.agentAddress).toBe("");
    expect(el.agentAddress).not.toBe(EMPTY_HASH);
    expect(identiconSeed(el)).toBe("");
  });

  it("picks the key up when the connection arrives after the dialog opened", async () => {
    health.set("connecting");
    const el = await open();
    expect(el.agentAddress).toBe("");

    // The connect that resolves the key is the same one that settles health.
    connState.client = { myPubKey: MY_PUBKEY };
    connState.myPubKeyB64 = MY_PUBKEY_B64;
    health.set("connected");
    await el.updateComplete;

    expect(shownKey(el)).toBe(MY_PUBKEY_B64);
    expect(identiconSeed(el)).toBe(MY_PUBKEY_B64);
  });
});

/**
 * The screen confirms only what the clipboard took, and only on the control that was
 * clicked: one value is on the clipboard, so one control at a time may claim it.
 */
describe("settings-dialog copy controls", () => {
  function addressTooltip(el: any): string {
    return el.shadowRoot?.querySelector(".profile-identicon sl-tooltip")?.getAttribute("content");
  }

  function dnaConfirmed(el: any): boolean {
    const label = el.shadowRoot?.querySelector(".copy-icon-outer span:last-of-type");
    return label !== null && !label.classList.contains("invisible");
  }

  async function openWithKey(): Promise<any> {
    connState.myPubKeyB64 = MY_PUBKEY_B64;
    return open();
  }

  it("confirms the agent key it copied", async () => {
    const el = await openWithKey();
    expect(addressTooltip(el)).toBe(getCopy("click-to-copy"));

    await clickAndSettle(el, ".profile-identicon");

    expect(copyToClipboardMock).toHaveBeenCalledWith(MY_PUBKEY_B64, "agent address");
    expect(addressTooltip(el)).toBe(getCopy("copied"));
    expect(el.shadowRoot.querySelector(".profile-identicon identicon-component").copied).toBe(true);
  });

  it("says nothing when the clipboard refused the agent key", async () => {
    copyToClipboardMock.mockResolvedValue(false);
    const el = await openWithKey();

    await clickAndSettle(el, ".profile-identicon");

    expect(addressTooltip(el)).toBe(getCopy("click-to-copy"));
  });

  it("confirms the key control alone, leaving the DNA hash control unmarked", async () => {
    const el = await openWithKey();

    await clickAndSettle(el, ".profile-identicon");

    expect(addressTooltip(el)).toBe(getCopy("copied"));
    expect(dnaConfirmed(el)).toBe(false);
  });
});

describe("settings-dialog when the DNA lookup fails", () => {
  /**
   * The lookup throws once its retry ladder is exhausted, and `connectedCallback`
   * awaits it as the first statement of the try that also loads every setting. The
   * settings survive that anyway, because `_settingsTask` reloads them all when the
   * dialog opens. This holds that property: a conductor that will not answer must not
   * cost the user their name and preferences, which it is not asked for.
   */
  it("still loads the settings the conductor is not needed for", async () => {
    getDnaInfoMock.mockRejectedValue(new Error("Could not read DNA info after 10 attempts"));
    vi.mocked(agentSettingsDB.getSettings).mockResolvedValue({
      name: "Ada",
      autoCompleteTransactions: false,
    } as any);

    const el = await open();

    expect(el.agentName).toBe("Ada");
    // Defaults to true, so reading false proves the settings load ran to the end.
    expect(el.autoCompleteEnabled).toBe(false);
    // The version and hash fall back to what the component declares for itself.
    expect(el.dnaInfo.dnaHash).toBe("unknown dna");
  });
});

describe("settings-dialog tabs", () => {
  /** The Vouchers tab's list load, held, so the panel stays as it opens. */
  let openVouchers: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    openVouchers = vi.spyOn(VoucherSession.prototype, "open").mockResolvedValue();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    openVouchers.mockRestore();
  });

  const tabLabels = (el: any) =>
    [...el.shadowRoot.querySelectorAll(".tab-btn")].map(tab => tab.textContent.trim());

  /** Settings on a HoloFuel network, in a build that names the voucher service. */
  async function openWithVouchers(): Promise<any> {
    vi.stubEnv("VITE_VOUCHER_SERVICE_URL", "https://vouchers.example");
    const el = await open();
    el.networkName = "HoloFuel";
    await el.updateComplete;
    return el;
  }

  it.each([
    ["HoloFuel", "https://vouchers.example", ["Contacts", "Options", "Vouchers", "About"]],
    ["my holo network", "https://vouchers.example", ["Contacts", "Options", "Vouchers", "About"]],
    ["HoloFuel", "", ["Contacts", "Options", "About"]],
    ["Unyt Network", "https://vouchers.example", ["Contacts", "Options", "About"]],
  ])("on %j, with the voucher service %j, shows the tabs %j", async (name, url, labels) => {
    vi.stubEnv("VITE_VOUCHER_SERVICE_URL", url);
    const el = await open();

    el.networkName = name;
    await el.updateComplete;

    expect(tabLabels(el)).toEqual(labels);
    expect(el.shadowRoot.querySelector("vouchers-panel") !== null).toBe(labels.length === 4);
    expect(el.shadowRoot.querySelector("redeem-voucher") !== null).toBe(labels.length === 4);
  });

  it("slides to the panel of the tab clicked, one panel per tab", async () => {
    const el = await openWithVouchers();
    const slider = () => el.shadowRoot.querySelector(".sliding-container").getAttribute("style");
    expect(slider()).toMatch(/--panels: 4; --index: 0;/);

    await clickAndSettle(el, '.tab-btn[data-tab="vouchers"]');

    expect(slider()).toMatch(/--panels: 4; --index: 2;/);
    // The panel fills its tab, so its voucher table scrolls and Redeem Voucher stays at the bottom.
    const panel = el.shadowRoot.querySelectorAll(".view-panel")[2].querySelector("vouchers-panel");
    expect(panel.parentElement.classList).toContain("view-panel");
    const css = (el.constructor as any).elementStyles.map(String).join("\n");
    expect(css).toMatch(/\.view-panel > vouchers-panel\s*\{\s*flex:\s*1;\s*min-height:\s*0;/);
    expect(openVouchers).toHaveBeenCalledOnce();
  });

  it("loads the vouchers each time the Vouchers tab opens, and not on a click of the open tab", async () => {
    const el = await openWithVouchers();

    await clickAndSettle(el, '.tab-btn[data-tab="vouchers"]');
    await clickAndSettle(el, '.tab-btn[data-tab="vouchers"]');
    expect(openVouchers).toHaveBeenCalledOnce();

    await clickAndSettle(el, '.tab-btn[data-tab="preferences"]');
    await clickAndSettle(el, '.tab-btn[data-tab="vouchers"]');
    expect(openVouchers).toHaveBeenCalledTimes(2);
  });

  it("shows the first tab when the network no longer offers the Vouchers tab it was on", async () => {
    const el = await openWithVouchers();
    await clickAndSettle(el, '.tab-btn[data-tab="vouchers"]');

    el.networkName = "Unyt Network";
    await el.updateComplete;

    expect(el.shadowRoot.querySelector(".tab-btn.active").dataset.tab).toBe("agent");
    expect(el.shadowRoot.querySelector(".sliding-container").getAttribute("style")).toMatch(
      /--panels: 3; --index: 0;/
    );
  });

  it("opens Redeem Voucher from the Vouchers tab, and closes it with Settings", async () => {
    const el = await openWithVouchers();
    const modal = () => el.shadowRoot.querySelector("redeem-voucher");
    expect(modal().isOpen).toBe(false);

    el.shadowRoot.querySelector("vouchers-panel").dispatchEvent(new CustomEvent("redeem-voucher"));
    await el.updateComplete;
    expect(modal().isOpen).toBe(true);
    expect(modal().session).toBe(el.shadowRoot.querySelector("vouchers-panel").session);

    el._handleDialogClose();
    await el.updateComplete;
    expect(modal().isOpen).toBe(false);
  });
});
