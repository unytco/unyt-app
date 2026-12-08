import type { AppLifecycle } from "./session-manager";

export type RenderView =
  | "connection-error-overlay"
  | "network-unreachable"
  | "account-gate"
  | "boot-restore"
  | "boot-backend-waiting"
  | "error-banner"
  | "loading-with-nav"
  | "loading-no-nav"
  | "home-dashboard"
  | "app-view"
  | "weave-view";

export interface RenderInputs {
  isTauri: boolean;
  isWeave: boolean;
  backendReady: boolean;
  sessionRestoreTriggered: boolean;
  showConnectionError: boolean;
  isConductorCrashed: boolean;
  /** The bounded install/boot await hit its timeout (backend status `NetworkUnreachable`):
   * show the retryable "couldn't reach the network" boot view. */
  networkUnreachable: boolean;
  accountStatus: boolean;
  lifecycle: AppLifecycle;
  mode: "home" | "app";
  hasNetworks: boolean;

  // Non-Tauri loading checks
  hasAppReady: boolean;
  hasClient: boolean;
  hasStore: boolean;
  isConnecting: boolean;
  bootStatusIsStarting: boolean;
  criticalDataReady: boolean;
  preloadTimedOut: boolean;
  /** True once the app has fully booted at least once this session. After that,
   * a transient socket drop must NOT tear the shell back down to the boot
   * screen — keep the (stale) dashboard and let the footer show reconnecting. */
  everReady: boolean;
}

/**
 * Pure render-view resolver for the root app-element.
 * Receives pre-resolved values (signals already read by the caller) and
 * returns a discriminator telling the template which branch to render.
 *
 * Because the caller reads ALL signals before calling this function,
 * SignalWatcher always subscribes to every relevant signal regardless
 * of which branch this function takes.
 */
export function resolveRenderView(inputs: RenderInputs): RenderView {
  const {
    isTauri,
    isWeave,
    backendReady,
    sessionRestoreTriggered,
    showConnectionError,
    isConductorCrashed,
    networkUnreachable,
    accountStatus,
    lifecycle,
    mode,
    hasNetworks,
    hasAppReady,
    hasClient,
    hasStore,
    isConnecting,
    bootStatusIsStarting,
    criticalDataReady,
    preloadTimedOut,
    everReady,
  } = inputs;

  // 1. Connection error overlay. A HARD conductor crash always takes over. But
  // a soft connection error (the bounded early-failure notice / circuit
  // breaker) must NOT tear down a live dashboard once the app has been ready —
  // that would defeat the keep-shell fix below; the footer shows the
  // reconnecting/disconnected state and the app recovers on reconnect or the
  // next user action. On FIRST boot (not everReady) the full overlay is right.
  if ((showConnectionError && !everReady) || isConductorCrashed) {
    return "connection-error-overlay";
  }

  // 1b. A bounded install/boot await hit its network-unreachable timeout during initial
  // onboarding (before the app has ever fully booted): show the retryable "couldn't reach
  // the network" boot view, taking over from whichever install-triggering surface (the
  // home-dashboard join dialog, the joining view) the user was on. Gated on `!everReady`
  // for the same keep-shell reason as rule 1: a user with a LIVE network session who is
  // merely adding another network must NOT be torn down to a full-screen boot error —
  // there the failing dialog surfaces the error inline while the shell/session stay put. A
  // hard conductor crash still wins (handled above).
  //
  // Tradeoff: `everReady` is a session latch set once a network has fully booted THIS
  // session, so a returning user who cold-boots straight to the app-less dashboard and adds
  // a network before entering an existing one still has everReady=false and falls to this
  // full-screen view. Accepted: no live session is lost and one Retry restores the
  // dashboard. Gating on `!hasNetworks` instead would trade that for a worse edge — a
  // disabled genesis-leftover from the timed-out install flips hasNetworks true and would
  // wrongly suppress the error on a genuine first-network onboarding retry.
  if (networkUnreachable && !everReady) {
    return "network-unreachable";
  }

  // 1c. Account gate
  if (accountStatus) {
    return "account-gate";
  }

  // 2. Tauri: session restore in progress
  if (isTauri && backendReady && !sessionRestoreTriggered) {
    return "boot-restore";
  }

  // 3. Tauri: backend not yet ready
  if (isTauri && !backendReady) {
    return "boot-backend-waiting";
  }

  // 4. Tauri: session restore failed
  if (isTauri && lifecycle === "error") {
    return "error-banner";
  }

  // 5. Loading / syncing phase
  let showLoading: boolean;
  if (isTauri) {
    showLoading =
      lifecycle === "switching" || lifecycle === "connecting" || lifecycle === "booting";
  } else {
    // First boot: a missing client / mid-connect is part of the loading phase.
    const bootLoading =
      !hasAppReady || !hasStore || bootStatusIsStarting || (!criticalDataReady && !preloadTimedOut);
    const transientDrop = !hasClient || isConnecting;
    // Once ready, a transient drop keeps the shell (footer shows reconnecting);
    // only a genuine boot-phase reason returns to the loading screen.
    showLoading = everReady ? bootLoading : bootLoading || transientDrop;
  }

  if (showLoading) {
    return hasNetworks ? "loading-with-nav" : "loading-no-nav";
  }

  // 6. Weave context takes priority over home dashboard
  if (isWeave) {
    return "weave-view";
  }

  // 7. Tauri home dashboard
  if (isTauri && !isWeave && mode === "home") {
    return "home-dashboard";
  }

  // 8. Normal app view
  return "app-view";
}
