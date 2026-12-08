import { describe, it, expect, beforeEach, vi } from "vitest";

// Stub the session and the conductor so the mock's own answers are what is under test.
vi.mock("../session-manager", () => ({
  sessionManager: { currentAppId: { get: () => "mock-app" } },
}));
vi.mock("../connection-service", () => ({
  connectionService: { enqueueZomeCall: vi.fn(), callZome: vi.fn(), unytStore: undefined },
}));

import { encodeHashToBase64 } from "@holochain/client";

import { mockZomeCall, seedMockState, __resetMockConductor } from "../mock-conductor";
import { formatBalance } from "../../migration-close-service";
import { unitByIndex } from "../../../utils/formatters";
import type { UnitDetail } from "../../../types/lane";

/** What `initialize_global_definition` records and `get_global_units_details` serves. */
const UNITS = [
  {
    index: 0,
    unit_symbol: "ZF",
    unit_name: "Fuel",
    unit_type: { MonetaryUnit: { precision: 6, is_external: false } },
  },
  {
    index: 1,
    unit_symbol: "HOT",
    unit_name: "HoloToken",
    unit_type: { MonetaryUnit: { precision: 6, is_external: false } },
  },
] as unknown as UnitDetail[];

const call = <T = any>(fn_name: string, payload: unknown = null): Promise<T> =>
  mockZomeCall<T>({ fn_name, payload });

describe("mock-conductor — every balance is a UnitMap keyed by index", () => {
  beforeEach(() => {
    __resetMockConductor();
  });

  it("the closing preview's balance resolves, unit by unit, to an amount and a symbol", async () => {
    seedMockState({ units: UNITS });
    const summary = await call("preview_migration_state");
    const units = (await call<UnitDetail[]>("get_global_units_details")) ?? [];

    const rendered = Object.entries(summary.closing_balance).map(([unit, amount]) => [
      unitByIndex(unit, units)?.unit_name,
      formatBalance(amount as string, unit, units),
    ]);
    expect(rendered).toEqual([
      ["Fuel", "1,250.75 ZF"],
      ["HoloToken", "480 HOT"],
    ]);
  });

  it("carries no entry for a unit the network never defined (which would render bare)", async () => {
    seedMockState({ units: UNITS.slice(0, 1) });
    expect(Object.keys((await call("preview_migration_state")).closing_balance)).toEqual(["0"]);

    __resetMockConductor();
    expect((await call("preview_migration_state")).closing_balance).toEqual({});
  });

  it("the committed close package carries a populated closing state, not an empty one", async () => {
    // Asserted against the literal map, not against the preview: both are built by the
    // same function, so comparing them would hold even if both were empty.
    seedMockState({ units: UNITS });
    await call("close_agent_chain", {});
    const pkg = await call("get_migration_close_state");
    expect(pkg.payload.closing_state.closing_balance).toEqual({ "0": "1250.75", "1": "480" });
  });

  it("the seeded transaction's amount and ledger balance are keyed by index, not by symbol", async () => {
    seedMockState({ units: UNITS });
    const history = await call<any>("get_history");
    const tx = history.items.at(-1);
    expect(Object.keys(tx.amount)).toEqual(["0"]);
    expect(Object.keys(tx.details.Commitment.ledger.balance)).toEqual(["0"]);
    expect(formatBalance(tx.amount["0"], "0", UNITS)).toBe("10 ZF");
  });
});

describe("mock-conductor — what a seeded fixture is allowed to leave unsaid", () => {
  beforeEach(() => {
    __resetMockConductor();
  });

  it("authors a seeded transaction to this agent, so the detail view has a party box to draw", async () => {
    seedMockState({ units: UNITS, createdTxs: [{ id: "uhCkk_sent", amount: { "0": "-40" } }] });

    // The detail view compares `creator` against `connectionService.myPubKeyB64`, so the
    // author has to be this agent's key in the SAME base64 form, not its raw bytes.
    const me = encodeHashToBase64(await call<Uint8Array>("whoami"));
    const tx = (await call<any>("get_history")).items[0];
    expect(tx.creator).toBe(me);
    expect(tx.counterparty).toEqual([expect.not.stringMatching(`^${me}$`)]);
  });

  it("leaves a fixture's own author and counterparty alone", async () => {
    seedMockState({
      units: UNITS,
      createdTxs: [{ id: "uhCkk_theirs", creator: "uhCAk_them", counterparty: ["uhCAk_us"] }],
    });

    const tx = (await call<any>("get_history")).items[0];
    expect(tx.creator).toBe("uhCAk_them");
    expect(tx.counterparty).toEqual(["uhCAk_us"]);
  });

  it("answers the seeded ledger, and forgets it on reset", async () => {
    seedMockState({ ledger: { balance: { "0": "250.5" }, fees_owed: { "0": "0.4" } } });
    expect(await call("get_ledger")).toEqual({
      balance: { "0": "250.5" },
      fees_owed: { "0": "0.4" },
      proposed_balance: null,
    });

    __resetMockConductor();
    expect(await call("get_ledger")).toEqual({
      balance: {},
      fees_owed: {},
      proposed_balance: null,
    });
  });

  it("answers a copy, so a caller writing into the ledger it was handed cannot poison the next read", async () => {
    seedMockState({ ledger: { balance: { "0": "250.5" } } });

    const first = await call<any>("get_ledger");
    first.balance["0"] = "0";
    first.fees_owed["0"] = "999";

    expect(await call("get_ledger")).toMatchObject({
      balance: { "0": "250.5" },
      fees_owed: {},
    });
  });
});

describe("mock-conductor: the two global-definition reads", () => {
  beforeEach(() => {
    __resetMockConductor();
  });

  /**
   * The app classifies the absence of a global definition off the message, and
   * the two externs word it differently. A mock that answered both with the
   * in-force wording would let a classifier keyed on the wrong one pass here and
   * fail against a conductor.
   */
  it("each answers absence in the wording its extern uses", async () => {
    await expect(call("get_current_global_definition")).rejects.toThrow(
      "No Global Definition found for current timestamp"
    );
    await expect(call("get_latest_global_definition")).rejects.toThrow(
      /^No Global Definition found$/
    );
  });

  it("both answer the definition once the network has one", async () => {
    await call("initialize_global_definition", { global_definition: { lane_def: {} } });

    const inForce = await call<any>("get_current_global_definition");
    const newest = await call<any>("get_latest_global_definition");
    expect(newest.id).toBe(inForce.id);
  });
});

describe("mock-conductor: an agreement it created", () => {
  beforeEach(() => {
    __resetMockConductor();
  });

  /** Writing a network's settings reads its agreements' roles back, so an answer without
   * them fails the setup wizard's submit. */
  it("is answered back whole, roles included", async () => {
    const agreement = {
      title: "Lane: blockchain bridge",
      code_template_id: "uhCkk_ct",
      input_rules: [],
      executor_rules: { Any: null },
      roles: [
        {
          ct_role_id: "bridging_agent",
          display_name: "Bridging Agent",
          description: "The bridging agent role",
          qualification: { Authorized: ["uhCAk_me"] },
        },
      ],
      tags: [],
      permissions: { Lane: null },
    };

    const id = await call<string>("create_smart_agreement", agreement);

    expect(await call("get_smart_agreement", id)).toEqual({ ...agreement, id });
  });
});
