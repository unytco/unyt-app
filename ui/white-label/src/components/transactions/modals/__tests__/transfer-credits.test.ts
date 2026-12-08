import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Component tests for the <transfer-credits> pay/request modal (happy-dom).
 * The real Lit component is mounted (children like <multi-amount-unit-input>
 * render for real) and driven through validateForm/handleSubmit/prefill.
 * TransactionService, connectionService and the watched-transactions DB are
 * mocked; pubkeys are real 39-byte agent hashes so validatePubkey and the
 * self-send comparison run the production code paths.
 *
 * Not testable in happy-dom: the <sl-dialog> open/close ceremony (Shoelace is
 * not registered here, so sl-show/sl-hide/sl-request-close never fire) — the
 * dialog renders as an inert unknown element and we drive `isOpen` directly.
 */

const { createCommitmentMock, createProposalMock, getHistoryMock, watchItemMock, connState } =
  vi.hoisted(() => ({
    createCommitmentMock: vi.fn(),
    createProposalMock: vi.fn(),
    getHistoryMock: vi.fn(),
    watchItemMock: vi.fn(),
    // Mutable container read lazily by the connectionService mock getters.
    connState: { units: [] as unknown[], client: null as unknown },
  }));

vi.mock("../../../../services/components/transaction-service", () => {
  class TransactionService {
    createCommitment = createCommitmentMock;
    createProposal = createProposalMock;
    getHistory = getHistoryMock;
    // The post-action verification poll uses getHistorySafe (swallows errors as
    // "not visible yet"); point it at the same spy so these tests still drive it.
    getHistorySafe = getHistoryMock;
    invalidateTransactionCache = vi.fn();
    clearCache = vi.fn();
  }
  return {
    TransactionService,
    transactionService: new TransactionService(),
    STATUS_UNSUPPORTED_TX_TYPES: new Set(["Reject", "Reclaim", "Receipt"]),
  };
});

vi.mock("../../../../services/client/connection-service", () => ({
  ConnectionService: class {},
  connectionService: {
    get client() {
      return connState.client;
    },
    unytStore: {
      globalUnits: { get: () => ({ status: "completed", value: connState.units }) },
      latestConversionSheet: { get: () => ({ status: "pending" }) },
      agentSettings: { get: () => ({ status: "completed", value: [{}] }) },
      contacts: { get: () => ({ status: "completed", value: [] }), refresh: async () => {} },
      ledger: { get: () => ({ status: "pending" }) },
      lanes: { get: () => ({ status: "pending" }) },
    },
  },
}));

vi.mock("../../../../services/db/watched-transactions-db", () => ({
  watchedTransactionsDB: {
    watchItem: watchItemMock,
    unwatchItem: vi.fn(),
    isWatched: vi.fn().mockResolvedValue(false),
    getAllWatchedIds: vi.fn().mockResolvedValue([]),
    getEntry: vi.fn().mockResolvedValue(undefined),
  },
}));

const { agentDataPresentMock } = vi.hoisted(() => ({ agentDataPresentMock: vi.fn() }));
vi.mock("../../../../services/client/agent-status-service", async importActual => ({
  ...(await importActual<typeof import("../../../../services/client/agent-status-service")>()),
  statusService: { agentDataPresent: agentDataPresentMock },
}));

// Dexie-backed DBs pulled in at module level by <select-contact>; stub them so
// no IndexedDB open is ever attempted in happy-dom.
vi.mock("../../../../services/db/contacts-db", () => ({
  contactsDB: {
    readContacts: vi.fn().mockResolvedValue({ valueNetwork: undefined, contacts: [] }),
    getContacts: vi.fn().mockResolvedValue([]),
    getContact: vi.fn().mockResolvedValue(undefined),
    addContact: vi.fn().mockResolvedValue(undefined),
    updateContact: vi.fn().mockResolvedValue(undefined),
    deleteContact: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock("../../../../services/db/agent-settings-db", () => ({
  agentSettingsDB: {
    getSettings: vi.fn().mockResolvedValue({}),
    getName: vi.fn().mockResolvedValue(""),
    setName: vi.fn().mockResolvedValue(undefined),
  },
}));

import "../transfer-credits";
import { contactsDB } from "../../../../services/db/contacts-db";
import { decodeHashFromBase64, encodeHashToBase64 } from "@holochain/client";
import { getCopy } from "../../../../copy/copy";
import { migrationUpdateService } from "../../../../services/migration-update-service";
import type { UnitDetail } from "../../../../types/lane";

// happy-dom has no canvas 2D context; the <select-contact> identicon children
// paint onto a canvas during render, so give them an absorbing context stub.
const canvasCtxStub: any = new Proxy(
  {},
  {
    get: (target: any, prop: string | symbol) => {
      if (prop === "then") return undefined;
      return (target[prop] ??= () => canvasCtxStub);
    },
    set: () => true,
  }
);
(globalThis.HTMLCanvasElement.prototype as any).getContext = () => canvasCtxStub;

// Real 39-byte agent hashes (0x84 0x20 0x24 prefix) so encodeHashToBase64
// yields "uhCAk…" keys that pass validatePubkey for real.
const MY_PUBKEY = new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]);
const MY_PUBKEY_B64 = encodeHashToBase64(MY_PUBKEY);
const CP_PUBKEY_B64 = encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(9)]));

const HOT_UNIT: UnitDetail = {
  index: 1,
  unit_type: { MonetaryUnit: { precision: 2 } } as UnitDetail["unit_type"],
  unit_symbol: "HOT",
  unit_name: "HoloToken",
  unit_description: "",
  unit_color: "#000000",
};

const ZF_UNIT: UnitDetail = {
  ...HOT_UNIT,
  index: 0,
  unit_type: { MonetaryUnit: { precision: 6 } } as UnitDetail["unit_type"],
  unit_symbol: "ZF",
  unit_name: "Fuel",
};

async function mount(opts: { mode?: "pay" | "request"; open?: boolean } = {}): Promise<any> {
  const el: any = document.createElement("transfer-credits");
  el.client = connState.client;
  if (opts.mode) el.transactionMode = opts.mode;
  document.body.appendChild(el);
  await el.updateComplete;
  if (opts.open !== false) {
    el.isOpen = true; // skips the sl-dialog ceremony; willUpdate runs resetForm
    await el.updateComplete;
  }
  return el;
}

/** Fill a valid form AFTER opening (opening resets the form). */
async function fillValidForm(el: any, type: "debit" | "credit" = "debit") {
  el.transfers = [{ amount: "10", unit: HOT_UNIT, type }];
  el.counterparty = CP_PUBKEY_B64;
  await el.updateComplete;
}

