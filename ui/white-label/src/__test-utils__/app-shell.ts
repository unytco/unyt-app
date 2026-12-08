import { resetTauriMocks, setTauriContext } from "./tauri-mock";
import { tauriBridgeService } from "../services/client/tauri-bridge-service";
import { sessionManager } from "../services/client/session-manager";
import { networkManager, type NetworkInfo } from "../services/client/network-manager";
import { RUNTIME_STATUS } from "../types/runtime";

/**
 * What it takes to mount the real `<app-root>` over the real service singletons. Those
 * singletons are module state shared by every test in a file, so one that mounts the shell
 * and does not reset them hands the next whatever it left behind.
 */

/** The navbar header's identicon paints onto a canvas during render; happy-dom has none. */
export function stubCanvasContext() {
  const ctx: any = new Proxy(
    {},
    {
      get: (target: any, prop: string | symbol) =>
        prop === "then" ? undefined : (target[prop] ??= () => ctx),
      set: () => true,
    }
  );
  (globalThis.HTMLCanvasElement.prototype as any).getContext = () => ctx;
}

export const fakeNetwork = {
  installedAppId: "app-test",
  originalDnaHash: new Uint8Array([1, 2, 3]),
  cellId: [new Uint8Array([1]), new Uint8Array([2])],
  name: "test",
  networkSeed: "seed",
  displayName: "Test Net",
  enabled: true,
} as unknown as NetworkInfo;

export function resetAppShell() {
  localStorage.clear();
  sessionStorage.clear();
  resetTauriMocks();
  setTauriContext(true);
  (window as any)._unytRouterStarted = true;

  tauriBridgeService.state.set({
    status: { status: RUNTIME_STATUS.STARTING },
    backendReady: false,
  });
  sessionManager.lifecycle.set("idle");
  sessionManager.mode.set("home");
  sessionManager.currentAppId.set("");
  networkManager.networks.set([]);
}

/** Apply before the `<app-root>` is appended: the render resolver reads all of it on the
 * first render, and a shell that starts anywhere else renders a boot view instead. */
export function enterAppView(el: any) {
  el._triggerSessionRestore = async () => {};
  el._sessionRestoreTriggered = true;
  tauriBridgeService.state.set({
    status: { status: RUNTIME_STATUS.READY },
    backendReady: true,
    port: 1420,
  });
  sessionManager.lifecycle.set("ready");
  sessionManager.mode.set("app");
  networkManager.networks.set([fakeNetwork]);
}

export function teardownAppShell() {
  document.body.innerHTML = "";
  setTauriContext(false);
}
