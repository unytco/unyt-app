import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { connection, getCodeTemplateSimple } = vi.hoisted(() => {
  const units = [
    { index: 1, unit_symbol: "HOT", unit_name: "Holo Fuel", unit_description: "", unit_color: "" },
    { index: 2, unit_symbol: "USD", unit_name: "Dollar", unit_description: "", unit_color: "" },
  ];
  return {
    connection: {
      enqueueZomeCall: vi.fn(),
      client: { myPubKey: new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]) },
      myPubKeyB64: "uhCAk_payer",
      unytStore: {
        getLaneDefinitionsForUnitMap: vi.fn(async () => ["uhCEk_lane_definition"]),
        globalUnits: { get: () => ({ status: "completed", value: units }) },
        lanes: { get: () => ({ status: "completed", value: [] }) },
        agentSettings: { get: () => ({ status: "completed", value: [] }) },
      },
    },
    getCodeTemplateSimple: vi.fn(),
  };
});

vi.mock("../../../../services", () => ({ connectionService: connection }));
vi.mock("../../../../services/client/connection-service", () => ({
  connectionService: connection,
}));

vi.mock("../../../../services/components/code-template-service", () => ({
  codeTemplateService: { getCodeTemplateSimple },
}));

vi.mock("../../../../services/components/global-definition-service", () => ({
  globalDefinitionService: { getCurrentGlobalDefinition: vi.fn().mockResolvedValue(null) },
}));

