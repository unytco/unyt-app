import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { createProposalMock, counterProposalMock, agentDataPresentMock, UNITS } = vi.hoisted(() => {
  const unit = (index: number, unit_symbol: string) => ({
    index,
    unit_symbol,
    unit_name: unit_symbol,
    unit_description: "",
    unit_color: "",
    unit_type: { MonetaryUnit: { precision: 2 } },
  });
  return {
    createProposalMock: vi.fn(),
    counterProposalMock: vi.fn(),
    agentDataPresentMock: vi.fn(),
    UNITS: [unit(0, "HF"), unit(1, "HOT"), unit(2, "ZF"), unit(3, "USDT")],
  };
});

vi.mock("../../../../services/components/transaction-service", () => {
  class TransactionService {
    createProposal = createProposalMock;
    counterProposal = counterProposalMock;
  }
  return { TransactionService, transactionService: new TransactionService() };
});

vi.mock("../../../../services/client/connection-service", () => ({
  ConnectionService: class {},
  connectionService: {
    client: null,
    unytStore: {
      globalUnits: {
        get: () => ({ status: "completed", value: UNITS }),
      },
      latestConversionSheet: { get: () => ({ status: "pending" }) },
      agentSettings: { get: () => ({ status: "completed", value: [{}] }) },
      contacts: { get: () => ({ status: "completed", value: [] }), refresh: async () => {} },
      ledger: { get: () => ({ status: "pending" }) },
      lanes: { get: () => ({ status: "pending" }) },
    },
  },
}));

vi.mock("../../../../services/components/global-definition-service", () => ({
  globalDefinitionService: { getCurrentGlobalDefinition: vi.fn().mockResolvedValue(null) },
}));

vi.mock("../../../../services/client/agent-status-service", async importActual => ({
  ...(await importActual<typeof import("../../../../services/client/agent-status-service")>()),
  statusService: { agentDataPresent: agentDataPresentMock },
}));

