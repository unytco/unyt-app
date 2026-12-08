import { afterEach, describe, expect, it } from "vitest";
import {
  MigrationUpdateService,
  isNewerVersion,
  type MigrationUpdateDeps,
  type NetworkSummary,
  type UpdateCheckResult,
} from "../migration-update-service";

/**
 * Build axis (latest_build) coverage: runCheck resolves the newest build across networks, compares
 * it to the app's own version, drives the dismissible notice — while a pending migration suppresses
 * it and dismissal is per-version.
 */

const NET: NetworkSummary = {
  installedAppId: "app",
  displayName: "Net",
  currentDnaHashB64: "uhC0k_A",
};

const build = (
  hash: string,
  latest?: { version: string; release_url?: string },
  target?: any
): UpdateCheckResult => ({
  current_dna_hash: hash,
  has_upgrade: !!target,
  ...(target ? { target } : {}),
  ...(latest ? { latest_build: latest } : {}),
});

function svcWith(opts: {
  own: string;
  networks?: NetworkSummary[];
  respond: (hash: string) => UpdateCheckResult | null;
}) {
  const deps: MigrationUpdateDeps = {
    getUrl: () => "https://router.test",
    getOwnVersion: () => opts.own,
    listNetworks: async () => opts.networks ?? [NET],
    fetchCheck: async (_b, h) => opts.respond(h),
  };
  return new MigrationUpdateService(deps);
}

afterEach(() => localStorage.removeItem("unyt_migrated_networks"));

describe("isNewerVersion", () => {
  it("compares major.minor.patch", () => {
    expect(isNewerVersion("0.93.2", "0.93.1")).toBe(true);
    expect(isNewerVersion("0.93.1", "0.93.2")).toBe(false);
    expect(isNewerVersion("0.93.0", "0.93.0")).toBe(false);
    expect(isNewerVersion("1.0.0", "0.99.9")).toBe(true);
  });
});

describe("MigrationUpdateService.runCheck — build axis", () => {
  it("reports update-available and sets newerBuild when a newer build exists on the lineage", async () => {
    const url = "https://github.com/example/app/releases/tag/v0.93.2";
    const s = svcWith({
      own: "0.93.0",
      respond: h => build(h, { version: "0.93.2", release_url: url }),
    });
    expect(await s.runCheck()).toBe("update-available");
    expect(s.state.get().newerBuild).toEqual({ version: "0.93.2", release_url: url });
    expect(s.buildNotice()?.version).toBe("0.93.2");
  });

  it("reports up-to-date (no notice) when the build answer is present but not newer", async () => {
    const s = svcWith({ own: "0.93.2", respond: h => build(h, { version: "0.93.2" }) });
    expect(await s.runCheck()).toBe("up-to-date");
    expect(s.state.get().newerBuild).toBeNull();
    expect(s.buildNotice()).toBeNull();
  });

  it("reports none (never up-to-date) when there is no build answer at all", async () => {
    const s = svcWith({ own: "0.93.0", respond: h => build(h) });
    expect(await s.runCheck()).toBe("none");
    expect(s.buildNotice()).toBeNull();
  });

  it("takes the HIGHEST latest_build across networks", async () => {
    const A: NetworkSummary = {
      installedAppId: "a",
      displayName: "A",
      currentDnaHashB64: "uhC0k_A",
    };
    const B: NetworkSummary = {
      installedAppId: "b",
      displayName: "B",
      currentDnaHashB64: "uhC0k_B",
    };
    const s = svcWith({
      own: "0.93.0",
      networks: [A, B],
      respond: h => build(h, { version: h === "uhC0k_A" ? "0.93.1" : "0.93.4" }),
    });
    expect(await s.runCheck()).toBe("update-available");
    expect(s.state.get().newerBuild?.version).toBe("0.93.4");
  });

  it("a pending migration SUPPRESSES the build notice (the mandatory banner wins)", async () => {
    const s = svcWith({
      own: "0.93.0",
      respond: h => build(h, { version: "0.93.2" }, { to_dna_hash: "uhC0k_A2", to_version: "v2" }),
    });
    expect(await s.runCheck()).toBe("found"); // single network migrating → banner
    expect(s.state.get().newerBuild?.version).toBe("0.93.2"); // still tracked...
    expect(s.buildNotice()).toBeNull(); // ...but suppressed while a migration is pending
  });

  it("a PARTIAL rollout (some networks pending, banner NOT shown) still suppresses the notice", async () => {
    const A: NetworkSummary = {
      installedAppId: "a",
      displayName: "A",
      currentDnaHashB64: "uhC0k_A",
    };
    const B: NetworkSummary = {
      installedAppId: "b",
      displayName: "B",
      currentDnaHashB64: "uhC0k_B",
    };
    // A is superseded (has_upgrade) with a newer build; B is not → pending=[A], show=false (partial).
    const s = svcWith({
      own: "0.93.0",
      networks: [A, B],
      respond: h =>
        h === "uhC0k_A"
          ? build(h, { version: "0.93.2" }, { to_dna_hash: "uhC0k_A2", to_version: "v2" })
          : build(h, { version: "0.93.2" }),
    });
    expect(await s.runCheck()).toBe("none"); // partial rollout — the build axis is suppressed
    expect(s.state.get().show).toBe(false); // the all-or-nothing banner is NOT shown...
    expect(s.state.get().newerBuild?.version).toBe("0.93.2"); // newer build still tracked...
    expect(s.buildNotice()).toBeNull(); // ...but suppressed by the pending migration on A
  });

  it("dismissal is per version: dismissing one build does not suppress a later one", async () => {
    const s = svcWith({ own: "0.93.0", respond: h => build(h, { version: "0.93.2" }) });
    await s.runCheck();
    expect(s.buildNotice()?.version).toBe("0.93.2");
    s.dismissBuildNotice("0.93.2");
    expect(s.buildNotice()).toBeNull();

    // A newer build supersedes the earlier dismissal and re-shows.
    const s2 = svcWith({ own: "0.93.0", respond: h => build(h, { version: "0.93.3" }) });
    s2.dismissBuildNotice("0.93.2");
    await s2.runCheck();
    expect(s2.buildNotice()?.version).toBe("0.93.3");
  });
});
