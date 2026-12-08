import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import {
  BUILD_VALUE_NAMES,
  bakedValuesIn,
  ethNetworkIn,
  hotBridgeUrlIn,
  hotLockVaultIn,
  voucherServiceUrlIn,
  withLaunchValues,
} from "../build-values";
import { launchValues } from "../services/launch-values";

const booted = vi.hoisted(() => vi.fn());
vi.mock("../utils/formatters", () => ({ initNumeralLocale: () => {} }));
vi.mock("../services/db/abandoned-database-sweep", () => ({
  scheduleAbandonedDatabaseSweep: booted,
}));

const { releaseRepoIn, buildValues, defines } = (import.meta as any).glob("../../vite.config.js", {
  eager: true,
})["../../vite.config.js"];
const tauriConfigs = (import.meta as any).glob(
  ["../../../../src-tauri/tauri.conf.json", "../../../../src-tauri/tauri.testnet.conf.json"],
  { eager: true, import: "default" }
) as Record<string, any>;
const BASE = tauriConfigs["../../../../src-tauri/tauri.conf.json"];
const TESTNET = tauriConfigs["../../../../src-tauri/tauri.testnet.conf.json"];

const MAINNET = {
  VITE_HOT_BRIDGE_URL: "https://bridge.mainnet.example",
  VITE_HOT_LOCK_VAULT: "0x1111111111111111111111111111111111111111",
  VITE_ETH_NETWORK: "mainnet",
};
const baked = (env: Record<string, string>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(defines(env)).map(([name, value]) => [name, JSON.parse(value as string)])
  );

describe("UNYT_RELEASE_REPO", () => {
  it("is null when the build names none", () => {
    expect(releaseRepoIn(undefined)).toBeNull();
    expect(releaseRepoIn("")).toBeNull();
  });

  it("is the GitHub owner and name the build names", () => {
    for (const repo of ["example/app", "a-1/b_2.c"]) {
      expect(releaseRepoIn(repo)).toBe(repo);
    }
  });

  it.each([
    "example",
    "example/",
    "/app",
    "example/app/releases",
    "https://github.com/example/app",
    "example/..",
    "exam ple/app",
  ])("fails the build when it is %j", value => {
    expect(() => releaseRepoIn(value)).toThrow("UNYT_RELEASE_REPO");
  });
});

describe("VITE_HOT_BRIDGE_URL", () => {
  it("is TestNet's when the build names none", () => {
    expect(hotBridgeUrlIn(undefined)).toBe("https://hot-bridge.unyt.dev");
    expect(hotBridgeUrlIn("")).toBe("https://hot-bridge.unyt.dev");
  });

  it("is the website's origin the build names", () => {
    for (const url of [
      "https://bridge.mainnet.example",
      "https://hot-bridge.unyt.dev/",
      "http://localhost:5173",
      "http://127.0.0.1:8080/",
    ]) {
      expect(hotBridgeUrlIn(url)).toBe(url);
    }
  });

  it.each([
    "hot-bridge.unyt.dev",
    "ftp://hot-bridge.unyt.dev",
    "http://hot-bridge.unyt.dev",
    "https://hot-bridge.unyt.dev/claim",
    "https://hot-bridge.unyt.dev?c=1",
    "https://user@hot-bridge.unyt.dev",
  ])("fails the build when it is %j", value => {
    expect(() => hotBridgeUrlIn(value)).toThrow("VITE_HOT_BRIDGE_URL");
  });
});

describe("VITE_VOUCHER_SERVICE_URL", () => {
  it("is empty, so the app offers no vouchers, when the build names none", () => {
    expect(voucherServiceUrlIn(undefined)).toBe("");
    expect(voucherServiceUrlIn("")).toBe("");
  });

  it("is the service the build names, without a trailing slash", () => {
    expect(voucherServiceUrlIn("https://vouchers.example")).toBe("https://vouchers.example");
    expect(voucherServiceUrlIn("https://vouchers.example/")).toBe("https://vouchers.example");
    expect(voucherServiceUrlIn("https://example.com/vouchers/")).toBe(
      "https://example.com/vouchers"
    );
    expect(voucherServiceUrlIn("http://localhost:8790")).toBe("http://localhost:8790");
  });

  it.each([
    "vouchers.example",
    "http://vouchers.example",
    "https://vouchers.example?key=1",
    "https://user@vouchers.example",
  ])("fails the build when it is %j", value => {
    expect(() => voucherServiceUrlIn(value)).toThrow("VITE_VOUCHER_SERVICE_URL");
  });
});

