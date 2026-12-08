import { encodeHashToBase64 } from "@holochain/client";
import { sessionManager } from "./session-manager";
import { MOCK_SCENARIOS } from "./mock-scenarios";
import { encodeNetworkJoiningInfo } from "../../utils/network-joining-info";
import type { DiditWithEmailState } from "./joining-service";

/**
 * TEST-ONLY mock conductor backend. Loaded *only* when `VITE_MOCK_CONDUCTOR=1` (gated +
 * dynamically imported at the callZome seam + boot init), so in a production build every
 * call site is dead-code-eliminated and this module is never loaded or run (see
 * initMockConductor for the DCE detail — Vite emits an unreferenced chunk it never loads).
 * The seam is at `callZome`, NOT `enqueueZomeCall`, so the production queue/dedup/ordering/
 * history above it still runs — only the final conductor round-trip is faked.
 *
 * Faithfulness: return shapes mirror the real zome externs (cross-checked against
 * dnas/alliance/zomes/coordinator/transactor/src/** and the TS types in src/types),
 * NOT a fiction tuned to the UI's reader. In particular the agreement registry is
 * real (create stores, get looks up → a wrong/garbage id returns null, so the
 * sync-state "credit-limit agreement exists" check is a genuine check, not an echo).
 */

let _hashCounter = 0;
/** A unique, opaque, base64 ActionHash-shaped id. The UI treats these as opaque. */
function fakeActionHash(): string {
  _hashCounter++;
  const bytes = new Uint8Array(39);
  bytes.set([0x84, 0x29, 0x24], 0); // ActionHash prefix (uhCkk…)
  bytes[36] = (_hashCounter >> 16) & 0xff;
  bytes[37] = (_hashCounter >> 8) & 0xff;
  bytes[38] = _hashCounter & 0xff;
  return encodeHashToBase64(bytes);
}

function fakeAgentPubKey(): Uint8Array {
  const bytes = new Uint8Array(39);
  bytes.set([0x84, 0x20, 0x24], 0); // AgentPubKey prefix (uhCAk…)
  bytes[38] = 1;
  return bytes;
}

function fakeDnaHash(): Uint8Array {
  const bytes = new Uint8Array(39);
  bytes.set([0x84, 0x2d, 0x24], 0); // DnaHash prefix (uhC0k…)
  bytes[38] = 1;
  return bytes;
}

const AGENT = fakeAgentPubKey();
const AGENT_B64 = encodeHashToBase64(AGENT);
const DNA = fakeDnaHash();

/** The AppInfo the mock client reports: one provisioned `alliance` cell whose DNA
 * properties designate the mock agent as progenitor (a plain object — boot-service
 * accepts un-msgpacked properties), so progenitor-gated UI is exercised. */
function mockAppInfo(): any {
  return {
    installed_app_id: "unyt-app-mock",
    agent_pub_key: AGENT,
    cell_info: {
      alliance: [
        {
          type: "provisioned",
          value: {
            cell_id: [DNA, AGENT],
            name: "alliance",
            dna_modifiers: {
              properties: { progenitor_pubkey: AGENT },
              network_seed: "mock",
            },
          },
        },
      ],
    },
    status: { type: "running" },
  };
}

/** TEST-ONLY in-memory fake `AppWebsocket` for the full mock (`VITE_MOCK_CONDUCTOR=1`).
 * No real conductor: `myPubKey` is the mock agent, zome calls route to `mockZomeCall`,
 * `appInfo()` returns {@link mockAppInfo}, and signals are inert. Injected at the
 * connect seam in connection-service.ts and cast to `AppWebsocket`. */
export function makeMockClient(): any {
  return {
    myPubKey: AGENT,
    callZome: (params: any) => mockZomeCall(params),
    appInfo: async () => mockAppInfo(),
    // No real signals to subscribe to; return a no-op unlisten.
    on: (_event: string, _cb: (...args: any[]) => void) => () => {},
    // The shipped app runs over direct Tauri IPC, whose transport carries no socket.
    // Fabricating one here would hide every bug in a socket-shaped liveness probe.
    client: { command: "plugin:holochain|app_request" },
    close: () => {},
    // Diagnostics — never throw.
    dumpNetworkStats: async () => ({
      transport_stats: { backend: "mock", peer_urls: [], connections: [] },
      blocked_message_counts: {},
    }),
    dumpNetworkMetrics: async () => ({}),
    peerMetaInfo: async () => ({}),
  };
}

/** Fractional and separator-bearing as well as round, so a precision regression cannot hide. */
const CLOSING_AMOUNTS = ["1250.75", "480", "12.5"];

function mockClosingBalance(): Record<string, string> {
  return Object.fromEntries(
    state.units.map((u, i) => [String(u.index), CLOSING_AMOUNTS[i % CLOSING_AMOUNTS.length]!])
  );
}

