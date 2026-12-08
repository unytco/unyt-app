import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "lit";

/**
 * Accept and Reject each disabled themselves only while the OTHER operation ran.
 * Shoelace's button honours `disabled` alone: `loading` adds a spinner and a
 * `cursor: wait` and does not block a click. So a control stayed live through its
 * own action, and a second click reached the handler.
 *
 * The footer suites render the footer on its own, so their assertions do not depend on the
 * store-backed modal mounting.
 */

// Identicons, contact labels and the flow tree stay inert tags: happy-dom has no 2D canvas,
// and the other two read contact names through the network manager. None of them acts on a
// transaction.
vi.mock("../../../identicon/identicon-component", () => ({}));
vi.mock("../../../contacts/contact-label", () => ({}));
vi.mock("../../shared/transaction-flow-tree", () => ({}));
const { claimCoupon } = vi.hoisted(() => ({ claimCoupon: vi.fn() }));
vi.mock("../../shared/claim-coupon", () => ({ claimCoupon }));

import "@shoelace-style/shoelace/dist/components/tooltip/tooltip.js";
import "../transaction-view";
import { getCopy } from "../../../../copy/copy";
import { TableType } from "../../../../utils/general";
import { connectionService } from "../../../../services/client/connection-service";
import { transactionService } from "../../../../services/components/transaction-service";
import { couponClaimUrl } from "../../../../services/claim-coupons";
import { answering } from "../../../../__test-utils__/zome-calls";
import { AgreementRequiredAction, type Transaction } from "../../../../types/transactions";

const ME_KEY = new Uint8Array(39).fill(7);
const THEM = "uhCAk_them";
const LEDGER = { balance: {}, fees_owed: {} };

function stage(tx_type: string, details: unknown, amount: Record<string, string>): Transaction {
  return {
    id: `uhCkk_${tx_type.toLowerCase()}`,
    tx_type,
    amount,
    fee: {},
    counterparty: [THEM],
    creator: THEM,
    history: [],
    timestamp: 1_700_000_000_000_000,
    completeness: "Complete",
    details: { [tx_type]: details },
  } as unknown as Transaction;
}

function commitment(): Transaction {
  return {
    id: "uhCkk_commitment",
    tx_type: "Commitment",
    amount: { "0": "-10" },
    counterparty: ["uhCAk_them"],
    creator: "uhCAk_them",
    history: [],
    completeness: "Complete",
    details: { Commitment: { proposal_hash: null, payload: "None" } },
  } as unknown as Transaction;
}

const proposal = () =>
  stage("Proposal", { payload: "None", ledger: LEDGER, previous_proposal: null }, { "0": "10" });
const accept = () => stage("Accept", { payload: "None", ledger: LEDGER }, { "0": "-10" });
const reject = () =>
  stage(
    "Reject",
    { rejected_hash: { Proposal: "uhCkk_proposal" }, payload: "None", ledger: LEDGER },
    { "0": "10" }
  );
const withdrawalRequest = () =>
  ({
    ...stage("ParkedSpend", { attached_payload: null }, { "0": "10" }),
    _isWithdrawalRequest: true,
  }) as unknown as Transaction;
const agreementToExecute = () =>
  stage(
    "GroupedParked",
    { required_action: AgreementRequiredAction.Execute, attached_transactions: [] },
    { "0": "10" }
  );

/** The footer as the action table renders it, for a view in the given state. */
function footer(
  state: { processing?: boolean; deleting?: boolean; fromLink?: boolean },
  tx: Transaction = commitment()
): HTMLElement {
  const el = document.createElement("transaction-view") as any;
  el.tableType = TableType.Action;
  el.standalone = false;
  el.fromLink = state.fromLink ?? false;
  el._processing = state.processing ?? false;
  el._deleting = state.deleting ?? false;
  const container = document.createElement("div");
  render(el.renderFooterActions(tx), container);
  return container;
}

function buttonStates(container: HTMLElement): { label: string; disabled: boolean }[] {
  return [...container.querySelectorAll("sl-button")].map(button => ({
    label: button.textContent?.trim() ?? "",
    disabled: button.hasAttribute("disabled"),
  }));
}

function controls(root: ParentNode): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (const node of root.querySelectorAll<HTMLElement>("*")) {
    if (node.matches("sl-button, sl-icon-button, button, a, [role='button'], .copy-icon")) {
      found.push(node);
    }
    if (node.shadowRoot) found.push(...controls(node.shadowRoot));
  }
  return found;
}

async function pressEvery(root: ParentNode): Promise<void> {
  for (const control of controls(root)) control.click();
  await new Promise(resolve => setTimeout(resolve, 0));
}

