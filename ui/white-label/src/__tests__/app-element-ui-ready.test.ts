import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { setTauriContext, resetTauriMocks, mockInvoke } from "../__test-utils__/tauri-mock";

/**
 * Mounting the real <app-root> must fire one `ui_ready` IPC: it is what shows the main window
 * (built hidden behind the splash) and the release install-smoke test's only proof that the
 * webview painted. It is fire-and-forget by contract — a rejecting (or, on an older binary,
 * unregistered) command must never surface an error or stop boot.
 *
 * Seam: the REAL <app-root> in happy-dom with only the Tauri IPC boundary mocked, matching
 * app-shell-render-views.test.ts (`_unytRouterStarted` suppresses the one-time page.js setup;
 * `_triggerSessionRestore` is stubbed per mount so the restore flow doesn't race).
 */

import { AppRoot } from "../app-element";
import { BACKEND_COMMANDS } from "../types/runtime";

function uiReadyCalls(): unknown[][] {
  return mockInvoke.mock.calls.filter(args => args[0] === BACKEND_COMMANDS.UI_READY);
}

async function mount(): Promise<any> {
  const el: any = document.createElement("app-root");
  el._triggerSessionRestore = vi.fn().mockResolvedValue(undefined);
  document.body.appendChild(el);
  await new Promise(r => setTimeout(r, 0));
  await el.updateComplete;
  return el;
}

describe("app-root ui_ready breadcrumb", () => {
  beforeEach(() => {
    localStorage.clear();
    resetTauriMocks();
    setTauriContext(true);
    (window as any)._unytRouterStarted = true;
  });

  afterEach(() => {
    document.body.innerHTML = "";
    setTauriContext(false);
    vi.restoreAllMocks();
  });

  it("fires exactly one ui_ready invoke on first mount", async () => {
    mockInvoke.mockResolvedValue(undefined);

    await mount();

    expect(uiReadyCalls()).toHaveLength(1);
    // No payload: the backend command takes no arguments.
    expect(uiReadyCalls()[0]).toEqual([BACKEND_COMMANDS.UI_READY]);
  });

  it("swallows a rejecting ui_ready without stopping boot", async () => {
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === BACKEND_COMMANDS.UI_READY
        ? Promise.reject(new Error("command ui_ready not found"))
        : Promise.resolve(undefined)
    );
    const firstUpdated = vi.spyOn(AppRoot.prototype as any, "_firstUpdated");

    const el = await mount();

    expect(uiReadyCalls()).toHaveLength(1);
    expect(firstUpdated).toHaveBeenCalled();
    expect(el.isConnected).toBe(true);
  });

  it("does not reach for IPC outside a Tauri context", async () => {
    setTauriContext(false);
    const el: any = document.createElement("app-root");

    await el._reportUiReady();

    expect(uiReadyCalls()).toHaveLength(0);
  });
});
