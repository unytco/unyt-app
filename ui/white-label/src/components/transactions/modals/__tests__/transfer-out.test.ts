import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/** The dialog is never shown: `isOpen` is driven directly, which is what runs
 * initializeModal. */

const { getCurrentGlobalDefinitionMock, connState } = vi.hoisted(() => ({
  getCurrentGlobalDefinitionMock: vi.fn(),
  // Mutated per test; the mocks read it through getters so each test's values land.
  connState: {
    ledger: [{ balance: {}, fees_owed: {}, proposed_balance: null }] as any[],
    creditLimit: {} as Record<string, string>,
    myPubKeyB64: "uhCAk_me" as string | null,
    units: [] as unknown[],
  },
}));

vi.mock("../../../../services/client/connection-service", () => ({
  ConnectionService: class {},
  connectionService: {
    client: { myPubKey: new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]) },
    get myPubKeyB64() {
      return connState.myPubKeyB64;
    },
    unytStore: {
      lanes: { get: () => ({ status: "completed", value: [] }) },
      ledger: { get: () => ({ status: "completed", value: connState.ledger }) },
      creditLimit: { get: () => ({ status: "completed", value: connState.creditLimit }) },
      globalUnits: { get: () => ({ status: "completed", value: connState.units }) },
      latestConversionSheet: { get: () => ({ status: "pending" }) },
      agentSettings: { get: () => ({ status: "completed", value: [{}] }) },
      contacts: { get: () => ({ status: "completed", value: [] }), refresh: async () => {} },
    },
  },
}));

vi.mock("../../../../services/components/global-definition-service", () => ({
  globalDefinitionService: { getCurrentGlobalDefinition: getCurrentGlobalDefinitionMock },
}));

vi.mock("../../../../services/components/agreement/agreement-service", () => ({
  agreementService: {
    getAgreementSimple: vi.fn(async () => ({ title: "Bridge", code_template_id: "uhCkk_ct" })),
    getAgreements: vi.fn(async () => []),
  },
}));

// One bridgeable unit at index 0, which is what makes the amount step render at all.
vi.mock("../../../../services/components/code-template-service", () => ({
  codeTemplateService: {
    getCodeTemplateSimple: vi.fn(async () => ({
      agreement_definition_input: {
        properties: {
          ui_properties: {
            properties: {
              transfer_out: {
                bridging_unit: { index: 0, name: "Fuel", symbol: "ZF" },
                network_name: "Somewhere",
              },
            },
          },
        },
      },
    })),
  },
}));

vi.mock("../../../../services/components/transaction-service", () => ({
  transactionService: {
    createParkedSpend: vi.fn(),
    getHistorySafe: vi.fn(async () => ({ items: [] })),
  },
}));

vi.mock("../../../../services/db/watched-transactions-db", () => ({
  watchedTransactionsDB: {
    watchItem: vi.fn().mockResolvedValue(undefined),
    isWatched: vi.fn().mockResolvedValue(false),
  },
}));

vi.mock("../../../../services/db/contacts-db", () => ({
  contactsDB: {
    getContacts: vi.fn().mockResolvedValue([]),
    getContact: vi.fn().mockResolvedValue(undefined),
    addContact: vi.fn().mockResolvedValue(undefined),
    // <select-contact> renders once the address step opens, and reads through this.
    readContacts: vi.fn().mockResolvedValue({ valueNetwork: undefined, contacts: [] }),
  },
}));

vi.mock("../../../../services/db/agent-settings-db", () => ({
  agentSettingsDB: {
    getSettings: vi.fn().mockResolvedValue({}),
    getName: vi.fn().mockResolvedValue(""),
    setName: vi.fn().mockResolvedValue(undefined),
  },
}));

import "../transfer-out";
import { transactionService } from "../../../../services/components/transaction-service";
import { watchedTransactionsDB } from "../../../../services/db/watched-transactions-db";
import { contactsDB } from "../../../../services/db/contacts-db";
import { getCopy } from "../../../../copy/copy";
import { inFlight, requestClose } from "../../../../__test-utils__/dialog-driving";
import type { UnitFee } from "../../../../types/global";
import { unitFee } from "../../../../__test-utils__/unit-fee";

