import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "lit";

const { storeState, connectionServiceStub } = vi.hoisted(() => {
  const storeState = {
    feesOwed: {} as Record<string, string>,
    uiMode: 0 as number,
  };
  const completed = (value: unknown) => ({ get: () => ({ status: "completed", value }) });
  return {
    storeState,
    connectionServiceStub: {
      unytStore: {
        globalUnits: completed([
          {
            index: 0,
            unit_type: { MonetaryUnit: { precision: 6 } },
            unit_symbol: "ZF",
            unit_name: "Fuel",
          },
          {
            index: 1,
            unit_type: { MonetaryUnit: { precision: 6 } },
            unit_symbol: "HF",
            unit_name: "HoloFuel",
          },
          {
            index: 2,
            unit_type: { MeasurementUnit: { precision: 0 } },
            unit_symbol: "GETS",
            unit_name: "DHT Gets",
          },
        ]),
        ledger: {
          get: () => ({
            status: "completed",
            value: [
              { balance: { "0": "100" }, fees_owed: storeState.feesOwed, proposed_balance: {} },
            ],
          }),
        },
        creditLimit: completed([{}]),
        agentSettings: {
          get: () => ({ status: "completed", value: [{ uiMode: storeState.uiMode }] }),
        },
        latestConversionSheet: { get: () => ({ status: "pending" }) },
        lanes: completed([]),
      },
    },
  };
});

vi.mock("../../services/client/connection-service", () => ({
  connectionService: connectionServiceStub,
}));

import "../agent-dropdown";
import { UiMode } from "../../services/ui-mode";
import { setLocale } from "../../copy/locale-store";
import { getUnitTypeCopy } from "../../copy/unit-types";

function overview(): HTMLElement {
  const el = document.createElement("agent-dropdown") as any;
  const container = document.createElement("div");
  render(el.renderAccountOverview(), container);
  return container;
}

const unpaidRows = (container: HTMLElement): string[] =>
  Array.from(container.querySelectorAll(".unit-card-row-unpaid-fees")).map(node =>
    (node.textContent ?? "").replace(/\s+/g, " ").trim()
  );

beforeEach(() => {
  storeState.feesOwed = {};
  storeState.uiMode = UiMode.Advanced;
});

afterEach(() => {
  document.body.innerHTML = "";
  setLocale("en-US");
  vi.clearAllMocks();
});

/**
 * A unit's card states what it owes in unpaid fees, in the advanced view only:
 * the amount has already been deducted and is not spendable, so the normal view
 * would only raise questions.
 */
describe("agent-dropdown unpaid fees row", () => {
  it("states what a unit owes, on that unit's card only", () => {
    storeState.feesOwed = { "0": "2.5" };

    expect(unpaidRows(overview())).toEqual(["Unpaid Fees: 2.5 ZF"]);
  });

  it("states nothing for a unit that owes nothing", () => {
    storeState.feesOwed = {};

    expect(unpaidRows(overview())).toEqual([]);
  });

  it("states nothing in the basic view", () => {
    storeState.feesOwed = { "0": "2.5" };
    storeState.uiMode = UiMode.Basic;

    expect(unpaidRows(overview())).toEqual([]);
  });

  it("states one row per unit that owes something", () => {
    storeState.feesOwed = { "0": "2.5", "1": "7" };

    expect(unpaidRows(overview())).toEqual(["Unpaid Fees: 2.5 ZF", "Unpaid Fees: 7 HF"]);
  });
});

describe("agent-dropdown balances headings", () => {
  const headings = (container: HTMLElement): string[] =>
    Array.from(container.querySelectorAll(".unit-type-label")).map(node =>
      (node.textContent ?? "").trim()
    );

  it("heads monetary units as units of exchange and measurement units as units of measure", () => {
    expect(headings(overview())).toEqual(["Units of exchange", "Units of measure"]);
    expect(getUnitTypeCopy("MeasurementUnit")).toBe("Measurements");
  });

  it("heads them in the chosen locale", () => {
    setLocale("de-DE");

    expect(headings(overview())).toEqual(["Tauscheinheiten", "Maßeinheiten"]);
    expect(getUnitTypeCopy("MeasurementUnit")).toBe("Messungen");
  });
});
