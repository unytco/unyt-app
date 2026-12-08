import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Keep the import graph light + controllable.
vi.mock("../client/connection-service", () => ({
  connectionService: { enqueueZomeCall: vi.fn(), connect: vi.fn() },
}));
vi.mock("../client/network-manager", () => ({
  networkManager: { refreshNetworks: vi.fn() },
}));

// migration-open-service imports only these two from migration-update-service; a
// controllable getMigrationServiceUrl lets the wrapper tests drive its URL branch.
const { getMigrationServiceUrlMock } = vi.hoisted(() => ({
  getMigrationServiceUrlMock: vi.fn((): string => ""),
}));
vi.mock("../migration-update-service", () => ({
  getMigrationServiceUrl: getMigrationServiceUrlMock,
  stripTrailingSlash: (u: string) => u.replace(/\/+$/, ""),
}));

import { connectionService } from "../client/connection-service";
import {
  driveRestoreInit,
  fetchMigrationOptions,
  fetchMigrate,
  isMigratedCached,
  markMigrated,
  migrationOptions,
} from "../migration-open-service";

const enqueueZomeCall = connectionService.enqueueZomeCall as ReturnType<typeof vi.fn>;
const BASE = "https://router.test";
const TO = "uhC0k_to";
const FROM = "uhC0k_from";

function jsonResp(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  localStorage.clear();
  enqueueZomeCall.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("fetchMigrationOptions", () => {
  it("maps the immediate predecessor to { kind: 'predecessor' }", async () => {
    const f = vi.fn(async () =>
      jsonResp(200, {
        to_dna_hash: TO,
        options: [{ from_dna_hash: FROM, from_version: "alliance-v0.1.0" }],
      })
    );
    const r = await fetchMigrationOptions(BASE, TO, f as unknown as typeof fetch);
    expect(r).toEqual({
      kind: "predecessor",
      predecessor: { from_dna_hash: FROM, from_version: "alliance-v0.1.0" },
    });
  });

  it("maps a healthy 200 with empty options to the definitive 'none' (chain root / unconfigured)", async () => {
    const f = vi.fn(async () => jsonResp(200, { to_dna_hash: TO, options: [] }));
    expect(await fetchMigrationOptions(BASE, TO, f as unknown as typeof fetch)).toEqual({
      kind: "none",
    });
  });

  it("maps a non-2xx to transient — router trouble is NEVER a definitive 'no predecessor'", async () => {
    const f = vi.fn(async () => jsonResp(500, {}));
    expect(await fetchMigrationOptions(BASE, TO, f as unknown as typeof fetch)).toEqual({
      kind: "transient",
      code: "unable_to_verify",
    });
  });

  it("maps a transport failure (router down) to transient, not 'none'", async () => {
    const f = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(await fetchMigrationOptions(BASE, TO, f as unknown as typeof fetch)).toEqual({
      kind: "transient",
      code: "all_orgs_unhealthy",
    });
  });

  it("maps a 200 with a non-array/unparseable body to transient (never a silent fresh-install)", async () => {
    const f = vi.fn(
      async () =>
        new Response("not json", {
          status: 200,
          headers: { "content-type": "application/json" },
        })
    );
    const r = await fetchMigrationOptions(BASE, TO, f as unknown as typeof fetch);
    expect(r.kind).toBe("transient");
  });

  it("maps a non-empty options array with a malformed entry (`[null]`) to transient, never 'none'", async () => {
    // A falsy element passes Array.isArray but is NOT an empty array — it must not
    // read as "no predecessor" and silently fresh-install.
    const f = vi.fn(async () => jsonResp(200, { to_dna_hash: TO, options: [null] }));
    expect(await fetchMigrationOptions(BASE, TO, f as unknown as typeof fetch)).toEqual({
      kind: "transient",
      code: "unable_to_verify",
    });
  });

  it("maps an entry missing from_dna_hash to transient (a broken predecessor is not 'none')", async () => {
    const f = vi.fn(async () =>
      jsonResp(200, { to_dna_hash: TO, options: [{ from_version: "alliance-v0.1.0" }] })
    );
    expect(await fetchMigrationOptions(BASE, TO, f as unknown as typeof fetch)).toEqual({
      kind: "transient",
      code: "unable_to_verify",
    });
  });
});

describe("migrationOptions (wrapper)", () => {
  it("with no router URL configured, returns the definitive 'none' (detection off), never transient", async () => {
    // An unconfigured router is a deliberate build-time off-switch (proceed fresh),
    // distinct from a configured router failing at runtime (→ transient).
    getMigrationServiceUrlMock.mockReturnValue("");
    expect(await migrationOptions(TO)).toEqual({ kind: "none" });
  });

  it("with a router URL configured, forwards fetchMigrationOptions's result unchanged (a 500 → transient, not re-flattened)", async () => {
    getMigrationServiceUrlMock.mockReturnValue(BASE);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResp(500, {}))
    );
    expect(await migrationOptions(TO)).toEqual({ kind: "transient", code: "unable_to_verify" });
  });
});