/** The events by which the view hands an action to the screen that holds it. */
const ACTION_EVENTS = [
  "proposal-committed",
  "proposal-rejected",
  "counter-proposal-initiated",
  "commitment-accepted",
  "commitment-rejected",
  "receipt-created",
  "transaction-reclaimed",
  "transaction-completed",
  "transaction-rejected",
  "act-on-agreement",
  "withdrawal-transfer-out",
  "withdrawal-dismiss",
  "transfer-out",
  "dismiss",
];

let writeText: ReturnType<typeof vi.fn>;
let services: Record<string, ReturnType<typeof vi.fn>>;

function actionsRun(el?: any, events: string[] = []): string[] {
  const called = Object.entries(services)
    .filter(([, spy]) => spy.mock.calls.length > 0)
    .map(([name]) => name);
  if (claimCoupon.mock.calls.length > 0) called.push("claimCoupon");
  if (el?.handleCollect?.mock.calls.length > 0) called.push("handleCollect");
  return [...called, ...events];
}

beforeEach(() => {
  transactionService.clearCache();
  claimCoupon.mockReset();
  services = {
    acceptTransaction: vi.spyOn(transactionService, "acceptTransaction").mockResolvedValue("ok"),
    rejectTransaction: vi
      .spyOn(transactionService, "rejectTransaction")
      .mockResolvedValue({} as any),
    reclaimBalance: vi.spyOn(transactionService, "reclaimBalance").mockResolvedValue({} as any),
  } as any;
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (navigator as any).clipboard;
  connectionService.client = null;
  document.body.innerHTML = "";
});

describe("a commitment's footer controls", () => {
  it("are all live when nothing is running", () => {
    const states = buttonStates(footer({}));

    expect(states.length).toBeGreaterThanOrEqual(2);
    expect(states.every(state => !state.disabled)).toBe(true);
  });

  it("are all inert while the accept they started runs", () => {
    const states = buttonStates(footer({ processing: true }));

    expect(states.length).toBeGreaterThanOrEqual(2);
    expect(states.filter(state => !state.disabled)).toEqual([]);
  });

  it("are all inert while the reject they started runs", () => {
    const states = buttonStates(footer({ deleting: true }));

    expect(states.length).toBeGreaterThanOrEqual(2);
    expect(states.filter(state => !state.disabled)).toEqual([]);
  });
});

describe("the footer of a view a link opens", () => {
  it.each([
    ["a proposal", proposal],
    ["a commitment", commitment],
    ["an accept", accept],
    ["a reject", reject],
    ["a withdrawal request", withdrawalRequest],
    ["an agreement awaiting its executor", agreementToExecute],
  ])("offers no action on %s, which the action table does", (_, tx) => {
    expect(buttonStates(footer({}, tx())).length).toBeGreaterThan(0);

    expect(buttonStates(footer({ fromLink: true }, tx()))).toEqual([]);
  });
});

describe("the stage panels", () => {
  const PANELS: [string, () => Transaction, string[]][] = [
    ["proposal-view", proposal, ["acceptTransaction", "rejectTransaction"]],
    ["commitment-view", commitment, ["acceptTransaction", "rejectTransaction"]],
    ["reject-view", reject, ["reclaimBalance"]],
  ];

  async function panel(tag: string, tx: Transaction, readOnly: boolean): Promise<any> {
    const el = document.createElement(tag) as any;
    el.transaction = tx;
    el.tableType = TableType.Action;
    el.readOnly = readOnly;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
  }

  it.each(PANELS)(
    "%s accepts, rejects or reclaims when it is not read only",
    async (tag, tx, run) => {
      await pressEvery((await panel(tag, tx(), false)).shadowRoot);

      expect(actionsRun()).toEqual(run);
    }
  );

  it.each(PANELS)("%s offers nothing to press when read only", async (tag, tx) => {
    const el = await panel(tag, tx(), true);
    await pressEvery(el.shadowRoot);

    expect(controls(el.shadowRoot)).toEqual([]);
    expect(actionsRun()).toEqual([]);
  });

  it.each(PANELS)("%s is read only in a view a link opened, and only there", (tag, tx) => {
    const readOnlyIn = (fromLink: boolean) => {
      const el = document.createElement("transaction-view") as any;
      el.fromLink = fromLink;
      const container = document.createElement("div");
      render(el.renderStateSpecificView(tx()), container);
      return (container.querySelector(tag) as any).readOnly;
    };

    expect(readOnlyIn(true)).toBe(true);
    expect(readOnlyIn(false)).toBe(false);
  });
});