/** Matches the Rust `generate_migration_close_state`. */
function summaryState(): any {
  return {
    opening_balance: {},
    opening_carry_forward_units: {},
    closing_balance: mockClosingBalance(),
    closing_carry_forward_units: {},
    summary_tx: {
      proposals: [],
      commitments: [],
      accepts: [],
      receipts: [],
      rejects: [],
      reclaims: [],
      spend_links: [],
    },
  };
}

// Fixed fake hashes (stable across calls — so seeded lists don't grow on re-fetch).
function hashB64(prefix: number[], tail: number): string {
  const b = new Uint8Array(39);
  b.set(prefix, 0);
  b[38] = tail;
  return encodeHashToBase64(b);
}
const OTHER_AGENT = hashB64([0x84, 0x20, 0x24], 2);
const DNA_SUCCESSOR = hashB64([0x84, 0x2d, 0x24], 2);
const DNA_PREDECESSOR = hashB64([0x84, 0x2d, 0x24], 3);
const GLOBAL_DEF_FIXED = hashB64([0x84, 0x29, 0x24], 50);
const SEEDED_TX_ID = hashB64([0x84, 0x29, 0x24], 99);

/** F5: one actionable Commitment transaction (stable id) so the store's transactions
 * collection is non-empty and transactions-view renders its `repeat()`-with-items — the
 * real lit-html path the B28 directive bug lives on, NOT the empty-state branch. Shaped
 * to types/transactions.ts Transaction + CommitmentDetails; a Commitment yields
 * accept/reject from getPossibleActionsForTransaction, so it lands in the actionable table. */
function seededCommitmentTx(): any {
  return {
    id: SEEDED_TX_ID,
    tx_type: "Commitment",
    amount: { "0": "10" },
    fee: { "0": "0.1" },
    counterparty: [OTHER_AGENT],
    history: [],
    timestamp: 1_700_000_000_000_000,
    creator: OTHER_AGENT,
    details: {
      Commitment: {
        proposal_hash: null,
        payload: "None",
        ledger: { balance: { "0": "10" }, fees_owed: {}, proposed_balance: null },
        global_definition: GLOBAL_DEF_FIXED,
        lane_definitions: [],
      },
    },
    completeness: "Complete",
  };
}

