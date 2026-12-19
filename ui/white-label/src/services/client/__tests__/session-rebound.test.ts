import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

/**
 * Real-class regression tests for live window rebinds (`holochain://rebound`).
 *
 * Background: the plugin can emit several rebound events in quick succession (a
 * user clicking network A then B). `handleRebound` is dispatched fire-and-forget
 * from the listener, so two reconnects could overlap — the second's
 * `connectionService.teardown()` running while the first's
 * `bootService.initializeApp()` was mid-flight, settling `lifecycle="ready"`
 * over a torn-down client. The fix serializes the reconnects and lets a
 * superseded one bail.
 *
 * A manually-resolved `initializeApp` seam lets a second rebound arrive while
 * the first reconnect is mid-boot; an `invoke` stub lets us force an
 * `open_network` rejection. Follows the `vi.hoisted` + `vi.mock` pattern from
 * `boot-service-phases.test.ts`.
 */
const h = vi.hoisted(() => {
  const teardown = vi.fn();
  const resetForSwitch = vi.fn();
  const pending: Array<() => void> = [];
  const initializeApp = vi.fn(() => new Promise<void>(resolve => pending.push(resolve)));
  const invoke = vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined);
  const listen = vi.fn(
    async (_event: string, _handler: (event: { payload: unknown }) => void) => () => {}
  );
  return { teardown, resetForSwitch, initializeApp, invoke, listen, pending };
});

vi.mock("../connection-service", () => ({ connectionService: { teardown: h.teardown } }));
vi.mock("../boot-service", () => ({
  bootService: { initializeApp: h.initializeApp, resetForSwitch: h.resetForSwitch },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: h.listen }));

import { SessionManagerService } from "../session-manager";

/** Yield to a macrotask so the queued reconnect microtasks flush. */
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));