function submit(el: any): Promise<void> {
  return el.handleSubmit(new Event("submit"));
}

beforeEach(() => {
  connState.client = { myPubKey: MY_PUBKEY };
  connState.units = [HOT_UNIT];
  createCommitmentMock.mockReset().mockResolvedValue({ id: "commit-1" });
  createProposalMock.mockReset().mockResolvedValue({ id: "prop-1" });
  getHistoryMock.mockReset().mockResolvedValue({ items: [] });
  watchItemMock.mockReset().mockResolvedValue(undefined);
  agentDataPresentMock.mockReset().mockResolvedValue(true);
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  vi.clearAllMocks();
  // The detection singleton is shared — never leave a pending migration set for the next test.
  migrationUpdateService.state.set({
    pending: [],
    show: false,
    everyResponded: false,
    newerBuild: null,
  });
});

/** Put the app in the state that raises the mandatory-migration banner (`show`). */
function requireMigration() {
  migrationUpdateService.state.set({
    pending: [
      {
        installedAppId: "app-1",
        displayName: "Net",
        currentDnaHashB64: "uhC0k_now",
        target: { to_dna_hash: "uhC0k_next", to_version: "v2" },
      },
    ],
    show: true,
    everyResponded: true,
    newerBuild: null,
  });
}

describe("transfer-credits — LOCAL, never paused by a migration", () => {
  it("renders its normal form and still submits while a migration is pending", async () => {
    // Pay/request moves credits on the user's own chain — no operator service in the path — so a
    // pending migration must not touch it. Only the swap and the bridge transfers pause.
    requireMigration();
    const el = await mount();

    expect(el.shadowRoot.querySelector('[data-testid="unyt-migration-paused"]')).toBeNull();
    expect(el.shadowRoot.querySelector("sl-form")).toBeTruthy();

    await fillValidForm(el);
    await submit(el);

    expect(createCommitmentMock).toHaveBeenCalledOnce();
  });
});

describe("transfer-credits validateForm (component)", () => {
  it("missing amount sets the valid-amounts toast and never calls the service", async () => {
    const el = await mount(); // fresh form: [{ amount: "", unit: null }]
    await submit(el);
    expect(el.toastMessage).toEqual([
      getCopy("please-enter-valid-amounts"),
      getCopy("please-enter-valid-amounts"),
    ]);
    expect(createCommitmentMock).not.toHaveBeenCalled();
    expect(createProposalMock).not.toHaveBeenCalled();
    expect(el.isSubmitting).toBe(false);
  });

  it.each(["abc", "1e3"])(
    "amount %s sets the valid-amounts toast and never calls the service",
    async amount => {
      const el = await mount();
      el.transfers = [{ amount, unit: HOT_UNIT, type: "debit" }];
      el.counterparty = CP_PUBKEY_B64;
      await submit(el);
      expect(el.toastMessage).toEqual([
        getCopy("please-enter-valid-amounts"),
        getCopy("please-enter-valid-amounts"),
      ]);
      expect(createCommitmentMock).not.toHaveBeenCalled();
    }
  );

  it("zero and negative amounts set the must-be-positive toast", async () => {
    const el = await mount();
    el.counterparty = CP_PUBKEY_B64;

    el.transfers = [{ amount: "0", unit: HOT_UNIT, type: "debit" }];
    await submit(el);
    expect(el.toastMessage).toEqual([
      getCopy("please-enter-valid-amounts"),
      getCopy("amount-must-be-positive"),
    ]);

    el.transfers = [{ amount: "-5", unit: HOT_UNIT, type: "debit" }];
    await submit(el);
    expect(el.toastMessage).toEqual([
      getCopy("please-enter-valid-amounts"),
      getCopy("amount-must-be-positive"),
    ]);
    expect(createCommitmentMock).not.toHaveBeenCalled();
  });

  it("missing unit sets the select-currency toast", async () => {
    const el = await mount();
    el.transfers = [{ amount: "5", unit: null, type: "debit" }];
    el.counterparty = CP_PUBKEY_B64;
    await submit(el);
    expect(el.toastMessage).toEqual([
      getCopy("please-select-currency"),
      getCopy("please-select-currency"),
    ]);
    expect(createCommitmentMock).not.toHaveBeenCalled();
  });

  it("missing counterparty sets the select-receiver toast", async () => {
    const el = await mount();
    el.transfers = [{ amount: "5", unit: HOT_UNIT, type: "debit" }];
    el.counterparty = "";
    await submit(el);
    expect(el.toastMessage).toEqual([
      getCopy("please-select-receiver"),
      getCopy("please-select-receiver"),
    ]);
    expect(createCommitmentMock).not.toHaveBeenCalled();
  });

  it("invalid counterparty pubkey sets the invalid-pubkey toast and renders <error-message>", async () => {
    const el = await mount();
    el.transfers = [{ amount: "5", unit: HOT_UNIT, type: "debit" }];
    el.counterparty = "not-a-valid-pubkey";
    await submit(el);
    expect(el.toastMessage).toEqual([
      getCopy("receiver-pubkey-invalid"),
      getCopy("receiver-pubkey-invalid"),
    ]);
    expect(createCommitmentMock).not.toHaveBeenCalled();

    await el.updateComplete;
    const toastEl = el.shadowRoot.querySelector("error-message");
    expect(toastEl).toBeTruthy();
    expect(toastEl.toastMessage).toEqual(el.toastMessage);
  });
});

describe("transfer-credits self-send gating (component)", () => {
  it("counterparty === own pubkey renders the inline warning and disables the submit button", async () => {
    const el = await mount();
    el.transfers = [{ amount: "5", unit: HOT_UNIT, type: "debit" }];
    el.counterparty = MY_PUBKEY_B64;
    await el.updateComplete;

    const warning = el.shadowRoot.querySelector(".inline-warning");
    expect(warning).toBeTruthy();
    expect(warning.textContent).toContain(getCopy("cannot-send-to-self"));

    const submitBtn = el.shadowRoot.querySelector("sl-button[variant='primary']");
    expect(submitBtn).toBeTruthy();
    expect(submitBtn.hasAttribute("disabled")).toBe(true);
  });

  it("self-send is blocked in validateForm — the Enter-key path no longer submits", async () => {
    // validateForm() now has a self-send guard, so the KeyboardSubmitController
    // Enter path (which bypasses the disabled button) is also blocked.
    const el = await mount();
    el.transfers = [{ amount: "5", unit: HOT_UNIT, type: "debit" }];
    el.counterparty = MY_PUBKEY_B64;
    await el.updateComplete;

    await submit(el);
    expect(createCommitmentMock).not.toHaveBeenCalled();
    expect(el.toastMessage?.[0]).toBe(getCopy("cannot-send-to-self"));
  });
});

