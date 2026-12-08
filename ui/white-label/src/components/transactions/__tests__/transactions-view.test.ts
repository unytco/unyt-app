import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "lit";

/**
 * The Bridges control (Transfer In / Transfer Out) is chain-mutating, so it
 * must obey the post-migration browse-only lock EXACTLY like the Pay/Request/
 * Trade transaction actions: the dropdown trigger stays openable (never
 * greyed-out disabled), and every transfer opener bails through `guardAction()`
 * (which toasts the read-only notice) — the same enforcement the app-element
 * `@open-transfer-*` events and the deep-link `unyt-open-transfer` opener flow
 * through. These tests drive the lock via the mocked service.
 */

const { guardActionMock, lockedRef } = vi.hoisted(() => ({
  guardActionMock: vi.fn(() => false),
  lockedRef: { value: false },
}));

vi.mock("../../../services/migration-mode-service", () => ({
  migrationModeService: {
    guardAction: guardActionMock,
    state: {
      get: () => ({ locked: lockedRef.value, allClosed: false, closedAppIds: [] }),
    },
  },
}));

import "../transactions-view";

function bridgeTriggers(container: HTMLElement): Element[] {
  return Array.from(container.querySelectorAll(".bridges-dropdown sl-button[slot='trigger']"));
}

function transactionTriggers(container: HTMLElement): Element[] {
  return Array.from(container.querySelectorAll(".transaction-dropdown sl-button[slot='trigger']"));
}

/** Renders just the header-actions template (where the Bridges triggers live)
 * so the disabled binding can be asserted without mounting the whole
 * store-dependent view. */
function renderHeader(): HTMLElement {
  const el = document.createElement("transactions-view") as any;
  const container = document.createElement("div");
  render(el.renderHeaderActions(), container);
  return container;
}

