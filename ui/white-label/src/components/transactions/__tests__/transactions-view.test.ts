import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { render } from "lit";

/**
 * The Bridges control (Transfer In / Transfer Out) is chain-mutating, so it
 * must obey the post-migration browse-only lock EXACTLY like the Pay/Request/
 * Trade transaction actions: the dropdown trigger stays openable (never
 * greyed-out disabled), and every transfer opener bails through `guardAction()`,
 * which toasts the read-only notice. The app-element `@open-transfer-*` events
 * and a link's `openLink` go through the same guard.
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
import { agentSettingsDB } from "../../../services/db/agent-settings-db";
import { deepLinkService } from "../../../services/deep-link-service";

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

  function header(swap: unknown, exit: unknown = null) {
    const el = document.createElement("transactions-view") as any;
    el._reserveSwap = { swap, exit };
    Object.defineProperty(el, "unytStore", {
      get: () => ({ globalUnits: { get: () => ({ status: "completed", value: UNITS }) } }),
    });
    const container = document.createElement("div");
    render(el.renderHeaderActions(), container);
    return { el, container };
  }

  function swapButton(swap: unknown): Element | null {
    return header(swap).container.querySelector(".swap-btn");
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

  describe("the swap back", () => {
    const SWAP = {
      reserver: "uhCAk_reserver",
      units: { debit_unit_index: "1", credit_unit_index: "0" },
    };
    const swapOut = (container: HTMLElement) =>
      container.querySelector<HTMLElement>('[data-testid="unyt-swap-out"]');

    it("is offered only with an allowance, up to that allowance", () => {
      expect(swapOut(header(SWAP).container)).toBeNull();

      const { container } = header(SWAP, { allowance: "30.5", reserve: "500" });

      expect(swapOut(container)!.textContent!.replace(/\s+/g, " ").trim()).toBe(
        "Swap HF to HOT Up to 30.5 HF"
      );
    });

    it.each([
      ["unyt-swap-in", "in"],
      ["unyt-swap-out", "out"],
    ])("opens the form from %s in that direction", (testid, direction) => {
      guardActionMock.mockReturnValue(false);
      const { el, container } = header(SWAP, { allowance: "30.5", reserve: "500" });

      container
        .querySelector<HTMLElement>(`[data-testid="${testid}"]`)!
        .dispatchEvent(new MouseEvent("click"));

      expect(el._swapDirection).toBe(direction);
      expect(el._showSwapModal).toBe(true);
    });

    it("reads the allowance again once a swap is sent", async () => {
      const el = document.createElement("transactions-view") as any;
      const readExitAgain = vi.fn();
      el._reserveSwap = { readExitAgain };
      Object.defineProperty(el, "unytStore", { get: () => ({ refreshAfterAction: vi.fn() }) });

      await el._handleTransactionCreated(
        new CustomEvent("transaction-created", { detail: { modal: "swap" } })
      );

      expect(readExitAgain).toHaveBeenCalledOnce();
    });
  });
});

describe("transactions-view as the host of a link's form", () => {
  const PAY = { to: "uhCAk_payee", rows: [] };
  const TRADE = { give: [], get: [] };
  const AGREEMENT = { agreement: {}, role: {}, rows: [], inputs: new Map() };
  const LINKED = { id: "uhCkk_linked" };
  const LINK_STATE = [
    "_transferCreditsMode",
    "_payRequestPrefill",
    "_showTransferCredits",
    "_tradePrefill",
    "_showProposeTransfer",
    "_agreementPrefill",
    "_showActOnAgreement",
    "_currentInteraction",
    "_showTransactionDialog",
    "_linkTransaction",
  ];
  const linkState = (el: any) => Object.fromEntries(LINK_STATE.map(name => [name, el[name]]));

  beforeEach(() => {
    guardActionMock.mockReset().mockReturnValue(false);
  });

  it.each([
    "_showTransferCredits",
    "_showProposeTransfer",
    "_showActOnAgreement",
    "_showAgreementActions",
    "_showSwapModal",
    "_showTransferOutModal",
    "_showTransferInModal",
    "_showStructuredDialog",
    "_showRideshareModal",
  ])("changes nothing while %s holds a form open", open => {
    const el = document.createElement("transactions-view") as any;
    el[open] = true;
    el._transferCreditsMode = "request";
    const before = linkState(el);

    for (const link of [
      { form: "pay", prefill: PAY },
      { form: "trade", prefill: TRADE },
      { form: "agreement", prefill: AGREEMENT },
      { form: "view", transaction: LINKED },
    ]) {
      expect(el.formOpen()).toBe(true);
      expect(el.openLink(link)).toBe("form-open");
      expect(linkState(el)).toEqual(before);
    }
  });

  it.each(["pay", "request"])("opens %s with its mode and prefill", form => {
    const el = document.createElement("transactions-view") as any;

    expect(el.formOpen()).toBe(false);
    expect(el.openLink({ form, prefill: PAY })).toBe("opened");
    expect(el._transferCreditsMode).toBe(form);
    expect(el._payRequestPrefill).toBe(PAY);
    expect(el._showTransferCredits).toBe(true);
    expect(el.formOpen()).toBe(true);
  });

  it("opens a trade with no current interaction, so it proposes anew", () => {
    const el = document.createElement("transactions-view") as any;
    el._currentInteraction = { id: "uhCkk_shown" };
    el._showTransactionDialog = true;

    expect(el.openLink({ form: "trade", prefill: TRADE })).toBe("opened");
    expect(el._currentInteraction).toBeNull();
    expect(el._showTransactionDialog).toBe(false);
    expect(el._tradePrefill).toBe(TRADE);
    expect(el._showProposeTransfer).toBe(true);
  });

  it("opens the agreement form with its prefill", () => {
    const el = document.createElement("transactions-view") as any;

    expect(el.openLink({ form: "agreement", prefill: AGREEMENT })).toBe("opened");
    expect(el._agreementPrefill).toBe(AGREEMENT);
    expect(el._showActOnAgreement).toBe(true);
  });

  it("shows a linked transaction as one a link opened", () => {
    const el = document.createElement("transactions-view") as any;

    expect(el.openLink({ form: "view", transaction: LINKED })).toBe("opened");
    expect(el._currentInteraction).toBe(LINKED);
    expect(el._linkTransaction).toBe(LINKED);
    expect(el._showTransactionDialog).toBe(true);
    expect(el.formOpen()).toBe(false);
  });

  it("lets migration mode stop a form, and still shows a transaction", () => {
    const el = document.createElement("transactions-view") as any;
    guardActionMock.mockReturnValue(true);

    expect(el.openLink({ form: "pay", prefill: PAY })).toBe("refused");
    expect(el._showTransferCredits).toBe(false);
    expect(el._payRequestPrefill).toBeNull();

    expect(el.openLink({ form: "view", transaction: LINKED })).toBe("opened");
    expect(el._showTransactionDialog).toBe(true);
  });

  it("shows a link only while the form or the transaction it opened shows", () => {
    const el = document.createElement("transactions-view") as any;
    el.openLink({ form: "pay", prefill: PAY });
    expect(el.showsLink()).toBe(true);
    el._handleDialogClose();
    el._showTransferCredits = true;
    expect(el.showsLink()).toBe(false);

    el._showTransferCredits = false;
    el.openLink({ form: "view", transaction: LINKED });
    expect(el.showsLink()).toBe(true);
    el._currentInteraction = { id: "uhCkk_other" };
    expect(el.showsLink()).toBe(false);
  });

  it("drops each prefill when its form closes, so the next open starts empty", () => {
    const el = document.createElement("transactions-view") as any;
    el.openLink({ form: "pay", prefill: PAY });
    el._handleDialogClose();
    el.openLink({ form: "trade", prefill: TRADE });
    el._handleDialogClose();
    el.openLink({ form: "agreement", prefill: AGREEMENT });
    el._handleDialogClose();

    expect(el._payRequestPrefill).toBeNull();
    expect(el._tradePrefill).toBeNull();
    expect(el._agreementPrefill).toBeNull();
    expect(el.formOpen()).toBe(false);
  });

  it("is the host before its settings load, so a view gone by then is never the host", () => {
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    vi.spyOn(agentSettingsDB, "getSettings").mockReturnValue(new Promise(() => {}));
    const attach = vi.spyOn(deepLinkService, "attach");
    const detach = vi.spyOn(deepLinkService, "detach");
    const el = document.createElement("transactions-view") as any;

    el.connectedCallback();
    el.disconnectedCallback();

    expect(attach).toHaveBeenCalledWith(el);
    expect(detach).toHaveBeenCalledWith(el);
    expect(attach.mock.invocationCallOrder[0]).toBeLessThan(detach.mock.invocationCallOrder[0]!);
  });
});
