import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "lit";

/**
 * The DHT validation status in the Interaction Details header fills one of five mesh
 * segments per validation receipt. A rejected receipt marks the last filled segment and an
 * abandoned one the segment before it, and a complete set fills all five.
 *
 * The first suite renders the status on its own, as the party boxes are in
 * transaction-view-party-box.test.ts, so the assertion does not depend on the whole
 * store-backed modal mounting. The second opens the view on a transaction and answers its
 * zome calls, to pin what it asks the conductor for and what the status then shows.
 */

// Identicons, contact labels and the flow tree stay inert tags: happy-dom has no 2D canvas
// to draw an identicon on, and the other two read contact names through the network
// manager. None of them touches the header status.
vi.mock("../../../identicon/identicon-component", () => ({}));
vi.mock("../../../contacts/contact-label", () => ({}));
vi.mock("../../shared/transaction-flow-tree", () => ({}));

import "../transaction-view";
import { getCopy } from "../../../../copy/copy";
import { connectionService } from "../../../../services/client/connection-service";
import { transactionService } from "../../../../services/components/transaction-service";
import { answering, callsTo } from "../../../../__test-utils__/zome-calls";
import type { Transaction } from "../../../../types/transactions";

type Status = "Valid" | "Rejected" | "Abandoned";

const SEGMENT = {
  "var(--sl-color-primary-600)": "filled",
  "var(--sl-color-danger-600)": "rejected",
  "var(--sl-color-warning-600)": "abandoned",
  "var(--sl-color-neutral-200)": "empty",
} as Record<string, string>;

/** One receipt set holding one receipt per validator, each with the status given. */
function receipts(statuses: Status[], complete = false) {
  return [
    {
      receipts: statuses.map((validation_status, i) => ({
        validators: [`uhCAk_validator_${i}`],
        validation_status,
      })),
      receipts_complete: complete,
    },
  ];
}

function status(validationReceipts: unknown[] | null, isCreator = true): HTMLElement {
  const el = document.createElement("transaction-view") as any;
  el._validationReceipts = validationReceipts;
  const container = document.createElement("div");
  render(el._renderDhtValidationHeaderIcon(isCreator), container);
  return container;
}

const segments = (container: HTMLElement): string[] =>
  Array.from(container.querySelectorAll(".dht-segment")).map(
    path => SEGMENT[path.getAttribute("fill") ?? ""] ?? `unknown ${path.getAttribute("fill")}`
  );

afterEach(() => {
  document.body.innerHTML = "";
});

describe("DHT validation status", () => {
  it("shows only to the transaction's creator", () => {
    expect(status(receipts(["Valid"]), false).querySelector(".dht-mesh")).toBeNull();
  });

  it("spins, with no receipt segments, while the receipts load", () => {
    const container = status(null);

    expect(container.querySelector(".dht-mesh")?.classList.contains("dht-spin")).toBe(true);
    expect(segments(container)).toEqual([]);
  });

  it("leaves all five segments empty with no receipts", () => {
    expect(segments(status([]))).toEqual(["empty", "empty", "empty", "empty", "empty"]);
  });

  it("fills one segment per receipt", () => {
    expect(segments(status(receipts(["Valid"])))).toEqual([
      "filled",
      "empty",
      "empty",
      "empty",
      "empty",
    ]);
    expect(segments(status(receipts(["Valid", "Valid", "Valid"])))).toEqual([
      "filled",
      "filled",
      "filled",
      "empty",
      "empty",
    ]);
  });

  it("marks the last filled segment when a receipt was rejected", () => {
    expect(segments(status(receipts(["Valid", "Rejected", "Valid"])))).toEqual([
      "filled",
      "filled",
      "rejected",
      "empty",
      "empty",
    ]);
  });

  it("marks the last filled segment when a receipt was abandoned", () => {
    expect(segments(status(receipts(["Abandoned", "Valid", "Valid"])))).toEqual([
      "filled",
      "filled",
      "abandoned",
      "empty",
      "empty",
    ]);
  });

  it("marks the abandoned one before the rejected one when there are both", () => {
    expect(segments(status(receipts(["Rejected", "Abandoned", "Valid", "Valid"])))).toEqual([
      "filled",
      "filled",
      "abandoned",
      "rejected",
      "empty",
    ]);
  });

  it("fills all five at five receipts, and no further past them", () => {
    const all = ["filled", "filled", "filled", "filled", "filled"];

    expect(segments(status(receipts(Array(5).fill("Valid"))))).toEqual(all);
    expect(segments(status(receipts(Array(7).fill("Valid"))))).toEqual(all);
  });

  it("fills all five once the receipts are complete, however few arrived", () => {
    expect(segments(status(receipts(["Valid", "Valid"], true)))).toEqual([
      "filled",
      "filled",
      "filled",
      "filled",
      "filled",
    ]);
  });

  it("still marks a rejected receipt in a complete set", () => {
    expect(segments(status(receipts(["Rejected", "Valid"], true)))).toEqual([
      "filled",
      "filled",
      "filled",
      "filled",
      "rejected",
    ]);
  });
});

