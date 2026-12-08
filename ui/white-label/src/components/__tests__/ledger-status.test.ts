import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The status line converts the base unit balance into the agent's reference currency. When the
 * conversion does not happen it shows the base unit balance instead, which is a different quantity
 * from the one the line normally shows: the figure moves and only the unit code beside it changes.
 * These hold the line saying so, and hold a sheet it could not read apart from a rate it does not
 * have.
 */

const { storeState, connectionServiceStub } = vi.hoisted(() => {
  const storeState = {
    balance: "10.3456789",
    proposed: "2.0000000",
    referenceCurrency: "EUR",
    showConverted: true,
    sheet: { status: "completed", value: [] as unknown[] },
  };
  return {
    storeState,
    connectionServiceStub: {
      unytStore: {
        ledger: {
          get: () => ({
            status: "completed",
            value: [
              {
                balance: { "0": storeState.balance },
                proposed_balance: { "0": storeState.proposed },
                fees_owed: {},
              },
            ],
          }),
        },
        globalUnits: {
          get: () => ({
            status: "completed",
            value: [
              {
                index: 0,
                unit_type: { MonetaryUnit: { precision: 6 } },
                unit_symbol: "ZF",
                unit_name: "Fuel",
              },
            ],
          }),
        },
        agentSettings: {
          get: () => ({
            status: "completed",
            value: [
              {
                referenceCurrency: storeState.referenceCurrency,
                showBalancesInPreferredCurrency: storeState.showConverted,
              },
            ],
          }),
        },
        latestConversionSheet: { get: () => storeState.sheet },
      },
    },
  };
});

vi.mock("../../services/client/connection-service", () => ({
  connectionService: connectionServiceStub,
}));

import "../ledger-status";
import { seedFxRate } from "../../__test-utils__/fx-rate-cache";
import { copy, getCopy } from "../../copy/copy";
import { setLocale } from "../../copy/locale-store";
import { refreshAllForLocale } from "../../copy/locale-refresh";
import { iconExists } from "../../__test-utils__/icon-assets";

/** A sheet priced at 2.5 reference units per base unit, carrying one forex rate. */
function sheet(entry: Record<string, unknown> = {}): any {
  return {
    hash: "uhCkksheet",
    timestamp: 0,
    entry: {
      // What the oracle publishes: the reference unit carries a glyph, never an ISO code.
      reference_unit: { symbol: "$", name: "US Dollar" },
      data: {
        "0": {
          current_price: "2.5",
          volume: "0",
          net_change: "0",
          sources: [],
          contract: null,
        },
      },
      forex_rates: [{ symbol: "EUR", name: "Euro", rate: "0.9" }],
      additional_data: null,
      global_definition: "uhCkkgd",
      ...entry,
    },
  };
}

function published(entry: Record<string, unknown> = {}) {
  return { status: "completed", value: [sheet(entry)] };
}

async function mount(): Promise<any> {
  const el: any = document.createElement("ledger-status");
  document.body.appendChild(el);
  await el.updateComplete;
  await el.updateComplete;
  return el;
}

const shown = (el: any, selector: string): string =>
  el.shadowRoot?.querySelector(selector)?.textContent?.trim() ?? "";

const amount = (el: any): string => shown(el, ".balance-value");
const unitCode = (el: any): string => shown(el, ".balance-unit");
const noteMessage = (el: any): string | null =>
  el.shadowRoot?.querySelector("sl-tooltip")?.getAttribute("content") ?? null;
const noteIcon = (el: any): string | null =>
  el.shadowRoot?.querySelector("sl-icon.conversion-note")?.getAttribute("name") ?? null;

/** What the fixture balances add up to, as the base unit renders it at precision 6. */
const AVAILABLE = "12.345678";

