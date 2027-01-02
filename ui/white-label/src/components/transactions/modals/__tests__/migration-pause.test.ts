import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The migration pause on the EXTERNAL-SERVICE modals (happy-dom).
 *
 * Only the actions that depend on services the operator runs pause: the HOT→HF swap (the
 * HOT Reserve is its counterparty), the two bridge transfers (the bridge orchestrator is the
 * mirroring agent) and a voucher claim (a voucher's payer agent pays it). Those services go down
 * for the migration window, so the action would be accepted and then never collected, transferred
 * or paid. Everything else (proposals, pay/request, structured transactions) is local to the user's
 * chain and must KEEP working; the last describe here pins that, so a future "pause everything"
 * reflex trips a test.
 *
 * Driven through the REAL detection signal (`migrationUpdateService.state`), so the predicate, the
 * render swap and the submit guard are the production ones; only the conductor-facing services are
 * mocked, and the assertion for each modal is that ITS OWN chain-mutating call never happens.
 */

// Everything the hoisted vi.mock factories close over must be created inside vi.hoisted.
const { txServiceMocks, createAgreementMock, voucherClaim, UNITS, storeStub } = vi.hoisted(() => {
  const units = [
    {
      index: 0,
      unit_symbol: "HF",
      unit_name: "HoloFuel",
      unit_type: { MonetaryUnit: { precision: 2 } },
    },
    {
      index: 1,
      unit_symbol: "HOT",
      unit_name: "HoloToken",
      unit_type: { MonetaryUnit: { precision: 2 } },
    },
  ];
  const ledger = { balance: { "1": "100" }, proposed_balance: {} };
  return {
    txServiceMocks: {
      createCommitment: vi.fn(), // hot-reserve-swap (HOT Reserve counterparty)
      createParkedSpend: vi.fn(), // transfer-out (bridge)
      triggerTransferInRequest: vi.fn(), // transfer-in (bridge)
      createProposal: vi.fn(), // propose-transfer: LOCAL, must never be paused
    },
    createAgreementMock: vi.fn(), // structured-transaction
    voucherClaim: vi.fn(), // redeem-voucher (a voucher's payer agent)
    UNITS: units,
    storeStub: {
      ledger: { get: () => ({ status: "completed", value: [ledger] }) },
      globalUnits: { get: () => ({ status: "completed", value: units }) },
      latestConversionSheet: { get: () => ({ status: "pending" }) },
      agentSettings: { get: () => ({ status: "completed", value: [{}] }) },
      contacts: { get: () => ({ status: "completed", value: [] }), refresh: async () => {} },
      lanes: { get: () => ({ status: "pending" }) },
    },
  };
});

vi.mock("../../../../services/components/transaction-service", () => {
  class TransactionService {
    createCommitment = txServiceMocks.createCommitment;
    createProposal = txServiceMocks.createProposal;
    createParkedSpend = txServiceMocks.createParkedSpend;
    triggerTransferInRequest = txServiceMocks.triggerTransferInRequest;
    getHistory = vi.fn().mockResolvedValue({ items: [] });
    getHistorySafe = vi.fn().mockResolvedValue({ items: [] });
    invalidateTransactionCache = vi.fn();
    clearCache = vi.fn();
  }
  return {
    TransactionService,
    transactionService: new TransactionService(),
    STATUS_UNSUPPORTED_TX_TYPES: new Set(["Reject", "Reclaim", "Receipt"]),
  };
});

vi.mock("../../../../services", () => ({
  connectionService: { client: { myPubKey: new Uint8Array(39).fill(7) }, unytStore: storeStub },
}));

vi.mock("../../../../services/components/agreement/agreement-service", () => ({
  agreementService: {
    createAgreement: createAgreementMock,
    convertInputRules: vi.fn().mockReturnValue([]),
    convertRoles: vi.fn().mockReturnValue([]),
    getAgreementSimple: vi.fn().mockResolvedValue({}),
    clearCache: vi.fn(),
  },
}));

vi.mock("../../../../services/db/watched-transactions-db", () => ({
  watchedTransactionsDB: {
    watchItem: vi.fn().mockResolvedValue(undefined),
    isWatched: vi.fn().mockResolvedValue(false),
    getAllWatchedIds: vi.fn().mockResolvedValue([]),
    getEntry: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../../../../services/db/contacts-db", () => ({
  contactsDB: {
    readContacts: vi.fn().mockResolvedValue({ valueNetwork: undefined, contacts: [] }),
    getContacts: vi.fn().mockResolvedValue([]),
    getContact: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../../../../services/db/agent-settings-db", () => ({
  agentSettingsDB: {
    getSettings: vi.fn().mockResolvedValue({}),
    getName: vi.fn().mockResolvedValue(""),
  },
}));

// transfer-out's open path reads the global definition to build its bridging options; without this
// it reaches the real connection service and logs a conductor-connect failure per mount.
vi.mock("../../../../services/components/global-definition-service", () => ({
  globalDefinitionService: {
    getCurrentGlobalDefinition: vi.fn().mockResolvedValue(null),
    clearCache: vi.fn(),
  },
}));

import "../hot-reserve-swap";
import "../propose-transfer";
import "../transfer-out";
import "../transfer-in";
import "../structured-transaction";
import "../../../vouchers/redeem-voucher";
import { Signal } from "@tnesh-stack/signals";
import { encodeHashToBase64 } from "@holochain/client";
import { getCopy } from "../../../../copy/copy";
import { migrationUpdateService } from "../../../../services/migration-update-service";

// A real 39-byte agent hash (0x84 0x20 0x24 prefix) so the modals' own validatePubkey passes and
// the submit fixtures actually reach the chain call the gate has to stop.
const MY_PUBKEY = new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]);
const CP_PUBKEY_B64 = encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(9)]));

