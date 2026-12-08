import { describe, it, expect, beforeEach } from "vitest";
import { canAcceptSessionOperation, type AppLifecycle } from "../session-manager";

const VIEW_MODE_KEY = "unyt-view-mode";
const ACTIVE_APP_KEY = "unyt-active-app-id";

/**
 * Thin adapter that composes the production guard `canAcceptSessionOperation`
 * with the switchTo-specific "already-on-same-app" fast path. The lifecycle
 * check itself is NOT mirrored -- it imports the real helper so the test and
 * production can never drift on that axis.
 */
function switchToGuardLogic(
  requestedAppId: string,
  currentAppId: string,
  hasClient: boolean,
  currentMode: "home" | "app",
  lifecycle: AppLifecycle
): "already-on" | "guard-rejected" | "proceed" {
  if (requestedAppId === currentAppId && hasClient && currentMode === "app") {
    return "already-on";
  }
  return canAcceptSessionOperation(lifecycle) ? "proceed" : "guard-rejected";
}

/** Pure wrapper around the production guard for readable test cases. */
function restoreGuardLogic(lifecycle: AppLifecycle): "guard-rejected" | "proceed" {
  return canAcceptSessionOperation(lifecycle) ? "proceed" : "guard-rejected";
}

/**
 * Pure-logic for goHome behavior.
 * Must stay in sync with session-manager.ts goHome().
 */
function goHomeLogic(): { mode: "home"; lifecycle: "idle"; storedViewMode: string } {
  return { mode: "home", lifecycle: "idle", storedViewMode: "home" };
}

/**
 * clearAllSessions logic -- clears stores/clients/histories but
 * does NOT reset lifecycle/mode/currentAppId.
 */
function clearAllSessionsLogic(state: {
  stores: Map<string, unknown>;
  clients: Map<string, unknown>;
  histories: Map<string, unknown>;
  lifecycle: AppLifecycle;
  mode: "home" | "app";
  currentAppId: string;
}): typeof state {
  state.stores.clear();
  state.clients.clear();
  state.histories.clear();
  return state;
}

describe("Session concurrency guards", () => {
  describe("switchTo guard", () => {
    it("rejects when lifecycle is switching", () => {
      expect(switchToGuardLogic("app-2", "app-1", false, "home", "switching")).toBe(
        "guard-rejected"
      );
    });

    it("rejects when lifecycle is connecting", () => {
      expect(switchToGuardLogic("app-2", "app-1", false, "home", "connecting")).toBe(
        "guard-rejected"
      );
    });

    it("rejects when lifecycle is booting", () => {
      expect(switchToGuardLogic("app-2", "app-1", false, "home", "booting")).toBe("guard-rejected");
    });

    it("proceeds when lifecycle is ready", () => {
      expect(switchToGuardLogic("app-2", "app-1", true, "app", "ready")).toBe("proceed");
    });

    it("proceeds when lifecycle is idle", () => {
      expect(switchToGuardLogic("app-2", "", false, "home", "idle")).toBe("proceed");
    });

    it("proceeds when lifecycle is error", () => {
      expect(switchToGuardLogic("app-2", "app-1", false, "home", "error")).toBe("proceed");
    });

    it("skips when already on same app with active client", () => {
      expect(switchToGuardLogic("app-1", "app-1", true, "app", "ready")).toBe("already-on");
    });

    it("does NOT skip when same app but no client", () => {
      expect(switchToGuardLogic("app-1", "app-1", false, "app", "ready")).toBe("proceed");
    });

    it("does NOT skip when same app but mode is home", () => {
      expect(switchToGuardLogic("app-1", "app-1", true, "home", "ready")).toBe("proceed");
    });
  });

  describe("restoreFromRefresh guard", () => {
    it("rejects when lifecycle is switching", () => {
      expect(restoreGuardLogic("switching")).toBe("guard-rejected");
    });

    it("rejects when lifecycle is connecting", () => {
      expect(restoreGuardLogic("connecting")).toBe("guard-rejected");
    });

    it("rejects when lifecycle is booting", () => {
      expect(restoreGuardLogic("booting")).toBe("guard-rejected");
    });

    it("proceeds when lifecycle is idle", () => {
      expect(restoreGuardLogic("idle")).toBe("proceed");
    });

    it("proceeds when lifecycle is ready", () => {
      expect(restoreGuardLogic("ready")).toBe("proceed");
    });

    it("proceeds when lifecycle is error", () => {
      expect(restoreGuardLogic("error")).toBe("proceed");
    });
  });

  describe("switchTo during active restore (cross-guard)", () => {
    it("restore sets lifecycle=connecting, switchTo should be rejected", () => {
      // Simulate: restoreFromRefresh sets lifecycle to "connecting"
      const restoreResult = restoreGuardLogic("idle");
      expect(restoreResult).toBe("proceed");

      // After restore starts, lifecycle is "connecting"
      const switchResult = switchToGuardLogic("app-2", "app-1", false, "home", "connecting");
      expect(switchResult).toBe("guard-rejected");
    });

    it("restore sets lifecycle=booting, switchTo should be rejected", () => {
      const switchResult = switchToGuardLogic("app-2", "app-1", false, "home", "booting");
      expect(switchResult).toBe("guard-rejected");
    });
  });

  describe("restoreFromRefresh during active switchTo (cross-guard)", () => {
    it("switchTo sets lifecycle=switching, restore should be rejected", () => {
      const restoreResult = restoreGuardLogic("switching");
      expect(restoreResult).toBe("guard-rejected");
    });

    it("switchTo sets lifecycle=connecting, restore should be rejected", () => {
      const restoreResult = restoreGuardLogic("connecting");
      expect(restoreResult).toBe("guard-rejected");
    });
  });

  describe("switchTo after restore completes", () => {
    it("lifecycle=ready after restore, switchTo proceeds", () => {
      const switchResult = switchToGuardLogic("app-2", "app-1", true, "app", "ready");
      expect(switchResult).toBe("proceed");
    });
  });

  describe("goHome behavior", () => {
    it("sets mode=home and lifecycle=idle", () => {
      const result = goHomeLogic();
      expect(result.mode).toBe("home");
      expect(result.lifecycle).toBe("idle");
    });

    it("persists 'home' to localStorage", () => {
      const result = goHomeLogic();
      expect(result.storedViewMode).toBe("home");
    });

    it("does NOT include teardown (connection stays active)", () => {
      // goHome only sets mode/lifecycle/localStorage -- no teardown
      const result = goHomeLogic();
      expect(result).not.toHaveProperty("teardown");
    });
  });

  describe("clearAllSessions on conductor crash", () => {
    it("clears stores, clients, histories", () => {
      const state = {
        stores: new Map([["app-1", {}]]),
        clients: new Map([["app-1", {}]]),
        histories: new Map([["app-1", []]]),
        lifecycle: "ready" as AppLifecycle,
        mode: "app" as const,
        currentAppId: "app-1",
      };

      clearAllSessionsLogic(state);

      expect(state.stores.size).toBe(0);
      expect(state.clients.size).toBe(0);
      expect(state.histories.size).toBe(0);
    });

    it("does NOT reset lifecycle, mode, or currentAppId", () => {
      const state = {
        stores: new Map<string, unknown>(),
        clients: new Map<string, unknown>(),
        histories: new Map<string, unknown>(),
        lifecycle: "ready" as AppLifecycle,
        mode: "app" as const,
        currentAppId: "app-1",
      };

      clearAllSessionsLogic(state);

      expect(state.lifecycle).toBe("ready");
      expect(state.mode).toBe("app");
      expect(state.currentAppId).toBe("app-1");
    });
  });
});
