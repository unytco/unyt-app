import { invoke } from "@tauri-apps/api/core";
import { encodeHashToBase64 } from "@holochain/client";
import { decode as msgpackDecode } from "@msgpack/msgpack";
import { INIT_MESSAGES, INIT_TIMING, isTauriContext } from "../../utils/conts";
import { isWeaveContext } from "@theweave/api";
import { RUNTIME_STATUS, BACKEND_COMMANDS } from "../../types/runtime";
import { agentSettingsDB } from "../db/agent-settings-db";
import { connectionService } from "./connection-service";
import { DNA_LOOKUP_WORST_CASE_MS, dnaService } from "./dna-service";
import { tauriBridgeService } from "./tauri-bridge-service";
import { syncStateService } from "./sync-state-service";

import { fireAndForget } from "../../utils/fire-and-forget";

/** The lookup reports its own failure only once its retry ladder is exhausted, so a
 * budget under that replaces the cause with a bare step timeout. `runStep`'s 60s
 * default left one second of margin. Derived rather than written down, so a change
 * to the ladder carries the budget with it; the headroom covers the connect each
 * attempt makes before its own timeout starts. */
export const DNA_STEP_TIMEOUT_MS = DNA_LOOKUP_WORST_CASE_MS + 30_000;

export class BootService {
  private get bootState() {
    return connectionService.unytStore?.boot;
  }

  /** Surface a fatal boot failure so the loading UI shows an error state.
   *
   * `runtime-boot-view` reads the boot store (`connectionService.unytStore.boot`)
   * when it exists and otherwise falls back to `tauriBridgeService.state`. The
   * boot store is created only AFTER a successful connect (and `teardown()`
   * nulls it before every (re)boot), so a PRE-connection failure has no boot
   * store to emit onto — emit to the tauri-bridge fallback in that case so the
   * loading screen doesn't hang with no error. Post-connection failures still
   * go to the boot store, which the view prefers. */
  private _emitBootError(message: string) {
    const errorStatus = { status: RUNTIME_STATUS.ERROR, data: message };
    const boot = this.bootState;
    if (boot) {
      boot.set({ ...boot.get(), isInitializing: false, isConnecting: false, status: errorStatus });
    } else {
      tauriBridgeService.state.set({ ...tauriBridgeService.state.get(), status: errorStatus });
    }
  }

  private isWizardOpen = false;
  private lastStatus: { message: string; step: number; totalSteps: number } | null = null;
  private _initPromise: Promise<void> | null = null;

  constructor() {}

  /**
   * Prepare the boot service for an app switch.
   * Clears the cached init promise and resets boot signal state so the
   * next initializeApp() actually runs a fresh cycle.
   */
  public resetForSwitch() {
    this._initPromise = null;
    syncStateService.reset();
    sessionStorage.removeItem("unyt-session-setup-complete");
    const boot = this.bootState;
    if (boot) {
      const state = boot.get();
      if (state.appReady || state.isInitializing) {
        boot.set({
          ...state,
          appReady: false,
          isInitializing: false,
          isConnecting: false,
        });
      }
    }
  }

  public setWizardOpen(isOpen: boolean) {
    this.isWizardOpen = isOpen;
    // Let the connection queue know: while the wizard is open its template reads bypass
    // the enforced boot trio (which onboarding can't complete), so the first step's
    // get_code_templates_lib isn't deadlocked.
    connectionService.setWizardActive(isOpen);
  }

