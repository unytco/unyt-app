import {
  activeScenario,
  assertMockBuild,
  deepCallMethod,
  deepDispatchUnder,
  deepExistsCssInHost,
  deepGetProp,
  deepHasText,
  deepIconResolved,
  deepScrollIntoView,
  deepSetProp,
  deepTextsInHost,
  navigateTo,
  setUiMode,
  snap,
  waitForTag,
  waitForTestid,
  waitForText,
} from "./helpers";

/**
 * The fee surfaces, on a network that actually charges: the `fees` scenario pre-seeds a
 * global definition charging 1% on the base unit, a ledger owing uncollected fees, and a
 * payment of this agent's that was charged. Selected at LAUNCH via UNYT_MOCK_SCENARIO, so
 * the app boots straight into it and never runs the onboarding wizard. That wizard writes
 * an empty `unit_fees`, which is a network that charges nothing, so no amount of driving
 * reaches a fee estimate or an unpaid balance from there.
 *
 * Every assertion is scoped to the surface it names: the same amount renders in the history
 * row, the balances card and the detail modal at once, so a document-wide text search would
 * pass on the wrong one.
 *
 * Run it with UNYT_UI_TEST_SHOTS set to capture a review gallery:
 *   make tauri-test-quickstart QUICKSTART_SCENARIOS=fees
 */
describe("Fee-bearing network (fees scenario)", () => {
  before(async function () {
    await assertMockBuild();
    if ((await activeScenario()) !== "fees") this.skip();
    // No bootToAppShell: the scenario auto-entered a populated network.
    await waitForTestid("unyt-app-shell", 60_000);
    await navigateTo("transactions");
    await waitForTag("transactions-view");
  });

  it("states what each transaction was charged, and what is still owed", async () => {
    await browser.waitUntil(
      async () =>
        (((await deepGetProp("history-table-v2", "allTransactions")) as unknown[]) ?? []).length >
        1,
      {
        timeout: 30_000,
        interval: 500,
        timeoutMsg: "the seeded transactions never loaded into the history table",
      }
    );
    // 1% of this agent's own 40 ZF payment, then the counterparty's seeded 10 ZF one.
    // Read off the cells, so an amount rendered elsewhere on screen cannot stand in.
    expect(await deepTextsInHost("history-table-v2", "td.c_fee")).toEqual(["0.4 ZF", "0.1 ZF"]);

    // What is owed is already deducted and not spendable, so it is diagnostic: the
    // balances card states it in the advanced view only.
    expect(await deepHasText("Unpaid Fees")).toBe(false);
    await setUiMode("Advanced");
    await waitForText("Unpaid Fees", 20_000);
    expect(await deepTextsInHost("agent-dropdown", ".unpaid-fees-value")).toEqual(["0.4 ZF"]);

    // Recent History sits at the foot of the view; bring its rows into frame so the
    // shot carries the whole column rather than its header and a clipped row.
    await deepScrollIntoView("history-table-v2");
    await browser.pause(500);
    await snap("fees-view-charged-and-owed");
  });

  it("states the charge beside the amount in the spender's box on the detail view", async () => {
    // A party box is drawn only for a party the viewer is, and the fee only inside a
    // spender's, so the transaction has to be one this agent sent: a negative base-unit
    // amount is a debit of theirs.
    const history = ((await deepGetProp("history-table-v2", "allTransactions")) ?? []) as Array<{
      amount?: Record<string, string>;
    }>;
    const sent = history.find(tx => String(tx.amount?.["0"] ?? "").startsWith("-"));
    expect(sent).toBeDefined();

    expect(await deepSetProp("transactions-view", "_currentInteraction", sent)).toBe(true);
    expect(await deepSetProp("transactions-view", "_showTransactionDialog", true)).toBe(true);

    await waitForText("Fee charged", 20_000);
    expect(await deepTextsInHost("transaction-view", ".spender-box .tx-amount-fee")).toEqual([
      "Fee charged: 0.4 ZF",
    ]);
    await browser.pause(400);
    await snap("fees-detail-charged");
    await deepCallMethod("transactions-view", "_handleDialogClose");
    await browser.pause(350);
  });

  it("estimates the fee on a debit before it is spent", async () => {
    const other = await browser.execute(() => (window as any).__UNYT_MOCK_AGENTS__?.other);
    expect(typeof other).toBe("string");

    // preload() is the deep-link path: it holds the values through the next open.
    await deepCallMethod("transfer-credits", "preload", {
      mode: "pay",
      to: other,
      note: "lunch",
      transfers: [{ amount: "25", unit: "ZF" }],
    });
    await deepSetProp("transactions-view", "_transferCreditsMode", "pay");
    expect(await deepSetProp("transactions-view", "_showTransferCredits", true)).toBe(true);
    await browser.waitUntil(async () => (await deepGetProp("transfer-credits", "isOpen")) === true, {
      timeout: 20_000,
      interval: 250,
      timeoutMsg: "<transfer-credits> never opened",
    });

    // 1% of 25 ZF. The asterisk marks it an estimate: the DNA prices what it commits.
    await waitForText("*est. fee 0.25 ZF", 20_000);
    await browser.pause(400); // sl-dialog open transition
    await snap("fees-pay-estimate");
    await deepCallMethod("transactions-view", "_handleDialogClose");
    await browser.pause(350);
  });

  it("warns when a trade puts the same unit on both sides", async () => {
    expect(await deepSetProp("transactions-view", "_showProposeTransfer", true)).toBe(true);
    await browser.waitUntil(async () => (await deepGetProp("propose-transfer", "isOpen")) === true, {
      timeout: 20_000,
      interval: 250,
      timeoutMsg: "<propose-transfer> never opened",
    });
    // Two units, so the modal renders its real bi-directional form rather than the "at
    // least 2 units are required" guard. Scoped to this modal: the pay form hosts the
    // same input whenever IT is open.
    await browser.waitUntil(
      async () => deepExistsCssInHost("propose-transfer", "multi-amount-unit-input"),
      {
        timeout: 20_000,
        interval: 250,
        timeoutMsg: "<propose-transfer> never rendered its amount rows",
      }
    );

    // The row's own `unit-selected` event, which is what its selector reports. The
    // selector will not OFFER a unit the opposite side holds, so this drives the
    // handler's across-side branch directly rather than through the dropdown.
    const units = ((await deepGetProp("history-table-v2", "units")) ?? {}) as Record<
      string,
      { index: number }
    >;
    const base = Object.values(units).find(u => u?.index === 0);
    expect(base).toBeDefined();
    // Row 0 is the debit, row 1 the credit (resetForm's two-row bi-directional default).
    for (const row of [0, 1]) {
      expect(
        await deepDispatchUnder("propose-transfer", "select-unit", row, "unit-selected", {
          unit: base,
        })
      ).toBe(true);
    }

    await waitForText("Trade interactions units cannot be duplicated", 20_000);
    // The glyph has to resolve in the material library, or the row renders bare.
    expect(await deepIconResolved("multi-amount-unit-input", ".duplicate-warning sl-icon")).toBe(
      true
    );
    await browser.pause(400);
    await snap("fees-trade-duplicate-unit");
    await deepCallMethod("transactions-view", "_handleDialogClose");
    await browser.pause(350);
  });
});
