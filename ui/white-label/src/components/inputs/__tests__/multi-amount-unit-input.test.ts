import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The debit rows carry one asterisked fee estimate per charged unit. It is display
 * only: the DNA prices what it commits, so nothing here reaches the chain. The second
 * suite below covers the duplicate-unit warning the same rows raise.
 */

const { getCurrentGlobalDefinitionMock, connState, connectionServiceStub } = vi.hoisted(() => {
  const connState = {
    myPubKeyB64: "uhCAk_me" as string | null,
    units: [] as unknown[],
  };
  return {
    getCurrentGlobalDefinitionMock: vi.fn(),
    connState,
    connectionServiceStub: {
      get myPubKeyB64() {
        return connState.myPubKeyB64;
      },
      // `select-unit` renders inside every row and reads the same store.
      unytStore: {
        globalUnits: { get: () => ({ status: "completed", value: connState.units }) },
        ledger: {
          get: () => ({
            status: "completed",
            value: [{ balance: {}, fees_owed: {}, proposed_balance: null }],
          }),
        },
        latestConversionSheet: { get: () => ({ status: "pending" }) },
        agentSettings: { get: () => ({ status: "completed", value: [{}] }) },
      },
    },
  };
});

vi.mock("../../../services", () => ({ connectionService: connectionServiceStub }));

vi.mock("../../../services/client/connection-service", () => ({
  connectionService: connectionServiceStub,
}));

vi.mock("../../../services/components/global-definition-service", () => ({
  globalDefinitionService: { getCurrentGlobalDefinition: getCurrentGlobalDefinitionMock },
}));

import "../multi-amount-unit-input";
import type { UnitFee } from "../../../types/global";
import type { UnitDetail } from "../../../types/lane";
import { iconExists } from "../../../__test-utils__/icon-assets";
import { unitFee } from "../../../__test-utils__/unit-fee";

const ZF = {
  index: 0,
  unit_type: { MonetaryUnit: { precision: 6 } },
  unit_symbol: "ZF",
  unit_name: "Fuel",
  unit_description: "",
  unit_color: "#111111",
} as unknown as UnitDetail;

const HF = {
  index: 1,
  unit_type: { MonetaryUnit: { precision: 6 } },
  unit_symbol: "HF",
  unit_name: "HoloFuel",
  unit_description: "",
  unit_color: "#222222",
} as unknown as UnitDetail;

function globalDef(unitFees: UnitFee[]) {
  return {
    id: "uhCkk_gd",
    system_rave_agreements: {
      compute_credit_limit: "ccl",
      compute_transaction_fee: { agreement: "ctf", unit_fees: unitFees },
    },
  };
}

async function mount(props: Record<string, unknown> = {}): Promise<any> {
  const el: any = document.createElement("multi-amount-unit-input");
  Object.assign(el, props);
  document.body.appendChild(el);
  await el.updateComplete;
  // connectedCallback reads the fee table off the global-definition cache.
  await Promise.resolve();
  await Promise.resolve();
  el.requestUpdate();
  await el.updateComplete;
  return el;
}

const feeLines = (el: any): string[] =>
  Array.from(el.shadowRoot.querySelectorAll(".fee-est-line")).map((node: any) =>
    (node.textContent ?? "").replace(/\s+/g, " ").trim()
  );

/** The keystroke path: the row's amount input reports a new value. */
async function type(el: any, value: string): Promise<void> {
  const input = el.shadowRoot.querySelector(".section.debit sl-input") as any;
  input.value = value;
  input.dispatchEvent(new CustomEvent("sl-input"));
  await el.updateComplete;
}