  // Helper to update store and optionally backend
  private updateStatus(
    message: string,
    step: number = 4,
    totalSteps: number = 8,
    isConnecting: boolean = true,
    appReady: boolean = false
  ): Promise<void> {
    // Cache the status so it can be applied as soon as the store is ready
    this.lastStatus = { message, step, totalSteps };

    const boot = this.bootState;
    if (!boot) {
      console.info(
        `BootService: Store not ready, but status update cached: [${step}/${totalSteps}] ${message}`
      );
      return Promise.resolve();
    }

    const currentState = boot.get();
    const hasChanged =
      currentState.status.status !== RUNTIME_STATUS.SYNCING ||
      (currentState.status.status === RUNTIME_STATUS.SYNCING &&
        (currentState.status.data.message !== message || currentState.status.data.step !== step)) ||
      currentState.isConnecting !== isConnecting ||
      currentState.appReady !== appReady;

    // Only update store if message or state has changed to prevent redundant signals
    if (hasChanged) {
      boot.set({
        ...currentState,
        status: {
          status: RUNTIME_STATUS.SYNCING,
          data: { step: step, total_steps: totalSteps, message },
        },
        isConnecting,
        appReady,
      });
    }

    // Ensure each state is visible for a short time for readability, but only if it's a new state.
    // Skip this delay if the current app already completed sync in this run.
    const appId = connectionService.currentAppId || "default";
    const isFirstSyncForApp = sessionStorage.getItem(`unyt-sync-done:${appId}`) !== "true";
    if (hasChanged && isFirstSyncForApp) {
      return new Promise(resolve => setTimeout(resolve, 400));
    }
    return Promise.resolve();
  }

