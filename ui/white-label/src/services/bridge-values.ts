import type { RAVETemplate } from "../utils/smart_agreement_library_reader";
import { launchValues } from "./launch-values";

export function hotBridgeOrigin(): string {
  return new URL(launchValues().VITE_HOT_BRIDGE_URL).origin;
}

/** How the HOT bridge templates name each Ethereum network, worded as `unyt_cli`'s network setup
 * words it, so a bridge reads the same whichever tool published it. */
const WORDING = {
  "base-sepolia": {
    network: "Base Sepolia Blockchain (TestNet)",
    unit: "Mock Hot Token",
    transferOut: "This is used to transfer Mirror HOT into the Base Sepolia Blockchain (TestNet)",
    transferIn: "This is used to request HOT from the Base Sepolia Blockchain (TestNet)",
  },
  mainnet: {
    network: "Ethereum",
    unit: "Holo Token",
    transferOut: "This is used to transfer Mirror HOT into Ethereum",
    transferIn: "This is used to request HOT from Ethereum",
  },
} as const;

function bridgeFills(): Record<string, string> {
  const { VITE_ETH_NETWORK, VITE_HOT_LOCK_VAULT } = launchValues();
  const wording = WORDING[VITE_ETH_NETWORK];
  return {
    SHOULD_BE_REPLACED_WITH_LOCK_VAULT_ADDRESS: VITE_HOT_LOCK_VAULT,
    SHOULD_BE_REPLACED_WITH_LOCK_PAGE_URL: `${hotBridgeOrigin()}/lock`,
    SHOULD_BE_REPLACED_WITH_ETH_NETWORK_NAME: wording.network,
    SHOULD_BE_REPLACED_WITH_BRIDGING_UNIT_NAME: wording.unit,
    SHOULD_BE_REPLACED_WITH_TRANSFER_OUT_DESCRIPTION: wording.transferOut,
    SHOULD_BE_REPLACED_WITH_TRANSFER_IN_DESCRIPTION: wording.transferIn,
  };
}

export function withBridgeValues(raveTemplate: RAVETemplate): RAVETemplate {
  const fills = new Map(Object.entries(bridgeFills()));
  const fill = (value: unknown): unknown => {
    if (typeof value === "string") return fills.get(value) ?? value;
    if (Array.isArray(value)) return value.map(fill);
    if (value !== null && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, fill(v)]));
    }
    return value;
  };
  return {
    ...raveTemplate,
    template: fill(raveTemplate.template) as RAVETemplate["template"],
    agreements: fill(raveTemplate.agreements) as RAVETemplate["agreements"],
  };
}
