import { describe, it, expect } from "vitest";
import { resolveRenderView, type RenderInputs } from "../render-state";

function defaults(overrides: Partial<RenderInputs> = {}): RenderInputs {
  return {
    isTauri: false,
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

describe("resolveRenderView", () => {
  describe("network unreachable (priority 1b)", () => {
    it("during onboarding (!everReady) routes to the retryable boot view", () => {
      expect(resolveRenderView(defaults({ networkUnreachable: true, everReady: false }))).toBe(
        "network-unreachable"
      );
    });

    it("takes over even mid-onboarding on the home dashboard (no networks, home mode)", () => {
      // The install-stall surfaces regardless of which onboarding surface triggered it.
      expect(
        resolveRenderView(
          defaults({
            isTauri: true,
            mode: "home",
            hasNetworks: false,
            networkUnreachable: true,
            everReady: false,
          })
        )
      ).toBe("network-unreachable");
    });

    it("keeps the shell once the app has fully booted: an add-network timeout does NOT evict to a boot error", () => {
      // A user who already has a working app and is adding another network must not be torn
      // down to a full-screen error; the failing dialog surfaces it inline instead.
      expect(
        resolveRenderView(
          defaults({
            isTauri: true,
            mode: "home",
            hasNetworks: true,
            networkUnreachable: true,
            everReady: true,
          })
        )
      ).toBe("home-dashboard");
    });

    it("a hard conductor crash still takes precedence", () => {
      expect(
        resolveRenderView(
          defaults({ networkUnreachable: true, everReady: false, isConductorCrashed: true })
        )
      ).toBe("connection-error-overlay");
    });
  });

  describe("account gate", () => {
    it("holds the start while the old-copy check or the account restore runs", () => {
      expect(resolveRenderView(defaults({ isTauri: true, accountStatus: true }))).toBe(
        "account-gate"
      );
      expect(
        resolveRenderView(
          defaults({ isTauri: true, accountStatus: true, sessionRestoreTriggered: false })
        )
      ).toBe("account-gate");
    });

    it("gives way to a hard conductor crash", () => {
      expect(
        resolveRenderView(
          defaults({ isTauri: true, accountStatus: true, isConductorCrashed: true })
        )
      ).toBe("connection-error-overlay");
    });
  });

  describe("connection error overlay (priority 1)", () => {
    it("showConnectionError on FIRST boot -> connection-error-overlay", () => {
      expect(resolveRenderView(defaults({ showConnectionError: true, everReady: false }))).toBe(
        "connection-error-overlay"
      );
    });

    // A soft connection error AFTER the app has been ready must keep the shell
    // (footer shows reconnecting/disconnected), not full-screen the overlay —
    // otherwise the bounded early-failure notice tears down a live dashboard on
    // a brief drop. A hard conductor crash still overrides (see next describe).
    it("showConnectionError after ready -> keeps app-view (no full-screen overlay)", () => {
      expect(resolveRenderView(defaults({ showConnectionError: true, everReady: true }))).toBe(
        "app-view"
      );
    });

    it("isConductorCrashed=true -> connection-error-overlay", () => {
      expect(resolveRenderView(defaults({ isConductorCrashed: true }))).toBe(
        "connection-error-overlay"
      );
    });

    it("both error flags -> connection-error-overlay", () => {
      expect(
        resolveRenderView(defaults({ showConnectionError: true, isConductorCrashed: true }))
      ).toBe("connection-error-overlay");
    });

    it("crash takes priority over session restore path", () => {
      expect(
        resolveRenderView(
          defaults({
            isTauri: true,
            isConductorCrashed: true,
            backendReady: true,
            sessionRestoreTriggered: false,
          })
        )
      ).toBe("connection-error-overlay");
    });
  });

  describe("session restore (Tauri, priority 2)", () => {
    it("Tauri + backendReady + not yet triggered -> boot-restore", () => {
      expect(
        resolveRenderView(
          defaults({
            isTauri: true,
            backendReady: true,
            sessionRestoreTriggered: false,
          })
        )
      ).toBe("boot-restore");
    });

    it("Tauri + backendReady + already triggered -> does NOT return boot-restore", () => {
      expect(
        resolveRenderView(
          defaults({
            isTauri: true,
            backendReady: true,
            sessionRestoreTriggered: true,
            lifecycle: "ready",
          })
        )
      ).not.toBe("boot-restore");
    });

    it("non-Tauri never returns boot-restore", () => {
      expect(
        resolveRenderView(
          defaults({
            isTauri: false,
            backendReady: true,
            sessionRestoreTriggered: false,
          })
        )
      ).not.toBe("boot-restore");
    });

    it("stale NETWORK_SETUP_REQUIRED with app installed -> boot-restore (not the Join screen)", () => {
      expect(
        resolveRenderView(
          defaults({
            isTauri: true,
            backendReady: true,
            sessionRestoreTriggered: false,
          })
        )
      ).toBe("boot-restore");
    });
  });

  describe("backend not ready (Tauri, priority 3)", () => {
    it("Tauri + backend not ready -> boot-backend-waiting", () => {
      expect(resolveRenderView(defaults({ isTauri: true, backendReady: false }))).toBe(
        "boot-backend-waiting"
      );
    });

    it("genuine first launch (no port) -> boot-backend-waiting", () => {
      expect(
        resolveRenderView(
          defaults({
            isTauri: true,
            backendReady: false,
            sessionRestoreTriggered: false,
          })
        )
      ).toBe("boot-backend-waiting");
    });

    it("non-Tauri never returns boot-backend-waiting", () => {
      expect(resolveRenderView(defaults({ isTauri: false, backendReady: false }))).not.toBe(
        "boot-backend-waiting"
      );
    });
  });

  describe("error banner (Tauri, priority 4)", () => {
    it("Tauri + lifecycle=error -> error-banner", () => {
      expect(resolveRenderView(defaults({ isTauri: true, lifecycle: "error" }))).toBe(
        "error-banner"
      );
    });

    it("non-Tauri + lifecycle=error does NOT show error-banner", () => {
      expect(resolveRenderView(defaults({ isTauri: false, lifecycle: "error" }))).not.toBe(
        "error-banner"
      );
    });
  });

  describe("loading screen (priority 5)", () => {
    it.each(["switching" as const, "connecting" as const, "booting" as const])(
      "Tauri + lifecycle=%s + hasNetworks -> loading-with-nav",
      lifecycle => {
        expect(resolveRenderView(defaults({ isTauri: true, lifecycle, hasNetworks: true }))).toBe(
          "loading-with-nav"
        );
      }
    );

    it.each(["switching" as const, "connecting" as const, "booting" as const])(
      "Tauri + lifecycle=%s + no networks -> loading-no-nav",
      lifecycle => {
        expect(resolveRenderView(defaults({ isTauri: true, lifecycle, hasNetworks: false }))).toBe(
          "loading-no-nav"
        );
      }
    );

    it.each(["switching" as const, "connecting" as const, "booting" as const])(
      "Tauri + lifecycle=%s never resolves the app view, so a switch rebuilds what it renders",
      lifecycle => {
        // Everything that reads contacts renders inside `app-view`, and a contacts list belongs to
        // one value network. This is what tears those components down across a switch, so a change
        // that let the app view survive one would leave them holding the previous network's rows.
        expect(resolveRenderView(defaults({ isTauri: true, lifecycle }))).not.toBe("app-view");
      }
    );

    it("non-Tauri: no app ready -> loading", () => {
      expect(
        resolveRenderView(defaults({ isTauri: false, hasAppReady: false, hasNetworks: false }))
      ).toBe("loading-no-nav");
    });

    it("non-Tauri: no client on FIRST boot -> loading", () => {
      expect(
        resolveRenderView(
          defaults({ isTauri: false, hasClient: false, hasNetworks: true, everReady: false })
        )
      ).toBe("loading-with-nav");
    });

    it("non-Tauri: no store -> loading", () => {
      expect(resolveRenderView(defaults({ isTauri: false, hasStore: false }))).toBe(
        "loading-with-nav"
      );
    });

    it("non-Tauri: isConnecting on FIRST boot -> loading", () => {
      expect(
        resolveRenderView(defaults({ isTauri: false, isConnecting: true, everReady: false }))
      ).toBe("loading-with-nav");
    });

    // Bug 5: once the app has been ready, a transient socket drop must KEEP the
    // shell (footer shows reconnecting), not tear it down to the boot screen.
    it("non-Tauri: client dropped AFTER ready -> keeps app-view (no teardown)", () => {
      expect(
        resolveRenderView(defaults({ isTauri: false, hasClient: false, everReady: true }))
      ).toBe("app-view");
    });

    it("non-Tauri: reconnecting AFTER ready -> keeps app-view", () => {
      expect(
        resolveRenderView(defaults({ isTauri: false, isConnecting: true, everReady: true }))
      ).toBe("app-view");
    });

    it("non-Tauri: boot status STARTING -> loading", () => {
      expect(resolveRenderView(defaults({ isTauri: false, bootStatusIsStarting: true }))).toBe(
        "loading-with-nav"
      );
    });

    it("non-Tauri: critical data not ready and not timed out -> loading", () => {
      expect(
        resolveRenderView(
          defaults({
            isTauri: false,
            criticalDataReady: false,
            preloadTimedOut: false,
          })
        )
      ).toBe("loading-with-nav");
    });

    it("non-Tauri: critical data not ready but timed out -> NOT loading", () => {
      expect(
        resolveRenderView(
          defaults({
            isTauri: false,
            criticalDataReady: false,
            preloadTimedOut: true,
          })
        )
      ).not.toMatch(/loading/);
    });
  });

  describe("weave view (priority 6)", () => {
    it("weave context -> weave-view", () => {
      expect(resolveRenderView(defaults({ isWeave: true }))).toBe("weave-view");
    });

    it("weave takes priority over home-dashboard", () => {
      expect(resolveRenderView(defaults({ isTauri: true, isWeave: true, mode: "home" }))).toBe(
        "weave-view"
      );
    });
  });

  describe("home dashboard (Tauri, priority 7)", () => {
    it("Tauri + mode=home -> home-dashboard", () => {
      expect(resolveRenderView(defaults({ isTauri: true, isWeave: false, mode: "home" }))).toBe(
        "home-dashboard"
      );
    });

    it("non-Tauri + mode=home -> app-view (home only in Tauri)", () => {
      expect(resolveRenderView(defaults({ isTauri: false, mode: "home" }))).toBe("app-view");
    });
  });

  describe("default app view (priority 8)", () => {
    it("Tauri + lifecycle=ready + mode=app -> app-view", () => {
      expect(resolveRenderView(defaults({ isTauri: true, lifecycle: "ready", mode: "app" }))).toBe(
        "app-view"
      );
    });

    it("non-Tauri + all ready -> app-view", () => {
      expect(resolveRenderView(defaults())).toBe("app-view");
    });
  });

  describe("branch priority ordering", () => {
    it("connection error (first boot) > session restore", () => {
      expect(
        resolveRenderView(
          defaults({
            isTauri: true,
            showConnectionError: true,
            everReady: false,
            backendReady: true,
            sessionRestoreTriggered: false,
          })
        )
      ).toBe("connection-error-overlay");
    });

    it("session restore > backend not ready check", () => {
      const result = resolveRenderView(
        defaults({
          isTauri: true,
          backendReady: true,
          sessionRestoreTriggered: false,
          lifecycle: "error",
        })
      );
      expect(result).toBe("boot-restore");
    });

    it("error-banner > loading", () => {
      expect(
        resolveRenderView(defaults({ isTauri: true, lifecycle: "error", hasNetworks: true }))
      ).toBe("error-banner");
    });
  });
});