describe("fetchMigrate", () => {
  const body = { to_dna_hash: TO, agent_pubkey: "uhCAk_agent" };

  it("maps a 200 to the three-field package", async () => {
    const f = vi.fn(async () =>
      jsonResp(200, {
        payload: { dna_hash: FROM },
        notary_signatures: [{ notary: "n1", signature: "s1" }],
        close_action: "ca",
      })
    );
    const r = await fetchMigrate(BASE, body, f as unknown as typeof fetch);
    expect(r).toEqual({
      kind: "package",
      package: {
        payload: { dna_hash: FROM },
        notary_signatures: [{ notary: "n1", signature: "s1" }],
        close_action: "ca",
      },
    });
  });

  it("treats a 200 missing a package field as transient (never a partial package)", async () => {
    const f = vi.fn(async () => jsonResp(200, { payload: { dna_hash: FROM } }));
    const r = await fetchMigrate(BASE, body, f as unknown as typeof fetch);
    expect(r).toEqual({ kind: "transient", code: "unable_to_verify" });
  });

  it.each([
    ["no_close_found", 404, "no_close_found"],
    ["warranted", 422, "warranted"],
  ])("maps %s to its kind", async (code, status, kind) => {
    const f = vi.fn(async () => jsonResp(status, { error: { code, message: "x" } }));
    const r = await fetchMigrate(BASE, body, f as unknown as typeof fetch);
    expect(r.kind).toBe(kind);
  });

  it.each(["all_orgs_unhealthy", "unable_to_verify", "rate_limited", "internal", "auth_failed"])(
    "maps %s to transient (the join flow shows retry, never the new-vs-migrating fork)",
    async code => {
      const f = vi.fn(async () => jsonResp(503, { error: { code, message: "x" } }));
      const r = await fetchMigrate(BASE, body, f as unknown as typeof fetch);
      expect(r).toEqual({ kind: "transient", code });
    }
  );

  it("maps an unknown error code to error", async () => {
    const f = vi.fn(async () =>
      jsonResp(400, { error: { code: "unreachable_target", message: "nope" } })
    );
    const r = await fetchMigrate(BASE, body, f as unknown as typeof fetch);
    expect(r).toEqual({ kind: "error", code: "unreachable_target", message: "nope" });
  });

  it("maps a transport failure to transient", async () => {
    const f = vi.fn(async () => {
      throw new TypeError("down");
    });
    const r = await fetchMigrate(BASE, body, f as unknown as typeof fetch);
    expect(r.kind).toBe("transient");
  });
});

describe("already-migrated cache", () => {
  it("markMigrated + isMigratedCached round-trip", () => {
    expect(isMigratedCached(TO)).toBe(false);
    markMigrated(TO);
    expect(isMigratedCached(TO)).toBe(true);
  });

  it("is purely local — no zome call involved", () => {
    markMigrated(TO);
    expect(isMigratedCached(TO)).toBe(true);
    expect(enqueueZomeCall).not.toHaveBeenCalled();
  });
});

