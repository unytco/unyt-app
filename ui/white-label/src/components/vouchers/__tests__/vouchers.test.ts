import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { invokeMock, createProposalMock, getHistoryMock, store, network } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  createProposalMock: vi.fn(),
  /** This agent's source chain, as the transaction service's `getHistory` pages it. */
  getHistoryMock: vi.fn(),
  /** What voucher-db holds, per value network. */
  store: { emails: new Map<string, string>() },
  network: { current: undefined as any },
}));
const { openExternalMock } = vi.hoisted(() => ({ openExternalMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("../../../utils/open-external", () => ({ openExternal: openExternalMock }));
vi.mock("../../../services/components/transaction-service", () => ({
  TransactionService: class {
    createProposal = createProposalMock;
    getHistory = getHistoryMock;
  },
}));
vi.mock("../../../services/db/voucher-db", () => ({
  voucherDB: {
    getEmail: vi.fn(async (valueNetwork: string) => store.emails.get(valueNetwork)),
    saveEmail: vi.fn(async (valueNetwork: string, email: string) => {
      store.emails.set(valueNetwork, email);
    }),
  },
}));
vi.mock("../../../services/client/current-value-network", () => ({
  currentNetwork: () => network.current,
  valueNetworkOf: (open: { valueNetwork: string }) => open.valueNetwork,
}));
vi.mock("../../../services", () => ({
  connectionService: {
    unytStore: {
      globalUnits: {
        get: () => ({
          status: "completed",
          value: [{ index: 0, unit_symbol: "HF", unit_name: "HoloFuel", unit_type: "Unyt" }],
        }),
      },
    },
  },
}));

import "../vouchers-panel";
import "../redeem-voucher";
import { SERVICE_UNAVAILABLE, VoucherSession } from "../voucher-session";
import { VouchersPanel } from "../vouchers-panel";
import { encodeHashToBase64 } from "@holochain/client";
import { voucherDB } from "../../../services/db/voucher-db";
import { migrationModeService } from "../../../services/migration-mode-service";
import { migrationUpdateService } from "../../../services/migration-update-service";

/** A migration pending on one network, which takes the payer agent down. */
function requireMigration() {
  migrationUpdateService.state.set({
    pending: [
      {
        installedAppId: "unyt-app-holofuel",
        displayName: "HoloFuel",
        currentDnaHashB64: "uhC0k_now",
        target: { to_dna_hash: "uhC0k_next", to_version: "v2" },
      },
    ],
    show: true,
    everyResponded: true,
    newerBuild: null,
  });
}

/** The migration ceremony's lock, under which this install only browses. */
function lockForMigration() {
  migrationModeService.state.set({
    locked: true,
    allClosed: false,
    closedAppIds: ["unyt-app-holofuel"],
  });
}

const SERVICE = "https://vouchers.example";
const DNA = new Uint8Array([0x84, 0x2d, 0x24, ...Array(36).fill(7)]);
const AGENT = new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(1)]);
const agentKey = (fill: number) =>
  encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(fill)]));
const REDEEMER = agentKey(5);

const NETWORK_A = { installedAppId: "unyt-app-holofuel", valueNetwork: "net-A" };
const NETWORK_B = { installedAppId: "unyt-app-holofuel-2", valueNetwork: "net-B" };

const voucher = (remaining: string, claims: unknown[] = [], id = "cert-1") => ({
  id,
  type: "Presale",
  unit_index: "0",
  amount: "1000",
  remaining,
  payer_agent: REDEEMER,
  claims,
});
const OTHER = voucher("250", [], "cert-2");
const CLAIM = { claim_id: "clm-1", amount: "250", status: "open", payload: "pay-me:clm-1" };

type Answer = { status: number; body: unknown };
/** "pending" never answers; a promise answers when the test resolves it. */
type Reply = Answer | "pending" | Promise<Answer>;
const ok = (body: unknown): Reply => ({ status: 200, body });
/** A request the network refuses before any answer, as fetch rejects it. */
const noAnswer = (): Reply => {
  const refused = Promise.reject(new TypeError("Failed to fetch"));
  refused.catch(() => {});
  return refused;
};

/** A proxy's own error page, which is not JSON: no answer of the service's own. */
const proxyPage = (status: number): Reply => ({ status, body: undefined });
const failure = (status: number, code: string, message: string): Reply => ({
  status,
  body: { error: { code, message } },
});

let replies: Record<"list" | "claim", Reply[]>;

/** A reply the test sends when it chooses. */
function held(): { reply: Promise<Answer>; answer: (answer: Answer) => void } {
  let answer!: (answer: Answer) => void;
  const reply = new Promise<Answer>(resolve => (answer = resolve));
  return { reply, answer };
}
let fetchMock: ReturnType<typeof vi.fn>;

/** Each endpoint answers from its own queue; the last reply repeats. */
function serve(list: Reply[], claim: Reply[] = []) {
  replies = { list, claim };
}

/** When the first request to the endpoint went out, in the order mocks record calls. */
const callOrder = (path: "list" | "claim") =>
  fetchMock.mock.invocationCallOrder[
    fetchMock.mock.calls.findIndex(([url]) => url === `${SERVICE}/v1/vouchers/${path}`)
  ]!;

const requests = (path: "list" | "claim") =>
  fetchMock.mock.calls
    .filter(([url]) => url === `${SERVICE}/v1/vouchers/${path}`)
    .map(([, init]) => JSON.parse(init.body));

/** A proposal on this agent's own chain, as `getHistory` returns it. */
const proposalOnChain = (counterparty: string, note: string) => ({
  id: `uhCkk-${note}`,
  tx_type: "Proposal",
  amount: { "0": "250" },
  fee: {},
  counterparty: [counterparty],
  history: [],
  timestamp: 0,
  creator: encodeHashToBase64(AGENT),
  details: {
    Proposal: {
      payload: { SimpleNote: note },
      ledger: { balance: {}, fees_owed: {} },
      previous_proposal: null,
      global_definition: "uhCkk-global",
      lane_definitions: [],
    },
  },
});

/** The chain `getHistory` reads, one page. */
function chainHolds(...items: unknown[]) {
  getHistoryMock.mockReset().mockResolvedValue({ items, lastChunkId: 0, endOfDataReached: true });
}

const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, " ").trim();

interface Tab {
  session: VoucherSession;
  panel: any;
  modal: any;
}

/** Lets every queued request, chain read and render finish. */
async function settle(tab: Tab) {
  for (let i = 0; i < 12; i++) await new Promise(resolve => setTimeout(resolve, 0));
  await tab.panel.updateComplete;
  await tab.modal.updateComplete;
}

/** The Vouchers tab and its modal, wired as Settings wires them, with the tab opened. */
async function openTab(session = new VoucherSession()): Promise<Tab> {
  const panel: any = document.createElement("vouchers-panel");
  const modal: any = document.createElement("redeem-voucher");
  panel.session = session;
  modal.session = session;
  panel.addEventListener("redeem-voucher", () => {
    modal.isOpen = true;
  });
  modal.addEventListener("close-dialog", () => {
    modal.isOpen = false;
  });
  document.body.append(panel, modal);
  const tab = { session, panel, modal };
  void session.open();
  await settle(tab);
  return tab;
}

