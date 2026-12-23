import { Channel, invoke, PluginListener } from "@tauri-apps/api/core";
import type { SaveOutcome } from "../types/runtime";
import { callFromPageStart } from "./page-start-ipc";
import { isTauriContext } from "./conts";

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

type SystemBars = { insets(): string };

function followSystemBars(bars: SystemBars): void {
  const fit = () => {
    const { top, bottom } = JSON.parse(bars.insets()) as { top: number; bottom: number };
    document.documentElement.style.setProperty("--system-bar-top", `${top}px`);
    document.documentElement.style.setProperty("--system-bar-bottom", `${bottom}px`);
  };
  fit();
  addEventListener("unyt-system-bars", fit);
}

if (isAndroid()) {
  listenForBackPresses().catch(error =>
    console.error("back button: Android keeps its own handling:", error)
  );
  const bars = (globalThis as { UnytSystemBars?: SystemBars }).UnytSystemBars;
  if (!bars) console.error("system bars: MainActivity gives the page no UnytSystemBars");
  else {
    try {
      followSystemBars(bars);
    } catch (error) {
      console.error("system bars:", error);
    }
  }
}

/** Asks where to save `contents`, offering `fileName` and its file type. A failure rejects with
 * the app's `{ kind, message }`, where `kind` is `write` when another folder can fix it. Outside
 * the app it downloads the file as a `type` blob, and a browser reports no cancel or failure. */
export async function saveTextFile(
  fileName: string,
  contents: string,
  type: string
): Promise<SaveOutcome> {
  if (isTauriContext()) return invoke<SaveOutcome>("save_text_file", { fileName, contents });

  const url = URL.createObjectURL(new Blob([contents], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  return { outcome: "saved", file_name: fileName };
}
