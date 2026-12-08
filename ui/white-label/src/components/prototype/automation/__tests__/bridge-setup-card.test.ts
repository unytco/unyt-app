import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { enqueueZomeCallMock, shippedTemplate } = vi.hoisted(() => ({
  enqueueZomeCallMock: vi.fn(),
  shippedTemplate: vi.fn(),
}));

vi.mock("../../../../services/client/connection-service", () => ({
  connectionService: { enqueueZomeCall: enqueueZomeCallMock },
}));

vi.mock("../../../../services/automation/hot-bridge-agreement-data", () => ({
  loadHotBridgeTemplate: shippedTemplate,
}));

import "../bridge-setup-card";

/** A HOT bridge template still holding the library's lock vault placeholder. */
const UNFILLED = {
  title: "_automation_bridging_hot_blockchain",
  template: {
    agreement_definition_input: {
      transfer_out: { contract_address: "SHOULD_BE_REPLACED_WITH_LOCK_VAULT_ADDRESS" },
    },
  },
  agreements: [
    {
      title: "HOT bridge",
      input_rules: [],
      roles: [{ ct_role_id: "bridging_agent", qualification: { Authorized: [] } }],
      executor_rules: { Any: null },
      tags: [],
    },
  ],
};

async function mount(): Promise<any> {
  const el: any = document.createElement("bridge-setup-card");
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  enqueueZomeCallMock.mockReset().mockResolvedValue("uhCkk_written");
  shippedTemplate.mockReset().mockReturnValue(UNFILLED);
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("bridge-setup-card", () => {
  it("refuses a HOT bridge the network setup has not filled, and creates nothing", async () => {
    const el = await mount();
    const completed = vi.fn();
    el.addEventListener("hot-lane-setup-complete", completed);

    el.agentKey = "uhCAk_bridging_agent";
    await el.updateComplete;
    el.shadowRoot.querySelector("sl-button").click();

    await vi.waitFor(() =>
      expect(el.shadowRoot.querySelector(".status-banner.error")?.textContent).toContain(
        "The network setup (unyt_cli progenitor holofuel setup) fills and publishes it."
      )
    );
    expect(el.shadowRoot.querySelector(".status-banner").textContent).toContain(
      "SHOULD_BE_REPLACED_WITH_LOCK_VAULT_ADDRESS"
    );
    expect(enqueueZomeCallMock).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();
  });
});
