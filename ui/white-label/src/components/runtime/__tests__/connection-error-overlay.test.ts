import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { getCopy } from "../../../copy/copy";
import { RUNTIME_STATUS } from "../../../types/runtime";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("../../../utils/conts", async importOriginal => ({
  ...(await importOriginal<typeof import("../../../utils/conts")>()),
  isTauriContext: () => true,
}));

import "../connection-error-overlay";

beforeEach(() => {
  invokeMock.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function mount(): Promise<any> {
  const el: any = document.createElement("connection-error-overlay");
  el.status = { status: RUNTIME_STATUS.CONDUCTOR_CRASHED };
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

const openLogs = (el: any) => el.shadowRoot.querySelector('[data-testid="unyt-open-logs-folder"]');

describe("connection-error-overlay", () => {
  it("restarts the app through restart_app", async () => {
    const el = await mount();

    const restart = [...el.shadowRoot.querySelectorAll("button")].find(
      (button: HTMLButtonElement) => button.textContent!.trim() === getCopy("restart-application")
    );
    restart.click();

    expect(invokeMock.mock.calls).toEqual([["restart_app"]]);
  });

  it("offers Open Logs Folder on desktop only, since Android has no file manager to open", async () => {
    expect(openLogs(await mount())).not.toBeNull();
    document.body.innerHTML = "";

    vi.stubGlobal("__unytPlatform", "android");
    expect(openLogs(await mount())).toBeNull();
  });
});