// ---- F3: migration-service HTTP (router) mock — gated, installed once ----------
// The migration close/join flows read the migration-service ROUTER over fetch (NOT
// zome calls), so faking only zome calls would leave them untestable. Patch fetch to
// serve canned /v1/* responses, controllable per-spec via window.__unytMockMigration:
// update-check offers an upgrade by default (so the all-networks banner gate opens);
// migration-options returns NO predecessor by default (a plain fresh join), and the
// join specs set `.predecessor = true` + script `.migrate` to drive W8/W9.
function jsonResponse(obj: any, status = 200): Response {
  return new Response(obj === undefined ? "" : JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
function paramOf(url: string, key: string): string {
  const m = url.match(new RegExp(`[?&]${key}=([^&]+)`));
  return m && m[1] ? decodeURIComponent(m[1]) : "";
}
function installMockFetch(): void {
  const g = globalThis as any;
  if (g.__unytMockFetchInstalled || typeof g.fetch !== "function") return;
  g.__unytMockFetchInstalled = true;
  const realFetch = g.fetch.bind(g);
  g.fetch = async (input: any, init?: any): Promise<Response> => {
    const url = typeof input === "string" ? input : (input?.url ?? "");
    const ctrl = g.__unytMockMigration || {};
    if (url.includes("/v1/update-check")) {
      const pending = ctrl.pending !== false; // default ON
      // Build axis (latest_build) is opt-in per spec: set __unytMockMigration.latestBuild.
      const latest = ctrl.latestBuild ? { latest_build: ctrl.latestBuild } : {};
      return jsonResponse(
        pending
          ? {
              current_dna_hash: paramOf(url, "current_dna_hash"),
              has_upgrade: true,
              target: {
                to_dna_hash: DNA_SUCCESSOR,
                to_version: "v0.2",
                // unyt.dev/releases is on the allowlist whatever release repo the build names, so
                // the Download buttons render in their real enabled state in mocked journeys.
                release_url: "https://unyt.dev/releases/latest",
              },
              ...latest,
            }
          : { current_dna_hash: paramOf(url, "current_dna_hash"), has_upgrade: false, ...latest }
      );
    }
    if (url.includes("/v1/migration-options")) {
      // Real router shape: { to_dna_hash, options: [] | [{ from_dna_hash, from_version }] }
      // (service-migration-service.md § Endpoints) — migration-open-service reads options[0],
      // so a flat body would always parse to null. Empty options = chain root (not an error).
      return jsonResponse({
        to_dna_hash: paramOf(url, "to_dna_hash"),
        options: ctrl.predecessor ? [{ from_dna_hash: DNA_PREDECESSOR, from_version: "v0.1" }] : [],
      });
    }
    if (url.includes("/v1/migrate")) {
      // Scripted via ctrl.migrate: "found" (default) | "not_found" | "transient"
      // | "warranted"; ctrl.migrateFoundAfter = N answers no_close_found to the
      // first N calls then found — the W9 "record appears late" retry journey.
      g.__unytMockMigrateCalls = (g.__unytMockMigrateCalls ?? 0) + 1;
      let mode: string = ctrl.migrate ?? "found";
      if (typeof ctrl.migrateFoundAfter === "number") {
        mode = g.__unytMockMigrateCalls > ctrl.migrateFoundAfter ? "found" : "not_found";
      }
      switch (mode) {
        case "not_found":
          return jsonResponse(
            { error: { code: "no_close_found", message: "no close state found" } },
            404
          );
        case "transient":
          return jsonResponse(
            { error: { code: "all_orgs_unhealthy", message: "no healthy notary" } },
            503
          );
        case "warranted":
          return jsonResponse({ error: { code: "warranted", message: "agent has warrants" } }, 422);
        default:
          // The real router's three-field close package (no bare signature).
          return jsonResponse({
            payload: { closing_state: { closing_balance: { "0": "10" } } },
            notary_signatures: [{ notary: OTHER_AGENT, signature: "mock-signature" }],
            close_action: "mock-close-action",
          });
      }
    }
    if (url.startsWith(MOCK_JOINING_SERVICE_URL)) return mockJoiningService(url, init);
    return realFetch(input, init);
  };
}

// ---- F4: joining-service HTTP mock (didit_with_email) ---------------------------
// The service is remote, so its join is kept in localStorage and outlives a reload. Specs
// steer it through window.__unytMockJoin and join with __UNYT_MOCK_JOINING_CODE__. Poll
// intervals are 1 s, where the service asks for 5 s, or 60 s in review.
const MOCK_JOINING_SERVICE_URL = "https://join.mock.test";
const MOCK_JOIN_KEY = "__unytMockJoin";
const MOCK_JOIN_SESSION = "mock-didit-session";
const MOCK_MEMBRANE_PROOF = "bW9jay1kaWRpdC1wcm9vZg==";
const MOCK_RESEND_WAIT_MS = 45_000;

interface MockJoin {
  state: null | DiditWithEmailState | "ready";
  email: string;
  resendAvailableAt: string;
  offline: boolean;
}

function mockJoinState(): MockJoin {
  const fresh: MockJoin = {
    state: null,
    email: "",
    resendAvailableAt: "",
    offline: false,
  };
  try {
    return { ...fresh, ...JSON.parse(localStorage.getItem(MOCK_JOIN_KEY) ?? "{}") };
  } catch {
    return fresh;
  }
}

function setMockJoin(patch: Partial<MockJoin>): MockJoin {
  const next = { ...mockJoinState(), ...patch };
  localStorage.setItem(MOCK_JOIN_KEY, JSON.stringify(next));
  return next;
}

function serviceError(code: string, message: string, status: number): Response {
  return jsonResponse({ error: { code, message } }, status);
}

function diditChallengeView(join: MockJoin) {
  return [
    {
      id: "didit-1",
      type: "didit_with_email",
      description: "Verify your identity with Didit",
      expires_at: new Date(Date.now() + 24 * 3_600_000).toISOString(),
      metadata: { state: join.state, resend_available_at: join.resendAvailableAt },
    },
  ];
}

function pendingBody(join: MockJoin) {
  return {
    session: MOCK_JOIN_SESSION,
    status: "pending",
    challenges: diditChallengeView(join),
    poll_interval_ms: 1_000,
  };
}

async function mockJoiningService(url: string, init?: any): Promise<Response> {
  const join = mockJoinState();
  // WebKit's own message for a fetch that never reached a server.
  if (join.offline) throw new TypeError("Load failed");
  const path = url.slice(MOCK_JOINING_SERVICE_URL.length).split("?")[0] ?? "";
  const body = init?.body ? JSON.parse(String(init.body)) : {};

  if (path.startsWith("/v1/info")) {
    return jsonResponse({
      happ: { id: "didit-net", name: "Didit Net" },
      auth_methods: ["didit_with_email"],
    });
  }
  if (path === "/v1/join") {
    if (!body.signature) {
      return serviceError("signature_required", "This join must be signed.", 400);
    }
    const started = setMockJoin({
      state: "link_sent",
      email: body.claims?.email ?? "",
      resendAvailableAt: new Date(Date.now() + MOCK_RESEND_WAIT_MS).toISOString(),
    });
    return jsonResponse(pendingBody(started), 201);
  }
  if (path === "/v1/join/resume") {
    if (join.state === null) return serviceError("join_not_found", "No join for this key.", 404);
    if (join.state === "ready") {
      return serviceError("agent_already_joined", "This agent already joined.", 409);
    }
    return jsonResponse(pendingBody(join));
  }
  if (path === "/v1/reconnect") {
    if (join.state !== "ready") {
      return serviceError("agent_not_joined", "This agent key has not completed joining", 403);
    }
    return jsonResponse({ session: MOCK_JOIN_SESSION });
  }
  const sessionPath = path.match(/^\/v1\/join\/([^/]+)\/(status|provision)$/);
  if (!sessionPath || sessionPath[1] !== MOCK_JOIN_SESSION || join.state === null) {
    return serviceError("invalid_session", "Unknown session.", 401);
  }
  if (sessionPath[2] === "provision") {
    return jsonResponse({ roles: { alliance: { membrane_proof: MOCK_MEMBRANE_PROOF } } });
  }
  if (join.state === "ready") return jsonResponse({ session: MOCK_JOIN_SESSION, status: "ready" });
  return jsonResponse(pendingBody(join));
}

function exposeMockJoiningService(): void {
  const g = globalThis as any;
  g.__unytMockJoin = {
    get: mockJoinState,
    set: setMockJoin,
    reset: () => localStorage.removeItem(MOCK_JOIN_KEY),
  };
  g.__UNYT_MOCK_JOINING_CODE__ = encodeNetworkJoiningInfo({
    originalDnaHash: Uint8Array.from([0x84, 0x2d, 0x24, ...new Array(35).fill(0), 7]),
    name: "Didit Net",
    networkSeed: "didit-seed",
    properties: {},
    joiningServiceUrl: MOCK_JOINING_SERVICE_URL,
    happId: "didit-net",
  });
}

const state: {
  globalDefId: string | null;
  globalDef: any | null;
  /** Model a COLD conductor: for this many ms after the first one, every global-definition
   * read fails outright — the cell isn't up yet. This is not "there is no definition", and
   * a gate that cannot tell those apart pops the setup wizard at a progenitor whose
   * definition is sitting safely on their own chain. 0 = reads answer immediately. */
  globalDefReadFailForMs: number;
  globalDefReadFailStart: number | null;
  library: Array<{ id: string; title: string }>;
  /** Real registry: id → agreement. get_smart_agreement looks up here (null if absent),
   * so a wrong creditLimitId in sync-state does NOT spuriously match (no echo). */
  agreements: Map<string, { id: string; title: string; code_template_id?: string }>;
  /** UnitDetail[] captured from the wizard's new_unit_definitions (index = position,
   * 0 = the base/credit unit — transactions-view looks up `index === 0`). */
  units: any[];
  /** Transactions created in-session via create_commitment / create_proposal, newest
   * first — get_history serves these ahead of the fixed seeded item, so an in-shell
   * Pay/Request genuinely lands in History. */
  createdTxs: any[];
  /** What get_ledger answers. */
  ledger: { balance: any; fees_owed: any; proposed_balance: any };
  /** installedAppIds whose chain has been closed — per network, like the real
   * DNA (each network is its own cell; closing one must not close the others). */
  migrationClosedApps: string[];
} = {
  globalDefId: null,
  globalDef: null,
  globalDefReadFailForMs: 0,
  globalDefReadFailStart: null,
  library: [],
  agreements: new Map(),
  units: [],
  createdTxs: [],
  ledger: { balance: {}, fees_owed: {}, proposed_balance: null },
  migrationClosedApps: [],
};

/** TEST-ONLY: pre-seed the in-memory mock state from a scenario fixture, BEFORE
 * the app's first zome call, so it boots straight into a populated network — a set
 * global definition skips the global-init wizard, and units/agreements/history give
 * something to browse. Called by seedMockScenario (mock-scenarios.ts). */
export function seedMockState(fixture: {
  globalDef?: any;
  /** Fail every global-definition read for this many ms — a conductor still coming up. */
  globalDefReadFailForMs?: number;
  units?: any[];
  agreements?: Array<{ id: string; title: string; code_template_id?: string }>;
  library?: Array<{ id: string; title: string }>;
  createdTxs?: any[];
  ledger?: { balance?: any; fees_owed?: any; proposed_balance?: any };
  /** Watch-list entries to pre-seed (app-side IndexedDB, not the DHT). An id with no matching
   * `createdTxs` entry is the unresolvable case the watch table shows as "Details unavailable". */
  watched?: Array<{ id: string; context?: string }>;
}): void {
  if (fixture.globalDef) {
    state.globalDef = fixture.globalDef;
    state.globalDefId = fakeActionHash();
  }
  if (fixture.globalDefReadFailForMs) {
    state.globalDefReadFailForMs = fixture.globalDefReadFailForMs;
    state.globalDefReadFailStart = null;
  }
  if (fixture.units) state.units = fixture.units;
  if (fixture.library) state.library = fixture.library;
  if (fixture.agreements) {
    for (const a of fixture.agreements) state.agreements.set(a.id, a);
  }
  if (fixture.createdTxs) {
    // A fixture holds no import of this module, so it cannot name the mock's identities:
    // a seeded transaction with no author is this agent's, against the mock's other agent.
    // Which side an agent is on decides whose amounts and fee the detail view shows.
    state.createdTxs = fixture.createdTxs.map((tx: any) => ({
      creator: AGENT_B64,
      counterparty: [OTHER_AGENT],
      ...tx,
    }));
  }
  if (fixture.ledger) {
    // Copied, never aliased: MOCK_SCENARIOS is built once at import, so a fixture's own
    // maps would outlive a reset and carry one spec's writes into the next.
    state.ledger = {
      balance: { ...(fixture.ledger.balance ?? state.ledger.balance) },
      fees_owed: { ...(fixture.ledger.fees_owed ?? state.ledger.fees_owed) },
      proposed_balance: fixture.ledger.proposed_balance ?? state.ledger.proposed_balance,
    };
  }
  if (fixture.watched?.length) {
    // Fire-and-forget: the watch table reads this DB when the transactions view mounts, well
    // after boot. A failure here must never take the mock down — it is only fixture data.
    void (async () => {
      try {
        const { watchedTransactionsDB } = await import("../db/watched-transactions-db");
        for (const w of fixture.watched!) await watchedTransactionsDB.watchItem(w.id, w.context);
      } catch (e) {
        console.warn("[mock] could not seed the watch list:", e);
      }
    })();
  }
}

// ---- Opt-in persistence across page reloads (reload specs only) -----------------
// The mock's "DHT" lives in webview memory, so a page reload would wipe it and strand
// boot (no global definition) — unlike a real conductor, whose data survives. A spec
// that tests reload sets localStorage __unytMockPersist="1" BEFORE mutating; state is
// then snapshotted per call and restored on the next module load. Other specs never
// set the flag and keep today's fresh-per-session behavior.
/** The zome layer is cell-scoped in reality; the mock keys per-network state
 * by the active session's app id (the closest stand-in for "which cell"). */
function activeAppId(): string {
  try {
    return sessionManager.currentAppId?.get() ?? "";
  } catch {
    return "";
  }
}

const PERSIST_FLAG = "__unytMockPersist";
const PERSIST_KEY = "__unytMockConductorState";
function persistEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem(PERSIST_FLAG) === "1";
  } catch {
    return false;
  }
}
function persistState(): void {
  if (!persistEnabled()) return;
  try {
    // The cold-conductor read-failure window is a per-LAUNCH condition, not DHT data, so
    // it is deliberately not persisted: a snapshot left by one scenario would otherwise be
    // restored into the next one (restoreState Object.assigns the whole blob) and fail its
    // definition reads for reasons that scenario never asked for.
    const { globalDefReadFailForMs, globalDefReadFailStart, ...durable } = state;
    void globalDefReadFailForMs;
    void globalDefReadFailStart;
    localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({ ...durable, agreements: [...state.agreements.entries()] })
    );
  } catch {
    /* quota / non-DOM */
  }
}
(function restoreState(): void {
  if (!persistEnabled()) return;
  try {
    const raw = localStorage.getItem(PERSIST_KEY);
    if (!raw) return;
    const s = JSON.parse(raw);
    Object.assign(state, { ...s, agreements: new Map(s.agreements) });
  } catch {
    /* corrupt snapshot → fresh state */
  }
})();

