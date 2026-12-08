import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getAgreementSimpleMock } = vi.hoisted(() => ({ getAgreementSimpleMock: vi.fn() }));

vi.mock("../../../../services/components/agreement/agreement-service", () => ({
  agreementService: { getAgreementSimple: getAgreementSimpleMock },
}));

import { SignalWatcher } from "@tnesh-stack/signals";
import { LitElement } from "lit";
import { syncStateService } from "../../../../services/client/sync-state-service";
import { ReserveSwapController, reserveUnitsOf } from "../reserve-swap";

class ReserveSwapHost extends SignalWatcher(LitElement) {
  reserveSwap = new ReserveSwapController(this);
}
customElements.define("reserve-swap-host", ReserveSwapHost);

const HOT_FOR_HF = { debit_unit_index: "1", credit_unit_index: "0" };

function adjustment(id: string, units: unknown = HOT_FOR_HF) {
  return { id, input_rules: [{ name: "reserve_units", instruction: { Fixed: units } }] };
}

function inForce(reserver: string | null, credit_limit_adjustment: string | null, check = 1) {
  syncStateService.state.set({
    ...syncStateService.state.get(),
    lastChecked: check,
    globalDefinition: {
      lane_def: {
        special_agents: { reserver: reserver && { pub_key: reserver, address_book_data: {} } },
        rave_agreements: { credit_limit_adjustment },
      },
    } as any,
  });
}

async function settle(el: ReserveSwapHost): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    await el.updateComplete;
  }
}

async function mount(): Promise<ReserveSwapHost> {
  const el = document.createElement("reserve-swap-host") as ReserveSwapHost;
  document.body.appendChild(el);
  await settle(el);
  return el;
}

beforeEach(() => {
  getAgreementSimpleMock.mockReset().mockImplementation(async (id: string) => adjustment(id));
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  syncStateService.state.set({ ...syncStateService.state.get(), globalDefinition: null });
});

describe("reserveUnitsOf", () => {
  it("reads the adjustment's Fixed reserve_units", () => {
    expect(reserveUnitsOf(adjustment("cla"))).toEqual(HOT_FOR_HF);
  });

  it.each([
    ["names none", { input_rules: [] }],
    [
      "leaves them to its executor",
      { input_rules: [{ name: "reserve_units", instruction: "ExecutorProvided" }] },
    ],
    ["names one unit twice", adjustment("cla", { debit_unit_index: "1", credit_unit_index: "1" })],
    ["names no credit unit", adjustment("cla", { debit_unit_index: "1" })],
  ])("reads no units from an adjustment that %s", (_, agreement) => {
    expect(reserveUnitsOf(agreement as any)).toBeNull();
  });
});

describe("ReserveSwapController", () => {
  it("offers the global lane's reserver, in the units its credit limit adjustment reserves", async () => {
    inForce("uhCAk_reserver", "uhCkk_cla");

    const el = await mount();

    expect(el.reserveSwap.swap).toEqual({ reserver: "uhCAk_reserver", units: HOT_FOR_HF });
    expect(getAgreementSimpleMock).toHaveBeenCalledWith("uhCkk_cla");
  });

  it.each([
    ["names no reserver", () => inForce(null, "uhCkk_cla")],
    ["names no adjustment", () => inForce("uhCAk_reserver", null)],
    [
      "names an adjustment that reserves no units",
      () => {
        getAgreementSimpleMock.mockResolvedValue({ id: "uhCkk_cla", input_rules: [] });
        inForce("uhCAk_reserver", "uhCkk_cla");
      },
    ],
  ])("offers no swap on a definition that %s", async (_, define) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    define();

    const el = await mount();

    expect(el.reserveSwap.swap).toBeNull();
  });

  it("reads no adjustment for a definition that names no reserver", async () => {
    inForce(null, "uhCkk_cla");

    await mount();

    expect(getAgreementSimpleMock).not.toHaveBeenCalled();
  });

  it("follows a change of reserver at once, without reading the adjustment again", async () => {
    inForce("uhCAk_reserver", "uhCkk_cla");
    const el = await mount();

    inForce("uhCAk_next", "uhCkk_cla", 2);
    await settle(el);

    expect(el.reserveSwap.swap?.reserver).toBe("uhCAk_next");
    expect(getAgreementSimpleMock).toHaveBeenCalledOnce();
  });

  it("offers nothing from the adjustment it replaced while a new one is read", async () => {
    inForce("uhCAk_reserver", "uhCkk_cla");
    const el = await mount();
    getAgreementSimpleMock.mockReturnValue(new Promise(() => {}));

    inForce("uhCAk_reserver", "uhCkk_next_cla", 2);
    await settle(el);

    expect(el.reserveSwap.swap).toBeNull();
  });

  it("offers no swap while the adjustment cannot be read, and reads it again at the next check", async () => {
    getAgreementSimpleMock
      .mockRejectedValueOnce(new Error("no record"))
      .mockResolvedValueOnce(null);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "debug").mockImplementation(() => {});
    inForce("uhCAk_reserver", "uhCkk_unread_cla");
    const el = await mount();
    expect(el.reserveSwap.swap).toBeNull();

    inForce("uhCAk_reserver", "uhCkk_unread_cla", 2);
    await settle(el);
    expect(el.reserveSwap.swap).toBeNull();

    inForce("uhCAk_reserver", "uhCkk_unread_cla", 3);
    await settle(el);
    expect(el.reserveSwap.swap).toEqual({ reserver: "uhCAk_reserver", units: HOT_FOR_HF });
    expect(getAgreementSimpleMock).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![0]).toContain("uhCkk_unread_cla");
  });
});