describe("transfer-credits happy paths (component)", () => {
  it("pay: createCommitment gets the signed payload, transaction-created fires, form resets", async () => {
    const el = await mount({ mode: "pay" });
    await fillValidForm(el, "debit");
    el.note = "lunch";

    const created: CustomEvent[] = [];
    el.addEventListener("transaction-created", (e: CustomEvent) => created.push(e));

    await submit(el);

    // Payload assembled by the real multi-amount-unit-input child: debit → negative.
    expect(createCommitmentMock).toHaveBeenCalledTimes(1);
    expect(createCommitmentMock).toHaveBeenCalledWith({ "1": "-10" }, CP_PUBKEY_B64, "lunch");
    expect(createProposalMock).not.toHaveBeenCalled();

    expect(created).toHaveLength(1);
    expect(created[0]!.detail).toEqual({ id: "commit-1", modal: "spend" });
    expect(created[0]!.bubbles).toBe(true);
    expect(created[0]!.composed).toBe(true);

    // resetForm() ran on success.
    expect(el.counterparty).toBe("");
    expect(el.note).toBe("");
    expect(el.transfers).toEqual([{ amount: "", unit: null, type: "debit" }]);
    expect(el.toastMessage).toBeNull();
    expect(el.isSubmitting).toBe(false);
    // Pay mode defaults addToWatchedItems to false → no watch-list write.
    expect(watchItemMock).not.toHaveBeenCalled();
  });

  it("request: createProposal gets a positive payload and the watch-list entry is added", async () => {
    const el = await mount({ mode: "request" });
    await fillValidForm(el, "credit");

    const created: CustomEvent[] = [];
    el.addEventListener("transaction-created", (e: CustomEvent) => created.push(e));

    await submit(el);

    expect(createProposalMock).toHaveBeenCalledTimes(1);
    expect(createProposalMock).toHaveBeenCalledWith({ "1": "10" }, CP_PUBKEY_B64, undefined);
    expect(createCommitmentMock).not.toHaveBeenCalled();
    expect(created[0]!.detail).toEqual({ id: "prop-1", modal: "spend" });

    // Request mode flips addToWatchedItems on via willUpdate.
    expect(watchItemMock).toHaveBeenCalledTimes(1);
    expect(watchItemMock).toHaveBeenCalledWith("prop-1", getCopy("commitment-created"));
  });

  /** The switch stays live while the call is in flight, and a zome call can hang for a
   * minute. What was submitted decides, not what the toggle says when the call comes back. */
  it("watches by the toggle as it stood at submit, not as it stands when the call returns", async () => {
    let finishCreate: (res: { id: string }) => void = () => {};
    createCommitmentMock.mockImplementation(
      () => new Promise<{ id: string }>(resolve => (finishCreate = resolve))
    );

    const el = await mount({ mode: "pay" });
    await fillValidForm(el);
    const toggle: any = el.shadowRoot.querySelector("sl-switch");
    toggle.checked = true;
    toggle.dispatchEvent(new CustomEvent("sl-change"));
    await el.updateComplete;

    const pending = submit(el);
    toggle.checked = false;
    toggle.dispatchEvent(new CustomEvent("sl-change"));
    await el.updateComplete;
    expect(el.addToWatchedItems).toBe(false);

    finishCreate({ id: "commit-1" });
    await pending;

    expect(watchItemMock).toHaveBeenCalledWith("commit-1", getCopy("commitment-created"));
  });
});

async function settle(el: any) {
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
  else await new Promise(resolve => setTimeout(resolve, 0));
  await el.updateComplete;
}

async function pressEnterIn(
  el: any,
  host: Element,
  tag: string,
  init: KeyboardEventInit = {}
): Promise<KeyboardEvent> {
  const field = document.createElement(tag);
  (host.shadowRoot ?? host.attachShadow({ mode: "open" })).appendChild(field);
  return pressEnterOn(el, field, init);
}

/** happy-dom does not retarget, so this sets e.target to what a browser shows a listener on
 * window: the outermost shadow host, here the modal. */
async function pressEnterOn(
  el: any,
  field: Element,
  init: KeyboardEventInit = {}
): Promise<KeyboardEvent> {
  const enter = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    composed: true,
    cancelable: true,
    ...init,
  });
  Object.defineProperty(enter, "target", { get: () => el });
  field.dispatchEvent(enter);
  await settle(el);
  return enter;
}

const amountInput = (el: any) => el.shadowRoot.querySelector("multi-amount-unit-input");
const payButton = (el: any) => el.shadowRoot.querySelector("sl-button[variant='primary']");

function holdLookups(): Array<(present: boolean) => void> {
  const answers: Array<(present: boolean) => void> = [];
  agentDataPresentMock.mockImplementation(() => new Promise(resolve => answers.push(resolve)));
  return answers;
}

describe("transfer-credits Enter (component)", () => {
  it("in the note field sends nothing", async () => {
    const el = await mount();
    await fillValidForm(el);

    await pressEnterIn(el, el.shadowRoot.querySelector("sl-textarea#note"), "textarea");

    expect(createCommitmentMock).not.toHaveBeenCalled();
  });

  it("in an amount field sends the payment", async () => {
    const el = await mount();
    await fillValidForm(el);

    await pressEnterIn(el, amountInput(el), "input");

    expect(createCommitmentMock).toHaveBeenCalledOnce();
  });

  it("on another button leaves Enter to that button and sends nothing", async () => {
    // A second unit, so Add Another Debit renders and is the other button.
    connState.units = [HOT_UNIT, ZF_UNIT];
    const el = await mount();
    await fillValidForm(el);
    const addAnother = amountInput(el).shadowRoot.querySelector("sl-button.add-button");

    const enter = await pressEnterIn(el, addAnother, "button");

    expect(enter.defaultPrevented).toBe(false);
    expect(createCommitmentMock).not.toHaveBeenCalled();
  });

  it("on the unit picker opens it and sends nothing", async () => {
    const el = await mount();
    await fillValidForm(el);
    const picker = amountInput(el).shadowRoot.querySelector("select-unit");

    await pressEnterOn(el, picker.shadowRoot.querySelector('[role="button"]'));

    expect(picker._dialogOpen).toBe(true);
    expect(createCommitmentMock).not.toHaveBeenCalled();
  });
});

