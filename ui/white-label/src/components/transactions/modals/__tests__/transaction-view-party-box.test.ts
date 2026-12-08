import { afterEach, describe, expect, it } from "vitest";
import { render } from "lit";

/**
 * Interaction Details states each unit's amount on its own line, with the fee charged on
 * that unit beside it. Only the sending side is charged, so the receiver box states no
 * fee. Below the amounts, every box and trade section counts its units, and states beside
 * the count what those units are worth in the viewer's currency when a conversion sheet
 * prices them.
 *
 * The party box is rendered on its own, as the Bridges header is in
 * transactions-view.test.ts, so the assertion does not depend on the whole
 * store-backed modal mounting.
 */

import { encodeHashToBase64 } from "@holochain/client";
import "../transaction-view";
import { getCopy } from "../../../../copy/copy";
import { connectionService } from "../../../../services/client/connection-service";
import type { UnitDetail } from "../../../../types/lane";
import { TransactionType, type Transaction, type Units } from "../../../../types/transactions";

const UNITS = [
  { index: 0, unit_type: "Unyt", unit_symbol: "ZF", unit_name: "Fuel" },
  { index: 1, unit_type: "Unyt", unit_symbol: "HF", unit_name: "HoloFuel" },
  { index: 2, unit_type: "Unyt", unit_symbol: "CR", unit_name: "Credit" },
] as unknown as UnitDetail[];

const SPENDER = "uhCAk_spender";
const RECEIVER = "uhCAk_receiver";

const price = (current_price: string) => ({
  current_price,
  volume: "0",
  net_change: "0",
  sources: [],
  contract: null,
});

/** A sheet in US dollars pricing ZF at 0.25 and HF at 1.5, and CR not at all. */
const SHEET = {
  hash: "uhCkk_sheet",
  timestamp: 1_700_000_000_000_000,
  entry: {
    reference_unit: { symbol: "USD", name: "US Dollar" },
    data: { "0": price("0.25"), "1": price("1.5") },
    forex_rates: [],
    additional_data: null,
    global_definition: "uhCkk_gd",
  },
};

/** The two store reads a value comes from: the latest conversion sheet and the viewer's
 * reference currency. */
function priceWith(sheet: typeof SHEET | null) {
  connectionService.unytStore = {
    latestConversionSheet: { get: () => ({ status: "completed", value: sheet ? [sheet] : [] }) },
    agentSettings: { get: () => ({ status: "completed", value: { referenceCurrency: "USD" } }) },
  } as any;
}

const text = (node: Element | null | undefined): string | null =>
  node ? (node.textContent ?? "").replace(/\s+/g, " ").trim() : null;

function partyBox(
  role: "spender" | "receiver",
  fee: Units,
  amountEntries: [string, string][]
): HTMLElement {
  const el = document.createElement("transaction-view") as any;
  const container = document.createElement("div");
  render(el._renderTxDetailPartyBox(SPENDER, role, fee, amountEntries, UNITS), container);
  return container;
}

/** Each amount line as the viewer reads it: the amount, and what sits beside it. */
const amountLines = (container: HTMLElement) =>
  Array.from(container.querySelectorAll(".tx-amount-line")).map(line => ({
    amount: text(line.querySelector(".tx-amount")),
    fee: text(line.querySelector(".tx-amount-fee")),
  }));

const feesStated = (container: HTMLElement): string[] =>
  amountLines(container).flatMap(line => (line.fee ? [line.fee] : []));

const charged = (amount: string) => `${getCopy("fee-charged")}: ${amount}`;
const units = (count: number) => `${getCopy("total-units")}: ${count}`;

/** The line under the amounts, split into the parts it holds. */
function totalLine(container: HTMLElement) {
  const line = container.querySelector(".tx-party-total");
  if (!line) return null;
  return {
    count: text(line.querySelector(".tx-party-count")),
    estimate: text(line.querySelector(".tx-party-estimate")),
  };
}

/** A commitment the spender sent, charged on the unit it sent. */
function commitment(fee: Units, amount: Units = { "0": "-100" }): Transaction {
  return {
    id: "uhCkk_commitment",
    tx_type: TransactionType.Commitment,
    amount,
    fee,
    counterparty: [RECEIVER],
    history: [],
    timestamp: 1_700_000_000_000_000,
    creator: SPENDER,
    details: {
      Commitment: {
        proposal_hash: null,
        payload: "None",
        ledger: { balance: { "0": "-110" }, fees_owed: { "0": "10" } },
        global_definition: "uhCkk_gd",
        lane_definitions: [],
      },
    } as any,
  } as Transaction;
}

