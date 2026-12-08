import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Component tests for <admin-page> (happy-dom): the units cards, the network
 * (lane) tabs, and the enforced/upcoming core-agreements tables for both the
 * global panel and per-lane panels, plus the edit-modal open flags.
 *
 * connection-service is mocked with a plain unytStore (lanes / globalUnits /
 * agentSettings / boot read lazily from a mutable container); the
 * global-definition, agreement and lane services are mocked per the
 * migration-wizard pattern. Child elements (service-unit-card, edit-*,
 * contact-label, identicon) are the real components.
 *
 * Not testable in happy-dom: the >=1400px inline-units layout branch
 * (window.innerWidth is fixed at the happy-dom default); both branches render
 * the same units/agreements content, which is what we assert.
 *
 * NOTE: the conversion sheet is NOT part of admin-page — it lives on
 * unytStore.latestConversionSheet and is rendered by ledger-status /
 * settings-dialog / prototype/troubleshooting-tools, so it is not covered here.
 */

const {
  getNewestGlobalDefinitionMock,
  getInForceGlobalDefinitionMock,
  initializeGlobalDefinitionMock,
  agreementsForBridgingAgentMock,
  getAgreementMock,
  getAgreementsMock,
  refreshLanesMock,
  refreshUnitsMock,
  pageMock,
  connState,
} = vi.hoisted(() => ({
  getNewestGlobalDefinitionMock: vi.fn(),
  getInForceGlobalDefinitionMock: vi.fn(),
  initializeGlobalDefinitionMock: vi.fn(),
  agreementsForBridgingAgentMock: vi.fn(),
  getAgreementMock: vi.fn(),
  getAgreementsMock: vi.fn(),
  refreshLanesMock: vi.fn(),
  refreshUnitsMock: vi.fn(),
  pageMock: vi.fn(),
  // Mutable container read lazily by the connectionService mock getters.
  connState: {
    lanes: { status: "pending" } as any,
    units: { status: "pending" } as any,
    uiMode: 2 as number, // UiMode.Developer
    isProgenitor: false,
    client: null as unknown,
  },
}));

vi.mock("page", () => ({ default: pageMock }));

const { copyToClipboardMock } = vi.hoisted(() => ({
  copyToClipboardMock: vi.fn(async (_text: string, _context?: string) => true),
}));
vi.mock("../../../utils/clipboard", () => ({ copyToClipboard: copyToClipboardMock }));

vi.mock("../../../services/client/connection-service", () => ({
  ConnectionService: class {},
  connectionService: {
    get client() {
      return connState.client;
    },
    get myPubKeyB64() {
      return connState.client ? encodeHashToBase64((connState.client as any).myPubKey) : null;
    },
    unytStore: {
      lanes: { get: () => connState.lanes, refresh: refreshLanesMock },
      globalUnits: { get: () => connState.units, refresh: refreshUnitsMock },
      agentSettings: {
        get: () => ({ status: "completed", value: [{ uiMode: connState.uiMode }] }),
      },
      boot: { get: () => ({ appReady: true, isProgenitor: connState.isProgenitor }) },
      // Read by child components (contact-label etc.); keep them inert.
      contacts: { get: () => ({ status: "completed", value: [] }), refresh: async () => {} },
      latestConversionSheet: { get: () => ({ status: "pending" }) },
      ledger: { get: () => ({ status: "pending" }) },
    },
  },
}));

vi.mock("../../../services/components/global-definition-service", () => ({
  globalDefinitionService: {
    getLatestGlobalDefinition: getNewestGlobalDefinitionMock,
    getCurrentGlobalDefinition: getInForceGlobalDefinitionMock,
    initializeGlobalDefinition: initializeGlobalDefinitionMock,
    getGlobalUnitsDetails: vi.fn(async () => []),
  },
}));

vi.mock("../../../utils/init_script", async importOriginal => ({
  ...(await importOriginal<typeof import("../../../utils/init_script")>()),
  agreementsForBridgingAgent: agreementsForBridgingAgentMock,
}));

vi.mock("../../../services/components/agreement/agreement-service", () => ({
  agreementService: {
    getAgreements: getAgreementsMock,
    getAgreement: getAgreementMock,
  },
}));

vi.mock("../../../services/components/admin/lane-service", () => ({
  laneService: {
    updateLaneDefinition: vi.fn(),
    updateUnit: vi.fn(),
    addUnitsToLane: vi.fn(),
    updateLaneAgreements: vi.fn(),
    updateLaneSpecialAgents: vi.fn(),
  },
}));