beforeEach(() => {
  connState.myPubKeyB64 = "uhCAk_me";
  connState.units = [ZF, HF];
  getCurrentGlobalDefinitionMock.mockReset().mockResolvedValue(globalDef([unitFee()]));
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("multi-amount-unit-input fee estimate", () => {
  it("states the fee for a charged debit unit, marked an estimate", async () => {
    const el = await mount({ amounts: [{ amount: "1000", unit: ZF, type: "debit" }] });

    expect(feeLines(el)).toEqual(["*est. fee 10 ZF"]);
  });

  it("follows the amount as it is typed", async () => {
    const el = await mount({ amounts: [{ amount: "1000", unit: ZF, type: "debit" }] });

    await type(el, "2000");
    expect(feeLines(el)).toEqual(["*est. fee 20 ZF"]);

    await type(el, "2500");
    expect(feeLines(el)).toEqual(["*est. fee 25 ZF"]);

    await type(el, "");
    expect(feeLines(el)).toEqual([]);
  });

  it("states nothing for a unit the definition charges no fee on", async () => {
    const el = await mount({ amounts: [{ amount: "1000", unit: HF, type: "debit" }] });

    expect(feeLines(el)).toEqual([]);
  });

  it("states nothing when the viewer is exempt on that unit", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue(
      globalDef([unitFee({ exempt_agents: ["uhCAk_me"] })])
    );

    const el = await mount({ amounts: [{ amount: "1000", unit: ZF, type: "debit" }] });

    expect(feeLines(el)).toEqual([]);
  });

  it("states the cap once the percent passes it", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue(globalDef([unitFee({ fee_cap: "5" })]));

    const el = await mount({ amounts: [{ amount: "1000", unit: ZF, type: "debit" }] });

    expect(feeLines(el)).toEqual(["*est. fee 5 ZF"]);
  });

  it("states one line per charged unit", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue(
      globalDef([unitFee(), unitFee({ unit_index: 1 })])
    );

    const el = await mount({
      amounts: [
        { amount: "1000", unit: ZF, type: "debit" },
        { amount: "500", unit: HF, type: "debit" },
      ],
    });

    expect(feeLines(el)).toEqual(["*est. fee 10 ZF", "*est. fee 5 HF"]);
  });

  it("charges only the debit row on a form showing both sides", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue(
      globalDef([unitFee(), unitFee({ unit_index: 1 })])
    );

    const el = await mount({
      visibleSections: "both",
      amounts: [
        { amount: "1000", unit: ZF, type: "debit" },
        { amount: "500", unit: HF, type: "credit" },
      ],
    });

    expect(feeLines(el)).toEqual(["*est. fee 10 ZF"]);
  });

  it("states nothing on a credit-only form: only the sending side is charged", async () => {
    const el = await mount({
      visibleSections: "credit",
      amounts: [{ amount: "1000", unit: ZF, type: "credit" }],
    });

    expect(feeLines(el)).toEqual([]);
  });

  it("states nothing when the definition carries no readable fee table", async () => {
    getCurrentGlobalDefinitionMock.mockResolvedValue({ id: "uhCkk_gd" });
    const reported = vi.spyOn(console, "error").mockImplementation(() => {});

    const el = await mount({ amounts: [{ amount: "1000", unit: ZF, type: "debit" }] });

    expect(feeLines(el)).toEqual([]);
    expect(reported).toHaveBeenCalled();
  });

  it("states nothing when the fee table could not be read", async () => {
    getCurrentGlobalDefinitionMock.mockRejectedValue(new Error("offline"));
    const reported = vi.spyOn(console, "error").mockImplementation(() => {});

    const el = await mount({ amounts: [{ amount: "1000", unit: ZF, type: "debit" }] });

    expect(feeLines(el)).toEqual([]);
    expect(reported).toHaveBeenCalled();
  });
});

describe("multi-amount-unit-input duplicate-unit warning", () => {
  it("leads with a warning glyph the app ships", async () => {
    const el = await mount({ visibleSections: "both" });
    el._showDuplicateWarning = true;
    await el.updateComplete;

    const icon = el.shadowRoot.querySelector(".duplicate-warning sl-icon");
    expect(icon?.getAttribute("name")).toBe("warning");
    expect(iconExists("material", icon?.getAttribute("name"))).toBe(true);
  });

  it("raises the warning when the same unit is picked on both sides, and clears the other row", async () => {
    const el = await mount({
      visibleSections: "both",
      amounts: [
        { amount: "10", unit: ZF, type: "debit" },
        { amount: "5", unit: HF, type: "credit" },
      ],
    });

    const creditSelect = el.shadowRoot.querySelector(".section.credit select-unit") as HTMLElement;
    creditSelect.dispatchEvent(new CustomEvent("unit-selected", { detail: { unit: ZF } }));
    await el.updateComplete;

    expect(el.shadowRoot.querySelector(".duplicate-warning")).not.toBeNull();
    expect(el.amounts.find((a: any) => a.type === "debit").unit).toBeNull();
  });
});