describe("VITE_HOT_LOCK_VAULT", () => {
  it("is TestNet's when the build names none", () => {
    expect(hotLockVaultIn(undefined)).toBe("0xf9ca23d23e92c3d7bd08afced901df2ddb173937");
    expect(hotLockVaultIn("")).toBe("0xf9ca23d23e92c3d7bd08afced901df2ddb173937");
  });

  it("is the address the build names", () => {
    expect(hotLockVaultIn("0x1111111111111111111111111111111111111111")).toBe(
      "0x1111111111111111111111111111111111111111"
    );
  });

  it.each([
    "f9ca23d23e92c3d7bd08afced901df2ddb173937",
    "0xF9CA23D23E92C3D7BD08AFCED901DF2DDB173937",
    "0xf9ca23d23e92c3d7bd08afced901df2ddb17393",
    "0xf9ca23d23e92c3d7bd08afced901df2ddb173937aa",
    "0xg9ca23d23e92c3d7bd08afced901df2ddb173937",
  ])("fails the build when it is %j", value => {
    expect(() => hotLockVaultIn(value)).toThrow("VITE_HOT_LOCK_VAULT");
  });
});

describe("VITE_ETH_NETWORK", () => {
  it("is TestNet's when the build names none", () => {
    expect(ethNetworkIn(undefined)).toBe("base-sepolia");
    expect(ethNetworkIn("")).toBe("base-sepolia");
  });

  it("is the network the build names", () => {
    expect(ethNetworkIn("mainnet")).toBe("mainnet");
    expect(ethNetworkIn("base-sepolia")).toBe("base-sepolia");
  });

  it.each(["Mainnet", "ethereum", "goerli", "sepolia"])("fails the build when it is %j", value => {
    expect(() => ethNetworkIn(value)).toThrow("VITE_ETH_NETWORK");
  });
});

describe("a build value only a .env file names", () => {
  it.each([
    ["VITE_HOT_BRIDGE_URL", "https://bridge.mainnet.example"],
    ["VITE_HOT_LOCK_VAULT", "0x1111111111111111111111111111111111111111"],
    ["VITE_ETH_NETWORK", "mainnet"],
    ["VITE_MIGRATION_SERVICE_URL", "https://migration.example"],
    ["VITE_VOUCHER_SERVICE_URL", "https://vouchers.example"],
  ])("fails the build: %s", (name, fromFile) => {
    const resolved = () =>
      buildValues({}).configResolved({ command: "build", env: { [name]: fromFile } });
    expect(resolved).toThrow(`${name} is read from the environment, not a .env file`);
  });
});

describe("a build's bridge values", () => {
  it("passes when the environment names them, and the build says which it took", () => {
    const info = vi.fn();
    buildValues(MAINNET).configResolved({ command: "build", env: MAINNET, logger: { info } });
    expect(info).toHaveBeenCalledWith(
      "HOT bridge: mainnet, vault 0x1111111111111111111111111111111111111111, " +
        "https://bridge.mainnet.example"
    );
  });

  it.each(Object.keys(MAINNET))("fails the build when %s alone is left to TestNet", name => {
    const partial = { ...MAINNET, [name]: "" };
    expect(() => defines(partial)).toThrow(`without ${name}`);
  });

  it("fails the build on one named alone", () => {
    expect(() => defines({ VITE_ETH_NETWORK: "mainnet" })).toThrow(
      "VITE_ETH_NETWORK named without VITE_HOT_BRIDGE_URL, VITE_HOT_LOCK_VAULT"
    );
  });
});

