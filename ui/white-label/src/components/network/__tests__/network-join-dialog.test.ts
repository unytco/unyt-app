import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { pressBack } from "../../../__test-utils__/back-press";

vi.mock("../../../utils/platform", async importOriginal => ({
  ...(await importOriginal<object>()),
  onBackPress: (await import("../../../__test-utils__/back-press")).onBackPress,
}));

/**
 * Component tests for <network-join-dialog>'s migration-aware join (happy-dom):
 * the pre-install check (W8 restore / W9 fork / transient-retry), the
 * install-only-after-choice ordering, and the package riding the install as
 * init_properties (passed into joinApp, not the network-joined event).
 * network-manager / joining-service / the migration services are mocked; the
 * real joining code en/decoder is used.
 */

const {
  joinAppMock,
  installAppMock,
  checkJoiningAuthMock,
  ensureAgentKeyMock,
  tryReconnectMock,
  findByDnaHashMock,
  joiningServiceMock,
  migrationOptionsMock,
  requestMigrationMock,
  guardActionMock,
  networkManagerMock,
  polling,
} = await vi.hoisted(async () => {
  const { Signal } = await import("@tnesh-stack/signals");
  // A real signal, so the dialog's own watcher sees an approval wait begin and end.
  const polling = new Signal.State(false);
  return {
    polling,
    joinAppMock: vi.fn(),
    installAppMock: vi.fn(),
    checkJoiningAuthMock: vi.fn(),
    ensureAgentKeyMock: vi.fn(),
    tryReconnectMock: vi.fn(),
    findByDnaHashMock: vi.fn((_hash: Uint8Array): unknown => undefined),
    networkManagerMock: { agentKey: "uhCAk_test_agent" },
    joiningServiceMock: {
      state: { get: () => ({ phase: "idle" as const }), set: vi.fn() },
      polling,
      refusePolling: vi.fn(),
      reset: vi.fn(),
      restore: vi.fn(() => null),
      fetchInfo: vi.fn(),
      stopPolling: vi.fn(),
      startPolling: vi.fn(),
      updatePhase: vi.fn(),
      startJoin: vi.fn(),
      verifyChallenge: vi.fn(),
      fetchProvision: vi.fn(),
    },
    migrationOptionsMock: vi.fn(),
    requestMigrationMock: vi.fn(),
    guardActionMock: vi.fn(() => false),
  };
});

// `networkManagerMock` IS the exported mock object (mutated in place via
// Object.assign), not copied by value, so a test can flip `.agentKey`
// between "" and a real key and have `network-join-dialog.ts`'s own
// `networkManager.agentKey` reads see it.
const { saveJoinEmailMock, savedJoinEmailMock } = vi.hoisted(() => ({
  saveJoinEmailMock: vi.fn(),
  savedJoinEmailMock: vi.fn(
    async (_valueNetwork: string): Promise<string | undefined> => undefined
  ),
}));
vi.mock("../../../services/voucher-service", async importActual => ({
  ...(await importActual<typeof import("../../../services/voucher-service")>()),
  saveJoinEmail: saveJoinEmailMock,
  savedJoinEmail: savedJoinEmailMock,
}));

vi.mock("../../../services/client/network-manager", () => ({
  networkManager: Object.assign(networkManagerMock, {
    joinApp: joinAppMock,
    installApp: installAppMock,
    checkJoiningAuth: checkJoiningAuthMock,
    ensureAgentKey: ensureAgentKeyMock,
    tryReconnect: tryReconnectMock,
    findByDnaHash: findByDnaHashMock,
  }),
}));

vi.mock("../../../services/client/joining-service", async importOriginal => ({
  ...(await importOriginal<typeof import("../../../services/client/joining-service")>()),
  joiningService: joiningServiceMock,
}));

vi.mock("../../../services/migration-mode-service", () => ({
  migrationModeService: { guardAction: guardActionMock },
}));

vi.mock("../../../services/migration-open-service", () => ({
  migrationOptions: migrationOptionsMock,
  requestMigration: requestMigrationMock,
}));

vi.mock("../../../services/migration-close-service", () => ({
  // The dialog passes [], so this can only ever return the bare amount.
  formatBalance: (amount: unknown, unitIndex: string, units: any[]) => {
    const unit = units.find(u => u.index === Number(unitIndex));
    return unit ? `${amount} ${unit.unit_symbol}` : `${amount}`;
  },
}));

import "../network-join-dialog";
import { encodeHashToBase64 } from "@holochain/client";
import { encode } from "@msgpack/msgpack";
import { encodeNetworkJoiningInfo } from "../../../utils/network-joining-info";
import { getCopy } from "../../../copy/copy";

const CODE = encodeNetworkJoiningInfo({
  originalDnaHash: new Uint8Array(39).fill(7),
  name: "alpha-net",
  networkSeed: "seed-1",
  properties: {},
  joiningServiceUrl: "https://join.test",
  happId: "alpha-happ",
});

const PKG = {
  payload: { dna_hash: "uhC0k_old", closing_state: { closing_balance: { "0": "120" } } },
  notary_signatures: [{ notary: "n1", signature: "s1" }],
  close_action: "uhCkk_close",
};

async function nextFrame(el: any): Promise<void> {
  await el.updateComplete;
}
function flush(times = 3): Promise<void> {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < times; i++) p = p.then(() => new Promise(r => setTimeout(r, 0)));
  return p;
}

async function mountWithCode(code = CODE): Promise<any> {
  const el: any = document.createElement("network-join-dialog");
  el.open = true;
  document.body.appendChild(el);
  await nextFrame(el);
  const textarea = el.shadowRoot.querySelector("textarea") as HTMLTextAreaElement;
  textarea.value = code;
  textarea.dispatchEvent(new Event("input"));
  await nextFrame(el);
  return el;
}

function query(el: any, testid: string): HTMLElement | null {
  return el.shadowRoot.querySelector(`[data-testid="${testid}"]`);
}

