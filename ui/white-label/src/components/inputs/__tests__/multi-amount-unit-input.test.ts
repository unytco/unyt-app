import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The debit rows carry one asterisked fee estimate per charged unit. It is display
 * only: the DNA prices what it commits, so nothing here reaches the chain. The second
 * suite below covers the duplicate-unit warning the same rows raise.
 */

const { getCurrentGlobalDefinitionMock, connState, connectionServiceStub } = vi.hoisted(() => {
  const connState = {
    myPubKeyB64: "uhCAk_me" as string | null,
    units: [] as unknown[],
    sheet: null as unknown,
    settings: {} as Record<string, unknown>,
    balance: {} as Record<string, string>,
  };
  return {
    getCurrentGlobalDefinitionMock: vi.fn(),
    connState,
    connectionServiceStub: {
      get myPubKeyB64() {
        return connState.myPubKeyB64;
      },
      // `select-unit` renders inside every row and reads the same store.
      unytStore: {
        globalUnits: { get: () => ({ status: "completed", value: connState.units }) },
        ledger: {
          get: () => ({
            status: "completed",
            value: [{ balance: connState.balance, fees_owed: {}, proposed_balance: null }],
          }),
        },
        latestConversionSheet: {
          get: () =>
            connState.sheet
              ? { status: "completed", value: [connState.sheet] }
              : { status: "pending" },
        },
        agentSettings: { get: () => ({ status: "completed", value: [connState.settings] }) },
      },
    },
  };
});

vi.mock("../../../services", () => ({ connectionService: connectionServiceStub }));

vi.mock("../../../services/client/connection-service", () => ({
  connectionService: connectionServiceStub,
}));

vi.mock("../../../services/components/global-definition-service", () => ({
  globalDefinitionService: { getCurrentGlobalDefinition: getCurrentGlobalDefinitionMock },
}));

import "../multi-amount-unit-input";
import type { UnitFee } from "../../../types/global";
import type { UnitDetail } from "../../../types/lane";
import { iconExists } from "../../../__test-utils__/icon-assets";
import { unitFee } from "../../../__test-utils__/unit-fee";
import { seedFxRate } from "../../../__test-utils__/fx-rate-cache";
import { __resetFxRateState } from "../../../services/fx-rates-service";

const ZF = {
  index: 0,
  unit_type: { MonetaryUnit: { precision: 6 } },
  unit_symbol: "ZF",
  unit_name: "Fuel",
  unit_description: "",
  unit_color: "#111111",
} as unknown as UnitDetail;

const HF = {
  index: 1,
  unit_type: { MonetaryUnit: { precision: 6 } },
  unit_symbol: "HF",
  unit_name: "HoloFuel",
  unit_description: "",
  unit_color: "#222222",
} as unknown as UnitDetail;

const KWH = {
  index: 2,
  unit_type: { MeasurementUnit: { precision: 3 } },
  unit_symbol: "KWH",
  unit_name: "Kilowatt hour",
  unit_description: "",
  unit_color: "#333333",
} as unknown as UnitDetail;

/** No JPY rate, so JPY is the currency this sheet lacks. */
const SHEET = {
  hash: "uhCkk_sheet",
  timestamp: 0,
  entry: {
    reference_unit: { symbol: "$", name: "US Dollar" },
    data: {
      "1": { current_price: "0.0016", volume: "0", net_change: "0", sources: [], contract: null },
    },
    forex_rates: [{ symbol: "EUR", name: "Euro", rate: "0.93" }],
    additional_data: null,
    global_definition: "uhCkk_gd",
  },
};

function globalDef(unitFees: UnitFee[]) {
  return {
    id: "uhCkk_gd",
    system_rave_agreements: {
      compute_credit_limit: "ccl",
      compute_transaction_fee: { agreement: "ctf", unit_fees: unitFees },
    },
  };
}

async function mount(props: Record<string, unknown> = {}): Promise<any> {
  const el: any = document.createElement("multi-amount-unit-input");
  Object.assign(el, props);
  document.body.appendChild(el);
  await el.updateComplete;
  // connectedCallback reads the fee table off the global-definition cache.
  await Promise.resolve();
  await Promise.resolve();
  el.requestUpdate();
  await el.updateComplete;
  return el;
}