describe("the constants a build bakes", () => {
  it("are the developer app's and TestNet's when the build names nothing", () => {
    expect(baked({ TAURI_ENV_PLATFORM: "linux" })).toEqual({
      __APP_VERSION__: BASE.version,
      __DEEP_LINK_SCHEMES__: ["unyt-app-dev"],
      __RELEASE_REPO__: null,
      "import.meta.env.VITE_MIGRATION_SERVICE_URL": "https://migration.unyt.dev",
      "import.meta.env.VITE_APP_NAME": "Unyt Dev",
      "import.meta.env.VITE_HOT_BRIDGE_URL": "https://hot-bridge.unyt.dev",
      "import.meta.env.VITE_HOT_LOCK_VAULT": "0xf9ca23d23e92c3d7bd08afced901df2ddb173937",
      "import.meta.env.VITE_ETH_NETWORK": "base-sepolia",
      "import.meta.env.VITE_VOUCHER_SERVICE_URL": "",
    });
  });

  it("take the app's name, scheme and version from the --config files in TAURI_CONFIG", () => {
    const config = JSON.stringify({ ...TESTNET, version: "0.2.0" });
    expect(baked({ TAURI_ENV_PLATFORM: "linux", TAURI_CONFIG: config })).toMatchObject({
      __APP_VERSION__: "0.2.0",
      __DEEP_LINK_SCHEMES__: TESTNET.plugins["deep-link"].desktop.schemes,
      "import.meta.env.VITE_APP_NAME": TESTNET.productName,
    });
  });

  it("take the release repo, the network and the release version the environment names", () => {
    expect(
      baked({
        ...MAINNET,
        UNYT_RELEASE_REPO: "example/app",
        APP_VERSION: "1.2.3",
        VITE_MIGRATION_SERVICE_URL: "https://migration.example",
      })
    ).toMatchObject({
      __APP_VERSION__: "1.2.3",
      __RELEASE_REPO__: "example/app",
      "import.meta.env.VITE_MIGRATION_SERVICE_URL": "https://migration.example",
      "import.meta.env.VITE_HOT_BRIDGE_URL": MAINNET.VITE_HOT_BRIDGE_URL,
      "import.meta.env.VITE_HOT_LOCK_VAULT": MAINNET.VITE_HOT_LOCK_VAULT,
      "import.meta.env.VITE_ETH_NETWORK": "mainnet",
    });
  });

  it("ask no migration router for a new version when the build names an empty one", () => {
    expect(baked({ VITE_MIGRATION_SERVICE_URL: "" })).toMatchObject({
      "import.meta.env.VITE_MIGRATION_SERVICE_URL": "",
    });
  });

  it("leave the screens' own name for the app in a webhapp build", () => {
    expect(baked({})).not.toHaveProperty(["import.meta.env.VITE_APP_NAME"]);
  });

  it.each([
    [{ UNYT_RELEASE_REPO: "example" }, "UNYT_RELEASE_REPO"],
    [{ ...MAINNET, VITE_HOT_LOCK_VAULT: "0xAB" }, "VITE_HOT_LOCK_VAULT"],
    [{ TAURI_CONFIG: "{" }, "JSON"],
  ])("fail the build on %j", (env, message) => {
    expect(() => defines(env)).toThrow(message);
  });
});

