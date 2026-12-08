import { decode, encode } from "@msgpack/msgpack";

export interface AllianceDnaProps {
  joining_server_signer?: string | null;
  progenitor_pubkey?: string | null;
  notary_agents?: string[] | null;
}

export interface NetworkJoiningInfo {
  originalDnaHash: Uint8Array;
  name: string;
  networkSeed: string;
  properties: AllianceDnaProps;
  joiningServiceUrl?: string;
  /** The registered network's `happ_id` on the joining service
   * (JOINING_SERVICE_API.md, docs/client-integration branch, §3.2). Absent
   * for a network that was never registered with the service at all, in
   * which case a join lands on the service's own statically configured
   * network instead, an equally valid, first-class scope. */
  happId?: string;
}

export function normalizeAllianceProperties(
  props: Record<string, unknown>
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (props["progenitor_pubkey"] != null) result["progenitor_pubkey"] = props["progenitor_pubkey"];
  if (props["joining_server_signer"] != null)
    result["joining_server_signer"] = props["joining_server_signer"];
  if (props["notary_agents"] != null) result["notary_agents"] = props["notary_agents"];
  return result;
}

export function encodeNetworkJoiningInfo(info: NetworkJoiningInfo): string {
  const payload: Record<string, unknown> = {
    originalDnaHash: info.originalDnaHash,
    name: info.name,
    networkSeed: info.networkSeed,
    properties: info.properties,
  };
  if (info.joiningServiceUrl) {
    payload["joiningServiceUrl"] = info.joiningServiceUrl;
  }
  if (info.happId) {
    payload["happId"] = info.happId;
  }
  const bytes = encode(payload);
  return btoa(String.fromCharCode(...bytes));
}

export function decodeNetworkJoiningInfo(code: string): NetworkJoiningInfo {
  const bytes = new Uint8Array(
    atob(code)
      .split("")
      .map(c => c.charCodeAt(0))
  );
  const info = decode(bytes) as NetworkJoiningInfo;
  if (!(info?.originalDnaHash instanceof Uint8Array)) {
    throw new Error("A joining code carries the DNA hash of the network it joins");
  }
  return info;
}