// happy-dom has no canvas 2D context; identicon children paint onto one during render.
const canvasCtxStub: any = new Proxy(
  {},
  {
    get: (t: any, p: string | symbol) =>
      p === "then" ? undefined : (t[p] ??= () => canvasCtxStub),
    set: () => true,
  }
);
(globalThis.HTMLCanvasElement.prototype as any).getContext = () => canvasCtxStub;

/** A fresh "nothing pending" state (the signal holds a mutable object). */
const noMigration = () => ({ pending: [], show: false, everyResponded: false, newerBuild: null });

const pendingNetwork = {
  installedAppId: "app-1",
  displayName: "Net",
  currentDnaHashB64: "uhC0k_now",
  target: { to_dna_hash: "uhC0k_next", to_version: "v2" },
};

/** The state that raises the mandatory banner: every enabled network has a pending migration. */
function requireMigration() {
  migrationUpdateService.state.set({
    pending: [pendingNetwork],
    show: true,
    everyResponded: true,
    newerBuild: null,
  });
}

/** What redeem-voucher reads its vouchers from and claims through. */
const voucherSession = {
  state: new Signal.State({
    view: { kind: "list" },
    vouchers: [
      {
        id: "cert-1",
        type: "Presale",
        unit_index: "0",
        amount: "1000",
        remaining: "750",
        payer_agent: CP_PUBKEY_B64,
        claims: [],
      },
    ],
  }),
  claim: voucherClaim,
  reload: vi.fn(),
};

async function mount(tag: string, props: object = {}): Promise<any> {
  const el: any = document.createElement(tag);
  el.client = { myPubKey: MY_PUBKEY };
  el.unytStore = storeStub;
  el.session = voucherSession;
  // Without a swap the swap modal shows "not activated" and submits nothing, pause or not.
  el.swap = {
    reserver: "uhCAk_counterparty",
    units: { debit_unit_index: "1", credit_unit_index: "0" },
  };
  Object.assign(el, props);
  document.body.appendChild(el);
  await el.updateComplete;
  el.isOpen = true;
  await el.updateComplete;
  await new Promise(r => setTimeout(r, 0));
  await el.updateComplete;
  return el;
}

const paused = (el: any) => el.shadowRoot.querySelector('[data-testid="unyt-migration-paused"]');