const feeLines = (el: any): string[] =>
  Array.from(el.shadowRoot.querySelectorAll(".fee-est-line")).map((node: any) =>
    (node.textContent ?? "").replace(/\s+/g, " ").trim()
  );

/** The keystroke path: the row's amount input reports a new value. */
async function type(el: any, value: string): Promise<void> {
  const input = el.shadowRoot.querySelector(".section.debit sl-input") as any;
  input.value = value;
  input.dispatchEvent(new CustomEvent("sl-input"));
  await el.updateComplete;
}

beforeEach(() => {
  connState.myPubKeyB64 = "uhCAk_me";
  connState.units = [ZF, HF];
  connState.sheet = null;
  connState.settings = {};
  connState.balance = {};
  localStorage.clear();
  __resetFxRateState();
  getCurrentGlobalDefinitionMock.mockReset().mockResolvedValue(globalDef([unitFee()]));
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("multi-amount-unit-input fee estimate", () => {
  it("states the fee for a charged debit unit, marked an estimate", async () => {
    const el = await mount({ amounts: [{ amount: "1000", unit: ZF, type: "debit" }] });

    expect(feeLines(el)).toEqual(["*est. fee 10 ZF"]);
  });

  it("follows the amount as it is typed", async () => {
    const el = await mount({ amounts: [{ amount: "1000", unit: ZF, type: "debit" }] });

    await type(el, "2000");
    expect(feeLines(el)).toEqual(["*est. fee 20 ZF"]);

    await type(el, "2500");
    expect(feeLines(el)).toEqual(["*est. fee 25 ZF"]);

    await type(el, "");
    expect(feeLines(el)).toEqual([]);
  });

  it("states nothing for a unit the definition charges no fee on", async () => {
    const el = await mount({ amounts: [{ amount: "1000", unit: HF, type: "debit" }] });

    expect(feeLines(el)).toEqual([]);
  });

  it("states nothing when the viewer is exempt on that unit", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue(
      globalDef([unitFee({ exempt_agents: ["uhCAk_me"] })])
    );

    const el = await mount({ amounts: [{ amount: "1000", unit: ZF, type: "debit" }] });

    expect(feeLines(el)).toEqual([]);
  });

  it("states the cap once the percent passes it", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue(globalDef([unitFee({ fee_cap: "5" })]));

    const el = await mount({ amounts: [{ amount: "1000", unit: ZF, type: "debit" }] });

    expect(feeLines(el)).toEqual(["*est. fee 5 ZF"]);
  });

  it("states one line per charged unit", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue(
      globalDef([unitFee(), unitFee({ unit_index: 1 })])
    );

    const el = await mount({
      amounts: [
        { amount: "1000", unit: ZF, type: "debit" },
        { amount: "500", unit: HF, type: "debit" },
      ],
    });

    expect(feeLines(el)).toEqual(["*est. fee 10 ZF", "*est. fee 5 HF"]);
  });

  it("charges only the debit row on a form showing both sides", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue(
      globalDef([unitFee(), unitFee({ unit_index: 1 })])
    );

    const el = await mount({
      visibleSections: "both",
      amounts: [
        { amount: "1000", unit: ZF, type: "debit" },
        { amount: "500", unit: HF, type: "credit" },
      ],
    });

    expect(feeLines(el)).toEqual(["*est. fee 10 ZF"]);
  });

  it("states nothing on a credit-only form: only the sending side is charged", async () => {
    const el = await mount({
      visibleSections: "credit",
      amounts: [{ amount: "1000", unit: ZF, type: "credit" }],
    });

    expect(feeLines(el)).toEqual([]);
  });

  it("states nothing when the definition carries no readable fee table", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue({ id: "uhCkk_gd" });
    const reported = vi.spyOn(console, "error").mockImplementation(() => {});

    const el = await mount({ amounts: [{ amount: "1000", unit: ZF, type: "debit" }] });

    expect(feeLines(el)).toEqual([]);
    expect(reported).toHaveBeenCalled();
  });

  it("states nothing when the fee table could not be read", async () => {
    getCurrentGlobalDefinitionMock.mockRejectedValue(new Error("offline"));
    const reported = vi.spyOn(console, "error").mockImplementation(() => {});

    const el = await mount({ amounts: [{ amount: "1000", unit: ZF, type: "debit" }] });

    expect(feeLines(el)).toEqual([]);
    expect(reported).toHaveBeenCalled();
  });
});

