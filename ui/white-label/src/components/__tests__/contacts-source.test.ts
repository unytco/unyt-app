import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Where components are allowed to get contacts from.
 *
 * `unytStore.contacts` is an app wide signal with no value network of its own, and it replays a
 * cached list when it is watched again, so it can answer with the contacts of a network the app
 * has left. No gate derived from a component's own read can tell that apart, because a scoped
 * read answering for this network says nothing about which network filled the cache. The scoped
 * read is the only source, and this is the assertion that says so: every behavioural test can
 * only catch the wirings someone thought to write a scenario for.
 */

const COMPONENTS = join(__dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(entry => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return entry === "__tests__" ? [] : sourceFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

describe("the contacts a component renders", () => {
  it("comes from the scoped read, never from the app wide signal", () => {
    const offenders = sourceFiles(COMPONENTS).filter(path =>
      /unytStore\s*\??\.\s*contacts/.test(readFileSync(path, "utf8"))
    );

    expect(offenders.map(path => path.slice(COMPONENTS.length + 1))).toEqual([]);
  });
});