// Only these cases mutate `state` — read-heavy polls (get_history, sync checks)
// must not pay a full-state JSON.stringify each call when persistence is on.
const MUTATING_FNS = new Set([
  "initialize_global_definition",
  "create_code_template",
  "create_smart_agreement",
  "create_commitment",
  "create_proposal",
  "close_agent_chain",
]);

/** Resolve a mocked zome call. Anything unmapped returns null (the UI's safe default). */
export function mockZomeCall<T = any>(params: { fn_name: string; payload: any }): Promise<T> {
  const { fn_name, payload } = params;
  let result: any = null;

  switch (fn_name) {
    case "whoami":
      result = AGENT;
      break;

    // ---- global definition (stateful; real shape is GlobalDefinition = Input + {id}) ----
    // The newest definition and the one in force are the same read here: the mock
    // holds one definition rather than a lineage, so the two differ only in the
    // wording of their absence.
    case "get_latest_global_definition":
    case "get_current_global_definition": {
      // A conductor that hasn't finished coming up: the read FAILS. Deliberately NOT the
      // DNA's absence wording — "I cannot answer" and "there is none" are different
      // answers, and treating the first as the second is what pops the setup wizard at a
      // progenitor who has already configured the network.
      if (state.globalDefReadFailForMs > 0) {
        const now = Date.now();
        if (state.globalDefReadFailStart === null) state.globalDefReadFailStart = now;
        if (now - state.globalDefReadFailStart < state.globalDefReadFailForMs) {
          return Promise.reject(new Error("Cell is not yet available for this app"));
        }
      }
      // Absence THROWS, matching the extern (global_definition.rs — `ok_or_else(wasm_error!
      // ("No Global Definition found for current timestamp"))`). Resolving `null` instead
      // would leave the app's absence classifier — the thing that decides "definitively
      // none" vs "could not ask" — unexercised by every mocked test.
      if (!state.globalDef) {
        return Promise.reject(
          new Error(
            fn_name === "get_latest_global_definition"
              ? "No Global Definition found"
              : "No Global Definition found for current timestamp"
          )
        );
      }
      result = { ...state.globalDef, id: state.globalDefId };
      break;
    }
    case "initialize_global_definition":
      // payload: { global_definition, new_unit_definitions }
      state.globalDef = payload?.global_definition ?? {};
      state.globalDefId = fakeActionHash();
      // GlobalUnit = Omit<UnitDetail, "index"> — position becomes the index, so the
      // wizard's units are real UnitDetails afterwards (transfer modal + history render).
      state.units = (payload?.new_unit_definitions ?? []).map((u: any, i: number) => ({
        index: i,
        ...u.definition,
      }));
      result = state.globalDefId;
      break;

    // ---- RAVE library (progenitor "Load Library" — instant here) ----
    case "get_code_templates_lib":
      result = state.library;
      break;
    case "create_code_template": {
      const id = fakeActionHash();
      state.library.push({ id, title: payload?.title ?? "mock-template" });
      result = id;
      break;
    }
    case "create_smart_agreement": {
      const id = fakeActionHash();
      // Register it so get_smart_agreement returns THIS created agreement (not an echo
      // of whatever id is asked for). A garbage id → null → sync stays out of "synced".
      state.agreements.set(id, {
        ...payload,
        id,
        title: payload?.title ?? "mock agreement",
      });
      result = id;
      break;
    }
    case "get_smart_agreement": {
      const id = typeof payload === "string" ? payload : payload?.id;
      result = (id && state.agreements.get(id)) || null;
      break;
    }
    case "get_smart_agreement_all_versions": {
      const id = typeof payload === "string" ? payload : payload?.id;
      const a = id && state.agreements.get(id);
      result = a ? [a] : [];
      break;
    }
    case "get_smart_agreements_for_code_template": {
      const ctId = typeof payload === "string" ? payload : payload?.id;
      result = [...state.agreements.values()].filter(a => a.code_template_id === ctId);
      break;
    }
    case "get_all_my_smart_agreements":
    case "get_all_smart_agreements":
      result = [...state.agreements.values()];
      break;
    case "search_smart_agreement":
      result = [];
      break;

    // ---- code templates / library browsing ----
    case "get_my_code_templates":
    case "get_code_templates_lib_all":
    case "get_code_templates_by_folder":
    case "get_code_template_all_versions":
      result = [];
      break;
    case "get_code_template": {
      const id = typeof payload === "string" ? payload : payload?.id;
      result = state.library.find(t => t.id === id) ?? null;
      break;
    }

    // ---- units / ledger / history (empty defaults for a fresh network) ----
    case "get_history":
      // F5: seed ONE actionable Commitment so the store is non-empty and
      // transactions-view renders its repeat()-with-items (real B28 path, not empty-state).
      // Shape matches transaction-service.getHistory's reader (items / low_boundary / end_of_chain).
      // In-session creates (create_commitment / create_proposal) are served ahead of it.
      result = {
        items: [...state.createdTxs, seededCommitmentTx()],
        low_boundary: null,
        end_of_chain: true,
      };
      break;

    case "create_commitment":
    case "create_proposal": {
      // Real returns: ActionHash. Stored so get_history lists the created transaction —
      // the in-shell Pay/Request → History journey is genuine, not an echo of the seed.
      const id = fakeActionHash();
      const kind = fn_name === "create_commitment" ? "Commitment" : "Proposal";
      state.createdTxs.unshift({
        id,
        tx_type: kind,
        amount: payload?.amount ?? {},
        fee: {},
        counterparty: [payload?.counterparty],
        history: [],
        timestamp: Date.now() * 1000,
        creator: AGENT,
        details: {
          [kind]: {
            ...(kind === "Commitment" ? { proposal_hash: null } : { previous_proposal: null }),
            payload: payload?.note ? { Note: payload.note } : "None",
            ledger: {
              balance: payload?.amount ?? {},
              fees_owed: {},
              proposed_balance: null,
            },
            global_definition: state.globalDefId ?? GLOBAL_DEF_FIXED,
            lane_definitions: payload?.lane_definitions ?? [],
          },
        },
        completeness: "Complete",
      });
      result = id;
      break;
    }

    case "get_global_units_details":
    case "get_global_units":
      result = state.units;
      break;

    case "get_completed_transactions":
    case "get_all_lane":
    case "get_actionable_transactions":
    case "get_all_notification_links":
    case "check_validation_receipts":
    case "get_all_my_executed_raves":
    case "get_incoming_raves":
    case "get_requests_to_execute_agreements":
    case "get_sorted_requests_to_spend":
    case "get_parked_links":
      result = [];
      break;
    case "get_transaction":
      // A seeded transaction resolves; anything else answers null — the same "cannot resolve"
      // the real DNA gives for an id that is not a transaction (a watch entry from another
      // network, an agreement id), which is what renders a watch row as "Details unavailable".
      result = state.createdTxs.find((tx: any) => tx?.id === params.payload) ?? null;
      break;
    case "get_parked_spend":
    case "get_status":
      result = null;
      break;
    case "get_ledger":
      // Real Ledger { balance, fees_owed, proposed_balance? } (types/transactions.ts).
      // A copy: ledger-service fills a missing base-unit balance in on the answer, and a
      // real conductor's answer is not the store it came from.
      result = {
        balance: { ...state.ledger.balance },
        fees_owed: { ...state.ledger.fees_owed },
        proposed_balance: state.ledger.proposed_balance,
      };
      break;
    case "get_my_current_applied_credit_limit":
      result = "0";
      break;
    case "get_latest_conversion_sheet":
      result = null;
      break;
    case "initialize_lane":
    case "update_lane_definition":
      result = fakeActionHash();
      break;

    // ---- migration close side (close-time M-of-N ceremony) ----
    case "preview_migration_state":
      // Real return: SummaryState (close.rs::generate_migration_close_state).
      result = summaryState();
      break;
    case "drop_off_fees":
      result = "No fees owed";
      break;
    case "prepare_closing_summary": {
      // Real return: PrepareCloseResponse { payload, closing_notaries,
      // closing_threshold }: the payload round-trips opaquely through the
      // check requests into close_agent_chain. Threshold/notary count are
      // controllable per-spec via window.__unytMockMigration.close.
      const ctrl = (globalThis as any).__unytMockMigration?.close ?? {};
      const count: number = ctrl.notaries ?? 3;
      const notaries = Array.from({ length: count }, (_, i) => {
        const b = new Uint8Array(39);
        b.set([0x84, 0x20, 0x24], 0);
        b[38] = 100 + i;
        return b;
      });
      result = {
        payload: {
          source_dna_hash: DNA,
          target_dna_hash: DNA_SUCCESSOR,
          agent_pubkey: AGENT,
          chain_top: fakeActionHash(),
          closing_state: summaryState(),
        },
        closing_notaries: notaries,
        closing_threshold: ctrl.threshold ?? 2,
      };
      break;
    }
    case "request_close_check": {
      // Real return: CloseCheckResponse (serde external tagging) from the
      // notary, relayed by call_remote. Scripted per-spec via
      // window.__unytMockMigration.checkScript, an array consumed per call:
      //   { response: "Approved" | "StateMismatch" | "UnableToVerify" |
      //     { Warranted: [...] }, delayMs?: number } |
      //   "hang"  (never resolves → the policy times out and substitutes).
      // Default: every notary approves immediately.
      const g = globalThis as any;
      const script: any[] = g.__unytMockMigration?.checkScript ?? [];
      const step = script.length > 0 ? script.shift() : undefined;
      if (step === "hang") {
        return new Promise<T>(() => {});
      }
      const delayMs: number = step?.delayMs ?? 0;
      const response = step?.response ?? "Approved";
      if (delayMs > 0) {
        return new Promise<T>(resolve => setTimeout(() => resolve(response as T), delayMs));
      }
      result = response;
      break;
    }
    case "close_agent_chain":
      // Real return: ActionHash of the chain-close (close.rs::close_agent_chain).
      // Payload: the prepared payload. Author-time validation is the sole
      // enforcement; the mock records the closed state PER NETWORK (each
      // network is its own cell; the wizard's multi-network resume depends on
      // one network reading closed while another reads open).
      if (!state.migrationClosedApps.includes(activeAppId())) {
        state.migrationClosedApps.push(activeAppId());
      }
      result = fakeActionHash();
      break;
    case "get_migration_close_state":
      // Real return: CommittedClose { payload, close_action }, the package the
      // wizard's resume probe (isClosed) reads.
      result = state.migrationClosedApps.includes(activeAppId())
        ? {
            payload: {
              source_dna_hash: DNA,
              target_dna_hash: DNA_SUCCESSOR,
              agent_pubkey: AGENT,
              closing_state: summaryState(),
            },
            close_action: fakeActionHash(),
          }
        : null;
      break;

    // ---- migration open / restore side ----
    case "verify_if_migrated": {
      // The restore's init-driving probe (real return: bool). Default: the chain
      // opened in the migrated state. A spec models a too-early install — the
      // successor GlobalDefinition not yet in effect — by setting
      // window.__unytMockMigration.gdNotInEffectCalls = N: the first N calls
      // reject like the DNA's `init`, then it succeeds.
      const g = globalThis as any;
      const until = g.__unytMockMigration?.gdNotInEffectCalls ?? 0;
      g.__unytMockVerifyCalls = (g.__unytMockVerifyCalls ?? 0) + 1;
      if (g.__unytMockVerifyCalls <= until) {
        return Promise.reject(
          new Error(
            "Could not resolve a successor GlobalDefinition at init; No Global Definition found for current timestamp"
          )
        );
      }
      result = true;
      break;
    }

    default:
      result = null;
  }

  if (MUTATING_FNS.has(fn_name)) persistState();
  return Promise.resolve(result as T);
}

