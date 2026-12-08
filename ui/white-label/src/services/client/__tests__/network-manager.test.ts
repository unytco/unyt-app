import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { encodeHashToBase64, CellType } from "@holochain/client";
import { encode as msgpackEncode } from "@msgpack/msgpack";

/**
 * Unit tests for NetworkManagerService: installApp (direct / provision /
 * joining-flow paths), enable / disable / uninstall, refreshNetworks (Tauri
 * and AppWebsocket paths), activeAppId delegation, and error propagation.
 *
 * The Tauri IPC boundary, sessionManager, joiningService, and isTauriContext
 * are mocked; the real NetworkManagerService singleton is exercised.
 *
 * There is no local membrane-proof cache: every install obtains its proof
 * from the joining service, and an already-joined agent recovers one through
 * POST /v1/reconnect (networkManager.recoverAlreadyJoined), never storage.
 */

const {
  invokeMock,
  isTauriMock,
  currentAppIdGetMock,
  fetchInfoMock,
  startJoinMock,
  startPollingMock,
  fetchProvisionMock,
  reconnectMock,
  resetMock,
  joiningStateGetMock,
} = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  isTauriMock: vi.fn(),
  currentAppIdGetMock: vi.fn(),
  fetchInfoMock: vi.fn(),
  startJoinMock: vi.fn(),
  startPollingMock: vi.fn(),
  fetchProvisionMock: vi.fn(),
  reconnectMock: vi.fn(),
  resetMock: vi.fn(),
  joiningStateGetMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

vi.mock("../session-manager", () => ({
  sessionManager: { currentAppId: { get: currentAppIdGetMock } },
}));

vi.mock("../../../utils/conts", async () => {
  const actual =
    await vi.importActual<typeof import("../../../utils/conts")>("../../../utils/conts");
  return { ...actual, isTauriContext: isTauriMock };
});

vi.mock("../joining-service", async () => {
  const actual = await vi.importActual<typeof import("../joining-service")>("../joining-service");
  return {
    ...actual,
    joiningService: {
      fetchInfo: fetchInfoMock,
      startJoin: startJoinMock,
      startPolling: startPollingMock,
      fetchProvision: fetchProvisionMock,
      reconnect: reconnectMock,
      reset: resetMock,
      state: { get: joiningStateGetMock },
    },
  };
});

import { networkManager } from "../network-manager";
import { BACKEND_COMMANDS } from "../../../types/runtime";
import { JoiningServiceError } from "../joining-service";
import { getStoredNetworkHappId, storeNetworkHappId } from "../../../utils/network-happ-id-store";

const JOIN_URL = "https://join.example";
const INSTALL_RESULT = { installed_app_id: "net-1", port: 4242, token: [1, 2, 3] };

const DNA_A = new Uint8Array(39).fill(1);
const DNA_B = new Uint8Array(39).fill(2);
const AGENT = new Uint8Array(39).fill(3);
const DNA_A_B64 = encodeHashToBase64(DNA_A);
const DNA_B_B64 = encodeHashToBase64(DNA_B);
const AGENT_B64 = encodeHashToBase64(AGENT);

/** Dispatch invoke by command name; unexpected commands fail the test loudly. */
function stubInvoke(handlers: Record<string, (args?: any) => unknown>) {
  invokeMock.mockImplementation(async (cmd: string, args?: any) => {
    const handler = handlers[cmd];
    if (!handler) throw new Error(`unexpected invoke: ${cmd}`);
    return handler(args);
  });
}

