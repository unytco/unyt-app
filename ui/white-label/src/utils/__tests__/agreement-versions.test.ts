import { describe, it, expect } from "vitest";
import { newestVersion, sortVersionsByPublishedAtDesc } from "../agreement-versions";

const version = (id: string, published_at?: number) =>
  published_at === undefined ? { id } : { id, published_at };

const ids = (versions: { id: string }[]) => versions.map(v => v.id);

describe("sortVersionsByPublishedAtDesc", () => {
  it("puts the newest first and a version with no publish time last, and keeps the given order on a tie", () => {
    const versions = [version("a", 1), version("b"), version("c", 3), version("d", 1)];

    expect(ids(sortVersionsByPublishedAtDesc(versions))).toEqual(["c", "a", "d", "b"]);
  });
});

describe("newestVersion", () => {
  it("is the current version when no other version is newer", () => {
    const current = version("current", 2);

    expect(newestVersion({ smart_agreement: current, other_versions: [version("older", 1)] })).toBe(
      current
    );
    expect(newestVersion({ smart_agreement: current, other_versions: [version("tied", 2)] })).toBe(
      current
    );
  });

  it("is a newer version when one exists", () => {
    const newest = newestVersion({
      smart_agreement: version("current", 2),
      other_versions: [version("older", 1), version("newer", 3)],
    });

    expect(newest.id).toBe("newer");
  });
});