/** The boxes the modal builds for a viewer, from the transaction alone. */
function partyBoxesFor(viewer: string, tx: Transaction): HTMLElement {
  const el = document.createElement("transaction-view") as any;
  const container = document.createElement("div");
  render(el._renderAgreementPartyBoxes(tx, viewer, UNITS), container);
  return container;
}

afterEach(() => {
  connectionService.unytStore = undefined;
  document.body.innerHTML = "";
});

describe("Interaction Details amount lines", () => {
  it("states each unit's own fee on that unit's line, and nothing beside a unit charged nothing", () => {
    const container = partyBox("spender", { "0": "10", "1": "5" }, [
      ["0", "-100"],
      ["1", "-50"],
      ["2", "-30"],
    ]);

    expect(amountLines(container)).toEqual([
      { amount: "-100 ZF", fee: charged("10 ZF") },
      { amount: "-50 HF", fee: charged("5 HF") },
      { amount: "-30 CR", fee: null },
    ]);
  });

  it("states no fee in the receiver box, which was charged nothing", () => {
    const container = partyBox("receiver", { "0": "10" }, [["0", "100"]]);

    expect(amountLines(container)).toEqual([{ amount: "100 ZF", fee: null }]);
  });

  it("states no fee when the transaction was charged nothing", () => {
    expect(feesStated(partyBox("spender", {}, [["0", "-100"]]))).toEqual([]);
  });

  it("ignores a zero a map should never carry", () => {
    expect(feesStated(partyBox("spender", { "0": "0" }, [["0", "-100"]]))).toEqual([]);
  });

  // The boxes are wired from the transaction's own fee, not from its amount.
  it("the spender's box states each fee the transaction carries", () => {
    const tx = commitment({ "0": "10", "1": "5" }, { "0": "-100", "1": "-50", "2": "-30" });

    expect(feesStated(partyBoxesFor(SPENDER, tx))).toEqual([charged("10 ZF"), charged("5 HF")]);
  });

  it("the receiver's box states none of it", () => {
    const container = partyBoxesFor(RECEIVER, commitment({ "0": "10" }));

    expect(container.querySelector(".tx-party-box")).not.toBeNull();
    expect(feesStated(container)).toEqual([]);
  });
});

describe("Interaction Details unit total", () => {
  it("counts a single unit", () => {
    expect(totalLine(partyBox("spender", {}, [["0", "-100"]]))).toEqual({
      count: units(1),
      estimate: null,
    });
  });

  it("counts every unit in the box", () => {
    const container = partyBox("receiver", {}, [
      ["0", "100"],
      ["1", "50"],
      ["2", "30"],
    ]);

    expect(totalLine(container)?.count).toBe(units(3));
  });

  it("states a box with no amounts no count", () => {
    expect(totalLine(partyBox("spender", {}, []))).toBeNull();
  });

  it("puts the value of the spender's units on the count's line", () => {
    priceWith(SHEET);

    expect(totalLine(partyBoxesFor(SPENDER, commitment({ "0": "1" })))).toEqual({
      count: units(1),
      estimate: "≈ 25.00 USD",
    });
  });

  it("puts the value of the receiver's units on the count's line", () => {
    priceWith(SHEET);
    const tx = commitment({}, { "0": "-100", "1": "-50" });

    expect(totalLine(partyBoxesFor(RECEIVER, tx))).toEqual({
      count: units(2),
      estimate: "≈ 100.00 USD",
    });
  });

  it("values only the units the sheet prices", () => {
    priceWith(SHEET);

    expect(
      totalLine(
        partyBox("spender", {}, [
          ["0", "-100"],
          ["2", "-30"],
        ])
      )?.estimate
    ).toBe("≈ 25.00 USD");
  });

  it("states the count alone when there is no sheet to value it", () => {
    priceWith(null);

    expect(totalLine(partyBox("spender", {}, [["0", "-100"]]))).toEqual({
      count: units(1),
      estimate: null,
    });
  });
});

/** A mixed-sign amount is a trade, which lays out as one card rather than two boxes.
 * The Fees column states a trade's fee, so the details behind it must too. */