describe("transfer-credits service rejection (component)", () => {
  it("non-timeout rejection lands in the toast + notification event and resets isSubmitting", async () => {
    const err = new Error("boom");
    createCommitmentMock.mockRejectedValue(err);
    const el = await mount({ mode: "pay" });
    await fillValidForm(el);

    const created: CustomEvent[] = [];
    const notifications: CustomEvent[] = [];
    el.addEventListener("transaction-created", (e: CustomEvent) => created.push(e));
    el.addEventListener("notification", (e: CustomEvent) => notifications.push(e));

    await submit(el);

    // extractErrorMessage falls through to [error.message, describeThrown(error)].
    expect(el.toastMessage[0]).toBe("boom");
    expect(el.toastMessage[1]).toContain("boom");
    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.detail).toEqual({ message: "boom", type: "error" });
    expect(created).toHaveLength(0);
    expect(el.isSubmitting).toBe(false);
    // Form keeps its values so the user can retry.
    expect(el.counterparty).toBe(CP_PUBKEY_B64);
  });
});

describe("transfer-credits timeout verification (component, fake timers)", () => {
  /** What @holochain/client raises when a call it dispatched does not come back. */
  const timeoutErr = () => new Error("Request timed out in 60000 ms: call_zome");
  /** What the queue raises for a call it never dispatched, so nothing was written. */
  const stalledErr = () => new Error("Zome call stalled in queue: create_commitment");

  const nowMicros = () => Date.now() * 1000;
  const ONE_MINUTE_MICROS = 60 * 1000 * 1000;
  const TWO_SECONDS_MICROS = 2 * 1000 * 1000;

  /** The Commitment `fillValidForm` + pay mode produces: 10 HOT as a debit, unit index 1. */
  const paymentToCounterparty = (id: string, timestamp: number) => ({
    id,
    tx_type: "Commitment",
    counterparty: [CP_PUBKEY_B64],
    amount: { "1": "-10" },
    timestamp,
    details: { Commitment: { proposal_hash: null } },
  });

  /** The Proposal `fillValidForm(el, "credit")` + request mode produces. */
  const requestToCounterparty = (id: string, timestamp: number) => ({
    id,
    tx_type: "Proposal",
    counterparty: [CP_PUBKEY_B64],
    amount: { "1": "10" },
    timestamp,
    details: { Proposal: { previous_proposal: null } },
  });

  it("timeout then found in history after the 5s check → transaction-created with the found id", async () => {
    vi.useFakeTimers();
    createCommitmentMock.mockRejectedValue(timeoutErr());
    getHistoryMock.mockResolvedValue({
      items: [paymentToCounterparty("found-1", nowMicros() + ONE_MINUTE_MICROS)],
    });

    const el = await mount({ mode: "pay" });
    await fillValidForm(el);

    const created: CustomEvent[] = [];
    el.addEventListener("transaction-created", (e: CustomEvent) => created.push(e));

    const pending = submit(el);

    // The interim "verifying" toast is up before the 5s wait elapses.
    await vi.advanceTimersByTimeAsync(0);
    expect(el.toastMessage).toEqual([
      getCopy("action-timeout-verifying"),
      "Request timed out in 60000 ms: call_zome",
    ]);

    await vi.advanceTimersByTimeAsync(5000);
    await pending;

    expect(getHistoryMock).toHaveBeenCalledTimes(1);
    expect(getHistoryMock).toHaveBeenCalledWith({ per_page: 10 });
    expect(created).toHaveLength(1);
    expect(created[0]!.detail).toEqual({ id: "found-1", modal: "spend" });
    expect(el.toastMessage).toBeNull();
    expect(el.counterparty).toBe(""); // form reset
    expect(el.isSubmitting).toBe(false);
  });

  it("timeout never verified: 5s + 30s rechecks both miss → unverified toast + warning notification", async () => {
    vi.useFakeTimers();
    createCommitmentMock.mockRejectedValue(timeoutErr());
    getHistoryMock.mockResolvedValue({ items: [] });

    const el = await mount({ mode: "pay" });
    await fillValidForm(el);

    const created: CustomEvent[] = [];
    const notifications: CustomEvent[] = [];
    el.addEventListener("transaction-created", (e: CustomEvent) => created.push(e));
    el.addEventListener("notification", (e: CustomEvent) => notifications.push(e));

    const pending = submit(el);
    await vi.advanceTimersByTimeAsync(5000); // first history check (miss)
    await vi.advanceTimersByTimeAsync(30_000); // recheck (miss)
    await pending;

    expect(getHistoryMock).toHaveBeenCalledTimes(2);
    expect(created).toHaveLength(0);
    expect(el.toastMessage).toEqual([
      getCopy("action-timeout-unverified-creation"),
      "Request timed out in 60000 ms: call_zome",
    ]);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.detail).toEqual({
      message: getCopy("action-timeout-unverified-creation"),
      type: "warning",
    });
    expect(el.isSubmitting).toBe(false);
  });

  /** Reporting the earlier payment tells someone a payment they never made went through. */
  it("a timeout with an earlier identical payment in history reports failure, not success", async () => {
    vi.useFakeTimers();
    createCommitmentMock.mockRejectedValue(timeoutErr());
    getHistoryMock.mockResolvedValue({
      items: [paymentToCounterparty("paid-last-week", nowMicros() - ONE_MINUTE_MICROS)],
    });

    const el = await mount({ mode: "pay" });
    await fillValidForm(el);

    const created: CustomEvent[] = [];
    const notifications: CustomEvent[] = [];
    el.addEventListener("transaction-created", (e: CustomEvent) => created.push(e));
    el.addEventListener("notification", (e: CustomEvent) => notifications.push(e));

    const pending = submit(el);
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(30_000);
    await pending;

    expect(created).toHaveLength(0);
    expect(el.toastMessage).toEqual([
      getCopy("action-timeout-unverified-creation"),
      "Request timed out in 60000 ms: call_zome",
    ]);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.detail.type).toBe("warning");
    // Nothing was reset, so a retry does not have to be retyped.
    expect(el.counterparty).toBe(CP_PUBKEY_B64);
    expect(el.isSubmitting).toBe(false);
  });

  it("a timeout reports failure when the only later Commitment is one the counterparty made", async () => {
    vi.useFakeTimers();
    createCommitmentMock.mockRejectedValue(timeoutErr());
    getHistoryMock.mockResolvedValue({
      items: [
        {
          ...paymentToCounterparty("they-paid-me", nowMicros() + ONE_MINUTE_MICROS),
          amount: { "1": "10" },
        },
      ],
    });

    const el = await mount({ mode: "pay" });
    await fillValidForm(el);

    const created: CustomEvent[] = [];
    el.addEventListener("transaction-created", (e: CustomEvent) => created.push(e));

    const pending = submit(el);
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(30_000);
    await pending;

    expect(created).toHaveLength(0);
    expect(el.toastMessage?.[0]).toBe(getCopy("action-timeout-unverified-creation"));
  });

  /** A write that committed but took longer than 5s to surface is the ordinary shape of a
   * timeout, and only the recheck can find it. */
  it("a write that surfaces only on the 30s recheck is found there", async () => {
    vi.useFakeTimers();
    createCommitmentMock.mockRejectedValue(timeoutErr());
    getHistoryMock.mockResolvedValueOnce({ items: [] }).mockResolvedValue({
      items: [paymentToCounterparty("late-1", nowMicros() + ONE_MINUTE_MICROS)],
    });

    const el = await mount({ mode: "pay" });
    await fillValidForm(el);

    const created: CustomEvent[] = [];
    el.addEventListener("transaction-created", (e: CustomEvent) => created.push(e));

    const pending = submit(el);
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(30_000);
    await pending;

    expect(getHistoryMock).toHaveBeenCalledTimes(2);
    expect(created).toHaveLength(1);
    expect(created[0]!.detail).toEqual({ id: "late-1", modal: "spend" });
    expect(el.toastMessage).toBeNull();
    expect(el.counterparty).toBe("");
    // Pay mode leaves the toggle off, so the verified path writes no watch entry either.
    expect(watchItemMock).not.toHaveBeenCalled();
  });

  /** The request path has to verify against a Proposal, not merely fail to match a
   * Commitment. */
  it("a request that timed out is verified against its own Proposal", async () => {
    vi.useFakeTimers();
    createProposalMock.mockRejectedValue(timeoutErr());
    getHistoryMock.mockResolvedValue({
      items: [requestToCounterparty("prop-found", nowMicros() + ONE_MINUTE_MICROS)],
    });

    const el = await mount({ mode: "request" });
    await fillValidForm(el, "credit");

    const created: CustomEvent[] = [];
    el.addEventListener("transaction-created", (e: CustomEvent) => created.push(e));

    const pending = submit(el);
    await vi.advanceTimersByTimeAsync(5000);
    await pending;

    expect(created).toHaveLength(1);
    expect(created[0]!.detail).toEqual({ id: "prop-found", modal: "spend" });
  });

  /** A call that hangs for 30s and commits 2s in is found only if the start time is the
   * moment the button was pressed. Taking it in the catch block puts the write in the past. */
  it("finds a write committed while a slow call was still hanging", async () => {
    vi.useFakeTimers();
    const committedAt = nowMicros() + TWO_SECONDS_MICROS;
    createCommitmentMock.mockImplementation(
      () => new Promise((_resolve, reject) => setTimeout(() => reject(timeoutErr()), 30_000))
    );
    getHistoryMock.mockResolvedValue({
      items: [
        paymentToCounterparty("paid-before", nowMicros() - ONE_MINUTE_MICROS),
        paymentToCounterparty("this-one", committedAt),
      ],
    });

    const el = await mount({ mode: "pay" });
    await fillValidForm(el);

    const created: CustomEvent[] = [];
    el.addEventListener("transaction-created", (e: CustomEvent) => created.push(e));

    const pending = submit(el);
    await vi.advanceTimersByTimeAsync(30_000); // the call finally rejects
    await vi.advanceTimersByTimeAsync(5000); // the first history check
    await pending;

    // The page holds the earlier lookalike first, so a predicate that cannot tell them
    // apart would report that one.
    expect(created).toHaveLength(1);
    expect(created[0]!.detail).toEqual({ id: "this-one", modal: "spend" });
  });

  it("a request never verifies against a Commitment to the same counterparty", async () => {
    vi.useFakeTimers();
    createProposalMock.mockRejectedValue(timeoutErr());
    getHistoryMock.mockResolvedValue({
      items: [
        {
          ...paymentToCounterparty("a-commitment", nowMicros() + ONE_MINUTE_MICROS),
          amount: { "1": "10" },
        },
      ],
    });

    const el = await mount({ mode: "request" });
    await fillValidForm(el, "credit");

    const created: CustomEvent[] = [];
    el.addEventListener("transaction-created", (e: CustomEvent) => created.push(e));

    const pending = submit(el);
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(30_000);
    await pending;

    expect(created).toHaveLength(0);
    expect(el.toastMessage?.[0]).toBe(getCopy("action-timeout-unverified-creation"));
    // Request mode leaves the toggle on, so an unverified end must still watch nothing.
    expect(watchItemMock).not.toHaveBeenCalled();
  });

  /** Verifying a stall could credit a later lookalike to a write that was never made. */
  it("a stall never polls history and says the request was not sent", async () => {
    vi.useFakeTimers();
    createCommitmentMock.mockRejectedValue(stalledErr());
    getHistoryMock.mockResolvedValue({
      items: [paymentToCounterparty("lookalike", nowMicros() + ONE_MINUTE_MICROS)],
    });

    const el = await mount({ mode: "pay" });
    await fillValidForm(el);

    const created: CustomEvent[] = [];
    const notifications: CustomEvent[] = [];
    el.addEventListener("transaction-created", (e: CustomEvent) => created.push(e));
    el.addEventListener("notification", (e: CustomEvent) => notifications.push(e));

    await submit(el);

    expect(getHistoryMock).not.toHaveBeenCalled();
    expect(el.toastMessage[0]).toBe(getCopy("request-not-sent"));
    expect(el.toastMessage[1]).toContain("Zome call stalled in queue: create_commitment");
    expect(created).toHaveLength(0);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.detail.type).toBe("error");
    expect(notifications[0]!.detail.message).toContain("create_commitment");
    expect(el.counterparty).toBe(CP_PUBKEY_B64);
    expect(el.isSubmitting).toBe(false);

    // The verifier waits 5s and then 30s. Neither was ever scheduled.
    await vi.advanceTimersByTimeAsync(35_000);
    expect(getHistoryMock).not.toHaveBeenCalled();
  });

  /** The queue's other wording, for a call it did dispatch. The write may have landed. */
  it("a zome call timeout is verified against history", async () => {
    vi.useFakeTimers();
    createCommitmentMock.mockRejectedValue(new Error("Zome call timeout: create_commitment"));
    getHistoryMock.mockResolvedValue({
      items: [paymentToCounterparty("timed-out-1", nowMicros() + ONE_MINUTE_MICROS)],
    });

    const el = await mount({ mode: "pay" });
    await fillValidForm(el);

    const created: CustomEvent[] = [];
    el.addEventListener("transaction-created", (e: CustomEvent) => created.push(e));

    const pending = submit(el);
    await vi.advanceTimersByTimeAsync(5000);
    await pending;

    expect(getHistoryMock).toHaveBeenCalledTimes(1);
    expect(created).toHaveLength(1);
    expect(created[0]!.detail).toEqual({ id: "timed-out-1", modal: "spend" });
  });

  it("a request verified after a timeout is added to the watch list", async () => {
    vi.useFakeTimers();
    createProposalMock.mockRejectedValue(timeoutErr());
    getHistoryMock.mockResolvedValue({
      items: [requestToCounterparty("prop-late", nowMicros() + ONE_MINUTE_MICROS)],
    });

    const el = await mount({ mode: "request" });
    await fillValidForm(el, "credit");
    expect(el.addToWatchedItems).toBe(true);

    const created: CustomEvent[] = [];
    el.addEventListener("transaction-created", (e: CustomEvent) => created.push(e));

    const pending = submit(el);
    await vi.advanceTimersByTimeAsync(5000);
    await pending;

    expect(watchItemMock).toHaveBeenCalledTimes(1);
    expect(watchItemMock).toHaveBeenCalledWith("prop-late", getCopy("commitment-created"));
    expect(created[0]!.detail).toEqual({ id: "prop-late", modal: "spend" });
  });

  it("a payment verified on the 30s recheck is watched when the toggle was set by hand", async () => {
    vi.useFakeTimers();
    createCommitmentMock.mockRejectedValue(timeoutErr());
    getHistoryMock.mockResolvedValueOnce({ items: [] }).mockResolvedValue({
      items: [paymentToCounterparty("late-watched", nowMicros() + ONE_MINUTE_MICROS)],
    });

    const el = await mount({ mode: "pay" });
    await fillValidForm(el);
    const toggle: any = el.shadowRoot.querySelector("sl-switch");
    toggle.checked = true;
    toggle.dispatchEvent(new CustomEvent("sl-change"));
    await el.updateComplete;
    expect(el.addToWatchedItems).toBe(true);

    const created: CustomEvent[] = [];
    el.addEventListener("transaction-created", (e: CustomEvent) => created.push(e));

    const pending = submit(el);
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(30_000);
    await pending;

    expect(watchItemMock).toHaveBeenCalledTimes(1);
    expect(watchItemMock).toHaveBeenCalledWith("late-watched", getCopy("commitment-created"));
    expect(created[0]!.detail).toEqual({ id: "late-watched", modal: "spend" });
  });

  /** willUpdate rewrites the toggle from transactionMode, and the verifier can still be
   * waiting when it does. */
  it("watches a recovered request the toggle was on for, after a later switch to Pay", async () => {
    vi.useFakeTimers();
    createProposalMock.mockRejectedValue(timeoutErr());
    getHistoryMock.mockResolvedValueOnce({ items: [] }).mockResolvedValue({
      items: [requestToCounterparty("prop-late", nowMicros() + ONE_MINUTE_MICROS)],
    });

    const el = await mount({ mode: "request" });
    await fillValidForm(el, "credit");

    const pending = submit(el);
    await vi.advanceTimersByTimeAsync(5000);
    el.transactionMode = "pay";
    await el.updateComplete;
    expect(el.addToWatchedItems).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000);
    await pending;

    expect(watchItemMock).toHaveBeenCalledWith("prop-late", getCopy("commitment-created"));
  });

  it("does not watch a recovered payment because the modal moved to Request meanwhile", async () => {
    vi.useFakeTimers();
    createCommitmentMock.mockRejectedValue(timeoutErr());
    getHistoryMock.mockResolvedValueOnce({ items: [] }).mockResolvedValue({
      items: [paymentToCounterparty("late-1", nowMicros() + ONE_MINUTE_MICROS)],
    });

    const el = await mount({ mode: "pay" });
    await fillValidForm(el);

    const created: CustomEvent[] = [];
    el.addEventListener("transaction-created", (e: CustomEvent) => created.push(e));

    const pending = submit(el);
    await vi.advanceTimersByTimeAsync(5000);
    el.transactionMode = "request";
    await el.updateComplete;
    expect(el.addToWatchedItems).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    await pending;

    expect(created[0]!.detail).toEqual({ id: "late-1", modal: "spend" });
    expect(watchItemMock).not.toHaveBeenCalled();
  });

  it("still reports the recovered request when the watch-list write rejects", async () => {
    vi.useFakeTimers();
    watchItemMock.mockRejectedValue(new Error("QuotaExceededError"));
    createProposalMock.mockRejectedValue(timeoutErr());
    getHistoryMock.mockResolvedValue({
      items: [requestToCounterparty("prop-late", nowMicros() + ONE_MINUTE_MICROS)],
    });

    const el = await mount({ mode: "request" });
    await fillValidForm(el, "credit");

    const created: CustomEvent[] = [];
    el.addEventListener("transaction-created", (e: CustomEvent) => created.push(e));

    const pending = submit(el);
    await vi.advanceTimersByTimeAsync(5000);
    await pending;

    expect(created[0]!.detail).toEqual({ id: "prop-late", modal: "spend" });
    expect(el.toastMessage).toBeNull();
    expect(el.counterparty).toBe("");
  });

  it("a dropped connection does not poll history either", async () => {
    vi.useFakeTimers();
    createCommitmentMock.mockRejectedValue(new Error("Lost the connection to the conductor"));

    const el = await mount({ mode: "pay" });
    await fillValidForm(el);

    await submit(el);

    expect(el.toastMessage[0]).toBe(getCopy("connection-lost-mid-request"));
    await vi.advanceTimersByTimeAsync(35_000);
    expect(getHistoryMock).not.toHaveBeenCalled();
  });
});

