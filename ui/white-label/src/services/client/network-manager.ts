import {
  type AppWebsocket,
  type CellInfo,
  CellType,
  type CellId,
  type ProvisionedCell,
  encodeHashToBase64,
  decodeHashFromBase64,
} from "@holochain/client";
import { decode as msgpackDecode } from "@msgpack/msgpack";
import { Signal } from "@tnesh-stack/signals";
import { invoke } from "@tauri-apps/api/core";
import {
  BACKEND_COMMANDS,
  type InstallNetworkAppResult,
  type InstalledAppEntry,
} from "../../types/runtime";
import { isTauriContext } from "../../utils/conts";
import { sessionManager } from "./session-manager";
import { connectionService } from "./connection-service";
import {
  encodeNetworkJoiningInfo,
  decodeNetworkJoiningInfo,
  normalizeAllianceProperties,
  type AllianceDnaProps,
} from "../../utils/network-joining-info";
import {
  storeNetworkHappId,
  getStoredNetworkHappId,
  clearNetworkHappId,
} from "../../utils/network-happ-id-store";
import { maybeArg } from "../../utils/optional-arg";
import { fireAndForget } from "../../utils/fire-and-forget";
import { clearPendingJoin } from "../../utils/pending-join-store";
import {
  joiningService,
  JoiningServiceError,
  roleDnaModifiers,
  collectMembraneProofs,
  type ProvisionResponse,
  type ReconnectResponse,
  type JoiningServiceInfo,
  type DnaModifiers,
  type AuthMethod,
  type AuthMethodEntry,
  type AuthMethodGroup,
  type SigningPurpose,
} from "./joining-service";
import type { MigrationPackage } from "../migration-open-service";

function isAuthGroup(entry: AuthMethodEntry): entry is AuthMethodGroup {
  return typeof entry === "object" && "any_of" in entry;
}

function flattenAuthMethods(entries: AuthMethodEntry[]): AuthMethod[] {
  const methods: AuthMethod[] = [];
  for (const entry of entries) {
    if (isAuthGroup(entry)) {
      methods.push(...entry.any_of);
    } else {
      methods.push(entry);
    }
  }
  return [...new Set(methods)];
}

function requiresInteractiveAuth(info: JoiningServiceInfo): boolean {
  const methods = flattenAuthMethods(info.auth_methods);
  return methods.some(
    m =>
      m === "email_code" ||
      m === "sms_code" ||
      m === "invite_code" ||
      m === "evm_signature" ||
      m === "solana_signature" ||
      m === "didit_with_email"
  );
}

export const ROLE_NAME = "alliance";

/**
 * How many more times the device asks what it has installed, when something waiting on that answer
 * finds there is none yet, and how long it waits between asks.
 *
 * The retry is on ASKING, never on answering. Exhausting it does not end a wait and never decides
 * the device has no networks: only a real answer does that. That is what separates it from a
 * deadline, which would end the wait with a fabricated answer and reintroduce the very bug the
 * wait exists to prevent.
 */
const LEARN_BACKOFF_MS = [1_000, 3_000, 9_000];
const LEARN_ATTEMPTS = LEARN_BACKOFF_MS.length + 1;

export interface NetworkInfo {
  installedAppId: string;
  originalDnaHash: Uint8Array;
  cellId: CellId;
  name: string;
  networkSeed: string;
  displayName: string;
  enabled: boolean;
  dnaProperties?: AllianceDnaProps;
  joiningServiceUrl?: string;
  /** The `happ_id` this network was joined under, if any, recovered from
   * `network-happ-id-store` (see there for why it can't come from the
   * service itself). Absent for a network created directly, or joined before
   * network registration existed. */
  happId?: string;
}

class NetworkManagerService {
  public networks = new Signal.State<NetworkInfo[]>([]);

  /**
   * `networks` starts empty, which is byte identical to a device that has none, so on its own the
   * signal cannot say which it is. This does: it turns true the first time the device actually
   * answers, and an answer of none turns it true just the same. Being unable to ask does not.
   */
  private _networksKnown = false;
  private _startFoundNoNetwork = false;
  private _announceNetworks!: () => void;
  private readonly _networksAnswered = new Promise<void>(resolve => {
    this._announceNetworks = resolve;
  });

