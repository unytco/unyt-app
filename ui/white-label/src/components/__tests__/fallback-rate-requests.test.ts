import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Every component that shows a balance in the agent's reference currency asks the FX API for a rate
 * the conversion sheet does not carry, and each ask happens during a render that the answer itself
 * drives. These count the requests that reach api.frankfurter.dev, because a component that forgets
 * an attempt asks again for as long as it stays on screen.
 */

const { storeState, connectionServiceStub, globalDefinitionStub } = vi.hoisted(() => {
  const storeState = { referenceCurrency: "CHF", hasSheet: true };
  const completed = (value: unknown) => ({ get: () => ({ status: "completed", value }) });
  const sheet = {
    hash: "uhCkksheet",
    timestamp: 0,
    entry: {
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
    },
  };
  return {
    storeState,
    globalDefinitionStub: {
      getCurrentGlobalDefinition: async () => ({
        system_rave_agreements: { compute_transaction_fee: { unit_fees: [] } },
      }),
    },
    connectionServiceStub: {
      unytStore: {
        globalUnits: completed([
          {
            index: 0,
            unit_type: { MonetaryUnit: { precision: 6 } },
            unit_symbol: "ZF",
            unit_name: "Fuel",
          },
        ]),
        ledger: completed([{ balance: { "0": "100" }, proposed_balance: {}, fees_owed: {} }]),
        creditLimit: completed([{}]),
        lanes: completed([]),
        latestConversionSheet: {
          get: () => ({ status: "completed", value: storeState.hasSheet ? [sheet] : [] }),
        },
        agentSettings: {
          get: () => ({
            status: "completed",
            value: [
              {
                referenceCurrency: storeState.referenceCurrency,
                showBalancesInPreferredCurrency: true,
                uiMode: 1,
              },
            ],
          }),
        },
      },
    },
  };
});

vi.mock("../../services/client/connection-service", () => ({
  connectionService: connectionServiceStub,
}));

vi.mock("../../services/components/global-definition-service", () => ({
  globalDefinitionService: globalDefinitionStub,
}));

import "../agent-dropdown";
import "../dropdowns/select-unit";
import "../inputs/multi-amount-unit-input";
import { seedFxRate } from "../../__test-utils__/fx-rate-cache";

const FX_HOST = "https://api.frankfurter.dev/";

/** Lets an attempt reach its `finally`, which is the render the component would then run. */
const attemptSettled = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  storeState.referenceCurrency = "CHF";
  storeState.hasSheet = true;
  seedFxRate("USD->JPY", 100);
  fetchMock = vi.fn(async (): Promise<unknown> => {
    throw new Error("no network in a test");
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * Only the FX host: a mounted component also fetches Shoelace's icon data URIs, which say nothing
 * about the rate it asked for.
 */
const fxRequests = (): string[] =>
  fetchMock.mock.calls
    .map(call => String(call[0]))
    .filter(url => url.startsWith(FX_HOST))
    .map(url => new URL(url).search);

/** The FX host answers with a rate. Everything else, Shoelace's icons included, still refuses. */
function fxAnswers(rate: number): void {
  fetchMock.mockImplementation(async (input: unknown) => {
    if (!String(input).startsWith(FX_HOST)) throw new Error("no network in a test");
    return { ok: true, json: async () => ({ rates: { CHF: rate } }) };
  });
}

type Mounted = HTMLElement & { updateComplete: Promise<unknown>; requestUpdate: () => void };

function mount(tag: string): Mounted {
  const el = document.createElement(tag) as Mounted;
  document.body.appendChild(el);
  return el;
}

/**
 * Bounded, because a component that re-renders on its own answer never settles: without the bound a
 * regression here exhausts the heap instead of naming what broke.
 */
async function rendered(el: Mounted, tag: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const runaway = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${tag} never stopped re-rendering`)), 2_000);
  });
  try {
    await Promise.race([el.updateComplete, runaway]);
  } finally {
    clearTimeout(timer);
  }
}

/** A mounted component, re-rendered as many times as its own answer would make it. */
async function renderRounds(tag: string): Promise<void> {
  const el = mount(tag);
  await rendered(el, tag);
  for (let round = 0; round < 5; round += 1) {
    await attemptSettled();
    el.requestUpdate();
    await rendered(el, tag);
  }
}

const COMPONENTS = ["agent-dropdown", "select-unit", "multi-amount-unit-input"];

describe.each(COMPONENTS)("%s asking for a fallback rate", tag => {
  it("asks once, however many renders its own answer causes", async () => {
    await renderRounds(tag);

    expect(fxRequests()).toEqual(["?from=USD&to=CHF"]);
  });

  it("asks once when the answer arrives too, because the cache then holds it", async () => {
    fxAnswers(0.88);

    await renderRounds(tag);

    expect(fxRequests()).toEqual(["?from=USD&to=CHF"]);
  });

  it("renders again when the answer arrives, so the value it shows can convert", async () => {
    fxAnswers(0.88);
    const el = mount(tag);
    await rendered(el, tag);
    const renderAgain = vi.spyOn(el, "requestUpdate");

    await attemptSettled();

    expect(renderAgain).toHaveBeenCalled();
  });

  it("asks for nothing when the rate is already cached", async () => {
    storeState.referenceCurrency = "JPY";

    await renderRounds(tag);

    expect(fxRequests()).toEqual([]);
  });

  it("asks for nothing when the sheet carries the rate itself", async () => {
    storeState.referenceCurrency = "EUR";

    await renderRounds(tag);

    expect(fxRequests()).toEqual([]);
  });

  it("asks for nothing when no sheet says what to convert from", async () => {
    storeState.hasSheet = false;

    await renderRounds(tag);

    expect(fxRequests()).toEqual([]);
  });
});
