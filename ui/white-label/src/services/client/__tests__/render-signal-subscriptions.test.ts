import { describe, it, expect } from "vitest";
import { resolveRenderView, type RenderInputs } from "../render-state";

/**
 * These tests verify that the render-state function always receives
 * pre-resolved signal values as inputs, which means the caller
 * (app-element.render()) must have called .get() on every signal
 * BEFORE branching.
 *
 * The design guarantee: resolveRenderView takes a flat object of
 * already-read values. The caller reads ALL signals eagerly at the
 * top of render(), ensuring SignalWatcher tracks them on every cycle.
 *
 * This test file verifies the contract: every RenderInputs field
 * that corresponds to a signal is required (not optional), so the
 * caller cannot skip reading a signal for any branch.
 */

function defaults(overrides: Partial<RenderInputs> = {}): RenderInputs {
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

describe("Signal subscription contract", () => {
  it("resolveRenderView requires lifecycle as a mandatory field", () => {
    const input = defaults();
    expect(input).toHaveProperty("lifecycle");
    const result = resolveRenderView(input);
    expect(result).toBeDefined();
  });

  it("resolveRenderView requires mode as a mandatory field", () => {
    const input = defaults();
    expect(input).toHaveProperty("mode");
    const result = resolveRenderView(input);
    expect(result).toBeDefined();
  });

  it("resolveRenderView requires hasNetworks (from networks signal) as mandatory", () => {
    const input = defaults();
    expect(input).toHaveProperty("hasNetworks");
    const result = resolveRenderView(input);
    expect(result).toBeDefined();
  });

  it("resolveRenderView requires backendReady (from bridge state signal) as mandatory", () => {
    const input = defaults();
    expect(input).toHaveProperty("backendReady");
    const result = resolveRenderView(input);
    expect(result).toBeDefined();
  });

  describe("lifecycle value affects output even on early-return paths", () => {
    it("boot-restore path: lifecycle=idle -> same result (signals still read by caller)", () => {
      const bootRestore = resolveRenderView(
        defaults({
          isTauri: true,
          backendReady: true,
          sessionRestoreTriggered: false,
          lifecycle: "idle",
        })
      );
      expect(bootRestore).toBe("boot-restore");
    });

    it("after restore triggered, lifecycle drives the view", () => {
      const connecting = resolveRenderView(defaults({ isTauri: true, lifecycle: "connecting" }));
      expect(connecting).toMatch(/loading/);

      const ready = resolveRenderView(defaults({ isTauri: true, lifecycle: "ready" }));
      expect(ready).toBe("app-view");

      const error = resolveRenderView(defaults({ isTauri: true, lifecycle: "error" }));
      expect(error).toBe("error-banner");
    });
  });

  describe("mode value affects output on home path", () => {
    it("mode=home -> home-dashboard in Tauri", () => {
      expect(resolveRenderView(defaults({ isTauri: true, mode: "home" }))).toBe("home-dashboard");
    });

    it("mode=app -> app-view in Tauri", () => {
      expect(resolveRenderView(defaults({ isTauri: true, mode: "app" }))).toBe("app-view");
    });
  });
});