describe("multi-amount-unit-input duplicate-unit warning", () => {
  it("leads with a warning glyph the app ships", async () => {
    const el = await mount({ visibleSections: "both" });
    el._showDuplicateWarning = true;
    await el.updateComplete;

    const icon = el.shadowRoot.querySelector(".duplicate-warning sl-icon");
    expect(icon?.getAttribute("name")).toBe("warning");
    expect(iconExists("material", icon?.getAttribute("name"))).toBe(true);
  });

  it("raises the warning when the same unit is picked on both sides, and clears the other row", async () => {
    const el = await mount({
      visibleSections: "both",
      amounts: [
        { amount: "10", unit: ZF, type: "debit" },
        { amount: "5", unit: HF, type: "credit" },
      ],
    });

    const creditSelect = el.shadowRoot.querySelector(".section.credit select-unit") as HTMLElement;
    creditSelect.dispatchEvent(new CustomEvent("unit-selected", { detail: { unit: ZF } }));
    await el.updateComplete;

    expect(el.shadowRoot.querySelector(".duplicate-warning")).not.toBeNull();
    expect(el.amounts.find((a: any) => a.type === "debit").unit).toBeNull();
  });
});

describe("multi-amount-unit-input rows a link filled", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const SHEET_TIME = new Date(2026, 10, 30, 14, 0).getTime() * 1000;
  const priced = {
    amount: "30625",
    unit: HF,
    type: "debit" as const,
    price: { value: "49", currency: "USD", rate: "0.0016", sheetTime: SHEET_TIME },
  };

  const priceLines = (el: any): string[] =>
    Array.from(el.shadowRoot.querySelectorAll(".link-price-line")).map((node: any) =>
      (node.textContent ?? "").replace(/\s+/g, " ").trim()
    );

  const valueLines = (el: any): string[] =>
    Array.from(el.shadowRoot.querySelectorAll(".est-value-line:not(.fee-est-line)")).map(
      (node: any) => (node.textContent ?? "").replace(/\s+/g, " ").trim()
    );

  const pickerFiat = (el: any): string[] => {
    const picker = el.shadowRoot.querySelector("select-unit");
    return Array.from(picker.shadowRoot.querySelectorAll(".token-shortcode, .balance-fiat")).map(
      (node: any) => (node.textContent ?? "").replace(/\s+/g, " ").trim()
    );
  };

  it("shows a measurement unit in its row, and keeps it out of the picker", async () => {
    connState.units = [ZF, HF, KWH];

    const el = await mount({
      filterOutMeasurementUnits: true,
      amounts: [{ amount: "5", unit: KWH, type: "debit" }],
    });

    const picker = el.shadowRoot.querySelector("select-unit");
    expect(picker.shadowRoot.querySelector(".trigger-label").textContent.trim()).toBe("KWH");
    const listed = Array.from(picker.shadowRoot.querySelectorAll(".token-name")).map((node: any) =>
      node.textContent.trim()
    );
    expect(listed).toEqual(["Fuel", "HoloFuel"]);
  });

  it("shows the price, the rate and the sheet's time beside an amount a price filled", async () => {
    const el = await mount({ fromLink: true, amounts: [priced] });

    expect(priceLines(el)).toEqual(["49 USD at 0.0016 USD per HF, prices of 14:00"]);
  });

  it("drops the price line once the row's amount changes", async () => {
    const el = await mount({ fromLink: true, amounts: [priced] });
    expect(priceLines(el)).toHaveLength(1);

    await type(el, "30000");

    expect(priceLines(el)).toEqual([]);
  });

  it("drops the price line once the row's unit changes", async () => {
    const el = await mount({ fromLink: true, amounts: [priced] });
    expect(priceLines(el)).toHaveLength(1);

    const picker = el.shadowRoot.querySelector("select-unit") as HTMLElement;
    picker.dispatchEvent(new CustomEvent("unit-selected", { detail: { unit: ZF } }));
    await el.updateComplete;

    expect(priceLines(el)).toEqual([]);
  });

  it("drops the price line once another row takes the row's unit", async () => {
    const el = await mount({
      fromLink: true,
      visibleSections: "both",
      amounts: [priced, { amount: "5", unit: ZF, type: "credit" }],
    });
    expect(priceLines(el)).toHaveLength(1);

    const creditPicker = el.shadowRoot.querySelector(".section.credit select-unit") as HTMLElement;
    creditPicker.dispatchEvent(new CustomEvent("unit-selected", { detail: { unit: HF } }));
    await el.updateComplete;

    expect(priceLines(el)).toEqual([]);
  });

  it("values a link form in another currency from the sheet's rate", async () => {
    connState.sheet = SHEET;
    connState.settings = { referenceCurrency: "EUR" };

    const el = await mount({
      fromLink: true,
      amounts: [{ amount: "1000", unit: HF, type: "debit" }],
    });

    expect(valueLines(el)).toEqual(["*est. value EUR 1.49 Euro"]);
  });

  it("values a link form in no currency the sheet lacks, also with an API rate held", async () => {
    connState.sheet = SHEET;
    connState.settings = { referenceCurrency: "JPY" };
    connState.balance = { "1": "1000" };
    seedFxRate("USD->JPY", 150);
    const amounts = [{ amount: "1000", unit: HF, type: "debit" }];

    // The same rows outside a link form take the held rate, so the fixture reaches the API path.
    const plain = await mount({ amounts });
    expect(valueLines(plain)).toEqual(["*est. value JPY 240.00 JPY (API fallback)"]);
    expect(pickerFiat(plain)).toEqual(["ZF", "HF • $0.24", "JPY 240.00"]);
    plain.remove();

    const fromLink = await mount({ fromLink: true, amounts });
    expect(valueLines(fromLink)).toEqual([]);
    expect(pickerFiat(fromLink)).toEqual(["ZF", "HF"]);
  });

  it("asks the rate API nothing for a link form", async () => {
    connState.sheet = SHEET;
    connState.settings = { referenceCurrency: "JPY" };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const amounts = [{ amount: "1000", unit: HF, type: "debit" }];

    const fromLink = await mount({ fromLink: true, amounts });
    expect(fetchSpy).not.toHaveBeenCalled();
    fromLink.remove();

    // The same rows outside a link form do ask, so the fixture reaches the request.
    await mount({ amounts });
    expect(fetchSpy).toHaveBeenCalled();
  });
});