  private _learning = false;

  get networksKnown(): boolean {
    return this._networksKnown;
  }

  /** Whether the device's first answer was none. */
  get startFoundNoNetwork(): boolean {
    return this._startFoundNoNetwork;
  }

  /**
   * Resolves once the device has answered which value networks it has. Never rejects and carries no
   * deadline: a deadline that resolved would answer "none installed" on a device that had simply
   * not been asked yet, which is the bug this exists to prevent.
   */
  whenNetworksKnown(): Promise<void> {
    // Waiting is what says the answer is wanted, so it is also what starts asking again for it.
    if (!this._networksKnown) fireAndForget(this._learnNetworks(), "NetworkManager learn networks");
    return this._networksAnswered;
  }

  private _markNetworksKnown(networks: NetworkInfo[]): void {
    if (this._networksKnown) return;
    this._networksKnown = true;
    this._startFoundNoNetwork = networks.length === 0;
    this._announceNetworks();
  }

  /**
   * Asks again, a bounded number of times, when something is waiting on an answer the boot did not
   * get. Runs at most once per launch and stops the moment one arrives. Giving up leaves every
   * waiter exactly where it was: nothing here decides the device has no networks.
   */
  private async _learnNetworks(): Promise<void> {
    if (this._learning) return;
    this._learning = true;

    for (let attempt = 0; attempt < LEARN_ATTEMPTS && !this._networksKnown; attempt++) {
      if (attempt > 0) {
        await new Promise<void>(resolve => setTimeout(resolve, LEARN_BACKOFF_MS[attempt - 1]!));
        if (this._networksKnown) return;
      }
      // Read live rather than remembered: a switch replaces this socket, and asking through the
      // one that was current when the wait began would ask the network the app has left.
      // `refreshNetworks` reports its own failures and never throws, so there is nothing to catch.
      await this.refreshNetworks(connectionService.client);
    }

    if (!this._networksKnown) {
      console.warn(
        `[NetworkManager] gave up asking what is installed after ${LEARN_ATTEMPTS} attempts. ` +
          "Anything keyed by a value network stays unanswered rather than being told there is none."
      );
    }
  }

  get activeAppId(): string {
    return sessionManager.currentAppId.get();
  }

  private _agentKey = "";

  setSetupData(agentKey: string) {
    this._agentKey = agentKey;
  }

  get agentKey(): string {
    return this._agentKey;
  }

  async ensureAgentKey(): Promise<string> {
    if (!this._agentKey) {
      const result = await invoke<{ agent_key: string }>(BACKEND_COMMANDS.GENERATE_AGENT_KEY);
      this._agentKey = result.agent_key;
    }
    return this._agentKey;
  }

  async checkJoiningAuth(
    joiningServiceUrl?: string,
    happId?: string
  ): Promise<{
    needsInteractiveAuth: boolean;
    info?: JoiningServiceInfo;
  }> {
    if (!joiningServiceUrl) {
      return { needsInteractiveAuth: false };
    }
    const info = await joiningService.fetchInfo(joiningServiceUrl, ...maybeArg(happId));

    return { needsInteractiveAuth: requiresInteractiveAuth(info), info };
  }

  async refreshNetworks(client?: AppWebsocket | null): Promise<NetworkInfo[]> {
    try {
      let networkInfos: NetworkInfo[] | null;

      if (isTauriContext()) {
        networkInfos = await this._refreshViaTauri();
      } else if (client) {
        networkInfos = await this._refreshViaAppWs(client);
      } else {
        console.warn("[NetworkManager] No client available for refreshNetworks");
        networkInfos = null;
      }

      // Not an answer about what is installed: the list stays unknown, anything waiting on it keeps
      // waiting rather than being told this device has none, and the last known good list stays put
      // for the same reason the catch below keeps it.
      if (networkInfos === null) return this.networks.get();

      networkInfos.sort((a, b) => (a.networkSeed < b.networkSeed ? -1 : 1));
      this.networks.set(networkInfos);
      // After the set, never before: a waiter reads the signal the instant it resumes.
      this._markNetworksKnown(networkInfos);

      return networkInfos;
    } catch (e) {
      console.error("[NetworkManager] Failed to refresh networks:", e);
      // Preserve the last-known-good list on a transient failure: return the
      // current signal value so the return value and the signal agree, and a
      // momentary IPC/DHT blip doesn't flicker the UI to "no networks".
      return this.networks.get();
    }
  }