/** Drains an attempt so the render after it is not answered by one still in flight. */
const attemptSettled = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  storeState.balance = "10.3456789";
  storeState.proposed = "2.0000000";
  storeState.referenceCurrency = "EUR";
  storeState.showConverted = true;
  storeState.sheet = published();
  // The real rate cache, holding the only pair any test can hit: the currency a test names is what
  // decides whether it does.
  seedFxRate("USD->JPY", 100);
  fetchMock = vi.fn(async () => {
    throw new Error("no network in a test");
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a converted balance", () => {
  it("names the reference currency and marks nothing", async () => {
    const el = await mount();

    expect(amount(el)).toBe("27.78");
    expect(unitCode(el)).toBe("EUR");
    expect(noteMessage(el)).toBeNull();
  });

  it("converts what is available, not what has settled", async () => {
    storeState.proposed = "0";

    const el = await mount();

    expect(amount(el)).toBe("23.28");
  });

  it("converts through a cached rate when the sheet carries none", async () => {
    storeState.referenceCurrency = "JPY";

    const el = await mount();

    expect(amount(el)).toBe("3,086.42");
    expect(unitCode(el)).toBe("JPY");
    expect(noteMessage(el)).toBeNull();
  });

  it("asks for no rate it already holds", async () => {
    storeState.referenceCurrency = "JPY";

    await mount();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks for no rate the sheet carries itself", async () => {
    await mount();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("converts a zero balance rather than labelling it", async () => {
    storeState.balance = "0";
    storeState.proposed = "0";
    storeState.referenceCurrency = "USD";

    const el = await mount();

    expect(amount(el)).toBe("0.00");
    expect(unitCode(el)).toBe("USD");
    expect(noteMessage(el)).toBeNull();
  });
});

describe("a balance nothing has a rate for", () => {
  beforeEach(() => {
    storeState.referenceCurrency = "CHF";
  });

  it("keeps the base unit and says the balance is not converted", async () => {
    const el = await mount();

    expect(amount(el)).toBe(AVAILABLE);
    expect(unitCode(el)).toBe("ZF");
    expect(noteMessage(el)).toBe(getCopy("balance-not-converted"));
    expect(noteIcon(el)).toBe("info");
    expect(console.error).not.toHaveBeenCalled();
  });

  it("asks for the rate it says it is missing", async () => {
    await mount();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toContain("from=USD&to=CHF");
  });

  it("converts once the rate it asked for arrives", async () => {
    fetchMock.mockImplementation(async () => ({
      ok: true,
      json: async () => ({ rates: { CHF: 0.5 } }),
    }));

    const el = await mount();
    await attemptSettled();
    await el.updateComplete;

    expect(amount(el)).toBe("15.43");
    expect(unitCode(el)).toBe("CHF");
    expect(noteMessage(el)).toBeNull();
  });

  it("asks again for a rate it could not get only after a wait", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(1_000);

    const el = await mount();
    await attemptSettled();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    el.requestUpdate();
    await el.updateComplete;
    expect(fetchMock).toHaveBeenCalledTimes(1);

    now.mockReturnValue(1_000 + 61_000);
    el.requestUpdate();
    await el.updateComplete;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("labels a zero balance with the base unit, not the reference currency", async () => {
    storeState.balance = "0";
    storeState.proposed = "0";

    const el = await mount();

    expect(amount(el)).toBe("0");
    expect(unitCode(el)).toBe("ZF");
    expect(noteMessage(el)).toBe(getCopy("balance-not-converted"));
  });

  it("marks a balance no published sheet could convert", async () => {
    storeState.sheet = { status: "completed", value: [] };

    const el = await mount();

    expect(amount(el)).toBe(AVAILABLE);
    expect(unitCode(el)).toBe("ZF");
    expect(noteMessage(el)).toBe(getCopy("balance-not-converted"));
  });

  // getSheetRateToCurrency answers a rate it cannot parse with the same null as a rate it does not
  // hold, so the line can only say the rate is missing. Telling those apart is that function's to
  // make, not this component's.
  it("reads a rate that is present but not a number as no rate at all", async () => {
    storeState.referenceCurrency = "EUR";
    storeState.sheet = published({ forex_rates: [{ symbol: "EUR", name: "Euro", rate: {} }] });

    const el = await mount();

    expect(noteMessage(el)).toBe(getCopy("balance-not-converted"));
  });
});

describe("a sheet that has not answered yet", () => {
  beforeEach(() => {
    storeState.referenceCurrency = "CHF";
    storeState.sheet = { status: "pending", value: [] };
  });

  it("keeps the base unit and says the conversion is still loading", async () => {
    const el = await mount();

    expect(amount(el)).toBe(AVAILABLE);
    expect(unitCode(el)).toBe("ZF");
    expect(noteMessage(el)).toBe(getCopy("balance-conversion-loading"));
    expect(noteIcon(el)).toBe("pending");
    expect(console.error).not.toHaveBeenCalled();
  });

  it("reads differently from a sheet that answered with no rate", async () => {
    const loading = await mount();
    const loadingMessage = noteMessage(loading);
    const loadingIcon = noteIcon(loading);

    document.body.innerHTML = "";
    storeState.sheet = published();
    const answered = await mount();

    expect(noteMessage(answered)).toBe(getCopy("balance-not-converted"));
    expect(loadingMessage).not.toBe(noteMessage(answered));
    expect(loadingIcon).not.toBe(noteIcon(answered));
  });

  it("names a glyph the app ships", async () => {
    const el = await mount();

    expect(iconExists("material", noteIcon(el))).toBe(true);
  });

  it("asks for no rate while the sheet it would convert from is still loading", async () => {
    await mount();

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a sheet the app cannot read", () => {
  beforeEach(() => {
    storeState.referenceCurrency = "CHF";
    storeState.sheet = published({ forex_rates: "not a list" });
  });

  it("reads as its own state, not as a missing rate", async () => {
    const el = await mount();

    expect(amount(el)).toBe(AVAILABLE);
    expect(unitCode(el)).toBe("ZF");
    expect(noteMessage(el)).toBe(getCopy("balance-conversion-unreadable"));
    expect(noteIcon(el)).toBe("warning");
  });

  it("names the sheet that produced the exception", async () => {
    await mount();

    expect(console.error).toHaveBeenCalledWith(
      expect.anything(),
      "uhCkksheet",
      expect.any(TypeError)
    );
  });

  it("says so even when the price is unreadable too", async () => {
    storeState.sheet = published({
      forex_rates: "not a list",
      data: { "0": { current_price: "not a number" } },
    });

    const el = await mount();

    expect(noteMessage(el)).toBe(getCopy("balance-conversion-unreadable"));
  });

  it("says so when only the price is unreadable", async () => {
    storeState.referenceCurrency = "EUR";
    storeState.sheet = published({ data: { "0": { current_price: "" } } });

    const el = await mount();

    expect(noteMessage(el)).toBe(getCopy("balance-conversion-unreadable"));
    expect(console.error).toHaveBeenCalled();
  });

  it("says so rather than converting a real balance at a price of zero", async () => {
    storeState.referenceCurrency = "EUR";
    storeState.sheet = published({ data: { "0": { current_price: "0" } } });

    const el = await mount();

    expect(amount(el)).toBe(AVAILABLE);
    expect(unitCode(el)).toBe("ZF");
    expect(noteMessage(el)).toBe(getCopy("balance-conversion-unreadable"));
  });

  it("still converts, and stays quiet, when a cached rate answers instead", async () => {
    storeState.referenceCurrency = "JPY";

    const el = await mount();

    expect(amount(el)).toBe("3,086.42");
    expect(unitCode(el)).toBe("JPY");
    expect(noteMessage(el)).toBeNull();
  });

  it("keeps the balance on screen whatever the read threw", async () => {
    const broken = sheet();
    Object.defineProperty(broken.entry, "forex_rates", {
      get() {
        throw new RangeError("not the sheet's shape");
      },
    });
    storeState.sheet = { status: "completed", value: [broken] };

    const el = await mount();

    expect(amount(el)).toBe(AVAILABLE);
    expect(noteMessage(el)).toBe(getCopy("balance-conversion-unreadable"));
    expect(console.error).toHaveBeenCalledWith(
      expect.anything(),
      "uhCkksheet",
      expect.any(RangeError)
    );
  });
});

describe("the note itself", () => {
  beforeEach(() => {
    storeState.referenceCurrency = "CHF";
  });

  it("reads in the language the agent chose", async () => {
    const el = await mount();
    expect(noteMessage(el)).toBe(copy["balance-not-converted"]!["en-US"]);

    try {
      setLocale("de-DE");
      refreshAllForLocale();
      await el.updateComplete;

      expect(noteMessage(el)).toBe(copy["balance-not-converted"]!["de-DE"]);
    } finally {
      setLocale("en-US");
    }
  });

  it("names glyphs the app ships", async () => {
    const missing = await mount();
    expect(iconExists("material", noteIcon(missing))).toBe(true);

    storeState.sheet = published({ forex_rates: "not a list" });
    const unreadable = await mount();
    expect(iconExists("material", noteIcon(unreadable))).toBe(true);
  });

  it("reaches a reader who cannot hover", async () => {
    const el = await mount();
    const icon = el.shadowRoot.querySelector("sl-icon.conversion-note");

    expect(icon.getAttribute("label")).toBe(getCopy("balance-not-converted"));
  });
});

describe("a line that is not claiming a conversion", () => {
  it("marks nothing when the agent asked for the base unit", async () => {
    storeState.showConverted = false;

    const el = await mount();

    expect(amount(el)).toBe(AVAILABLE);
    expect(unitCode(el)).toBe("ZF");
    expect(noteMessage(el)).toBeNull();
  });
});