describe("Interaction Details trade card", () => {
  function trade(amount: Units, fee: Units): Transaction {
    return { ...commitment(fee), id: "uhCkk_trade", amount } as Transaction;
  }

  const section = (container: HTMLElement, which: "spender" | "receiver") =>
    container.querySelector(`.${which}-section`) as HTMLElement;

  it("states the fee beside what the sender sends", () => {
    const container = partyBoxesFor(SPENDER, trade({ "0": "-100", "1": "50" }, { "0": "10" }));

    expect(container.querySelector(".trade-card-wrapper")).not.toBeNull();
    expect(amountLines(section(container, "spender"))).toEqual([
      { amount: "-100 ZF", fee: charged("10 ZF") },
    ]);
    expect(amountLines(section(container, "receiver"))).toEqual([{ amount: "50 HF", fee: null }]);
  });

  it("states none of it to the counterparty, whose entry this is not", () => {
    const container = partyBoxesFor(RECEIVER, trade({ "0": "-100", "1": "50" }, { "0": "10" }));

    expect(container.querySelector(".trade-card-wrapper")).not.toBeNull();
    expect(feesStated(container)).toEqual([]);
  });

  it("counts and values each section from its own units", () => {
    priceWith(SHEET);
    const container = partyBoxesFor(
      SPENDER,
      trade({ "0": "-100", "2": "-30", "1": "50" }, { "0": "10" })
    );

    expect(totalLine(section(container, "spender"))).toEqual({
      count: units(2),
      estimate: "≈ 25.00 USD",
    });
    expect(totalLine(section(container, "receiver"))).toEqual({
      count: units(1),
      estimate: "≈ 75.00 USD",
    });
  });

  it("values the counterparty's sections from their side of the trade", () => {
    priceWith(SHEET);
    const container = partyBoxesFor(RECEIVER, trade({ "0": "-100", "1": "50" }, { "0": "10" }));

    expect(totalLine(section(container, "spender"))?.estimate).toBe("≈ 75.00 USD");
    expect(totalLine(section(container, "receiver"))?.estimate).toBe("≈ 25.00 USD");
  });
});

/** The layout an entry takes decides whether it gets party boxes at all, so this renders the
 * whole modal, once for each party as the viewer. */
describe("Interaction Details of an agreement receipt", () => {
  const PAYER_KEY = new Uint8Array(39).fill(1);
  const COLLECTOR_KEY = new Uint8Array(39).fill(2);
  const payer = encodeHashToBase64(PAYER_KEY);
  const collector = encodeHashToBase64(COLLECTOR_KEY);

  /** The receipt the collector made of what an executed agreement paid it, as the transactor
   * returns it: the RAVE's allocation as its amount, the spender behind it as its counterparty,
   * no fee, and the RAVE as its history. */
  function agreementReceipt(): Transaction {
    const rave = {
      id: "uhCkk_rave",
      tx_type: TransactionType.RAVE,
      amount: { "0": "30" },
      fee: {},
      counterparty: [payer, collector],
      history: [],
      timestamp: 1_700_000_000_000_000,
      creator: payer,
      details: {
        RAVE: {
          total_amount: { "0": "30" },
          spenders: [payer],
          receivers: [collector],
          smart_agreement: "uhCkk_agreement",
          smart_agreement_title: "Proof of Service",
          lane_definitions: [],
        },
      },
    };
    return {
      id: "uhCkk_receipt",
      tx_type: TransactionType.Receipt,
      amount: { "0": "30" },
      fee: {},
      counterparty: [payer],
      history: [rave],
      timestamp: 1_700_000_300_000_000,
      creator: collector,
      details: {
        Receipt: {
          source: { ExecutionInstance: rave.id },
          payload: "None",
          ledger: { balance: { "0": "30" }, fees_owed: {} },
        },
      },
    } as unknown as Transaction;
  }

  function boxesSeenBy(viewer: Uint8Array) {
    connectionService.client = { myPubKey: viewer } as any;
    connectionService.unytStore = {
      globalUnits: { get: () => ({ status: "completed", value: UNITS }) },
      history: { get: () => ({ status: "completed", value: [] }) },
      lanes: { get: () => ({ status: "completed", value: [] }) },
      latestConversionSheet: { get: () => ({ status: "completed", value: [] }) },
      agentSettings: { get: () => ({ status: "completed", value: { referenceCurrency: "USD" } }) },
    } as any;
    const el = document.createElement("transaction-view") as any;
    el.transaction = agreementReceipt();
    el._isConnected = true;
    const container = document.createElement("div");
    render(el.render(), container);
    return Array.from(container.querySelectorAll<HTMLElement>(".tx-party-box")).map(box => ({
      role: box.classList.contains("spender-box") ? "spender" : "receiver",
      lines: amountLines(box),
    }));
  }

  afterEach(() => {
    connectionService.client = null;
  });

  it("draws the collector's credit and the payer's debit for the amount the agreement paid", () => {
    expect(boxesSeenBy(COLLECTOR_KEY)).toEqual([
      { role: "receiver", lines: [{ amount: "30 ZF", fee: null }] },
    ]);
    expect(boxesSeenBy(PAYER_KEY)).toEqual([
      { role: "spender", lines: [{ amount: "-30 ZF", fee: null }] },
    ]);
  });
});
