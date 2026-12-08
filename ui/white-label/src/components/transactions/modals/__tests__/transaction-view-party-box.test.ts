import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { render } from "lit";

/**
 * Interaction Details states each unit's amount on its own line, with the fee charged on
 * that unit beside it. Only the sending side is charged, so the receiver box states no
 * fee. Below the amounts, every box and trade section counts its units, and states beside
 * the count what those units are worth in the viewer's currency when a conversion sheet
 * prices them.
 *
 * The first suites render the party box on its own, so their assertions do not depend on the
 * store-backed modal mounting.
 */

// Inert tags: happy-dom has no 2D canvas for an identicon, and a contact label or the flow
// tree reads names through the network manager.
vi.mock("../../../identicon/identicon-component", () => ({}));
vi.mock("../../../contacts/contact-label", () => ({}));
vi.mock("../../shared/transaction-flow-tree", () => ({}));

import { encodeHashToBase64 } from "@holochain/client";
import "../transaction-view";
import { fillCopy, getCopy } from "../../../../copy/copy";
import { connectionService } from "../../../../services/client/connection-service";
import { transactionService } from "../../../../services/components/transaction-service";
import { answering, callsTo } from "../../../../__test-utils__/zome-calls";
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
  render(el._renderPartyBoxes(tx, viewer, UNITS), container);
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

const PAYEE_KEY = new Uint8Array(39).fill(3);
const PAYER_KEY = new Uint8Array(39).fill(4);
const STRANGER_KEY = new Uint8Array(39).fill(5);
const payee = encodeHashToBase64(PAYEE_KEY);
const payer = encodeHashToBase64(PAYER_KEY);
const T0 = 1_700_000_000_000_000;
const MINUTE = 60_000_000;
const FLOW_LEDGER = { balance: {}, fees_owed: {} };

/** A request and both ends it can reach: paid and collected, or rejected and reclaimed. Each
 * stage is as `get_transaction` returns it, with the stages before it as its history. */
function requestFlow() {
  const proposal = {
    id: "uhCkk_request",
    tx_type: TransactionType.Proposal,
    amount: { "0": "10" },
    fee: {},
    counterparty: [payer],
    history: [],
    timestamp: T0,
    creator: payee,
    details: {
      Proposal: {
        payload: { SimpleNote: "Order 1042" },
        ledger: FLOW_LEDGER,
        previous_proposal: null,
        global_definition: "uhCkk_gd",
        lane_definitions: [],
      },
    },
  } as unknown as Transaction;
  const commitment = {
    ...proposal,
    id: "uhCkk_payment",
    tx_type: TransactionType.Commitment,
    amount: { "0": "-10" },
    fee: { "0": "1" },
    counterparty: [payee],
    history: [proposal],
    timestamp: T0 + MINUTE,
    creator: payer,
    details: {
      Commitment: {
        proposal_hash: proposal.id,
        payload: "None",
        ledger: FLOW_LEDGER,
        global_definition: "uhCkk_gd",
        lane_definitions: [],
      },
    },
  } as unknown as Transaction;
  const accept = {
    ...proposal,
    id: "uhCkk_accept",
    tx_type: TransactionType.Accept,
    history: [{ ...commitment, history: [] }, proposal],
    timestamp: T0 + 2 * MINUTE,
    details: {
      Accept: {
        payload: "None",
        ledger: FLOW_LEDGER,
        global_definition: "uhCkk_gd",
        lane_definitions: [],
      },
    },
  } as unknown as Transaction;
  const reject = {
    ...commitment,
    id: "uhCkk_reject",
    tx_type: TransactionType.Reject,
    amount: { "0": "10" },
    fee: {},
    history: [proposal],
    details: {
      Reject: { rejected_hash: { Proposal: proposal.id }, payload: "None", ledger: FLOW_LEDGER },
    },
  } as unknown as Transaction;
  const reclaim = {
    ...reject,
    id: "uhCkk_reclaim",
    tx_type: TransactionType.Reclaim,
    history: [{ ...reject, history: [] }, proposal],
    timestamp: T0 + 2 * MINUTE,
    details: { Reclaim: { reject: {}, payload: "None", ledger: FLOW_LEDGER } },
  } as unknown as Transaction;
  return { proposal, commitment, accept, reject, reclaim };
}