async function reopen(tab: Tab) {
  void tab.session.open();
  await settle(tab);
}

const panelText = (tab: Tab) => text(tab.panel.shadowRoot);
const rows = (tab: Tab) =>
  [...tab.panel.shadowRoot.querySelectorAll("tbody tr")].map(row =>
    [...row.children].map(cell => text(cell as Element))
  );
const redeemButton = (tab: Tab) => tab.panel.shadowRoot.querySelector(".redeem-button");
const retryButton = (tab: Tab) => tab.panel.shadowRoot.querySelector(".retry-button");
const offlineNotice = (tab: Tab) => tab.panel.shadowRoot.querySelector(".offline");
const emailInput = (tab: Tab) => tab.panel.shadowRoot.querySelector("form sl-input");
const saveButton = (tab: Tab) => tab.panel.shadowRoot.querySelector("form sl-button");
const emailMessage = (tab: Tab) => emailInput(tab)?.querySelector('[slot="help-text"]');
/** The panel's own stylesheet, as text. */
const panelCss = () => VouchersPanel.elementStyles.map(style => String(style)).join("\n");

/** The message the tab shows under the email field when the service does not hold it as verified. */
const UNVERIFIED =
  "The email you entered does not match the email where your vouchers were sent. Please contact customer support and we'll get it sorted out.";

async function typeEmail(tab: Tab, email: string) {
  const input = emailInput(tab);
  input.value = email;
  input.dispatchEvent(new Event("sl-input"));
  await tab.panel.updateComplete;
  tab.panel.shadowRoot.querySelector("form sl-button").click();
  await settle(tab);
}

const modalRoot = (tab: Tab) => tab.modal.shadowRoot;
const select = (tab: Tab) => modalRoot(tab).querySelector("#voucher-select");
const amountInput = (tab: Tab) => modalRoot(tab).querySelector("#amount-input");
const maxButton = (tab: Tab) => modalRoot(tab).querySelector(".max-button");
const claimButton = (tab: Tab) => modalRoot(tab).querySelector("[slot=footer] sl-button");
const modalError = (tab: Tab) => text(modalRoot(tab).querySelector("sl-alert[variant=error]"));
const notice = (tab: Tab) => modalRoot(tab).querySelector(".modal-notice");

async function openModal(tab: Tab) {
  redeemButton(tab).click();
  await settle(tab);
}

/** Picks the voucher at `index` of the dropdown, as Shoelace reports a pick. */
async function pick(tab: Tab, index: number) {
  select(tab).value = String(index);
  select(tab).dispatchEvent(new Event("sl-change"));
  await settle(tab);
}

async function typeAmount(tab: Tab, value: string) {
  amountInput(tab).value = value;
  amountInput(tab).dispatchEvent(new Event("sl-input"));
  await settle(tab);
}

async function click(tab: Tab, button: Element) {
  (button as HTMLElement).click();
  await settle(tab);
}

/** Opens the tab and the modal, picks the first voucher and types `amount`. */
async function readyToClaim(amount = "250"): Promise<Tab> {
  const tab = await openTab();
  await openModal(tab);
  await pick(tab, 0);
  await typeAmount(tab, amount);
  return tab;
}

beforeEach(() => {
  vi.stubEnv("VITE_VOUCHER_SERVICE_URL", SERVICE);
  vi.clearAllMocks();
  store.emails = new Map([["net-A", "user@example.com"]]);
  chainHolds();
  network.current = { ...NETWORK_A, cellId: [DNA, AGENT] };
  invokeMock.mockReset().mockResolvedValue({
    agent_key: encodeHashToBase64(AGENT),
    dna_hash: encodeHashToBase64(DNA),
    signature: "c2ln",
  });
  createProposalMock.mockReset().mockResolvedValue({ id: "uhCkk_request" });
  fetchMock = vi.fn(async (url: string) => {
    // Shoelace fetches its own icons too; they take nothing from the service's queues.
    if (!url.startsWith(SERVICE)) return { ok: false, status: 404, text: async () => "" };
    const queue = replies[url.endsWith("/list") ? "list" : "claim"];
    const next = queue.length > 1 ? queue.shift()! : queue[0]!;
    if (next === "pending") return new Promise(() => {});
    const answer = await next;
    const json = async () => {
      if (answer.body === undefined) throw new SyntaxError("Unexpected token '<'");
      return answer.body;
    };
    return { ok: answer.status < 400, status: answer.status, json };
  });
  vi.stubGlobal("fetch", fetchMock);
});

const noMigration = migrationUpdateService.state.get();
const unlocked = migrationModeService.state.get();