// happy-dom has no canvas 2D context; <select-contact>'s identicon children paint
// onto one during render.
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

// transfer-out registers <sl-dialog> itself, so opening it runs the Web Animations
// API that happy-dom does not implement.
(globalThis.Element.prototype as any).getAnimations = () => [];
(globalThis.Element.prototype as any).animate = () => ({
  addEventListener: (_type: string, listener: () => void) => listener(),
  cancel: () => {},
});

const OTHER = "uhCAk_other";

function globalDef(unitFees: UnitFee[]) {
  return {
    id: "uhCkk_gd",
    lane_def: {
      rave_agreements: { bridging_agreement: "uhCkk_bridge" },
      special_agents: { bridging_agent: { pub_key: "uhCAk_bridge" } },
    },
    system_rave_agreements: {
      compute_credit_limit: "ccl",
      compute_transaction_fee: { agreement: "ctf", unit_fees: unitFees },
    },
  };
}

async function mount(): Promise<any> {
  const el: any = document.createElement("transfer-out");
  document.body.appendChild(el);
  await el.updateComplete;
  el.isOpen = true;
  await el.updateComplete;
  await el._initTask.taskComplete;
  await el.updateComplete;
  return el;
}

function maxOffered(el: any): string {
  el.selectedUnitIndex = 0;
  el.handleMaxAmount();
  return el.fromAmount;
}

function amountHelperText(el: any): string {
  const group = el.shadowRoot.querySelector("#amount-input")?.closest(".form-group");
  return (group?.querySelector("small")?.textContent ?? "").replace(/\s+/g, " ").trim();
}

beforeEach(() => {
  vi.mocked(watchedTransactionsDB.watchItem).mockReset().mockResolvedValue(undefined);
  connState.ledger = [{ balance: { "0": "900" }, fees_owed: {}, proposed_balance: { "0": "0" } }];
  connState.creditLimit = { "0": "100" };
  connState.myPubKeyB64 = "uhCAk_me";
  connState.units = [];
  getCurrentGlobalDefinitionMock.mockReset().mockResolvedValue(globalDef([]));
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("transfer-out Max amount", () => {
  it("offers the whole spendable total when the network charges no fee", async () => {
    const el = await mount();

    expect(maxOffered(el)).toBe("1000");
  });

  it("offers the whole spendable total when this unit has no fee entry", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue(globalDef([unitFee({ unit_index: 1 })]));
    const el = await mount();

    expect(maxOffered(el)).toBe("1000");
  });

  it("leaves room for the fee instead of offering the whole balance", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue(globalDef([unitFee()]));
    const el = await mount();

    const offered = maxOffered(el);
    expect(offered).not.toBe("1000");
    expect(offered).toBe("990.099009");
  });

  it("the cap bounds the fee it subtracts", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue(globalDef([unitFee({ fee_cap: "5" })]));
    const el = await mount();

    expect(maxOffered(el)).toBe("995");
  });

  it("offers the whole spendable total to an agent exempt on this unit", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue(
      globalDef([unitFee({ exempt_agents: ["uhCAk_me"] })])
    );
    const el = await mount();

    expect(maxOffered(el)).toBe("1000");
  });

  it("charges an agent exempt on some other unit", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue(
      globalDef([unitFee({ exempt_agents: [OTHER] })])
    );
    const el = await mount();

    expect(maxOffered(el)).toBe("990.099009");
  });

  it("subtracts the fee from the credit limit too, not just the balance", async () => {
    connState.ledger = [{ balance: { "0": "0" }, fees_owed: {}, proposed_balance: { "0": "0" } }];
    connState.creditLimit = { "0": "1000" };
    getCurrentGlobalDefinitionMock.mockResolvedValue(globalDef([unitFee()]));
    const el = await mount();

    expect(maxOffered(el)).toBe("990.099009");
  });

  it("an outstanding proposal reduces what is offered before the fee is taken", async () => {
    connState.ledger = [
      { balance: { "0": "900" }, fees_owed: {}, proposed_balance: { "0": "-400" } },
    ];
    getCurrentGlobalDefinitionMock.mockResolvedValue(globalDef([unitFee()]));
    const el = await mount();

    expect(maxOffered(el)).toBe("594.059405");
  });

  it("offers only what the unit's own precision can express", async () => {
    connState.units = [
      {
        index: 0,
        unit_type: { MonetaryUnit: { precision: 2, is_external: false } },
        unit_symbol: "ZF",
        unit_name: "Fuel",
        unit_description: "",
        unit_color: "#000000",
      },
    ];
    getCurrentGlobalDefinitionMock.mockResolvedValue(globalDef([unitFee()]));
    const el = await mount();

    expect(maxOffered(el)).toBe("990.09");
  });

  it("offers nothing and says so when the fee configuration could not be read", async () => {
    getCurrentGlobalDefinitionMock.mockRejectedValue(new Error("conductor unavailable"));
    const el = await mount();

    expect(el.unitFees).toBeNull();
    el.fromAmount = "7";
    expect(maxOffered(el)).toBe("7");
    expect(el.toastMessage?.[0]).toBe("error");
  });

  it("a global definition with no readable fee entries is unknown, not free", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue({
      id: "uhCkk_gd",
      lane_def: { rave_agreements: {}, special_agents: {} },
      system_rave_agreements: { compute_credit_limit: "ccl" },
    });
    const el = await mount();

    expect(el.unitFees).toBeNull();
    expect(el.getMaxAmount(0)).toBeNull();
  });

  it("names the fee beside the balance, so a smaller maximum reads as the fee", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue(globalDef([unitFee()]));
    const el = await mount();
    el.selectedUnitIndex = 0;
    el.fromAmount = "100";
    await el.updateComplete;

    expect(amountHelperText(el)).toContain("Available: 900");
    expect(amountHelperText(el)).toContain("fee 1");
  });

  it("says nothing about a fee where nothing is charged", async () => {
    const el = await mount();
    el.selectedUnitIndex = 0;
    el.fromAmount = "100";
    await el.updateComplete;

    expect(amountHelperText(el)).toContain("Available: 900");
    expect(amountHelperText(el)).not.toContain("fee");
  });

  it("closing the modal drops the fee entries it loaded", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue(globalDef([unitFee()]));
    const el = await mount();
    expect(el.unitFees).toHaveLength(1);

    el._handleDialogClose();

    expect(el.unitFees).toBeNull();
  });
});

