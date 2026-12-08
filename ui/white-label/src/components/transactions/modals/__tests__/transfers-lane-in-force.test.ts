import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * A lane's settings edit waits for its boundary, and until then `get_all_lane` answers
 * with the pending version. A spend citing a pending lane definition is refused, so both
 * transfers have to build from the version in force. Only the zome seam is mocked: the
 * lane, network, agreement, template and transaction services all run for real.
 */

const { connection, state } = vi.hoisted(() => {
  const state = { lanes: [] as unknown[] };
  return {
    state,
    connection: {
      enqueueZomeCall: vi.fn(),
      client: { myPubKey: new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]) },
      myPubKeyB64: "uhCAk_me",
      unytStore: {
        lanes: { get: () => ({ status: "completed", value: state.lanes }) },
        ledger: {
          get: () => ({
            status: "completed",
            value: [{ balance: { "1": "100" }, fees_owed: {}, proposed_balance: null }],
          }),
        },
        creditLimit: { get: () => ({ status: "completed", value: {} }) },
        globalUnits: { get: () => ({ status: "completed", value: [] }) },
        latestConversionSheet: { get: () => ({ status: "pending" }) },
        agentSettings: { get: () => ({ status: "completed", value: [{}] }) },
        contacts: { get: () => ({ status: "completed", value: [] }), refresh: async () => {} },
      },
    },
  };
});

vi.mock("../../../../services", () => ({ connectionService: connection }));
vi.mock("../../../../services/client/connection-service", () => ({
  ConnectionService: class {},
  connectionService: connection,
}));

vi.mock("../../../../services/db/watched-transactions-db", () => ({
  watchedTransactionsDB: {
    watchItem: vi.fn().mockResolvedValue(undefined),
    isWatched: vi.fn().mockResolvedValue(false),
  },
}));

vi.mock("../../../../services/db/contacts-db", () => ({
  contactsDB: {
    getContacts: vi.fn().mockResolvedValue([]),
    getContact: vi.fn().mockResolvedValue(undefined),
    readContacts: vi.fn().mockResolvedValue({ valueNetwork: undefined, contacts: [] }),
  },
}));

vi.mock("../../../../services/db/agent-settings-db", () => ({
  agentSettingsDB: {
    getSettings: vi.fn().mockResolvedValue({}),
    getName: vi.fn().mockResolvedValue(""),
  },
}));

import "../transfer-out";
import "../transfer-in";
import { encodeHashToBase64 } from "@holochain/client";
import { stubCanvasContext } from "../../../../__test-utils__/app-shell";
import { answering, bridgingAgreement, byId, callsTo } from "../../../../__test-utils__/zome-calls";
import {
  IN_FORCE,
  IN_FORCE_AGENT,
  IN_FORCE_AGREEMENT,
  PENDING,
  PENDING_AGREEMENT,
  inForceAnswers,
  laneWithNewest,
} from "../../../../__test-utils__/lane-in-force";

stubCanvasContext();
(globalThis.Element.prototype as any).getAnimations = () => [];
(globalThis.Element.prototype as any).animate = () => ({
  addEventListener: (_type: string, listener: () => void) => listener(),
  cancel: () => {},
});

const enqueueZomeCall = connection.enqueueZomeCall;

const HOT = { index: 1, name: "HOT", symbol: "HOT" };

/** The bridging agreement's template, naming the network it bridges to. */
function bridgeTemplate(networkName: string) {
  return {
    agreement_definition_input: {
      properties: {
        ui_properties: {
          properties: {
            transfer_out: {
              bridging_unit: HOT,
              network_name: networkName,
              contract_address: "0xvault",
              ct_role_id: "withdrawer",
            },
            transfer_in: {
              bridging_unit: HOT,
              network_name: networkName,
              contract_address: "0xdeposit",
              source_bridging_agent: "uhCAk_source_bridge",
              source_dna_hash: "uhC0k_source_dna",
            },
          },
        },
      },
    },
  };
}

const TEMPLATES: Record<string, unknown> = {
  uhCkk_ct_in_force: bridgeTemplate("Ethereum (in force)"),
  uhCkk_ct_pending: bridgeTemplate("Ethereum (pending)"),
};

function answer(inForce: Record<string, unknown>) {
  enqueueZomeCall.mockImplementation(
    answering({
      ...inForce,
      get_current_global_definition: {
        id: "uhCkk_gd",
        lane_def: { rave_agreements: {}, special_agents: {} },
        system_rave_agreements: { compute_transaction_fee: { unit_fees: [] } },
      },
      get_smart_agreement: byId(
        { ...bridgingAgreement("Any", IN_FORCE_AGREEMENT), code_template_id: "uhCkk_ct_in_force" },
        { ...bridgingAgreement("Any", PENDING_AGREEMENT), code_template_id: "uhCkk_ct_pending" }
      ),
      get_code_template: (id: string) => TEMPLATES[id],
      create_parked_spend: "uhCkk_spend",
      trigger_transfer_in_request: null,
    })
  );
}