  private async _refreshViaTauri(): Promise<NetworkInfo[] | null> {
    const apps = await invoke<InstalledAppEntry[]>(BACKEND_COMMANDS.LIST_INSTALLED_APPS);

    const networks = apps.flatMap((app): NetworkInfo[] => {
      let dnaHash: Uint8Array;
      let agentKey: Uint8Array;
      try {
        // Skipped rather than given a placeholder hash: the DNA hash is the key device local state
        // is partitioned by, so every app missing one would share a partition naming no DNA at all.
        // Skipped rather than thrown, so one unreadable entry cannot leave the whole list unknown.
        if (!app.dna_hash || !app.agent_pub_key) throw new Error("no dna_hash or agent_pub_key");
        dnaHash = decodeHashFromBase64(app.dna_hash);
        agentKey = decodeHashFromBase64(app.agent_pub_key);
      } catch (e) {
        console.error(
          "[NetworkManager] skipping an unreadable app entry:",
          app.installed_app_id,
          e
        );
        return [];
      }
      const cellId: CellId = [dnaHash, agentKey];

      console.info(
        "[NetworkManager] app entry:",
        app.installed_app_id,
        "raw properties:",
        app.properties
      );

      let dnaProperties: AllianceDnaProps = {};
      if (app.properties) {
        try {
          const parsed = JSON.parse(app.properties);
          console.info("[NetworkManager] parsed properties for", app.installed_app_id, ":", parsed);
          dnaProperties = this._parseDnaProperties(parsed);
        } catch {
          console.warn("[NetworkManager] Failed to parse app properties");
        }
      }

      console.info(
        "[NetworkManager] final dnaProperties for",
        app.installed_app_id,
        ":",
        dnaProperties
      );

      const happId = getStoredNetworkHappId(app.installed_app_id);

      return [
        {
          installedAppId: app.installed_app_id,
          originalDnaHash: dnaHash,
          cellId,
          name: app.display_name,
          networkSeed: app.network_seed,
          displayName: app.display_name,
          enabled: app.status === "enabled",
          dnaProperties,
          ...(app.joining_service_url != null
            ? { joiningServiceUrl: app.joining_service_url }
            : {}),
          ...(happId !== undefined ? { happId } : {}),
        },
      ];
    });

    // Every entry unreadable is not the conductor saying nothing is installed. Answering `[]` here
    // would latch that as fact, and a screen would then tell the user they have no contacts on the
    // strength of a decode that failed for every app on the device.
    if (apps.length > 0 && networks.length === 0) return null;
    return networks;
  }

  /**
   * `null` where the socket could not say what is installed, which is not the same as saying
   * nothing is: an unattached socket and a cell still being provisioned are both "not yet".
   */
  private async _refreshViaAppWs(client: AppWebsocket): Promise<NetworkInfo[] | null> {
    const appInfo = await client.appInfo();
    if (!appInfo) return null;
    if (!appInfo.cell_info[ROLE_NAME]) return [];

    const cells = appInfo.cell_info[ROLE_NAME];
    if (cells.length === 0) return [];

    const provisioned = cells[0]!;
    if (!(CellType.Provisioned in provisioned)) return null;

    const provisionedCell = (provisioned as any)[CellType.Provisioned];
    const originalDnaHash = provisionedCell.cell_id[0];
    const seed = provisionedCell.dna_modifiers.network_seed;
    const rawProps = (provisionedCell.dna_modifiers as any).properties;
    const happId = getStoredNetworkHappId(appInfo.installed_app_id);

    return [
      {
        installedAppId: appInfo.installed_app_id,
        originalDnaHash,
        cellId: provisionedCell.cell_id,
        name: provisionedCell.name,
        networkSeed: seed,
        // NOT provisionedCell.name: that is the hApp's role id ("alliance"), which would
        // surface as the network's name on every screen that shows one.
        displayName: appInfo.installed_app_id,
        enabled: true,
        dnaProperties: this._parseDnaProperties(rawProps),
        ...(happId !== undefined ? { happId } : {}),
      },
    ];
  }