afterEach(() => {
  document.body.innerHTML = "";
  migrationUpdateService.state.set(noMigration);
  migrationModeService.state.set(unlocked);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the Vouchers tab", () => {
  it("lists each voucher with an amount left: its type, remaining amount in its unit and short id", async () => {
    serve([ok({ vouchers: [voucher("750"), OTHER, voucher("0", [], "cert-3")] })]);
    const tab = await openTab();

    expect(rows(tab)).toEqual([
      ["Presale", "750 HF", "cer..rt-1"],
      ["Presale", "250 HF", "cer..rt-2"],
    ]);
    expect([...tab.panel.shadowRoot.querySelectorAll("th")].map(th => text(th))).toEqual([
      "Type",
      "Balance",
      "Voucher",
    ]);
    expect(text(redeemButton(tab))).toBe("Redeem Voucher");
    expect(redeemButton(tab).querySelector("sl-icon")).toBeNull();
  });

  it("links each short id to the voucher's page, opened in the system browser", async () => {
    const id = "00ca78fc6e5ecd886712ee2e8a1f61fd6d6d7596d24f8ceed3e9a328a4a212af";
    const url = `${SERVICE}/?certid=${id}`;
    serve([ok({ vouchers: [voucher("750", [], id)] })]);
    const tab = await openTab();

    const link = tab.panel.shadowRoot.querySelector("tbody td:last-child a");
    expect(text(link)).toBe("00c..12af");
    expect(link.title).toBe(id);
    expect(link.href).toBe(url);

    const click = new MouseEvent("click", { bubbles: true, cancelable: true, composed: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(openExternalMock).toHaveBeenCalledWith(url);
  });

  it("puts the table in a box that scrolls, with Redeem Voucher pinned below it", async () => {
    serve([ok({ vouchers: [voucher("750"), OTHER] })]);
    const tab = await openTab();

    const box = tab.panel.shadowRoot.querySelector(".table-box");
    const actions = tab.panel.shadowRoot.querySelector(".list-actions");
    expect(box.querySelector("table")).not.toBeNull();
    expect(box.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(actions.firstElementChild).toBe(redeemButton(tab));
    const css = panelCss();
    expect(css).toMatch(
      /:host\s*\{[^}]*display:\s*flex;\s*flex-direction:\s*column;\s*min-height:\s*0/
    );
    expect(css).toMatch(/\.table-box\s*\{[^}]*min-height:\s*0;\s*overflow-y:\s*auto/);
    expect(css).toMatch(/\.list-actions\s*\{[^}]*margin-top:\s*auto/);
  });

  it("names a unit the network does not know by its index", async () => {
    serve([ok({ vouchers: [{ ...voucher("750"), unit_index: "7" }] })]);
    const tab = await openTab();

    expect(rows(tab)).toEqual([["Presale", "750 Unit 7", "cer..rt-1"]]);
  });

  it("shows no claims and no request status", async () => {
    chainHolds(proposalOnChain(REDEEMER, "pay-me:clm-1"));
    serve([ok({ vouchers: [voucher("500", [CLAIM, { ...CLAIM, claim_id: "clm-0" }])] })]);
    const tab = await openTab();

    expect(rows(tab)).toEqual([["Presale", "500 HF", "cer..rt-1"]]);
    expect(panelText(tab)).not.toMatch(/clm-|Claimed|request/i);
  });

  it.each([
    ["no vouchers", []],
    ["only vouchers with nothing left", [voucher("0"), voucher("0.000", [], "cert-2")]],
  ])("says there is nothing to redeem, with no Redeem Voucher, for %s", async (_, vouchers) => {
    serve([ok({ vouchers })]);
    const tab = await openTab();

    expect(panelText(tab)).toBe("You have no vouchers to redeem.");
    expect(redeemButton(tab)).toBeNull();
  });

  it("shows loading until the list answers", async () => {
    serve(["pending"]);
    const tab = await openTab();

    expect(tab.panel.shadowRoot.querySelector("sl-spinner")).not.toBeNull();
    expect(panelText(tab)).toBe("Loading...");
  });

  it("loads the list each time the tab opens", async () => {
    serve([ok({ vouchers: [voucher("750")] }), ok({ vouchers: [voucher("500")] })]);
    const tab = await openTab();
    await reopen(tab);

    expect(requests("list")).toHaveLength(2);
    expect(rows(tab)).toEqual([["Presale", "500 HF", "cer..rt-1"]]);
  });

  it("shows a list the service refused as an error with Retry, which loads it again", async () => {
    serve([
      failure(401, "invalid_signature", "The request's signature does not verify"),
      ok({ vouchers: [voucher("750")] }),
    ]);
    const tab = await openTab();
    expect(text(tab.panel.shadowRoot.querySelector(".inline-danger"))).toBe(
      "The request's signature does not verify"
    );
    expect(offlineNotice(tab)).toBeNull();
    expect(redeemButton(tab)).toBeNull();

    await click(tab, retryButton(tab));

    expect(rows(tab)).toEqual([["Presale", "750 HF", "cer..rt-1"]]);
  });

  it.each([
    ["the service cannot be reached", noAnswer],
    ["the service answers it is unavailable", () => failure(503, "unavailable", "Down for now")],
  ])(
    "says no voucher service is online yet, with no error, when %s, and Check again loads the list",
    async (_, reply) => {
      serve([reply(), ok({ vouchers: [voucher("750")] })]);
      const tab = await openTab();

      expect(text(offlineNotice(tab))).toBe("No voucher service online yet Check again");
      expect(offlineNotice(tab).querySelector('sl-icon[name="cloud_off"]')).not.toBeNull();
      expect(
        tab.panel.shadowRoot.querySelector('.inline-danger, sl-icon[name="warning"]')
      ).toBeNull();
      expect(retryButton(tab)).toBeNull();

      await click(tab, offlineNotice(tab).querySelector("sl-button"));

      expect(requests("list")).toHaveLength(2);
      expect(rows(tab)).toEqual([["Presale", "750 HF", "cer..rt-1"]]);
    }
  );

  it.each([502, 503, 504])(
    "says no voucher service is online yet for a proxy's %i with no answer of the service's own",
    async status => {
      serve([proxyPage(status)]);
      const tab = await openTab();

      expect(text(offlineNotice(tab))).toBe("No voucher service online yet Check again");
      expect(tab.panel.shadowRoot.querySelector(".inline-danger")).toBeNull();
    }
  );

  it("shows a 500 with no answer of the service's own as an error, with Retry", async () => {
    serve([proxyPage(500)]);
    const tab = await openTab();

    expect(text(tab.panel.shadowRoot.querySelector(".inline-danger"))).toBe("HTTP 500");
    expect(retryButton(tab)).not.toBeNull();
    expect(offlineNotice(tab)).toBeNull();
  });

  it("says a value network that is not open, with Retry", async () => {
    network.current = undefined;
    serve([ok({ vouchers: [] })]);
    const tab = await openTab();

    expect(panelText(tab)).toBe("This value network is not open Retry");
    expect(requests("list")).toEqual([]);
  });

  it("keeps the email that is not verified in the prompt, and says so under the field with no icon", async () => {
    serve([failure(403, "email_not_verified", "Not verified for this agent")]);
    const tab = await openTab();

    expect(emailInput(tab).value).toBe("user@example.com");
    expect(text(emailMessage(tab))).toBe(UNVERIFIED);
    expect(tab.panel.shadowRoot.querySelector('sl-icon[name="warning"]')).toBeNull();
    expect(saveButton(tab).hasAttribute("disabled")).toBe(false);
    expect(retryButton(tab)).toBeNull();
    expect(panelText(tab)).not.toContain("Not verified for this agent");
  });

  it("saves a corrected email in place of the saved one once the service lists vouchers for it", async () => {
    serve([
      failure(403, "email_not_verified", "Not verified for this agent"),
      ok({ vouchers: [voucher("750")] }),
    ]);
    const tab = await openTab();

    await typeEmail(tab, " Right@Example.com");

    expect(requests("list").map(body => body.email)).toEqual([
      "user@example.com",
      "right@example.com",
    ]);
    expect(store.emails.get("net-A")).toBe("right@example.com");
    expect(rows(tab)).toEqual([["Presale", "750 HF", "cer..rt-1"]]);
  });

  it("keeps the saved email while a correction is not verified either, and holds the typed one", async () => {
    serve([failure(403, "email_not_verified", "Not verified for this agent")]);
    const tab = await openTab();

    await typeEmail(tab, "other@example.com");

    expect(store.emails.get("net-A")).toBe("user@example.com");
    expect(voucherDB.saveEmail).not.toHaveBeenCalled();
    expect(emailInput(tab).value).toBe("other@example.com");
    expect(text(emailMessage(tab))).toBe(UNVERIFIED);
  });

  it("keeps an email saved at join that the service answers as not verified", async () => {
    serve([failure(403, "email_not_verified", "Not verified for this agent")]);
    await openTab();

    expect(store.emails.get("net-A")).toBe("user@example.com");
    expect(voucherDB.saveEmail).not.toHaveBeenCalled();
  });

  it("asks for the email when none is saved, and saves it once the service lists vouchers for it", async () => {
    store.emails.delete("net-A");
    serve([ok({ vouchers: [voucher("750")] })]);
    const tab = await openTab();
    expect(requests("list")).toEqual([]);
    expect(panelText(tab)).toContain("Enter the email address where you received your vouchers.");
    expect(emailInput(tab).value).toBe("");
    expect(emailMessage(tab)).toBeNull();

    await typeEmail(tab, "  User@Example.com ");

    expect(requests("list")).toMatchObject([{ email: "user@example.com" }]);
    expect(voucherDB.saveEmail).toHaveBeenCalledWith("net-A", "user@example.com");
    expect(callOrder("list")).toBeLessThan(
      vi.mocked(voucherDB.saveEmail).mock.invocationCallOrder[0]!
    );
    expect(rows(tab)).toEqual([["Presale", "750 HF", "cer..rt-1"]]);
  });

  it("offers Save only for an email with an @", async () => {
    store.emails.delete("net-A");
    serve([ok({ vouchers: [] })]);
    const tab = await openTab();
    const save = () => tab.panel.shadowRoot.querySelector("form sl-button");
    expect(save().hasAttribute("disabled")).toBe(true);

    emailInput(tab).value = "user.example.com";
    emailInput(tab).dispatchEvent(new Event("sl-input"));
    await settle(tab);

    expect(save().hasAttribute("disabled")).toBe(true);
  });

  it.each([
    ["not verified", failure(403, "email_not_verified", "Not verified for this agent")],
    ["any other failure", failure(503, "unavailable", "Try again later")],
  ])(
    "keeps a typed email the service answers as %s unsaved, and asks again next time",
    async (_, reply) => {
      store.emails.delete("net-A");
      serve([reply]);
      const tab = await openTab();

      await typeEmail(tab, "typo@example.com");
      expect(voucherDB.saveEmail).not.toHaveBeenCalled();

      await reopen(tab);
      expect(emailInput(tab)).not.toBeNull();
    }
  );

  it("asks for the email on a network that has none, though another has one, and keeps each", async () => {
    network.current = { ...NETWORK_B, cellId: [DNA, AGENT] };
    serve([ok({ vouchers: [] })]);
    const tab = await openTab();
    expect(emailInput(tab)).not.toBeNull();

    await typeEmail(tab, "Bea@Example.com");
    expect(voucherDB.saveEmail).toHaveBeenCalledWith("net-B", "bea@example.com");

    network.current = { ...NETWORK_A, cellId: [DNA, AGENT] };
    await reopen(tab);

    expect(requests("list").map(body => body.email)).toEqual([
      "bea@example.com",
      "user@example.com",
    ]);
  });

  it("drops a list answered after the tab opened again", async () => {
    const first = held();
    serve([first.reply, ok({ vouchers: [voucher("500")] })]);
    const tab = await openTab();
    await reopen(tab);

    first.answer({ status: 200, body: { vouchers: [voucher("750")] } });
    await settle(tab);

    expect(rows(tab)).toEqual([["Presale", "500 HF", "cer..rt-1"]]);
  });
});

describe("the Vouchers tab reloading under a list", () => {
  /** Claims 250 of cert-1 and closes on the success screen, which reloads the list. */
  async function claimAndClose(): Promise<Tab> {
    chainHolds(proposalOnChain(REDEEMER, "pay-me:clm-1"));
    const tab = await readyToClaim();
    await click(tab, claimButton(tab));
    await click(tab, claimButton(tab));
    return tab;
  }

  it("keeps the table on screen until the new list arrives", async () => {
    const next = held();
    serve(
      [ok({ vouchers: [voucher("750"), OTHER] }), next.reply],
      [ok({ claim: CLAIM, voucher: voucher("500", [CLAIM]) })]
    );
    const tab = await claimAndClose();

    expect(requests("list")).toHaveLength(2);
    expect(tab.panel.shadowRoot.querySelector("sl-spinner")).toBeNull();
    expect(rows(tab)).toEqual([
      ["Presale", "500 HF", "cer..rt-1"],
      ["Presale", "250 HF", "cer..rt-2"],
    ]);

    next.answer({ status: 200, body: { vouchers: [voucher("500", [CLAIM])] } });
    await settle(tab);

    expect(rows(tab)).toEqual([["Presale", "500 HF", "cer..rt-1"]]);
  });

  it.each([
    ["an unavailable service", failure(503, "unavailable", "Try again later"), SERVICE_UNAVAILABLE],
    ["any other failure", failure(500, "internal", "Something broke"), "Something broke"],
  ])(
    "keeps the table and says under the button why the reload failed, for %s, until a reload succeeds",
    async (_, reply, said) => {
      serve(
        [ok({ vouchers: [voucher("750")] }), reply, ok({ vouchers: [voucher("400")] })],
        [ok({ claim: CLAIM, voucher: voucher("500", [CLAIM]) })]
      );
      const tab = await claimAndClose();

      const message = tab.panel.shadowRoot.querySelector(".list-actions .inline-danger");
      expect(text(message)).toBe(said);
      expect(
        redeemButton(tab).compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      expect(rows(tab)).toEqual([["Presale", "500 HF", "cer..rt-1"]]);
      expect(redeemButton(tab)).not.toBeNull();
      expect(retryButton(tab)).toBeNull();

      void tab.session.reload();
      await settle(tab);

      expect(tab.panel.shadowRoot.querySelector(".inline-danger")).toBeNull();
      expect(rows(tab)).toEqual([["Presale", "400 HF", "cer..rt-1"]]);
    }
  );
});

describe("the payment requests the tab sends by itself", () => {
  it.each([
    ["no proposal", []],
    ["a proposal to another agent", [proposalOnChain(agentKey(6), "pay-me:clm-1")]],
    ["a proposal with another note", [proposalOnChain(REDEEMER, "pay-me:clm-2")]],
  ])(
    "sends an open claim's request when the chain holds %s, and shows nothing of it",
    async (_, chain) => {
      chainHolds(...chain);
      serve([ok({ vouchers: [voucher("500", [CLAIM])] })]);
      const tab = await openTab();

      expect(createProposalMock).toHaveBeenCalledOnce();
      expect(createProposalMock).toHaveBeenCalledWith({ "0": "250" }, REDEEMER, "pay-me:clm-1");
      expect(rows(tab)).toEqual([["Presale", "500 HF", "cer..rt-1"]]);
    }
  );

  it("sends the request of an open claim on a voucher with nothing left, which is not listed", async () => {
    serve([ok({ vouchers: [voucher("0", [CLAIM])] })]);
    const tab = await openTab();

    expect(createProposalMock).toHaveBeenCalledWith({ "0": "250" }, REDEEMER, "pay-me:clm-1");
    expect(panelText(tab)).toBe("You have no vouchers to redeem.");
  });

  it("sends nothing for a claim whose proposal the chain holds, found on a later page", async () => {
    getHistoryMock
      .mockReset()
      .mockResolvedValueOnce({ items: [], lastChunkId: 40, endOfDataReached: false })
      .mockResolvedValueOnce({
        items: [proposalOnChain(REDEEMER, "pay-me:clm-1")],
        lastChunkId: 0,
        endOfDataReached: true,
      });
    serve([ok({ vouchers: [voucher("500", [CLAIM])] })]);
    await openTab();

    expect(createProposalMock).not.toHaveBeenCalled();
    expect(getHistoryMock).toHaveBeenLastCalledWith({ per_page: 100, high_boundary: 40 });
  });

  it.each([
    ["no claims", [voucher("750"), OTHER]],
    ["only a paid claim", [voucher("500", [{ ...CLAIM, status: "paid" }])]],
  ])("reads no chain and sends nothing when the list has %s", async (_, vouchers) => {
    serve([ok({ vouchers })]);
    await openTab();

    expect(getHistoryMock).not.toHaveBeenCalled();
    expect(createProposalMock).not.toHaveBeenCalled();
  });

  it("sends nothing while the chain cannot be read, and logs why", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    getHistoryMock.mockReset().mockRejectedValue(new Error("conductor not up"));
    serve([ok({ vouchers: [voucher("500", [CLAIM])] })]);
    const tab = await openTab();

    expect(createProposalMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    expect(rows(tab)).toEqual([["Presale", "500 HF", "cer..rt-1"]]);
  });

  it("reads the chain afresh before each send, and sends nothing it now finds there", async () => {
    const second = { ...CLAIM, claim_id: "clm-2", payload: "pay-me:clm-2" };
    getHistoryMock
      .mockReset()
      .mockResolvedValueOnce({ items: [], lastChunkId: 0, endOfDataReached: true })
      .mockResolvedValue({
        items: [
          proposalOnChain(REDEEMER, "pay-me:clm-1"),
          proposalOnChain(REDEEMER, "pay-me:clm-2"),
        ],
        lastChunkId: 0,
        endOfDataReached: true,
      });
    serve([ok({ vouchers: [voucher("250", [CLAIM, second])] })]);
    await openTab();

    expect(createProposalMock.mock.calls.map(call => call[2])).toEqual(["pay-me:clm-1"]);
    expect(getHistoryMock).toHaveBeenCalledTimes(2);
  });

  it("sends the open claims' requests one at a time, in list order", async () => {
    const second = { ...CLAIM, claim_id: "clm-2", payload: "pay-me:clm-2" };
    serve([ok({ vouchers: [voucher("500", [CLAIM]), { ...OTHER, claims: [second] }] })]);
    let finishFirst!: () => void;
    createProposalMock.mockImplementationOnce(
      () => new Promise(resolve => (finishFirst = () => resolve({ id: "uhCkk-1" })))
    );
    const tab = await openTab();
    expect(createProposalMock).toHaveBeenCalledOnce();

    finishFirst();
    await settle(tab);

    expect(createProposalMock.mock.calls.map(call => call[2])).toEqual([
      "pay-me:clm-1",
      "pay-me:clm-2",
    ]);
  });

  it("tries a request that fails once a load, logs it, shows nothing, and tries again on the next", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    serve([ok({ vouchers: [voucher("500", [CLAIM])] })]);
    createProposalMock.mockRejectedValue(new Error("conductor busy"));
    const tab = await openTab();
    await settle(tab);

    expect(createProposalMock).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      "[vouchers] The payment request for cert-1 was not sent:",
      expect.any(Error)
    );
    expect(panelText(tab)).not.toContain("conductor busy");

    await reopen(tab);
    expect(createProposalMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a migration is required", requireMigration],
    ["the migration lock is on", lockForMigration],
  ])(
    "sends nothing while %s, and sends it on the next load once it is over",
    async (_, migrate) => {
      serve([ok({ vouchers: [voucher("500", [CLAIM])] })]);
      migrate();
      const tab = await openTab();

      expect(createProposalMock).not.toHaveBeenCalled();
      expect(getHistoryMock).not.toHaveBeenCalled();

      migrationUpdateService.state.set(noMigration);
      migrationModeService.state.set(unlocked);
      await reopen(tab);
      expect(createProposalMock).toHaveBeenCalledWith({ "0": "250" }, REDEEMER, "pay-me:clm-1");
    }
  );

  it.each([
    ["more than the voucher was issued for", { amount: "1001" }],
    ["an amount that is not canonical", { amount: "1e3" }],
    ["no payload", { payload: "" }],
  ])("sends nothing for a claim with %s, and logs why", async (_, change) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    serve([ok({ vouchers: [voucher("500", [{ ...CLAIM, ...change }])] })]);
    await openTab();

    expect(createProposalMock).not.toHaveBeenCalled();
    expect(String(warn.mock.calls[0]?.[1])).toContain("did not match the claim");
  });
});

describe("Redeem Voucher", () => {
  it("opens from the tab with no voucher picked, Amount disabled and Claim disabled", async () => {
    serve([ok({ vouchers: [voucher("750"), OTHER] })]);
    const tab = await openTab();
    await openModal(tab);

    expect(tab.modal.isOpen).toBe(true);
    expect(text(modalRoot(tab).querySelector("[slot=label]"))).toBe(
      "Redeem Voucher Claim an amount from one of your vouchers."
    );
    expect(select(tab).value).toBe("");
    expect(amountInput(tab).hasAttribute("disabled")).toBe(true);
    expect(maxButton(tab).hasAttribute("disabled")).toBe(true);
    expect(claimButton(tab).hasAttribute("disabled")).toBe(true);
    expect(modalRoot(tab).querySelector(".form-text")).toBeNull();
  });

  it("offers each listed voucher with its id, type and remaining amount", async () => {
    serve([ok({ vouchers: [voucher("750"), voucher("0", [], "cert-0"), OTHER] })]);
    const tab = await openTab();
    await openModal(tab);

    expect([...modalRoot(tab).querySelectorAll("sl-option")].map(option => text(option))).toEqual([
      "Presale · 750 HF · cer..rt-1",
      "Presale · 250 HF · cer..rt-2",
    ]);
  });

  it("enables Amount once a voucher is picked, starting at 0 with Claim disabled", async () => {
    serve([ok({ vouchers: [voucher("750"), OTHER] })]);
    const tab = await openTab();
    await openModal(tab);

    await pick(tab, 1);

    expect(amountInput(tab).hasAttribute("disabled")).toBe(false);
    expect(amountInput(tab).value).toBe("0");
    expect(text(modalRoot(tab).querySelector(".unit"))).toBe("HF");
    expect(text(modalRoot(tab).querySelector(".form-text"))).toBe("Balance: 250 HF");
    expect(claimButton(tab).hasAttribute("disabled")).toBe(true);
    // The text the select shows for the picked voucher, whitespace and all.
    expect(modalRoot(tab).querySelectorAll("sl-option")[1].getTextLabel()).toBe(
      "Presale · 250 HF · cer..rt-2"
    );
  });

  it("fills the voucher's remaining amount on Max", async () => {
    serve([ok({ vouchers: [voucher("750.5")] })]);
    const tab = await openTab();
    await openModal(tab);
    await pick(tab, 0);

    await click(tab, maxButton(tab));

    expect(amountInput(tab).value).toBe("750.5");
    expect(claimButton(tab).hasAttribute("disabled")).toBe(false);
  });

  it("starts again at 0 when another voucher is picked", async () => {
    serve([ok({ vouchers: [voucher("750"), OTHER] })]);
    const tab = await readyToClaim("100");

    await pick(tab, 1);

    expect(amountInput(tab).value).toBe("0");
  });

  it.each(["0", "0.000", "750.000001", "751", "-1", "", "0250", "1e2"])(
    "offers no Claim for %j of 750 remaining, and sends none",
    async amount => {
      serve([ok({ vouchers: [voucher("750")] })]);
      const tab = await readyToClaim(amount);

      expect(claimButton(tab).hasAttribute("disabled")).toBe(true);
      await click(tab, claimButton(tab));

      expect(requests("claim")).toEqual([]);
    }
  );

  it.each(["750", "0.01"])("offers Claim for %j of 750 remaining", async amount => {
    serve([ok({ vouchers: [voucher("750")] })]);
    const tab = await readyToClaim(amount);

    expect(claimButton(tab).hasAttribute("disabled")).toBe(false);
  });

  it("claims nothing, and stays usable, while the migration lock is on", async () => {
    serve([ok({ vouchers: [voucher("750")] })]);
    const tab = await readyToClaim();
    lockForMigration();

    await click(tab, claimButton(tab));

    expect(requests("claim")).toEqual([]);
    expect(claimButton(tab).hasAttribute("loading")).toBe(false);
  });

  it("shows the migration pause instead of its form, and claims nothing even when called", async () => {
    serve([ok({ vouchers: [voucher("750")] })]);
    const tab = await readyToClaim();
    requireMigration();
    await settle(tab);

    expect(text(modalRoot(tab).querySelector('[data-testid="unyt-migration-paused"]'))).toContain(
      "All infrastructure agents have closed their chains on this version. Vouchers will be redeemable after you migrate to the new app."
    );
    expect(select(tab)).toBeNull();

    await tab.modal._claim();
    await settle(tab);
    expect(requests("claim")).toEqual([]);
  });

  it("claims first, then requests payment with the claim's payload, and says Claim submitted", async () => {
    serve(
      [ok({ vouchers: [voucher("750")] })],
      [ok({ claim: CLAIM, voucher: voucher("500", [CLAIM]) })]
    );
    const tab = await readyToClaim();

    await click(tab, claimButton(tab));

    expect(requests("claim")).toMatchObject([{ voucher_id: "cert-1", amount: "250" }]);
    expect(createProposalMock).toHaveBeenCalledOnce();
    expect(createProposalMock).toHaveBeenCalledWith({ "0": "250" }, REDEEMER, "pay-me:clm-1");
    expect(callOrder("claim")).toBeLessThan(createProposalMock.mock.invocationCallOrder[0]!);
    expect(text(notice(tab))).toBe("Claim submitted 250 HF from cert-1");
    expect(notice(tab).querySelector('sl-icon[name="check_circle"]')).not.toBeNull();
    expect(text(modalRoot(tab).querySelector("[slot=label]"))).toBe("Redeem Voucher");
    expect(text(claimButton(tab))).toBe("Close");
    expect(select(tab)).toBeNull();
  });

  it("closes on Close and loads the list again, once", async () => {
    serve(
      [ok({ vouchers: [voucher("750")] }), ok({ vouchers: [voucher("500", [CLAIM])] })],
      [ok({ claim: CLAIM, voucher: voucher("500", [CLAIM]) })]
    );
    chainHolds(proposalOnChain(REDEEMER, "pay-me:clm-1"));
    const tab = await readyToClaim();
    await click(tab, claimButton(tab));

    await click(tab, claimButton(tab));

    expect(tab.modal.isOpen).toBe(false);
    expect(requests("list")).toHaveLength(2);
    expect(rows(tab)).toEqual([["Presale", "500 HF", "cer..rt-1"]]);
    expect(createProposalMock).toHaveBeenCalledOnce();
  });

  it("loads the list when it was closed while the claim ran", async () => {
    const claim = held();
    serve([ok({ vouchers: [voucher("750")] }), ok({ vouchers: [voucher("500")] })], [claim.reply]);
    const tab = await readyToClaim();
    await click(tab, claimButton(tab));

    modalRoot(tab).querySelector("sl-dialog").hide();
    await settle(tab);
    expect(tab.modal.isOpen).toBe(false);
    expect(requests("list")).toHaveLength(1);

    claim.answer({ status: 200, body: { claim: CLAIM, voucher: voucher("500", [CLAIM]) } });
    await settle(tab);
    expect(requests("list")).toHaveLength(2);
  });

  it("closes with no reload when it claimed nothing", async () => {
    serve([ok({ vouchers: [voucher("750")] })]);
    const tab = await openTab();
    await openModal(tab);

    modalRoot(tab).querySelector("sl-dialog").hide();
    await settle(tab);

    expect(tab.modal.isOpen).toBe(false);
    expect(requests("list")).toHaveLength(1);
  });

  it("disables the form while the claim runs", async () => {
    serve([ok({ vouchers: [voucher("750")] })], ["pending"]);
    const tab = await readyToClaim();

    await click(tab, claimButton(tab));

    expect(claimButton(tab).hasAttribute("loading")).toBe(true);
    expect(claimButton(tab).hasAttribute("disabled")).toBe(true);
    expect(select(tab).hasAttribute("disabled")).toBe(true);
    expect(amountInput(tab).hasAttribute("disabled")).toBe(true);
    expect(maxButton(tab).hasAttribute("disabled")).toBe(true);
  });

  it("says Claim submitted for a claim the service answers as already paid, and never pays it", async () => {
    const paid = { ...CLAIM, status: "paid" };
    serve(
      [ok({ vouchers: [voucher("750")] })],
      [ok({ claim: paid, voucher: voucher("500", [paid]) })]
    );
    const tab = await readyToClaim();

    await click(tab, claimButton(tab));

    expect(createProposalMock).not.toHaveBeenCalled();
    expect(text(notice(tab))).toBe("Claim submitted 250 HF from cert-1");
  });

  it("shows why a claim failed, keeps the form, and retries with the same request_id", async () => {
    serve(
      [ok({ vouchers: [voucher("750")] })],
      [
        failure(500, "internal", "Try again later"),
        ok({ claim: CLAIM, voucher: voucher("500", [CLAIM]) }),
      ]
    );
    const tab = await readyToClaim();

    await click(tab, claimButton(tab));
    expect(modalError(tab)).toBe("Try again later");
    expect(claimButton(tab).hasAttribute("disabled")).toBe(false);
    expect(createProposalMock).not.toHaveBeenCalled();
    expect(amountInput(tab).value).toBe("250");

    await click(tab, claimButton(tab));

    const [first, retry] = requests("claim");
    expect(retry.request_id).toBe(first.request_id);
    expect(createProposalMock).toHaveBeenCalledOnce();
    expect(modalError(tab)).toBeUndefined();
  });

  it("claims a changed amount under a new request_id", async () => {
    serve([ok({ vouchers: [voucher("750")] })], [failure(500, "internal", "Try again later")]);
    const tab = await readyToClaim();

    await click(tab, claimButton(tab));
    await typeAmount(tab, "100");
    await click(tab, claimButton(tab));

    const [first, changed] = requests("claim");
    expect(changed.amount).toBe("100");
    expect(changed.request_id).not.toBe(first.request_id);
  });

  it("claims the same amount again under a new request_id once the first claim is granted", async () => {
    const second = { ...CLAIM, claim_id: "clm-2", payload: "pay-me:clm-2" };
    serve(
      [ok({ vouchers: [voucher("750")] }), ok({ vouchers: [voucher("500", [CLAIM])] })],
      [
        ok({ claim: CLAIM, voucher: voucher("500", [CLAIM]) }),
        ok({ claim: second, voucher: voucher("250", [CLAIM, second]) }),
      ]
    );
    chainHolds(proposalOnChain(REDEEMER, "pay-me:clm-1"));
    const tab = await readyToClaim();
    await click(tab, claimButton(tab));
    await click(tab, claimButton(tab));

    await openModal(tab);
    await pick(tab, 0);
    await typeAmount(tab, "250");
    await click(tab, claimButton(tab));

    const [first, again] = requests("claim");
    expect(again.amount).toBe(first.amount);
    expect(again.request_id).not.toBe(first.request_id);
    expect(text(notice(tab))).toBe("Claim submitted 250 HF from cert-1");
  });

  it("takes a new request_id after the service says the old one was reused", async () => {
    serve(
      [ok({ vouchers: [voucher("750")] })],
      [failure(409, "request_id_reused", "Used for another claim")]
    );
    const tab = await readyToClaim();

    await click(tab, claimButton(tab));
    await click(tab, claimButton(tab));

    const [first, second] = requests("claim");
    expect(second.request_id).not.toBe(first.request_id);
  });

  it.each(["unknown_voucher", "voucher_canceled", "exceeds_remaining"])(
    "loads the list again after %s, in the tab and the modal",
    async code => {
      serve(
        [ok({ vouchers: [voucher("750"), OTHER] }), ok({ vouchers: [OTHER] })],
        [failure(409, code, "The voucher changed")]
      );
      const tab = await readyToClaim();

      await click(tab, claimButton(tab));

      expect(requests("list")).toHaveLength(2);
      expect(modalError(tab)).toBe("The voucher changed");
      expect(rows(tab)).toEqual([["Presale", "250 HF", "cer..rt-2"]]);
      expect([...modalRoot(tab).querySelectorAll("sl-option")].map(o => text(o))).toEqual([
        "Presale · 250 HF · cer..rt-2",
      ]);
      expect(select(tab).value).toBe("");
      expect(amountInput(tab).hasAttribute("disabled")).toBe(true);
    }
  );

  it("closes, and the tab says the email is not verified, when a claim is answered so", async () => {
    serve(
      [ok({ vouchers: [voucher("750")] })],
      [failure(403, "email_not_verified", "Not verified for this agent")]
    );
    const tab = await readyToClaim();

    await click(tab, claimButton(tab));

    expect(tab.modal.isOpen).toBe(false);
    expect(emailInput(tab).value).toBe("user@example.com");
    expect(text(emailMessage(tab))).toBe(UNVERIFIED);
    expect(createProposalMock).not.toHaveBeenCalled();
  });

  /** A claim the service grants, whose payment request fails once. */
  async function claimUnsent(lists: Reply[] = [ok({ vouchers: [voucher("750")] })]): Promise<Tab> {
    serve(lists, [ok({ claim: CLAIM, voucher: voucher("500", [CLAIM]) })]);
    createProposalMock.mockRejectedValueOnce(new Error("source chain head moved"));
    const tab = await readyToClaim();
    await click(tab, claimButton(tab));
    return tab;
  }

  it("says Claim failed when a granted claim's request fails, and offers Retry with the claim locked", async () => {
    const tab = await claimUnsent();

    expect(modalError(tab)).toBe("Claim failed.");
    expect(text(claimButton(tab))).toBe("Retry");
    expect(notice(tab)).toBeNull();
    expect(select(tab).hasAttribute("disabled")).toBe(true);
    expect(amountInput(tab).hasAttribute("disabled")).toBe(true);
    expect(amountInput(tab).value).toBe("250");
    expect(text(modalRoot(tab).querySelector(".form-text"))).toBe("Balance: 500 HF");
    expect(rows(tab)).toEqual([["Presale", "500 HF", "cer..rt-1"]]);
    expect(createProposalMock).toHaveBeenCalledOnce();
  });

  it("sends the same payment request again on Retry, never claims again, and says Claim submitted", async () => {
    const tab = await claimUnsent();

    await click(tab, claimButton(tab));

    expect(requests("claim")).toHaveLength(1);
    expect(createProposalMock).toHaveBeenCalledTimes(2);
    expect(createProposalMock.mock.calls[1]).toEqual([{ "0": "250" }, REDEEMER, "pay-me:clm-1"]);
    expect(text(notice(tab))).toBe("Claim submitted 250 HF from cert-1");
  });

  it("says Claim failed again when Retry fails, and still offers Retry", async () => {
    const tab = await claimUnsent();
    createProposalMock.mockRejectedValueOnce(new Error("conductor busy"));

    await click(tab, claimButton(tab));

    expect(modalError(tab)).toBe("Claim failed.");
    expect(text(claimButton(tab))).toBe("Retry");
    expect(requests("claim")).toHaveLength(1);
  });

  it("sends nothing on Retry when the chain already holds the request, and says Claim submitted", async () => {
    const tab = await claimUnsent();
    chainHolds(proposalOnChain(REDEEMER, "pay-me:clm-1"));

    await click(tab, claimButton(tab));

    expect(createProposalMock).toHaveBeenCalledOnce();
    expect(text(notice(tab))).toBe("Claim submitted 250 HF from cert-1");
  });

  it("leaves an unsent request to the background send when it closes", async () => {
    const tab = await claimUnsent([
      ok({ vouchers: [voucher("750")] }),
      ok({ vouchers: [voucher("500", [CLAIM])] }),
    ]);

    modalRoot(tab).querySelector("sl-dialog").hide();
    await settle(tab);

    expect(requests("list")).toHaveLength(2);
    expect(createProposalMock).toHaveBeenCalledTimes(2);
    expect(createProposalMock.mock.calls[1]).toEqual([{ "0": "250" }, REDEEMER, "pay-me:clm-1"]);
    expect(requests("claim")).toHaveLength(1);
  });

  it.each([
    ["no answer", noAnswer],
    ["unavailable", () => failure(503, "unavailable", "Down for now")],
    ["a proxy's 502", () => proxyPage(502)],
  ])(
    "says the service is unavailable after a claim with %s, and holds Claim until the amount changes",
    async (_, reply) => {
      serve([ok({ vouchers: [voucher("750")] })], [reply()]);
      const tab = await readyToClaim();

      await click(tab, claimButton(tab));

      expect(modalError(tab)).toBe(SERVICE_UNAVAILABLE);
      expect(claimButton(tab).hasAttribute("disabled")).toBe(true);

      await typeAmount(tab, "200");

      expect(modalError(tab)).toBeUndefined();
      expect(claimButton(tab).hasAttribute("disabled")).toBe(false);
    }
  );

  it("holds Claim after an unavailable service until the alert is dismissed", async () => {
    serve([ok({ vouchers: [voucher("750")] })], [failure(503, "unavailable", "Down for now")]);
    const tab = await readyToClaim();
    await click(tab, claimButton(tab));

    await modalRoot(tab).querySelector("sl-alert").hide();
    await settle(tab);

    expect(modalError(tab)).toBeUndefined();
    expect(claimButton(tab).hasAttribute("disabled")).toBe(false);
  });

  it("holds Claim after an unavailable service until another voucher is picked", async () => {
    serve([ok({ vouchers: [voucher("750"), OTHER] })], [failure(503, "unavailable", "Down")]);
    const tab = await readyToClaim();
    await click(tab, claimButton(tab));

    await pick(tab, 1);

    expect(modalError(tab)).toBeUndefined();
    await typeAmount(tab, "100");

    expect(modalError(tab)).toBeUndefined();
    expect(claimButton(tab).hasAttribute("disabled")).toBe(false);
  });

  it("repeats the request_id of a claim the service did not answer", async () => {
    serve(
      [ok({ vouchers: [voucher("750")] })],
      [failure(503, "unavailable", "Down"), ok({ claim: CLAIM, voucher: voucher("500", [CLAIM]) })]
    );
    const tab = await readyToClaim();
    await click(tab, claimButton(tab));
    await modalRoot(tab).querySelector("sl-alert").hide();
    await settle(tab);

    await click(tab, claimButton(tab));

    const [first, retry] = requests("claim");
    expect(retry.request_id).toBe(first.request_id);
  });

  it("waits for a background send to finish, and leaves its own failed request to the next load", async () => {
    const earlier = { ...CLAIM, claim_id: "clm-0", payload: "pay-me:clm-0" };
    serve(
      [ok({ vouchers: [voucher("750"), { ...OTHER, claims: [earlier] }] })],
      [ok({ claim: CLAIM, voucher: voucher("500", [CLAIM]) })]
    );
    let finishEarlier!: () => void;
    createProposalMock
      .mockImplementationOnce(
        () => new Promise(resolve => (finishEarlier = () => resolve({ id: "uhCkk-0" })))
      )
      .mockRejectedValueOnce(new Error("source chain head moved"));
    const tab = await readyToClaim();

    await click(tab, claimButton(tab));
    expect(requests("claim")).toEqual([]);

    finishEarlier();
    await settle(tab);

    expect(createProposalMock.mock.calls.map(call => call[2])).toEqual([
      "pay-me:clm-0",
      "pay-me:clm-1",
    ]);
    expect(modalError(tab)).toBe("Claim failed.");
  });

  describe("an answer to a claim that is not the claim asked for", () => {
    /** The claim answer the service should give for 250 of cert-1, with `change` applied. */
    const answer = (change: (claim: any, voucher: any) => void) => {
      const claim: any = { ...CLAIM };
      const updated: any = voucher("500", [claim]);
      change(claim, updated);
      return ok({ claim, voucher: updated });
    };

    /** The claim answer for 250 of cert-1, its voucher listing that claim with `change` applied. */
    const listing = (change: Record<string, string>) =>
      ok({ claim: CLAIM, voucher: voucher("500", [{ ...CLAIM, ...change }]) });

    it.each([
      ["names another voucher", answer((_, v) => (v.id = "cert-2"))],
      ["claims more than asked", answer(c => (c.amount = "300"))],
      ["claims 1e3", answer(c => (c.amount = "1e3"))],
      ["claims -5", answer(c => (c.amount = "-5"))],
      ["claims ' 5'", answer(c => (c.amount = " 5"))],
      ["claims 250 as 0250", answer(c => (c.amount = "0250"))],
      ["claims 250 as 2.5e2", answer(c => (c.amount = "2.5e2"))],
      ["names another unit", answer((_, v) => (v.unit_index = "1"))],
      ["names another payer agent", answer((_, v) => (v.payer_agent = agentKey(6)))],
      ["names a malformed agent", answer((_, v) => (v.payer_agent = "uhCAk_redeemer"))],
      ["carries no payload", answer(c => (c.payload = ""))],
      ["grows the remaining amount", answer((_, v) => (v.remaining = "800"))],
      ["has a claim with an amount that is a number", answer(c => (c.amount = 250))],
      ["has no voucher", ok({ claim: CLAIM })],
      ["is not an object", ok("claimed")],
      ["lists the claim under another id", listing({ claim_id: "clm-9" })],
      ["lists the claim with another payload", listing({ payload: "pay-me:clm-9" })],
      ["lists the claim with another amount", listing({ amount: "300" })],
      ["lists the claim with an amount that is not a decimal", listing({ amount: "lots" })],
      ["lists the claim as paid", listing({ status: "paid" })],
      ["does not list the claim on its voucher", ok({ claim: CLAIM, voucher: voucher("500") })],
    ])("sends no payment request when it %s, and says why", async (_, reply) => {
      serve([ok({ vouchers: [voucher("750")] })], [reply]);
      const tab = await readyToClaim();

      await click(tab, claimButton(tab));

      expect(createProposalMock).not.toHaveBeenCalled();
      expect(modalError(tab)).toMatch(/did not match the claim|reply is unreadable/);
    });

    it("pays a claim its voucher lists with the same amount written another way", async () => {
      serve([ok({ vouchers: [voucher("750")] })], [listing({ amount: "250.00" })]);
      const tab = await readyToClaim();

      await click(tab, claimButton(tab));

      expect(createProposalMock).toHaveBeenCalledWith({ "0": "250" }, REDEEMER, "pay-me:clm-1");
      expect(text(notice(tab))).toBe("Claim submitted 250 HF from cert-1");
    });

    it("pays the claim with the amount, unit and agent the app asked for, not the answer's", async () => {
      serve([ok({ vouchers: [voucher("750")] })], [answer(c => (c.amount = "250.000"))]);
      const tab = await readyToClaim();

      await click(tab, claimButton(tab));

      expect(createProposalMock).toHaveBeenCalledOnce();
      expect(createProposalMock).toHaveBeenCalledWith({ "0": "250" }, REDEEMER, "pay-me:clm-1");
    });
  });
});