describe("transactions-view — Bridges honors the migration browse-only lock", () => {
  beforeEach(() => {
    guardActionMock.mockReset().mockReturnValue(false);
    lockedRef.value = false;
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("guards Transfer Out — locked blocks the modal, unlocked opens it", () => {
    const el = document.createElement("transactions-view") as any;

    guardActionMock.mockReturnValue(true);
    el._handleTransferOut();
    expect(guardActionMock).toHaveBeenCalledTimes(1);
    expect(el._showTransferOutModal).toBe(false);

    guardActionMock.mockReturnValue(false);
    el._handleTransferOut();
    expect(el._showTransferOutModal).toBe(true);
  });

  it("guards Transfer In — locked blocks the modal, unlocked opens it", () => {
    const el = document.createElement("transactions-view") as any;

    guardActionMock.mockReturnValue(true);
    el._handleTransferIn();
    expect(guardActionMock).toHaveBeenCalledTimes(1);
    expect(el._showTransferInModal).toBe(false);

    guardActionMock.mockReturnValue(false);
    el._handleTransferIn();
    expect(el._showTransferInModal).toBe(true);
  });

  // The user's requirement: Bridges must behave EXACTLY like the Transactions
  // option — an openable trigger with guarded/toasted actions, never a
  // greyed-out disabled trigger ("we can't have two different experiences").
  // Pin that both dropdowns' triggers stay openable even while locked.
  it("keeps Bridges triggers openable while locked, identical to Transactions (no disabled)", () => {
    lockedRef.value = true;
    const header = renderHeader();
    const bridges = bridgeTriggers(header);
    const transactions = transactionTriggers(header);
    expect(bridges).toHaveLength(2);
    expect(transactions).toHaveLength(2);
    for (const btn of [...bridges, ...transactions]) {
      expect(btn.hasAttribute("disabled")).toBe(false);
    }
  });

  // The transfer-in-request row button and the transaction-view modal's
  // transfer-out both route through _transferOutForRequest; guarding it there
  // blocks every one of those secondary openers under the browse-only lock.
  it("guards transfer-out-from-request — locked blocks, unlocked prefills + opens", () => {
    const el = document.createElement("transactions-view") as any;
    const wr = {
      id: "wr-1",
      amount: { "1": "50" },
      lane_id: "global",
      mirroring_agent_address: "uhCAk_peer",
      contract_address: "0xcontract",
    };

    guardActionMock.mockReturnValue(true);
    el._transferOutForRequest(wr);
    expect(guardActionMock).toHaveBeenCalledTimes(1);
    expect(el._showTransferOutModal).toBe(false);

    guardActionMock.mockReturnValue(false);
    el._transferOutForRequest(wr);
    expect(el._showTransferOutModal).toBe(true);
    expect(el._currentTransferInRequestId).toBe("wr-1");
    expect(el._prepopulatedTransferOutData).toMatchObject({
      laneId: "global",
      amount: "50",
      withdrawToAddress: "uhCAk_peer",
      withdrawContractAddress: "0xcontract",
      unitIndex: 1,
    });
  });

  it("guards transfer-out-from-withdrawal — locked blocks, unlocked prefills + opens", () => {
    const el = document.createElement("transactions-view") as any;
    const wrData = {
      lane_id: "global",
      amount: { "1": "75" },
      requestor_address: "uhCAk_req",
      contract_address: "0xctr",
    };

    guardActionMock.mockReturnValue(true);
    el._transferOutForWithdrawal(wrData);
    expect(guardActionMock).toHaveBeenCalledTimes(1);
    expect(el._showTransferOutModal).toBe(false);

    guardActionMock.mockReturnValue(false);
    el._transferOutForWithdrawal(wrData);
    expect(el._showTransferOutModal).toBe(true);
    expect(el._prepopulatedTransferOutData).toMatchObject({
      laneId: "global",
      amount: "75",
      withdrawToAddress: "uhCAk_req",
      withdrawContractAddress: "0xctr",
    });
    // The withdrawal path must NOT set _currentTransferInRequestId (only the
    // transfer-in-request path does) — a spurious id would delete the wrong
    // transfer-in request. toMatchObject above wouldn't catch this.
    expect(el._currentTransferInRequestId).toBeNull();
  });

  // F3: the spread `...(unitIndex !== undefined && { unitIndex })` must add
  // NOTHING when there is no unit key (equivalent to the pre-extraction
  // `if (unitIndex !== undefined)` guard) — the undefined branch.
  it("_transferOutForRequest with empty amount omits unitIndex (spread undefined branch)", () => {
    const el = document.createElement("transactions-view") as any;
    el._transferOutForRequest({
      id: "wr-empty",
      amount: {},
      lane_id: "global",
      mirroring_agent_address: "uhCAk_peer",
      contract_address: "0xcontract",
    });
    expect(el._showTransferOutModal).toBe(true);
    expect(el._prepopulatedTransferOutData).not.toHaveProperty("unitIndex");
    expect(el._prepopulatedTransferOutData.amount).toBe("0");
  });

  // F1: the deep-link opener (`unyt-open-transfer`) of transfer-credits must
  // guard at the opener, not rely only on an upstream deep-link-service guard.
  it("guards the deep-link transfer opener — locked blocks transfer-credits, unlocked opens", () => {
    const el = document.createElement("transactions-view") as any;
    const openEvent = () => new CustomEvent("unyt-open-transfer", { detail: { mode: "pay" } });

    guardActionMock.mockReturnValue(true);
    el._handleOpenTransfer(openEvent());
    expect(el._showTransferCredits).toBe(false);

    guardActionMock.mockReturnValue(false);
    el._handleOpenTransfer(openEvent());
    expect(el._showTransferCredits).toBe(true);
    expect(el._transferCreditsMode).toBe("pay");
  });

  // F3 (render-site arg): the `@withdrawal-transfer-out` binding must hand the
  // guarded opener `e.detail._withdrawalRequestData`, not `e.detail` — a wrong
  // arg would prefill the transfer-out from the wrong shape. We invoke the
  // extracted render-site handler with the real CustomEvent. (A true DOM
  // dispatch would need a full mount, which isn't possible in this vitest tree:
  // two Lit copies are loaded, so the view's full render trips lit-html's
  // cross-version directive check — the header-only renders above dodge it.)
  it("_onWithdrawalTransferOut hands the opener e.detail._withdrawalRequestData", () => {
    const el = document.createElement("transactions-view") as any;
    const spy = vi.spyOn(el, "_transferOutForWithdrawal");
    const wrData = {
      lane_id: "global",
      amount: { "1": "9" },
      requestor_address: "uhCAk_x",
      contract_address: "0xz",
    };
    el._onWithdrawalTransferOut(
      new CustomEvent("withdrawal-transfer-out", { detail: { _withdrawalRequestData: wrData } })
    );
    expect(spy).toHaveBeenCalledWith(wrData);
    expect(el._showTransactionDialog).toBe(false);
  });
});

describe("transactions-view: the swap is offered only where it resolves to units the network has", () => {
  const UNITS = [
    { index: 0, unit_symbol: "HF" },
    { index: 1, unit_symbol: "HOT" },
  ];

  function swapButton(swap: unknown): Element | null {
    const el = document.createElement("transactions-view") as any;
    el._reserveSwap = { swap };
    Object.defineProperty(el, "unytStore", {
      get: () => ({ globalUnits: { get: () => ({ status: "completed", value: UNITS }) } }),
    });
    const container = document.createElement("div");
    render(el.renderHeaderActions(), container);
    return container.querySelector(".swap-btn");
  }

  it("hides the swap when the network's swap does not resolve", () => {
    expect(swapButton(null)).toBeNull();
  });

  it("hides the swap when the network has no unit of the pair", () => {
    const units = { debit_unit_index: "7", credit_unit_index: "0" };

    expect(swapButton({ reserver: "uhCAk_reserver", units })).toBeNull();
  });

  it("offers the swap between the units the reserver's adjustment reserves", () => {
    const units = { debit_unit_index: "0", credit_unit_index: "1" };

    expect(swapButton({ reserver: "uhCAk_reserver", units })?.textContent).toContain(
      "Swap HF to HOT"
    );
  });
});