/**
 * Every gated modal: its tag, the marker its NORMAL body renders, the submit entry point, and the
 * chain-mutating call that must never happen while paused. The submit fixtures fill just enough
 * for the handler to get past its own validation if the gate were missing.
 */
const MODALS = [
  {
    tag: "hot-reserve-swap",
    normalMarker: ".modal-notice",
    mutation: txServiceMocks.createCommitment,
    agent: "swap",
    fill: (el: any) => {
      el._debitAmount = "10";
    },
    submit: (el: any) => el.handleSubmit(new Event("submit")),
  },
  {
    tag: "transfer-out",
    normalMarker: ".modal-footer",
    mutation: txServiceMocks.createParkedSpend,
    agent: "bridge",
    fill: (el: any) => {
      el.fromAmount = "5";
      el.withdrawToAddress = "0xabc";
      el.withdrawToAddressSaved = true;
      el.selectedUnitIndex = 1;
      el.selectedAgreementIndex = 0;
      el.availableAgreements = [{ agreementId: "a1", bridgingAgentPubkey: "uhCAkagent" }];
    },
    submit: (el: any) => el.handleTransfer(),
  },
  {
    // The bridge's other direction: it asks the bridging agent to mirror an incoming transfer, so
    // it is just as dead as transfer-out while that service is down.
    tag: "transfer-in",
    normalMarker: ".modal-footer",
    mutation: txServiceMocks.triggerTransferInRequest,
    agent: "bridge",
    fill: (el: any) => {
      el.toAmount = "5";
      // A real agent key — the withdrawer address is validated as one.
      el.withdrawerAddress = CP_PUBKEY_B64;
      el.selectedOptionIndex = 0;
      el.bridgeableOptions = [
        {
          unitIndex: 1,
          agreement: {
            agreementId: "a1",
            bridgingAgentPubkey: CP_PUBKEY_B64,
            uiProperties: {
              transfer_in: {
                contract_address: "0xdef",
                source_bridging_agent: CP_PUBKEY_B64,
                source_dna_hash: "uhC0k_source",
              },
            },
          },
        },
      ];
    },
    submit: (el: any) => el.handleTransfer(),
  },
  {
    tag: "redeem-voucher",
    normalMarker: ".modal-footer",
    mutation: voucherClaim,
    agent: "voucher",
    fill: (el: any) => {
      el._voucherId = "cert-1";
      el._amount = "250";
    },
    submit: (el: any) => el._claim(),
  },
] as const;

const PAUSED_BODY = {
  swap: "migration-locked-swap-body",
  bridge: "migration-locked-bridge-body",
  voucher: "migration-locked-voucher-body",
} as const;

beforeEach(() => {
  for (const m of Object.values(txServiceMocks)) m.mockReset().mockResolvedValue({ id: "x" });
  createAgreementMock.mockReset().mockResolvedValue("uhCkkagreement");
  voucherClaim.mockReset().mockResolvedValue({ kind: "requested" });
  migrationUpdateService.state.set(noMigration());
});

afterEach(() => {
  document.body.innerHTML = "";
  migrationUpdateService.state.set(noMigration());
});