describe("transfer-credits recipient (component)", () => {
  async function openWithLinkedRecipient(): Promise<any> {
    const el = await mount({ open: false });
    el.prefill = { to: CP_PUBKEY_B64, rows: [] };
    el.isOpen = true;
    await settle(el);
    return el;
  }

  async function pressEnter(el: any) {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await settle(el);
  }

  it("a linked recipient the network holds is found once it has been looked up", async () => {
    const answers = holdLookups();
    const el = await openWithLinkedRecipient();
    expect(el.counterpartyFound).toBe(false);

    answers[0]!(true);
    await settle(el);

    expect(el.counterparty).toBe(CP_PUBKEY_B64);
    expect(el.counterpartyFound).toBe(true);
  });

  it("a linked recipient the network does not hold stays not found once saved as a contact", async () => {
    agentDataPresentMock.mockResolvedValue(false);
    vi.mocked(contactsDB.addContact).mockResolvedValueOnce(true);
    const el = await openWithLinkedRecipient();
    expect(el.counterpartyFound).toBe(false);

    const picker = el.shadowRoot.querySelector("select-contact");
    const nameInput = picker.shadowRoot.querySelector(".unfound-contact-row .contact-row sl-input");
    nameInput.setCustomValidity = () => {};
    nameInput.reportValidity = () => {};
    nameInput.value = "Carol";
    nameInput.dispatchEvent(new CustomEvent("sl-input"));
    picker.shadowRoot.querySelector("#add-contact-button").click();
    await settle(el);

    expect(contactsDB.addContact).toHaveBeenCalledTimes(1);
    expect(el.counterparty).toBe(CP_PUBKEY_B64);
    expect(el.counterpartySaved).toBe(true);
    expect(el.counterpartyFound).toBe(false);
    expect(payButton(el).hasAttribute("disabled")).toBe(true);
  });

  it("a contact saved from the contacts dialog is looked up before Pay is enabled", async () => {
    agentDataPresentMock.mockResolvedValue(false);
    const el = await mount();
    el.transfers = [{ amount: "5", unit: HOT_UNIT, type: "debit" }];
    await settle(el);

    document.dispatchEvent(
      new CustomEvent("contact-saved", { detail: { pubkey: CP_PUBKEY_B64, name: "Carol" } })
    );
    expect(el.counterpartyFound).toBe(false);
    await settle(el);

    expect(agentDataPresentMock).toHaveBeenCalledWith(decodeHashFromBase64(CP_PUBKEY_B64));
    expect(el.counterparty).toBe(CP_PUBKEY_B64);
    expect(el.counterpartyFound).toBe(false);
    expect(payButton(el).hasAttribute("disabled")).toBe(true);
    await pressEnter(el);
    expect(createCommitmentMock).not.toHaveBeenCalled();
  });

  it("a contact saved while the dialog is closed leaves its recipient alone", async () => {
    const el = await mount({ open: false });

    document.dispatchEvent(
      new CustomEvent("contact-saved", { detail: { pubkey: CP_PUBKEY_B64, name: "Carol" } })
    );
    await settle(el);

    expect(el.counterparty).toBe("");
    expect(agentDataPresentMock).not.toHaveBeenCalled();
  });

  it("a contact saved just before the dialog closes does not come back as its recipient", async () => {
    const el = await mount();
    const reloads: Array<() => void> = [];
    vi.mocked(contactsDB.readContacts).mockImplementation(
      () =>
        new Promise(resolve =>
          reloads.push(() => resolve({ valueNetwork: undefined, contacts: [] }))
        )
    );

    try {
      document.dispatchEvent(
        new CustomEvent("contact-saved", { detail: { pubkey: CP_PUBKEY_B64, name: "Carol" } })
      );
      el._handleDialogClose();
      await settle(el);
      reloads.forEach(release => release());
      await settle(el);

      expect(el.counterparty).toBe("");
      expect(el.counterpartyFound).toBe(true);
      expect(agentDataPresentMock).not.toHaveBeenCalled();
    } finally {
      vi.mocked(contactsDB.readContacts).mockResolvedValue({
        valueNetwork: undefined,
        contacts: [],
      });
    }
  });

  it("saving the recipient being looked up keeps it not found until the lookup answers", async () => {
    const answers = holdLookups();
    const el = await openWithLinkedRecipient();

    document.dispatchEvent(
      new CustomEvent("contact-saved", { detail: { pubkey: CP_PUBKEY_B64, name: "Carol" } })
    );
    await settle(el);
    expect(el.counterpartySaved).toBe(true);
    expect(el.counterpartyFound).toBe(false);

    answers[0]!(true);
    await settle(el);
    expect(el.counterpartyFound).toBe(true);
  });

  it("a recipient chosen after another is never paid in its place while it is looked up", async () => {
    const answers = holdLookups();
    const el = await mount();
    el.transfers = [{ amount: "5", unit: HOT_UNIT, type: "debit" }];
    const picker = el.shadowRoot.querySelector("select-contact");
    const input = picker.shadowRoot.querySelector('sl-input[slot="trigger"]');
    input.value = CP_PUBKEY_B64;
    input.dispatchEvent(new CustomEvent("sl-input"));
    await settle(el);
    answers[0]!(true);
    await settle(el);
    expect(el.counterpartyFound).toBe(true);

    const chosen = encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(11)]));
    input.value = chosen;
    input.dispatchEvent(new CustomEvent("sl-input"));
    await settle(el);

    expect(el.counterparty).toBe(chosen);
    expect(el.counterpartyFound).toBe(false);
    expect(payButton(el).hasAttribute("disabled")).toBe(true);
    await pressEnter(el);
    expect(createCommitmentMock).not.toHaveBeenCalled();
  });

  it("a linked recipient's answer says nothing about a recipient chosen while it ran", async () => {
    const answers = holdLookups();
    const el = await openWithLinkedRecipient();
    const chosen = encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(11)]));

    const picker = el.shadowRoot.querySelector("select-contact");
    const input = picker.shadowRoot.querySelector('sl-input[slot="trigger"]');
    input.value = chosen;
    input.dispatchEvent(new CustomEvent("sl-input"));
    await settle(el);

    answers[1]!(false);
    await settle(el);
    answers[0]!(true);
    await settle(el);

    expect(el.counterparty).toBe(chosen);
    expect(el.counterpartyFound).toBe(false);
  });
});