  /**
   * Unified install method -- replaces createFirstNetwork, createFirstNetworkWithProvision,
   * joinFirstNetwork, and createNetwork.
   */
  async installApp(
    name: string,
    networkSeed: string,
    properties: AllianceDnaProps,
    provision?: ProvisionResponse,
    joiningServiceUrl?: string,
    migrationPackage?: MigrationPackage,
    happId?: string
  ): Promise<InstallNetworkAppResult> {
    let membraneProofs: Record<string, string> = {};
    let finalNetworkSeed = networkSeed;
    let finalProperties: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(properties)) {
      if (v != null) finalProperties[k] = v;
    }

    const effectiveJoiningUrl = joiningServiceUrl;
    const resolvingViaService = Boolean(provision) || Boolean(effectiveJoiningUrl);

    if (provision) {
      membraneProofs = collectMembraneProofs(provision.roles);
      finalNetworkSeed = this._applyProvisionModifiers(
        roleDnaModifiers(provision.roles, ROLE_NAME),
        finalNetworkSeed,
        finalProperties
      );
    } else if (effectiveJoiningUrl) {
      const provisionResult = await this._runJoiningFlow(effectiveJoiningUrl, happId);
      membraneProofs = collectMembraneProofs(provisionResult.roles);
      finalNetworkSeed = this._applyProvisionModifiers(
        roleDnaModifiers(provisionResult.roles, ROLE_NAME),
        finalNetworkSeed,
        finalProperties
      );
    }

    // A caller-supplied seed (creating a brand-new network) is always
    // trusted as-is. A seed that was supposed to come FROM the service
    // (a provision or a joining flow, both handled above) must actually
    // resolve to one: installing with an empty seed here is the same
    // silent-empty-network bug joining-view.ts's own install path guards
    // against, just reached through this method instead.
    if (resolvingViaService && !finalNetworkSeed) {
      throw new Error(
        "The joining service did not return a network seed for this network. Installation cannot continue."
      );
    }

    finalProperties = normalizeAllianceProperties(finalProperties);

    console.info("[NetworkManager] installApp: invoking install_network_app", {
      name,
      hasProperties: Object.keys(finalProperties).length > 0,
      numMembraneProofs: Object.keys(membraneProofs).length,
      joiningServiceUrl: effectiveJoiningUrl || null,
    });

    let result: InstallNetworkAppResult;
    try {
      result = await invoke<InstallNetworkAppResult>(BACKEND_COMMANDS.INSTALL_NETWORK_APP, {
        input: {
          name,
          network_seed: finalNetworkSeed,
          properties: Object.keys(finalProperties).length > 0 ? finalProperties : null,
          membrane_proofs: membraneProofs,
          joining_service_url: effectiveJoiningUrl || null,
          // A restore (migrating) join carries the fetched close package; src-tauri
          // encodes it as the alliance role's init_properties so the DNA's `init`
          // opens the chain at genesis — no post-install migration_init call.
          ...(migrationPackage ? { migration_package: migrationPackage } : {}),
        },
      });
    } catch (invokeErr) {
      console.error("[NetworkManager] installApp: invoke FAILED:", invokeErr);
      throw invokeErr;
    }

    console.info("[NetworkManager] installApp: invoke OK", {
      installed_app_id: result.installed_app_id,
      port: result.port,
      tokenLen: result.token?.length ?? 0,
    });

    if (happId) {
      storeNetworkHappId(result.installed_app_id, happId);
    }