describe("multi-amount-unit-input moving an amount without drag and drop", () => {
  const moveButtons = (el: any): HTMLElement[] => [
    ...el.shadowRoot.querySelectorAll('[data-testid="unyt-amount-move"]'),
  ];

  it("moves an amount to the other side, and warns when that side holds its unit already", async () => {
    const el = await mount({
      visibleSections: "both",
      allowMultiple: true,
      amounts: [
        { amount: "10", unit: ZF, type: "debit" },
        { amount: "5", unit: HF, type: "debit" },
        { amount: "2", unit: ZF, type: "credit" },
      ],
    });
    const changed = vi.fn();
    el.addEventListener("amounts-change", changed);

    moveButtons(el)[0]!.click();
    moveButtons(el)[1]!.click();
    await el.updateComplete;

    expect(el.amounts.map((a: any) => a.type)).toEqual(["debit", "credit", "credit"]);
    expect(changed).toHaveBeenCalledOnce();
    expect(
      el.shadowRoot.querySelector('[data-testid="unyt-amount-duplicate-warning"]')
    ).not.toBeNull();
  });

  it("offers no move on a disabled form, nor on one that takes a single amount", async () => {
    const amounts = [
      { amount: "10", unit: ZF, type: "debit" },
      { amount: "5", unit: HF, type: "credit" },
    ];
    const open = await mount({ visibleSections: "both", amounts });
    const disabled = await mount({ visibleSections: "both", disabled: true, amounts });
    const single = await mount({ visibleSections: "both", allowMultiple: false, amounts });

    expect(moveButtons(open)).toHaveLength(2);
    expect(moveButtons(disabled)).toEqual([]);
    expect(moveButtons(single)).toEqual([]);
  });

  it("offers no move that would empty a side the form needs, nor on a form with one side", async () => {
    const twoSided = await mount({
      visibleSections: "both",
      requireBothCreditAndDebit: true,
      amounts: [
        { amount: "10", unit: ZF, type: "debit" },
        { amount: "5", unit: HF, type: "credit" },
      ],
    });
    const oneSided = await mount({
      visibleSections: "debit",
      amounts: [{ amount: "10", unit: ZF, type: "debit" }],
    });

    expect(moveButtons(twoSided)).toEqual([]);
    expect(moveButtons(oneSided)).toEqual([]);
  });
});
