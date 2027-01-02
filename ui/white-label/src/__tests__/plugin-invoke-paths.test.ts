import { describe, it, expect } from "vitest";
import { productionSources } from "./production-sources";

/**
 * Tauri refuses a `plugin:<name>|<command>` invoke unless a capability on the calling
 * window grants a permission that allows that command, so a path the capabilities do
 * not allow compiles, type-checks and fails only in the running app. Each path is
 * resolved through the generated ACL manifest to the commands it may call, on every
 * platform a release ships.
 */

/** No Android or iOS build ships, and the mobile capabilities have never been held to
 * the UI's invoke paths. */
const RELEASED_PLATFORMS = ["linux", "macOS", "windows"];

/** Every invoke in the UI comes from the main window. */
const WINDOW = "main";

type Permission = string | { identifier: string };
type Capability = {
  identifier: string;
  windows: string[];
  platforms?: string[];
  permissions: Permission[];
};
type PluginManifest = {
  default_permission?: { permissions: string[] } | null;
  permissions?: Record<string, { commands: { allow: string[] } }>;
  permission_sets?: Record<string, { permissions: string[] }>;
};

const tauriConf = Object.values(
  (import.meta as any).glob("../../../../src-tauri/tauri.conf.json", {
    eager: true,
    import: "default",
  }) as Record<string, { app: { security: { capabilities: string[] } } }>
)[0]!;

/** Tauri enables only the capability files `tauri.conf.json` lists. */
const capabilities = Object.values(
  (import.meta as any).glob("../../../../src-tauri/capabilities/*.json", {
    eager: true,
    import: "default",
  }) as Record<string, Capability>
).filter(c => tauriConf.app.security.capabilities.includes(c.identifier));

const manifests = Object.values(
  (import.meta as any).glob("../../../../src-tauri/gen/schemas/acl-manifests.json", {
    eager: true,
    import: "default",
  }) as Record<string, Record<string, PluginManifest>>
)[0]!;

/** `core:window:allow-close` names permission `allow-close` of plugin `core:window`, and
 * `allow-quit-app` names one of the app's own. */
function splitIdentifier(identifier: string): [plugin: string, permission: string] {
  const at = identifier.lastIndexOf(":");
  if (at === -1) return ["__app-acl__", identifier];
  return [identifier.slice(0, at), identifier.slice(at + 1)];
}

/** The `plugin|command` pairs one permission allows, following sets and defaults, which
 * may name permissions of other plugins by their full identifier. */
function allowedBy(plugin: string, permission: string): string[] {
  const manifest = manifests[plugin];
  if (!manifest) return [];
  const members =
    permission === "default"
      ? manifest.default_permission?.permissions
      : manifest.permission_sets?.[permission]?.permissions;
  if (members) {
    return members.flatMap(member =>
      member.includes(":") ? allowedBy(...splitIdentifier(member)) : allowedBy(plugin, member)
    );
  }
  return (manifest.permissions?.[permission]?.commands.allow ?? []).map(
    command => `${plugin}|${command}`
  );
}

function allowedOn(platform: string, window = WINDOW): Set<string> {
  return new Set(
    capabilities
      .filter(c => c.windows.includes(window) && (!c.platforms || c.platforms.includes(platform)))
      .flatMap(c => c.permissions)
      .flatMap(p => allowedBy(...splitIdentifier(typeof p === "string" ? p : p.identifier)))
  );
}

/** Tauri reads `plugin:app` as its own `core:app` plugin. */
function pluginKey(name: string): string {
  return manifests[name] || !manifests[`core:${name}`] ? name : `core:${name}`;
}

const invokes = productionSources.flatMap(([path, source]) =>
  [...source.matchAll(/plugin:([\w-]+)\|(\w+)/g)].map(m => ({
    call: `${pluginKey(m[1]!)}|${m[2]}`,
    path,
  }))
);

describe("an invoke path names a command the capabilities allow", () => {
  it("reads the capabilities and the manifest", () => {
    expect(capabilities.length).toBeGreaterThan(0);
    expect(Object.keys(manifests).length).toBeGreaterThan(0);
  });

  it.each(RELEASED_PLATFORMS)("resolves the permissions granted on %s", platform => {
    expect(allowedOn(platform).size).toBeGreaterThan(0);
  });

  it("finds the invoke paths to check", () => {
    expect(invokes.length).toBeGreaterThan(0);
  });

  it("writes every invoke path literally, so none escapes the check", () => {
    const built = productionSources
      .filter(([, source]) => /plugin:\$\{/.test(source))
      .map(([path]) => path);
    expect(built).toEqual([]);
  });

  it.each(RELEASED_PLATFORMS)("allows every invoke path on %s", platform => {
    const allowed = allowedOn(platform);
    const refused = invokes
      .filter(({ call }) => !allowed.has(call))
      .map(({ call, path }) => `${call} (${path})`);
    expect(refused).toEqual([]);
  });
});

describe("the Android back button wiring", () => {
  const calls = [
    "core:app|register_listener",
    "core:app|remove_listener",
    "__app-acl__|move_task_to_back",
  ];

  it.each(["main", "splashscreen"])("is allowed in the %s window, which loads it", window => {
    const allowed = allowedOn("android", window);
    expect(calls.filter(call => !allowed.has(call))).toEqual([]);
  });

  it.each(RELEASED_PLATFORMS)("grants no window the Android command on %s", platform => {
    for (const window of ["main", "splashscreen"]) {
      expect(allowedOn(platform, window).has("__app-acl__|move_task_to_back")).toBe(false);
    }
  });
});
