import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { encodeHashToBase64 } from "@holochain/client";
import {
  fakeNetwork,
  resetAppShell,
  stubCanvasContext,
  teardownAppShell,
} from "../__test-utils__/app-shell";

import "../app-element";
import { networkManager } from "../services/client/network-manager";
import { tauriBridgeService } from "../services/client/tauri-bridge-service";
import { BACKEND_COMMANDS, RUNTIME_STATUS, type InstalledAppEntry } from "../types/runtime";
import { backupPrompt } from "../services/backup-prompt-service";
import { connectionService } from "../services/client/connection-service";
import { syncStateService } from "../services/client/sync-state-service";
import { mockInvoke } from "../__test-utils__/tauri-mock";
import { inFlight } from "../__test-utils__/dialog-driving";

stubCanvasContext();

async function settle(el: any): Promise<void> {
  await new Promise(r => setTimeout(r, 0));
  await el.updateComplete;
}

function publish(status: { status: string; data?: unknown }) {
  tauriBridgeService.state.set({ status: status as any, backendReady: true });
}

async function mount(): Promise<any> {
  const el: any = document.createElement("app-root");
  el._triggerSessionRestore = vi.fn().mockResolvedValue(undefined);
  document.body.appendChild(el);
  await settle(el);
  return el;
}

let check: ReturnType<typeof vi.spyOn>;
let known: ReturnType<typeof vi.spyOn>;

/** A progenitor's start the setup wizard may auto-open over, with `replies` answering each
 * backup_status in turn. */
function progenitorStart(...replies: Promise<unknown>[]) {
  const read = (value: unknown) => ({ get: () => value });
  connectionService.unytStore = {
    boot: read({
      isProgenitor: true,
      appReady: false,
      hasLocalGlobalDefinition: false,
      status: { status: RUNTIME_STATUS.STARTING },
    }),
    criticalDataPreloaded: read(false),
    preloadTimedOut: read(false),
    agentSettings: read(undefined),
  } as any;
  syncStateService.state.set({
    phase: "connected",
    globalDefinition: null,
    lastChecked: 0,
    startedAt: 0,
  });
  publish({ status: RUNTIME_STATUS.READY });
  check.mockRestore();
  mockInvoke.mockImplementation((cmd: string) =>
    cmd === BACKEND_COMMANDS.BACKUP_STATUS ? replies.shift() : Promise.resolve(undefined)
  );
}

beforeEach(() => {
  resetAppShell();
  (backupPrompt as any)._phase.set("unresolved");
  check = vi.spyOn(backupPrompt, "check").mockResolvedValue(undefined);
  known = vi.spyOn(networkManager, "networksKnown", "get").mockReturnValue(false);
  vi.spyOn(networkManager, "refreshNetworks").mockResolvedValue([]);
});