function invokedCommands(): string[] {
  return invokeMock.mock.calls.map(c => c[0] as string);
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  // networkManager is a module singleton -- reset its mutable state.
  networkManager.setSetupData("");
  networkManager.networks.set([]);
  isTauriMock.mockReturnValue(true);
  joiningStateGetMock.mockReturnValue({ phase: "idle" });
  // The service is console-chatty; silence it but keep the spies observable.
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "debug").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("installApp", () => {
  it("direct path: assembles the install input and refreshes after", async () => {
    stubInvoke({
      [BACKEND_COMMANDS.INSTALL_NETWORK_APP]: () => INSTALL_RESULT,
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => [],
    });

    const result = await networkManager.installApp("My Net", "seed-1", {
      progenitor_pubkey: "prog-key",
      custom_key: "dropped-by-normalization",
    } as any);

    expect(result).toEqual(INSTALL_RESULT);
    expect(invokeMock).toHaveBeenCalledWith(BACKEND_COMMANDS.INSTALL_NETWORK_APP, {
      input: {
        name: "My Net",
        network_seed: "seed-1",
        // normalizeAllianceProperties keeps only the alliance keys
        properties: { progenitor_pubkey: "prog-key" },
        membrane_proofs: {},
        joining_service_url: null,
      },
    });
    // install first, then the post-install refresh (Tauri path)
    expect(invokedCommands()).toEqual([
      BACKEND_COMMANDS.INSTALL_NETWORK_APP,
      BACKEND_COMMANDS.LIST_INSTALLED_APPS,
    ]);
    expect(resetMock).toHaveBeenCalledTimes(1);
    expect(fetchInfoMock).not.toHaveBeenCalled();
    const logged = (["info", "debug", "warn", "error"] as const).flatMap(level =>
      vi.mocked(console[level]).mock.calls.map(args => JSON.stringify(args))
    );
    expect(logged.filter(line => line.includes("seed-1"))).toEqual([]);
  });

  it("restore path: threads the migration package into the install as migration_package", async () => {
    stubInvoke({
      [BACKEND_COMMANDS.INSTALL_NETWORK_APP]: () => INSTALL_RESULT,
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => [],
    });
    const pkg = {
      payload: { agent_pubkey: "uhCAk_a", source_dna_hash: "uhC0k_old" },
      notary_signatures: [{ notary: "n1", signature: "s1" }],
      close_action: "uhCkk_close",
    };

    // 6th arg = the fetched close package; it rides install_app as the alliance
    // role's init_properties (the direct-path test above proves a normal join
    // omits the key entirely, since the input spreads nothing when it is absent).
    await networkManager.installApp("My Net", "seed-1", {}, undefined, undefined, pkg as any);

    const input = invokeMock.mock.calls[0]![1].input;
    expect(input.migration_package).toEqual(pkg);
  });

  it("direct path: passes properties: null when nothing survives normalization", async () => {
    stubInvoke({
      [BACKEND_COMMANDS.INSTALL_NETWORK_APP]: () => INSTALL_RESULT,
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => [],
    });

    await networkManager.installApp("My Net", "seed-1", { custom_key: "dropped" } as any);

    const input = invokeMock.mock.calls[0]![1].input;
    expect(input.properties).toBeNull();
  });

  it("provision path: uses proofs, seed, and signer from the provision; skips the joining flow", async () => {
    stubInvoke({
      [BACKEND_COMMANDS.INSTALL_NETWORK_APP]: () => INSTALL_RESULT,
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => [],
    });
    const provision = {
      roles: {
        alliance: {
          membrane_proof: "proof-b64",
          dna_modifiers: {
            network_seed: "seed-from-provision",
            properties: { joining_server_signer: "signer-b64" },
          },
        },
      },
    };

    await networkManager.installApp(
      "Joined Net",
      "", // empty -> falls back to the provision's network_seed
      { progenitor_pubkey: "prog-key" },
      provision
    );

    expect(invokeMock).toHaveBeenCalledWith(BACKEND_COMMANDS.INSTALL_NETWORK_APP, {
      input: {
        name: "Joined Net",
        network_seed: "seed-from-provision",
        properties: { progenitor_pubkey: "prog-key", joining_server_signer: "signer-b64" },
        membrane_proofs: { alliance: "proof-b64" },
        joining_service_url: null,
      },
    });
    // a provision short-circuits the joining flow entirely
    expect(fetchInfoMock).not.toHaveBeenCalled();
    expect(startJoinMock).not.toHaveBeenCalled();
  });

  it("provision path: a provision resolving to no network seed fails visibly, never installs onto an empty seed", async () => {
    stubInvoke({
      [BACKEND_COMMANDS.INSTALL_NETWORK_APP]: () => INSTALL_RESULT,
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => [],
    });
    const provision = { roles: { alliance: { membrane_proof: "proof-b64" } } }; // no dna_modifiers at all

    await expect(
      networkManager.installApp("Joined Net", "", { progenitor_pubkey: "prog-key" }, provision)
    ).rejects.toThrow(/did not return a network seed/);

    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("joining flow path: a resolution with no network seed also fails visibly (same guard, reached via _runJoiningFlow)", async () => {
    stubInvoke({
      [BACKEND_COMMANDS.GENERATE_AGENT_KEY]: () => ({ agent_key: "uhCAk_generated" }),
      [BACKEND_COMMANDS.INSTALL_NETWORK_APP]: () => INSTALL_RESULT,
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => [],
    });
    fetchInfoMock.mockResolvedValue({
      happ: { id: "unyt", name: "Unyt" },
      auth_methods: ["open"],
      roles: {}, // no alliance entry at all, e.g. a role-name mismatch
    });
    joiningStateGetMock.mockReturnValue({ phase: "collecting_claims" });
    startJoinMock.mockResolvedValue({ status: "ready", session: "sess-1" });
    fetchProvisionMock.mockResolvedValue({
      roles: { alliance: { membrane_proof: "svc-proof" } }, // proof present, still no dna_modifiers
    });

    await expect(networkManager.installApp("Svc Net", "", {}, undefined, JOIN_URL)).rejects.toThrow(
      /did not return a network seed/
    );

    expect(invokeMock).not.toHaveBeenCalledWith(
      BACKEND_COMMANDS.INSTALL_NETWORK_APP,
      expect.anything()
    );
  });

  it("joining flow: every install obtains a fresh proof from the service, with no local cache to short-circuit it", async () => {
    stubInvoke({
      [BACKEND_COMMANDS.GENERATE_AGENT_KEY]: () => ({ agent_key: "uhCAk_generated" }),
      [BACKEND_COMMANDS.INSTALL_NETWORK_APP]: () => INSTALL_RESULT,
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => [],
    });
    fetchInfoMock.mockResolvedValue({
      happ: { id: "unyt", name: "Unyt" },
      auth_methods: ["open"],
      roles: { alliance: { dna_modifiers: { network_seed: "svc-seed" } } },
    });
    joiningStateGetMock.mockReturnValue({ phase: "collecting_claims" });
    startJoinMock.mockResolvedValue({ status: "ready", session: "sess-1" });
    fetchProvisionMock.mockResolvedValue({
      roles: {
        alliance: {
          membrane_proof: "svc-proof",
          dna_modifiers: {
            network_seed: "svc-seed",
            properties: { joining_server_signer: "svc-signer" },
          },
        },
      },
    });

    await networkManager.installApp("Svc Net", "", {}, undefined, JOIN_URL);

    expect(fetchInfoMock).toHaveBeenCalledWith(JOIN_URL);
    expect(startJoinMock).toHaveBeenCalledWith(JOIN_URL, "uhCAk_generated", {}, {});
    expect(fetchProvisionMock).toHaveBeenCalledWith(JOIN_URL, "sess-1");
    // ensureAgentKey generated the key exactly once
    expect(invokedCommands().filter(c => c === BACKEND_COMMANDS.GENERATE_AGENT_KEY)).toHaveLength(
      1
    );

    expect(invokeMock).toHaveBeenCalledWith(BACKEND_COMMANDS.INSTALL_NETWORK_APP, {
      input: {
        name: "Svc Net",
        network_seed: "svc-seed",
        properties: { joining_server_signer: "svc-signer" },
        membrane_proofs: { alliance: "svc-proof" },
        joining_service_url: JOIN_URL,
      },
    });

    // No local storage: this network manager has no membrane-proof cache at all.
    expect(localStorage.length).toBe(0);
    expect(resetMock).toHaveBeenCalledTimes(1);
  });

  it("joining flow: a happId scopes discovery and join to that network, and is recorded against the installed app id afterwards", async () => {
    stubInvoke({
      [BACKEND_COMMANDS.GENERATE_AGENT_KEY]: () => ({ agent_key: "uhCAk_generated" }),
      [BACKEND_COMMANDS.INSTALL_NETWORK_APP]: () => INSTALL_RESULT,
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => [],
    });
    fetchInfoMock.mockResolvedValue({
      happ: { id: "acme-net", name: "Acme" },
      auth_methods: ["open"],
      roles: { alliance: { dna_modifiers: { network_seed: "svc-seed" } } },
    });
    joiningStateGetMock.mockReturnValue({ phase: "collecting_claims" });
    startJoinMock.mockResolvedValue({ status: "ready", session: "sess-1" });
    fetchProvisionMock.mockResolvedValue({
      roles: {
        alliance: { membrane_proof: "svc-proof", dna_modifiers: { network_seed: "svc-seed" } },
      },
    });

    await networkManager.installApp("Svc Net", "", {}, undefined, JOIN_URL, undefined, "acme-net");

    expect(fetchInfoMock).toHaveBeenCalledWith(JOIN_URL, "acme-net");
    expect(startJoinMock).toHaveBeenCalledWith(
      JOIN_URL,
      "uhCAk_generated",
      {},
      {
        network: "acme-net",
      }
    );
    expect(getStoredNetworkHappId(INSTALL_RESULT.installed_app_id)).toBe("acme-net");
  });

  it("joining flow: no happId means nothing is recorded against the installed app id", async () => {
    stubInvoke({
      [BACKEND_COMMANDS.GENERATE_AGENT_KEY]: () => ({ agent_key: "uhCAk_generated" }),
      [BACKEND_COMMANDS.INSTALL_NETWORK_APP]: () => INSTALL_RESULT,
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => [],
    });
    fetchInfoMock.mockResolvedValue({
      happ: { id: "unyt", name: "Unyt" },
      auth_methods: ["open"],
      roles: { alliance: { dna_modifiers: { network_seed: "svc-seed" } } },
    });
    joiningStateGetMock.mockReturnValue({ phase: "collecting_claims" });
    startJoinMock.mockResolvedValue({ status: "ready", session: "sess-1" });
    fetchProvisionMock.mockResolvedValue({
      roles: {
        alliance: { membrane_proof: "svc-proof", dna_modifiers: { network_seed: "svc-seed" } },
      },
    });

    await networkManager.installApp("Svc Net", "", {}, undefined, JOIN_URL);

    expect(getStoredNetworkHappId(INSTALL_RESULT.installed_app_id)).toBeUndefined();
  });

  it("joining flow re-register: an idempotent ready result re-provisions and installs, never touching storage", async () => {
    // Regression for B93: an already-registered agent re-joining on a fresh
    // device. The joining service is idempotent, returning the existing
    // ready session (200) instead of 409, so the flow must re-provision a
    // fresh, server-regenerated proof and install, never a "no proofs found"
    // dead-end.
    networkManager.setSetupData("uhCAk_existing"); // agent already has a key
    stubInvoke({
      [BACKEND_COMMANDS.INSTALL_NETWORK_APP]: () => INSTALL_RESULT,
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => [],
    });
    fetchInfoMock.mockResolvedValue({
      happ: { id: "unyt", name: "Unyt" },
      auth_methods: ["open"],
      roles: { alliance: { dna_modifiers: { network_seed: "svc-seed" } } },
    });
    joiningStateGetMock.mockReturnValue({ phase: "collecting_claims" });
    // Idempotent re-join: the server hands back the existing ready session.
    startJoinMock.mockResolvedValue({ status: "ready", session: "sess-existing" });
    fetchProvisionMock.mockResolvedValue({
      roles: {
        alliance: { membrane_proof: "fresh-proof", dna_modifiers: { network_seed: "svc-seed" } },
      },
    });

    await networkManager.installApp("Svc Net", "", {}, undefined, JOIN_URL);

    // Re-provisioned from the ready session and installed with the fresh proof.
    expect(startJoinMock).toHaveBeenCalledWith(JOIN_URL, "uhCAk_existing", {}, {});
    expect(fetchProvisionMock).toHaveBeenCalledWith(JOIN_URL, "sess-existing");
    expect(invokeMock).toHaveBeenCalledWith(BACKEND_COMMANDS.INSTALL_NETWORK_APP, {
      input: {
        name: "Svc Net",
        network_seed: "svc-seed",
        properties: null,
        membrane_proofs: { alliance: "fresh-proof" },
        joining_service_url: JOIN_URL,
      },
    });
    expect(localStorage.length).toBe(0);
    expect(resetMock).toHaveBeenCalledTimes(1);
  });

  it("joining flow: a hard 409 on re-join recovers through reconnect, never a local cache", async () => {
    // Upstream now hard-409s an already-joined agent on POST /v1/join instead
    // of handing back a fresh proof directly. Recovery goes through
    // POST /v1/reconnect, which needs no locally cached anything. This is
    // the path a wiped device or a version-migration open relies on.
    networkManager.setSetupData("uhCAk_existing");
    stubInvoke({
      [BACKEND_COMMANDS.INSTALL_NETWORK_APP]: () => INSTALL_RESULT,
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => [],
    });
    fetchInfoMock.mockResolvedValue({
      happ: { id: "unyt", name: "Unyt" },
      auth_methods: ["open"],
      roles: { alliance: { dna_modifiers: { network_seed: "svc-seed" } } },
    });
    joiningStateGetMock.mockReturnValue({ phase: "collecting_claims" });
    startJoinMock.mockRejectedValue(
      new JoiningServiceError("agent_already_joined", "Use POST /v1/reconnect instead")
    );
    reconnectMock.mockResolvedValue({ session: "sess-reconnected" });
    fetchProvisionMock.mockResolvedValue({
      roles: {
        alliance: {
          membrane_proof: "reconnected-proof",
          dna_modifiers: { network_seed: "svc-seed" },
        },
      },
    });

    await networkManager.installApp("Svc Net", "", {}, undefined, JOIN_URL);

    expect(reconnectMock).toHaveBeenCalledWith(JOIN_URL, "uhCAk_existing", expect.any(Function));
    expect(fetchProvisionMock).toHaveBeenCalledWith(JOIN_URL, "sess-reconnected");
    expect(invokeMock).toHaveBeenCalledWith(BACKEND_COMMANDS.INSTALL_NETWORK_APP, {
      input: {
        name: "Svc Net",
        network_seed: "svc-seed",
        properties: null,
        membrane_proofs: { alliance: "reconnected-proof" },
        joining_service_url: JOIN_URL,
      },
    });
    expect(localStorage.length).toBe(0);
  });

  it("joining flow: reconnect resolving with no session for this network fails the recovery outright, no fallback", async () => {
    // Not an error per the reconnect contract: the agent has a ready session
    // elsewhere, just not for this (the static) network. With no local cache
    // to fall back to, that must fail the recovery, not silently succeed with {}.
    networkManager.setSetupData("uhCAk_existing");
    fetchInfoMock.mockResolvedValue({
      happ: { id: "unyt", name: "Unyt" },
      auth_methods: ["open"],
      roles: { alliance: { dna_modifiers: { network_seed: "svc-seed" } } },
    });
    joiningStateGetMock.mockReturnValue({ phase: "collecting_claims" });
    startJoinMock.mockRejectedValue(
      new JoiningServiceError("agent_already_joined", "Use POST /v1/reconnect instead")
    );
    reconnectMock.mockResolvedValue({}); // no session, which is not an error, just nothing to recover from here

    await expect(networkManager.installApp("Svc Net", "", {}, undefined, JOIN_URL)).rejects.toThrow(
      /no ready session was found for this network/
    );

    expect(fetchProvisionMock).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalledWith(
      BACKEND_COMMANDS.INSTALL_NETWORK_APP,
      expect.anything()
    );
  });

  it("joining flow: reconnect's agent_revoked is a decision, not a resolution failure to retry", async () => {
    networkManager.setSetupData("uhCAk_existing");
    fetchInfoMock.mockResolvedValue({
      happ: { id: "unyt", name: "Unyt" },
      auth_methods: ["open"],
      roles: { alliance: { dna_modifiers: { network_seed: "svc-seed" } } },
    });
    joiningStateGetMock.mockReturnValue({ phase: "collecting_claims" });
    startJoinMock.mockRejectedValue(
      new JoiningServiceError("agent_already_joined", "Use POST /v1/reconnect instead")
    );
    reconnectMock.mockRejectedValue(
      new JoiningServiceError("agent_revoked", "Agent has been blocked by administrator")
    );

    await expect(
      networkManager.installApp("Svc Net", "", {}, undefined, JOIN_URL)
    ).rejects.toMatchObject({ code: "agent_revoked" });

    expect(fetchProvisionMock).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalledWith(
      BACKEND_COMMANDS.INSTALL_NETWORK_APP,
      expect.anything()
    );
  });

  it("joining flow: a 409 where reconnect itself fails surfaces the reconnect failure, with nothing to fall back to", async () => {
    networkManager.setSetupData("uhCAk_existing");
    fetchInfoMock.mockResolvedValue({
      happ: { id: "unyt", name: "Unyt" },
      auth_methods: ["open"],
      roles: { alliance: { dna_modifiers: { network_seed: "svc-seed" } } },
    });
    joiningStateGetMock.mockReturnValue({ phase: "collecting_claims" });
    startJoinMock.mockRejectedValue(
      new JoiningServiceError("agent_already_joined", "Use POST /v1/reconnect instead")
    );
    reconnectMock.mockRejectedValue(new Error("Reconnect signing is not supported yet"));

    await expect(networkManager.installApp("Svc Net", "", {}, undefined, JOIN_URL)).rejects.toThrow(
      /Could not reconnect: Reconnect signing is not supported yet/
    );

    expect(fetchProvisionMock).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalledWith(
      BACKEND_COMMANDS.INSTALL_NETWORK_APP,
      expect.anything()
    );
  });

  it("joining flow: interactive auth methods reject before any install (joining-view handles them interactively)", async () => {
    stubInvoke({
      [BACKEND_COMMANDS.GENERATE_AGENT_KEY]: () => ({ agent_key: "uhCAk_generated" }),
    });
    fetchInfoMock.mockResolvedValue({
      happ: { id: "unyt", name: "Unyt" },
      auth_methods: ["email_code"],
    });

    await expect(networkManager.installApp("Svc Net", "", {}, undefined, JOIN_URL)).rejects.toThrow(
      /Interactive authentication required/
    );

    expect(invokedCommands()).not.toContain(BACKEND_COMMANDS.INSTALL_NETWORK_APP);
    expect(startJoinMock).not.toHaveBeenCalled();
    expect(resetMock).not.toHaveBeenCalled();
  });

  it("propagates an INSTALL_NETWORK_APP failure and skips the post-install refresh/reset", async () => {
    const boom = new Error("conductor down");
    stubInvoke({
      [BACKEND_COMMANDS.INSTALL_NETWORK_APP]: () => {
        throw boom;
      },
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => [],
    });

    await expect(networkManager.installApp("My Net", "seed-1", {})).rejects.toBe(boom);

    expect(invokedCommands()).toEqual([BACKEND_COMMANDS.INSTALL_NETWORK_APP]);
    expect(resetMock).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith("[NetworkManager] installApp: invoke FAILED:", boom);
  });

  it("a successful install ends the pending join it records, a failed one keeps it to resume", async () => {
    const record = JSON.stringify({ agentKey: "uhCAk_a", joiningServiceUrl: JOIN_URL });
    localStorage.setItem("unyt-pending-join", record);
    stubInvoke({
      [BACKEND_COMMANDS.INSTALL_NETWORK_APP]: () => {
        throw new Error("conductor down");
      },
    });
    await expect(networkManager.installApp("My Net", "seed-1", {})).rejects.toThrow();
    expect(localStorage.getItem("unyt-pending-join")).toBe(record);

    stubInvoke({
      [BACKEND_COMMANDS.INSTALL_NETWORK_APP]: () => INSTALL_RESULT,
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => [],
    });
    await networkManager.installApp("My Net", "seed-1", {});
    expect(localStorage.getItem("unyt-pending-join")).toBeNull();
  });
});

describe("uninstall", () => {
  it("uninstall invokes UNINSTALL_NETWORK_APP directly (no disable-first), then refreshes", async () => {
    stubInvoke({
      [BACKEND_COMMANDS.UNINSTALL_NETWORK_APP]: () => null,
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => [],
    });

    await networkManager.uninstall("net-1");

    expect(invokeMock).toHaveBeenCalledWith(BACKEND_COMMANDS.UNINSTALL_NETWORK_APP, {
      appId: "net-1",
    });
    // real behavior: a single uninstall invoke then refresh -- the service
    // does NOT disable first (that happens in the Tauri command)
    expect(invokedCommands()).toEqual([
      BACKEND_COMMANDS.UNINSTALL_NETWORK_APP,
      BACKEND_COMMANDS.LIST_INSTALLED_APPS,
    ]);
  });

  it("clears the recorded happId, mirroring the Rust side's own network_metadata.json cleanup", async () => {
    storeNetworkHappId("net-1", "acme-net");
    stubInvoke({
      [BACKEND_COMMANDS.UNINSTALL_NETWORK_APP]: () => null,
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => [],
    });

    await networkManager.uninstall("net-1");

    expect(getStoredNetworkHappId("net-1")).toBeUndefined();
  });
});

describe("refreshNetworks", () => {
  it("Tauri path: parses LIST_INSTALLED_APPS entries (b64 -> bytes) and sorts by networkSeed", async () => {
    stubInvoke({
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => [
        {
          installed_app_id: "app-b",
          status: "enabled",
          display_name: "Beta",
          network_seed: "seed-b",
          properties: JSON.stringify({ progenitor_pubkey: "prog-b", unrelated: "dropped" }),
          dna_hash: DNA_B_B64,
          agent_pub_key: AGENT_B64,
          joining_service_url: JOIN_URL,
        },
        {
          installed_app_id: "app-a",
          status: "disabled",
          display_name: "Alpha",
          network_seed: "seed-a",
          properties: null,
          dna_hash: DNA_A_B64,
          agent_pub_key: AGENT_B64,
          joining_service_url: null,
        },
      ],
    });

    const networks = await networkManager.refreshNetworks();

    // sorted ascending by networkSeed, not backend order
    expect(networks.map(n => n.installedAppId)).toEqual(["app-a", "app-b"]);

    const [a, b] = networks;
    expect(a!.originalDnaHash).toEqual(DNA_A); // base64 string -> Uint8Array round-trip
    expect(a!.cellId).toEqual([DNA_A, AGENT]);
    expect(a!.enabled).toBe(false);
    expect(a!.dnaProperties).toEqual({});
    expect("joiningServiceUrl" in a!).toBe(false); // null URL -> key omitted entirely

    expect(b!.enabled).toBe(true);
    expect(b!.displayName).toBe("Beta");
    expect(b!.networkSeed).toBe("seed-b");
    expect(b!.dnaProperties).toEqual({ progenitor_pubkey: "prog-b" }); // non-alliance keys dropped
    expect(b!.joiningServiceUrl).toBe(JOIN_URL);

    expect(networkManager.networks.get()).toEqual(networks);
  });

  it("Tauri path: attaches a locally-recorded happId, and omits it entirely when none was recorded", async () => {
    storeNetworkHappId("app-b", "acme-net");
    stubInvoke({
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => [
        {
          installed_app_id: "app-b",
          status: "enabled",
          display_name: "Beta",
          network_seed: "seed-b",
          properties: null,
          dna_hash: DNA_B_B64,
          agent_pub_key: AGENT_B64,
          joining_service_url: null,
        },
        {
          installed_app_id: "app-a",
          status: "enabled",
          display_name: "Alpha",
          network_seed: "seed-a",
          properties: null,
          dna_hash: DNA_A_B64,
          agent_pub_key: AGENT_B64,
          joining_service_url: null,
        },
      ],
    });

    const networks = await networkManager.refreshNetworks();
    const [a, b] = networks;

    expect(a!.installedAppId).toBe("app-a");
    expect("happId" in a!).toBe(false);
    expect(b!.installedAppId).toBe("app-b");
    expect(b!.happId).toBe("acme-net");
  });

  it("AppWs path: parses the alliance provisioned cell, naming the network by its app id (never the role)", async () => {
    isTauriMock.mockReturnValue(false);
    const provisionedCell = {
      cell_id: [DNA_A, AGENT],
      name: "alliance",
      dna_modifiers: {
        network_seed: "ws-seed",
        // conductor returns msgpack-encoded DNA properties
        properties: msgpackEncode({ progenitor_pubkey: "prog-ws", notary_agents: ["n1"] }),
      },
    };
    const client = {
      appInfo: vi.fn().mockResolvedValue({
        installed_app_id: "app-ws",
        cell_info: { alliance: [{ [CellType.Provisioned]: provisionedCell }] },
      }),
    };

    const networks = await networkManager.refreshNetworks(client as any);

    expect(client.appInfo).toHaveBeenCalledTimes(1);
    expect(invokeMock).not.toHaveBeenCalled();
    expect(networks).toEqual([
      {
        installedAppId: "app-ws",
        originalDnaHash: DNA_A,
        cellId: [DNA_A, AGENT],
        name: "alliance",
        networkSeed: "ws-seed",
        displayName: "app-ws",
        enabled: true,
        dnaProperties: { progenitor_pubkey: "prog-ws", notary_agents: ["n1"] },
      },
    ]);
    expect(networkManager.networks.get()).toEqual(networks);
  });

  it("AppWs path: also attaches a locally-recorded happId, keyed by the app id", async () => {
    isTauriMock.mockReturnValue(false);
    storeNetworkHappId("app-ws", "acme-net");
    const provisionedCell = {
      cell_id: [DNA_A, AGENT],
      name: "alliance",
      dna_modifiers: { network_seed: "ws-seed", properties: msgpackEncode({}) },
    };
    const client = {
      appInfo: vi.fn().mockResolvedValue({
        installed_app_id: "app-ws",
        cell_info: { alliance: [{ [CellType.Provisioned]: provisionedCell }] },
      }),
    };

    const networks = await networkManager.refreshNetworks(client as any);

    expect(networks[0]!.happId).toBe("acme-net");
  });

  it("keeps the last known list when not in Tauri and no client is given", async () => {
    isTauriMock.mockReturnValue(false);
    const previous = [{ installedAppId: "stale" } as any];
    networkManager.networks.set(previous);

    const networks = await networkManager.refreshNetworks();

    // Being unable to ask is not an answer of none, so the list it could not check is left alone,
    // for the same reason the failing-invoke case below keeps it.
    expect(networks).toBe(previous);
    expect(networkManager.networks.get()).toBe(previous);
    expect(console.warn).toHaveBeenCalledWith(
      "[NetworkManager] No client available for refreshNetworks"
    );
  });

  it("preserves the last-known-good list on a failing invoke (return value matches the signal)", async () => {
    const previous = [{ installedAppId: "stale" } as any];
    networkManager.networks.set(previous);
    stubInvoke({
      [BACKEND_COMMANDS.LIST_INSTALLED_APPS]: () => {
        throw new Error("ipc down");
      },
    });

    const networks = await networkManager.refreshNetworks();

    // A transient failure keeps the previous list, and the return value agrees
    // with the signal (no more empty-return-but-stale-signal mismatch).
    expect(networks).toBe(previous);
    expect(networkManager.networks.get()).toBe(previous);
    expect(console.error).toHaveBeenCalled();
  });
});

describe("activeAppId", () => {
  it("delegates to sessionManager.currentAppId.get()", () => {
    currentAppIdGetMock.mockReturnValue("app-42");

    expect(networkManager.activeAppId).toBe("app-42");
    expect(currentAppIdGetMock).toHaveBeenCalledTimes(1);
  });
});

describe("checkJoiningAuth", () => {
  it("passes happId through to fetchInfo for GET /v1/info/:happ_id discovery", async () => {
    fetchInfoMock.mockResolvedValue({
      happ: { id: "acme-net", name: "Acme" },
      auth_methods: ["open"],
    });

    await networkManager.checkJoiningAuth(JOIN_URL, "acme-net");

    expect(fetchInfoMock).toHaveBeenCalledWith(JOIN_URL, "acme-net");
  });

  it("omits happId when none is given, still fetching the bare /v1/info", async () => {
    fetchInfoMock.mockResolvedValue({ happ: { id: "unyt", name: "Unyt" }, auth_methods: ["open"] });

    await networkManager.checkJoiningAuth(JOIN_URL);

    expect(fetchInfoMock).toHaveBeenCalledWith(JOIN_URL);
  });

  it("counts didit_with_email as interactive, the only interactive method in its group", async () => {
    fetchInfoMock.mockResolvedValue({
      happ: { id: "unyt", name: "Unyt" },
      auth_methods: [
        { any_of: ["agent_allow_list", "delegated_verification", "didit_with_email"] },
      ],
    });

    const result = await networkManager.checkJoiningAuth(JOIN_URL);

    expect(result.needsInteractiveAuth).toBe(true);
  });

  it("short-circuits without calling fetchInfo when no joiningServiceUrl is given", async () => {
    const result = await networkManager.checkJoiningAuth(undefined, "acme-net");

    expect(result).toEqual({ needsInteractiveAuth: false });
    expect(fetchInfoMock).not.toHaveBeenCalled();
  });
});

describe("tryReconnect", () => {
  /**
   * The startup-decision-tree recovery attempt (JOINING_SERVICE_API.md,
   * docs/client-integration branch, §4.1): `null` means "no ready session
   * here, go join instead" and must never be
   * confused with a hard failure. Distinct from recoverAlreadyJoined, which
   * is only ever called once the server has already said this agent IS
   * joined, so an empty result there is a genuine error, not this signal.
   */
  it("returns the recovered provision when reconnect finds a ready session for the scope", async () => {
    reconnectMock.mockResolvedValue({ session: "sess-recovered" });
    fetchProvisionMock.mockResolvedValue({ roles: { alliance: { membrane_proof: "p" } } });

    const result = await networkManager.tryReconnect(JOIN_URL, "uhCAk_a", "acme-net");

    expect(reconnectMock).toHaveBeenCalledWith(
      JOIN_URL,
      "uhCAk_a",
      expect.any(Function),
      "acme-net"
    );
    expect(fetchProvisionMock).toHaveBeenCalledWith(JOIN_URL, "sess-recovered");
    expect(result).toEqual({ roles: { alliance: { membrane_proof: "p" } } });
  });

  it("omits network from the reconnect call when none is given (the static network)", async () => {
    reconnectMock.mockResolvedValue({ session: "sess-recovered" });
    fetchProvisionMock.mockResolvedValue({});

    await networkManager.tryReconnect(JOIN_URL, "uhCAk_a");

    expect(reconnectMock).toHaveBeenCalledWith(JOIN_URL, "uhCAk_a", expect.any(Function));
  });

  it("returns null, not a throw, when reconnect succeeds with no session for this scope", async () => {
    reconnectMock.mockResolvedValue({});

    const result = await networkManager.tryReconnect(JOIN_URL, "uhCAk_a", "acme-net");

    expect(result).toBeNull();
    expect(fetchProvisionMock).not.toHaveBeenCalled();
  });

  it("returns null, not a throw, on agent_not_joined: the caller's signal to join instead", async () => {
    reconnectMock.mockRejectedValue(
      new JoiningServiceError("agent_not_joined", "This agent key has not completed joining")
    );

    const result = await networkManager.tryReconnect(JOIN_URL, "uhCAk_a", "acme-net");

    expect(result).toBeNull();
    expect(fetchProvisionMock).not.toHaveBeenCalled();
  });

  it("rethrows agent_revoked as a decision, never folded into 'go join instead'", async () => {
    reconnectMock.mockRejectedValue(
      new JoiningServiceError("agent_revoked", "Agent has been blocked by administrator")
    );

    await expect(
      networkManager.tryReconnect(JOIN_URL, "uhCAk_a", "acme-net")
    ).rejects.toMatchObject({ code: "agent_revoked" });
  });

  it("wraps any other reconnect failure rather than silently treating it as not-joined", async () => {
    reconnectMock.mockRejectedValue(new Error("network down"));

    await expect(networkManager.tryReconnect(JOIN_URL, "uhCAk_a")).rejects.toThrow(
      /Could not reconnect: network down/
    );
  });
});