describe("SessionManager live rebind (holochain://rebound)", () => {
  let sm: SessionManagerService;

  beforeEach(() => {
    h.teardown.mockClear();
    h.resetForSwitch.mockClear();
    h.initializeApp.mockClear();
    h.invoke.mockReset();
    h.invoke.mockResolvedValue(undefined);
    h.pending.length = 0;
    localStorage.clear();
    delete (window as any).__HC_TAURI_HOLOCHAIN__;
    sm = new SessionManagerService();
  });

  afterEach(() => sm.dispose());

  it("rapid network switches coalesce to the latest — the earlier never boots", async () => {
    const a = sm.handleRebound("app-A");
    const b = sm.handleRebound("app-B");
    await tick();
    // app-A is superseded before it reaches its boot, so only one reconnect runs.
    expect(h.initializeApp).toHaveBeenCalledTimes(1);

    h.pending.shift()!();
    await Promise.all([a, b]);
    expect(sm.currentAppId.get()).toBe("app-B");
    expect(sm.mode.get()).toBe("app");
    expect(sm.lifecycle.get()).toBe("ready");
  });

  it("a rebound during an in-flight reconnect waits for it (no overlap) and supersedes it", async () => {
    const a = sm.handleRebound("app-A");
    await tick();
    expect(h.initializeApp).toHaveBeenCalledTimes(1);
    expect(sm.lifecycle.get()).toBe("booting");

    // A second rebound arrives mid-boot: it must NOT start its own teardown/boot
    // while app-A's is in flight.
    const b = sm.handleRebound("app-B");
    await tick();
    expect(h.initializeApp).toHaveBeenCalledTimes(1);

    // Finish app-A's boot. Superseded, it must not settle "ready"; app-B runs next.
    h.pending.shift()!();
    await a;
    await tick();
    expect(h.initializeApp).toHaveBeenCalledTimes(2);

    h.pending.shift()!();
    await b;
    expect(sm.currentAppId.get()).toBe("app-B");
    expect(sm.lifecycle.get()).toBe("ready");
  });

  it("a dashboard rebound while already home is an idempotent no-op", async () => {
    expect(sm.mode.get()).toBe("home");

    await sm.handleRebound(null);
    expect(h.teardown).not.toHaveBeenCalled();
    // Already home: no teardown, and no boot/sync reset either (nothing to clean up).
    expect(h.resetForSwitch).not.toHaveBeenCalled();
    expect(sm.mode.get()).toBe("home");
  });

  it("a dashboard rebound from an app tears down, resets boot/sync state, and goes home", async () => {
    const a = sm.handleRebound("app-A");
    await tick();
    h.pending.shift()!();
    await a;
    expect(sm.mode.get()).toBe("app");

    h.teardown.mockClear();
    await sm.handleRebound(null);
    expect(h.teardown).toHaveBeenCalledTimes(1);
    // B79: leaving must reset the boot/sync state, else the orphaned poll keeps
    // running on the dashboard.
    expect(h.resetForSwitch).toHaveBeenCalledTimes(1);
    expect(sm.mode.get()).toBe("home");
    expect(sm.lifecycle.get()).toBe("idle");
    expect(sm.currentAppId.get()).toBe("");
  });

  it("re-entering a network after leaving re-boots it (fresh initializeApp)", async () => {
    const a = sm.handleRebound("app-A");
    await tick();
    h.pending.shift()!();
    await a;
    expect(h.initializeApp).toHaveBeenCalledTimes(1);

    // Leave to the dashboard.
    await sm.handleRebound(null);
    expect(sm.mode.get()).toBe("home");
    expect(sm.lifecycle.get()).toBe("idle");

    // Re-enter the same app: it must drive a fresh boot (B79 symptom B — re-entry hung).
    const a2 = sm.handleRebound("app-A");
    await tick();
    expect(h.initializeApp).toHaveBeenCalledTimes(2);
    h.pending.shift()!();
    await a2;
    expect(sm.mode.get()).toBe("app");
    expect(sm.currentAppId.get()).toBe("app-A");
    expect(sm.lifecycle.get()).toBe("ready");
  });

  /**
   * A post-connection boot failure used to be swallowed: `initializeApp` resolved,
   * both entry points settled `lifecycle = "ready"`, and the Tauri shell renders the
   * whole app off that lifecycle, so the user got the full shell with empty tables
   * and no error anywhere. Outside Tauri the loading view keys on `appReady`
   * instead, which a failed boot leaves false, so only Tauri went silent. The
   * rejection routes it to the `lifecycle = "error"` these two already handle, which
   * `resolveRenderView` maps to the existing error banner (see render-state.test.ts).
   */
  describe("a failed boot reaches the error lifecycle", () => {
    it("on a live rebind", async () => {
      h.initializeApp.mockImplementationOnce(() => Promise.reject(new Error("DNA fetch failed")));

      await sm.handleRebound("app-A");

      expect(sm.lifecycle.get()).toBe("error");
    });

    it("on a cold session restore", async () => {
      (window as any).__TAURI_INTERNALS__ = {};
      (window as any).__HC_TAURI_HOLOCHAIN__ = { INSTALLED_APP_ID: "app-A" };
      h.initializeApp.mockImplementationOnce(() => Promise.reject(new Error("DNA fetch failed")));

      await sm.restoreFromRefresh([]);

      expect(sm.lifecycle.get()).toBe("error");
      delete (window as any).__TAURI_INTERNALS__;
    });
  });

  it("leaving still settles to the dashboard when resetForSwitch throws (guarded teardown)", async () => {
    const a = sm.handleRebound("app-A");
    await tick();
    h.pending.shift()!();
    await a;
    expect(sm.mode.get()).toBe("app");

    // A sessionStorage failure in resetForSwitch must not strand the session in
    // "app" (B79 symptom A); the guard lets the leave still settle home.
    h.teardown.mockClear();
    h.resetForSwitch.mockImplementationOnce(() => {
      throw new Error("sessionStorage blocked");
    });
    await sm.handleRebound(null);
    expect(h.teardown).toHaveBeenCalledTimes(1);
    expect(sm.mode.get()).toBe("home");
    expect(sm.lifecycle.get()).toBe("idle");
    expect(sm.currentAppId.get()).toBe("");
  });

  it("switchTo fails closed when open_network rejects (no raw rejection escapes)", async () => {
    h.invoke.mockRejectedValueOnce(new Error("app not enabled"));

    await expect(sm.switchTo("app-X")).resolves.toBeUndefined();
    expect(h.invoke).toHaveBeenCalledWith("open_network", { appId: "app-X" });
  });

  describe("the app's own rebound listener", () => {
    let manager: SessionManagerService | undefined;
    let rebound: ((event: { payload: unknown }) => void) | undefined;

    function listenForRebounds() {
      h.listen.mockImplementation(async (event, handler) => {
        if (event === "holochain://rebound") rebound = handler;
        return () => {};
      });
    }

    function listenAfterFailing(failure: unknown) {
      listenForRebounds();
      h.listen.mockRejectedValueOnce(failure);
    }

    async function tapNetwork(target: SessionManagerService) {
      const entering = target.switchTo("app-A");
      await vi.waitFor(() => expect(h.pending).toHaveLength(1));
      h.pending.shift()!();
      await entering;
      await vi.waitFor(() => expect(target.lifecycle.get()).toBe("ready"));
      expect((window as any).__HC_TAURI_HOLOCHAIN__.INSTALLED_APP_ID).toBe("app-A");
      expect(target.currentAppId.get()).toBe("app-A");
      expect(target.mode.get()).toBe("app");
    }

    beforeEach(() => {
      (window as any).__TAURI_INTERNALS__ = {};
      (window as any).__HC_TAURI_HOLOCHAIN__ = { INSTALLED_APP_ID: "" };
      rebound = undefined;
      h.listen.mockReset();
      h.invoke.mockImplementation(async (command: unknown) => {
        if (command === "open_network") rebound?.({ payload: { seq: 1, app_id: "app-A" } });
      });
    });

    afterEach(() => {
      manager?.dispose();
      manager = undefined;
      vi.useRealTimers();
      delete (window as any).__TAURI_INTERNALS__;
      delete (window as any).__HC_TAURI_HOLOCHAIN__;
    });

    it.each([
      [
        "a debug build",
        'event.listen not allowed on window "main", webview "main", URL: about:blank\n\nallowed on: [windows: "main", URL: local]',
      ],
      ["a release build", "Command plugin:event|listen not allowed by ACL"],
    ])(
      "is listened for again when Tauri refused it at page start, in %s",
      async (_build, refusal) => {
        listenAfterFailing(refusal);
        const info = vi.spyOn(console, "info");

        manager = new SessionManagerService();
        await vi.waitFor(() => expect(rebound).toBeDefined());
        expect(info).toHaveBeenCalledWith(
          "Tauri allowed to listen for holochain://rebound on attempt 2"
        );
        info.mockRestore();

        await tapNetwork(manager);
        expect(h.listen).toHaveBeenCalledTimes(2);
      }
    );

    it.each([
      ["another error", new Error("IPC unavailable")],
      [
        "a refusal once the page started",
        'event.listen not allowed on window "main", webview "main", URL: local',
      ],
    ])("is not retried after %s, and a tap listens again", async (_case, failure) => {
      vi.useFakeTimers();
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      listenAfterFailing(failure);

      manager = new SessionManagerService();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(h.listen).toHaveBeenCalledTimes(1);

      await tapNetwork(manager);
      expect(h.listen).toHaveBeenCalledTimes(2);
      error.mockRestore();
    });

    it("leaves the window where it is while Tauri keeps refusing, saying so each time", async () => {
      vi.useFakeTimers();
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      h.listen.mockRejectedValue("Command plugin:event|listen not allowed by ACL");

      manager = new SessionManagerService();
      await vi.advanceTimersByTimeAsync(10_000);
      const tap = manager.switchTo("app-A");
      await vi.advanceTimersByTimeAsync(10_000);
      await tap;

      expect(h.listen).toHaveBeenCalledTimes(16);
      expect(h.invoke).not.toHaveBeenCalledWith("open_network", { appId: "app-A" });
      expect(manager.mode.get()).toBe("home");
      expect(
        error.mock.calls.filter(([line]) => String(line).includes("network switches"))
      ).toHaveLength(2);
      error.mockRestore();
    });

    it("enters only the newest rebound, as the plugin's own listener does", async () => {
      listenForRebounds();
      manager = new SessionManagerService();
      await vi.waitFor(() => expect(rebound).toBeDefined());

      for (const [seq, app_id] of [
        [2, "app-B"],
        [1, "app-A"],
        [2, "app-A"],
      ] as const) {
        rebound!({ payload: { seq, app_id } });
      }
      await vi.waitFor(() => expect(h.pending).toHaveLength(1));
      h.pending.shift()!();

      await vi.waitFor(() => expect(manager!.lifecycle.get()).toBe("ready"));
      expect(manager.currentAppId.get()).toBe("app-B");
      expect((window as any).__HC_TAURI_HOLOCHAIN__.INSTALLED_APP_ID).toBe("app-B");
      expect(h.initializeApp).toHaveBeenCalledTimes(1);
    });

    it("listens again once for two taps after the listen failed", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      listenAfterFailing(new Error("IPC unavailable"));
      manager = new SessionManagerService();
      await vi.waitFor(() => expect(h.listen).toHaveBeenCalledTimes(1));

      const taps = [manager.switchTo("app-A"), manager.switchTo("app-A")];
      await vi.waitFor(() => expect(h.pending).toHaveLength(1));
      h.pending.shift()!();
      await Promise.all(taps);

      expect(h.listen).toHaveBeenCalledTimes(2);
      expect(manager.currentAppId.get()).toBe("app-A");
      error.mockRestore();
    });

    it("is not listened for in a window without the plugin's env, such as the splash", () => {
      delete (window as any).__HC_TAURI_HOLOCHAIN__;
      manager = new SessionManagerService();
      expect(h.listen).not.toHaveBeenCalled();
    });
  });
});
