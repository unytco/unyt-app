import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MigrationUpdateService,
  isAllowedReleaseUrl,
  versionFromReleaseUrl,
  type MigrationUpdateDeps,
  type NetworkSummary,
  type UpdateCheckResult,
} from "../migration-update-service";
import { markMigrated } from "../migration-open-service";

/**
 * Branch coverage for runCheck's multi-network detection + the all-or-nothing
 * show gate, driven through the injectable `MigrationUpdateDeps` seam (the
 * singleton uses the real defaults; tests inject controllable network list +
 * router responses).
 */

const NET_A: NetworkSummary = {
  installedAppId: "app-a",
  displayName: "Alpha",
  currentDnaHashB64: "uhC0k_A",
};
const NET_B: NetworkSummary = {
  installedAppId: "app-b",
  displayName: "Beta",
  currentDnaHashB64: "uhC0k_B",
};

const SUCC_A = {
  to_dna_hash: "uhC0k_A2",
  to_version: "alliance-v0.2.0",
  release_url: "https://gh",
};
const SUCC_B = { to_dna_hash: "uhC0k_B2", to_version: "alliance-v0.2.0" };

const upgrade = (hash: string, target: any): UpdateCheckResult => ({
  current_dna_hash: hash,
  has_upgrade: true,
  target,
});
const noUpgrade = (hash: string): UpdateCheckResult => ({
  current_dna_hash: hash,
  has_upgrade: false,
});

describe("MigrationUpdateService.runCheck — multi-network detection", () => {
  it("builds the pending list from only the networks with an upgrade", async () => {
    const deps: MigrationUpdateDeps = {
      getUrl: () => "https://router.test",
      listNetworks: async () => [NET_A, NET_B],
      fetchCheck: async (_b, h) => (h === "uhC0k_A" ? upgrade(h, SUCC_A) : noUpgrade(h)),
    };
    const s = new MigrationUpdateService(deps);
    await s.runCheck();
    const p = s.state.get().pending;
    expect(p).toHaveLength(1);
    expect(p[0]!.installedAppId).toBe("app-a");
    expect(p[0]!.displayName).toBe("Alpha");
    expect(p[0]!.target).toEqual(SUCC_A);
  });

  it("includes every upgradable network", async () => {
    const deps: MigrationUpdateDeps = {
      getUrl: () => "https://router.test",
      listNetworks: async () => [NET_A, NET_B],
      fetchCheck: async (_b, h) => upgrade(h, h === "uhC0k_A" ? SUCC_A : SUCC_B),
    };
    const s = new MigrationUpdateService(deps);
    await s.runCheck();
    expect(
      s.state
        .get()
        .pending.map(p => p.installedAppId)
        .sort()
    ).toEqual(["app-a", "app-b"]);
  });

  it("pending is empty when no network has an upgrade", async () => {
    const deps: MigrationUpdateDeps = {
      getUrl: () => "https://router.test",
      listNetworks: async () => [NET_A, NET_B],
      fetchCheck: async (_b, h) => noUpgrade(h),
    };
    const s = new MigrationUpdateService(deps);
    await s.runCheck();
    expect(s.state.get().pending).toHaveLength(0);
  });

  it("preserves prior state when every network's check fails (router down)", async () => {
    let fail = false;
    const deps: MigrationUpdateDeps = {
      getUrl: () => "https://router.test",
      listNetworks: async () => [NET_A],
      fetchCheck: async (_b, h) => (fail ? null : upgrade(h, SUCC_A)),
    };
    const s = new MigrationUpdateService(deps);
    await s.runCheck();
    const before = s.state.get();
    expect(before.pending).toHaveLength(1);
    fail = true;
    expect(await s.runCheck()).toBe("unreachable");
    expect(s.state.get()).toEqual(before);
  });

  it("does nothing when there are no networks", async () => {
    const deps: MigrationUpdateDeps = {
      getUrl: () => "https://router.test",
      listNetworks: async () => [],
      fetchCheck: async (_b, h) => upgrade(h, SUCC_A),
    };
    const s = new MigrationUpdateService(deps);
    const before = s.state.get();
    expect(await s.runCheck()).toBe("none");
    expect(s.state.get()).toEqual(before);
  });
});