// Dexie-backed DBs pulled in at module level by contact-label / select-contact /
// lane-wizard; stub them so no IndexedDB open is attempted in happy-dom.
vi.mock("../../../services/db/contacts-db", () => ({
  contactsDB: {
    readContacts: vi.fn().mockResolvedValue({ valueNetwork: undefined, contacts: [] }),
    getContacts: vi.fn().mockResolvedValue([]),
    getContact: vi.fn().mockResolvedValue(undefined),
    addContact: vi.fn().mockResolvedValue(undefined),
    updateContact: vi.fn().mockResolvedValue(undefined),
    deleteContact: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock("../../../services/db/agent-settings-db", () => ({
  agentSettingsDB: {
    getSettings: vi.fn().mockResolvedValue({}),
    getName: vi.fn().mockResolvedValue(""),
    setName: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock("../../../services/db/lane-db", () => ({ laneDB: {} }));

import "../admin-page";
import { encodeHashToBase64 } from "@holochain/client";
import { UiMode } from "../../../services/ui-mode";
import type { UnitDetail } from "../../../types/lane";
import { getCopy } from "../../../copy/copy";
import { laneService } from "../../../services/components/admin/lane-service";
import { formatFullDateTime, truncateHash } from "../../../utils/formatters";

// happy-dom has no canvas 2D context; identicon children paint onto a canvas
// during render, so give them an absorbing context stub.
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

// sl-icon (registered transitively via lane-wizard) fetches SVGs against
// happy-dom's default origin; short-circuit the network with an always-404.
globalThis.fetch = (async () => new Response("", { status: 404 })) as any;

// Shoelace's <sl-dialog> drives the Web Animations API when `open` toggles;
// happy-dom has no implementation, so give it inert stubs (animations finish
// immediately).
(globalThis.Element.prototype as any).getAnimations ??= () => [];
(globalThis.Element.prototype as any).animate ??= () => ({
  cancel: () => {},
  finished: Promise.resolve(),
  addEventListener: (type: string, cb: () => void) => {
    if (type === "finish") queueMicrotask(cb);
  },
  removeEventListener: () => {},
});

const MY_PUBKEY = new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]);
const MY_PUBKEY_B64 = encodeHashToBase64(MY_PUBKEY);
const OTHER_B64 = encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(9)]));

const UNITS: UnitDetail[] = [
  {
    index: 0,
    unit_type: { MonetaryUnit: { precision: 2, is_external: false } } as UnitDetail["unit_type"],
    unit_symbol: "HOT",
    unit_name: "HoloToken",
    unit_description: "",
    unit_color: "#111111",
  },
  {
    index: 1,
    unit_type: { MonetaryUnit: { precision: 2, is_external: false } } as UnitDetail["unit_type"],
    unit_symbol: "ALF",
    unit_name: "Alpha Credit",
    unit_description: "",
    unit_color: "#222222",
  },
];

const SPECIAL_AGENTS = {
  bridging_agent: { pub_key: OTHER_B64, address_book_data: {} },
  service_infrastructure_account: { pub_key: OTHER_B64, address_book_data: {} },
  ops_accounts: [],
};

function makeGlobalDef(overrides: Record<string, any> = {}): any {
  return {
    id: "uhCEkGlobalDefHash",
    lane_def: {
      effective_start_date: 1700000000000,
      expiration_date: 1800000000000,
      special_agents: SPECIAL_AGENTS,
      rave_agreements: {
        credit_limit_adjustment: "ag-cla",
        bridging_agreement: "ag-bridge",
        proof_of_service: "ag-pos",
      },
      // Two service units, keyed by unit index.
      service_units: { "0": "u0", "1": "u1" },
      additional_special_agents: [],
      additional_rave_agreements: [],
      ...overrides["lane_def"],
    },
    system_rave_agreements: overrides["system_rave_agreements"] ?? {
      compute_credit_limit: "ag-ccl",
      compute_transaction_fee: {
        agreement: "ag-fee",
        unit_fees: [
          {
            unit_definition: "uhCkk_unit_0",
            unit_index: 0,
            spender_pay_percent: { numerator: 3, denominator: 200 },
            fee_cap: "10",
            fee_trigger: "100",
            exempt_agents: [],
          },
          {
            unit_definition: "uhCkk_unit_1",
            unit_index: 1,
            spender_pay_percent: { numerator: 1, denominator: 100 },
            fee_cap: null,
            fee_trigger: "50",
            exempt_agents: [],
          },
        ],
      },
    },
  };
}

function makeLane(
  id: string,
  name: string,
  opts: {
    editors?: string[];
    raves?: Record<string, string>;
    serviceUnits?: Record<string, string>;
    url?: string;
    /** Merged over the defaults; null is a definition get_all_lane could not read. */
    definition?: Record<string, any> | null;
  } = {}
): any {
  return {
    basic_properties: {
      id,
      name,
      abbreviation: name
        .split(" ")
        .map(w => w[0])
        .join(""),
      description: `${name} description`,
      url: opts.url ?? `https://${id}.example`,
      theme: "#ff0000",
      lane_editors: opts.editors ?? [],
    },
    definition:
      opts.definition === null
        ? null
        : {
            origin_id: "origin",
            definition_hash: `uhC0kDef${id}`,
            effective_start_date: 0,
            expiration_date: 0,
            special_agents: SPECIAL_AGENTS,
            rave_agreements: opts.raves ?? {},
            service_units: opts.serviceUnits ?? {},
            additional_special_agents: [],
            additional_rave_agreements: [],
            ...opts.definition,
          },
  };
}

const LANE_A = makeLane("lane-a", "Lane One", {
  editors: [MY_PUBKEY_B64],
  raves: {
    credit_limit_adjustment: "ag-a-cla",
    bridging_agreement: "ag-a-bridge",
    proof_of_service: "ag-a-pos",
  },
  serviceUnits: { "1": "u1" }, // resolved via units.find(u => u.index === 1) → ALF
});
const LANE_B = makeLane("lane-b", "Lane Two"); // no editors, no agreements, no units

function flush(): Promise<void> {
  return new Promise(r => setTimeout(r, 0));
}

/** Let the connect-time global-def fetch + the lane-agreements Task drain. */
async function settle(el: any): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await flush();
    await el.updateComplete;
  }
}

async function mount(): Promise<any> {
  const el: any = document.createElement("admin-page");
  el.client = connState.client;
  document.body.appendChild(el);
  await settle(el);
  return el;
}

function sr(el: any): ShadowRoot {
  return el.shadowRoot;
}

function tabs(el: any): HTMLElement[] {
  return Array.from(sr(el).querySelectorAll(".nav-tabs .tab"));
}

async function openLaneTab(el: any, index: number): Promise<void> {
  tabs(el)[index]!.click();
  await settle(el);
}

function agreementRows(el: any): HTMLTableRowElement[] {
  return Array.from(section(el, getCopy("core-agreements"))?.querySelectorAll("tbody tr") ?? []);
}

function cellText(row: HTMLTableRowElement, col: number): string {
  return (row.querySelectorAll("td")[col]?.textContent || "").trim();
}

function infoItem(el: any, label: string): HTMLElement {
  const item = Array.from(sr(el).querySelectorAll(".info-item")).find(
    row => row.querySelector("strong")?.textContent?.trim() === `${label}:`
  );
  expect(item).toBeTruthy();
  return item as HTMLElement;
}

function infoValue(el: any, label: string): string {
  const item = infoItem(el, label);
  return (item.textContent || "").replace(item.querySelector("strong")!.textContent!, "").trim();
}

function webAddressItem(el: any): HTMLElement {
  return infoItem(el, getCopy("project-web-address"));
}

function section(el: any, heading: string): HTMLElement | undefined {
  return Array.from(sr(el).querySelectorAll<HTMLElement>(".tool-section")).find(
    card => card.querySelector("h3")?.textContent?.trim() === heading
  );
}

function issuersUnder(el: any, symbol: string): string[] {
  const unit = Array.from(sr(el).querySelectorAll(".vn-unit")).find(
    card => (card.querySelector("service-unit-card") as any).unit.unit_symbol === symbol
  )!;
  return Array.from(unit.querySelectorAll(".vn-unit-issuers contact-label")).map(
    label => label.getAttribute("pubkey")!
  );
}

function rowTexts(table: Element): string[][] {
  return Array.from(table.querySelectorAll("tbody tr")).map(row =>
    Array.from(row.querySelectorAll("td")).map(cell => (cell.textContent || "").trim())
  );
}

async function webAddressItemForUrl(url: string): Promise<HTMLElement> {
  connState.lanes = {
    status: "completed",
    value: [makeLane("lane-a", "Lane One", { url }), LANE_B],
  };
  const el = await mount();
  await openLaneTab(el, 1);
  return webAddressItem(el);
}

beforeEach(() => {
  connState.lanes = { status: "completed", value: [LANE_A, LANE_B] };
  connState.units = { status: "completed", value: UNITS };
  connState.uiMode = UiMode.Developer;
  connState.isProgenitor = false;
  connState.client = { myPubKey: MY_PUBKEY };

  getNewestGlobalDefinitionMock.mockReset().mockResolvedValue(makeGlobalDef());
  getInForceGlobalDefinitionMock.mockReset().mockResolvedValue(makeGlobalDef());
  initializeGlobalDefinitionMock.mockReset().mockResolvedValue(undefined);
  agreementsForBridgingAgentMock
    .mockReset()
    .mockImplementation(async (agreements: any) => agreements);
  getAgreementsMock.mockReset().mockResolvedValue([]);
  // Default: every agreement resolves with a title and has a NEWER version,
  // so lanes get both an enforced and an upcoming entry.
  getAgreementMock.mockReset().mockImplementation(async (id: string) => ({
    smart_agreement: { id, title: `Title:${id}` },
    other_versions: [
      { id, title: `Title:${id}` },
      { id: `${id}::v2`, title: `Upcoming:${id}` },
    ],
  }));
  refreshLanesMock.mockReset();
  refreshUnitsMock.mockReset();
  pageMock.mockReset();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("admin-page — loading / empty sources", () => {
  it("lanes pending → page-level loading dots, no tabs yet", async () => {
    connState.lanes = { status: "pending" };
    connState.units = { status: "pending" };
    getNewestGlobalDefinitionMock.mockReturnValue(new Promise(() => {}));

    const el = await mount();
    expect(sr(el).querySelector(".loading-container .loading-dots")).toBeTruthy();
    expect(sr(el).querySelector(".admin-tabs")).toBeNull();
  });

  it("global definition still pending → tabs render but the System panel shows loading dots", async () => {
    getNewestGlobalDefinitionMock.mockReturnValue(new Promise(() => {}));

    const el = await mount();
    expect(sr(el).querySelector(".admin-tabs")).toBeTruthy();
    expect(sr(el).querySelector(".tab-panel .loading-container .loading-dots")).toBeTruthy();
    expect(sr(el).querySelector(".agreements-table")).toBeNull();
  });

  it("global definition fetch failure → empty-state with the error message", async () => {
    getNewestGlobalDefinitionMock.mockRejectedValue(new Error("zome offline"));

    const el = await mount();
    const empty = sr(el).querySelector(".tab-panel .empty-state");
    expect(empty).toBeTruthy();
    expect(empty!.textContent).toContain("zome offline");
    expect(sr(el).querySelector(".agreements-table")).toBeNull();
  });
});

describe("admin-page — global (System) panel", () => {
  it("renders the tab strip, the unit cards, and the core-agreements table", async () => {
    connState.isProgenitor = true;
    const el = await mount();

    // Tab strip: System + one tab per lane.
    expect(tabs(el).map(t => (t.textContent || "").trim())).toEqual([
      "System",
      "Lane One",
      "Lane Two",
    ]);

    // Two service-unit cards carrying the global units (matched by unit index).
    const cards: any[] = Array.from(sr(el).querySelectorAll("service-unit-card"));
    expect(cards).toHaveLength(2);
    expect(cards.map(c => c.unit.unit_symbol)).toEqual(["HOT", "ALF"]);
    await cards[0].updateComplete;
    expect(cards[0].shadowRoot.querySelector(".unit-label")!.textContent).toContain("HOT");
    expect(cards[0].shadowRoot.querySelector(".unit-name")!.textContent).toContain("HoloToken");

    // Core agreements: 3 lane-type rows, the two system agreements and unit recovery.
    const rows = agreementRows(el);
    expect(rows.map(r => cellText(r, 0))).toEqual([
      "Credit Limit Adjustment",
      "Bridging Agreement",
      "Proof of Service",
      "Global Credit Limit",
      "Global Transaction Fee",
      "Unit Recovery",
    ]);
    // Enforced column resolved through agreementService.getAgreement.
    expect(cellText(rows[0]!, 1)).toContain("Title:ag-cla");
    expect(cellText(rows[1]!, 1)).toContain("Title:ag-bridge");
    expect(cellText(rows[2]!, 1)).toContain("Title:ag-pos");
    expect(cellText(rows[3]!, 1)).toContain("Title:ag-ccl");
    expect(cellText(rows[4]!, 1)).toContain("Title:ag-fee");
    // A newer version exists → the upcoming column shows it.
    expect(cellText(rows[0]!, 2)).toContain("Upcoming:ag-cla");
    expect(cellText(rows[4]!, 2)).toContain("Upcoming:ag-fee");

    // Basic info block names the global network.
    expect(sr(el).textContent).toContain("Global Definition ID");
  });

  it("no unit carries a fee → the Transaction Fees card reads 'No fee'", async () => {
    getNewestGlobalDefinitionMock.mockResolvedValue(
      makeGlobalDef({
        system_rave_agreements: {
          compute_credit_limit: "ag-ccl",
          compute_transaction_fee: { agreement: "ag-fee", unit_fees: [] },
        },
      })
    );
    const el = await mount();

    const fees = section(el, getCopy("transaction-fees"))!;
    expect(fees.querySelector("table")).toBeNull();
    expect(fees.textContent).toContain("No fee");
  });

  it("the Transaction Fees card gives each unit's rate, cap, trigger and exempt agents in the unit", async () => {
    const def = makeGlobalDef();
    def.system_rave_agreements.compute_transaction_fee.unit_fees[0].exempt_agents = [OTHER_B64];
    getNewestGlobalDefinitionMock.mockResolvedValue(def);
    const el = await mount();

    const table = section(el, getCopy("transaction-fees"))!.querySelector("table")!;
    expect(rowTexts(table)).toEqual([
      ["HOT", "1.5%", "10 HOT", "100 HOT", ""],
      ["ALF", "1%", "No cap", "50 ALF", "None"],
    ]);
    const exempt = table.querySelectorAll("tbody tr")[0]!.querySelectorAll("contact-label");
    expect(Array.from(exempt).map(label => label.getAttribute("pubkey"))).toEqual([OTHER_B64]);
  });

  /**
   * A write replaces the newest definition, and this panel is where a global
   * edit is built, so it opens on the newest rather than on the one in force.
   * Those are different entries whenever a change is already waiting for the
   * boundary, and an edit built on the one in force would write that change
   * back out when it saved.
   */
  it("opens on the newest definition, never on the one in force", async () => {
    const withCreditLimit = (agreement: string) =>
      makeGlobalDef({
        system_rave_agreements: {
          compute_credit_limit: agreement,
          compute_transaction_fee: { agreement: "ag-fee", unit_fees: [] },
        },
      });
    getNewestGlobalDefinitionMock.mockResolvedValue(withCreditLimit("ag-pending"));
    getInForceGlobalDefinitionMock.mockResolvedValue(withCreditLimit("ag-in-force"));

    const el = await mount();

    const creditLimit = agreementRows(el).find(row => cellText(row, 0) === "Global Credit Limit")!;
    expect(cellText(creditLimit, 1)).toContain("Title:ag-pending");
    expect(getInForceGlobalDefinitionMock).not.toHaveBeenCalled();
  });

  it("system agreements absent → only the 3 rave rows and unit recovery render", async () => {
    getNewestGlobalDefinitionMock.mockResolvedValue(makeGlobalDef({ system_rave_agreements: {} }));
    const el = await mount();
    expect(agreementRows(el)).toHaveLength(4);
  });

  it("no global service units → 'No service units defined' lede instead of cards", async () => {
    getNewestGlobalDefinitionMock.mockResolvedValue(
      makeGlobalDef({ lane_def: { service_units: {} } })
    );
    const el = await mount();
    expect(sr(el).querySelectorAll("service-unit-card")).toHaveLength(0);
    expect(sr(el).textContent).toContain("No service units defined");
  });

  it("names who alone issues a gated unit, under its card, or by symbol for a unit the definition does not hold", async () => {
    getNewestGlobalDefinitionMock.mockResolvedValue(
      makeGlobalDef({
        lane_def: {
          special_agents: {
            ...SPECIAL_AGENTS,
            unit_issuers: { "1": [OTHER_B64], "5": [MY_PUBKEY_B64] },
          },
        },
      })
    );
    connState.lanes = {
      status: "completed",
      value: [
        makeLane("lane-a", "Lane One", {
          serviceUnits: { "1": "u1" },
          definition: {
            special_agents: { ...SPECIAL_AGENTS, unit_issuers: { "1": [MY_PUBKEY_B64] } },
          },
        }),
      ],
    };
    const el = await mount();

    expect(issuersUnder(el, "HOT")).toEqual([]);
    expect(issuersUnder(el, "ALF")).toEqual([OTHER_B64]);
    const other = sr(el).querySelector(".vn-unit-issuers--other")!;
    expect(other.querySelector("strong")!.textContent).toBe("Unit 5");
    expect(other.querySelector("contact-label")!.getAttribute("pubkey")).toBe(MY_PUBKEY_B64);

    await openLaneTab(el, 1);
    expect(issuersUnder(el, "ALF")).toEqual([MY_PUBKEY_B64]);
  });

  it("shows the migration config in developer mode or to the progenitor, and to no one else", async () => {
    const key = (n: number) => new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(n)]);
    const dna = (n: number) => new Uint8Array([0x84, 0x2d, 0x24, ...Array(36).fill(n)]);
    const b64 = (keys: Uint8Array[]) => keys.map(k => encodeHashToBase64(k));
    getNewestGlobalDefinitionMock.mockResolvedValue({
      ...makeGlobalDef(),
      migration: {
        closing_notaries: [key(1), key(2), key(3)],
        closing_threshold: 2,
        upgrade_targets: [dna(4)],
        opening_predecessors: [{ dna_hash: dna(5), notaries: [key(6), key(7)], threshold: 2 }],
      },
    });
    const pubkeys = (scope: Element) =>
      Array.from(scope.querySelectorAll("contact-label")).map(label =>
        label.getAttribute("pubkey")
      );
    const heading = getCopy("migration-config");

    // Developer mode, not the progenitor.
    let el = await mount();
    const migration = section(el, heading)!;
    expect(pubkeys(infoItem(el, "Closing notaries (2 of 3 sign)"))).toEqual(
      b64([key(1), key(2), key(3)])
    );
    const predecessor = migration.querySelector("tbody tr")!;
    expect(pubkeys(predecessor)).toEqual(b64([key(6), key(7)]));
    expect(cellText(predecessor as HTMLTableRowElement, 2)).toBe("2 of 2");

    document.body.innerHTML = "";
    connState.uiMode = UiMode.Basic;
    el = await mount();
    expect(section(el, heading)).toBeUndefined();

    document.body.innerHTML = "";
    connState.isProgenitor = true;
    el = await mount();
    expect(section(el, heading)).toBeTruthy();
  });

  it("global special-agents edit is gated on progenitor + developer mode", async () => {
    connState.isProgenitor = true;
    let el = await mount();
    // The special-agents header is the only editable section on the global panel.
    expect(sr(el).querySelectorAll(".vn-header-edit-button")).toHaveLength(1);

    document.body.innerHTML = "";
    connState.isProgenitor = false;
    el = await mount();
    expect(sr(el).querySelectorAll(".vn-header-edit-button")).toHaveLength(0);
  });
});

describe("admin-page — lane (network) panels", () => {
  it("lane tab renders basic info, its unit (matched by unit index), and the lane agreements table", async () => {
    const el = await mount();
    await openLaneTab(el, 1); // Lane One

    const text = sr(el).textContent!;
    expect(text).toContain("Lane One");
    expect(text).toContain("LO"); // abbreviation/short code
    expect(text).toContain("Lane One description");
    expect(text).toContain("https://lane-a.example");

    // service_units key "1" resolves via units.find(u => u.index === 1) → ALF.
    const cards: any[] = Array.from(sr(el).querySelectorAll("service-unit-card"));
    expect(cards).toHaveLength(1);
    expect(cards[0].unit.unit_symbol).toBe("ALF");

    const rows = agreementRows(el);
    expect(rows).toHaveLength(3);
    expect(cellText(rows[0]!, 1)).toContain("Title:ag-a-cla");
    expect(cellText(rows[1]!, 1)).toContain("Title:ag-a-bridge");
    expect(cellText(rows[2]!, 1)).toContain("Title:ag-a-pos");
    // A newer version exists → upcoming column shows it.
    expect(cellText(rows[0]!, 2)).toContain("Upcoming:ag-a-cla");
  });

  it("lane with nothing configured → 'None' for each agreement and the no-units lede", async () => {
    const el = await mount();
    await openLaneTab(el, 2); // Lane Two

    const rows = agreementRows(el);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(cellText(row, 1)).toBe("None");
      expect(row.querySelector("identicon-component")).toBeNull();
      expect(cellText(row, 2)).toBe("—");
    }
    expect(sr(el).querySelectorAll("service-unit-card")).toHaveLength(0);
    expect(sr(el).textContent).toContain("No service units defined");
  });

  it("enforced agreement already at its latest version → upcoming cell shows an em-dash, not 'Loading...'", async () => {
    // When the enforced agreement IS the latest, fetchEnforcedAgreement now
    // writes the "—" sentinel to upcomingAgreements, so the cell resolves to an
    // em-dash instead of hanging on the loading copy forever.
    getAgreementMock.mockImplementation(async (id: string) => ({
      smart_agreement: { id, title: `Title:${id}` },
      other_versions: [{ id, title: `Title:${id}` }],
    }));

    const el = await mount();
    await openLaneTab(el, 1);

    const rows = agreementRows(el);
    expect(cellText(rows[0]!, 1)).toContain("Title:ag-a-cla");
    expect(cellText(rows[0]!, 2)).toContain("—");
    expect(cellText(rows[0]!, 2)).not.toContain("Loading...");
  });

  it("a lane shows its definition's window, and says when that window has not opened", async () => {
    const MINUTE = 60 * 1000 * 1000;
    const start = Date.now() * 1000 + 10 * MINUTE;
    const end = start + 100 * MINUTE;
    connState.lanes = {
      status: "completed",
      value: [
        makeLane("lane-a", "Lane One", {
          definition: { effective_start_date: start, expiration_date: end },
        }),
        LANE_B,
      ],
    };
    const el = await mount();
    await openLaneTab(el, 1);

    expect(infoValue(el, getCopy("effective-start"))).toBe(formatFullDateTime(start));
    expect(infoValue(el, getCopy("expiration"))).toBe(formatFullDateTime(end));
    const notice = sr(el).querySelector(".vn-pending-notice")!;
    expect(notice.textContent).toContain(formatFullDateTime(start));

    // Lane Two's definition is in force.
    await openLaneTab(el, 2);
    expect(sr(el).querySelector(".vn-pending-notice")).toBeNull();
  });

  /** The section headings that carry an edit button on the open panel. */
  function editableSections(el: any): string[] {
    return Array.from(sr(el).querySelectorAll(".vn-header-edit-button")).map(button =>
      (button.closest(".tool-section-header-row")!.querySelector("h3")!.textContent || "").trim()
    );
  }

  /** Wide enough that a lane's units sit beside its editors rather than below them. */
  async function widen(el: any): Promise<void> {
    el._vnLayoutInnerWidth = 1600;
    await settle(el);
    expect(sr(el).querySelector(".vn-editors-unit-row--units-only")).toBeTruthy();
  }

  it("a lane editor edits the lane's basic info and editors, and nothing else", async () => {
    // Lane One lists MY_PUBKEY as an editor; we are not the progenitor.
    let el = await mount();
    await openLaneTab(el, 1);
    expect(editableSections(el)).toEqual([getCopy("basic-info"), getCopy("editors")]);
    await widen(el);
    expect(editableSections(el)).toEqual([getCopy("basic-info"), getCopy("editors")]);

    // Lane Two does not list us as editor → no edit buttons.
    await openLaneTab(el, 2);
    expect(editableSections(el)).toEqual([]);

    // Basic UI mode strips them even for an editor.
    document.body.innerHTML = "";
    connState.uiMode = UiMode.Basic;
    el = await mount();
    await openLaneTab(el, 1);
    expect(editableSections(el)).toEqual([]);
  });

  it("only the progenitor edits a lane's special agents, units and agreements", async () => {
    connState.isProgenitor = true;

    // Lane Two lists no editors, so only the progenitor's controls show.
    let el = await mount();
    await openLaneTab(el, 2);
    expect(editableSections(el)).toEqual([
      getCopy("special-agents"),
      getCopy("units"),
      getCopy("core-agreements"),
    ]);

    // A progenitor who is also Lane One's editor has both sets.
    const both = [
      getCopy("basic-info"),
      getCopy("special-agents"),
      getCopy("editors"),
      getCopy("unit"),
      getCopy("core-agreements"),
    ];
    await openLaneTab(el, 1);
    expect(editableSections(el)).toEqual(both);
    await widen(el);
    expect(editableSections(el)).toEqual(both);

    // Basic UI mode strips them for the progenitor too.
    document.body.innerHTML = "";
    connState.uiMode = UiMode.Basic;
    el = await mount();
    await openLaneTab(el, 2);
    expect(editableSections(el)).toEqual([]);
  });

  it("a lane whose definition could not be read says so and offers no definition edits", async () => {
    connState.isProgenitor = true;
    connState.lanes = {
      status: "completed",
      value: [makeLane("lane-a", "Lane One", { editors: [MY_PUBKEY_B64], definition: null })],
    };
    const el = await mount();
    await openLaneTab(el, 1);

    expect(sr(el).querySelector(".vn-unreadable-notice")!.textContent!.trim()).toBe(
      getCopy("lane-definition-unreadable")
    );
    // Basic info and editors are not part of the definition.
    expect(editableSections(el)).toEqual([getCopy("basic-info"), getCopy("editors")]);
    expect(section(el, getCopy("units"))).toBeUndefined();
    expect(section(el, getCopy("core-agreements"))).toBeUndefined();
  });

  /**
   * A lane's url is written by any of its editors and reaches this panel straight from the DHT
   * (U4 of the 2026-09-17 audit).
   */
  it("an https lane url is a link that hands the opened page nothing back", async () => {
    const el = await mount();
    await openLaneTab(el, 1);

    const link = webAddressItem(el).querySelector("a")!;
    expect(link).toBeTruthy();
    expect(link.getAttribute("href")).toBe("https://lane-a.example/");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("a lane url whose scheme carries no // is linked to the host it names, not to the app", async () => {
    const item = await webAddressItemForUrl("http:example.com");

    expect(item.querySelector("a")!.getAttribute("href")).toBe("http://example.com/");
  });

  it.each([
    ["javascript:alert(1)", "javascript:alert(1)"],
    ["www.example.com", "www.example.com"],
    ["", "—"],
    ["   ", "—"],
  ])("a lane url of %j is shown as %j, with nothing to click", async (url, shown) => {
    const item = await webAddressItemForUrl(url);

    expect(item.querySelector("a")).toBeNull();
    expect(item.textContent).toContain(shown);
  });
});

describe("admin-page — edit modals & agreement navigation", () => {
  it("edit-modal open flags propagate to the edit dialogs", async () => {
    const el = await mount();
    await openLaneTab(el, 1);

    const flagToTag: Array<[string, string]> = [
      ["editBasicOpen", "edit-basic"],
      ["editEditorsOpen", "edit-editors"],
      ["editUnitsOpen", "edit-units"],
      ["editAgreementsOpen", "edit-agreements"],
      ["editSpecialAgentsOpen", "edit-special-agents"],
    ];
    for (const [, tag] of flagToTag) {
      expect((sr(el).querySelector(tag) as any).isOpen).toBe(false);
    }

    for (const [flag, tag] of flagToTag) {
      el[flag] = true;
      await el.updateComplete;
      const modal: any = sr(el).querySelector(tag);
      expect(modal.isOpen).toBe(true);
      await modal.updateComplete;
      // Each edit dialog forwards isOpen onto its sl-dialog's open attribute.
      expect(modal.shadowRoot.querySelector("sl-dialog")!.hasAttribute("open")).toBe(true);

      el[flag] = false;
      await el.updateComplete;
      expect(modal.isOpen).toBe(false);
    }
  });

  it("clicking a lane edit icon opens the matching modal", async () => {
    connState.isProgenitor = true;
    const el = await mount();
    await openLaneTab(el, 1);

    // The core-agreements section header carries the last edit button.
    const buttons = Array.from(sr(el).querySelectorAll(".vn-header-edit-button")) as HTMLElement[];
    buttons[buttons.length - 1]!.click();
    await el.updateComplete;
    expect(el.editAgreementsOpen).toBe(true);
    expect((sr(el).querySelector("edit-agreements") as any).isOpen).toBe(true);
  });

  /**
   * admin-page is one of several non-transaction write surfaces routing failures through
   * the shared `extractErrorMessage`. A source chain head-moved here must read as a
   * refused change, never as a transaction: nobody paid anyone by editing a lane's
   * special agents.
   */
  it("a head-moved on a lane write toasts without transaction wording", async () => {
    // `Once`, so the rejection cannot leak into a later test through this inline mock.
    (laneService.updateLaneSpecialAgents as any).mockRejectedValueOnce(
      new Error(
        "internal_error: Source chain error: Attempted to commit a bundle to the source " +
          "chain, but the source chain head has moved since the bundle began."
      )
    );
    const el = await mount();
    await openLaneTab(el, 1);

    const editor = sr(el).querySelector("edit-special-agents") as HTMLElement;
    expect(editor).toBeTruthy();
    editor.dispatchEvent(
      new CustomEvent("save", {
        detail: { bridging_agent: { pub_key: "", address_book_data: {} }, ops_accounts: [] },
      })
    );
    // The save handler awaits the rejected write before it can set the toast.
    for (let i = 0; i < 4; i++) {
      await new Promise(r => setTimeout(r, 0));
      await el.updateComplete;
    }

    const toast = sr(el).querySelector("error-message") as any;
    expect(toast).toBeTruthy();
    expect(toast.toastMessage[0]).toBe(getCopy("source-chain-head-moved"));
    expect(toast.toastMessage[0]).not.toMatch(/transaction/i);
  });

  it("an agreement chip's identicon copies the agreement's ID and does not navigate", async () => {
    copyToClipboardMock.mockClear();
    const el = await mount();
    const icon = agreementRows(el)[0]!.querySelector(".agreement-chip identicon-component") as any;
    expect(icon.shadowRoot.querySelector(".identicon-wrapper").getAttribute("title")).toBe(
      getCopy("copy-id")
    );

    icon.shadowRoot.querySelector("canvas").click();
    await flush();
    await icon.updateComplete;

    expect(copyToClipboardMock).toHaveBeenCalledWith("ag-cla", expect.any(String));
    expect(pageMock).not.toHaveBeenCalled();
    expect(icon.shadowRoot.querySelector(".checkmark")).not.toBeNull();
  });

  it("agreement chip click: navigates in developer mode, toasts without build permission", async () => {
    let el = await mount();
    const chip = agreementRows(el)[0]!.querySelector(".agreement-chip button") as HTMLElement;
    chip.click();
    expect(pageMock).toHaveBeenCalledWith("/dev/System/agreements/ag-cla");

    // Basic mode: no navigation, a permission toast is rendered instead.
    document.body.innerHTML = "";
    pageMock.mockReset();
    connState.uiMode = UiMode.Basic;
    el = await mount();
    const basicChip = agreementRows(el)[0]!.querySelector(".agreement-chip button") as HTMLElement;
    basicChip.click();
    await el.updateComplete;
    expect(pageMock).not.toHaveBeenCalled();
    const toast = sr(el).querySelector("error-message") as any;
    expect(toast).toBeTruthy();
    expect(toast.toastMessage[0]).toContain("Permission required");
  });
});

describe("admin-page: a global edit is pending, and says so", () => {
  const MINUTE = 60 * 1000 * 1000;

  /**
   * The global panel's only editable section is special agents. Its dialog is
   * the one the global open flag drives; the lane panels render one each.
   */
  async function saveGlobalSpecialAgents(
    el: any,
    detail: object = {
      bridging_agent: { pub_key: OTHER_B64, address_book_data: {} },
      ops_accounts: [],
    }
  ): Promise<void> {
    el.editGlobalSpecialAgentsOpen = true;
    await el.updateComplete;
    const dialog = Array.from(sr(el).querySelectorAll("edit-special-agents")).find(
      (d: any) => d.isOpen
    ) as HTMLElement;
    expect(dialog).toBeTruthy();
    dialog.dispatchEvent(new CustomEvent("save", { detail }));
    for (let i = 0; i < 4; i++) {
      await new Promise(r => setTimeout(r, 0));
      await el.updateComplete;
    }
  }

  /**
   * The write replaces the newest definition, so the panel has to read the
   * newest back: reading the one in force would snap the screen to the entry the
   * edit was built on and read as if the save had not happened.
   */
  it("reads the newest definition back after a save", async () => {
    const el = await mount();
    expect(sr(el).textContent).toContain(truncateHash("uhCEkGlobalDefHash"));
    const saved = { ...makeGlobalDef(), id: "uhCEkTheReplacement" };
    getNewestGlobalDefinitionMock.mockResolvedValue(saved);

    await saveGlobalSpecialAgents(el);

    expect(initializeGlobalDefinitionMock).toHaveBeenCalled();
    // The panel names the entry the write produced, not the one the edit was
    // built on.
    expect(sr(el).textContent).toContain(truncateHash("uhCEkTheReplacement"));
    expect(getInForceGlobalDefinitionMock).not.toHaveBeenCalled();
  });

  it("points the definition at the agreements for the bridging agent it saves", async () => {
    const pinned = {
      credit_limit_adjustment: "uhCkk_pinned_cla",
      bridging_agreement: "uhCkk_pinned_bridge",
      proof_of_service: "ag-pos",
    };
    agreementsForBridgingAgentMock.mockResolvedValue(pinned);
    const el = await mount();

    await saveGlobalSpecialAgents(el);

    expect(agreementsForBridgingAgentMock).toHaveBeenCalledWith(
      {
        credit_limit_adjustment: "ag-cla",
        bridging_agreement: "ag-bridge",
        proof_of_service: "ag-pos",
      },
      OTHER_B64
    );
    expect(initializeGlobalDefinitionMock.mock.calls[0]![0].lane_def.rave_agreements).toEqual(
      pinned
    );
  });

  it("writes nothing and says why when the bridging agent cannot be named on its agreements", async () => {
    agreementsForBridgingAgentMock.mockRejectedValue(
      new Error('"Lane: blockchain bridge" has no "bridging_agent" role to authorize')
    );
    const el = await mount();

    await saveGlobalSpecialAgents(el);

    expect(initializeGlobalDefinitionMock).not.toHaveBeenCalled();
    const toast = sr(el).querySelector("error-message") as any;
    expect(toast.toastMessage.join(" ")).toContain('has no "bridging_agent" role');
  });

  it("names the HOT Reserve and keeps the recovery agent and the adjustment of a network naming no bridge", async () => {
    const { agreementsForBridgingAgent } = await vi.importActual<
      typeof import("../../../utils/init_script")
    >("../../../utils/init_script");
    agreementsForBridgingAgentMock.mockImplementation(agreementsForBridgingAgent);
    const unit_recovery = { agent: "uhCAk_recovery", agreement: "uhCkk_recovery" };
    const rave_agreements = {
      credit_limit_adjustment: "ag-cla",
      bridging_agreement: null,
      proof_of_service: "ag-pos",
    };
    getNewestGlobalDefinitionMock.mockResolvedValue({
      ...makeGlobalDef({ lane_def: { rave_agreements } }),
      unit_recovery,
    });
    const reserver = { pub_key: "uhCAk_reserver", address_book_data: {} };
    const el = await mount();

    await saveGlobalSpecialAgents(el, { ...SPECIAL_AGENTS, reserver });

    const written = initializeGlobalDefinitionMock.mock.calls[0]![0];
    expect(written.lane_def.special_agents.reserver).toEqual(reserver);
    expect(written.lane_def.rave_agreements).toEqual(rave_agreements);
    expect(written.unit_recovery).toEqual(unit_recovery);
  });

  /**
   * The change takes effect when the definition it was built on expires, which
   * is no longer when the admin pressed save, so the screen has to say when.
   */
  it("says when a saved global change takes effect", async () => {
    const el = await mount();

    await saveGlobalSpecialAgents(el);

    const toast = sr(el).querySelector("error-message") as any;
    expect(toast).toBeTruthy();
    expect(toast.toastMessage[0]).toBe("Saved, and pending");
    expect(toast.toastMessage[1]).toContain(formatFullDateTime(1800000000000));
    expect(toast.variant).toBe("success");
  });

  it("keeps the network's pricing oracle when it saves special agents", async () => {
    // A read carries the key as bytes.
    const oracles = { pricing_oracle: new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(5)]) };
    getNewestGlobalDefinitionMock.mockResolvedValue({ ...makeGlobalDef(), oracles });
    const el = await mount();

    await saveGlobalSpecialAgents(el);

    expect(initializeGlobalDefinitionMock.mock.calls[0]![0].oracles).toEqual(oracles);
  });

  /**
   * The panel shows the newest definition because that is what an edit builds
   * on, so while its window has not opened the panel has to say the network is
   * still running on the settings before it. Otherwise pending agreements sit
   * under a heading that reads "Enforced".
   */
  it("marks the panel pending while the definition shown has not begun", async () => {
    const notBegun = makeGlobalDef({
      lane_def: {
        effective_start_date: Date.now() * 1000 + 10 * MINUTE,
        expiration_date: Date.now() * 1000 + 100 * MINUTE,
      },
    });
    getNewestGlobalDefinitionMock.mockResolvedValue(notBegun);
    const el = await mount();

    const notice = sr(el).querySelector(".vn-pending-notice");
    expect(notice).toBeTruthy();
    expect(notice!.textContent).toContain("The network runs on the ones before them until");
    expect(notice!.textContent).toContain(
      formatFullDateTime(notBegun.lane_def.effective_start_date)
    );
    expect(notice!.nextElementSibling!.classList.contains("vn-global-panel-grid")).toBe(true);
  });

  it("says nothing about pending once the definition shown is in force", async () => {
    const el = await mount();

    expect(sr(el).querySelector(".vn-pending-notice")).toBeNull();
  });
});
