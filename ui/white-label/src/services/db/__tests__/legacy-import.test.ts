import { describe, it, expect } from "vitest";
import { compareBuildVersions, legacyDatabaseNamePattern } from "../legacy-import";

describe("legacyDatabaseNamePattern", () => {
  const contacts = legacyDatabaseNamePattern("ContactsDatabase");
  const settings = legacyDatabaseNamePattern("AgentSettingsDatabase");

  it("matches the version-named databases older builds left behind", () => {
    expect(contacts.test("ContactsDatabase-0.101.0-dev.3")).toBe(true);
    expect(contacts.test("ContactsDatabase-0.0.0")).toBe(true);
    expect(contacts.test("ContactsDatabase-1.2.3")).toBe(true);
    expect(settings.test("AgentSettingsDatabase-0.101.0-dev.3")).toBe(true);
  });

  it("never matches the fixed database it imports into", () => {
    // Load-bearing: anything reusing this pattern to clear old databases out would otherwise
    // delete the one holding the user's contacts.
    expect(contacts.test("ContactsDatabase-v1")).toBe(false);
    expect(settings.test("AgentSettingsDatabase-v1")).toBe(false);
    expect(contacts.test("ContactsDatabase-v2")).toBe(false);
  });

  it("matches neither a bare prefix nor another database that starts with one", () => {
    expect(contacts.test("ContactsDatabase")).toBe(false);
    expect(contacts.test("ContactsDatabaseExtra-1.0.0")).toBe(false);
    expect(contacts.test("MyContactsDatabase-1.0.0")).toBe(false);
    expect(contacts.test("AgentSettingsDatabase-1.0.0")).toBe(false);
    expect(settings.test("ContactsDatabase-1.0.0")).toBe(false);
  });
});

describe("compareBuildVersions", () => {
  it("orders release numbers numerically, not as text", () => {
    expect(compareBuildVersions("0.9.0", "0.101.0")).toBeLessThan(0);
    expect(compareBuildVersions("0.101.0", "0.9.0")).toBeGreaterThan(0);
    expect(compareBuildVersions("0.101.0", "0.101.1")).toBeLessThan(0);
  });

  it("orders prerelease counters numerically", () => {
    expect(compareBuildVersions("0.101.0-dev.3", "0.101.0-dev.10")).toBeLessThan(0);
  });

  it("puts a release after its own prereleases", () => {
    expect(compareBuildVersions("0.101.0-dev.3", "0.101.0")).toBeLessThan(0);
    expect(compareBuildVersions("0.101.0", "0.101.0-dev.3")).toBeGreaterThan(0);
  });

  it("treats identical versions as equal", () => {
    expect(compareBuildVersions("0.101.0-dev.3", "0.101.0-dev.3")).toBe(0);
  });

  it("sorts a mixed set into build order", () => {
    const sorted = [
      "0.101.0",
      "0.9.0",
      "0.101.0-dev.10",
      "0.100.0",
      "0.101.0-dev.3",
      "0.101.0-rc.1",
    ].sort(compareBuildVersions);

    expect(sorted).toEqual([
      "0.9.0",
      "0.100.0",
      "0.101.0-dev.3",
      "0.101.0-dev.10",
      "0.101.0-rc.1",
      "0.101.0",
    ]);
  });
});