describe("MigrationUpdateService.runCheck — all-or-nothing show gate", () => {
  it("shows only when EVERY enabled network has a pending migration", async () => {
    const deps: MigrationUpdateDeps = {
      getUrl: () => "https://router.test",
      listNetworks: async () => [NET_A, NET_B],
      fetchCheck: async (_b, h) => upgrade(h, h === "uhC0k_A" ? SUCC_A : SUCC_B),
    };
    const s = new MigrationUpdateService(deps);
    expect(await s.runCheck()).toBe("found");
    expect(s.state.get().show).toBe(true);
  });

  it("stays hidden on a partial rollout (one network has no upgrade yet)", async () => {
    const deps: MigrationUpdateDeps = {
      getUrl: () => "https://router.test",
      listNetworks: async () => [NET_A, NET_B],
      fetchCheck: async (_b, h) => (h === "uhC0k_A" ? upgrade(h, SUCC_A) : noUpgrade(h)),
    };
    const s = new MigrationUpdateService(deps);
    expect(await s.runCheck()).toBe("none");
    expect(s.state.get()).toMatchObject({ show: false });
    expect(s.state.get().pending).toHaveLength(1);
  });

  it("a failed per-network check cannot be mistaken for 'no upgrade'", async () => {
    // A's check fails, B reports an upgrade: B alone must not satisfy the
    // all-networks gate — A's status is unknown, not "up to date".
    const deps: MigrationUpdateDeps = {
      getUrl: () => "https://router.test",
      listNetworks: async () => [NET_A, NET_B],
      fetchCheck: async (_b, h) => (h === "uhC0k_A" ? null : upgrade(h, SUCC_B)),
    };
    const s = new MigrationUpdateService(deps);
    expect(await s.runCheck()).toBe("none");
    expect(s.state.get().show).toBe(false);
  });

  it("the gate closes again when a pending target becomes migrated", async () => {
    const deps: MigrationUpdateDeps = {
      getUrl: () => "https://router.test",
      listNetworks: async () => [NET_A],
      fetchCheck: async (_b, h) => upgrade(h, SUCC_A),
    };
    const s = new MigrationUpdateService(deps);
    expect(await s.runCheck()).toBe("found");
    markMigrated(SUCC_A.to_dna_hash);
    expect(await s.runCheck()).toBe("none");
    expect(s.state.get()).toMatchObject({ show: false, pending: [] });
  });

  afterEach(() => {
    localStorage.removeItem("unyt_migrated_networks");
  });
});

