/**
 * TEST-ONLY named mock scenarios — pure data describing a full mocked app state so a
 * test (or a manual `make tauri-run-mock SCENARIO=…` launch) jumps straight into a
 * chosen situation: a populated network, a pending migration, etc.
 *
 * This file has no behaviour and no imports from the mock backend — `mock-conductor.ts`
 * reads {@link MOCK_SCENARIOS} and does the seeding (avoids a circular import). Both are
 * reachable only under `VITE_MOCK_CONDUCTOR=1`, so they are stripped from production.
 *
 * The active scenario is chosen at RUNTIME (globalThis.__unytMockScenario, set by a wdio
 * spec or the mock launcher; falls back to the build-time VITE_MOCK_SCENARIO), so each
 * test can pick its own without a rebuild.
 *
 * Reuse: add an entry below. `state` shapes the network's data (a set `globalDef` skips
 * the global-init wizard); `migration` drives the update-check / close-ceremony knobs
 * documented in mock-conductor.ts.
 */

import type { InputRule } from "../../types/agreement";

/** The DHT state a scenario pre-seeds into mock-conductor (see its `seedMockState`). */
export interface MockStateFixture {
  globalDef?: any;
  /** Fail every global-definition read for this many ms after the first — a conductor that
   * is still coming up. Models "the read cannot answer yet", which a setup gate must not
   * confuse with "this network has no definition". */
  globalDefReadFailForMs?: number;
  units?: any[];
  agreements?: Array<{
    id: string;
    title: string;
    code_template_id?: string;
    input_rules?: InputRule[];
  }>;
  library?: Array<{ id: string; title: string }>;
  createdTxs?: any[];
  /** What get_ledger answers: the balances card and every spendable check read it. */
  ledger?: { balance?: any; fees_owed?: any; proposed_balance?: any };
  /** Watch-list entries to pre-seed (app-side IndexedDB). An id with no matching `createdTxs`
   * entry cannot resolve — the watch table shows it as a "Details unavailable" row. */
  watched?: Array<{ id: string; context?: string }>;
}

export interface MockScenario {
  /** Human-readable purpose, logged for the running scenario. */
  description: string;
  /** Seeds the mock-conductor DHT state. Absent = fresh/empty (onboarding). */
  state?: MockStateFixture;
  /** Merged onto globalThis.__unytMockMigration — see mock-conductor.ts. */
  migration?: Record<string, unknown>;
}

/** A global definition naming a HOT Reserve. Its presence skips the global-init wizard. */
function mockGlobalDef(): any {
  return {
    lane_def: {
      effective_start_date: 1000,
      expiration_date: 2000,
      special_agents: {
        bridging_agent: { pub_key: "uhCAk_bridge", address_book_data: {} },
        // Full length, so the swap shows the tail a live key shows.
        reserver: {
          pub_key: "uhCAkUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlIAAAAA",
          address_book_data: {},
        },
        ops_accounts: [],
        service_infrastructure_account: { pub_key: "uhCAk_svc", address_book_data: {} },
      },
      rave_agreements: {
        credit_limit_adjustment: "cla",
        bridging_agreement: "",
        proof_of_service: "pos",
      },
      additional_special_agents: [],
      additional_rave_agreements: [],
    },
    oracles: { pricing_oracle: null },
    system_rave_agreements: {
      compute_credit_limit: "ccl",
      compute_transaction_fee: { agreement: "ctf", unit_fees: [] },
    },
  };
}

/** A populated, browsable network: a set global definition naming a HOT Reserve, its two
 * units, and a couple of agreements. The shared basis for every non-empty scenario. */