const BRIDGING_AGREEMENT = {
  laneId: "global",
  laneName: "Global",
  agreementId: "uhCkk_bridge",
  agreementTitle: "Bridge",
  bridgingAgentPubkey: "uhCAk_bridge",
  uiProperties: { transfer_out: { contract_address: "0xdeposit", ct_role_id: "bridger" } },
  laneDefinitionHash: null,
};

/** Every field the Transfer button and `validateForm` both insist on. */
async function readyToTransfer(el: any) {
  el.selectedUnitIndex = 0;
  el.availableAgreements = [BRIDGING_AGREEMENT];
  el.selectedAgreementIndex = 0;
  el.fromAmount = "10";
  el.withdrawToAddress = OTHER;
  el.withdrawToAddressSaved = true;
  el.isLoadingAgreement = false;
  await el.updateComplete;
}

function transferButton(el: any): HTMLElement {
  return el.shadowRoot.querySelector('[slot="footer"] sl-button[variant="primary"]');
}

describe("transfer-out double submit", () => {
  /**
   * `?loading` on an `sl-button` shows a spinner and sets `cursor: wait`. It does not
   * disable, and Shoelace's own click handler has no re-entry guard, so the only thing
   * standing between a double click and two parked spends is the handler itself.
   */
  it("parks one spend when the button is clicked twice during the call", async () => {
    const el = await mount();
    await readyToTransfer(el);
    const call = inFlight<string>();
    vi.mocked(transactionService.createParkedSpend).mockReturnValue(call.promise as any);

    const first = el.handleTransfer();
    const second = el.handleTransfer();
    call.settle("uhCkk_spend");
    await Promise.all([first, second]);

    expect(transactionService.createParkedSpend).toHaveBeenCalledTimes(1);
  });

  /**
   * The other half of the guard, and the half a mutation can delete in silence: a guard
   * that is never handed back leaves Transfer dead for the life of the component.
   */
  it("hands the button back when the transfer fails, so it can be tried again", async () => {
    const el = await mount();
    await readyToTransfer(el);
    vi.mocked(transactionService.createParkedSpend).mockRejectedValue(new Error("refused"));

    await el.handleTransfer();

    expect(el.isLoading).toBe(false);
    expect(el.toastMessage[0]).toBe("error");

    await el.handleTransfer();

    expect(transactionService.createParkedSpend).toHaveBeenCalledTimes(2);
  });

  it("hands the button back when the transfer succeeds", async () => {
    const el = await mount();
    await readyToTransfer(el);
    vi.mocked(transactionService.createParkedSpend).mockResolvedValue("uhCkk_spend" as any);

    await el.handleTransfer();

    expect(el.isLoading).toBe(false);
  });

  it("disables the Transfer button for as long as the transfer runs", async () => {
    const el = await mount();
    await readyToTransfer(el);
    expect(transferButton(el).hasAttribute("disabled")).toBe(false);

    el.isLoading = true;
    await el.updateComplete;

    expect(transferButton(el).hasAttribute("disabled")).toBe(true);
  });
});

