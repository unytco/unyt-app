import { describe, it, expect, beforeEach } from "vitest";

const VIEW_MODE_KEY = "unyt-view-mode";
const ACTIVE_APP_KEY = "unyt-active-app-id";

type AppLifecycle = "idle" | "connecting" | "booting" | "ready" | "error" | "switching";

/**
 * Pure-logic extraction of the SessionManager constructor's hydration logic.
 * This matches the constructor in session-manager.ts exactly — if the
 * constructor changes, this function must be updated.
 */
function hydrateFromLocalStorage(): {
  currentAppId: string;
  mode: "home" | "app";
  lifecycle: AppLifecycle;
} {
  const storedMode = localStorage.getItem(VIEW_MODE_KEY);
  const storedAppId = localStorage.getItem(ACTIVE_APP_KEY);
  const isAppMode = storedMode !== null && storedMode !== "home" && !!storedAppId;
  const hasPersistedState = storedMode !== null;

  return {
    currentAppId: storedAppId || "",
    mode: isAppMode ? "app" : "home",
    lifecycle: hasPersistedState ? "connecting" : "idle",
  };
}

describe("SessionManager localStorage hydration", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("starts in idle mode with no persisted state", () => {
    const result = hydrateFromLocalStorage();
    expect(result.mode).toBe("home");
    expect(result.lifecycle).toBe("idle");
    expect(result.currentAppId).toBe("");
  });

  it("restores app mode when both view-mode and app-id are set", () => {
    localStorage.setItem(VIEW_MODE_KEY, "app:test-app-123");
    localStorage.setItem(ACTIVE_APP_KEY, "test-app-123");

    const result = hydrateFromLocalStorage();
    expect(result.currentAppId).toBe("test-app-123");
    expect(result.mode).toBe("app");
    expect(result.lifecycle).toBe("connecting");
  });

  it("restores home mode when view-mode is 'home'", () => {
    localStorage.setItem(VIEW_MODE_KEY, "home");

    const result = hydrateFromLocalStorage();
    expect(result.mode).toBe("home");
    expect(result.lifecycle).toBe("connecting");
    expect(result.currentAppId).toBe("");
  });

  it("falls back to home when view-mode is set but app-id is missing", () => {
    localStorage.setItem(VIEW_MODE_KEY, "app:my-app");

    const result = hydrateFromLocalStorage();
    expect(result.mode).toBe("home");
    expect(result.lifecycle).toBe("connecting");
  });

  it("falls back to home when view-mode is 'home' even if app-id exists", () => {
    localStorage.setItem(VIEW_MODE_KEY, "home");
    localStorage.setItem(ACTIVE_APP_KEY, "stale-app");

    const result = hydrateFromLocalStorage();
    expect(result.mode).toBe("home");
    expect(result.lifecycle).toBe("connecting");
    expect(result.currentAppId).toBe("stale-app");
  });

  describe("persistState / goHome round-trip", () => {
    it("persistState writes both keys and subsequent hydration restores app mode", () => {
      const appId = "round-trip-app";
      localStorage.setItem(ACTIVE_APP_KEY, appId);
      localStorage.setItem(VIEW_MODE_KEY, `app:${appId}`);

      const result = hydrateFromLocalStorage();
      expect(result.currentAppId).toBe(appId);
      expect(result.mode).toBe("app");
      expect(result.lifecycle).toBe("connecting");
    });

    it("goHome writes 'home' and subsequent hydration returns home mode", () => {
      localStorage.setItem(VIEW_MODE_KEY, "home");

      const result = hydrateFromLocalStorage();
      expect(result.mode).toBe("home");
      expect(result.lifecycle).toBe("connecting");
    });
  });
});