/** Reset between specs if a fresh mock state is needed (one app session per spec). */
export function __resetMockConductor(): void {
  state.globalDef = null;
  state.globalDefId = null;
  state.globalDefReadFailForMs = 0;
  state.globalDefReadFailStart = null;
  state.library = [];
  state.agreements = new Map();
  state.units = [];
  state.createdTxs = [];
  state.ledger = { balance: {}, fees_owed: {}, proposed_balance: null };
  state.migrationClosedApps = [];
  (globalThis as any).__unytMockMigrateCalls = 0;
  (globalThis as any).__unytMockVerifyCalls = 0;
  try {
    localStorage.removeItem(PERSIST_KEY);
    localStorage.removeItem(PERSIST_FLAG);
    // The active-app binding (index.ts's reload auto-enter) is per-session mock state too;
    // clear it here so a reset can't leave a stale binding that overrides the next
    // scenario's intent (e.g. a picker-start "-open" scenario auto-entering a network).
    localStorage.removeItem("__unytMockActiveApp");
    localStorage.removeItem(MOCK_JOIN_KEY);
  } catch {
    /* non-DOM */
  }
  _hashCounter = 0;
}

/** Seed the mock DHT state + migration control from the active scenario, so the app
 * boots straight into the chosen situation. The name is read at RUNTIME from
 * globalThis.__unytMockScenario (a wdio spec or the launcher sets it) with the
 * build-time VITE_MOCK_SCENARIO as fallback. Called before the fake client's first zome
 * call (via initMockConductor) so the boot trio already sees the seeded data. */
