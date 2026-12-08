import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  fakeNetwork,
  resetAppShell,
  stubCanvasContext,
  teardownAppShell,
} from "../__test-utils__/app-shell";

import "../app-element";
import { networkManager } from "../services/client/network-manager";
import { tauriBridgeService } from "../services/client/tauri-bridge-service";
import { RUNTIME_STATUS } from "../types/runtime";
import { backupPrompt } from "../services/backup-prompt-service";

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

beforeEach(() => {
  resetAppShell();
  check = vi.spyOn(backupPrompt, "check").mockResolvedValue(undefined);
  known = vi.spyOn(networkManager, "networksKnown", "get").mockReturnValue(false);
  vi.spyOn(networkManager, "refreshNetworks").mockResolvedValue([]);
});

afterEach(() => {
  teardownAppShell();
  vi.restoreAllMocks();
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
});
