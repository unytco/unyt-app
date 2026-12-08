import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Both of transfer-in's outgoing steps are round trips a second click fits inside: the
 * transfer in request itself, and the dynamic import that precedes opening a bridging
 * link in the system browser. Neither button disables itself while its step runs, so the
 * handlers have to. The dialog's own close policy is covered here too, because it decides
 * whether the user can leave at all, and so is the bridging confirmation's footer, which
 * offers the link to copy as well as to open.
 */

const { openMock, tauri } = vi.hoisted(() => ({
  openMock: vi.fn(),
  // `count` is how many clicks got past the re-entry guard: `isTauriContext` is the first
  // thing the open step does, whichever branch it then takes. `present` starts false
  // because this mock answers the whole module graph, and `tauri-bridge-service`
  // subscribes to Tauri events from its constructor the moment it is told it is in one.
  tauri: { count: 0, present: false },
}));

vi.mock("@tauri-apps/plugin-shell", () => ({ open: openMock }));

vi.mock("../../../../utils/conts", async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isTauriContext: () => {
    tauri.count++;
    return tauri.present;
  },
}));

vi.mock("../../../../services/client/connection-service", () => ({
  ConnectionService: class {},
  connectionService: {
    client: { myPubKey: new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]) },
    get myPubKeyB64() {
      return "uhCAk_me";
    },
    unytStore: {
      lanes: { get: () => ({ status: "completed", value: [] }) },
      ledger: { get: () => ({ status: "pending" }) },
      globalUnits: { get: () => ({ status: "completed", value: [] }) },
      latestConversionSheet: { get: () => ({ status: "pending" }) },
      agentSettings: { get: () => ({ status: "completed", value: [{}] }) },
      contacts: { get: () => ({ status: "completed", value: [] }), refresh: async () => {} },
    },
  },
}));

vi.mock("../../../../services/components/global-definition-service", () => ({
  globalDefinitionService: { getCurrentGlobalDefinition: vi.fn(async () => null) },
}));

vi.mock("../../../../services/components/agreement/agreement-service", () => ({
  agreementService: {
    getAgreementSimple: vi.fn(async () => null),
    getAgreements: vi.fn(async () => []),
  },
}));

vi.mock("../../../../services/components/code-template-service", () => ({
  codeTemplateService: { getCodeTemplateSimple: vi.fn(async () => null) },
}));

vi.mock("../../../../services/components/transaction-service", () => ({
  transactionService: {
    createParkedSpend: vi.fn(),
    triggerTransferInRequest: vi.fn(),
    getHistorySafe: vi.fn(async () => ({ items: [] })),
  },
}));

vi.mock("../../../../services/db/watched-transactions-db", () => ({
  watchedTransactionsDB: { watchItem: vi.fn(), isWatched: vi.fn().mockResolvedValue(false) },
}));

vi.mock("../../../../services/db/contacts-db", () => ({
  contactsDB: {
    getContacts: vi.fn().mockResolvedValue([]),
    getContact: vi.fn().mockResolvedValue(undefined),
    addContact: vi.fn().mockResolvedValue(undefined),
    readContacts: vi.fn().mockResolvedValue({ valueNetwork: undefined, contacts: [] }),
  },
}));

vi.mock("../../../../services/db/agent-settings-db", () => ({
  agentSettingsDB: {
    getSettings: vi.fn().mockResolvedValue({}),
    getName: vi.fn().mockResolvedValue(""),
    setName: vi.fn().mockResolvedValue(undefined),
  },
}));

import "../transfer-in";
import { transactionService } from "../../../../services/components/transaction-service";
import { footerButton, inFlight, requestClose } from "../../../../__test-utils__/dialog-driving";
import { getCopy } from "../../../../copy/copy";

// happy-dom has no canvas 2D context; <select-contact>'s identicon children paint onto one.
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

const WITHDRAWER = `uhCAk${"a".repeat(48)}`;
const BRIDGING_LINK = "https://bridge.example/deposit/0xabc";

const BRIDGEABLE_OPTION = {
  agreement: {
    laneId: "global",
    laneName: "Global",
    agreementId: "uhCkk_bridge",
    agreementTitle: "Bridge",
    bridgingAgentPubkey: "uhCAk_bridge",
    uiProperties: {
      transfer_in: {
        contract_address: "0xdeposit",
        source_bridging_agent: "uhCAk_source",
        source_dna_hash: "uhC0k_dna",
        bridging_unit: { index: 0, name: "Fuel", symbol: "ZF" },
        network_name: "Somewhere",
      },
    },
    laneDefinitionHash: null,
  },
  unitIndex: 0,
  name: "Fuel",
  symbol: "ZF",
};