describe.each(MODALS)("$tag — paused while a major migration is pending", modal => {
  it("renders the paused notice instead of its form, with a way to migrate", async () => {
    requireMigration();
    const el = await mount(modal.tag);

    const panel = paused(el);
    expect(panel).toBeTruthy();
    expect(panel.querySelector("h2").textContent).toBe("App Migration in Progress");
    expect(panel.textContent).toContain(getCopy(PAUSED_BODY[modal.agent]));
    expect(el.shadowRoot.querySelector(modal.normalMarker)).toBeNull();

    const events: Event[] = [];
    document.body.addEventListener("open-update-modal", e => events.push(e));
    el.shadowRoot.querySelector('[data-testid="unyt-migration-paused-migrate"]').click();
    expect(events).toHaveLength(1);
    expect((events[0] as CustomEvent).composed).toBe(true);
  });

  it("centers its pause and balances its text only for a voucher claim", async () => {
    requireMigration();
    const el = await mount(modal.tag);

    const voucher = modal.agent === "voucher";
    expect(paused(el).classList.contains("centered")).toBe(voucher);
    const migrate = el.shadowRoot.querySelector('[data-testid="unyt-migration-paused-migrate"]');
    expect(migrate.parentElement.style.justifyContent).toBe(voucher ? "center" : "flex-end");
  });

  it("the submit fixture really reaches the chain call when nothing is pending", async () => {
    // The control for the guard test below: without this, "not called" would pass on a fixture
    // that never got past the modal's own validation.
    const el = await mount(modal.tag);
    modal.fill(el);
    await el.updateComplete;

    await modal.submit(el);

    expect(modal.mutation).toHaveBeenCalled();
  });

  it("blocks its chain-mutating call even when the handler is invoked directly", async () => {
    // These modals are opened programmatically too (deep links, prepopulated flows, the keyboard
    // submit controller), so the handler cannot rely on the paused render alone.
    const el = await mount(modal.tag);
    modal.fill(el);
    await el.updateComplete;
    requireMigration();

    await modal.submit(el);

    expect(modal.mutation).not.toHaveBeenCalled();
  });

  /**
   * Each of these submits refuses a second click while its own call is in flight, by
   * setting a busy flag it clears in a `finally`. A refusal here reaches neither, so the
   * flag must never be set: the pause is over long before the component is rebuilt, and
   * a flag set on this path would have nothing left to clear it.
   */
  it("leaves its control usable, because a refusal never sets the busy flag", async () => {
    const el = await mount(modal.tag);
    modal.fill(el);
    await el.updateComplete;
    requireMigration();

    await modal.submit(el);

    expect(el.isLoading ?? el.isSubmitting ?? el._claiming ?? false).toBe(false);
  });

  it("renders its normal form when no migration is pending", async () => {
    const el = await mount(modal.tag);

    expect(paused(el)).toBeNull();
    expect(el.shadowRoot.querySelector(modal.normalMarker)).toBeTruthy();
  });

  it("swaps to the paused notice live when the migration is detected mid-session", async () => {
    // The whole premise of the render gate: these components watch the detection signal, so a poll
    // that lands while the modal is open must take the action away.
    const el = await mount(modal.tag);
    expect(paused(el)).toBeNull();

    requireMigration();
    await new Promise(r => setTimeout(r, 0));
    await el.updateComplete;

    expect(paused(el)).toBeTruthy();
  });
});

/**
 * transfer-in reaches the bridge by TWO routes: the request handler covered above, and the
 * source-bridge path — prepare an external deposit link, then open it. That second route never
 * passes through the guarded submit, so it needs its own guards: a `pending` that lands while the
 * dialog is open, or a programmatic entry, would otherwise still send the user off to deposit
 * against a bridge that is down for the window.
 */
describe("transfer-in — the source-bridge path refuses too", () => {
  const bridgingOption = () => ({
    unitIndex: 1,
    agreement: {
      agreementId: "a1",
      bridgingAgentPubkey: CP_PUBKEY_B64,
      uiProperties: {
        transfer_in: {
          contract_address: "0xdef",
          source_bridging_agent: CP_PUBKEY_B64,
          source_dna_hash: "uhC0k_source",
          source_bridging_link: "https://bridge.example/deposit",
        },
      },
    },
  });

  it("prepares the deposit link when nothing is pending, and refuses when one is", async () => {
    const el = await mount("transfer-in");
    el.bridgeableOptions = [bridgingOption()];
    el.selectedOptionIndex = 0;
    await el.updateComplete;

    // Control: the step really works, so the refusal below means something.
    await el.handleInitializeTransfer();
    expect(el.showBridgingConfirmation).toBe(true);
    expect(el.bridgingLinkUrl).toContain("https://bridge.example/deposit");

    el.showBridgingConfirmation = false;
    el.bridgingLinkUrl = "";
    requireMigration();

    await el.handleInitializeTransfer();
    expect(el.showBridgingConfirmation).toBe(false);
    expect(el.bridgingLinkUrl).toBe("");
  });

  it("opens the prepared link when nothing is pending, and refuses when one is", async () => {
    const el = await mount("transfer-in");
    el.bridgingLinkUrl = "https://bridge.example/deposit";
    await el.updateComplete;
    const opened: string[] = [];
    const realOpen = window.open;
    (window as any).open = (url: string) => {
      opened.push(url);
      return null;
    };

    try {
      // Control first — a link prepared before the migration must still open normally.
      await el.handleProceedToBridgingLink();
      expect(opened).toHaveLength(1);

      // …and must NOT once the migration is pending, even though the URL is still set.
      el.bridgingLinkUrl = "https://bridge.example/deposit";
      requireMigration();
      await el.handleProceedToBridgingLink();
      expect(opened).toHaveLength(1);
    } finally {
      (window as any).open = realOpen;
    }
  });
});