const withoutHistory = (tx: Transaction) => ({ ...tx, history: [] }) as Transaction;

function viewedBy(viewer: Uint8Array | null) {
  connectionService.client = viewer ? ({ myPubKey: viewer } as any) : null;
  connectionService.unytStore = {
    globalUnits: { get: () => ({ status: "completed", value: UNITS }) },
    history: { get: () => ({ status: "completed", value: [] }) },
    lanes: { get: () => ({ status: "completed", value: [] }) },
    latestConversionSheet: { get: () => ({ status: "completed", value: [] }) },
    agentSettings: { get: () => ({ status: "completed", value: { referenceCurrency: "USD" } }) },
  } as any;
}

function modal(tx: Transaction, status: unknown = "Completed", fromLink = true): HTMLElement {
  const el = document.createElement("transaction-view") as any;
  el.fromLink = fromLink;
  el.transaction = tx;
  el._isConnected = true;
  el._interactionStatus = { id: tx.id, status, action_message: "", related_transaction: [] };
  const container = document.createElement("div");
  render(el.render(), container, { host: el });
  return container;
}

function parties(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>(".tx-party-box")).map(box => ({
    role: box.classList.contains("spender-box") ? "spender" : "receiver",
    party: (box.querySelector(".tx-party-agent contact-label") as any)?.pubkey,
    lines: amountLines(box),
  }));
}

/** The not-a-party notice's lines, or none when the view does not open with it. */
function firstLines(root: ParentNode): string[] {
  const first = root.querySelector(".transaction-content")?.firstElementChild;
  if (!first?.classList.contains("not-party-notice")) return [];
  return [".not-party-title", ".not-party-state"].flatMap(line => {
    const value = text(first.querySelector(line));
    return value ? [value] : [];
  });
}

describe("a transaction viewed by an agent who is not a party", () => {
  afterEach(() => {
    connectionService.client = null;
  });

  it.each([
    ["an agent who is not a party", STRANGER_KEY],
    ["a viewer the app cannot name yet", null],
  ])("shows %s both parties with their amounts, and the memo", (_, viewer) => {
    viewedBy(viewer);
    const container = modal(requestFlow().commitment);

    expect(parties(container)).toEqual([
      { role: "spender", party: payer, lines: [{ amount: "-10 ZF", fee: charged("1 ZF") }] },
      { role: "receiver", party: payee, lines: [{ amount: "10 ZF", fee: null }] },
    ]);
    expect(text(container.querySelector(".tx-note-value"))).toBe('"Order 1042"');
  });

  it("shows each party of a trade its own side", () => {
    viewedBy(STRANGER_KEY);
    const trade = { ...requestFlow().commitment, amount: { "0": "-100", "1": "50" } };

    const cards = Array.from(modal(trade).querySelectorAll<HTMLElement>(".trade-card-wrapper"));

    expect(
      cards.map(card => ({
        party: (card.querySelector(".trade-card-agent contact-label") as any)?.pubkey,
        sends: amountLines(card.querySelector(".spender-section")!).map(line => line.amount),
        receives: amountLines(card.querySelector(".receiver-section")!).map(line => line.amount),
      }))
    ).toEqual([
      { party: payer, sends: ["-100 ZF"], receives: ["50 HF"] },
      { party: payee, sends: ["-50 HF"], receives: ["100 ZF"] },
    ]);
  });

  it("states each stage's amounts as the agent who made it did", () => {
    viewedBy(STRANGER_KEY);
    const trade = { ...requestFlow().commitment, amount: { "0": "-100", "1": "50" } };

    const row = modal(trade).querySelector(".history-item .history-item-amount")!;

    expect(Array.from(row.querySelectorAll(".amount-entry"), text)).toEqual(["- 100 ZF", "50 HF"]);
  });

  it("reads first that the viewer is not a party, then that the transaction is complete", () => {
    viewedBy(STRANGER_KEY);

    expect(firstLines(modal(requestFlow().accept))).toEqual([
      getCopy("not-a-party"),
      getCopy("completed"),
    ]);
  });

  it("names a reclaim as one, which the party it cancelled reads as cancelled", () => {
    viewedBy(STRANGER_KEY);

    const container = modal(requestFlow().reclaim);

    expect(text(container.querySelector(".status-text"))).toBe(getCopy("reclaimed"));
    expect(firstLines(container)).toEqual([getCopy("not-a-party"), getCopy("reclaimed")]);
    expect(text(container.querySelector(".history-item .badge-label"))).toBe(getCopy("reclaim"));
  });

  it("puts nothing above the view for a party", () => {
    viewedBy(PAYER_KEY);

    expect(firstLines(modal(requestFlow().commitment))).toEqual([]);
  });

  it("puts nothing above a view the app's own lists open, as an invoice's payer is in none of its fields", () => {
    viewedBy(STRANGER_KEY);
    const container = modal(requestFlow().commitment, { OutstandingActionBy: [payee] }, false);

    expect(firstLines(container)).toEqual([]);
    expect(parties(container).map(box => box.party)).toEqual([]);
  });
});