async function mount(): Promise<any> {
  const el: any = document.createElement("transfer-in");
  document.body.appendChild(el);
  await el.updateComplete;
  el.isOpen = true;
  await el.updateComplete;
  await el._initTask.taskComplete;
  await el.updateComplete;
  return el;
}

/** Every field the Request Transfer button and `validateForm` both insist on. */
async function readyToTransfer(el: any) {
  el.bridgeableOptions = [BRIDGEABLE_OPTION];
  el.selectedOptionIndex = 0;
  el.toAmount = "10";
  el.withdrawerAddress = WITHDRAWER;
  el.withdrawerAddressSaved = true;
  el.isLoadingAgreement = false;
  await el.updateComplete;
}

/** The confirmation step, where the only control is the one that opens the link. */
async function readyToProceed(el: any) {
  el.bridgeableOptions = [BRIDGEABLE_OPTION];
  el.selectedOptionIndex = 0;
  el.bridgingLinkUrl = BRIDGING_LINK;
  el.showBridgingConfirmation = true;
  await el.updateComplete;
}

/** A bridge whose deposit happens on an external page. The link is whatever the
 * agreement's ui_properties carry, which is network data. */
function linkedOption(link: string) {
  return {
    ...BRIDGEABLE_OPTION,
    agreement: {
      ...BRIDGEABLE_OPTION.agreement,
      uiProperties: {
        transfer_in: {
          ...BRIDGEABLE_OPTION.agreement.uiProperties.transfer_in,
          source_bridging_link: link,
        },
      },
    },
  };
}

/** Let the dynamic `import("@tauri-apps/plugin-shell")` settle, so the click under test
 * has actually reached `open` rather than still being on its way there. */
const reachedOpen = () => new Promise(resolve => setTimeout(resolve, 0));

/** Put back after every test, including one that failed while holding it.
 * `vi.restoreAllMocks` would do that, and would also strip the resolved values off the
 * module mocks above. */
const realWindowOpen = window.open;

beforeEach(() => {
  vi.clearAllMocks();
  // `clearAllMocks` drops call records but keeps implementations, so a `mockReturnValue`
  // set by one test would answer for every test after it.
  openMock.mockReset();
  tauri.count = 0;
  tauri.present = false;
});

afterEach(() => {
  document.body.innerHTML = "";
  window.open = realWindowOpen;
});

describe("transfer-in double submit", () => {
  /**
   * `?loading` on an `sl-button` shows a spinner and sets `cursor: wait`. It does not
   * disable, and Shoelace's own click handler has no re-entry guard, so the only thing
   * standing between a double click and two requests is the handler itself.
   */
  it("raises one request when the button is clicked twice during the call", async () => {
    const el = await mount();
    await readyToTransfer(el);
    const call = inFlight<void>();
    vi.mocked(transactionService.triggerTransferInRequest).mockReturnValue(call.promise as any);

    const first = el.handleTransfer();
    const second = el.handleTransfer();
    call.settle();
    await Promise.all([first, second]);

    expect(transactionService.triggerTransferInRequest).toHaveBeenCalledTimes(1);
  });

  /**
   * The other half of the guard, and the half a mutation can delete in silence: a guard
   * that is never handed back leaves Request Transfer dead for the life of the component.
   */
  it("hands the button back when the transfer fails, so it can be tried again", async () => {
    const el = await mount();
    await readyToTransfer(el);
    vi.mocked(transactionService.triggerTransferInRequest).mockRejectedValue(new Error("refused"));

    await el.handleTransfer();

    expect(el.isLoading).toBe(false);
    expect(el.toastMessage[0]).toBe("error");

    await el.handleTransfer();

    expect(transactionService.triggerTransferInRequest).toHaveBeenCalledTimes(2);
  });

  it("hands the button back when the transfer succeeds", async () => {
    const el = await mount();
    await readyToTransfer(el);
    vi.mocked(transactionService.triggerTransferInRequest).mockResolvedValue(undefined as any);

    await el.handleTransfer();

    expect(el.isLoading).toBe(false);
  });

  it("disables the Request Transfer button for as long as the transfer runs", async () => {
    const el = await mount();
    await readyToTransfer(el);
    expect(footerButton(el, "Request Transfer").hasAttribute("disabled")).toBe(false);

    el.isLoading = true;
    await el.updateComplete;

    expect(footerButton(el, "Request Transfer").hasAttribute("disabled")).toBe(true);
  });
});

