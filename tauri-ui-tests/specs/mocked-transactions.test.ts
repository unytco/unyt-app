import {
  assertMockBuild,
  bootToAppShell,
  clearMigrationState,
  deepCallMethod,
  deepClickCssInHost,
  deepDescendantCount,
  deepExistsCssInHost,
  deepExistsTag,
  deepGetProp,
  deepHasText,
  deepSetProp,
  navigateTo,
  setMigrationControl,
  snap,
  waitForTag,
  waitForText,
} from "./helpers";

/**
 * Transactions gallery IN-CONTEXT inside the running shell (real Tauri app +
 * WebKitGTK, conductor mocked) — the transactions view and every transaction-type
 * modal. Cheapest harness: no live fleet, no
 * funded agents, no real value transfer.
 *
 * Two capture techniques (both drive the REAL components, mock-conductor.ts behind):
 *   (a) live-mock  — the seeded Commitment (mock get_history) renders in the real
 *       history table; #!/transactions is navigated for real.
 *   (b) driven-@state — every modal's `.isOpen` is bound to a `_show*` @state on
 *       <transactions-view>; flipping that @state (deepSetProp) opens the REAL modal
 *       through its real render path (the same seam mocked-reload-pay-settings uses
 *       for the pay modal, and mocked-migration uses for the wizard). Modals that
 *       need a row/agreement are handed REAL data: the transaction detail gets the
 *       mock-served seeded Commitment off the loaded table, and the act-on form gets
 *       the registry agreement the wizard's own init created (completed from the
 *       shipped library config — see that test). Every driven shot is labelled as
 *       such in the flow README.
 *
 * Every modal host renders unconditionally as `<tag .isOpen=${flag}>`, so element
 * EXISTENCE proves nothing — each shot gates on the host's isOpen===true (plus a
 * painted-content floor) via waitModalOpen before snapping.
 *
 * There is NO funded transfer here: transfer-credits/propose are opened (and, for
 * transfer-credits, prefilled via the component's public preload()), not settled
 * against a real balance. The pending-migration banner is switched OFF (pending:false)
 * so it doesn't overlay the transaction surfaces.
 */

/** Set a @state prop on the mounted <transactions-view>. */
async function setViewProp(prop: string, val: unknown): Promise<boolean> {
  return deepSetProp("transactions-view", prop, val);
}

/** Close every modal the view can host (the view's own reset), then settle. */
async function closeAllModals(): Promise<void> {
  await deepCallMethod("transactions-view", "_handleDialogClose");
  await browser.pause(350);
}

/** Wait until <tag>'s modal is genuinely OPEN — the host's `.isOpen` is true (the
 * hosts render unconditionally, so existence is a tautology; isOpen is what the
 * view's `_show*` @state actually drives) AND its shadow root has painted at least
 * `minEls` elements (guard/empty branches are small surfaces, hence the low default
 * floor; content-rich modals pass 15+). Ends with a short settle so the sl-dialog
 * open transition isn't captured mid-fade. */
async function waitModalOpen(tag: string, minEls = 5): Promise<void> {
  await browser.waitUntil(
    async () =>
      (await deepGetProp(tag, "isOpen")) === true &&
      (await deepDescendantCount(tag)) >= minEls,
    {
      timeout: 20_000,
      interval: 250,
      timeoutMsg: `<${tag}> never opened (isOpen=true) with rendered content`,
    }
  );
  await browser.pause(400);
}