describe("the pause is global — any pending migration, every network", () => {
  it("a PARTIAL rollout still pauses", async () => {
    // The operator's services are down for the window regardless of how many of this user's
    // networks are superseded, so the pause keys off the raw pending list — not the banner's
    // all-or-nothing `show` gate, which a non-active superseded network leaves false.
    migrationUpdateService.state.set({
      pending: [pendingNetwork],
      show: false,
      everyResponded: true,
      newerBuild: null,
    });
    const el = await mount("hot-reserve-swap");

    expect(paused(el)).toBeTruthy();
    expect(el.shadowRoot.querySelector(".modal-notice")).toBeNull();
  });
});

describe("hot-reserve-swap from HF to HOT pauses as the HOT to HF swap does", () => {
  const SWAP_OUT = { direction: "out", exit: { allowance: "50", reserve: "500" } };
  const form = (el: any) => el.shadowRoot.querySelector('[data-testid="unyt-swap-amount-note"]');

  beforeEach(() => {
    vi.spyOn(storeStub.ledger, "get").mockReturnValue({
      status: "completed",
      value: [{ balance: { "0": "100" }, proposed_balance: {} }],
    } as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders the paused notice under its own title instead of its form", async () => {
    requireMigration();
    const el = await mount("hot-reserve-swap", SWAP_OUT);

    expect(paused(el)).toBeTruthy();
    expect(el.shadowRoot.textContent).toContain("Swap HF to HOT");
    expect(form(el)).toBeNull();
  });
});

/**
 * The other half of the scope, and the more important one to hold: a migration must NOT stop a user
 * transacting on their own chain. These flows never touch the operator's services, so they keep
 * working exactly as before while one is pending.
 */
describe.each([
  { tag: "propose-transfer", marker: "multi-amount-unit-input" },
  { tag: "structured-transaction", marker: "sl-form" },
])("$tag — LOCAL, never paused", ({ tag, marker }) => {
  it("renders its normal form while a migration is pending", async () => {
    requireMigration();
    const el = await mount(tag);

    expect(paused(el)).toBeNull();
    expect(el.shadowRoot.querySelector(marker)).toBeTruthy();
  });
});

describe("structured-transaction — LOCAL, still submits while a migration is pending", () => {
  it("creates the agreement", async () => {
    const el = await mount("structured-transaction");
    el.counterparty = CP_PUBKEY_B64;
    el.transfers = [{ amount: "5", unit: UNITS[0] }];
    await el.updateComplete;
    requireMigration();

    await el.handleSubmit(new Event("submit"));

    expect(createAgreementMock).toHaveBeenCalled();
  });
});

describe("propose-transfer — LOCAL, still submits while a migration is pending", () => {
  it("creates the proposal", async () => {
    const el = await mount("propose-transfer");
    el.counterparty = CP_PUBKEY_B64;
    // Bi-directional: two different units, one each way.
    el.transfers = [
      { amount: "5", unit: UNITS[0], type: "debit" },
      { amount: "5", unit: UNITS[1], type: "credit" },
    ];
    await el.updateComplete;
    requireMigration();

    await el.handleSubmit(new Event("submit"));

    expect(txServiceMocks.createProposal).toHaveBeenCalled();
  });
});