describe("transfer-in bridging link", () => {
  /**
   * The Tauri shell plugin is imported dynamically, so a second click has the whole
   * import to land in. Two that got through opened two browser tabs at a deposit address.
   */
  it("lets one click through when Proceed is clicked twice during the open", async () => {
    tauri.present = true;
    const el = await mount();
    await readyToProceed(el);
    const call = inFlight<void>();
    openMock.mockReturnValue(call.promise);

    const first = el.handleProceedToBridgingLink();
    const second = el.handleProceedToBridgingLink();
    call.settle();
    await Promise.all([first, second]);

    expect(openMock).toHaveBeenCalledTimes(1);
    // `tauri.count` as well, because two dynamic imports of one specifier racing each
    // other resolve through vitest's module runner twice and the second gets the real
    // package: an unguarded second click would call that one and leave `openMock` at 1.
    expect(tauri.count).toBe(1);
  });

  /**
   * The browser branch reaches `window.open` with no await before it, so what stops the
   * second click here is `_handleDialogClose` having already cleared `bridgingLinkUrl`.
   * This pins the user-visible outcome, one tab; the Tauri case above pins the guard.
   */
  it("opens one tab when Proceed is clicked twice in a browser", async () => {
    const opened = vi.fn(() => null);
    window.open = opened;
    const el = await mount();
    await readyToProceed(el);

    await Promise.all([el.handleProceedToBridgingLink(), el.handleProceedToBridgingLink()]);

    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened).toHaveBeenCalledWith(BRIDGING_LINK, "_blank", "noopener");
  });

  it("disables Proceed for as long as the link is being opened", async () => {
    const el = await mount();
    await readyToProceed(el);
    expect(footerButton(el, "Proceed").hasAttribute("disabled")).toBe(false);

    el.isOpeningBridgingLink = true;
    await el.updateComplete;

    expect(footerButton(el, "Proceed").hasAttribute("disabled")).toBe(true);
  });

  /**
   * Closing the dialog must not hand the guard back while the open is still running:
   * `resetForm` clearing it let a reopened dialog send the user to the same deposit
   * address a second time, which is the whole harm this guard exists to stop.
   */
  it("holds the guard when the dialog is closed with an open still in flight", async () => {
    tauri.present = true;
    const el = await mount();
    await readyToProceed(el);
    openMock.mockReturnValue(new Promise(() => {}));

    void el.handleProceedToBridgingLink();
    await reachedOpen();
    el._handleDialogClose();
    await readyToProceed(el);
    void el.handleProceedToBridgingLink();
    await reachedOpen();

    expect(openMock).toHaveBeenCalledTimes(1);
    expect(el.isOpeningBridgingLink).toBe(true);
  });

  it("lets the link be opened again after a failed attempt", async () => {
    tauri.present = true;
    const el = await mount();
    await readyToProceed(el);
    openMock.mockRejectedValue(new Error("no browser"));

    await el.handleProceedToBridgingLink();
    await el.handleProceedToBridgingLink();

    expect(openMock).toHaveBeenCalledTimes(2);
    expect(tauri.count).toBe(2);
  });
});

describe("transfer-in refusing a link", () => {
  async function offerLink(el: any, link: string) {
    el.bridgeableOptions = [linkedOption(link)];
    el.selectedOptionIndex = 0;
    await el.updateComplete;
    await el.handleInitializeTransfer();
  }

  it("offers a link the agreement serves over the web", async () => {
    const el = await mount();

    await offerLink(el, BRIDGING_LINK);

    expect(el.showBridgingConfirmation).toBe(true);
    expect(el.bridgingLinkUrl).toContain(BRIDGING_LINK);
  });

  it("offers a bridge on a domain the app has never heard of", async () => {
    const el = await mount();

    await offerLink(el, "https://some-new-bridge.example/lock");

    expect(el.showBridgingConfirmation).toBe(true);
  });

  it.each([
    "javascript:alert(1)",
    "file:///etc/passwd",
    "data:text/html,<script>alert(1)</script>",
  ])("refuses %s and never reaches the Proceed step", async link => {
    const el = await mount();

    await offerLink(el, link);

    expect(el.showBridgingConfirmation).toBe(false);
    expect(el.bridgingLinkUrl).toBe("");
    expect(el.toastMessage).toEqual(["error", getCopy("link-not-openable")]);
  });
});

