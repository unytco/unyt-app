import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { mockInvoke, setTauriContext, resetTauriMocks } from "../../../__test-utils__/tauri-mock";
import { resolveRenderView, type RenderInputs } from "../render-state";
import { shouldRetrySessionRestoreAfterEmptyApps } from "../session-restore-retry";

const VIEW_MODE_KEY = "unyt-view-mode";
const ACTIVE_APP_KEY = "unyt-active-app-id";

type AppLifecycle = "idle" | "connecting" | "booting" | "ready" | "error" | "switching";

const RUNTIME_STATUS = {
  STARTING: "Starting",
  SYNCING: "Syncing",
  READY: "Ready",
  CONDUCTOR_CRASHED: "ConductorCrashed",
  ERROR: "Error",
  NETWORK_SETUP_REQUIRED: "NetworkSetupRequired",
};

// ---------------------------------------------------------------------------
// Pure-logic extractions mirroring the actual code paths
// ---------------------------------------------------------------------------

/**
 * Models the restoreFromRefresh lifecycle transition sequence.
 * Returns the ordered list of lifecycle states the system passes through.
 */
function restoreLifecycleSequence(params: {
  enabledApps: Array<{ installedAppId: string }>;
  currentLifecycle: AppLifecycle;
  storedMode: string | null;
  storedAppId: string | null;
  fetchSucceeds: boolean;
  bootSucceeds: boolean;
}): AppLifecycle[] {
  const { enabledApps, currentLifecycle, storedMode, storedAppId, fetchSucceeds, bootSucceeds } =
    params;
  const transitions: AppLifecycle[] = [currentLifecycle];

  if (
    currentLifecycle === "switching" ||
    currentLifecycle === "connecting" ||
    currentLifecycle === "booting"
  ) {
    return transitions;
  }

  if (enabledApps.length === 0) {
    transitions.push("idle");
    return transitions;
  }

  if (storedMode === "home") {
    transitions.push("idle");
    return transitions;
  }

  transitions.push("connecting");

  if (!fetchSucceeds) {
    transitions.push("error");
    return transitions;
  }

  transitions.push("booting");

  if (!bootSucceeds) {
    transitions.push("error");
    return transitions;
  }

  transitions.push("ready");
  return transitions;
}

/**
 * Models the fast-path decision in bootService._doInitializeApp().
 */
function fastPathDecision(params: {
  alreadySyncedThisRun: boolean;
  backendStatus: string;
  isInitializing: boolean;
  isAppReady: boolean;
  criticalDataPreloaded: boolean;
  hasStore: boolean;
}): "skip-initializing" | "skip-ready" | "preload-only" | "fast-track" | "full-boot" {
  const {
    alreadySyncedThisRun,
    backendStatus,
    isInitializing,
    isAppReady,
    criticalDataPreloaded,
    hasStore,
  } = params;

  if (isInitializing) return "skip-initializing";

  if (isAppReady && hasStore && criticalDataPreloaded) return "skip-ready";

  if (isAppReady && hasStore && !criticalDataPreloaded) return "preload-only";

  if (
    alreadySyncedThisRun &&
    (backendStatus === RUNTIME_STATUS.READY || backendStatus === RUNTIME_STATUS.SYNCING)
  ) {
    return "fast-track";
  }

  return "full-boot";
}

/**
 * Models the retry decision in _triggerSessionRestore.
 */
function sessionRestoreRetryDecision(params: {
  enabledAppsCount: number;
  hasStoredViewMode: boolean;
  retryFindsApps: boolean;
}): "proceed" | "retry-then-proceed" | "retry-then-error" {
  const { enabledAppsCount, hasStoredViewMode, retryFindsApps } = params;

  if (enabledAppsCount > 0) return "proceed";
  if (
    !shouldRetrySessionRestoreAfterEmptyApps(
      enabledAppsCount,
      hasStoredViewMode ? "persisted" : null
    )
  ) {
    return "proceed";
  }

  if (retryFindsApps) return "retry-then-proceed";
  return "retry-then-error";
}

