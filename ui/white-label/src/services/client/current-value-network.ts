import { encodeHashToBase64 } from "@holochain/client";
import { sessionManager } from "./session-manager";
import { networkManager, type NetworkInfo } from "./network-manager";

/** The value network the app is in, or `undefined` in home mode and before the device has answered
 * which networks it has. */
export function currentNetwork(): NetworkInfo | undefined {
  const appId = sessionManager.currentAppId.get();
  if (!appId) return undefined;
  return networkManager.networks.get().find(n => n.installedAppId === appId);
}

/** The key device local state is partitioned by for `network`: its base64 DNA hash. */
export function valueNetworkOf(network: NetworkInfo): string {
  return encodeHashToBase64(network.originalDnaHash);
}

/**
 * `currentNetwork` as the base64 DNA hash that partitions device local state. Synchronous, so it
 * cannot tell home mode from an answer that has not arrived: only a caller that has already awaited
 * one, such as a `HeldContactsScope` holding a list, may read it.
 */
export function valueNetworkNow(): string | undefined {
  const network = currentNetwork();
  return network ? valueNetworkOf(network) : undefined;
}

/**
 * The value network the app is in, once the device knows which networks it has. `undefined` means
 * none is open, never that the answer has not arrived: the wait is what makes those distinct, and
 * every contacts read and write goes through it.
 */
export async function currentValueNetwork(): Promise<string | undefined> {
  await networkManager.whenNetworksKnown();
  return valueNetworkNow();
}

/** Whether the device has answered which value networks it has. */
export function valueNetworksKnown(): boolean {
  return networkManager.networksKnown;
}

/**
 * Every value network installed on this device, by base64 DNA hash, once it knows. Waiting here is
 * the difference between "that network is not on this device" and "this device has not looked".
 */
export async function installedValueNetworks(): Promise<Set<string>> {
  await networkManager.whenNetworksKnown();
  return new Set(networkManager.networks.get().map(valueNetworkOf));
}