describe("isAllowedReleaseUrl", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("admits only the GitHub releases of the repo the build names", () => {
    vi.stubGlobal("__RELEASE_REPO__", "example/other");
    expect(isAllowedReleaseUrl("https://github.com/example/other/releases/tag/v1.0.1")).toBe(true);
    expect(isAllowedReleaseUrl("https://www.github.com/example/other/releases/latest")).toBe(true);
    expect(isAllowedReleaseUrl("https://github.com/example/app/releases/tag/v0.110.0")).toBe(false);
    expect(isAllowedReleaseUrl("https://github.com/example/other-app/releases/latest")).toBe(false);
  });

  it("admits no GitHub release when the build names no repo, and still admits our own", () => {
    vi.stubGlobal("__RELEASE_REPO__", null);
    expect(isAllowedReleaseUrl("https://github.com/example/app/releases/latest")).toBe(false);
    expect(isAllowedReleaseUrl("https://www.github.com/null/releases/latest")).toBe(false);
    expect(isAllowedReleaseUrl("https://github.com//releases/latest")).toBe(false);
    expect(isAllowedReleaseUrl("https://unyt.dev/releases/tag/v1.0.1")).toBe(true);
  });

  it("rejects non-https schemes (no http:, file:, javascript:)", () => {
    expect(isAllowedReleaseUrl("http://github.com/example/app/releases/latest")).toBe(false);
    expect(isAllowedReleaseUrl("file:///etc/passwd")).toBe(false);
    expect(isAllowedReleaseUrl("javascript:alert(1)")).toBe(false);
  });

  it("rejects off-allowlist hosts and look-alike domains", () => {
    expect(isAllowedReleaseUrl("https://evil.example.com/unytco/x")).toBe(false);
    expect(isAllowedReleaseUrl("https://github.com.evil.com/unytco/x")).toBe(false);
    expect(isAllowedReleaseUrl("https://notgithub.com/unytco/x")).toBe(false);
  });

  it("rejects an allowlisted host with the wrong org path", () => {
    expect(isAllowedReleaseUrl("https://github.com/someoneelse/repo")).toBe(false);
    expect(isAllowedReleaseUrl("https://github.com/")).toBe(false);
  });

  it("rejects non-string / empty / unparseable input", () => {
    expect(isAllowedReleaseUrl(undefined)).toBe(false);
    expect(isAllowedReleaseUrl("")).toBe(false);
    expect(isAllowedReleaseUrl("not a url")).toBe(false);
    expect(isAllowedReleaseUrl(123 as unknown as string)).toBe(false);
  });

  it("accepts our own single-tenant domains (unyt.co / unyt.dev) under their /releases/ path", () => {
    expect(isAllowedReleaseUrl("https://unyt.co/releases/unyt.dmg")).toBe(true);
    expect(isAllowedReleaseUrl("https://unyt.dev/releases/latest/unyt.AppImage")).toBe(true);
  });

  it("rejects our own domains off the /releases/ path (a bare host or any other path)", () => {
    // The URL still names an executable, so an owned host alone is not enough — only its releases are.
    expect(isAllowedReleaseUrl("https://unyt.co/")).toBe(false);
    expect(isAllowedReleaseUrl("https://unyt.co/downloads/unyt.dmg")).toBe(false);
    expect(isAllowedReleaseUrl("https://unyt.dev/blog/post")).toBe(false);
  });

  it("rejects our own domains over http (https-only holds for every host)", () => {
    // On-prefix paths, so it is the scheme check alone that refuses these.
    expect(isAllowedReleaseUrl("http://unyt.co/releases/unyt.dmg")).toBe(false);
    expect(isAllowedReleaseUrl("http://unyt.dev/releases/x")).toBe(false);
  });

  it("rejects look-alikes of our own domains (subdomain suffix, path, userinfo)", () => {
    // The real host is a different one in each: a subdomain of evil.com, evil.com with our host in
    // the path, and our host smuggled into userinfo (resolves to evil.example). Each carries a
    // /releases/ path, so it is the HOST check alone that refuses them, not the prefix.
    expect(isAllowedReleaseUrl("https://unyt.co.evil.com/releases/x")).toBe(false);
    expect(isAllowedReleaseUrl("https://evil.com/releases/unyt.co")).toBe(false);
    expect(isAllowedReleaseUrl("https://unyt.co@evil.example/releases/x")).toBe(false);
  });
});

describe("versionFromReleaseUrl", () => {
  it("takes the app version out of a GitHub release tag URL", () => {
    expect(versionFromReleaseUrl("https://github.com/example/app/releases/tag/v0.100.0")).toBe(
      "0.100.0"
    );
    expect(versionFromReleaseUrl("https://github.com/example/app/releases/tag/v0.100.0/")).toBe(
      "0.100.0"
    );
  });

  it("yields nothing for a prerelease tag, which the router never admits to a lineage", () => {
    expect(
      versionFromReleaseUrl("https://github.com/example/app/releases/tag/v0.101.0-dev.3")
    ).toBeUndefined();
    expect(
      versionFromReleaseUrl("https://github.com/example/app/releases/tag/v1.0.0-rc.1")
    ).toBeUndefined();
  });

  it("yields nothing for an allow-listed release URL that is not a tag (an artifact, or /latest)", () => {
    expect(
      versionFromReleaseUrl("https://unyt.dev/releases/artifacts/v0.2.0/unyt.happ")
    ).toBeUndefined();
    expect(versionFromReleaseUrl("https://github.com/example/app/releases/latest")).toBeUndefined();
    expect(versionFromReleaseUrl("https://github.com/example/app/releases/v0.2")).toBeUndefined();
  });

  it("yields nothing for a missing or off-allowlist URL, so no attacker-chosen string can be shown", () => {
    expect(versionFromReleaseUrl(undefined)).toBeUndefined();
    expect(versionFromReleaseUrl("")).toBeUndefined();
    expect(
      versionFromReleaseUrl("https://evil.example.com/example/app/releases/tag/v9.9.9")
    ).toBeUndefined();
    expect(
      versionFromReleaseUrl("http://github.com/example/app/releases/tag/v9.9.9")
    ).toBeUndefined();
  });
});
