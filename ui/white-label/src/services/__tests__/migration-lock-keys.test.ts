import { describe, it, expect } from "vitest";
import {
  STARTED_KEY,
  CLOSED_KEY,
  currentLineage,
  lineageKey,
  appIdLineage,
  appIdInLineage,
  readClosedForLineage,
  readStartedForLineage,
  type LockStorageReader,
} from "../migration-lock-keys";

/** A getItem-only storage double backed by a plain map. */
function storage(entries: Record<string, string>): LockStorageReader {
  return { getItem: (k: string) => entries[k] ?? null };
}

describe("migration-lock-keys — lineage helpers", () => {
  it("currentLineage() is major.minor", () => {
    expect(currentLineage()).toMatch(/^\d+\.\d+$/);
  });

  it("lineageKey() namespaces a base key by lineage", () => {
    expect(lineageKey(STARTED_KEY, "0.94")).toBe("unyt_migration_started:0.94");
    expect(lineageKey(CLOSED_KEY, "0.93")).toBe("unyt_migration_closed_networks:0.93");
  });

  describe("appIdInLineage()", () => {
    it("matches an app_id whose version segment is the lineage", () => {
      expect(appIdInLineage("unyt-app-acme-net-0.93", "0.93")).toBe(true);
    });
    it("matches through a collision-dedup suffix", () => {
      expect(appIdInLineage("unyt-app-acme-net-0.93-2", "0.93")).toBe(true);
    });
    it("does not match a different lineage", () => {
      expect(appIdInLineage("unyt-app-acme-net-0.93", "0.94")).toBe(false);
    });
    it("0.9 does not false-match 0.93", () => {
      expect(appIdInLineage("unyt-app-acme-net-0.93", "0.9")).toBe(false);
    });
    it("is anchored at the end — a slug that contains a version can't false-match", () => {
      expect(appIdInLineage("unyt-app-0.93-fan-club-1.0", "0.93")).toBe(false);
      expect(appIdInLineage("unyt-app-0.93-fan-club-1.0", "1.0")).toBe(true);
    });
  });

  describe("appIdLineage()", () => {
    it("extracts the trailing version tag", () => {
      expect(appIdLineage("unyt-app-acme-net-0.93")).toBe("0.93");
      expect(appIdLineage("unyt-app-acme-net-0.93-2")).toBe("0.93");
      expect(appIdLineage("unyt-app-0.93-fan-club-1.0")).toBe("1.0");
    });
    it("returns null for an UNTAGGED id (lineage-agnostic, e.g. the mock network)", () => {
      expect(appIdLineage("unyt-app-mock")).toBeNull();
      expect(appIdLineage("plain-id")).toBeNull();
    });
  });
});

describe("migration-lock-keys — readClosedForLineage (a predecessor's close never locks a successor)", () => {
  const A93 = "unyt-app-acme-0.93";
  const A94 = "unyt-app-acme-0.94";

  it("returns the lineage-scoped set verbatim when present", () => {
    const s = storage({ [lineageKey(CLOSED_KEY, "0.94")]: JSON.stringify([A94]) });
    expect(readClosedForLineage(s, "0.94")).toEqual([A94]);
  });

  it("a fresh SUCCESSOR (0.94) is NOT locked by a legacy unscoped predecessor (0.93) close", () => {
    // The exact carried-localStorage bug: v0.93 closed → unscoped CLOSED_KEY = [..-0.93]. On 0.94 it must
    // filter to nothing, so the successor boots unlocked and the W8 migration join can run.
    const s = storage({ [CLOSED_KEY]: JSON.stringify([A93]) });
    expect(readClosedForLineage(s, "0.94")).toEqual([]);
  });

  it("the CLOSING side (0.93) still sees its own close from the legacy unscoped key", () => {
    const s = storage({ [CLOSED_KEY]: JSON.stringify([A93]) });
    expect(readClosedForLineage(s, "0.93")).toEqual([A93]);
  });

  it("a scoped key takes precedence over a legacy key (post-migration)", () => {
    const s = storage({
      [lineageKey(CLOSED_KEY, "0.94")]: JSON.stringify([]),
      [CLOSED_KEY]: JSON.stringify([A93, A94]),
    });
    expect(readClosedForLineage(s, "0.94")).toEqual([]);
  });

  it("tolerates malformed JSON", () => {
    expect(readClosedForLineage(storage({ [CLOSED_KEY]: "not json" }), "0.94")).toEqual([]);
  });
});

describe("migration-lock-keys — readStartedForLineage (begin-flag is transient + lineage-scoped)", () => {
  const A93 = "unyt-app-acme-0.93";

  it("honors the lineage-scoped flag", () => {
    expect(readStartedForLineage(storage({ [lineageKey(STARTED_KEY, "0.94")]: "1" }), "0.94")).toBe(
      true
    );
  });

  it("IGNORES a legacy unscoped begin-flag — never inherited across a build/lineage transition", () => {
    // The persistent lock is chain-derived (readClosedForLineage); the begin-flag is a same-lineage
    // transient, so neither a migration successor NOR a minor same-lineage UI update is locked by it. A
    // minor release does not migrate or close — it just runs unlocked.
    const s = storage({ [STARTED_KEY]: "1", [CLOSED_KEY]: JSON.stringify([A93]) });
    expect(readStartedForLineage(s, "0.94")).toBe(false); // successor
    expect(readStartedForLineage(s, "0.93")).toBe(false); // same lineage / minor update
  });

  it("a scoped '0' reads as not started", () => {
    expect(readStartedForLineage(storage({ [lineageKey(STARTED_KEY, "0.94")]: "0" }), "0.94")).toBe(
      false
    );
  });

  it("no flag at all → not started", () => {
    expect(readStartedForLineage(storage({}), "0.94")).toBe(false);
  });
});