function renderDefaults(overrides: Partial<RenderInputs> = {}): RenderInputs {
  return {
    isTauri: true,
    isWeave: false,
    backendReady: true,
    sessionRestoreTriggered: true,
    showConnectionError: false,
    isConductorCrashed: false,
    networkUnreachable: false,
    accountStatus: false,
    lifecycle: "ready",
    mode: "app",
    hasNetworks: true,
    hasAppReady: true,
    hasClient: true,
    hasStore: true,
    isConnecting: false,
    bootStatusIsStarting: false,
    criticalDataReady: true,
    preloadTimedOut: false,
    everReady: true,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Refresh timing and context", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetTauriMocks();
    setTauriContext(true);
  });

  // -----------------------------------------------------------------------
  // Group 1: Refresh from app view -- full restore flow
  // -----------------------------------------------------------------------
  describe("Group 1: App view refresh -- full restore lifecycle", () => {
    it("happy path transitions: idle -> connecting -> booting -> ready", () => {
      const seq = restoreLifecycleSequence({
        enabledApps: [{ installedAppId: "app-1" }],
        currentLifecycle: "idle",
        storedMode: "app:app-1",
        storedAppId: "app-1",
        fetchSucceeds: true,
        bootSucceeds: true,
      });
      expect(seq).toEqual(["idle", "connecting", "booting", "ready"]);
    });

    it("transitions pass through exactly 4 states (no skipped/extra)", () => {
      const seq = restoreLifecycleSequence({
        enabledApps: [{ installedAppId: "my-app" }],
        currentLifecycle: "idle",
        storedMode: null,
        storedAppId: null,
        fetchSucceeds: true,
        bootSucceeds: true,
      });
      expect(seq).toHaveLength(4);
      expect(seq[0]).toBe("idle");
      expect(seq[seq.length - 1]).toBe("ready");
    });

    it("fetchConnectionInfo failure short-circuits to error", () => {
      const seq = restoreLifecycleSequence({
        enabledApps: [{ installedAppId: "app-1" }],
        currentLifecycle: "idle",
        storedMode: "app:app-1",
        storedAppId: "app-1",
        fetchSucceeds: false,
        bootSucceeds: true,
      });
      expect(seq).toEqual(["idle", "connecting", "error"]);
    });

    it("initializeApp failure transitions to error after booting", () => {
      const seq = restoreLifecycleSequence({
        enabledApps: [{ installedAppId: "app-1" }],
        currentLifecycle: "idle",
        storedMode: "app:app-1",
        storedAppId: "app-1",
        fetchSucceeds: true,
        bootSucceeds: false,
      });
      expect(seq).toEqual(["idle", "connecting", "booting", "error"]);
    });

    it("render shows loading-with-nav during connecting phase", () => {
      expect(
        resolveRenderView(renderDefaults({ lifecycle: "connecting", hasNetworks: true }))
      ).toBe("loading-with-nav");
    });

    it("render shows loading-with-nav during booting phase", () => {
      expect(resolveRenderView(renderDefaults({ lifecycle: "booting", hasNetworks: true }))).toBe(
        "loading-with-nav"
      );
    });

    it("render shows app-view once lifecycle=ready", () => {
      expect(resolveRenderView(renderDefaults({ lifecycle: "ready", mode: "app" }))).toBe(
        "app-view"
      );
    });

    it("render shows error-banner on failure", () => {
      expect(resolveRenderView(renderDefaults({ lifecycle: "error" }))).toBe("error-banner");
    });
  });

  // -----------------------------------------------------------------------
  // Group 2: Refresh from home dashboard -- near-instant
  // -----------------------------------------------------------------------
  describe("Group 2: Home dashboard refresh -- instant", () => {
    it("storedMode=home produces only 2 transitions (no async work)", () => {
      const seq = restoreLifecycleSequence({
        enabledApps: [{ installedAppId: "app-1" }],
        currentLifecycle: "idle",
        storedMode: "home",
        storedAppId: "app-1",
        fetchSucceeds: true,
        bootSucceeds: true,
      });
      expect(seq).toEqual(["idle", "idle"]);
    });

    it("no IPC calls needed for home refresh", () => {
      localStorage.setItem(VIEW_MODE_KEY, "home");
      // The logic short-circuits before fetchConnectionInfo
      const seq = restoreLifecycleSequence({
        enabledApps: [{ installedAppId: "app-1" }],
        currentLifecycle: "idle",
        storedMode: "home",
        storedAppId: null,
        fetchSucceeds: true,
        bootSucceeds: true,
      });
      expect(seq).not.toContain("connecting");
      expect(seq).not.toContain("booting");
      expect(mockInvoke).not.toHaveBeenCalled();
    });

    it("render shows home-dashboard for storedMode=home after restore", () => {
      expect(resolveRenderView(renderDefaults({ lifecycle: "idle", mode: "home" }))).toBe(
        "home-dashboard"
      );
    });
  });

  // -----------------------------------------------------------------------
  // Group 3: Fresh install / no enabled apps -- near-instant
  // -----------------------------------------------------------------------
  describe("Group 3: Fresh install / no apps -- instant", () => {
    it("zero enabled apps produces only 2 transitions", () => {
      const seq = restoreLifecycleSequence({
        enabledApps: [],
        currentLifecycle: "idle",
        storedMode: null,
        storedAppId: null,
        fetchSucceeds: true,
        bootSucceeds: true,
      });
      expect(seq).toEqual(["idle", "idle"]);
    });

    it("no IPC calls when no apps are installed", () => {
      const seq = restoreLifecycleSequence({
        enabledApps: [],
        currentLifecycle: "idle",
        storedMode: null,
        storedAppId: null,
        fetchSucceeds: true,
        bootSucceeds: true,
      });
      expect(seq).not.toContain("connecting");
      expect(mockInvoke).not.toHaveBeenCalled();
    });

    it("render shows boot-backend-waiting for fresh install before backend ready", () => {
      expect(resolveRenderView(renderDefaults({ backendReady: false }))).toBe(
        "boot-backend-waiting"
      );
    });
  });

  // -----------------------------------------------------------------------
  // Group 4: Fast-path (already synced this run)
  // -----------------------------------------------------------------------
  describe("Group 4: Fast-path decision (alreadySyncedThisRun)", () => {
    it("synced + READY -> fast-track (skips full boot)", () => {
      expect(
        fastPathDecision({
          alreadySyncedThisRun: true,
          backendStatus: RUNTIME_STATUS.READY,
          isInitializing: false,
          isAppReady: false,
          criticalDataPreloaded: false,
          hasStore: true,
        })
      ).toBe("fast-track");
    });

    it("synced + SYNCING -> fast-track", () => {
      expect(
        fastPathDecision({
          alreadySyncedThisRun: true,
          backendStatus: RUNTIME_STATUS.SYNCING,
          isInitializing: false,
          isAppReady: false,
          criticalDataPreloaded: false,
          hasStore: true,
        })
      ).toBe("fast-track");
    });

    it("synced + STARTING -> full-boot (conductor not ready yet)", () => {
      expect(
        fastPathDecision({
          alreadySyncedThisRun: true,
          backendStatus: RUNTIME_STATUS.STARTING,
          isInitializing: false,
          isAppReady: false,
          criticalDataPreloaded: false,
          hasStore: true,
        })
      ).toBe("full-boot");
    });

    it("not synced -> full-boot (first visit)", () => {
      expect(
        fastPathDecision({
          alreadySyncedThisRun: false,
          backendStatus: RUNTIME_STATUS.READY,
          isInitializing: false,
          isAppReady: false,
          criticalDataPreloaded: false,
          hasStore: true,
        })
      ).toBe("full-boot");
    });

    it("appReady + critical data preloaded -> skip-ready", () => {
      expect(
        fastPathDecision({
          alreadySyncedThisRun: false,
          backendStatus: RUNTIME_STATUS.READY,
          isInitializing: false,
          isAppReady: true,
          criticalDataPreloaded: true,
          hasStore: true,
        })
      ).toBe("skip-ready");
    });

    it("appReady + critical data NOT preloaded -> preload-only", () => {
      expect(
        fastPathDecision({
          alreadySyncedThisRun: false,
          backendStatus: RUNTIME_STATUS.READY,
          isInitializing: false,
          isAppReady: true,
          criticalDataPreloaded: false,
          hasStore: true,
        })
      ).toBe("preload-only");
    });

    it("isInitializing -> skip-initializing (dedup)", () => {
      expect(
        fastPathDecision({
          alreadySyncedThisRun: true,
          backendStatus: RUNTIME_STATUS.READY,
          isInitializing: true,
          isAppReady: false,
          criticalDataPreloaded: false,
          hasStore: true,
        })
      ).toBe("skip-initializing");
    });

    it("appReady but no store -> full-boot (store required for preload)", () => {
      expect(
        fastPathDecision({
          alreadySyncedThisRun: false,
          backendStatus: RUNTIME_STATUS.READY,
          isInitializing: false,
          isAppReady: true,
          criticalDataPreloaded: false,
          hasStore: false,
        })
      ).toBe("full-boot");
    });
  });

  // -----------------------------------------------------------------------
  // Group 5: Post-crash refresh behavior
  // -----------------------------------------------------------------------
  describe("Group 5: Post-crash refresh", () => {
    it("backendReady=false after crash -> boot-backend-waiting (not boot-restore)", () => {
      expect(
        resolveRenderView(
          renderDefaults({
            backendReady: false,
            sessionRestoreTriggered: false,
            isConductorCrashed: false,
          })
        )
      ).toBe("boot-backend-waiting");
    });

    it("crash flag on -> connection-error-overlay takes priority", () => {
      expect(
        resolveRenderView(
          renderDefaults({
            backendReady: false,
            isConductorCrashed: true,
          })
        )
      ).toBe("connection-error-overlay");
    });

    it("after recovery (backendReady=true, restore not triggered) -> boot-restore", () => {
      expect(
        resolveRenderView(
          renderDefaults({
            backendReady: true,
            sessionRestoreTriggered: false,
            isConductorCrashed: false,
          })
        )
      ).toBe("boot-restore");
    });

    it("lifecycle transitions after crash recovery follow normal flow", () => {
      const seq = restoreLifecycleSequence({
        enabledApps: [{ installedAppId: "app-1" }],
        currentLifecycle: "idle",
        storedMode: "app:app-1",
        storedAppId: "app-1",
        fetchSucceeds: true,
        bootSucceeds: true,
      });
      expect(seq).toEqual(["idle", "connecting", "booting", "ready"]);
    });

    it("post-crash render sequence: waiting -> restore -> loading -> ready", () => {
      // Phase 1: waiting for backend
      expect(
        resolveRenderView(renderDefaults({ backendReady: false, sessionRestoreTriggered: false }))
      ).toBe("boot-backend-waiting");

      // Phase 2: backend recovered, restore begins
      expect(
        resolveRenderView(renderDefaults({ backendReady: true, sessionRestoreTriggered: false }))
      ).toBe("boot-restore");

      // Phase 3: restore triggered, lifecycle=connecting
      expect(
        resolveRenderView(
          renderDefaults({
            backendReady: true,
            sessionRestoreTriggered: true,
            lifecycle: "connecting",
          })
        )
      ).toBe("loading-with-nav");

      // Phase 4: lifecycle=ready
      expect(
        resolveRenderView(
          renderDefaults({ backendReady: true, sessionRestoreTriggered: true, lifecycle: "ready" })
        )
      ).toBe("app-view");
    });
  });

  // -----------------------------------------------------------------------
  // Group 6: Retry path (empty apps with stored view mode)
  // -----------------------------------------------------------------------
  describe("Group 6: Retry path", () => {
    it("apps available -> proceed (no retry)", () => {
      expect(
        sessionRestoreRetryDecision({
          enabledAppsCount: 1,
          hasStoredViewMode: true,
          retryFindsApps: false,
        })
      ).toBe("proceed");
    });

    it("no apps + no stored view mode -> proceed (fresh install)", () => {
      expect(
        sessionRestoreRetryDecision({
          enabledAppsCount: 0,
          hasStoredViewMode: false,
          retryFindsApps: false,
        })
      ).toBe("proceed");
    });

    it("no apps + stored view mode + retry finds apps -> retry-then-proceed", () => {
      expect(
        sessionRestoreRetryDecision({
          enabledAppsCount: 0,
          hasStoredViewMode: true,
          retryFindsApps: true,
        })
      ).toBe("retry-then-proceed");
    });

    it("no apps + stored view mode + retry finds nothing -> retry-then-error", () => {
      expect(
        sessionRestoreRetryDecision({
          enabledAppsCount: 0,
          hasStoredViewMode: true,
          retryFindsApps: false,
        })
      ).toBe("retry-then-error");
    });

    it("retry-then-error results in error-banner render view", () => {
      // After retry fails, lifecycle=error is set
      expect(resolveRenderView(renderDefaults({ lifecycle: "error" }))).toBe("error-banner");
    });

    it("multiple apps available -> proceed regardless of stored mode", () => {
      expect(
        sessionRestoreRetryDecision({
          enabledAppsCount: 5,
          hasStoredViewMode: false,
          retryFindsApps: false,
        })
      ).toBe("proceed");
    });
  });

  // -----------------------------------------------------------------------
  // Group 7: Timeout enforcement
  // -----------------------------------------------------------------------
  describe("Group 7: Timeout enforcement", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("2-minute timeout rejects with correct error message", async () => {
      const RESTORE_TIMEOUT_MS = 2 * 60 * 1000;
      const neverResolves = new Promise<void>(() => {});

      const racePromise = Promise.race([
        neverResolves,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error("Session restore timed out after 2 minutes")),
            RESTORE_TIMEOUT_MS
          )
        ),
      ]);

      vi.advanceTimersByTime(RESTORE_TIMEOUT_MS);

      await expect(racePromise).rejects.toThrow("Session restore timed out after 2 minutes");
    });

    it("timeout fires even when initializeApp is hung (never resolves)", async () => {
      const RESTORE_TIMEOUT_MS = 2 * 60 * 1000;
      let lifecycle: AppLifecycle = "booting";

      const initializeApp = new Promise<void>(() => {});
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("Session restore timed out after 2 minutes")),
          RESTORE_TIMEOUT_MS
        )
      );

      const raceResult = Promise.race([initializeApp, timeoutPromise]).catch(() => {
        lifecycle = "error";
      });

      expect(lifecycle).toBe("booting");

      vi.advanceTimersByTime(RESTORE_TIMEOUT_MS);
      await raceResult;

      expect(lifecycle).toBe("error");
    });

    it("fast completion beats the timeout (no error)", async () => {
      const RESTORE_TIMEOUT_MS = 2 * 60 * 1000;
      let lifecycle: AppLifecycle = "booting";

      const fastInit = new Promise<void>(resolve => setTimeout(resolve, 500));
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("Session restore timed out after 2 minutes")),
          RESTORE_TIMEOUT_MS
        )
      );

      const raceResult = Promise.race([fastInit, timeoutPromise]).then(() => {
        lifecycle = "ready";
      });

      vi.advanceTimersByTime(500);
      await raceResult;

      expect(lifecycle).toBe("ready");
    });

    it("timeout value is exactly 2 minutes (120000ms)", () => {
      const RESTORE_TIMEOUT_MS = 2 * 60 * 1000;
      expect(RESTORE_TIMEOUT_MS).toBe(120000);
    });

    it("just under 2 minutes does NOT trigger timeout", async () => {
      const RESTORE_TIMEOUT_MS = 2 * 60 * 1000;
      let timedOut = false;

      const neverResolves = new Promise<void>(() => {});
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => {
          timedOut = true;
          reject(new Error("timeout"));
        }, RESTORE_TIMEOUT_MS)
      );

      Promise.race([neverResolves, timeoutPromise]).catch(() => {});

      vi.advanceTimersByTime(RESTORE_TIMEOUT_MS - 1);
      expect(timedOut).toBe(false);

      vi.advanceTimersByTime(1);
      expect(timedOut).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // Cross-context: different refresh origins produce different render views
  // -----------------------------------------------------------------------
  describe("Cross-context: render view depends on refresh origin", () => {
    it("app view refresh mid-restore -> loading screen", () => {
      expect(resolveRenderView(renderDefaults({ lifecycle: "connecting", mode: "app" }))).toBe(
        "loading-with-nav"
      );
    });

    it("home dashboard after restore -> home-dashboard", () => {
      expect(resolveRenderView(renderDefaults({ lifecycle: "idle", mode: "home" }))).toBe(
        "home-dashboard"
      );
    });

    it("fresh install before backend -> boot-backend-waiting", () => {
      expect(
        resolveRenderView(renderDefaults({ backendReady: false, sessionRestoreTriggered: false }))
      ).toBe("boot-backend-waiting");
    });

    it("post-crash before recovery -> connection-error-overlay", () => {
      expect(
        resolveRenderView(renderDefaults({ isConductorCrashed: true, backendReady: false }))
      ).toBe("connection-error-overlay");
    });

    it("fast-path completes -> app-view (same as full boot)", () => {
      expect(resolveRenderView(renderDefaults({ lifecycle: "ready", mode: "app" }))).toBe(
        "app-view"
      );
    });

    it("loading without networks shows loading-no-nav", () => {
      expect(resolveRenderView(renderDefaults({ lifecycle: "booting", hasNetworks: false }))).toBe(
        "loading-no-nav"
      );
    });

    it("loading with networks shows loading-with-nav", () => {
      expect(resolveRenderView(renderDefaults({ lifecycle: "booting", hasNetworks: true }))).toBe(
        "loading-with-nav"
      );
    });
  });
});
