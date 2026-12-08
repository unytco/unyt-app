import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { getNewestGlobalDefinitionMock, getInForceGlobalDefinitionMock, connState } = vi.hoisted(
  () => ({
    getNewestGlobalDefinitionMock: vi.fn(),
    getInForceGlobalDefinitionMock: vi.fn(),
    // Mutated per test; the mocks read it through getters so each test's values land.
    connState: {
      units: { status: "completed", value: [] } as any,
      store: true as boolean,
      isProgenitor: true as boolean,
    },
  })
);

vi.mock("../../../services", () => ({
  connectionService: {
    get unytStore() {
      return connState.store
        ? {
            globalUnits: { get: () => connState.units, refresh: async () => {} },
            lanes: { get: () => ({ status: "completed", value: [] }) },
            boot: { get: () => ({ appReady: true, isProgenitor: connState.isProgenitor }) },
            agentSettings: { get: () => ({ status: "completed", value: [{}] }) },
          }
        : null;
    },
  },
}));

vi.mock("../../../services/components/global-definition-service", () => ({
  globalDefinitionService: {
    getLatestGlobalDefinition: getNewestGlobalDefinitionMock,
    getCurrentGlobalDefinition: getInForceGlobalDefinitionMock,
    initializeGlobalDefinition: vi.fn(),
  },
}));

vi.mock("../../../utils/network_status", () => ({
  invalidateCheckNetworkSyncCache: vi.fn(),
}));

vi.mock("../../../services/db/contacts-db", () => ({
  contactsDB: {
    getContacts: vi.fn().mockResolvedValue([]),
    getContact: vi.fn().mockResolvedValue(undefined),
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

import "../global-display";
import { getCopy } from "../../../copy/copy";
import type { UnitFee } from "../../../types/global";
import type { UnitDetail } from "../../../types/lane";

// happy-dom has no canvas 2D context; the identicon children paint onto one.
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

const UNITS = [
  { index: 0, unit_symbol: "ZF", unit_name: "Fuel" },
  { index: 1, unit_symbol: "HOT", unit_name: "HoloToken" },
] as unknown as UnitDetail[];

function unitFee(overrides: Partial<UnitFee> = {}): UnitFee {
  return {
    unit_definition: "uhCkk_unit",
    unit_index: 0,
    spender_pay_percent: { numerator: 3, denominator: 200 },
    fee_cap: "10",
    fee_trigger: "100",
    exempt_agents: [],
    ...overrides,
  };
}

function globalDef(unitFees: UnitFee[]): any {
  return {
    id: "uhCEkGlobalDefHash",
    lane_def: {
      effective_start_date: 1700000000000,
      expiration_date: 1800000000000,
      service_units: {},
      special_agents: {
        bridging_agent: { pub_key: "uhCAk_bridge", address_book_data: {} },
        service_infrastructure_account: { pub_key: "uhCAk_svc", address_book_data: {} },
        ops_accounts: [],
      },
      rave_agreements: {
        credit_limit_adjustment: "cla",
        bridging_agreement: null,
        proof_of_service: "pos",
      },
      additional_special_agents: [],
      additional_rave_agreements: [],
    },
    oracles: { pricing_oracle: null },
    system_rave_agreements: {
      compute_credit_limit: "ccl",
      compute_transaction_fee: { agreement: "ctf", unit_fees: unitFees },
    },
  };
}

async function mount(): Promise<any> {
  const el: any = document.createElement("global-display");
  document.body.appendChild(el);
  await el.updateComplete;
  await el.updateComplete;
  return el;
}

function feeBlockText(el: any): string {
  const block = el.shadowRoot.querySelector(".tool-info-block--before-agreements-table");
  return (block?.textContent ?? "").replace(/\s+/g, " ").trim();
}

beforeEach(() => {
  connState.units = { status: "completed", value: UNITS };
  connState.store = true;
  connState.isProgenitor = true;
  getNewestGlobalDefinitionMock.mockReset().mockResolvedValue(globalDef([]));
  getInForceGlobalDefinitionMock.mockReset().mockResolvedValue(globalDef([]));
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("global-display transaction fees", () => {
  it("names each fee-bearing unit, its percent, its cap and its trigger", async () => {
    getNewestGlobalDefinitionMock.mockResolvedValue(
      globalDef([
        unitFee(),
        unitFee({
          unit_index: 1,
          spender_pay_percent: { numerator: 1, denominator: 100 },
          fee_cap: null,
          fee_trigger: "50",
        }),
      ])
    );
    const el = await mount();

    expect(feeBlockText(el)).toContain("ZF: 1.5%, capped at 10, collected at 100");
    expect(feeBlockText(el)).toContain("HOT: 1%, collected at 50");
  });

  it("says so when no unit carries a fee", async () => {
    const el = await mount();

    expect(feeBlockText(el)).toContain("No fee");
  });

  it("falls back to the unit index while the unit list is still loading", async () => {
    connState.units = { status: "pending" };
    getNewestGlobalDefinitionMock.mockResolvedValue(globalDef([unitFee()]));
    const el = await mount();

    expect(feeBlockText(el)).toContain("Unit 0: 1.5%");
  });

  it("renders the fee block rather than throwing when the store is absent", async () => {
    connState.store = false;
    getNewestGlobalDefinitionMock.mockResolvedValue(globalDef([unitFee()]));
    const el = await mount();

    expect(feeBlockText(el)).toContain("Unit 0: 1.5%");
  });
});

describe("global-display definition read", () => {
  /**
   * The wizard behind this screen builds its edit on what this read returns, and
   * whether it is null is what routes a save between the network's first
   * definition and a replacement for the one it has. So it reads the newest,
   * which is a different entry from the one in force whenever a change is
   * already waiting for the boundary.
   */
  it("reads the newest definition, never the one in force", async () => {
    getNewestGlobalDefinitionMock.mockResolvedValue(globalDef([unitFee()]));
    getInForceGlobalDefinitionMock.mockResolvedValue(globalDef([]));
    const el = await mount();

    expect(feeBlockText(el)).toContain("ZF: 1.5%");
    expect(getInForceGlobalDefinitionMock).not.toHaveBeenCalled();
  });
});

describe("global-display lane agreements", () => {
  it("shows (None) for a credit limit adjustment the definition does not name", async () => {
    const definition = globalDef([]);
    definition.lane_def.rave_agreements.credit_limit_adjustment = null;
    getNewestGlobalDefinitionMock.mockResolvedValue(definition);
    const el = await mount();

    const row = Array.from(
      el.shadowRoot.querySelectorAll(".agreements-table tr") as NodeListOf<Element>
    ).find(tr => tr.querySelector("td")?.textContent?.trim() === "Credit Limit Adjustment");
    expect(row?.querySelectorAll("td")[1]?.textContent?.trim()).toBe("(None)");
  });
});

describe("global-display write controls", () => {
  function buttonLabels(el: any): string[] {
    return Array.from(el.shadowRoot.querySelectorAll("sl-button")).map((button: any) =>
      (button.textContent || "").trim()
    );
  }

  it("show to the progenitor", async () => {
    const el = await mount();

    expect(buttonLabels(el)).toEqual(["Edit Global Configuration", getCopy("edit-units")]);
  });

  it("do not show to anyone else", async () => {
    connState.isProgenitor = false;
    const el = await mount();

    expect(el.shadowRoot.textContent).toContain("Global Configuration");
    expect(buttonLabels(el)).toEqual([]);
  });
});