describe("Mocked transactions gallery (real app, mocked conductor)", () => {
  let other = "";

  before(async () => {
    await assertMockBuild();
    if (await clearMigrationState()) {
      // A stale persisted snapshot (a crashed earlier spec/run in the shared
      // WebKit profile) was already restored at module load — deleting the keys
      // is not enough, the app is sitting on the restored state in memory.
      // Reload so it boots genuinely fresh, then re-assert the build marker.
      await browser.execute(() => window.location.reload());
      await browser.pause(2_000);
      await assertMockBuild();
    }
    // No pending migration → no undismissable update banner over the shots.
    // (Set AFTER the conditional reload — a reload wipes the in-page flag.)
    await setMigrationControl({ pending: false });
    await bootToAppShell();
    other = await browser.execute(() => (window as any).__UNYT_MOCK_AGENTS__?.other);
    // Guard the mock global: if the hook were renamed/absent, preload() would fall
    // back to a BLANK recipient and the "prefilled" shots would ship empty, green.
    expect(typeof other).toBe("string");
    await navigateTo("transactions");
    await waitForTag("transactions-view");
  });

  after(async () => {
    await closeAllModals();
    await clearMigrationState();
  });

  // ── 1. The transactions view itself (live-mock) ────────────────────────────

  it("renders the transactions view: action table (seeded Commitment), watch + recent-history", async () => {
    expect(await deepExistsTag("transactions-view")).toBe(true);
    // The mock's one seeded Commitment arrives through the store's history signal;
    // the tables show skeletons until it lands — wait on the table's own rows, not
    // a fixed pause, before asserting/snapping.
    await browser.waitUntil(
      async () =>
        (((await deepGetProp("history-table-v2", "allTransactions")) as unknown[]) ?? [])
          .length > 0,
      {
        timeout: 30_000,
        interval: 500,
        timeoutMsg: "the seeded Commitment never loaded into the history table",
      }
    );
    expect(await deepDescendantCount("transactions-view")).toBeGreaterThan(20);
    expect(await deepHasText("ZF")).toBe(true);
    await snap("transactions-view");
  });

  // ── 2. Transfer credits — direct commitment (pay + request) ────────────────

  it("opens the Pay modal (direct commitment, debit): empty, prefilled, and a validation edge", async () => {
    // Empty — the real open path resets the form (sl-show → _handleDialogOpen).
    await setViewProp("_transferCreditsMode", "pay");
    expect(await setViewProp("_showTransferCredits", true)).toBe(true);
    await waitModalOpen("transfer-credits", 15);
    expect(await deepGetProp("transfer-credits", "isOpen")).toBe(true);
    await snap("pay-empty");

    // Prefilled via the component's public preload() (skip-next-reset keeps values,
    // exactly the deep-link flow) — a 5 ZF debit to the mock counterparty with a note.
    // Close first, THEN preload on the closed modal, THEN reopen — the open-transition
    // is where skip-next-reset applies (same order as the Request shot below).
    await closeAllModals();
    await deepCallMethod("transfer-credits", "preload", {
      mode: "pay",
      to: other,
      note: "lunch",
      transfers: [{ amount: "5", unit: "ZF" }],
    });
    await setViewProp("_transferCreditsMode", "pay");
    await setViewProp("_showTransferCredits", true);
    await waitModalOpen("transfer-credits", 15);
    await snap("pay-prefilled");

    // Validation edge: reopen empty, click the real submit button → the real
    // validateForm rejects (no service call) and sets the "please enter valid
    // amounts" toast, rendered as an inline <error-message>.
    await closeAllModals();
    await setViewProp("_transferCreditsMode", "pay");
    await setViewProp("_showTransferCredits", true);
    await waitModalOpen("transfer-credits", 15);
    expect(await deepClickCssInHost("transfer-credits", "sl-button[submit]")).toBe(true);
    // Scoped to THIS modal's shadow root — an <error-message> mounted anywhere
    // else (another modal's uncleared error, a toast slot) must not satisfy it.
    await browser.waitUntil(
      async () => deepExistsCssInHost("transfer-credits", "error-message"),
      {
        timeout: 10_000,
        interval: 300,
        timeoutMsg: "empty-form submit never surfaced a validation error in transfer-credits",
      }
    );
    await snap("pay-validation-error");
    await closeAllModals();
  });

  it("opens the Request modal (direct commitment, credit)", async () => {
    await deepCallMethod("transfer-credits", "preload", {
      mode: "request",
      to: other,
      note: "invoice #12",
      transfers: [{ amount: "3", unit: "ZF" }],
    });
    await setViewProp("_transferCreditsMode", "request");
    expect(await setViewProp("_showTransferCredits", true)).toBe(true);
    await waitModalOpen("transfer-credits", 15);
    expect(await deepGetProp("transfer-credits", "isOpen")).toBe(true);
    await snap("request-prefilled");
    await closeAllModals();
  });

  // ── 3. Propose transfer — proposal (the Trade entry) ───────────────────────

  it("opens the Propose Transfer (Trade / proposal) modal", async () => {
    expect(await setViewProp("_showProposeTransfer", true)).toBe(true);
    await waitModalOpen("propose-transfer", 15);
    expect(await deepGetProp("propose-transfer", "isOpen")).toBe(true);
    await snap("propose-transfer");
    await closeAllModals();
  });

  // ── 4. Transaction detail — transaction-view → commitment-view (live-mock) ─

  it("opens the transaction-detail modal on the seeded Commitment (commitment-view)", async () => {
    // Hand the detail modal the REAL seeded Commitment straight off the history table's
    // already-loaded rows (in-page, no JSON round-trip → the exact object shape the app
    // renders), then open through the view's own @state. transaction-view dispatches
    // <commitment-view> off tx_type. (A hand-built tx trips the detail render's helpers;
    // the real mock-served object does not.)
    await browser.waitUntil(
      async () =>
        browser.execute(() => {
          function deepFind(root: any, tag: string): any {
            if (!root) return null;
            if (root.tagName && root.tagName.toLowerCase() === tag) return root;
            const kids: any[] = root.shadowRoot ? [...root.shadowRoot.children] : [];
            if (root.children) kids.push(...root.children);
            for (const k of kids) {
              const hit = deepFind(k, tag);
              if (hit) return hit;
            }
            return null;
          }
          const ht = deepFind(document.body, "history-table-v2");
          const view = deepFind(document.body, "transactions-view");
          const tx = ht && (ht.allTransactions || [])[0];
          if (!ht || !view || !tx) return false;
          view._currentInteraction = tx;
          view._showTransactionDialog = true;
          view.requestUpdate();
          return true;
        }),
      { timeout: 20_000, interval: 500, timeoutMsg: "history table had no loaded rows to open" }
    );
    // The detail modal opened on the real Commitment. transaction-view picks the
    // meta/notes detail layout here (the <commitment-view> sub-element is one of the
    // internal layouts; the seeded-Commitment context renders the inline detail) —
    // assert it opened with real content rather than pin the exact inner element.
    await browser.waitUntil(
      async () =>
        (await deepGetProp("transaction-view", "isOpen")) === true &&
        (await deepDescendantCount("transaction-view")) > 25,
      {
        timeout: 15_000,
        interval: 400,
        timeoutMsg: "transaction-detail modal never rendered content",
      }
    );
    await browser.pause(400); // sl-dialog open transition — settle before snapping
    await snap("detail-commitment");
    await closeAllModals();
  });

  // ── 5. Bridging — transfer in / transfer out ───────────────────────────────

  it("opens the Transfer Out (bridge out) modal", async () => {
    expect(await setViewProp("_showTransferOutModal", true)).toBe(true);
    await waitModalOpen("transfer-out");
    expect(await deepGetProp("transfer-out", "isOpen")).toBe(true);
    // The un-bridged mock network lands on the real empty branch — pin the shot
    // to it (the README labels this exact state).
    await waitForText("No bridgeable units found", 15_000);
    await snap("transfer-out");
    await closeAllModals();
  });

  it("opens the Transfer In (bridge in) modal", async () => {
    expect(await setViewProp("_showTransferInModal", true)).toBe(true);
    await waitModalOpen("transfer-in");
    expect(await deepGetProp("transfer-in", "isOpen")).toBe(true);
    await waitForText("No bridgeable units found", 15_000);
    await snap("transfer-in");
    await closeAllModals();
  });

  // ── 6. Agreement execution — the chooser + the act-on form ─────────────────

  it("opens the Agreements chooser (execute/send/collect) and the act-on-agreement form", async () => {
    await setViewProp("_agreementMode", "execute");
    expect(await setViewProp("_showAgreementActions", true)).toBe(true);
    await waitModalOpen("agreement-actions");
    expect(await deepGetProp("agreement-actions", "isOpen")).toBe(true);
    await snap("agreement-actions-chooser");
    await closeAllModals();

    // The execution form, on the REAL agreement the wizard's own init registered
    // in the mock (system-agreements step → create_smart_agreement): real registry
    // ids, so the modal's get_code_template fetch resolves a genuine library entry
    // — never the "No code template ID found" degenerate branch. The mock registry
    // stores a slim {id,title,code_template_id} summary, so the remaining
    // SmartAgreement fields are completed from the same shipped library config the
    // init submitted (smart_agreement_library/library/_lane_proof_of_service/
    // agreements/agreement_rules_1.json), with unit enum variants in their serde
    // wire form (bare strings, as the real zome returns them). role:"executor" is
    // the chooser's own Execute dispatch shape ({ agreement, role: "executor" }) —
    // its ExecutorProvided `receiver` input renders the real select-contact field.
    const reg: {
      me: string;
      agreements: Array<{ id: string; title: string; code_template_id?: string }>;
    } | null = await browser.execute(() => {
      function deepFind(root: any, tag: string): any {
        if (!root) return null;
        if (root.tagName && root.tagName.toLowerCase() === tag) return root;
        const kids: any[] = root.shadowRoot ? [...root.shadowRoot.children] : [];
        if (root.children) kids.push(...root.children);
        for (const k of kids) {
          const hit = deepFind(k, tag);
          if (hit) return hit;
        }
        return null;
      }
      const view = deepFind(document.body, "transactions-view");
      if (!view || !view.client) return null;
      // encodeHashToBase64 isn't reachable from the page; its format is
      // "u" + base64url(bytes) — the author below is the progenitor who
      // genuinely created these agreements during onboarding.
      const key: number[] = Array.from(view.client.myPubKey as Uint8Array);
      const me =
        "u" +
        btoa(String.fromCharCode(...key))
          .replace(/\+/g, "-")
          .replace(/\//g, "_")
          .replace(/=+$/, "");
      return view.client
        .callZome({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "get_all_smart_agreements",
          payload: null,
        })
        .then((agreements: any) => ({ me, agreements }));
    });
    const lane = (reg?.agreements ?? []).find(
      a => a.title === "Lane: Collect payments then allocate"
    );
    // The wizard's system-agreements step created this during boot; absence means
    // the boot seeding broke — fail, don't fall back to a hand-invented id.
    expect(lane).toBeDefined();
    expect(typeof lane!.code_template_id).toBe("string");

    await setViewProp("_currentActOn", {
      agreement: {
        id: lane!.id,
        author: reg!.me,
        fulfilled: false,
        title: lane!.title,
        version: "1",
        code_template_id: lane!.code_template_id,
        input_rules: [
          { name: "spender_allocations", instruction: { ProvidedBy: "spender" } },
          { name: "receiver", instruction: "ExecutorProvided" },
        ],
        roles: [
          {
            ct_role_id: "spender",
            display_name: "Spender",
            description: "The spender role",
            qualification: { Any: null },
          },
        ],
        executor_rules: { Any: null },
        published_at: Date.now() * 1000,
        tags: [{ Public: "hosting" }],
      },
      role: "executor",
    });
    await setViewProp("_showActOnAgreement", true);
    await waitModalOpen("act-on-agreement");
    expect(await deepGetProp("act-on-agreement", "isOpen")).toBe(true);
    // The genuine populated form: the executor-provided `receiver` input rendered
    // its real select-contact picker — NOT the "no inputs required" empty branch.
    await browser.waitUntil(
      async () => deepExistsCssInHost("act-on-agreement", "select-contact"),
      {
        timeout: 15_000,
        interval: 300,
        timeoutMsg: "act-on-agreement never rendered its receiver (select-contact) input",
      }
    );
    await snap("act-on-agreement");
    await closeAllModals();
  });

  // ── 7. HOT → HF swap (bonus transaction-type modal in the modals dir) ──────

  it("opens the HOT→HF swap modal", async () => {
    expect(await setViewProp("_showSwapModal", true)).toBe(true);
    await waitModalOpen("swap-hot-to-hf");
    expect(await deepGetProp("swap-hot-to-hf", "isOpen")).toBe(true);
    // The wizard's network names no HOT Reserve, so the modal lands on its "not activated"
    // branch, the state the README labels.
    await waitForText("Swap is not currently activated", 15_000);
    await snap("swap-hot-to-hf");
    await closeAllModals();
  });
});