describe("pressing every control in a view", () => {
  const TX = "uhCkk_parkedspend";
  const COUPON = ["0xsigner", "0xsig", "1", "25", String(Math.floor(Date.now() / 1000) + 86_400)]
    .concat(["2", "3", "4", "5", "6", "7"])
    .join(",");

  /** A transfer out to Ethereum whose agreement ran, so its claim coupon awaits collection. */
  function transferOut(): Transaction {
    return {
      ...stage(
        "ParkedSpend",
        {
          ea_id: "uhCkk_agreement",
          smart_agreement_title: "Lane: blockchain bridge (HOT Token)",
          spender: connectionService.myPubKeyB64,
          executor: THEM,
          ct_role_id: "withdrawer",
          role_display_name: "Withdrawer",
          global_definition: "uhCkk_gd",
          lane_definitions: [],
          new_balance: {},
          fees_owed: {},
          attached_payload: { withdraw_to_address: "0x00000000000000000000000000000000000000aa" },
        },
        { "0": "10" }
      ),
      creator: connectionService.myPubKeyB64,
    } as unknown as Transaction;
  }

  const STATUS: Record<string, unknown> = {
    uhCkk_proposal: { OutstandingActionBy: [THEM] },
    uhCkk_commitment: { OutstandingActionBy: [THEM] },
    [TX]: {
      RAVEExecuted: {
        details: { RAVE: { output: { computed_values: { coupons: { [TX]: COUPON } } } } },
      },
    },
  };

  async function opened(tx: Transaction, fromLink: boolean) {
    const el = document.createElement("transaction-view") as any;
    el.tableType = TableType.Action;
    el.fromLink = fromLink;
    el.handleCollect = vi.fn();
    const events: string[] = [];
    for (const name of ACTION_EVENTS) el.addEventListener(name, () => events.push(name));
    el.transaction = tx;
    el.isOpen = true;
    document.body.appendChild(el);
    if (tx.id === TX) await vi.waitFor(() => expect(el._couponUrl).not.toBeNull());
    for (let turn = 0; turn < 3; turn++) await new Promise(resolve => setTimeout(resolve, 0));
    await el.updateComplete;
    return { el, events };
  }

  beforeEach(() => {
    connectionService.client = { myPubKey: ME_KEY } as any;
    vi.spyOn(connectionService, "enqueueZomeCall").mockImplementation(
      answering({
        get_status: (id: string) => ({
          status: STATUS[id],
          action_message: "",
          related_transaction: [],
        }),
        check_validation_receipts: [],
      }) as any
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ results: [{ status: "unredeemed" }] })))
    );
    window.open = vi.fn(() => null) as any;
  });

  const VIEWS: [string, () => Transaction][] = [
    ["a proposal", proposal],
    ["a commitment", commitment],
    ["a reject", reject],
    ["a transfer out whose coupon awaits its claim", transferOut],
  ];

  it.each(VIEWS)("acts on %s from the action table", async (_, tx) => {
    const { el, events } = await opened(tx(), false);

    await pressEvery(el.shadowRoot);

    expect(actionsRun(el, events)).not.toEqual([]);
  });

  it.each(VIEWS)(
    "acts on nothing in %s that a link opened, and copies only its ID",
    async (_, tx) => {
      const { el, events } = await opened(tx(), true);

      await pressEvery(el.shadowRoot);

      expect(actionsRun(el, events)).toEqual([]);
      expect(writeText.mock.calls).toEqual([[tx().id]]);
    }
  );

  it("claims and copies the coupon from the action table", async () => {
    const { el } = await opened(transferOut(), false);

    await pressEvery(el.shadowRoot);

    expect(claimCoupon).toHaveBeenCalledWith(couponClaimUrl(COUPON));
    expect(writeText).toHaveBeenCalledWith(couponClaimUrl(COUPON));
  });
});

describe("the transaction ID", () => {
  const FULL_ID = "uhCkkp2noIic3fywIvGEEe9u5a1jT0l4MYZKckIlkwhySDsfXSpaY";

  function idCell(el: any): HTMLElement {
    const container = document.createElement("div");
    render(el._renderTxDetailMetaRow({ ...commitment(), id: FULL_ID }), container, { host: el });
    const label = [...container.querySelectorAll(".tx-meta-label")].find(
      node => node.textContent === `${getCopy("transaction-id")}:`
    );
    return label!.closest(".tx-meta-item") as HTMLElement;
  }

  it.each([true, false])("copies in full, in a view a link opened (%s) or not", async fromLink => {
    const el = document.createElement("transaction-view") as any;
    el.fromLink = fromLink;
    const copy = () => idCell(el).querySelector("[data-testid='copy-transaction-id']") as any;

    expect(copy().getAttribute("label")).toBe(getCopy("copy-id"));
    expect(copy().getAttribute("name")).toBe("content_copy");
    copy().click();
    await vi.waitFor(() => expect(copy().getAttribute("label")).toBe(getCopy("copied")));

    expect(writeText.mock.calls).toEqual([[FULL_ID]]);
    expect(copy().getAttribute("name")).toBe("check");
  });
});