  /**
   * Runs a boot step with a timeout and minimum visibility delay.
   * This prevents "aggregation" of wait times.
   */
  private async runStep<T>(
    message: string,
    step: number,
    action_step: () => Promise<T>,
    timeout: number = 60000 // Increased default to 60s
  ): Promise<T> {
    const visibilityDelay = this.updateStatus(message, step, 8);

    const workPromises: Promise<any>[] = [action_step()];

    if (timeout !== Infinity) {
      workPromises.push(
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`Step timeout: ${message}`)), timeout)
        )
      );
    }

    const workWithTimeout = Promise.race(workPromises);

    // Wait for both the work to finish (with timeout) AND the visibility delay to expire.
    const [result] = await Promise.all([workWithTimeout, visibilityDelay]);
    return result;
  }

  public initializeApp(port?: number): Promise<void> {
    if (this._initPromise) return this._initPromise;
    this._initPromise = this._doInitializeApp(port).finally(() => {
      this._initPromise = null;
    });
    return this._initPromise;
  }

  /**
   * Record whether a global definition is in this agent's OWN store, from a
   * network-free `Local` read (connectionService.checkLocalGlobalDefinition).
   *
   * The setup wizard's decision hangs on this rather than on the network read,
   * because only this one is unambiguous for the agent it concerns: the progenitor
   * authored the definition, and an agent's own authored entries are always in its
   * own store — so `false` here means "I have not created it", never "it hasn't
   * reached me yet". Re-run after the wizard writes one, so the fact doesn't go
   * stale for the rest of the session.
   */
  public async refreshLocalGlobalDefinition(): Promise<void> {
    const boot = this.bootState;
    if (!boot) return;
    let local: Awaited<ReturnType<typeof connectionService.checkLocalGlobalDefinition>>;
    try {
      local = await connectionService.checkLocalGlobalDefinition();
    } catch (e) {
      // This read only decides whether to offer the setup wizard — it must never be able
      // to fail a boot. An unreachable read leaves the fact unknown, and unknown keeps the
      // wizard shut.
      console.debug("BootService: local global-definition read unavailable:", e);
      local = undefined;
    }
    // `undefined` (the read couldn't answer) stays `undefined` — never `false`.
    // A definition the read failed to reach is not a definition you haven't made.
    boot.set({
      ...boot.get(),
      hasLocalGlobalDefinition: local === undefined ? undefined : local !== null,
    });
  }

  /**
   * Detect whether this agent is the network's progenitor and record it on the
   * boot store. Runs during the initial boot, and must be re-run when a network
   * is created in-session: a fresh agent has no `alliance` cell at first boot, so
   * `is_authorized_progenitor` can't resolve until the new cell exists — without
   * a re-run the progenitor stays unflagged and the global-init wizard never
   * auto-opens, stranding them on the loading screen.
   */
  public async detectProgenitorStatus(): Promise<void> {
    const boot = this.bootState;
    if (!boot) return;

    // Check Weave context first — in Moss, use the Weave API for progenitor detection.
    if (isWeaveContext()) {
      // In Weave/Moss context, use the Weave API to detect tool installer (progenitor)
      try {
        console.debug("BootService: Checking progenitor status via Weave API...");
        const weaveClient = connectionService.weaveClient;
        if (weaveClient?.renderInfo.type === "applet-view") {
          const installer = await weaveClient.toolInstaller(weaveClient.renderInfo.appletHash);
          if (installer && connectionService.client?.myPubKey) {
            const installerBase64 = encodeHashToBase64(installer);
            const myPubKeyBase64 = connectionService.myPubKeyB64 ?? "";
            const isProgenitor = installerBase64 === myPubKeyBase64;
            console.debug("BootService: Weave tool installer progenitor:", isProgenitor);
            boot.set({ ...boot.get(), isProgenitor });
          }
        }
      } catch (e) {
        console.error("BootService: Failed to check progenitor status via Weave API:", e);
      }
    } else if (isTauriContext()) {
      // Standalone Tauri app (not Weave/Moss). Pass the connected network's
      // app_id so an in-session network (dynamic `{prefix}-{slug}-{version}` id)
      // resolves; an empty id falls back to the command's static default-network
      // id. The appInfo-derived fallback below still covers any throw.
      try {
        console.debug("BootService: Checking if authorized progenitor...");
        // In direct mode `connectionService.currentAppId` isn't populated, so fall
        // back to the app-bound window's injected id; an empty id makes the backend
        // use its static default-network id.
        const appId =
          connectionService.currentAppId ||
          (window as any).__HC_TAURI_HOLOCHAIN__?.INSTALLED_APP_ID ||
          undefined;
        const isProgenitor = await invoke<boolean>(BACKEND_COMMANDS.IS_AUTHORIZED_PROGENITOR, {
          appId,
        });
        boot.set({ ...boot.get(), isProgenitor });
      } catch (e) {
        console.error("BootService: Failed to check progenitor status:", e);
      }
    } else {
      try {
        console.debug("BootService: Checking progenitor status from DNA info...");
        const appInfo = await connectionService.client?.appInfo();
        if (appInfo) {
          const myPubKey = encodeHashToBase64(appInfo.agent_pub_key);
          const cellInfoList = appInfo.cell_info["alliance"];

          if (cellInfoList && cellInfoList.length > 0) {
            const cellAny = cellInfoList[0] as any;
            // Handle both CellInfo serializations: { provisioned: cell } and the
            // tagged { type: "provisioned", value: cell } that @holochain/client emits.
            const provisioned = cellAny?.provisioned ?? cellAny?.value ?? null;
            const rawProps: any = provisioned?.dna_modifiers?.properties ?? null;

            let properties: any = rawProps;
            if (rawProps instanceof Uint8Array) {
              try {
                properties = msgpackDecode(rawProps);
              } catch {
                properties = null;
              }
            }

            const progenitorPubKey = properties?.progenitor_pubkey;
            if (progenitorPubKey) {
              const isProgenitor =
                typeof progenitorPubKey === "string"
                  ? myPubKey === progenitorPubKey
                  : myPubKey === encodeHashToBase64(progenitorPubKey);
              console.debug("BootService: Progenitor detected from properties:", isProgenitor);
              boot.set({ ...boot.get(), isProgenitor });
            } else {
              console.debug("BootService: No progenitor_pubkey found in DNA properties.");
            }
          }
        }
      } catch (e) {
        console.error("BootService: Failed to check progenitor status in non-Tauri context:", e);
      }
    }

    // Fallback that only fires if the resolution above left the flag unset
    // (`isProgenitor === undefined`) — e.g. the Tauri command threw, or the
    // browser path found no alliance cell yet. The command itself now resolves
    // in-session networks (it takes the connected app_id and msgpack-decodes the
    // properties), so this is belt-and-suspenders, not the primary path. Derive
    // the flag from the *connected* app's alliance-cell properties, defaulting to
    // progenitor=true when no progenitor_pubkey is designated (matching the
    // backend command's semantics). A joiner of a no-designated-progenitor network
    // also matches that default, but the global-init wizard only auto-opens when no
    // GlobalDefinition exists yet (app-element.ts), so an established network's
    // joiner is unaffected.
    //
    // Skip in Weave/Moss: there the tool-installer check above is authoritative, and
    // defaulting true could wrongly override "I am not the installer". Only the
    // standalone Tauri / browser paths need this fallback.
    if (!isWeaveContext() && boot.get().isProgenitor === undefined) {
      try {
        const appInfo = await connectionService.client?.appInfo();
        const cellAny = (appInfo?.cell_info?.["alliance"]?.[0] ?? null) as any;
        // Handle both holochain-client CellInfo serializations: { provisioned: cell }
        // and the tagged { type: "provisioned", value: cell }.
        const provisioned = cellAny?.provisioned ?? cellAny?.value ?? null;
        if (appInfo && provisioned) {
          const myPubKey = encodeHashToBase64(appInfo.agent_pub_key);
          const rawProps: any = provisioned.dna_modifiers?.properties;
          let properties: any = rawProps;
          if (rawProps instanceof Uint8Array) {
            try {
              properties = msgpackDecode(rawProps);
            } catch {
              properties = null;
            }
          }
          const progenitorPubKey = properties?.progenitor_pubkey;
          const isProgenitor = progenitorPubKey
            ? typeof progenitorPubKey === "string"
              ? myPubKey === progenitorPubKey
              : myPubKey === encodeHashToBase64(progenitorPubKey)
            : true;
          console.debug("BootService: Progenitor resolved from connected app info:", isProgenitor);
          boot.set({ ...boot.get(), isProgenitor });
        }
      } catch (e) {
        console.error("BootService: Progenitor app-info fallback failed:", e);
      }
    }
  }

  /** The shared fast-path "ready" sequence (both the Tauri and web fast paths).
   * Set the boot store to READY, background-load DNA info, then preload critical
   * data — which must run AFTER appReady=true because globalUnits.fetchCollection
   * bails out while appReady is false. */
  private async _fastTrackReady(
    boot: NonNullable<BootService["bootState"]>,
    state: ReturnType<NonNullable<BootService["bootState"]>["get"]>
  ): Promise<void> {
    boot.set({
      ...state,
      appReady: true,
      isInitializing: false,
      isConnecting: false,
      status: { status: RUNTIME_STATUS.READY },
    });
    // The fast path skips the sync ladder, but the background poll must still run —
    // it drives the live sync indicator and the disconnected-reconnect. Idempotent.
    syncStateService.startPolling();
    fireAndForget(dnaService.getDnaInfo(), "BootService DNA info background load");
    await connectionService.unytStore?.preloadCriticalData();
  }

  private async _doInitializeApp(port?: number) {
    console.info("BootService: Starting initializeApp, port:", port);

    // Phase 1: Connect to Holochain
    // Direct mode: the persistent window is bound to an app (non-empty injected
    // INSTALLED_APP_ID), so @holochain/client connects over Tauri IPC, no port.
    const directMode = !!(window as any).__HC_TAURI_HOLOCHAIN__?.INSTALLED_APP_ID;
    if (isTauriContext() && !port && !directMode) {
      const message = "Cannot initialize without a valid backend port in Tauri context.";
      this._emitBootError(message);
      throw new Error(message);
    }

    const appPort = port || (import.meta as any).env.VITE_APP_PORT;
    const url = appPort ? `ws://127.0.0.1:${appPort}` : undefined;

    console.info(`BootService Phase 1: Connecting to Holochain at ${url || "default URL"}...`);

    try {
      await connectionService.connectWithStatus(url, status => {
        console.debug("BootService Connection Status update:", status);
        // updateStatus will handle redundant signals
        this.updateStatus((status || INIT_MESSAGES.CONNECTING) as string, 3, 8);
      });
      console.info("BootService: Connected successfully");
    } catch (e: any) {
      console.error("BootService: Failed to connect to Holochain:", e);
      this._emitBootError(e?.message || "Failed to connect to Holochain");
      throw e;
    }

    const boot = this.bootState;
    if (!boot) {
      const message = "Store not initialized after successful connection.";
      // Surfaces via the tauri-bridge fallback (the boot store is the very thing
      // missing here).
      this._emitBootError(message);
      throw new Error(message);
    }

    // Apply any cached status update now that the store is ready
    if (this.lastStatus) {
      const { message, step, totalSteps } = this.lastStatus;
      this.updateStatus(message, step, totalSteps);
    }

    let state = boot.get();
    if (state.isInitializing) {
      console.debug("BootService: Currently initializing, skipping...");
      return;
    }
    const store = connectionService.unytStore;
    if (state.appReady && store?.criticalDataPreloaded.get()) {
      console.debug("BootService: App already ready with critical data preloaded, skipping...");
      return;
    }
    if (state.appReady && store && !store.criticalDataPreloaded.get()) {
      console.debug(
        "BootService: App ready but critical data not preloaded, running preload only..."
      );
      await store.preloadCriticalData();
      return;
    }

    // Each boot owns a fresh poll for the app it enters: reset so a switch or
    // restore doesn't inherit the previous app's sync status. reset() also STOPS the
    // poll, so every boot exit path below (fast-path, skip-polling, full ladder, catch)
    // must re-arm it with startPolling(). Don't "fix" that by making reset() skip the
    // stop: the same reset() runs on leave-to-dashboard (resetForSwitch), where the poll
    // MUST stop or it orphans on the app-less dashboard (the leave-network regression).
    syncStateService.reset();

    // Same per-app lifecycle: the entered network answers "is the definition in my
    // own store" for itself. Carrying the previous network's answer would let the
    // setup wizard decide about one network from another network's read.
    boot.set({ ...boot.get(), hasLocalGlobalDefinition: undefined });
    // Re-take the snapshot: every `boot.set({ ...state, … })` below spreads THIS value,
    // so a snapshot taken before the reset would quietly restore what was just cleared.
    state = boot.get();

    const currentAppId = connectionService.currentAppId || "default";
    const alreadySyncedThisRun =
      sessionStorage.getItem(`unyt-sync-done:${currentAppId}`) === "true";

    // Fast Path: If this app already completed sync in this run (i.e. page
    // reload or returning to an already-visited app) and the backend is
    // READY/SYNCING, skip the full boot sequence.
    // We wait up to 1 second for the runtime status to arrive from the backend.
    if (alreadySyncedThisRun) {
      let waitCount = 0;
      while (
        tauriBridgeService.state.get()?.status?.status === RUNTIME_STATUS.STARTING &&
        waitCount < 10
      ) {
        await new Promise(resolve => setTimeout(resolve, 100));
        waitCount++;
      }
    }

    const tauriBridgeState = tauriBridgeService.state.get();
    // Both SYNCING and READY mean the conductor is operational enough to skip
    // the full boot sequence. STARTING is excluded because the conductor may
    // not have loaded cells yet.
    // Fast path — skip the full sync ladder when this app already synced this
    // run (page reload / return to an already-visited app) and the conductor is
    // operational. Two triggers, one ready sequence (`_fastTrackReady`):
    //   • Tauri: the bridge status reports READY/SYNCING.
    //   • Web/standalone (bug 3 — "a refresh redoes the whole boot"): the bridge
    //     status never advances outside the desktop shell, so a live client
    //     (connected in Phase 1 above) is the equivalent signal.
    const tauriFastPath =
      alreadySyncedThisRun &&
      !!tauriBridgeState &&
      (tauriBridgeState.status?.status === RUNTIME_STATUS.READY ||
        tauriBridgeState.status?.status === RUNTIME_STATUS.SYNCING);
    const webFastPath = alreadySyncedThisRun && !isTauriContext() && !!connectionService.client;
    if (tauriFastPath || webFastPath) {
      console.debug(
        `BootService: fast-tracking (${tauriFastPath ? "Tauri READY/SYNCING" : "web live client"}).`
      );
      await this._fastTrackReady(boot, state);
      return;
    }

    boot.set({ ...state, isInitializing: true });

    try {
      await this.detectProgenitorStatus();
      await this.refreshLocalGlobalDefinition();

      // Ensure AgentSettings is initialized
      const settings = await agentSettingsDB.getSettings();
      console.info("Loaded agent settings:", settings);

      // Phase 1: Identity & Environment
      console.info("BootService: Loading environment and identity info...");

      // Step 4: Check connection and agent info
      await this.runStep(
        INIT_MESSAGES.GETTING_AGENT_INFO as string,
        4,
        async () => {
          let isConnected = false;
          let attempts = 0;
          const maxAttempts = 10; // More persistent retries for slow conductors

          while (!isConnected && attempts < maxAttempts) {
            attempts++;
            try {
              console.debug(`BootService: Attempt ${attempts} to verify connection...`);
              isConnected = await connectionService.checkConnection();
              if (isConnected) break;
            } catch (e) {
              console.warn(`BootService: Connection attempt ${attempts} failed:`, e);
            }

            if (attempts < maxAttempts) {
              await new Promise(resolve => setTimeout(resolve, 3000));
            }
          }

          if (!isConnected) {
            // Instead of throwing a fatal error, we log a warning and let the next polling loop try again
            console.error(
              "BootService: Initial connection check failed. System will continue background polling."
            );
          }
          return isConnected;
        },
        Infinity
      ); // Disable hard timeout for identity check

      // Step 5: Get DNA info
      await this.runStep(
        INIT_MESSAGES.GETTING_DNA as string,
        5,
        () => dnaService.getDnaInfo(),
        DNA_STEP_TIMEOUT_MS
      );

      // Phase 2 & 3: Check app status (global definition and sync)
      // Only skip polling if this specific app already completed sync in this
      // run AND the backend reports READY. On a fresh boot (or first visit to
      // this app), alreadySyncedThisRun is false so we always poll.
      const tauriBridgeStateFinal = tauriBridgeService.state.get();
      const backendStatus = tauriBridgeStateFinal?.status?.status;
      const skipPolling = alreadySyncedThisRun && backendStatus === RUNTIME_STATUS.READY;

      if (skipPolling) {
        console.debug(
          `BootService: Skipping the sync-ladder wait (app=${currentAppId}, backendStatus=${backendStatus})`
        );
        // Skip the ladder wait, but still arm the background poll (idempotent).
        syncStateService.startPolling();
        await this.completeBoot();
      } else {
        console.debug("BootService Phase 2 & 3: Starting app status polling loop...");
        await this.checkAppStatusUntilReady();
      }

      console.info("BootService: Initialization complete");
      boot.set({
        ...boot.get(),
        isInitializing: false,
        isConnecting: false,
        appReady: true,
      });
    } catch (error: any) {
      console.error("Critical error during app initialization:", error);
      const boot = this.bootState;
      if (boot) {
        boot.set({
          ...boot.get(),
          isInitializing: false,
          isConnecting: false,
          status: {
            status: RUNTIME_STATUS.ERROR,
            data: error?.message || String(error),
          },
        });
      }
      // The boot-start reset() stopped the poll; re-arm it so a failed boot doesn't
      // leave the reconnect loop dead (it ran across boots before that reset).
      // Recovers the connection layer only — the error view itself needs a reload.
      syncStateService.startPolling();
      // A resolve is indistinguishable from a clean boot, and the Tauri shell renders
      // the whole app off the `ready` lifecycle that follows one.
      throw error;
    }
  }

  /**
   * Delegates sync polling to SyncStateService and waits for it to reach
   * "synced". Updates the boot UI status as the sync phase progresses.
   *
   * This loop runs indefinitely until sync succeeds. It never throws or
   * gives up — the app is a long-running desktop process and must be
   * resilient to hours-long waits, network interruptions, and slow P2P gossip.
   */
  private async checkAppStatusUntilReady(): Promise<void> {
    syncStateService.startPolling();

    await this.updateStatus(INIT_MESSAGES.GETTING_GLOBAL_DEF as string, 6, 8);

    const startTime = Date.now();
    let lastPhase = syncStateService.state.get().phase;
    let lastLogTime = 0;

    while (true) {
      // Pause polling while wizard is open
      if (this.isWizardOpen) {
        await new Promise(resolve => setTimeout(resolve, INIT_TIMING.WIZARD_PAUSE_INTERVAL));
        continue;
      }

      const syncState = syncStateService.state.get();
      const elapsed = Date.now() - startTime;

      if (syncState.phase !== lastPhase) {
        lastPhase = syncState.phase;
        console.debug("BootService: Sync phase changed to:", syncState.phase, syncState.detail);
      }

      if (syncState.phase === "synced") {
        await this.updateStatus(INIT_MESSAGES.SYNCING_NETWORK_DATA as string, 7, 8);
        await this.completeBoot();
        return;
      }

      if (syncState.phase === "syncing" && syncState.globalDefinition) {
        await this.updateStatus(INIT_MESSAGES.SYNCING_NETWORK_DATA as string, 7, 8);
      } else if (syncState.phase === "connected") {
        // A network created in-session has no progenitor flag yet: the initial
        // boot ran before any alliance cell existed, so is_authorized_progenitor
        // couldn't resolve. We've now reached the cell (the sync loop is reading
        // its global definition), so resolve it here — otherwise the progenitor's
        // global-init wizard never auto-opens and they hang on this screen.
        // Guarded + in the poll loop, so it self-heals on a later cycle if the
        // first check raced the cell becoming ready.
        if (this.bootState && this.bootState.get().isProgenitor === undefined) {
          await this.detectProgenitorStatus();
        }
        // Same race, same self-heal: the boot's local definition read also ran
        // before the cell existed, so it couldn't answer. The wizard stays shut
        // until it does — an unanswered read never opens it.
        if (this.bootState && this.bootState.get().hasLocalGlobalDefinition === undefined) {
          await this.refreshLocalGlobalDefinition();
        }
        await this.updateStatus(INIT_MESSAGES.WAITING_FOR_PROGENITOR as string, 6, 8);
      }

      // Periodic diagnostic log every 5 minutes so we can see the app is still alive
      if (elapsed - lastLogTime >= 5 * 60 * 1000) {
        lastLogTime = elapsed;
        console.info(
          `BootService: Still waiting for sync (elapsed: ${Math.round(elapsed / 60_000)}m, phase: ${syncState.phase}, detail: ${syncState.detail ?? "none"})`
        );
      }

      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }

  private async completeBoot() {
    const appId = connectionService.currentAppId || "default";
    const isFirstSyncForApp = sessionStorage.getItem(`unyt-sync-done:${appId}`) !== "true";

    // Show Welcome message in the UI if this app hasn't synced yet in this run
    if (isFirstSyncForApp) {
      console.debug("BootService: Completing initial boot with welcome message.");
      await this.updateStatus(INIT_MESSAGES.WELCOME as string, 8, 8, true, true);
      await new Promise(resolve => setTimeout(resolve, INIT_TIMING.WELCOME_DELAY));
    } else {
      console.debug("BootService: Completing refresh boot, skipping welcome message.");
    }

    // Mark this app as synced for this run (sessionStorage clears on restart)
    sessionStorage.setItem(`unyt-sync-done:${appId}`, "true");
    sessionStorage.setItem("unyt-session-setup-complete", "true");

    const boot = this.bootState;
    if (boot) {
      const state = boot.get();
      boot.set({
        ...state,
        appReady: true,
        isInitializing: false,
        isConnecting: false,
      });
    }

    // Preload critical data before unblocking the UI.
    // IMPORTANT: This call must run after appReady=true bc globalUnits.fetchCollection bails out if appReady is false.
    await connectionService.unytStore?.preloadCriticalData();
  }
}

export const bootService = new BootService();