function networkState(): MockStateFixture {
  return {
    globalDef: mockGlobalDef(),
    units: [
      { index: 0, unit_symbol: "ZF", unit_name: "Fuel", unit_type: "Unyt" },
      // `cla`'s reserve_units debit this unit. Without it the Swap button hides.
      { index: 1, unit_symbol: "HOT", unit_name: "HoloToken", unit_type: "Unyt" },
    ],
    agreements: [
      // These ids are referenced by the seeded global def (system_rave_agreements +
      // lane_def.rave_agreements). Boot's sync-state looks them up by id via
      // get_smart_agreement, so they MUST exist or boot stalls at "Verifying your
      // credit limit". Keep in sync with mockGlobalDef above.
      { id: "ccl", title: "Compute Credit Limit" },
      { id: "ctf", title: "Compute Transaction Fee" },
      {
        id: "cla",
        title: "Credit Limit Adjustment",
        input_rules: [
          {
            name: "reserve_units",
            instruction: { Fixed: { debit_unit_index: "1", credit_unit_index: "0" } },
          },
        ],
      },
      { id: "pos", title: "Proof of Service" },
      // A couple of ordinary agreements to browse.
      { id: "uhCkk_agr_pay", title: "Pay" },
      { id: "uhCkk_agr_request", title: "Request" },
    ],
    library: [
      { id: "uhCkk_ct_pay", title: "Pay" },
      { id: "uhCkk_ct_request", title: "Request" },
    ],
  };
}

/** A payment this agent sent and was charged for: 1% of 40 ZF. It states no author, which
 * the seed reads as this agent, so the detail view has a spender box to put the charge in.
 * A transaction between two other agents has none. */
function feeChargedTx(): any {
  return {
    // A real ActionHash shape, so the detail view truncates it the way it truncates a live one.
    id: "uhCkkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADI",
    tx_type: "Commitment",
    amount: { "0": "-40" },
    fee: { "0": "0.4" },
    history: [],
    timestamp: 1_700_100_000_000_000,
    details: {
      Commitment: {
        proposal_hash: null,
        payload: { Note: "workshop hire" },
        ledger: { balance: { "0": "250.5" }, fees_owed: { "0": "0.4" }, proposed_balance: null },
        global_definition: "uhCkk_gd",
        lane_definitions: [],
      },
    },
    completeness: "Complete",
  };
}

/** A network that charges a transaction fee: 1% on the base unit, nothing on the second.
 * `networkState`'s units carry a placeholder unit_type, which the amount inputs cannot read,
 * so a fee-bearing network states the real MonetaryUnit shape the DNA returns. */
function feeBearingState(): MockStateFixture {
  const state = networkState();
  state.globalDef.system_rave_agreements.compute_transaction_fee.unit_fees = [
    {
      unit_definition: "uhCkk_unit_zf",
      unit_index: 0,
      spender_pay_percent: { numerator: 1, denominator: 100 },
      fee_cap: null,
      fee_trigger: "1",
      exempt_agents: [],
    },
  ];
  const monetary = { MonetaryUnit: { precision: 6, is_external: false } };
  return {
    ...state,
    units: [
      { index: 0, unit_symbol: "ZF", unit_name: "Fuel", unit_type: monetary },
      { index: 1, unit_symbol: "HOT", unit_name: "HoloToken", unit_type: monetary },
    ],
    createdTxs: [feeChargedTx()],
    // Already deducted and not yet collected, so owed rather than spendable.
    ledger: { balance: { "0": "250.5", "1": "40" }, fees_owed: { "0": "0.4" } },
  };
}

const COMPLETED_WATCH_TX_ID = "uhCkk_watch_completed";

/** A watched item that DOES resolve, and is finished — the "safe housekeeping" the readiness
 * gate calls `clear-watch` (as opposed to an unresolvable row, which reads as unresolved). */
function completedWatchTx(): any {
  return {
    id: COMPLETED_WATCH_TX_ID,
    tx_type: "Receipt",
    completeness: "Complete",
    amount: { "0": "12" },
    fee: {},
    counterparty: ["uhCAk_other"],
    history: [],
    timestamp: Date.now() * 1000,
    creator: "uhCAk_me",
    details: {
      Receipt: {
        source: { Accept: "uhCkk_accept" },
        payload: "None",
        ledger: { balance: { "0": "100" }, fees_owed: {} },
      },
    },
  };
}

/** A returning progenitor on a COLD restart: their network is fully configured — the global
 * definition is on their own chain — but for the first seconds the conductor is still coming
 * up and every definition read fails outright.
 *
 * A read that cannot answer is not a network without a definition, and that is the whole
 * trap: swallow the failure into "no definition" and the setup wizard is offered to the very
 * agent who already configured this network — whose submit writes a SECOND definition. The
 * gate must withhold on an unanswered read and act only on an answered one. */