describe("transfer-out watching what it parked", () => {
  it("adds a withdrawal that went through on the first try to the watch list", async () => {
    const el = await mount();
    await readyToTransfer(el);
    vi.mocked(transactionService.createParkedSpend).mockResolvedValue("uhCkk_spend" as any);

    await el.handleTransfer();

    expect(watchedTransactionsDB.watchItem).toHaveBeenCalledWith("uhCkk_spend", "Bridging");
  });

  /** `transactions-view` clears the transfer-in request id on `close-dialog` and deletes the
   * request on `parked-spend-created`, so the other order leaves the request row behind. */
  it("says the spend was parked before it says the dialog closed", async () => {
    const el = await mount();
    await readyToTransfer(el);
    vi.mocked(transactionService.createParkedSpend).mockResolvedValue("uhCkk_spend" as any);
    const order: string[] = [];
    el.addEventListener("parked-spend-created", () => order.push("created"));
    el.addEventListener("close-dialog", () => order.push("closed"));

    await el.handleTransfer();

    expect(order).toEqual(["created", "closed"]);
  });

  /** The spend is already parked by the time the watch write runs, so a full IndexedDB must
   * not turn a withdrawal that left into an error the user would answer by sending again. */
  it("still reports a withdrawal that went through when the watch-list write rejects", async () => {
    const el = await mount();
    await readyToTransfer(el);
    vi.mocked(watchedTransactionsDB.watchItem).mockRejectedValue(new Error("QuotaExceededError"));
    vi.mocked(transactionService.createParkedSpend).mockResolvedValue("uhCkk_spend" as any);
    let created = false;
    el.addEventListener("parked-spend-created", () => {
      created = true;
    });

    await el.handleTransfer();

    expect(created).toBe(true);
    expect(el.toastMessage).toBeNull();
  });
});

/**
 * A create call can time out after the write landed, so the modal rechecks history. It is
 * telling somebody whether their funds left the network, and the only thing separating this
 * withdrawal from every earlier one is what the recheck matches on.
 */
