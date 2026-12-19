import { Channel, invoke, PluginListener } from "@tauri-apps/api/core";
import type { SaveOutcome } from "../types/runtime";
import { callFromPageStart } from "./page-start-ipc";

/** The app's launch-values plugin sets `__unytPlatform` before the page's scripts run. */
export function isAndroid(): boolean {
  return (globalThis as { __unytPlatform?: string }).__unytPlatform === "android";
}

/** Returns `true` when it used the press. */
export type BackHandler = () => boolean;

const backHandlers: { handle: BackHandler }[] = [];

/**
 * Offers each Android back press to the newest handler first, then to older ones. A press none
 * uses goes back one page while the page has one, else sends the app to the background. Returns
 * the unsubscribe.
 */
export function onBackPress(handle: BackHandler): () => void {
  const subscription = { handle };
  backHandlers.push(subscription);
  return () => {
    const index = backHandlers.indexOf(subscription);
    if (index !== -1) backHandlers.splice(index, 1);
  };
}

/** The press's own `canGoBack` comes from the first webview Tauri loaded, the splash screen. */
function pageCanGoBack(): boolean {
  return (globalThis as { navigation?: { canGoBack: boolean } }).navigation?.canGoBack === true;
}

function handleBackPress(): void {
  for (let i = backHandlers.length - 1; i >= 0; i--) {
    try {
      if (backHandlers[i]!.handle()) return;
    } catch (error) {
      console.error("back button:", error);
    }
  }
  if (pageCanGoBack()) history.back();
  else invoke("move_task_to_back").catch(error => console.error("back button:", error));
}

const BACK_LISTENER_KEY = "unyt-back-button-listener";

/** Tauri keeps a listener through a page reload and, while any is registered, sends each press
 * only to listeners. So the last page's listener goes before this page's is added. */
async function listenForBackPresses(): Promise<void> {
  const stale = sessionStorage.getItem(BACK_LISTENER_KEY);
  if (stale) {
    await new PluginListener("app", "back-button", Number(stale))
      .unregister()
      .catch(error => console.error("back button:", error));
  }
  // Not `onBackButtonPress`: its addPluginListener answers any failure by calling
  // `registerListener`, which core:app does not allow, and that hides the refusal to retry.
  const handler = new Channel(handleBackPress);
  await callFromPageStart(
    () => invoke("plugin:app|register_listener", { event: "back-button", handler }),
    "the back button listener"
  );
  sessionStorage.setItem(BACK_LISTENER_KEY, String(handler.id));
}

/** Importing the safe area plugin's package sets `--safe-area-inset-top` and
 * `--safe-area-inset-bottom`. Only Android imports it: outside Tauri the package polls for Tauri
 * forever, and desktop has no such plugin. */
async function fitToSystemBarsAndKeyboard(): Promise<void> {
  const safeArea = await import("@saurl/tauri-plugin-safe-area-insets-css-api");
  const fit = () => invoke("fit_to_keyboard").catch(error => console.error("keyboard:", error));
  await Promise.all([
    callFromPageStart(() => safeArea.onKeyboardShown(fit), "the keyboard shown listener"),
    callFromPageStart(() => safeArea.onKeyboardHidden(fit), "the keyboard hidden listener"),
  ]);
}

if (isAndroid()) {
  listenForBackPresses().catch(error =>
    console.error("back button: Android keeps its own handling:", error)
  );
  fitToSystemBarsAndKeyboard().catch(error => console.error("safe area plugin:", error));
}

/** Asks where to save `contents`, offering `fileName` and its file type. A failure rejects with
 * the app's `{ kind, message }`, where `kind` is `write` when another folder can fix it. */
export function saveTextFile(fileName: string, contents: string): Promise<SaveOutcome> {
  return invoke<SaveOutcome>("save_text_file", { fileName, contents });
}