describe("network-join-dialog — migration-aware join", () => {
  beforeEach(() => {
    networkManagerMock.agentKey = "uhCAk_test_agent";
    joinAppMock.mockReset().mockResolvedValue({ installed_app_id: "app-new" });
    installAppMock.mockReset().mockResolvedValue({ installed_app_id: "app-recovered" });
    saveJoinEmailMock.mockReset().mockResolvedValue(undefined);
    checkJoiningAuthMock.mockReset().mockResolvedValue({ needsInteractiveAuth: false });
    ensureAgentKeyMock.mockReset().mockResolvedValue("uhCAk_test_agent");
    // No ready session to recover by default, so the existing join/interactive-auth
    // path below is what every pre-existing test in this file still exercises.
    tryReconnectMock.mockReset().mockResolvedValue(null);
    migrationOptionsMock.mockReset();
    requestMigrationMock.mockReset();
    guardActionMock.mockReset().mockReturnValue(false);
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("a chain-root network (definitive 'none') joins straight through", async () => {
    migrationOptionsMock.mockResolvedValue({ kind: "none" });
    const el = await mountWithCode();
    const joined: CustomEvent[] = [];
    el.addEventListener("network-joined", (e: CustomEvent) => joined.push(e));

    query(el, "unyt-join-submit")!.click();
    await flush(5);

    expect(requestMigrationMock).not.toHaveBeenCalled();
    expect(joinAppMock).toHaveBeenCalledTimes(1);
    expect(joined).toHaveLength(1);
    expect(joined[0]!.detail.migrationPackage).toBeUndefined();
  });

  it("a DOWN router (transient options lookup) does NOT silently fresh-install — it holds on the retryable fork", async () => {
    // W8 is now the ONLY migration-open guard, so a transient options lookup
    // (router down / non-2xx / bad body) must never be read as "no predecessor":
    // that would fresh-install a carried-forward account past a down router,
    // losing its restore. It holds on the fork instead — nothing installs.
    migrationOptionsMock.mockResolvedValue({ kind: "transient", code: "unable_to_verify" });
    const el = await mountWithCode();
    const joined: CustomEvent[] = [];
    el.addEventListener("network-joined", (e: CustomEvent) => joined.push(e));

    query(el, "unyt-join-submit")!.click();
    await flush(5);
    await nextFrame(el);

    // No install, no join event — and the notary read was never even reached.
    expect(joinAppMock).not.toHaveBeenCalled();
    expect(requestMigrationMock).not.toHaveBeenCalled();
    expect(joined).toHaveLength(0);
    // Left on the retryable decision with the transient cause line (not "no record").
    expect(query(el, "unyt-join-fork")).not.toBe(null);
    expect(query(el, "unyt-join-fork-notice")).not.toBe(null);
    expect(el.shadowRoot.textContent).toContain("Couldn't retrieve your migration info");
    expect(el.shadowRoot.textContent).not.toContain("No migration record found");
  });

  it("recovers from a transient options lookup on re-check → a now-healthy 'none' proceeds fresh", async () => {
    migrationOptionsMock
      .mockResolvedValueOnce({ kind: "transient", code: "unable_to_verify" })
      .mockResolvedValueOnce({ kind: "none" });
    const el = await mountWithCode();

    query(el, "unyt-join-submit")!.click();
    await flush(5);
    await nextFrame(el);
    // Held on the fork; nothing installed while the router was unreachable.
    expect(query(el, "unyt-join-fork")).not.toBe(null);
    expect(joinAppMock).not.toHaveBeenCalled();

    // "check again" re-runs the options lookup; the healthy 'none' now proceeds.
    query(el, "unyt-join-recheck")!.click();
    await flush(5);
    expect(joinAppMock).toHaveBeenCalledTimes(1);
    expect(joinAppMock.mock.calls[0]![1]).toBeUndefined();
  });

  it("checks for migration BEFORE any install (found → W8, nothing installed yet)", async () => {
    migrationOptionsMock.mockResolvedValue({
      kind: "predecessor",
      predecessor: { from_dna_hash: "uhC0k_old", from_version: "alliance-v0.1.0" },
    });
    requestMigrationMock.mockResolvedValue({ kind: "package", package: PKG });
    const el = await mountWithCode();

    query(el, "unyt-join-submit")!.click();
    await flush(5);
    await nextFrame(el);

    // W8 offer is up; the to-DNA + agent key went to the router; NOTHING installed.
    expect(requestMigrationMock).toHaveBeenCalledTimes(1);
    const [to, agent] = requestMigrationMock.mock.calls[0]!;
    expect(typeof to).toBe("string");
    expect(agent).toBe("uhCAk_test_agent");
    expect(query(el, "unyt-join-restore")).not.toBe(null);
    const balanceRow = el.shadowRoot.querySelector(".balance-rows .preview-row")!;
    expect(balanceRow.textContent!.trim()).toBe("120");
    expect(joinAppMock).not.toHaveBeenCalled();
  });

  it("the restore card promises the balance back without naming the predecessor's DNA label", async () => {
    // `from_version` is a DNA registry label ("alliance-v0.94.0"), a different series from
    // the app version. The router still sends it; the card must not consume it.
    migrationOptionsMock.mockResolvedValue({
      kind: "predecessor",
      predecessor: { from_dna_hash: "uhC0k_old", from_version: "alliance-v0.94.0" },
    });
    requestMigrationMock.mockResolvedValue({ kind: "package", package: PKG });
    const el = await mountWithCode();

    query(el, "unyt-join-submit")!.click();
    await flush(5);
    await nextFrame(el);

    const card = query(el, "unyt-join-restore")!;
    const text = card.textContent!.replace(/\s+/g, " ");
    expect(text).toContain("Your balance will be restored when you join.");
    expect(text).not.toContain("alliance");
    expect(text).not.toContain("v0.94.0");
    // The one genuine "previous account" claim on this surface stays.
    expect(text).toContain("We found your previous account on this network");
  });

  it("an empty closing balance says the history carries over, with no dash", async () => {
    migrationOptionsMock.mockResolvedValue({
      kind: "predecessor",
      predecessor: { from_dna_hash: "uhC0k_old", from_version: "alliance-v0.94.0" },
    });
    requestMigrationMock.mockResolvedValue({
      kind: "package",
      package: {
        ...PKG,
        payload: { dna_hash: "uhC0k_old", closing_state: { closing_balance: {} } },
      },
    });
    const el = await mountWithCode();

    query(el, "unyt-join-submit")!.click();
    await flush(5);
    await nextFrame(el);

    const text = query(el, "unyt-join-restore")!.textContent!.replace(/\s+/g, " ");
    expect(text).toContain("No balance to restore. Your account history carries over.");
    expect(el.shadowRoot.querySelector(".balance-rows")).toBe(null);
  });

  it("the restore balance is amounts only, with no unit label or symbol anywhere on the card", async () => {
    // A symbol here would name a different network's unit, directly above the
    // irreversible Complete-migration button.
    migrationOptionsMock.mockResolvedValue({
      kind: "predecessor",
      predecessor: { from_dna_hash: "uhC0k_old", from_version: "alliance-v0.1.0" },
    });
    requestMigrationMock.mockResolvedValue({ kind: "package", package: PKG });
    const el = await mountWithCode();

    query(el, "unyt-join-submit")!.click();
    await flush(5);
    await nextFrame(el);

    const balanceRow = el.shadowRoot.querySelector(".balance-rows .preview-row")!;
    expect(balanceRow.textContent!.trim()).toBe("120");
    // No label column at all, rather than an empty one.
    expect(balanceRow.querySelector(".preview-key")).toBe(null);
    expect(query(el, "unyt-join-restore")!.textContent).not.toMatch(/Ⓤ|HOT|Fuel/);
  });

  it("W8 confirm passes the package into the install as init_properties", async () => {
    migrationOptionsMock.mockResolvedValue({
      kind: "predecessor",
      predecessor: { from_dna_hash: "uhC0k_old", from_version: "alliance-v0.1.0" },
    });
    requestMigrationMock.mockResolvedValue({ kind: "package", package: PKG });
    const el = await mountWithCode();
    const joined: CustomEvent[] = [];
    el.addEventListener("network-joined", (e: CustomEvent) => joined.push(e));

    query(el, "unyt-join-submit")!.click();
    await flush(5);
    await nextFrame(el);
    query(el, "unyt-join-restore-confirm")!.click();
    await flush(5);

    expect(joinAppMock).toHaveBeenCalledTimes(1);
    // The package rides the install as init_properties (2nd joinApp arg), not the
    // network-joined event; only the target DNA hash rides the event now.
    expect(joinAppMock.mock.calls[0]![1]).toEqual(PKG);
    expect(joined).toHaveLength(1);
    expect(joined[0]!.detail.migrationPackage).toBeUndefined();
    expect(typeof joined[0]!.detail.migrationToDnaB64).toBe("string");
    // The predecessor the router named rides it too, so the shell can carry that network's
    // contacts into the successor.
    expect(joined[0]!.detail.migrationFromDnaB64).toBe("uhC0k_old");
  });

  it("a fresh join names no predecessor for the shell to carry contacts from", async () => {
    migrationOptionsMock.mockResolvedValue({ kind: "none" });
    const el = await mountWithCode();
    const joined: CustomEvent[] = [];
    el.addEventListener("network-joined", (e: CustomEvent) => joined.push(e));

    query(el, "unyt-join-submit")!.click();
    await flush(5);

    expect(joined).toHaveLength(1);
    expect(joined[0]!.detail.migrationFromDnaB64).toBeUndefined();
    expect(joined[0]!.detail.migrationToDnaB64).toBeUndefined();
  });

  it("declaring yourself new on a successor network carries no contacts", async () => {
    migrationOptionsMock.mockResolvedValue({
      kind: "predecessor",
      predecessor: { from_dna_hash: "uhC0k_old", from_version: "alliance-v0.1.0" },
    });
    requestMigrationMock.mockResolvedValue({ kind: "no_close_found" });
    const el = await mountWithCode();
    const joined: CustomEvent[] = [];
    el.addEventListener("network-joined", (e: CustomEvent) => joined.push(e));

    query(el, "unyt-join-submit")!.click();
    await flush(5);
    await nextFrame(el);
    query(el, "unyt-join-fresh")!.click();
    await flush(5);

    expect(joined).toHaveLength(1);
    expect(joined[0]!.detail.migrationFromDnaB64).toBeUndefined();
  });

  it("definitive no_close_found shows the W9 fork; 'I'm new' joins fresh", async () => {
    migrationOptionsMock.mockResolvedValue({
      kind: "predecessor",
      predecessor: { from_dna_hash: "uhC0k_old", from_version: "alliance-v0.1.0" },
    });
    requestMigrationMock.mockResolvedValue({ kind: "no_close_found" });
    const el = await mountWithCode();
    const joined: CustomEvent[] = [];
    el.addEventListener("network-joined", (e: CustomEvent) => joined.push(e));

    query(el, "unyt-join-submit")!.click();
    await flush(5);
    await nextFrame(el);

    expect(query(el, "unyt-join-fork")).not.toBe(null);
    expect(joinAppMock).not.toHaveBeenCalled();

    query(el, "unyt-join-fresh")!.click();
    await flush(5);

    expect(joinAppMock).toHaveBeenCalledTimes(1);
    // Fresh join carries no package into the install.
    expect(joinAppMock.mock.calls[0]![1]).toBeUndefined();
  });

  it("W9 'I'm migrating, check again' retries the check without installing", async () => {
    migrationOptionsMock.mockResolvedValue({
      kind: "predecessor",
      predecessor: { from_dna_hash: "uhC0k_old", from_version: "alliance-v0.1.0" },
    });
    requestMigrationMock
      .mockResolvedValueOnce({ kind: "no_close_found" })
      .mockResolvedValueOnce({ kind: "package", package: PKG });
    const el = await mountWithCode();

    query(el, "unyt-join-submit")!.click();
    await flush(5);
    await nextFrame(el);
    expect(query(el, "unyt-join-fork")).not.toBe(null);

    query(el, "unyt-join-recheck")!.click();
    await flush(5);
    await nextFrame(el);

    // The late-found record now offers W8 — still nothing installed.
    expect(requestMigrationMock).toHaveBeenCalledTimes(2);
    expect(query(el, "unyt-join-restore")).not.toBe(null);
    expect(joinAppMock).not.toHaveBeenCalled();
  });

  it("a transient service failure lands on the decision card with a cause notice — not the plain no-record line", async () => {
    migrationOptionsMock.mockResolvedValue({
      kind: "predecessor",
      predecessor: { from_dna_hash: "uhC0k_old", from_version: "alliance-v0.1.0" },
    });
    requestMigrationMock.mockResolvedValue({ kind: "transient", code: "all_orgs_unhealthy" });
    const el = await mountWithCode();

    query(el, "unyt-join-submit")!.click();
    await flush(5);
    await nextFrame(el);

    // Both paths stay available (the user is never locked out), but the cause
    // line signals a retrieval problem — it must not read as a definitive no-record.
    expect(query(el, "unyt-join-fork")).not.toBe(null);
    expect(query(el, "unyt-join-fork-notice")).not.toBe(null);
    expect(el.shadowRoot.textContent).toContain("Couldn't retrieve your migration info");
    expect(el.shadowRoot.textContent).not.toContain("No migration record found");
    expect(joinAppMock).not.toHaveBeenCalled();

    // "I'm migrating, check again" doubles as the retry → recovered → W8.
    requestMigrationMock.mockResolvedValue({ kind: "package", package: PKG });
    query(el, "unyt-join-recheck")!.click();
    await flush(5);
    await nextFrame(el);
    expect(query(el, "unyt-join-restore")).not.toBe(null);
  });

  it("an unexpected rejection in the check (keystore failure) lands on the recoverable fork, not a stuck spinner", async () => {
    // ensureAgentKey can reject (lair locked) — that rejection settles the check's
    // race before the timeout can, so without a catch the spinner would hang forever.
    migrationOptionsMock.mockResolvedValue({
      kind: "predecessor",
      predecessor: { from_dna_hash: "uhC0k_old", from_version: "alliance-v0.1.0" },
    });
    ensureAgentKeyMock.mockRejectedValue(new Error("lair locked"));
    const el = await mountWithCode();

    query(el, "unyt-join-submit")!.click();
    await flush(5);
    await nextFrame(el);

    // Recovered onto the fork with a cause line — no stuck spinner, nothing installed.
    expect(query(el, "unyt-join-fork")).not.toBe(null);
    expect(query(el, "unyt-join-checking")).toBe(null);
    expect(el.shadowRoot.textContent).toContain("Couldn't retrieve your migration info");
    expect(joinAppMock).not.toHaveBeenCalled();
  });

  it("a definitive error from the notary read shows the fork with the server-supplied message", async () => {
    migrationOptionsMock.mockResolvedValue({
      kind: "predecessor",
      predecessor: { from_dna_hash: "uhC0k_old", from_version: "alliance-v0.1.0" },
    });
    requestMigrationMock.mockResolvedValue({
      kind: "error",
      code: "unreachable_target",
      message: "no route to the notary",
    });
    const el = await mountWithCode();

    query(el, "unyt-join-submit")!.click();
    await flush(5);
    await nextFrame(el);

    expect(query(el, "unyt-join-fork")).not.toBe(null);
    expect(query(el, "unyt-join-fork-notice")).not.toBe(null);
    expect(el.shadowRoot.textContent).toContain("no route to the notary");
    expect(joinAppMock).not.toHaveBeenCalled();
  });

  it("a definitive no-record shows the plain fork line, without a cause notice", async () => {
    migrationOptionsMock.mockResolvedValue({
      kind: "predecessor",
      predecessor: { from_dna_hash: "uhC0k_old", from_version: "alliance-v0.1.0" },
    });
    requestMigrationMock.mockResolvedValue({ kind: "no_close_found" });
    const el = await mountWithCode();

    query(el, "unyt-join-submit")!.click();
    await flush(5);
    await nextFrame(el);

    expect(query(el, "unyt-join-fork")).not.toBe(null);
    expect(query(el, "unyt-join-fork-notice")).toBe(null);
    expect(el.shadowRoot.textContent).toContain("No migration record found");
  });

  it("a warranted account lands on a TERMINAL card — only 'join fresh', no migrate question or re-check", async () => {
    migrationOptionsMock.mockResolvedValue({
      kind: "predecessor",
      predecessor: { from_dna_hash: "uhC0k_old", from_version: "alliance-v0.1.0" },
    });
    requestMigrationMock.mockResolvedValue({ kind: "warranted" });
    const el = await mountWithCode();

    query(el, "unyt-join-submit")!.click();
    await flush(5);
    await nextFrame(el);

    // A warranted predecessor CAN'T be migrated: its own terminal card, NOT the
    // generic fork card — no migrate-vs-new question, no futile re-check.
    const warrantedCard = query(el, "unyt-join-warranted");
    expect(warrantedCard).not.toBe(null);
    // Muted amber warning accent marks the terminal/dead-end nature.
    expect(warrantedCard!.classList.contains("warning")).toBe(true);
    const warrantedHeading = query(el, "unyt-join-warranted-notice");
    expect(warrantedHeading!.classList.contains("warning-headline")).toBe(true);
    expect(query(el, "unyt-join-fork")).toBe(null);
    expect(el.shadowRoot.textContent).toContain("warranted and can't be migrated");
    expect(el.shadowRoot.textContent).not.toContain("Are you new here");
    expect(query(el, "unyt-join-recheck")).toBe(null);
    expect(query(el, "unyt-join-warranted-fresh")).not.toBe(null);
    expect(joinAppMock).not.toHaveBeenCalled();

    // The sole action is a fresh join — no package rides the install.
    query(el, "unyt-join-warranted-fresh")!.click();
    await flush(5);
    expect(joinAppMock).toHaveBeenCalledTimes(1);
    expect(joinAppMock.mock.calls[0]![1]).toBeUndefined();
  });

  it("migration mode blocks the join entirely (guard fires first)", async () => {
    guardActionMock.mockReturnValue(true);
    const el = await mountWithCode();
    query(el, "unyt-join-submit")!.click();
    await flush(2);
    expect(migrationOptionsMock).not.toHaveBeenCalled();
    expect(joinAppMock).not.toHaveBeenCalled();
  });

  it("an outside (overlay) click does NOT dismiss, but the ✕ close control does", async () => {
    const el = await mountWithCode();
    const closed: Event[] = [];
    el.addEventListener("close", (e: Event) => closed.push(e));

    // A backdrop/outside click must NOT close — that would discard a migration
    // choice (or abandon an in-flight join) by accident.
    (el.shadowRoot.querySelector(".overlay") as HTMLElement).click();
    await nextFrame(el);
    expect(closed).toHaveLength(0);

    // The explicit ✕ is the deliberate dismiss.
    query(el, "unyt-join-close")!.click();
    await nextFrame(el);
    expect(closed).toHaveLength(1);
  });

  it("Escape closes the dialog — the same deliberate dismiss as the ✕", async () => {
    const el = await mountWithCode();
    const closed: Event[] = [];
    el.addEventListener("close", (e: Event) => closed.push(e));

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextFrame(el);
    expect(closed).toHaveLength(1);
  });

  describe("reconnect first (JOINING_SERVICE_API.md section 4.1)", () => {
    it("an interrupted install recovers silently via reconnect, even on a network that would otherwise require interactive auth for a fresh join", async () => {
      migrationOptionsMock.mockResolvedValue({ kind: "none" });
      tryReconnectMock.mockResolvedValue({
        roles: { alliance: { membrane_proof: "recovered-proof" } },
      });
      // Configured to prove reconnect is tried BEFORE this gate is ever
      // consulted, not merely before join: if the gate ran first, this would
      // flip the dialog to the interactive email-code form instead of installing.
      checkJoiningAuthMock.mockResolvedValue({ needsInteractiveAuth: true });
      const el = await mountWithCode();
      const joined: CustomEvent[] = [];
      el.addEventListener("network-joined", (e: CustomEvent) => joined.push(e));

      query(el, "unyt-join-submit")!.click();
      await flush(5);

      expect(tryReconnectMock).toHaveBeenCalledWith(
        "https://join.test",
        "uhCAk_test_agent",
        "alpha-happ"
      );
      expect(checkJoiningAuthMock).not.toHaveBeenCalled();
      expect(joinAppMock).not.toHaveBeenCalled();
      expect(installAppMock).toHaveBeenCalledWith(
        "alpha-net",
        "seed-1",
        {},
        { roles: { alliance: { membrane_proof: "recovered-proof" } } },
        "https://join.test",
        undefined,
        "alpha-happ"
      );
      expect(saveJoinEmailMock).toHaveBeenCalledWith(
        "app-recovered",
        "https://join.test",
        undefined
      );
      expect(joined).toHaveLength(1);
    });

    it("a recovered reconnect still carries the W8 migration package into the install", async () => {
      migrationOptionsMock.mockResolvedValue({
        kind: "predecessor",
        predecessor: { from_dna_hash: "uhC0k_old", from_version: "alliance-v0.1.0" },
      });
      requestMigrationMock.mockResolvedValue({ kind: "package", package: PKG });
      tryReconnectMock.mockResolvedValue({
        roles: { alliance: { membrane_proof: "recovered-proof" } },
      });
      const el = await mountWithCode();
      const joined: CustomEvent[] = [];
      el.addEventListener("network-joined", (e: CustomEvent) => joined.push(e));

      query(el, "unyt-join-submit")!.click();
      await flush(5);
      await nextFrame(el);
      query(el, "unyt-join-restore-confirm")!.click();
      await flush(5);

      expect(tryReconnectMock).toHaveBeenCalledWith(
        "https://join.test",
        "uhCAk_test_agent",
        "alpha-happ"
      );
      expect(installAppMock).toHaveBeenCalledWith(
        "alpha-net",
        "seed-1",
        {},
        { roles: { alliance: { membrane_proof: "recovered-proof" } } },
        "https://join.test",
        PKG,
        "alpha-happ"
      );
      expect(saveJoinEmailMock).toHaveBeenCalledWith(
        "app-recovered",
        "https://join.test",
        "uhC0k_old"
      );
      expect(joined).toHaveLength(1);
      expect(typeof joined[0]!.detail.migrationToDnaB64).toBe("string");
    });

    it("reconnect is attempted before checkJoiningAuth even when nothing is recovered", async () => {
      migrationOptionsMock.mockResolvedValue({ kind: "none" });
      const order: string[] = [];
      tryReconnectMock.mockImplementation(async () => {
        order.push("tryReconnect");
        return null;
      });
      checkJoiningAuthMock.mockImplementation(async () => {
        order.push("checkJoiningAuth");
        return { needsInteractiveAuth: false };
      });
      const el = await mountWithCode();

      query(el, "unyt-join-submit")!.click();
      await flush(5);

      expect(order).toEqual(["tryReconnect", "checkJoiningAuth"]);
      expect(joinAppMock).toHaveBeenCalledTimes(1);
    });

    it("skips reconnect for a brand new agent key, since there is nothing yet to recover", async () => {
      migrationOptionsMock.mockResolvedValue({ kind: "none" });
      networkManagerMock.agentKey = "";
      const el = await mountWithCode();

      query(el, "unyt-join-submit")!.click();
      await flush(5);

      expect(tryReconnectMock).not.toHaveBeenCalled();
      expect(checkJoiningAuthMock).toHaveBeenCalled();
      expect(joinAppMock).toHaveBeenCalledTimes(1);
    });

    it("a reconnect failure lands on the retryable fork card, the same as any other join/install failure", async () => {
      migrationOptionsMock.mockResolvedValue({ kind: "none" });
      tryReconnectMock.mockRejectedValue(new Error("agent revoked"));
      const el = await mountWithCode();

      query(el, "unyt-join-submit")!.click();
      await flush(5);
      await nextFrame(el);

      expect(query(el, "unyt-join-fork")).not.toBe(null);
      expect(joinAppMock).not.toHaveBeenCalled();
    });
  });

  describe("a joining code with no happId (a network never registered with the service)", () => {
    // A network created directly (network-create-dialog never sets a happId)
    // is shared through this exact code shape. It must stay joinable
    // through the service's own static scope, not be treated as broken.
    async function mountWithStaticCode(): Promise<any> {
      const staticCode = encodeNetworkJoiningInfo({
        originalDnaHash: new Uint8Array(39).fill(3),
        name: "static-net",
        networkSeed: "seed-static",
        properties: {},
        joiningServiceUrl: "https://join.test",
      });
      const el: any = document.createElement("network-join-dialog");
      el.open = true;
      document.body.appendChild(el);
      await nextFrame(el);
      const textarea = el.shadowRoot.querySelector("textarea") as HTMLTextAreaElement;
      textarea.value = staticCode;
      textarea.dispatchEvent(new Event("input"));
      await nextFrame(el);
      return el;
    }

    it("decodes and previews fine, with the Join button enabled", async () => {
      const el = await mountWithStaticCode();

      expect(query(el, "unyt-join-submit")!.hasAttribute("disabled")).toBe(false);
      expect(el.shadowRoot.querySelector(".decode-error")).toBe(null);
    });

    it("joins through the migration check, reconnect, and join path exactly like a happId-carrying code", async () => {
      migrationOptionsMock.mockResolvedValue({ kind: "none" });
      const el = await mountWithStaticCode();
      const joined: CustomEvent[] = [];
      el.addEventListener("network-joined", (e: CustomEvent) => joined.push(e));

      query(el, "unyt-join-submit")!.click();
      await flush(5);

      expect(tryReconnectMock).toHaveBeenCalledWith(
        "https://join.test",
        "uhCAk_test_agent",
        undefined
      );
      expect(joinAppMock).toHaveBeenCalledTimes(1);
      expect(joined).toHaveLength(1);
    });
  });
});

describe("network-join-dialog on Android", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("closes on back", async () => {
    const el = await mountWithCode();
    const closed = vi.fn();
    el.addEventListener("close", closed);

    expect(pressBack()).toBe(true);
    expect(closed).toHaveBeenCalledOnce();
  });
});

describe("network-join-dialog: the preview", () => {
  const codeFor = (joiningServiceUrl: string) =>
    encodeNetworkJoiningInfo({
      originalDnaHash: new Uint8Array(39).fill(7),
      name: "alpha-net",
      networkSeed: "seed-1",
      properties: {},
      joiningServiceUrl,
    });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it.each(["http://join.test", "http://[::1]:3000"])(
    "refuses a code whose joining service is %s as soon as it is pasted",
    async url => {
      const el = await mountWithCode(codeFor(url));

      const refusal = el.shadowRoot.querySelector(
        '.preview-card [data-testid="unyt-join-insecure-service"]'
      );
      expect(refusal?.textContent).toContain("not at a secure (https) address");
      expect(refusal?.getAttribute("role")).toBe("alert");
      expect(query(el, "unyt-join-submit")!.hasAttribute("disabled")).toBe(true);
    }
  );

  it.each(["https://join.test", "http://localhost:3000", "http://127.0.0.1:3000"])(
    "accepts a code whose joining service is %s",
    async url => {
      const el = await mountWithCode(codeFor(url));

      expect(query(el, "unyt-join-insecure-service")).toBe(null);
      expect(query(el, "unyt-join-submit")!.hasAttribute("disabled")).toBe(false);
    }
  );

  it("shows the DNA hash the code names", async () => {
    const el = await mountWithCode();

    expect(query(el, "unyt-join-dna-hash")!.textContent!.trim()).toBe(
      encodeHashToBase64(new Uint8Array(39).fill(7))
    );
  });

  it("refuses a code that names no DNA hash as invalid", async () => {
    const bytes = encode({ name: "alpha-net", networkSeed: "seed-1", properties: {} });
    const el = await mountWithCode(btoa(String.fromCharCode(...bytes)));

    expect(el.shadowRoot.querySelector(".preview-card")).toBe(null);
    expect(el.shadowRoot.querySelector(".decode-error")).not.toBe(null);
  });
});

describe("network-join-dialog: the offered code", () => {
  const PASTE_LINE = getCopy("join-network-desc");
  const field = (el: any) => el.shadowRoot.querySelector("textarea") as HTMLTextAreaElement;

  async function dialogOffering(offeredCode: string): Promise<any> {
    const el: any = document.createElement("network-join-dialog");
    el.offeredCode = offeredCode;
    el.open = true;
    document.body.appendChild(el);
    await nextFrame(el);
    return el;
  }

  async function type(el: any, text: string) {
    field(el).value = text;
    field(el).dispatchEvent(new Event("input"));
    await nextFrame(el);
  }

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("fills an empty field on open, with the preview, and keeps the person's own text", async () => {
    const el = await dialogOffering(CODE);
    expect(field(el).value).toBe(CODE);
    expect(el.shadowRoot.querySelector(".preview-card")).not.toBe(null);

    await type(el, "my own code");
    query(el, "unyt-join-close")!.click();
    el.open = false;
    await nextFrame(el);
    el.open = true;
    await nextFrame(el);

    expect(field(el).value).toBe("my own code");
  });

  it("fills a field still empty on its form when the offer arrives late, and only that", async () => {
    const late = await dialogOffering("");
    late.offeredCode = CODE;
    await nextFrame(late);
    expect(field(late).value).toBe(CODE);

    const typed = await dialogOffering("");
    await type(typed, "my own code");
    typed.offeredCode = CODE;
    await nextFrame(typed);
    expect(field(typed).value).toBe("my own code");
  });

  it("hides the line under the heading only while the field holds the offered code unchanged", async () => {
    const el = await dialogOffering(CODE);
    expect(el.shadowRoot.textContent).not.toContain(PASTE_LINE);
    expect(el.shadowRoot.querySelector("h2")).not.toBe(null);

    await type(el, CODE + "A");
    expect(el.shadowRoot.textContent).toContain(PASTE_LINE);

    await type(el, CODE);
    expect(el.shadowRoot.textContent).not.toContain(PASTE_LINE);

    await type(el, "");
    expect(el.shadowRoot.textContent).toContain(PASTE_LINE);
  });
});

describe("network-join-dialog: a join in flight", () => {
  const DEADLINE_MS = 120_000;

  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  async function settle(el: any, ms = 0): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
    await el.updateComplete;
  }

  function text(el: any): string {
    return el.shadowRoot.textContent.replace(/\s+/g, " ");
  }

  function exits(el: any) {
    return {
      close: query(el, "unyt-join-close"),
      cancel: query(el, "unyt-join-cancel"),
      back: query(el, "unyt-join-back"),
    };
  }

  /** Every attempt a test starts must settle before it ends: the lock on new joins is module
   * wide and would otherwise carry into the next test. */
  let pending: Array<ReturnType<typeof deferred<any>>> = [];
  function hold<T>() {
    const d = deferred<T>();
    pending.push(d);
    return d;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    networkManagerMock.agentKey = "";
    polling.set(false);
    joiningServiceMock.refusePolling.mockReset();
    migrationOptionsMock.mockReset().mockResolvedValue({ kind: "none" });
    requestMigrationMock.mockReset();
    joinAppMock.mockReset();
    installAppMock.mockReset();
    saveJoinEmailMock.mockReset().mockResolvedValue(undefined);
    checkJoiningAuthMock.mockReset().mockResolvedValue({ needsInteractiveAuth: false });
    tryReconnectMock.mockReset().mockResolvedValue(null);
    ensureAgentKeyMock.mockReset().mockResolvedValue("uhCAk_test_agent");
    joiningServiceMock.reset.mockReset();
    guardActionMock.mockReset().mockReturnValue(false);
  });

  afterEach(async () => {
    for (const d of pending) d.reject(new Error("test over"));
    pending = [];
    await vi.advanceTimersByTimeAsync(0);
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  async function startFreshJoin() {
    const join = hold<unknown>();
    joinAppMock.mockReturnValue(join.promise);
    const el = await mountWithCode();
    query(el, "unyt-join-submit")!.click();
    await settle(el);
    return { el, join };
  }

  it("while a join is in flight there is no ✕, no Cancel, and the button says it is joining", async () => {
    const { el } = await startFreshJoin();

    expect(joinAppMock).toHaveBeenCalledTimes(1);
    expect(exits(el)).toEqual({ close: null, cancel: null, back: null });
    const submit = query(el, "unyt-join-submit") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(submit.textContent!.trim()).toBe("Joining...");
  });

  it("Escape does nothing while a join is in flight", async () => {
    const { el } = await startFreshJoin();
    const closed: Event[] = [];
    el.addEventListener("close", (e: Event) => closed.push(e));

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle(el);

    expect(closed).toHaveLength(0);
    expect(query(el, "unyt-join-submit")).not.toBe(null);
  });

  /** Past the deadline the dialog still shows the join in flight, with its exits back and
   * none of the choices that led to it. */
  function expectStillRunning(el: any, label: string) {
    expect(query(el, "unyt-join-close")).not.toBe(null);
    expect(query(el, "unyt-join-cancel")).not.toBe(null);
    expect(query(el, "unyt-join-still-running")!.textContent!.trim()).toBe(
      "Still joining the value network. This will update when the join finishes."
    );
    const button = query(el, "unyt-join-submit") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent!.trim()).toBe(label);
    for (const choice of ["unyt-join-fork", "unyt-join-restore", "unyt-join-warranted"]) {
      expect(query(el, choice)).toBe(null);
    }
    expect(el.shadowRoot.querySelector("joining-view")).toBe(null);
  }

  it("past the deadline the join still shows in flight, with the exits back and no choices", async () => {
    const { el } = await startFreshJoin();

    await settle(el, DEADLINE_MS - 1);
    expect(query(el, "unyt-join-close")).toBe(null);

    await settle(el, 1);
    expectStillRunning(el, "Joining...");
  });

  it("the complete-migration submit hides Cancel and ✕ and says it is completing", async () => {
    migrationOptionsMock.mockResolvedValue({
      kind: "predecessor",
      predecessor: { from_dna_hash: "uhC0k_old", from_version: "alliance-v0.1.0" },
    });
    requestMigrationMock.mockResolvedValue({ kind: "package", package: PKG });
    joinAppMock.mockReturnValue(hold<unknown>().promise);
    const el = await mountWithCode();
    query(el, "unyt-join-submit")!.click();
    await settle(el);
    expect(query(el, "unyt-join-cancel")).not.toBe(null);

    query(el, "unyt-join-restore-confirm")!.click();
    await settle(el);

    expect(exits(el)).toEqual({ close: null, cancel: null, back: null });
    expect(query(el, "unyt-join-restore-confirm")!.textContent!.trim()).toBe("Completing...");

    await settle(el, DEADLINE_MS);
    expectStillRunning(el, "Completing...");
  });

  it("a provisioned install hides the verification step's Cancel and ✕ until its deadline, then shows as still running", async () => {
    checkJoiningAuthMock.mockResolvedValue({ needsInteractiveAuth: true });
    installAppMock.mockReturnValue(hold<unknown>().promise);
    const el = await mountWithCode();
    query(el, "unyt-join-submit")!.click();
    await settle(el);
    expect(query(el, "unyt-join-back")).not.toBe(null);

    el.shadowRoot
      .querySelector("joining-view")!
      .dispatchEvent(new CustomEvent("joining-provision-ready", { detail: { provision: {} } }));
    await settle(el);
    expect(installAppMock).toHaveBeenCalledTimes(1);
    expect(exits(el)).toEqual({ close: null, cancel: null, back: null });

    await settle(el, DEADLINE_MS);
    expectStillRunning(el, "Joining...");
  });

  it("a failure after the deadline lands where the catch lands, and only then are there choices", async () => {
    const { el, join } = await startFreshJoin();
    await settle(el, DEADLINE_MS);

    join.reject(new Error("install failed"));
    await settle(el);

    expect(query(el, "unyt-join-still-running")).toBe(null);
    expect(query(el, "unyt-join-fork-notice")!.textContent!.trim()).toBe(
      "Couldn't join the network. Check your connection, then check again."
    );
    expect((query(el, "unyt-join-fresh") as HTMLButtonElement).disabled).toBe(false);
    expect((query(el, "unyt-join-recheck") as HTMLButtonElement).disabled).toBe(false);
  });

  it("a provisioned install that fails after its deadline lands on the form's error line", async () => {
    checkJoiningAuthMock.mockResolvedValue({ needsInteractiveAuth: true });
    const install = hold<unknown>();
    installAppMock.mockReturnValue(install.promise);
    const el = await mountWithCode();
    query(el, "unyt-join-submit")!.click();
    await settle(el);
    el.shadowRoot
      .querySelector("joining-view")!
      .dispatchEvent(new CustomEvent("joining-provision-ready", { detail: { provision: {} } }));
    await settle(el, DEADLINE_MS);

    install.reject(new Error("the conductor refused the install"));
    await settle(el);

    expect(query(el, "unyt-join-still-running")).toBe(null);
    expect(el.shadowRoot.querySelector(".error-msg")!.textContent!.trim()).toBe(
      "the conductor refused the install"
    );
  });

  it("a failure after the dialog moved on leaves the screen alone and unlocks joining", async () => {
    const { el, join } = await startFreshJoin();
    await settle(el, DEADLINE_MS);
    query(el, "unyt-join-close")!.click();
    await settle(el);
    expectStillRunning(el, "Joining...");

    join.reject(new Error("install failed"));
    await settle(el);

    // The failure lands nowhere: the dialog the user closed shows its form, now unlocked.
    expect(query(el, "unyt-join-fork-notice")).toBe(null);
    expect(query(el, "unyt-join-still-running")).toBe(null);
    expect(text(el)).not.toContain("Couldn't join the network");
    expect((query(el, "unyt-join-submit") as HTMLButtonElement).disabled).toBe(false);
  });

  it("no join starts while one past its deadline is still running, even after closing and reopening", async () => {
    const { el } = await startFreshJoin();
    await settle(el, DEADLINE_MS);

    query(el, "unyt-join-close")!.click();
    await settle(el);
    expectStillRunning(el, "Joining...");
    expect((el.shadowRoot.querySelector("textarea") as HTMLTextAreaElement).disabled).toBe(true);
    query(el, "unyt-join-submit")!.click();
    await settle(el);

    expect(joinAppMock).toHaveBeenCalledTimes(1);
    expect(migrationOptionsMock).toHaveBeenCalledTimes(1);
  });

  it("a success after the deadline still completes the join, carrying the migration it was for", async () => {
    migrationOptionsMock.mockResolvedValue({
      kind: "predecessor",
      predecessor: { from_dna_hash: "uhC0k_old", from_version: "alliance-v0.1.0" },
    });
    requestMigrationMock.mockResolvedValue({ kind: "package", package: PKG });
    const join = hold<unknown>();
    joinAppMock.mockReturnValue(join.promise);
    const el = await mountWithCode();
    const joined: CustomEvent[] = [];
    el.addEventListener("network-joined", (e: CustomEvent) => joined.push(e));
    query(el, "unyt-join-submit")!.click();
    await settle(el);
    query(el, "unyt-join-restore-confirm")!.click();
    await settle(el, DEADLINE_MS);
    query(el, "unyt-join-close")!.click();
    await settle(el);

    join.resolve({ installed_app_id: "app-late" });
    await settle(el);

    expect(joined).toHaveLength(1);
    expect(joined[0]!.detail.installed_app_id).toBe("app-late");
    expect(saveJoinEmailMock).toHaveBeenCalledWith("app-late", "https://join.test", "uhC0k_old");
    expect(joined[0]!.detail.migrationFromDnaB64).toBe("uhC0k_old");
    expect(typeof joined[0]!.detail.migrationToDnaB64).toBe("string");
  });

  it("a success after the dialog left the page is logged by name, with nobody left to open it", async () => {
    const { el, join } = await startFreshJoin();
    await settle(el, DEADLINE_MS);
    const joined: CustomEvent[] = [];
    el.addEventListener("network-joined", (e: CustomEvent) => joined.push(e));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    el.remove();

    join.resolve({ installed_app_id: "app-late" });
    await settle(el);

    expect(joined).toHaveLength(0);
    expect(errors.mock.calls.flat().join(" ")).toContain(
      '"alpha-net" was joined after its dialog left'
    );
    errors.mockRestore();
  });

  it("waiting on an approver keeps the exits and runs no deadline; leaving stops the polling", async () => {
    const join = hold<unknown>();
    joinAppMock.mockImplementation(() => {
      polling.set(true);
      return join.promise;
    });
    joiningServiceMock.reset.mockImplementation(() => {
      polling.set(false);
      join.reject(new Error("Polling aborted"));
    });
    const el = await mountWithCode();
    const closed: Event[] = [];
    el.addEventListener("close", (e: Event) => closed.push(e));
    query(el, "unyt-join-submit")!.click();
    await settle(el);

    expect(query(el, "unyt-join-close")).not.toBe(null);
    expect(query(el, "unyt-join-cancel")).not.toBe(null);
    await settle(el, DEADLINE_MS * 3);
    expect(text(el)).not.toContain("Still joining");

    query(el, "unyt-join-cancel")!.click();
    await settle(el);

    // Stopping the polling settled the attempt: nothing lands, and joining is open again.
    expect(joiningServiceMock.reset).toHaveBeenCalled();
    expect(closed).toHaveLength(1);
    expect(query(el, "unyt-join-fork-notice")).toBe(null);
    expect((query(el, "unyt-join-submit") as HTMLButtonElement).disabled).toBe(false);
  });
  it("a join that leaves with its dialog still locks a recreated dialog until it settles", async () => {
    const { el, join } = await startFreshJoin();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    el.remove();

    const again = await mountWithCode();
    expectStillRunning(again, "Joining...");

    join.reject(new Error("install failed"));
    await settle(again);
    expect((query(again, "unyt-join-submit") as HTMLButtonElement).disabled).toBe(false);
    expect(query(again, "unyt-join-still-running")).toBe(null);
    errors.mockRestore();
  });

  it("leaving the page during an approval wait stops the polling, so nothing is left locked", async () => {
    const join = hold<unknown>();
    joinAppMock.mockImplementation(() => {
      polling.set(true);
      return join.promise;
    });
    joiningServiceMock.reset.mockImplementation(() => {
      polling.set(false);
      join.reject(new Error("Polling aborted"));
    });
    const { el } = await (async () => {
      const el = await mountWithCode();
      query(el, "unyt-join-submit")!.click();
      await settle(el);
      return { el };
    })();

    el.remove();
    await settle(el);

    expect(joiningServiceMock.reset).toHaveBeenCalled();
    const again = await mountWithCode();
    expect((query(again, "unyt-join-submit") as HTMLButtonElement).disabled).toBe(false);
  });

  it("a join past its deadline may not start waiting on an approver until it settles", async () => {
    const { el, join } = await startFreshJoin();
    expect(joiningServiceMock.refusePolling).not.toHaveBeenCalled();

    await settle(el, DEADLINE_MS);
    expect(joiningServiceMock.refusePolling).toHaveBeenLastCalledWith(true);

    join.reject(new Error("Polling refused"));
    await settle(el);
    expect(joiningServiceMock.refusePolling).toHaveBeenLastCalledWith(false);
  });

  it("while locked, no handler starts a check or a join, however it is reached", async () => {
    const { el } = await startFreshJoin();
    await settle(el, DEADLINE_MS);
    const checks = migrationOptionsMock.mock.calls.length;

    await el._handleJoin();
    await el._runMigrationCheck();
    await el._joinFresh();
    el._migrationPkg = PKG;
    await el._confirmRestore();
    el.shadowRoot
      .querySelector(".dialog")!
      .dispatchEvent(new CustomEvent("joining-provision-ready", { detail: { provision: {} } }));
    await el._handleProvisionReady(new CustomEvent("x", { detail: { provision: {} } }));
    await settle(el);

    expect(migrationOptionsMock.mock.calls.length).toBe(checks);
    expect(joinAppMock).toHaveBeenCalledTimes(1);
    expect(installAppMock).not.toHaveBeenCalled();

    // Whatever pane the dialog was on, a locked dialog offers none of its choices.
    for (const pane of ["idle", "fork", "restore", "warranted"]) {
      el._migration = pane;
      await settle(el);
      expectStillRunning(el, "Joining...");
    }
  });

  it("a recreated dialog locked by a restore still says it is completing", async () => {
    migrationOptionsMock.mockResolvedValue({
      kind: "predecessor",
      predecessor: { from_dna_hash: "uhC0k_old", from_version: "alliance-v0.1.0" },
    });
    requestMigrationMock.mockResolvedValue({ kind: "package", package: PKG });
    const join = hold<unknown>();
    joinAppMock.mockReturnValue(join.promise);
    const el = await mountWithCode();
    query(el, "unyt-join-submit")!.click();
    await settle(el);
    query(el, "unyt-join-restore-confirm")!.click();
    await settle(el, DEADLINE_MS);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    el.remove();

    const again = await mountWithCode();
    expectStillRunning(again, "Completing...");

    join.reject(new Error("install failed"));
    await settle(again);
    expect(query(again, "unyt-join-still-running")).toBe(null);
    errors.mockRestore();
  });

  it("a late answer that needs verification goes there, and Cancel shows no stale notice", async () => {
    const auth = hold<{ needsInteractiveAuth: boolean }>();
    checkJoiningAuthMock.mockReturnValue(auth.promise);
    const el = await mountWithCode();
    query(el, "unyt-join-submit")!.click();
    await settle(el, DEADLINE_MS);
    expect(text(el)).toContain("Still joining");

    auth.resolve({ needsInteractiveAuth: true });
    await settle(el);
    expect(el.shadowRoot.querySelector("joining-view")!.happId).toBe("alpha-happ");

    query(el, "unyt-join-back")!.click();
    await settle(el);
    expect(text(el)).not.toContain("Still joining");
    expect((query(el, "unyt-join-submit") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("network-join-dialog: a pending join", () => {
  const RECORD = {
    agentKey: "uhCAk_recorded_agent",
    joiningServiceUrl: "https://join.test",
    happId: "alpha-happ",
    joiningCode: CODE,
    email: "ada@example.com",
    migration: { package: PKG, fromDnaB64: "uhC0k_old", toDnaB64: "uhC0k_new" },
  };

  async function openDialog(): Promise<any> {
    const el: any = document.createElement("network-join-dialog");
    document.body.appendChild(el);
    await nextFrame(el);
    el.open = true;
    await nextFrame(el);
    await flush(3);
    return el;
  }

  beforeEach(() => {
    localStorage.clear();
    networkManagerMock.agentKey = "uhCAk_test_agent";
    migrationOptionsMock.mockReset();
    installAppMock.mockReset().mockResolvedValue({ installed_app_id: "app-resumed" });
    tryReconnectMock.mockReset().mockResolvedValue(null);
    findByDnaHashMock.mockReset().mockReturnValue(undefined);
    ensureAgentKeyMock.mockReset().mockResolvedValue("uhCAk_recorded_agent");
    guardActionMock.mockReset().mockReturnValue(false);
    savedJoinEmailMock.mockReset().mockResolvedValue(undefined);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    document.body.innerHTML = "";
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("opens straight on the recorded join, past the code and the migration check, and installs it with its migration", async () => {
    localStorage.setItem("unyt-pending-join", JSON.stringify(RECORD));
    const el = await openDialog();
    const joined: CustomEvent[] = [];
    el.addEventListener("network-joined", (e: CustomEvent) => joined.push(e));

    const view: any = el.shadowRoot.querySelector("joining-view");
    expect(view).toMatchObject({
      resume: true,
      agentKey: "uhCAk_recorded_agent",
      prefillEmail: "ada@example.com",
      happId: "alpha-happ",
    });
    expect(migrationOptionsMock).not.toHaveBeenCalled();
    view.dispatchEvent(new CustomEvent("joining-provision-ready", { detail: { provision: {} } }));
    await flush(5);

    expect(installAppMock.mock.calls[0]![5]).toEqual(PKG);
    expect(joined[0]!.detail).toMatchObject({ migrationToDnaB64: "uhC0k_new" });
  });

  it.each<[string, boolean, (el: any) => void]>([
    ["✕", true, el => query(el, "unyt-join-close")!.click()],
    ["Escape", true, () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))],
    ["the verification step's Cancel", false, el => query(el, "unyt-join-back")!.click()],
  ])("after %s, the next start resumes the join: %s", async (_name, resumes, leave) => {
    localStorage.setItem("unyt-pending-join", JSON.stringify(RECORD));
    const el = await openDialog();

    leave(el);
    await flush(3);
    el.remove();

    const next = await openDialog();
    expect(next.shadowRoot.querySelector("joining-view")?.resume === true).toBe(resumes);
  });
});
