import { afterEach, describe, expect, it, vi } from "vitest";

const { units } = vi.hoisted(() => ({ units: [] as unknown[] }));

vi.mock("../../../services/client/connection-service", () => ({
  ConnectionService: class {},
  connectionService: {
    get unytStore() {
      return store;
    },
  },
}));

import { render } from "lit";
import "../grouped-parked-dropdown";
import { createUnytType } from "../../../types/lane";
import { stubCanvasContext } from "../../../__test-utils__/app-shell";

stubCanvasContext();

/** Every signal but the unit list answers "completed, nothing". */
const namedSignals: Record<string, unknown> = {};
const store: any = new Proxy(
  {
    globalUnits: { get: () => ({ status: "completed", value: units }) },
  },
  {
    get(target: any, prop: string) {
      if (prop in target) return target[prop];
      return (namedSignals[prop] ??= { get: () => ({ status: "completed", value: [] }) });
    },
  }
);

function monetaryUnit(index: number, symbol: string, precision: number) {
  return {
    index,
    unit_symbol: symbol,
    unit_type: createUnytType("MonetaryUnit", { precision, is_external: false }),
  };
}

function amountText(amount: Record<string, string>): string {
  const el: any = document.createElement("grouped-parked-dropdown");
  const host = document.createElement("div");
  render(el.formatAmount(amount), host);
  return (host.textContent ?? "").replace(/\s+/g, " ").trim();
}

describe("a grouped parked amount", () => {
  afterEach(() => {
    units.length = 0;
  });

  it("keeps every digit the DNA sent", () => {
    units.push(monetaryUnit(1, "ZF", 6));
    expect(amountText({ "1": "999999999999.999999" })).toBe("999,999,999,999.999999 ZF");
  });

  it("caps the decimals at the unit's precision", () => {
    units.push(monetaryUnit(1, "ZF", 2));
    expect(amountText({ "1": "999999999999.999999" })).toBe("999,999,999,999.99 ZF");
  });

  it("names a unit it cannot resolve rather than dropping the amount", () => {
    expect(amountText({ "7": "12.5" })).toBe("12.5 Units");
  });

  it("says zero units when there is nothing to show", () => {
    expect(amountText({})).toBe("0 Units");
  });
});

describe("the totals of links waiting to execute", () => {
  afterEach(() => {
    units.length = 0;
    document.body.innerHTML = "";
  });

  const link = (kind: "Parked" | "ParkedSpend", amount: string) => ({
    id: `uhCkk_${kind}_${amount}`,
    tx_type: kind,
    amount: { "1": amount },
    timestamp: 1_760_000_000_000_000,
    creator: "uhCAk_provider",
    details: { [kind]: { ea_id: "uhCkk_agreement", attached_payload: null } },
  });

  it("count only the ticked links, and hand only those on to execute", async () => {
    units.push(monetaryUnit(1, "HOT", 2));
    const el: any = document.createElement("grouped-parked-dropdown");
    el.transaction = {
      id: "uhCkk_agreement",
      tx_type: "GroupedParked",
      amount: {},
      details: {
        GroupedParked: {
          attached_transactions: [
            link("Parked", "5"),
            link("ParkedSpend", "2"),
            link("ParkedSpend", "3"),
          ],
          required_action: "Execute",
        },
      },
    };
    let handedOn: string[] = [];
    el.addEventListener("selection-changed", (e: CustomEvent) => {
      handedOn = e.detail.selectedTransactions.map((tx: { id: string }) => tx.id);
    });
    document.body.appendChild(el);
    await el.updateComplete;
    el.shadowRoot.querySelector(".dropdown-trigger").click();
    await el.updateComplete;

    el.shadowRoot
      .querySelectorAll(".transaction-item sl-checkbox")[2]
      .dispatchEvent(new CustomEvent("sl-change"));
    await el.updateComplete;

    const totals = Object.fromEntries(
      [...el.shadowRoot.querySelectorAll(".amount-card")].map(card => [
        card.querySelector(".amount-label").textContent.trim(),
        card.querySelector(".amount-value").textContent.replace(/\s+/g, " ").trim(),
      ])
    );
    expect(totals).toEqual({ "Total Invoiced": "5 HOT", "Total Spent": "2 HOT" });
    expect(handedOn).toEqual(["uhCkk_Parked_5", "uhCkk_ParkedSpend_2"]);
  });
});