describe("transfer-out verifying a timed-out transfer", () => {
  const TIMED_OUT = new Error("Request timed out");

  /** A history row shaped as `get_history` returns a parked spend. */
  function historyParkedSpend(overrides: Record<string, unknown> = {}) {
    return {
      id: "uhCkk_spend",
      tx_type: "ParkedSpend",
      counterparty: ["uhCAk_me"],
      creator: "uhCAk_me",
      amount: { "0": "10" },
      timestamp: Date.now() * 1000 + 60_000_000,
      details: { ParkedSpend: parkedSpendDetails() },
      ...overrides,
    };
  }

  function parkedSpendDetails(overrides: Record<string, unknown> = {}) {
    return {
      ea_id: "uhCkk_bridge",
      ct_role_id: "bridger",
      executor: "uhCAk_bridge",
      attached_payload: {
        withdraw_contract_address: "0xdeposit",
        withdraw_to_address: OTHER,
      },
      ...overrides,
    };
  }

  /**
   * Drives the timeout path past both of its waits without spending 35 seconds, and reports
   * whether the modal claimed the spend was parked.
   *
   * The toast cannot answer that: `sl-alert` carries `duration="5000"` and nulls
   * `toastMessage` when it hides, so running the timers clears it either way. The event is
   * what the rest of the app acts on.
   */
  async function verifiedThroughTimeout(el: any): Promise<boolean> {
    let created = false;
    el.addEventListener("parked-spend-created", () => {
      created = true;
    });
    vi.useFakeTimers();
    try {
      const done = el.handleTransfer();
      await vi.runAllTimersAsync();
      await done;
    } finally {
      vi.useRealTimers();
    }
    return created;
  }

  /**
   * Rejects only once fake time has moved, the way a conductor timeout does. An attempt
   * captured in the catch block instead of before the write would start after the row it
   * is looking for, which an instantly rejecting mock cannot show.
   */
  function createTimesOutAfter(ms: number) {
    vi.mocked(transactionService.createParkedSpend).mockImplementation(
      () => new Promise((_, reject) => setTimeout(() => reject(TIMED_OUT), ms)) as any
    );
  }

  async function timeOutWithHistory(el: any, items: unknown[]) {
    createTimesOutAfter(65_000);
    vi.mocked(transactionService.getHistorySafe).mockResolvedValue({ items } as any);
    return verifiedThroughTimeout(el);
  }

  it("reports the spend as parked when the withdrawal it attempted is in history", async () => {
    const el = await mount();
    await readyToTransfer(el);

    expect(await timeOutWithHistory(el, [historyParkedSpend()])).toBe(true);
  });

  /** The defect: any earlier withdrawal used to answer this search. */
  it("stays unverified when history holds only an earlier withdrawal", async () => {
    const el = await mount();
    await readyToTransfer(el);
    const earlier = historyParkedSpend({
      id: "uhCkk_earlier",
      timestamp: Date.now() * 1000 - 60_000_000,
    });

    expect(await timeOutWithHistory(el, [earlier])).toBe(false);
  });

  /** The destination is what a withdrawal is really identified by, and the field a wiring
   * mistake would swap for the contract address. */
  it("stays unverified when the withdrawal in history went somewhere else", async () => {
    const el = await mount();
    await readyToTransfer(el);
    const elsewhere = historyParkedSpend({
      details: {
        ParkedSpend: parkedSpendDetails({
          attached_payload: {
            withdraw_contract_address: "0xdeposit",
            withdraw_to_address: "uhCAk_somebody_else",
          },
        }),
      },
    });

    expect(await timeOutWithHistory(el, [elsewhere])).toBe(false);
  });

  it("stays unverified when history holds a withdrawal of a different amount", async () => {
    const el = await mount();
    await readyToTransfer(el);

    expect(await timeOutWithHistory(el, [historyParkedSpend({ amount: { "0": "25" } })])).toBe(
      false
    );
  });

  it("stays unverified when the withdrawal was parked on another agreement", async () => {
    const el = await mount();
    await readyToTransfer(el);
    const otherNetwork = historyParkedSpend({
      details: { ParkedSpend: parkedSpendDetails({ ea_id: "uhCkk_other_bridge" }) },
    });

    expect(await timeOutWithHistory(el, [otherNetwork])).toBe(false);
  });

  it("reports the spend as parked when it only shows up on the second look", async () => {
    const el = await mount();
    await readyToTransfer(el);
    createTimesOutAfter(65_000);
    vi.mocked(transactionService.getHistorySafe)
      .mockResolvedValueOnce({ items: [] } as any)
      .mockResolvedValueOnce({ items: [historyParkedSpend()] } as any);

    const verified = await verifiedThroughTimeout(el);

    expect(transactionService.getHistorySafe).toHaveBeenCalledTimes(2);
    expect(verified).toBe(true);
  });

  it("stays unverified when history never shows the withdrawal at all", async () => {
    const el = await mount();
    await readyToTransfer(el);

    expect(await timeOutWithHistory(el, [])).toBe(false);
  });

  /**
   * The app's own queue raises this wording (`connection-service.ts`, "Zome call stalled in
   * queue") for a call it abandoned before sending. This path asks the narrower
   * `mayHaveCommitted`, so the stall lands on the ordinary error and the user reads what
   * actually happened instead of waiting 35 seconds to be told nothing was found.
   */
  it("fails a stalled call outright rather than verifying a write nobody made", async () => {
    const el = await mount();
    await readyToTransfer(el);
    vi.mocked(transactionService.createParkedSpend).mockRejectedValue(
      new Error("Zome call stalled in queue: create_parked_spend")
    );

    await el.handleTransfer();

    expect(transactionService.getHistorySafe).not.toHaveBeenCalled();
    expect(watchedTransactionsDB.watchItem).not.toHaveBeenCalled();
    expect(el.toastMessage[0]).toBe("error");
    expect(el.toastMessage[1]).toBe(getCopy("request-not-sent"));
  });

  /** Both recovery paths write the same watch entry the first try does. */
  it("adds a withdrawal recovered on the first look to the watch list", async () => {
    const el = await mount();
    await readyToTransfer(el);

    expect(await timeOutWithHistory(el, [historyParkedSpend({ id: "uhCkk_recovered" })])).toBe(
      true
    );
    expect(watchedTransactionsDB.watchItem).toHaveBeenCalledWith("uhCkk_recovered", "Bridging");
  });

  it("adds a withdrawal recovered on the second look to the watch list", async () => {
    const el = await mount();
    await readyToTransfer(el);
    createTimesOutAfter(65_000);
    vi.mocked(transactionService.getHistorySafe)
      .mockResolvedValueOnce({ items: [] } as any)
      .mockResolvedValueOnce({ items: [historyParkedSpend({ id: "uhCkk_recheck" })] } as any);

    expect(await verifiedThroughTimeout(el)).toBe(true);
    expect(watchedTransactionsDB.watchItem).toHaveBeenCalledWith("uhCkk_recheck", "Bridging");
  });

  it("watches nothing when the withdrawal is never found", async () => {
    const el = await mount();
    await readyToTransfer(el);

    expect(await timeOutWithHistory(el, [])).toBe(false);
    expect(watchedTransactionsDB.watchItem).not.toHaveBeenCalled();
  });

  /**
   * The recheck runs long after the modal has moved on, and `resetForm` blanks the address.
   * The attempt has to be the snapshot taken before the write, not a re-read of the form.
   */
  it("verifies against what was submitted even after the form is cleared", async () => {
    const el = await mount();
    await readyToTransfer(el);
    const row = historyParkedSpend();
    createTimesOutAfter(65_000);
    vi.mocked(transactionService.getHistorySafe).mockImplementation(async () => {
      el.withdrawToAddress = "uhCAk_somewhere_else";
      el.fromAmount = "999";
      return { items: [row] } as any;
    });

    expect(await verifiedThroughTimeout(el)).toBe(true);
  });
});