function seedMockScenario(): void {
  const g = globalThis as any;
  const name: string | undefined = g.__unytMockScenario ?? import.meta.env.VITE_MOCK_SCENARIO;
  if (!name) return;
  const scenario = MOCK_SCENARIOS[name];
  if (!scenario) {
    console.warn(
      `[mock] unknown scenario "${name}" — known: ${Object.keys(MOCK_SCENARIOS).join(", ")}`
    );
    return;
  }
  if (scenario.state) seedMockState(scenario.state);
  if (scenario.migration) {
    g.__unytMockMigration = { ...(g.__unytMockMigration ?? {}), ...scenario.migration };
  }
  console.info(`[mock] scenario "${name}" — ${scenario.description}`);
}

/** Initialize the mock backend: install the router-fetch mock, expose the test-only agent
 * key, and seed the active scenario. Invoked EXPLICITLY from the (VITE_MOCK_CONDUCTOR-gated)
 * boot path in index.ts — NOT as a module-load side effect — so this module is side-effect
 * free and clearer to reason about. NB on DCE: in a production build the gate is false, so
 * every call site + `import("./mock-conductor")` is dead-code-eliminated and this module is
 * NEVER loaded or run. Vite still emits an *unreferenced* mock-conductor chunk (it allocates
 * a chunk per dynamic-import target before folding the gate away) — a dead file in the
 * bundle, acceptable for the embedded desktop app. Idempotent (installMockFetch guards on a
 * flag; re-seeding is harmless). */
export function initMockConductor(): void {
  (globalThis as any).__UNYT_MOCK_AGENTS__ = { other: OTHER_AGENT };
  installMockFetch();
  exposeMockJoiningService();
  seedMockScenario();
}