    joiningService.reset();
    clearPendingJoin();
    console.info("[NetworkManager] installApp: calling refreshNetworks after install");
    await this.refreshNetworks();
    return result;
  }

  async joinApp(
    joiningCode: string,
    migrationPackage?: MigrationPackage
  ): Promise<InstallNetworkAppResult> {
    const info = decodeNetworkJoiningInfo(joiningCode);
    console.info("[NetworkManager] joinApp: decoded joining code:", {
      properties: info.properties,
      joiningServiceUrl: info.joiningServiceUrl,
      happId: info.happId,
    });
    return this.installApp(
      info.name,
      info.networkSeed,
      info.properties,
      undefined,
      info.joiningServiceUrl,
      migrationPackage,
      info.happId
    );
  }

  async uninstall(installedAppId: string): Promise<void> {
    await invoke(BACKEND_COMMANDS.UNINSTALL_NETWORK_APP, { appId: installedAppId });
    clearNetworkHappId(installedAppId);
    await this.refreshNetworks();
  }

  async generateJoiningCode(network: NetworkInfo): Promise<string> {
    console.info("[NetworkManager] generateJoiningCode:", {
      appId: network.installedAppId,
      dnaProperties: network.dnaProperties,
      joiningServiceUrl: network.joiningServiceUrl,
      happId: network.happId,
    });
    return encodeNetworkJoiningInfo({
      originalDnaHash: network.originalDnaHash,
      name: network.displayName,
      networkSeed: network.networkSeed,
      properties: network.dnaProperties ?? {},
      ...(network.joiningServiceUrl !== undefined
        ? { joiningServiceUrl: network.joiningServiceUrl }
        : {}),
      ...(network.happId !== undefined ? { happId: network.happId } : {}),
    });
  }

  // ---- Private helpers ----

  /** Mutates `properties` in place. A resolved-but-signerless outcome is the
   * exact misconfiguration that makes the DNA accept genesis with no
   * membrane proof from anyone (README.md § Cross-component agreement), so
   * it's warned about rather than left silent. */
  private _applyProvisionModifiers(
    modifiers: DnaModifiers | undefined,
    currentSeed: string,
    properties: Record<string, unknown>
  ): string {
    const seed = !currentSeed && modifiers?.network_seed ? modifiers.network_seed : currentSeed;
    const serviceSigner = modifiers?.properties?.["joining_server_signer"];
    if (serviceSigner && !properties["joining_server_signer"]) {
      properties["joining_server_signer"] = serviceSigner as string;
    } else if (!properties["joining_server_signer"]) {
      console.warn(
        `[NetworkManager] installApp: resolving ${ROLE_NAME}'s DNA properties found no joining_server_signer. This DNA will accept genesis with no membrane proof from anyone.`,
        { roleModifiersFound: modifiers !== undefined }
      );
    }
    return seed;
  }

  /** Signs `timestamp` for `purpose` with the key the backend resolved for this session and
   * returns the signature as padded standard base64. That key is checked against
   * `this._agentKey`, the key the request names, so a mismatch fails here and not as an opaque
   * `invalid_signature` from the service. */
  async signTimestamp(timestamp: string, purpose: SigningPurpose): Promise<string> {
    let result: { agent_key: string; signature: string };
    try {
      result = await invoke<{ agent_key: string; signature: string }>(
        BACKEND_COMMANDS.SIGN_RECONNECT_TIMESTAMP,
        { timestamp, purpose }
      );
    } catch (e) {
      throw new Error(`Signing failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (result.agent_key !== this._agentKey) {
      throw new Error(
        `Signing key mismatch: signed with ${result.agent_key}, expected ${this._agentKey}`
      );
    }
    return result.signature;
  }

  /** Checks for a ready session before any join, so an interrupted install recovers without
   * asking again. `null` means none for this scope: `403 agent_not_joined`, a `404` from a
   * service with reconnect turned off, or a `200` naming none. Any other error propagates. */
  async tryReconnect(
    joiningServiceUrl: string,
    agentKey: string,
    network?: string
  ): Promise<ProvisionResponse | null> {
    let reconnected: ReconnectResponse;
    try {
      reconnected = await joiningService.reconnect(
        joiningServiceUrl,
        agentKey,
        (ts, purpose) => this.signTimestamp(ts, purpose),
        ...maybeArg(network)
      );
    } catch (e) {
      if (e instanceof JoiningServiceError && (e.code === "agent_not_joined" || e.status === 404)) {
        return null;
      }
      // The service's own decision, shown in its own words.
      if (e instanceof JoiningServiceError && e.code === "agent_revoked") {
        throw e;
      }
      if (e instanceof JoiningServiceError && e.code === "invalid_signature") {
        console.error(
          "[NetworkManager] tryReconnect: joining-service rejected our reconnect signature (client signing defect, not a network condition):",
          e
        );
      } else {
        console.warn("[NetworkManager] tryReconnect: reconnect failed:", e);
      }
      const message = `Could not reconnect: ${e instanceof Error ? e.message : String(e)}`;
      // Typed, so a caller can still tell an outage worth retrying from a refusal.
      if (e instanceof JoiningServiceError)
        throw new JoiningServiceError(e.code, message, e.status, e.retryAfterMs);
      throw new Error(message);
    }
    if (!reconnected.session) return null;
    return joiningService.fetchProvision(joiningServiceUrl, reconnected.session);
  }

  /** `tryReconnect` for a `409 agent_already_joined`, where finding no session is a failure. */
  async recoverAlreadyJoined(
    joiningServiceUrl: string,
    agentKey: string,
    network?: string
  ): Promise<ProvisionResponse> {
    const provision = await this.tryReconnect(joiningServiceUrl, agentKey, network);
    if (!provision) {
      throw new Error(
        "This agent key is already registered on this joining service, but no ready session was found for this network."
      );
    }
    return provision;
  }

  private async _runJoiningFlow(url: string, happId?: string): Promise<ProvisionResponse> {
    await this.ensureAgentKey();

    const info = await joiningService.fetchInfo(url, ...maybeArg(happId));

    if (requiresInteractiveAuth(info)) {
      throw new Error("Interactive authentication required. Use the joining-view UI flow.");
    }

    const jstate = joiningService.state.get();
    if (jstate.phase === "collecting_claims") {
      let result;
      try {
        result = await joiningService.startJoin(
          url,
          this._agentKey,
          {},
          happId !== undefined ? { network: happId } : {}
        );
      } catch (e: unknown) {
        if (e instanceof JoiningServiceError && e.code === "agent_already_joined") {
          return await this.recoverAlreadyJoined(url, this._agentKey, happId);
        }
        throw e;
      }

      if (result.status === "ready") {
        // Covers both a first-time ready result and an idempotent re-join:
        // provision regenerates a fresh, valid membrane proof server-side.
        return joiningService.fetchProvision(url, result.session);
      }

      if (result.status === "pending") {
        if (joiningService.state.get().phase === "waiting_approval") {
          const pollResult = await joiningService.startPolling(url, result.session);
          if (pollResult.status === "ready") {
            return joiningService.fetchProvision(url, result.session);
          }
        }
      }

      throw new Error("Joining flow did not complete: approval required.");
    }

    throw new Error(`Unexpected joining phase: ${jstate.phase}`);
  }

  private _parseDnaProperties(rawProps: any): AllianceDnaProps {
    const result: AllianceDnaProps = {};

    let props = rawProps;
    if (props instanceof Uint8Array || Array.isArray(props)) {
      try {
        const bytes = props instanceof Uint8Array ? props : new Uint8Array(props);
        props = msgpackDecode(bytes);
      } catch (e) {
        console.warn("[NetworkManager] Failed to msgpack-decode properties:", e);
        props = null;
      }
    }

    if (props && typeof props === "object") {
      if (props.joining_server_signer) result.joining_server_signer = props.joining_server_signer;
      if (props.progenitor_pubkey) result.progenitor_pubkey = props.progenitor_pubkey;
      if (props.notary_agents) result.notary_agents = props.notary_agents;
    }
    return result;
  }

  /**
   * Look up an installed network by its original DNA hash. Used by the deep-link
   * service to resolve `<scheme>://<action>/<dnaHashB64>` URLs to an installed
   * app ID that `sessionManager.switchTo` can accept.
   *
   * The compare is byte-for-byte against `originalDnaHash`. If `networks` is
   * empty (e.g. the list hasn't been refreshed yet), the caller should invoke
   * `refreshNetworks()` first.
   */
  findByDnaHash(hash: Uint8Array): NetworkInfo | undefined {
    const networks = this.networks.get();
    for (const net of networks) {
      if (hashesEqual(net.originalDnaHash, hash)) return net;
    }
    return undefined;
  }
}

function hashesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export const networkManager = new NetworkManagerService();