async function open(tag: "transfer-out" | "transfer-in"): Promise<any> {
  const el: any = document.createElement(tag);
  document.body.appendChild(el);
  el.isOpen = true;
  await el.updateComplete;
  await el._initTask.taskComplete;
  await el.updateComplete;
  return el;
}

async function openOnUnit(unitIndex: number): Promise<any> {
  const el = await open("transfer-out");
  el.selectedUnitIndex = unitIndex;
  await el.handleUnitChange();
  await el.updateComplete;
  return el;
}

function optionsOf(el: any, select: string): string[] {
  return [...el.shadowRoot.querySelectorAll(`${select} sl-option`)].map(option =>
    option.textContent.replace(/\s+/g, " ").trim()
  );
}

function offeredUnits(el: any): number {
  return optionsOf(el, "#unit-select").length;
}

function offeredNetworks(el: any): string[] {
  return optionsOf(el, "#agreement-select");
}

async function transferTen(el: any) {
  el.selectedAgreementIndex = 0;
  el.fromAmount = "10";
  el.withdrawToAddress = "uhCAk_other";
  el.withdrawToAddressSaved = true;
  await el.handleTransfer();
  return callsTo(enqueueZomeCall, "create_parked_spend")[0]?.payload;
}

/** Asks to bring ten HOT in from the first bridge offered, and returns the request. */
async function requestTenIn(el: any) {
  el.selectedOptionIndex = 0;
  el.toAmount = "10";
  el.withdrawerAddress = encodeHashToBase64(
    new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(9)])
  );
  await el.handleTransfer();
  return callsTo(enqueueZomeCall, "trigger_transfer_in_request")[0]?.payload;
}

beforeEach(() => {
  enqueueZomeCall.mockReset();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("transfer out while a lane's settings edit is pending", () => {
  beforeEach(() => {
    state.lanes = [laneWithNewest(PENDING)];
    answer(inForceAnswers({ [PENDING]: IN_FORCE }));
  });

  it("offers the lane's bridging agreement in force, not the pending one", async () => {
    const el = await openOnUnit(1);

    expect(offeredNetworks(el)).toEqual(["Ethereum (in force)"]);
  });

  it("parks the spend on the agreement in force, for its agent, citing its definition", async () => {
    const el = await openOnUnit(1);

    expect(await transferTen(el)).toMatchObject({
      ea_id: IN_FORCE_AGREEMENT,
      executor: IN_FORCE_AGENT,
      lane_definitions: [IN_FORCE],
    });
  });
});

describe("transfer out from a lane with no settings in force yet", () => {
  it("offers nothing from that lane", async () => {
    state.lanes = [laneWithNewest(PENDING)];
    answer(inForceAnswers({}));

    const el = await openOnUnit(1);

    expect(offeredUnits(el)).toBe(0);
  });
});

describe("transfer out from a lane with no edit pending", () => {
  it("offers and cites the lane's own settings", async () => {
    state.lanes = [laneWithNewest(IN_FORCE)];
    answer(inForceAnswers({ [IN_FORCE]: IN_FORCE }));

    const el = await openOnUnit(1);

    expect(offeredNetworks(el)).toEqual(["Ethereum (in force)"]);
    expect(await transferTen(el)).toMatchObject({
      ea_id: IN_FORCE_AGREEMENT,
      executor: IN_FORCE_AGENT,
      lane_definitions: [IN_FORCE],
    });
  });
});

describe("transfer in while a lane's settings edit is pending", () => {
  beforeEach(() => {
    state.lanes = [laneWithNewest(PENDING)];
    answer(inForceAnswers({ [PENDING]: IN_FORCE }));
  });

  it("offers the lane's bridge in force, not the pending one", async () => {
    const el = await open("transfer-in");

    expect(optionsOf(el, "#unit-select")).toEqual(["HOT (HOT) on Ethereum (in force)"]);
  });

  it("sends the request to the lane's bridging agent in force", async () => {
    const el = await open("transfer-in");

    expect(await requestTenIn(el)).toMatchObject({ mirroring_bridging_agent: IN_FORCE_AGENT });
  });
});

describe("transfer in from a lane with no settings in force yet", () => {
  it("offers nothing from that lane", async () => {
    state.lanes = [laneWithNewest(PENDING)];
    answer(inForceAnswers({}));

    const el = await open("transfer-in");

    expect(optionsOf(el, "#unit-select")).toEqual([]);
  });
});