vi.mock("../../../../services/db/contacts-db", () => ({
  contactsDB: {
    readContacts: vi.fn().mockResolvedValue({ valueNetwork: undefined, contacts: [] }),
    getContacts: vi.fn().mockResolvedValue([]),
    getContact: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../../../../services/db/agent-settings-db", () => ({
  agentSettingsDB: { getSettings: async () => ({}), getName: async () => "" },
}));

import "../act-on-agreement";
import type { Transaction } from "../../../../types/transactions";
import { stubCanvasContext } from "../../../../__test-utils__/app-shell";
import { callsTo } from "../../../../__test-utils__/zome-calls";

stubCanvasContext();

const AGREEMENT_ID = "uhCkk_agreement";
const EXECUTOR = "uhCAk_executor";
const PROVIDER = "uhCAk_provider";

const agreement = {
  id: AGREEMENT_ID,
  title: "Hosting",
  code_template_id: "uhCkk_template",
  executor_rules: { AuthorizedExecutor: EXECUTOR },
  input_rules: [],
  roles: [],
};

const TEMPLATE = {
  agreement_definition_input: {
    type: "object",
    properties: {
      expected_roles: {
        type: "array",
        items: [{ const: { id: "provider", parked_link_type: { ParkedData: true } } }],
      },
    },
    required: [],
  },
  runtime_input_signature: { type: "object", properties: {}, required: [] },
};

function invoice(id: string, amount: Record<string, string>): Transaction {
  return {
    id,
    tx_type: "Parked",
    amount,
    fee: {},
    counterparty: [],
    history: [],
    timestamp: 1_760_000_000_000_000,
    creator: PROVIDER,
    details: {
      Parked: {
        ea_id: AGREEMENT_ID,
        smart_agreement_title: agreement.title,
        executor: EXECUTOR,
        ct_role_id: "provider",
        role_display_name: "Provider",
        attached_payload: null,
        consumed_link: true,
      },
    },
  } as unknown as Transaction;
}

/** The invoices as the transactions view hands them to the pay dialog. */
function invoicesToPay(invoices: Transaction[]): Transaction {
  return {
    id: "uhCkk_invoices",
    tx_type: "GroupedParked",
    amount: {},
    fee: {},
    counterparty: [],
    history: [],
    timestamp: 1_760_000_000_000_000,
    creator: PROVIDER,
    details: {
      GroupedParked: {
        attached_transactions: invoices,
        required_action: "AcceptPayingParkedInvoice",
      },
    },
  } as unknown as Transaction;
}

async function settle(el: any) {
  await el.updateComplete;
  await new Promise(r => setTimeout(r, 0));
  await el.updateComplete;
}

async function openPayDialog(invoices: Transaction[]) {
  const el: any = document.createElement("act-on-agreement");
  document.body.appendChild(el);
  el.currentInteraction = invoicesToPay(invoices);
  el.currentActOn = { agreement, role: "provider" };
  el.isOpen = true;
  await settle(el);
  return el;
}

const SYMBOL_OF: Record<string, string> = { "1": "HOT", "2": "USD" };

/** "12.5 HOT 3 USD" as { HOT: 12.5, USD: 3 }. */
function readAmounts(text: string): Record<string, number> {
  const amounts: Record<string, number> = {};
  for (const [, value, symbol] of text.matchAll(/([\d.,]+)\s*([A-Z]+)/g)) {
    amounts[symbol!] = (amounts[symbol!] ?? 0) + Number(value!.replace(/,/g, ""));
  }
  return amounts;
}

const asShown = (amount: Record<string, string>): Record<string, number> =>
  Object.fromEntries(
    Object.entries(amount).map(([unit, value]) => [SYMBOL_OF[unit], Number(value)])
  );

const invoiceList = (el: any) => el.shadowRoot.querySelector("grouped-parked-dropdown");

/** Each invoice's amount, the Total to pay, and the "(n/m selected)" line, as the dialog shows them. */
async function shownAmounts(el: any) {
  const list = invoiceList(el);
  if (!list.shadowRoot.querySelector(".dropdown-content")) {
    list.shadowRoot.querySelector(".dropdown-trigger").click();
    await list.updateComplete;
  }
  const rows = [...list.shadowRoot.querySelectorAll(".transaction-item .transaction-amount")];
  const totalCard = [...list.shadowRoot.querySelectorAll(".amount-card")].find(
    card => card.querySelector(".amount-label")?.textContent?.trim() === "Total to pay"
  );
  return {
    invoices: rows.map(row => readAmounts(row.textContent ?? "")),
    total: readAmounts(totalCard?.querySelector(".amount-value")?.textContent ?? ""),
    count: list.shadowRoot.querySelector(".transaction-count")?.textContent?.trim(),
  };
}

async function untick(el: any, row: number) {
  const box = invoiceList(el).shadowRoot.querySelectorAll(".transaction-item sl-checkbox")[row];
  box.dispatchEvent(new CustomEvent("sl-change"));
  await settle(el);
}

const payCalls = () => callsTo(connection.enqueueZomeCall, "accept_paying_parked_invoice");

/** Presses Submit and returns the invoice copies the pay call carries: the extern sums their amounts. */
async function pay(el: any): Promise<Transaction[]> {
  const submit = el.shadowRoot.querySelector('[slot="footer"] sl-button[variant="primary"]');
  expect(submit.hasAttribute("disabled")).toBe(false);
  submit.click();
  await vi.waitFor(() => expect(payCalls()).toHaveLength(1));
  return payCalls()[0].payload.payload;
}

function sum(amounts: Record<string, number>[]): Record<string, number> {
  const total: Record<string, number> = {};
  for (const amount of amounts) {
    for (const [symbol, value] of Object.entries(amount)) {
      total[symbol] = (total[symbol] ?? 0) + value;
    }
  }
  return total;
}

beforeEach(() => {
  connection.enqueueZomeCall.mockReset().mockResolvedValue(undefined);
  getCodeTemplateSimple.mockReset().mockResolvedValue(TEMPLATE);
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("paying invoices sends the amounts the dialog shows", () => {
  it("pays a single invoice in the amount shown", async () => {
    const el = await openPayDialog([invoice("uhCkk_invoice_a", { "1": "12.5" })]);
    const shown = await shownAmounts(el);
    expect(shown.invoices).toEqual([{ HOT: 12.5 }]);

    const paid = (await pay(el)).map(copy => asShown(copy.amount));

    expect(paid).toEqual(shown.invoices);
    expect(sum(paid)).toEqual(shown.total);
  });

  it("pays several invoices in one payment, each and in total as shown", async () => {
    const el = await openPayDialog([
      invoice("uhCkk_invoice_a", { "1": "12.5" }),
      invoice("uhCkk_invoice_b", { "1": "7.25" }),
      invoice("uhCkk_invoice_c", { "2": "3" }),
    ]);
    const shown = await shownAmounts(el);
    expect(shown.invoices).toEqual([{ HOT: 12.5 }, { HOT: 7.25 }, { USD: 3 }]);
    expect(shown.total).toEqual({ HOT: 19.75, USD: 3 });

    const paid = (await pay(el)).map(copy => asShown(copy.amount));

    expect(paid).toEqual(shown.invoices);
    expect(sum(paid)).toEqual(shown.total);
  });

  it("totals only the ticked invoices, which is what the pay call sends", async () => {
    const el = await openPayDialog([
      invoice("uhCkk_invoice_a", { "1": "12.5" }),
      invoice("uhCkk_invoice_b", { "1": "7.25" }),
      invoice("uhCkk_invoice_c", { "2": "3" }),
    ]);
    expect((await shownAmounts(el)).total).toEqual({ HOT: 19.75, USD: 3 });

    await untick(el, 1);

    const shown = await shownAmounts(el);
    expect(shown.count).toBe("(2/3 selected)");
    expect(shown.total).toEqual({ HOT: 12.5, USD: 3 });

    const paid = (await pay(el)).map(copy => asShown(copy.amount));

    expect(paid).toEqual([{ HOT: 12.5 }, { USD: 3 }]);
    expect(sum(paid)).toEqual(shown.total);
  });

  it("holds Submit while no invoice is ticked", async () => {
    const el = await openPayDialog([invoice("uhCkk_invoice_a", { "1": "12.5" })]);
    await shownAmounts(el);

    await untick(el, 0);

    const submit = el.shadowRoot.querySelector('[slot="footer"] sl-button[variant="primary"]');
    expect(submit.hasAttribute("disabled")).toBe(true);
    await el.handleSubmit();
    expect(payCalls()).toHaveLength(0);
  });

  it("ticks every invoice of the next group the same dialog is handed", async () => {
    const el = await openPayDialog([invoice("uhCkk_invoice_a", { "1": "12.5" })]);
    await shownAmounts(el);

    el.currentInteraction = invoicesToPay([
      invoice("uhCkk_invoice_d", { "1": "12.5" }),
      invoice("uhCkk_invoice_e", { "1": "7.25" }),
      invoice("uhCkk_invoice_f", { "2": "3" }),
    ]);
    await settle(el);

    const shown = await shownAmounts(el);
    expect(shown.count).toBe("(3/3 selected)");
    expect(shown.total).toEqual({ HOT: 19.75, USD: 3 });

    const paid = (await pay(el)).map(copy => asShown(copy.amount));

    expect(sum(paid)).toEqual(shown.total);
  });
});