// The open side no longer runs a post-install zome wrapper: the fetched package
// rides `install_app` as the alliance role's init_properties, so the DNA's `init`
// opens the migrated chain at genesis. That threading is covered by
// network-manager.test.ts (package → migration_package install input) and
// app-element-restore-order.test.ts (no zome call precedes the open). This suite
// keeps the router fetchers + the purely-local migrated cache.
it("no longer exports a post-install open zome wrapper", async () => {
  const mod = (await import("../migration-open-service")) as Record<string, unknown>;
  expect(mod["openWithSignatures"]).toBeUndefined();
});

// The restore's init-driver (owns the retry/classify policy the app-element shell
// only maps to UI): drive `init` via the read-only alliance verify_if_migrated
// probe with a bounded retry. now/sleep are injected so the policy is tested
// without real time.
describe("driveRestoreInit", () => {
  /** A controllable clock: sleep advances it, now reads it — so the deadline is
   * reached deterministically with no timers. */
  function fakeClock(start = 0) {
    let t = start;
    return {
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
      },
    };
  }

  it("probes the alliance verify_if_migrated extern, returning 'migrated' on true", async () => {
    enqueueZomeCall.mockResolvedValueOnce(true);
    expect(await driveRestoreInit()).toBe("migrated");
    expect(enqueueZomeCall).toHaveBeenCalledWith(
      expect.objectContaining({
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "verify_if_migrated",
      })
    );
  });

  it("returns 'failed' when the probe reports NOT migrated (init ran, package not applied)", async () => {
    enqueueZomeCall.mockResolvedValueOnce(false);
    expect(await driveRestoreInit()).toBe("failed");
  });

  it("too-early: retries until init succeeds, firing onWaiting once, then 'migrated'", async () => {
    enqueueZomeCall
      .mockRejectedValueOnce(new Error("No Global Definition found for current timestamp"))
      .mockRejectedValueOnce(new Error("a too-early install retries once one is in effect"))
      .mockResolvedValueOnce(true);
    const onWaiting = vi.fn();
    expect(await driveRestoreInit({ onWaiting, ...fakeClock() })).toBe("migrated");
    expect(onWaiting).toHaveBeenCalledTimes(1);
    expect(enqueueZomeCall).toHaveBeenCalledTimes(3);
  });

  it("retries a transient hiccup (zome-call timeout) too, then 'migrated'", async () => {
    enqueueZomeCall
      .mockRejectedValueOnce(new Error("Zome call timeout: verify_if_migrated"))
      .mockResolvedValueOnce(true);
    expect(await driveRestoreInit({ ...fakeClock() })).toBe("migrated");
    expect(enqueueZomeCall).toHaveBeenCalledTimes(2);
  });

  it("too-early forever: gives up at the deadline with 'timed-out'", async () => {
    enqueueZomeCall.mockRejectedValue(
      new Error("No Global Definition found for current timestamp")
    );
    const onWaiting = vi.fn();
    const outcome = await driveRestoreInit({
      onWaiting,
      timeoutMs: 30_000,
      retryMs: 3_000,
      ...fakeClock(),
    });
    expect(outcome).toBe("timed-out");
    expect(onWaiting).toHaveBeenCalledTimes(1);
  });

  it("a permanent, non-timing failure returns 'failed' on the first attempt (no retry)", async () => {
    enqueueZomeCall.mockRejectedValue(new Error("membrane proof rejected"));
    expect(await driveRestoreInit({ ...fakeClock() })).toBe("failed");
    expect(enqueueZomeCall).toHaveBeenCalledTimes(1);
  });

  it("a permanent GlobalDefinition fault is NOT mistaken for too-early", async () => {
    // Contains "global definition" but lacks the too-early wording → not retried.
    enqueueZomeCall.mockRejectedValue(
      new Error("Invalid GlobalDefinition: opening threshold exceeds notary set")
    );
    expect(await driveRestoreInit({ ...fakeClock() })).toBe("failed");
    expect(enqueueZomeCall).toHaveBeenCalledTimes(1);
  });

  it("classifies a non-Error rejection that carries its text on .message", async () => {
    enqueueZomeCall
      .mockRejectedValueOnce({ message: "No Global Definition found for current timestamp" })
      .mockResolvedValueOnce(true);
    expect(await driveRestoreInit({ ...fakeClock() })).toBe("migrated");
    expect(enqueueZomeCall).toHaveBeenCalledTimes(2);
  });
});
