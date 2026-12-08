const TESTNET_HOT_BRIDGE_URL = "https://hot-bridge.unyt.dev";
const TESTNET_HOT_LOCK_VAULT = "0xf9ca23d23e92c3d7bd08afced901df2ddb173937";
const TESTNET_ETH_NETWORK = "base-sepolia";
const TESTNET_MIGRATION_SERVICE_URL = "https://migration.unyt.dev";

const ETH_NETWORKS = ["base-sepolia", "mainnet"] as const;
export type EthNetwork = (typeof ETH_NETWORKS)[number];

/** `value` as a URL the app's policy lets it reach, or null: https, or plain http only on this
 * machine, with no credentials, query or fragment. */
function reachableUrl(value: string): URL | null {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const loopback = ["localhost", "127.0.0.1"].includes(url.hostname);
  if (
    !(url.protocol === "https:" || (url.protocol === "http:" && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    return null;
  }
  return url;
}

/** `VITE_HOT_BRIDGE_URL`, the bridge website's origin. */
export function hotBridgeUrlIn(value?: string): string {
  if (!value) return TESTNET_HOT_BRIDGE_URL;
  if (reachableUrl(value)?.pathname !== "/") {
    throw new Error(
      `VITE_HOT_BRIDGE_URL is ${JSON.stringify(value)}, not an https origin such as https://hot-bridge.unyt.dev`
    );
  }
  return value;
}

/** `VITE_HOT_LOCK_VAULT`, the HoloLockVault contract HOT is locked into and claimed from. Lower
 * case, as the bridge template's `lock_vault_address` pattern requires. */
export function hotLockVaultIn(value?: string): string {
  if (!value) return TESTNET_HOT_LOCK_VAULT;
  if (!/^0x[0-9a-f]{40}$/.test(value)) {
    throw new Error(
      `VITE_HOT_LOCK_VAULT is ${JSON.stringify(value)}, not 0x and 40 lower case hex digits`
    );
  }
  return value;
}

export function ethNetworkIn(value?: string): EthNetwork {
  if (!value) return TESTNET_ETH_NETWORK;
  if (!ETH_NETWORKS.some(network => network === value)) {
    throw new Error(`VITE_ETH_NETWORK is ${JSON.stringify(value)}, not base-sepolia or mainnet`);
  }
  return value as EthNetwork;
}

/** `VITE_MIGRATION_SERVICE_URL`, the router the app asks for a new version: TestNet's when the
 * build names none, and none, so the app never asks, when it names the empty string. */
export function migrationServiceUrlIn(value?: string): string {
  return value ?? TESTNET_MIGRATION_SERVICE_URL;
}

/** `VITE_VOUCHER_SERVICE_URL`, the HoloFuel voucher service the app lists and claims vouchers
 * from, without a trailing slash. Unset or empty, the app offers no voucher redemption. */
export function voucherServiceUrlIn(value?: string): string {
  if (!value) return "";
  if (!reachableUrl(value)) {
    throw new Error(
      `VITE_VOUCHER_SERVICE_URL is ${JSON.stringify(value)}, not an https URL such as https://vouchers.example.com`
    );
  }
  return value.replace(/\/+$/, "");
}

const RULES = {
  VITE_HOT_BRIDGE_URL: hotBridgeUrlIn,
  VITE_HOT_LOCK_VAULT: hotLockVaultIn,
  VITE_ETH_NETWORK: ethNetworkIn,
  VITE_MIGRATION_SERVICE_URL: migrationServiceUrlIn,
  VITE_VOUCHER_SERVICE_URL: voucherServiceUrlIn,
};

export type BuildValues = { [Name in keyof typeof RULES]: ReturnType<(typeof RULES)[Name]> };
type Name = keyof BuildValues;
type Env = Partial<Record<string, string>>;

export const BUILD_VALUE_NAMES = Object.keys(RULES) as Name[];
const BRIDGE_VALUE_NAMES: Name[] = [
  "VITE_HOT_BRIDGE_URL",
  "VITE_HOT_LOCK_VAULT",
  "VITE_ETH_NETWORK",
];

function valuesIn(env: Env, names: Name[]): Partial<BuildValues> {
  const named = BRIDGE_VALUE_NAMES.filter(name => env[name]);
  if (named.length > 0 && named.length < BRIDGE_VALUE_NAMES.length) {
    const unnamed = BRIDGE_VALUE_NAMES.filter(name => !env[name]);
    throw new Error(
      `${named.join(", ")} named without ${unnamed.join(", ")}. A bridge publishes all three, ` +
        "so name every one or none"
    );
  }
  return Object.fromEntries(names.map(name => [name, RULES[name](env[name])]));
}

export function bakedValuesIn(env: Env): BuildValues {
  return valuesIn(env, BUILD_VALUE_NAMES) as BuildValues;
}

export function withLaunchValues(baked: BuildValues, launch: Env): BuildValues {
  return {
    ...baked,
    ...valuesIn(
      launch,
      BUILD_VALUE_NAMES.filter(name => launch[name])
    ),
  };
}