const ME_KEY = new Uint8Array(39).fill(7);
const THEM = "uhCAk_them";
const LEDGER = { balance: {}, fees_owed: {}, proposed_balance: null };

const DETAILS: Record<string, unknown> = {
  Reject: { rejected_hash: { Commitment: "uhCkk_commitment" }, payload: "None", ledger: LEDGER },
  Reclaim: {
    reject: {
      hash: { Commitment: "uhCkk_commitment" },
      payload: "None",
      timestamp: 1,
      ledger: LEDGER,
    },
    payload: "None",
    ledger: LEDGER,
  },
  Receipt: { source: { Accept: "uhCkk_accept" }, payload: "None", ledger: LEDGER },
  Proposal: { payload: "None", ledger: LEDGER, previous_proposal: null, lane_definitions: [] },
  Commitment: { proposal_hash: null, payload: "None", ledger: LEDGER, lane_definitions: [] },
};

/** A positive amount makes its creator the party paid, as a Receipt's creator is: the payer's
 * side of a Receipt or Commitment is read differently. */
function transaction(tx_type: string, creator: string, amount = { "0": "10" }): Transaction {
  return {
    id: `uhCkk_${tx_type.toLowerCase()}`,
    tx_type,
    amount,
    fee: {},
    counterparty: [creator === THEM ? connectionService.myPubKeyB64 : THEM],
    history: [],
    timestamp: 1_700_000_000_000_000,
    creator,
    details: { [tx_type]: DETAILS[tx_type] },
    completeness: "Complete",
  } as unknown as Transaction;
}

function opened(tx: Transaction): any {
  const el = document.createElement("transaction-view") as any;
  el.transaction = tx;
  el.isOpen = true;
  document.body.appendChild(el);
  return el;
}

const meshOf = (el: any): Element | null => el.shadowRoot.querySelector(".dht-mesh");
const spinning = (el: any): boolean => !!meshOf(el)?.classList.contains("dht-spin");

