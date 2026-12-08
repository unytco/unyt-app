import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { SessionManagerService, canAcceptSessionOperation } from "../session-manager";

const VIEW_MODE_KEY = "unyt-view-mode";
const ACTIVE_APP_KEY = "unyt-active-app-id";

/**
 * Real-class regression test for the refresh-in-app deadlock.
 *
 * Background: a previous revision seeded `lifecycle = "connecting"` in the
 * constructor whenever `localStorage` contained a persisted view mode. Combined
 * with `restoreFromRefresh`'s concurrency guard (which rejects "connecting"),
 * refreshing inside an app left the UI stuck on a loading screen -- no
 * operation was ever running, but the guard believed one was.
 *
 * This test deliberately instantiates the REAL `SessionManagerService` class
 * (not a mirror) so the constructor + guard interaction is covered by one
 * source of truth. Pure-logic mirrors missed this bug because they had no
 * concept of the constructor's initial state.
 */
describe("SessionManagerService constructor (real class)", () => {
  // Track instances per-test so we can dispose pagehide listeners and
  // avoid cross-test interference with other suites that dispatch
  // `pagehide` against the shared `window`.
  const live: SessionManagerService[] = [];
  function spawn(): SessionManagerService {
    const sm = new SessionManagerService();
    live.push(sm);
    return sm;
  }

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    while (live.length) live.pop()!.dispose();
    localStorage.clear();
  });

  it("starts idle when no persisted view mode exists (first launch)", () => {
    const sm = spawn();

    expect(sm.lifecycle.get()).toBe("idle");
    expect(sm.mode.get()).toBe("home");
    expect(sm.currentAppId.get()).toBe("");
    expect(canAcceptSessionOperation(sm.lifecycle.get())).toBe(true);
  });

  it("starts idle when refreshed inside an app (regression: was 'connecting')", () => {
    // Direct mode: an app-bound window is identified by the plugin-injected
    // __HC_TAURI_HOLOCHAIN__ (carrying INSTALLED_APP_ID), not by localStorage --
    // the window's identity decides the mode, so a refresh restores app mode.
    (window as any).__HC_TAURI_HOLOCHAIN__ = { INSTALLED_APP_ID: "my-app" };
    try {
      const sm = spawn();

      expect(sm.lifecycle.get()).toBe("idle");
      expect(sm.mode.get()).toBe("app");
      expect(sm.currentAppId.get()).toBe("my-app");
      expect(canAcceptSessionOperation(sm.lifecycle.get())).toBe(true);
    } finally {
      delete (window as any).__HC_TAURI_HOLOCHAIN__;
    }
  });

  it("starts idle when refreshed on home dashboard (regression)", () => {
    localStorage.setItem(VIEW_MODE_KEY, "home");

    const sm = spawn();

    expect(sm.lifecycle.get()).toBe("idle");
    expect(sm.mode.get()).toBe("home");
    expect(canAcceptSessionOperation(sm.lifecycle.get())).toBe(true);
  });

  it("treats view-mode=app without active app id as home", () => {
    localStorage.setItem(VIEW_MODE_KEY, "app:stale");

    const sm = spawn();

    expect(sm.mode.get()).toBe("home");
    expect(sm.lifecycle.get()).toBe("idle");
  });
});

describe("canAcceptSessionOperation (production guard helper)", () => {
  it("allows idle / ready / error to proceed", () => {
    expect(canAcceptSessionOperation("idle")).toBe(true);
    expect(canAcceptSessionOperation("ready")).toBe(true);
    expect(canAcceptSessionOperation("error")).toBe(true);
  });

  it("blocks switching / connecting / booting", () => {
    expect(canAcceptSessionOperation("switching")).toBe(false);
    expect(canAcceptSessionOperation("connecting")).toBe(false);
    expect(canAcceptSessionOperation("booting")).toBe(false);
  });
});