describe("transfer-in bridging confirmation footer", () => {
  let clipboardDescriptor: PropertyDescriptor | undefined;
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  afterEach(() => {
    if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
    else delete (navigator as any).clipboard;
  });

  function footerLabels(el: any): string[] {
    return [...el.shadowRoot.querySelectorAll('[slot="footer"] sl-button')].map(button =>
      (button as HTMLElement).textContent!.replace(/\s+/g, " ").trim()
    );
  }

  /** Clicks the rendered button, so a deleted `@click` fails here, then lets the awaited
   * work behind it (the clipboard write, the link build) land and render. */
  async function press(el: any, label: string) {
    footerButton(el, label).click();
    await new Promise(resolve => setTimeout(resolve, 0));
    await el.updateComplete;
  }

  async function offerLink(el: any) {
    el.bridgeableOptions = [linkedOption(BRIDGING_LINK)];
    el.selectedOptionIndex = 0;
    await el.updateComplete;
  }

  async function atConfirmation(): Promise<any> {
    const el = await mount();
    await offerLink(el);
    await press(el, "Initialize Transfer");
    return el;
  }

  it("offers Back, Copy URL and Proceed only while the confirmation shows", async () => {
    const el = await mount();
    await offerLink(el);
    expect(footerLabels(el)).toEqual(["Initialize Transfer"]);

    await press(el, "Initialize Transfer");

    expect(footerLabels(el)).toEqual(["Back", getCopy("copy-url"), "Proceed"]);
  });

  it("copies exactly the link Proceed opens, and says it copied", async () => {
    const opened = vi.fn(() => null);
    window.open = opened;
    const el = await atConfirmation();

    await press(el, getCopy("copy-url"));

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(el.bridgingLinkUrl);
    const confirmed = footerButton(el, getCopy("copied"));
    expect(confirmed.querySelector("sl-icon")?.getAttribute("name")).toBe("check");

    await press(el, "Proceed");

    expect(opened).toHaveBeenCalledWith(writeText.mock.calls[0]![0], "_blank", "noopener");
  });

  it("returns from the confirmation on Back, holding no link", async () => {
    const el = await atConfirmation();

    await press(el, "Back");

    expect(footerLabels(el)).toEqual(["Initialize Transfer"]);
    expect(el.showBridgingConfirmation).toBe(false);
    expect(el.bridgingLinkUrl).toBe("");
  });

  it.each([
    ["Back", (el: any) => press(el, "Back")],
    ["closing the dialog", (el: any) => el._handleDialogClose()],
  ])("does not carry a confirmed copy past %s into the next confirmation", async (_, leave) => {
    const el = await atConfirmation();
    await press(el, getCopy("copy-url"));

    await leave(el);
    await offerLink(el);
    await press(el, "Initialize Transfer");

    expect(footerLabels(el)).toEqual(["Back", getCopy("copy-url"), "Proceed"]);
  });
});

describe("transfer-in closing", () => {
  /**
   * `isSelectOpen` is only ever cleared by `sl-hide`, which a select that unmounts or is
   * replaced while open never fires. Left set it used to swallow every close request,
   * including the X, with no way out of the dialog at all.
   */
  it("clears a select flag that no open select stands behind", async () => {
    const el = await mount();
    el.isSelectOpen = true;

    el.requestUpdate();
    await el.updateComplete;

    expect(el.isSelectOpen).toBe(false);
  });

  it("closes on the X even while the select flag is set", async () => {
    const el = await mount();
    el.isSelectOpen = true;

    expect(requestClose(el, "close-button").defaultPrevented).toBe(false);
  });

  it("keeps the flag while a select really is open, so Escape closes the select", async () => {
    const el = await mount();
    await readyToTransfer(el);
    el.shadowRoot.querySelector("#unit-select").setAttribute("open", "");
    el.isSelectOpen = true;

    el.requestUpdate();
    await el.updateComplete;

    expect(el.isSelectOpen).toBe(true);
    expect(requestClose(el, "keyboard").defaultPrevented).toBe(true);
  });

  it("closes on Escape once no select is open", async () => {
    const el = await mount();
    await readyToTransfer(el);

    expect(requestClose(el, "keyboard").defaultPrevented).toBe(false);
  });

  it("refuses a close nobody asked for", async () => {
    const el = await mount();

    expect(requestClose(el, "programmatic").defaultPrevented).toBe(true);
  });
});