describe("the DHT validation status of an interaction you open", () => {
  let zome: ReturnType<typeof vi.fn>;
  const answer = (answers: Record<string, unknown>) => zome.mockImplementation(answering(answers));

  beforeEach(() => {
    transactionService.clearCache();
    connectionService.client = { myPubKey: ME_KEY } as any;
    zome = vi.fn(answering({}));
    vi.spyOn(connectionService, "enqueueZomeCall").mockImplementation(zome as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    connectionService.client = null;
  });

  for (const tx_type of ["Reject", "Reclaim", "Receipt"]) {
    it(`draws the receipts of a ${tx_type} you created, and asks for no status`, async () => {
      answer({ check_validation_receipts: receipts(["Valid", "Valid"]) });
      const tx = transaction(tx_type, connectionService.myPubKeyB64!);

      const el = opened(tx);

      await vi.waitFor(() =>
        expect(segments(el.shadowRoot)).toEqual(["filled", "filled", "empty", "empty", "empty"])
      );
      expect(spinning(el)).toBe(false);
      expect(callsTo(zome, "check_validation_receipts").map(call => call.payload)).toEqual([tx.id]);
      expect(callsTo(zome, "get_status")).toEqual([]);
    });
  }

  it("spins until the receipts arrive", async () => {
    let deliver!: (value: unknown) => void;
    answer({ check_validation_receipts: () => new Promise(resolve => (deliver = resolve)) });

    const el = opened(transaction("Reject", connectionService.myPubKeyB64!));

    await vi.waitFor(() => expect(callsTo(zome, "check_validation_receipts")).toHaveLength(1));
    await el.updateComplete;
    expect(spinning(el)).toBe(true);

    deliver(receipts(["Valid"]));
    await vi.waitFor(() =>
      expect(segments(el.shadowRoot)).toEqual(["filled", "empty", "empty", "empty", "empty"])
    );
  });

  it("stops spinning, with every segment empty, when the receipts cannot be read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    answer({ check_validation_receipts: new Error("Source chain error") });

    const el = opened(transaction("Reclaim", connectionService.myPubKeyB64!));

    await vi.waitFor(() =>
      expect(segments(el.shadowRoot)).toEqual(["empty", "empty", "empty", "empty", "empty"])
    );
    expect(spinning(el)).toBe(false);
  });

  it("asks for nothing on a Reject someone else created, and shows no status", async () => {
    const el = opened(transaction("Reject", THEM));
    await el.updateComplete;
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(meshOf(el)).toBeNull();
    expect(callsTo(zome, "check_validation_receipts")).toEqual([]);
    expect(callsTo(zome, "get_status")).toEqual([]);
  });

  it("keeps a Reject's own status line, which no status call decides", async () => {
    answer({ check_validation_receipts: [] });

    const el = opened(transaction("Reject", connectionService.myPubKeyB64!));

    await vi.waitFor(() => expect(spinning(el)).toBe(false));
    expect(el.shadowRoot.querySelector(".status-text")?.textContent).toBe(getCopy("rejected"));
  });

  it("draws the receipts of a payment you committed, with no status call, as before", async () => {
    answer({ check_validation_receipts: receipts(["Valid"]) });
    const tx = transaction("Commitment", connectionService.myPubKeyB64!, { "0": "-10" });

    const el = opened(tx);

    await vi.waitFor(() =>
      expect(segments(el.shadowRoot)).toEqual(["filled", "empty", "empty", "empty", "empty"])
    );
    expect(callsTo(zome, "check_validation_receipts").map(call => call.payload)).toEqual([tx.id]);
    expect(callsTo(zome, "get_status")).toEqual([]);
  });

  it("asks a Proposal you created for its status, then draws its receipts, as before", async () => {
    answer({
      get_status: {
        status: { OutstandingActionBy: [THEM] },
        action_message: "",
        related_transaction: [],
      },
      check_validation_receipts: receipts(["Valid", "Valid", "Valid"]),
    });
    const tx = transaction("Proposal", connectionService.myPubKeyB64!);

    const el = opened(tx);

    await vi.waitFor(() =>
      expect(segments(el.shadowRoot)).toEqual(["filled", "filled", "filled", "empty", "empty"])
    );
    expect(callsTo(zome, "get_status").map(call => call.payload)).toEqual([tx.id]);
    expect(callsTo(zome, "check_validation_receipts").map(call => call.payload)).toEqual([tx.id]);
  });

  it("leaves a Proposal's segments empty when its receipts cannot be read, as before", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    answer({
      get_status: {
        status: { OutstandingActionBy: [THEM] },
        action_message: "",
        related_transaction: [],
      },
      check_validation_receipts: new Error("Source chain error"),
    });

    const el = opened(transaction("Proposal", connectionService.myPubKeyB64!));

    await vi.waitFor(() => expect(callsTo(zome, "check_validation_receipts")).toHaveLength(1));
    await vi.waitFor(() =>
      expect(segments(el.shadowRoot)).toEqual(["empty", "empty", "empty", "empty", "empty"])
    );
    expect(spinning(el)).toBe(false);
  });

  it("draws the receipts of a Proposal you created whose status cannot be read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    answer({
      get_status: new Error("Unable to get a record for the hash"),
      check_validation_receipts: receipts(["Valid", "Valid"]),
    });
    const tx = transaction("Proposal", connectionService.myPubKeyB64!);

    const el = opened(tx);

    await vi.waitFor(() =>
      expect(segments(el.shadowRoot)).toEqual(["filled", "filled", "empty", "empty", "empty"])
    );
    expect(spinning(el)).toBe(false);
    expect(callsTo(zome, "check_validation_receipts").map(call => call.payload)).toEqual([tx.id]);
    expect(el.shadowRoot.querySelector(".status-text")?.textContent).toBe(getCopy("pending"));
  });

  it("stops spinning when neither a Proposal's status nor its receipts can be read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    answer({
      get_status: new Error("Unable to get a record for the hash"),
      check_validation_receipts: new Error("Source chain error"),
    });

    const el = opened(transaction("Proposal", connectionService.myPubKeyB64!));

    await vi.waitFor(() =>
      expect(segments(el.shadowRoot)).toEqual(["empty", "empty", "empty", "empty", "empty"])
    );
    expect(spinning(el)).toBe(false);
  });
});