function progenitorColdRestartState(): MockStateFixture {
  return { ...networkState(), globalDefReadFailForMs: 15_000 };
}

// Auto-enter convention. "-open" is a RESERVED scenario-name suffix: a scenario with a
// `state` boots straight into a populated network (its data is pre-seeded), EXCEPT a name
// ending in "-open", which starts at the network picker so a join/restore (migration-open)
// flow can be driven from scratch (its `state` is what the newly-joined network resolves
// to). Do NOT name a non-picker scenario "*-open". Because the Rust side can't import this
// TS, the rule is hand-mirrored in exactly two other places — KEEP THEM IN SYNC:
//   • src-tauri/src/joining/mod.rs   (mock_apps_seeded — seeds a network unless "-open")
//   • ui/white-label/src/index.ts    (auto-enter — sets INSTALLED_APP_ID unless "-open")
// A drift is caught by the quickstart spec's open block (it asserts the picker start).
export const MOCK_SCENARIOS: Record<string, MockScenario> = {
  /** Fresh install: no network, no data — the onboarding / network-picker landing. */
  empty: {
    description: "Fresh install — no network (onboarding / network picker)",
  },

  /** A populated network to browse: global def set (no wizard), units + agreements,
   * no pending migration. */
  network: {
    description: "Populated network — global def, units, agreements; no migration",
    state: networkState(),
    migration: { pending: false },
  },

  /** A returning progenitor restarting onto a conductor that isn't up yet: the setup wizard
   * must stay shut while the definition reads are failing, and boot must complete on its own
   * once they answer. */
  "progenitor-cold-restart": {
    description: "Returning progenitor — configured network, definition reads failing at boot",
    state: progenitorColdRestartState(),
    migration: { pending: false },
  },

  /** A fee-bearing network: the global definition charges 1% on the base unit, the ledger
   * owes uncollected fees, and the seeded history holds a transaction that was charged. The
   * fee-display gallery. */
  fees: {
    description: "Fee-bearing network: charged history, unpaid fees, fee-bearing unit",
    state: feeBearingState(),
    migration: { pending: false },
  },

  /** CLOSE side: a populated network WITH a pending migration on every network — the
   * (undismissable) update banner shows and the close-ceremony wizard is drivable to
   * completion (the mock's notaries approve by default). The migration quick-start. */
  "migration-close": {
    description: "Populated network + pending migration (update banner → close wizard)",
    state: networkState(),
    migration: { pending: true, close: { notaries: 3, threshold: 2 } },
  },

  /** The migration PAUSE + blocked-readiness gallery: a pending migration (so the swap and
   * both bridge transfers render their "App Migration in Progress" stand-in) plus ONE watch entry
   * whose id resolves to nothing — the "Details unavailable" row, which is also what makes
   * Start-migration answer "Unresolved items". */
  "migration-paused": {
    description: "Pending migration + an unresolvable watch entry (pause + unresolved gallery)",
    state: {
      ...networkState(),
      watched: [{ id: "uhCkk_watch_from_another_network", context: "Bridging" }],
    },
    migration: { pending: true },
  },

  /** The other blocked-readiness beat: the watch list holds only a COMPLETE item, so the gate
   * says "clear-watch" rather than "unresolved". Same pending migration. */
  "migration-clear-watch": {
    description: "Pending migration + a completed watch entry (clear-watch gallery)",
    state: {
      ...networkState(),
      createdTxs: [completedWatchTx()],
      watched: [{ id: COMPLETED_WATCH_TX_ID, context: "Proposal created" }],
    },
    migration: { pending: true },
  },

  /** OPEN side: a fresh (new-version) install at the network picker where the router
   * knows a predecessor for the target DNA — opening the join dialog and joining
   * detects the prior account and offers to restore it (W8), completing onto the new
   * DNA. Name ends in "-open" → starts at the picker (see the convention note above).
   * Set `migrateFoundAfter` at runtime to model the "not detected yet → retry" arc. */
  "migration-open": {
    description: "New-version picker + a restorable predecessor (join → W8 restore)",
    state: networkState(),
    migration: { predecessor: true, migrate: "found" },
  },
};