describe("a build value the app is started with", () => {
  const TESTNET = bakedValuesIn({});
  const MAINNET_BAKED = bakedValuesIn(MAINNET);
  const NAMED = bakedValuesIn({
    ...MAINNET,
    VITE_MIGRATION_SERVICE_URL: "https://migration.example",
    VITE_VOUCHER_SERVICE_URL: "https://vouchers.example",
  });
  // Each window's view reads the launch values as it loads, as a module-scope reader it imports
  // would. `doMock` in each test, because a `vi.mock` factory runs once per file.
  beforeEach(() => {
    const view = async () => {
      (await import("../services/launch-values")).launchValues();
      return {};
    };
    vi.doMock("../components/runtime/runtime-boot-view.js", () => {
      if (!customElements.get("runtime-boot-view")) {
        customElements.define(
          "runtime-boot-view",
          class extends HTMLElement {
            connectedCallback() {
              booted();
            }
          }
        );
      }
      return view();
    });
    vi.doMock("../app-element", view);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
    booted.mockReset();
    document.body.innerHTML = "";
  });

  it("leaves the build's in place when it is unset or empty", () => {
    expect(withLaunchValues(NAMED, {})).toEqual(NAMED);
    const empty = Object.fromEntries(BUILD_VALUE_NAMES.map(name => [name, ""]));
    expect(withLaunchValues(NAMED, empty)).toEqual(NAMED);
  });

  it("replaces the build's, held to the same rule", () => {
    const launch = {
      ...MAINNET,
      VITE_MIGRATION_SERVICE_URL: "https://migration.example",
      VITE_VOUCHER_SERVICE_URL: "https://vouchers.example/",
    };
    expect(withLaunchValues(TESTNET, launch)).toEqual({
      ...launch,
      VITE_VOUCHER_SERVICE_URL: "https://vouchers.example",
    });
  });

  it.each([
    ["VITE_HOT_BRIDGE_URL", { ...MAINNET, VITE_HOT_BRIDGE_URL: "https://bridge.example/claim" }],
    ["VITE_HOT_LOCK_VAULT", { ...MAINNET, VITE_HOT_LOCK_VAULT: "0xAB" }],
    ["VITE_ETH_NETWORK", { ...MAINNET, VITE_ETH_NETWORK: "goerli" }],
    ["VITE_VOUCHER_SERVICE_URL", { VITE_VOUCHER_SERVICE_URL: "http://vouchers.example" }],
  ])("is refused, naming it, when %s breaks the build's rule", (name, launch) => {
    expect(() => withLaunchValues(TESTNET, launch)).toThrow(`${name} is`);
  });

  it("is refused when it names one bridge value without the other two", () => {
    expect(() => withLaunchValues(MAINNET_BAKED, { VITE_ETH_NETWORK: "base-sepolia" })).toThrow(
      "VITE_ETH_NETWORK named without VITE_HOT_BRIDGE_URL, VITE_HOT_LOCK_VAULT"
    );
  });

  it("is passed on by the app for each name the build bakes", () => {
    const plugin = (import.meta as any).glob("../../../../src-tauri/src/launch_values.rs", {
      eager: true,
      query: "?raw",
      import: "default",
    })["../../../../src-tauri/src/launch_values.rs"] as string;
    const names = /const NAMES[^=]*=[^;]*/.exec(plugin)?.[0].match(/VITE_\w+/g);
    expect(names).toEqual(BUILD_VALUE_NAMES);
    expect(plugin).toContain("window.__unytLaunchValues = ");
  });

  it("reaches the UI as the global the app sets in each window", () => {
    expect(launchValues()).toEqual({ ...TESTNET, VITE_MIGRATION_SERVICE_URL: "" });
    vi.stubGlobal("__unytLaunchValues", {
      VITE_MIGRATION_SERVICE_URL: "https://migration.example",
    });
    expect(launchValues().VITE_MIGRATION_SERVICE_URL).toBe("https://migration.example");
  });

  const WINDOWS = {
    "the boot screen": { page: '<div id="app"></div>', open: () => import("../splashscreen") },
    "the main window": { page: "<app-root></app-root>", open: () => import("../index") },
  };

  it.each(Object.entries(WINDOWS))("starts the app in %s", async (_, entry) => {
    document.body.innerHTML = entry.page;
    vi.stubGlobal("__unytLaunchValues", { VITE_VOUCHER_SERVICE_URL: "https://vouchers.example" });
    await entry.open();
    await vi.dynamicImportSettled();
    expect(booted).toHaveBeenCalled();
  });

  it.each(Object.entries(WINDOWS))(
    "shows a bad one's error in place of the app in %s",
    async (_, entry) => {
      document.body.innerHTML = entry.page;
      vi.stubGlobal("__unytLaunchValues", { VITE_VOUCHER_SERVICE_URL: "http://vouchers.example" });
      vi.spyOn(console, "error").mockImplementation(() => {});
      await entry.open();
      await vi.dynamicImportSettled();
      expect(document.body.children).toHaveLength(1);
      expect(document.body.textContent).toBe(
        'VITE_VOUCHER_SERVICE_URL is "http://vouchers.example", not an https URL such as https://vouchers.example.com'
      );
      expect(booted).not.toHaveBeenCalled();
    }
  );
});