describe("transfer-out closing", () => {
  /**
   * `isSelectOpen` is only ever cleared by `sl-hide`, which a select that unmounts or is
   * replaced while open never fires. Left set it used to swallow every close request,
   * including the X, with no way out of the dialog at all.
   */
  it("clears a select flag that no open select stands behind", async () => {
    const el = await mount();
    el.isSelectOpen = true;

    el.requestUpdate();
    await el.updateComplete;

    expect(el.isSelectOpen).toBe(false);
  });

  /**
   * The real shape of a stuck flag, which the case above reaches only after the healing
   * render has already happened: `willUpdate` runs BEFORE the DOM is written, so the one
   * render that removes an open select still sees it and keeps the flag. Escape has to
   * work on that render, not the one after, which is why the policy reads the DOM rather
   * than trusting the flag.
   */
  it("closes on Escape on the very render that takes an open select away", async () => {
    const el = await mount();
    await readyToTransfer(el);
    // The network select is the one behind a branch, so clearing the agreements is what
    // takes it away mid-render without an `sl-hide` ever firing.
    el.shadowRoot.querySelector("#agreement-select").setAttribute("open", "");
    el.isSelectOpen = true;
    el.requestUpdate();
    await el.updateComplete;
    expect(requestClose(el, "keyboard").defaultPrevented).toBe(true);

    el.availableAgreements = [];
    await el.updateComplete;

    expect(el.shadowRoot.querySelector("sl-select[open]")).toBeNull();
    expect(requestClose(el, "keyboard").defaultPrevented).toBe(false);
  });

  it("closes on the X even while the select flag is set", async () => {
    const el = await mount();
    el.isSelectOpen = true;

    expect(requestClose(el, "close-button").defaultPrevented).toBe(false);
  });

  it("keeps the flag while a select really is open, so Escape closes the select", async () => {
    const el = await mount();
    await readyToTransfer(el);
    el.shadowRoot.querySelector("#unit-select").setAttribute("open", "");
    el.isSelectOpen = true;

    el.requestUpdate();
    await el.updateComplete;

    expect(el.isSelectOpen).toBe(true);
    expect(requestClose(el, "keyboard").defaultPrevented).toBe(true);
  });

  it("closes on Escape once no select is open", async () => {
    const el = await mount();
    await readyToTransfer(el);

    expect(requestClose(el, "keyboard").defaultPrevented).toBe(false);
  });

  it("refuses a close nobody asked for", async () => {
    const el = await mount();

    expect(requestClose(el, "programmatic").defaultPrevented).toBe(true);
  });
});