vi.mock("../../../../services/db/watched-transactions-db", () => ({
  watchedTransactionsDB: {
    watchItem: vi.fn().mockResolvedValue(undefined),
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

import "../propose-transfer";
import type { TradePrefill } from "../propose-transfer";
import { encodeHashToBase64 } from "@holochain/client";
import { getCopy } from "../../../../copy/copy";
import { contactsDB } from "../../../../services/db/contacts-db";
import { stubCanvasContext } from "../../../../__test-utils__/app-shell";

stubCanvasContext();

const CP_PUBKEY_B64 = encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(9)]));

async function settle(el: any) {
  await el.updateComplete;
  await (vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(0) : new Promise(r => setTimeout(r, 0)));
  await el.updateComplete;
}

async function edit(el: any, field: any, value: string): Promise<void> {
  field.value = value;
  field.dispatchEvent(new CustomEvent("sl-input"));
  await settle(el);
}

async function chooseRecipient(el: any, pubkey: string): Promise<void> {
  const picker = el.shadowRoot.querySelector("select-contact");
  await edit(el, picker.shadowRoot.querySelector('sl-input[slot="trigger"]'), pubkey);
}

async function openWithRecipient(pubkey: string): Promise<any> {
  const el: any = document.createElement("propose-transfer");
  document.body.appendChild(el);
  el.isOpen = true;
  await settle(el);
  el.transfers = [
    { amount: "5", unit: { index: 0, unit_symbol: "HF" }, type: "debit" },
    { amount: "5", unit: { index: 1, unit_symbol: "HOT" }, type: "credit" },
  ];
  await chooseRecipient(el, pubkey);
  return el;
}

beforeEach(() => {
  vi.mocked(contactsDB.readContacts).mockResolvedValue({ valueNetwork: undefined, contacts: [] });
  createProposalMock.mockReset().mockResolvedValue({ id: "prop-1" });
  counterProposalMock.mockReset().mockResolvedValue("counter-1");
  agentDataPresentMock.mockReset();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("propose-transfer sends nothing to a recipient the network has not found", () => {
  it.each([
    ["the network does not hold", () => agentDataPresentMock.mockResolvedValue(false)],
    ["is still being looked up", () => agentDataPresentMock.mockReturnValue(new Promise(() => {}))],
  ])("Enter sends no proposal to a recipient that %s", async (_why, answer) => {
    answer();
    const el = await openWithRecipient(CP_PUBKEY_B64);

    await el.handleSubmit(new Event("submit"));

    expect(el.counterparty).toBe(CP_PUBKEY_B64);
    expect(createProposalMock).not.toHaveBeenCalled();
  });

  it("a contact saved just before the dialog closes does not come back when it reopens", async () => {
    agentDataPresentMock.mockResolvedValue(true);
    const el: any = document.createElement("propose-transfer");
    document.body.appendChild(el);
    el.isOpen = true;
    await settle(el);
    const reloads: Array<() => void> = [];
    vi.mocked(contactsDB.readContacts).mockImplementation(
      () =>
        new Promise(resolve =>
          reloads.push(() => resolve({ valueNetwork: undefined, contacts: [] }))
        )
    );

    document.dispatchEvent(
      new CustomEvent("contact-saved", { detail: { pubkey: CP_PUBKEY_B64, name: "Carol" } })
    );
    el.isOpen = false;
    await settle(el);
    el.isOpen = true;
    await settle(el);
    reloads.forEach(release => release());
    await settle(el);

    expect(el.counterparty).toBe("");
    expect(agentDataPresentMock).not.toHaveBeenCalled();
  });

  it("proposes to a recipient the network holds", async () => {
    agentDataPresentMock.mockResolvedValue(true);
    const el = await openWithRecipient(CP_PUBKEY_B64);

    await el.handleSubmit(new Event("submit"));

    expect(createProposalMock).toHaveBeenCalledWith(expect.anything(), CP_PUBKEY_B64, undefined);
  });
});

describe("propose-transfer amounts", () => {
  it("refuses an amount written with an exponent", async () => {
    agentDataPresentMock.mockResolvedValue(true);
    const el = await openWithRecipient(CP_PUBKEY_B64);
    el.transfers = [
      { amount: "1e3", unit: UNITS[0], type: "debit" },
      { amount: "5", unit: UNITS[1], type: "credit" },
    ];

    await el.handleSubmit(new Event("submit"));

    expect(el.toastMessage).toEqual([
      getCopy("please-enter-valid-amounts"),
      getCopy("please-enter-valid-amounts"),
    ]);
    expect(createProposalMock).not.toHaveBeenCalled();
  });

  it("counters with the text of each original amount the person left alone", async () => {
    const el: any = document.createElement("propose-transfer");
    el.previousProposalId = "uhCkkPrevious";
    el.originalTransaction = {
      id: "uhCkkPrevious",
      creator: CP_PUBKEY_B64,
      amount: { "0": "12345678901.123456", "1": "-12.5" },
      details: { Proposal: { previous_proposal: null } },
    };
    el.isOpen = true;
    document.body.appendChild(el);
    await settle(el);
    el.transfers = el.transfers.map((row: any) =>
      row.unit.index === 1 ? { ...row, amount: "13" } : row
    );

    await el.handleSubmit(new Event("submit"));

    expect(counterProposalMock).toHaveBeenCalledWith(
      "uhCkkPrevious",
      { "0": "-12345678901.123456", "1": "13" },
      undefined
    );
  });
});

describe("propose-transfer filled from a trade link", () => {
  const [HF, HOT, ZF, USDT] = UNITS as [any, any, any, any];
  const OTHER_PUBKEY_B64 = encodeHashToBase64(
    new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)])
  );
  const fromLink = (): TradePrefill => ({
    to: CP_PUBKEY_B64,
    give: [
      {
        amount: "30625",
        unit: HF,
        price: { value: "49", currency: "USD", rate: "0.0016", sheetTime: 1_790_000_000_000_000 },
      },
    ],
    get: [{ amount: "100", unit: HOT }],
    memo: "Order 1042",
  });

  async function openFromLink(prefill: TradePrefill, before?: (el: any) => void): Promise<any> {
    const el: any = document.createElement("propose-transfer");
    before?.(el);
    el.prefill = prefill;
    el.isOpen = true;
    document.body.appendChild(el);
    await settle(el);
    await settle(el);
    return el;
  }

  const amountInput = (el: any) => el.shadowRoot.querySelector("multi-amount-unit-input");
  const submitButton = (el: any) => el.shadowRoot.querySelector("sl-button[variant='primary']");
  const side = (el: any, type: "debit" | "credit", part: string): any[] =>
    Array.from(amountInput(el).shadowRoot.querySelectorAll(`.section.${type} ${part}`));
  const amountsOn = (el: any, type: "debit" | "credit") =>
    side(el, type, "sl-input").map(input => input.value);

  async function pickUnit(el: any, picker: any, unit: unknown): Promise<void> {
    picker.dispatchEvent(new CustomEvent("unit-selected", { detail: { unit } }));
    await settle(el);
  }

  async function click(el: any, button: any): Promise<void> {
    button.click();
    await settle(el);
  }

  /** happy-dom does not retarget, so a listener on window sees `e.target` as the field itself
   * unless this sets it to what a browser shows there: the outermost shadow host, the modal. */
  async function press(el: any, field: Element, init: KeyboardEventInit = {}): Promise<void> {
    const key = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      composed: true,
      cancelable: true,
      ...init,
    });
    Object.defineProperty(key, "target", { get: () => el });
    field.dispatchEvent(key);
    await settle(el);
  }

  function holdLookups(): Array<(present: boolean) => void> {
    const answers: Array<(present: boolean) => void> = [];
    agentDataPresentMock.mockImplementation(() => new Promise(resolve => answers.push(resolve)));
    return answers;
  }

  it("fills the debit side from give and the credit side from get, and says it came from a link", async () => {
    holdLookups();
    const prefill = fromLink();

    const el = await openFromLink(prefill);

    expect(el.transfers).toEqual([
      { ...prefill.give[0], type: "debit" },
      { ...prefill.get[0], type: "credit" },
    ]);
    expect(amountsOn(el, "debit")).toEqual(["30625"]);
    expect(amountsOn(el, "credit")).toEqual(["100"]);
    expect(side(el, "debit", ".link-price-line")).toHaveLength(1);
    expect(amountInput(el).fromLink).toBe(true);
    expect(el.shadowRoot.querySelector(".link-form-notice").textContent).toContain(
      getCopy("link-form-notice")
    );
    expect(el.shadowRoot.querySelector("sl-textarea#note").value).toBe("Order 1042");
    const key = el.shadowRoot.querySelector("link-agent-key");
    expect(key.agentKey).toBe(CP_PUBKEY_B64);
    expect(key.shadowRoot.textContent).toContain(getCopy("not-in-your-contacts"));
  });

  it("is a new proposal even while the host still holds a proposal to counter", async () => {
    agentDataPresentMock.mockResolvedValue(true);
    const el = await openFromLink(fromLink(), el => {
      el.previousProposalId = "uhCkkPrevious";
      el.originalTransaction = {
        id: "uhCkkPrevious",
        creator: OTHER_PUBKEY_B64,
        amount: { "0": "5", "1": "-5" },
        details: { Proposal: { previous_proposal: null } },
      };
    });

    expect(el.previousProposalId).toBeNull();
    expect(el.originalTransaction).toBeNull();
    expect(el.shadowRoot.querySelector("select-contact")).not.toBeNull();
    await el.handleSubmit();

    expect(counterProposalMock).not.toHaveBeenCalled();
    expect(createProposalMock).toHaveBeenCalledWith(
      { "0": "-30625", "1": "100" },
      CP_PUBKEY_B64,
      "Order 1042"
    );
  });

  it("lets the person change every value, and add and remove rows on both sides", async () => {
    agentDataPresentMock.mockResolvedValue(true);
    const el = await openFromLink(fromLink());

    await edit(el, side(el, "debit", "sl-input")[0], "30000");
    await click(el, side(el, "debit", ".add-button")[0]);
    await pickUnit(el, side(el, "debit", "select-unit")[1], ZF);
    await edit(el, side(el, "debit", "sl-input")[1], "2");
    await click(el, side(el, "credit", ".add-button")[0]);
    await click(el, side(el, "credit", ".remove-button")[0]);
    await pickUnit(el, side(el, "credit", "select-unit")[0], USDT);
    await edit(el, side(el, "credit", "sl-input")[0], "7");
    await edit(el, el.shadowRoot.querySelector("sl-textarea#note"), "Order 1043");
    await chooseRecipient(el, OTHER_PUBKEY_B64);

    expect(side(el, "debit", ".link-price-line")).toHaveLength(0);
    expect(el.shadowRoot.querySelector("link-agent-key")).toBeNull();
    await el.handleSubmit();

    expect(createProposalMock).toHaveBeenCalledWith(
      { "0": "-30000", "2": "-2", "3": "7" },
      OTHER_PUBKEY_B64,
      "Order 1043"
    );
  });

  it.each([
    [
      "only one unit",
      [{ amount: "5", unit: HF }],
      [{ amount: "3", unit: HF }],
      "At least 2 different units must be used for bi-directional transactions",
    ],
    [
      "one unit on both sides",
      [
        { amount: "5", unit: HF },
        { amount: "1", unit: HOT },
      ],
      [{ amount: "3", unit: HF }],
      "A unit cannot be both credit and debit in the same transaction",
    ],
  ])("refuses a trade of %s", async (_case, give, get, refusal) => {
    agentDataPresentMock.mockResolvedValue(true);
    const el = await openFromLink({ to: CP_PUBKEY_B64, give, get });

    await el.handleSubmit();

    expect(el.toastMessage[0]).toBe(refusal);
    expect(createProposalMock).not.toHaveBeenCalled();
  });

  it("opens with the focus off its submit button", async () => {
    agentDataPresentMock.mockResolvedValue(true);
    const buttonClass = customElements.get("sl-button") ?? HTMLElement;
    const focus = vi.spyOn(buttonClass.prototype, "focus");

    const el = await openFromLink(fromLink());

    expect(el.counterpartyFound).toBe(true);
    expect(focus.mock.contexts).not.toContain(submitButton(el));
    focus.mockRestore();
  });

  describe("submit", () => {
    let hasFocus: ReturnType<typeof vi.spyOn>;
    let visibility: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      vi.useFakeTimers();
      hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
      visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      agentDataPresentMock.mockResolvedValue(true);
    });

    afterEach(() => {
      hasFocus.mockRestore();
      visibility.mockRestore();
      vi.useRealTimers();
    });

    it("keeps its submit button disabled and inert until the form has stayed in front for a second", async () => {
      const el = await openFromLink(fromLink());
      expect(submitButton(el).hasAttribute("disabled")).toBe(true);

      await vi.advanceTimersByTimeAsync(999);
      await click(el, submitButton(el));
      await press(el, submitButton(el));
      expect(createProposalMock).not.toHaveBeenCalled();
      expect(submitButton(el).hasAttribute("disabled")).toBe(true);

      await vi.advanceTimersByTimeAsync(1);
      await el.updateComplete;
      expect(submitButton(el).hasAttribute("disabled")).toBe(false);
      await click(el, submitButton(el));

      expect(createProposalMock).toHaveBeenCalledOnce();
    });

    it("stays disabled until the network finds the recipient", async () => {
      const answers = holdLookups();
      const el = await openFromLink(fromLink());
      await vi.advanceTimersByTimeAsync(1000);
      expect(submitButton(el).hasAttribute("disabled")).toBe(true);

      answers[0]!(true);
      await settle(el);

      expect(submitButton(el).hasAttribute("disabled")).toBe(false);
    });

    it("sends each row's amount text unchanged", async () => {
      const el = await openFromLink({
        to: CP_PUBKEY_B64,
        give: [{ amount: "12345678901.123456", unit: HF }],
        get: [{ amount: "12.50", unit: HOT }],
      });
      await vi.advanceTimersByTimeAsync(1000);

      await click(el, submitButton(el));

      expect(createProposalMock).toHaveBeenCalledWith(
        { "0": "-12345678901.123456", "1": "12.50" },
        CP_PUBKEY_B64,
        undefined
      );
    });

    it("ignores Enter and Ctrl+Enter outside its submit button, and takes Enter on it as a click", async () => {
      const el = await openFromLink(fromLink());
      await vi.advanceTimersByTimeAsync(1000);

      await press(el, side(el, "debit", "sl-input")[0]);
      await press(el, side(el, "debit", "sl-input")[0], { ctrlKey: true });
      await press(el, el.shadowRoot.querySelector("sl-textarea#note"), { ctrlKey: true });
      await press(el, el);
      expect(createProposalMock).not.toHaveBeenCalled();

      await press(el, submitButton(el));

      expect(createProposalMock).toHaveBeenCalledOnce();
    });

    async function reopen(el: any): Promise<void> {
      el.isOpen = false;
      await settle(el);
      el.isOpen = true;
      await settle(el);
    }

    it("opens a link once: the next open is a plain trade form while the host still holds it", async () => {
      const el = await openFromLink(fromLink());
      await reopen(el);
      el.transfers = [
        { amount: "5", unit: HF, type: "debit" },
        { amount: "5", unit: HOT, type: "credit" },
      ];
      await chooseRecipient(el, CP_PUBKEY_B64);

      expect(el.shadowRoot.querySelector(".link-form-notice")).toBeNull();
      await press(el, side(el, "debit", "sl-input")[0]);

      expect(createProposalMock).toHaveBeenCalledOnce();
      el.prefill = fromLink();
      await reopen(el);
      expect(el.shadowRoot.querySelector(".link-form-notice")).not.toBeNull();
    });
  });
});
