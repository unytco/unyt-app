import { decodeHashFromBase64 } from "@holochain/client";
import { Signal } from "@tnesh-stack/signals";
import { invoke } from "@tauri-apps/api/core";
import { BACKEND_COMMANDS } from "../../types/runtime";
import { withTimeout } from "../../utils/with-timeout";
import { errorMessage } from "../dht-retry";
import {
  encodeNetworkJoiningInfo,
  normalizeAllianceProperties,
  type AllianceDnaProps,
} from "../../utils/network-joining-info";
import { joiningService, JoiningServiceError, type JoiningServiceInfo } from "./joining-service";
import { ROLE_NAME } from "./network-manager";

const URL_READ_TIMEOUT_MS = 5000;

/** The join code for the service's static network, so `info` must be the bare `/v1/info`. */
export function joinCodeFromInfo(info: JoiningServiceInfo, joiningServiceUrl: string): string {
  if (!info.network_name) throw new Error("/v1/info has no network_name");
  const role = info.roles?.[ROLE_NAME];
  if (!role?.dna_hash) throw new Error(`/v1/info has no roles.${ROLE_NAME}.dna_hash`);
  const networkSeed = role.dna_modifiers?.network_seed;
  if (!networkSeed) {
    throw new Error(`/v1/info has no roles.${ROLE_NAME}.dna_modifiers.network_seed`);
  }
  return encodeNetworkJoiningInfo({
    originalDnaHash: decodeHashFromBase64(role.dna_hash),
    name: info.network_name,
    networkSeed,
    properties: normalizeAllianceProperties(
      role.dna_modifiers?.properties ?? {}
    ) as AllianceDnaProps,
    joiningServiceUrl,
  });
}

function readFailure(e: unknown): string {
  if (e instanceof JoiningServiceError) {
    return e.status !== undefined
      ? `answered ${e.status} (${e.code})`
      : `failed: ${e.code} (${e.message})`;
  }
  return `failed: ${errorMessage(e)}`;
}

export class JoinCodeOffer {
  readonly code = new Signal.State<string | null>(null);
  /** The build's joining service URL: null for a build with none, undefined until read. */
  readonly url = new Signal.State<string | null | undefined>(undefined);
  /** Set once anything opens over the empty state, the offer's own opening included. */
  opened = false;
  private _building: Promise<void> | null = null;
  private _builtForStart = false;

  buildForStart(): void {
    if (this._builtForStart) return;
    this._builtForStart = true;
    void this.build();
  }

  build(): Promise<void> {
    if (this.code.get() === null && this._building === null) {
      this._building = this._build().finally(() => (this._building = null));
    }
    return this._building ?? Promise.resolve();
  }

  async readUrl(): Promise<void> {
    if (this.url.get() !== undefined) return;
    try {
      const url = await withTimeout(
        invoke<string | null>(BACKEND_COMMANDS.GET_JOINING_SERVICE_URL),
        URL_READ_TIMEOUT_MS,
        "get_joining_service_url"
      );
      this.url.set(url || null);
    } catch (e) {
      console.warn(
        `[join-code-offer] No join code to offer: get_joining_service_url failed: ${errorMessage(e)}`
      );
    }
  }

  private async _build(): Promise<void> {
    await this.readUrl();
    const url = this.url.get();
    if (!url) return;
    let info: JoiningServiceInfo;
    try {
      info = await joiningService.peekInfo(url);
    } catch (e) {
      console.warn(`[join-code-offer] No join code to offer: GET ${url}/v1/info ${readFailure(e)}`);
      return;
    }
    let code: string;
    try {
      code = joinCodeFromInfo(info, url);
    } catch (e) {
      console.warn(`[join-code-offer] No join code to offer: ${errorMessage(e)}`);
      return;
    }
    this.code.set(code);
  }
}

export const joinCodeOffer = new JoinCodeOffer();