describe("transfer-out with nobody on the chosen network", () => {
  const ETHEREUM_AGREEMENT = {
    ...BRIDGING_AGREEMENT,
    uiProperties: {
      transfer_out: { ...BRIDGING_AGREEMENT.uiProperties.transfer_out, network_name: "Ethereum" },
    },
  };
  const VAULT = "0x" + "ab".repeat(20);

  /** Opens the address step on Ethereum, once its picker has read the contacts. */
  async function openAddressStep(el: any): Promise<any> {
    el.selectedUnitIndex = 0;
    el.availableAgreements = [ETHEREUM_AGREEMENT];
    el.selectedAgreementIndex = 0;
    el.isLoadingAgreement = false;
    await el.updateComplete;
    const picker = el.shadowRoot.querySelector("select-contact#withdraw-address");
    for (let i = 0; i < 2; i++) {
      await new Promise(resolve => setTimeout(resolve, 0));
      await picker.updateComplete;
    }
    return picker;
  }

  /** Every Add Contact button the modal shows, its own and its picker's. */
  function addContactButtons(el: any, picker: any): HTMLElement[] {
    return [el.shadowRoot, picker.shadowRoot]
      .flatMap(root => Array.from(root.querySelectorAll("sl-button")) as HTMLElement[])
      .filter(button => button.textContent?.trim() === getCopy("add-contact"));
  }

  afterEach(() => {
    vi.mocked(contactsDB.readContacts).mockResolvedValue({ valueNetwork: undefined, contacts: [] });
  });

  it("offers one Add Contact, which opens the contact form on that network", async () => {
    const el = await mount();
    const picker = await openAddressStep(el);
    expect(picker._heldScope.resolved).toBe(true);
    expect(picker.shadowRoot.textContent).toContain(getCopy("no-contacts-registered-prefix"));
    const buttons = addContactButtons(el, picker);
    expect(buttons).toHaveLength(1);

    const opened: CustomEvent[] = [];
    el.addEventListener("open-contacts-modal", (e: Event) => opened.push(e as CustomEvent));
    buttons[0]!.click();

    expect(opened.map(e => e.detail)).toEqual([{ chain: "Ethereum", pubkey: null }]);
  });

  it("offers no Add Contact once the network has a contact", async () => {
    vi.mocked(contactsDB.readContacts).mockResolvedValue({
      valueNetwork: undefined,
      contacts: [{ pubkey: VAULT, name: "Vault", avatarType: "discs", chain: "Ethereum" }],
    });
    const el = await mount();
    const picker = await openAddressStep(el);
    expect(picker._heldScope.resolved).toBe(true);
    expect(picker.shadowRoot.querySelector(`sl-menu-item[value="${VAULT}"]`)).not.toBeNull();

    expect(picker.shadowRoot.textContent).not.toContain(getCopy("no-contacts-registered-prefix"));
    expect(addContactButtons(el, picker)).toHaveLength(0);
  });
});