afterEach(() => {
  teardownAppShell();
  connectionService.unytStore = undefined;
  backupPrompt.shown.set(false);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("app-root asks for the backup prompt", () => {
  it("once per start, when the old-copy check passed and the networks are known", async () => {
    const el = await mount();
    expect(check).not.toHaveBeenCalled();

    known.mockReturnValue(true);
    networkManager.networks.set([fakeNetwork]);
    publish({
      status: RUNTIME_STATUS.ACCOUNT_CHECK,
      data: { state: "checking", next_attempt_in_secs: null },
    });
    await settle(el);
    expect(check).not.toHaveBeenCalled();

    publish({ status: RUNTIME_STATUS.READY });
    await settle(el);
    expect(check).toHaveBeenCalledTimes(1);

    networkManager.networks.set([{ ...fakeNetwork }]);
    await settle(el);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("leaves a start with no network to the Agent Key screen, and asks after each install", async () => {
    known.mockReturnValue(true);
    publish({
      status: RUNTIME_STATUS.NETWORK_SETUP_REQUIRED,
      data: { agent_key: "uhCAk", has_existing_key: false },
    });
    const el = await mount();
    expect(check).not.toHaveBeenCalled();

    el._handleNetworkCreated(new CustomEvent("network-created", { detail: {} }));
    el._handleNetworkCreated(new CustomEvent("network-joined", { detail: {} }));
    expect(check).toHaveBeenCalledTimes(2);

    networkManager.networks.set([fakeNetwork]);
    publish({ status: RUNTIME_STATUS.READY });
    await settle(el);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("auto-opens the progenitor's setup wizard only once the start check's dialog has closed", async () => {
    const status = inFlight<unknown>();
    progenitorStart(status.promise);
    const el = await mount();
    expect(el.isWizardOpen).toBe(false);

    known.mockReturnValue(true);
    networkManager.networks.set([fakeNetwork]);
    await settle(el);
    expect(el.isWizardOpen).toBe(false);

    status.settle({ backed_up: false, has_passphrase: true });
    await settle(el);
    const modal = el.shadowRoot.querySelector("agent-key-backup-modal");
    expect(modal.shadowRoot.querySelector("sl-dialog.required")).not.toBeNull();
    expect(el.isWizardOpen).toBe(false);

    backupPrompt.end();
    await settle(el);
    expect(el.isWizardOpen).toBe(false);

    await modal._close();
    await settle(el);
    expect(el.isWizardOpen).toBe(true);
  });

  it("opens the setup wizard as soon as the start check finds a backup", async () => {
    progenitorStart(Promise.resolve({ backed_up: true, has_passphrase: true }));
    known.mockReturnValue(true);
    networkManager.networks.set([fakeNetwork]);
    const el = await mount();
    await settle(el);
    expect(el.isWizardOpen).toBe(true);
  });

  it("keeps the setup wizard closed until the last of two checks in flight answers", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const first = inFlight<unknown>();
    const second = inFlight<unknown>();
    progenitorStart(first.promise, second.promise);
    known.mockReturnValue(true);
    networkManager.networks.set([fakeNetwork]);
    const el = await mount();
    void backupPrompt.check();

    first.settle(Promise.reject("no runtime"));
    await settle(el);
    expect(el.isWizardOpen).toBe(false);

    second.settle({ backed_up: false, has_passphrase: true });
    await settle(el);
    const modal = el.shadowRoot.querySelector("agent-key-backup-modal");
    expect(modal.shadowRoot.querySelector("sl-dialog.required")).not.toBeNull();
    expect(el.isWizardOpen).toBe(false);
  });

  it("asks for the network list again when the start's first read fails, then checks", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    progenitorStart(Promise.resolve({ backed_up: false, has_passphrase: true }));
    const answer = mockInvoke.getMockImplementation()!;
    const installedApp: InstalledAppEntry = {
      installed_app_id: "app-test",
      status: "enabled",
      display_name: "Test Net",
      network_seed: "seed",
      properties: null,
      joining_service_url: null,
      dna_hash: encodeHashToBase64(new Uint8Array([0x84, 0x2d, 0x24, ...Array(36).fill(1)])),
      agent_pub_key: encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(2)])),
    };
    let listReads = 0;
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd !== BACKEND_COMMANDS.LIST_INSTALLED_APPS) return answer(cmd);
      return listReads++ === 0
        ? Promise.reject("not answering yet")
        : Promise.resolve([installedApp]);
    });
    known.mockRestore();
    vi.mocked(networkManager.refreshNetworks).mockRestore();

    const el: any = document.createElement("app-root");
    document.body.appendChild(el);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(networkManager.networksKnown).toBe(true);
    expect(mockInvoke).toHaveBeenCalledWith(BACKEND_COMMANDS.BACKUP_STATUS);
    const modal = el.shadowRoot.querySelector("agent-key-backup-modal");
    expect(modal.shadowRoot.querySelector("sl-dialog.required")).not.toBeNull();
    expect(el.isWizardOpen).toBe(false);

    backupPrompt.end();
    await modal._close();
    await vi.advanceTimersByTimeAsync(0);
    expect(el.isWizardOpen).toBe(true);
  });
});