describe("transfer-credits filled from a link (component, fake timers)", () => {
  const LINK = {
    to: CP_PUBKEY_B64,
    rows: [{ amount: "12.50", unit: HOT_UNIT }],
    memo: "Order 1042",
  };

  let focusSpy: { mockRestore: () => void };

  beforeEach(() => {
    connState.units = [HOT_UNIT, ZF_UNIT];
    focusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    focusSpy.mockRestore();
  });

  async function openFromLink(prefill: object, mode: "pay" | "request" = "pay"): Promise<any> {
    const el = await mount({ mode, open: false });
    el.prefill = prefill;
    el.isOpen = true;
    await settle(el);
    return el;
  }

  const keyLine = (el: any) => el.shadowRoot.querySelector("link-agent-key");
  const notice = (el: any) => el.shadowRoot.querySelector(".link-form-notice");

  it("opens filled in, with the notice and the recipient's key in full", async () => {
    const el = await openFromLink(LINK);

    expect(el.transfers).toEqual([{ amount: "12.50", unit: HOT_UNIT, type: "debit" }]);
    expect(el.counterparty).toBe(CP_PUBKEY_B64);
    expect(el.note).toBe("Order 1042");
    expect(notice(el).textContent).toContain(getCopy("link-form-notice"));
    expect(amountInput(el).fromLink).toBe(true);
    expect(keyLine(el).agentKey).toBe(CP_PUBKEY_B64);
    await settle(keyLine(el));
    expect(keyLine(el).shadowRoot.textContent).toContain(getCopy("not-in-your-contacts"));
  });

  it("leaves the contact, every amount row and the memo for the person to change", async () => {
    const el = await openFromLink(LINK);
    const rows = amountInput(el);

    const amount = rows.shadowRoot.querySelector("sl-input");
    expect(amount.hasAttribute("disabled")).toBe(false);
    amount.value = "13";
    amount.dispatchEvent(new CustomEvent("sl-input"));
    await settle(el);
    expect(el.transfers[0]).toMatchObject({ amount: "13", unit: HOT_UNIT });

    rows.shadowRoot.querySelector("sl-button.add-button").click();
    await settle(el);
    expect(el.transfers).toHaveLength(2);
    rows.shadowRoot.querySelector("sl-button.remove-button").click();
    await settle(el);
    expect(el.transfers).toHaveLength(1);

    const memo = el.shadowRoot.querySelector("sl-textarea#note");
    memo.value = "Order 1043";
    memo.dispatchEvent(new CustomEvent("sl-input"));
    await settle(el);
    expect(el.note).toBe("Order 1043");

    const other = encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(11)]));
    const contact = el.shadowRoot
      .querySelector("select-contact")
      .shadowRoot.querySelector('sl-input[slot="trigger"]');
    contact.value = other;
    contact.dispatchEvent(new CustomEvent("sl-input"));
    await settle(el);
    expect(el.counterparty).toBe(other);
    expect(keyLine(el).agentKey).toBe(other);
  });

  it("fills one opening: the next open resets, and a link with no amount opens one empty row", async () => {
    const el = await openFromLink(LINK);

    el._handleDialogClose();
    el.isOpen = false;
    await settle(el);
    el.isOpen = true;
    await settle(el);
    expect(el.prefill).toBe(LINK);
    expect(el.counterparty).toBe("");
    expect(el.note).toBe("");
    expect(notice(el)).toBeNull();
    expect(amountInput(el).fromLink).toBe(false);

    el._handleDialogClose();
    el.isOpen = false;
    el.transactionMode = "request";
    el.prefill = { rows: [] };
    await settle(el);
    el.isOpen = true;
    await settle(el);
    expect(el.transfers).toEqual([{ amount: "", unit: null, type: "credit" }]);
    expect(notice(el)).not.toBeNull();
    expect(keyLine(el)).toBeNull();
  });

  it("opens with an inert submit button, which a click works only from 1000 ms", async () => {
    const el = await openFromLink(LINK);
    const button = payButton(el);
    expect(el.counterpartyFound).toBe(true);
    expect(button.hasAttribute("autofocus")).toBe(false);
    expect(button.hasAttribute("disabled")).toBe(true);

    await vi.advanceTimersByTimeAsync(999);
    button.click();
    await settle(el);
    expect(createCommitmentMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await el.updateComplete;
    expect(button.hasAttribute("disabled")).toBe(false);
    button.click();
    await settle(el);
    expect(createCommitmentMock).toHaveBeenCalledOnce();
  });

  it("sends nothing on Enter or Ctrl+Enter in a field or on the dialog, only on its button", async () => {
    const el = await openFromLink(LINK);
    await vi.advanceTimersByTimeAsync(1000);

    for (const ctrlKey of [false, true]) {
      await pressEnterIn(el, amountInput(el), "input", { ctrlKey });
      await pressEnterOn(el, el.shadowRoot.querySelector("sl-dialog"), { ctrlKey });
    }
    expect(createCommitmentMock).not.toHaveBeenCalled();

    await pressEnterOn(el, payButton(el));
    expect(createCommitmentMock).toHaveBeenCalledOnce();
  });

  it("never shows a recipient the network does not hold as found, or pays it", async () => {
    const answers = holdLookups();
    const el = await openFromLink({ to: CP_PUBKEY_B64, rows: [{ amount: "5", unit: HOT_UNIT }] });
    await vi.advanceTimersByTimeAsync(1000);

    expect(agentDataPresentMock).toHaveBeenCalledWith(decodeHashFromBase64(CP_PUBKEY_B64));
    expect(el.counterpartyFound).toBe(false);
    expect(payButton(el).hasAttribute("disabled")).toBe(true);

    answers[0]!(false);
    await settle(el);

    expect(el.counterparty).toBe(CP_PUBKEY_B64);
    expect(el.counterpartyFound).toBe(false);
    expect(payButton(el).hasAttribute("disabled")).toBe(true);
    const picker = el.shadowRoot.querySelector("select-contact");
    expect(picker.shadowRoot.textContent).toContain(getCopy("agent-not-found-on-network"));
    payButton(el).click();
    await pressEnterOn(el, payButton(el));
    expect(createCommitmentMock).not.toHaveBeenCalled();
  });

  it("waits for the network to find the recipient, never for it to be saved as a contact", async () => {
    const answers = holdLookups();
    const el = await openFromLink(LINK);
    await vi.advanceTimersByTimeAsync(1000);

    expect(payButton(el).hasAttribute("disabled")).toBe(true);
    payButton(el).click();
    await settle(el);
    expect(createCommitmentMock).not.toHaveBeenCalled();

    answers[0]!(true);
    await settle(el);
    expect(el.counterpartySaved).toBe(false);
    expect(payButton(el).hasAttribute("disabled")).toBe(false);
    payButton(el).click();
    await settle(el);
    expect(createCommitmentMock).toHaveBeenCalledWith(
      { "1": "-12.50" },
      CP_PUBKEY_B64,
      "Order 1042"
    );
  });

  it.each([
    ["pay", createCommitmentMock, "-"],
    ["request", createProposalMock, ""],
  ] as const)("%s sends each row's amount text unchanged", async (mode, create, sign) => {
    const el = await openFromLink(
      {
        to: CP_PUBKEY_B64,
        rows: [
          { amount: "12.50", unit: HOT_UNIT },
          { amount: "12345678901.123456", unit: ZF_UNIT },
        ],
      },
      mode
    );
    await vi.advanceTimersByTimeAsync(1000);

    payButton(el).click();
    await settle(el);

    expect(create).toHaveBeenCalledWith(
      { "1": `${sign}12.50`, "0": `${sign}12345678901.123456` },
      CP_PUBKEY_B64,
      undefined
    );
  });
});