describe("a view a link opens", () => {
  let zome: Mock;

  beforeEach(() => {
    transactionService.clearCache();
    zome = vi.fn(answering({ check_validation_receipts: [] }));
    vi.spyOn(connectionService, "enqueueZomeCall").mockImplementation(zome as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    connectionService.client = null;
  });

  function statusOfTheRequest(status: unknown, related: Transaction[]) {
    const { proposal } = requestFlow();
    zome.mockImplementation(
      answering({
        check_validation_receipts: [],
        get_status: (id: string) => {
          if (id !== proposal.id) throw new Error(`asked the status of ${id}`);
          return { status, action_message: "", related_transaction: related.map(withoutHistory) };
        },
      })
    );
  }

  async function opened(tx: Transaction): Promise<any> {
    const el = document.createElement("transaction-view") as any;
    el.fromLink = true;
    el.transaction = tx;
    el.isOpen = true;
    document.body.appendChild(el);
    await vi.waitFor(() => expect(el._interactionStatus).not.toBeNull());
    await el.updateComplete;
    return el;
  }

  const stagesShown = (el: any): string[] =>
    Array.from(el.shadowRoot.querySelectorAll(".history-item identicon-component")).map(
      (icon: any) => icon.pubkey
    );

  for (const [viewer, key] of [
    ["an agent who is not a party", STRANGER_KEY],
    ["the payer, whose own view stops at the payment", PAYER_KEY],
  ] as const) {
    for (const name of ["proposal", "commitment", "accept"] as const) {
      it(`shows ${viewer} every stage from the ID of the ${name}`, async () => {
        viewedBy(key);
        const flow = requestFlow();
        statusOfTheRequest("Completed", [flow.commitment, flow.accept]);

        const el = await opened(flow[name]);

        expect(callsTo(zome, "get_status").map(call => call.payload)).toEqual([flow.proposal.id]);
        expect(stagesShown(el)).toEqual([flow.accept.id, flow.commitment.id, flow.proposal.id]);
      });
    }
  }

  it("names the stage an outstanding transaction waits at", async () => {
    viewedBy(STRANGER_KEY);
    const flow = requestFlow();
    statusOfTheRequest({ OutstandingActionBy: [payee] }, [flow.commitment]);

    const el = await opened(flow.commitment);

    expect(firstLines(el.shadowRoot)).toEqual([
      getCopy("not-a-party"),
      fillCopy("waiting-at-stage", { stage: getCopy("agree") }),
    ]);
    expect(text(el.shadowRoot.querySelector(".status-text"))).toBe(getCopy("pending"));
  });

  it("says a rejected transaction was rejected, from the ID of the rejection", async () => {
    viewedBy(STRANGER_KEY);
    const flow = requestFlow();
    statusOfTheRequest("Completed", [flow.reject]);

    const el = await opened(flow.reject);

    expect(firstLines(el.shadowRoot)).toEqual([getCopy("not-a-party"), getCopy("rejected")]);
    expect(stagesShown(el)).toEqual([flow.reject.id, flow.proposal.id]);
  });
});
