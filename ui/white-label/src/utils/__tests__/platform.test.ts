import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { OnBackButtonPressPayload } from "@tauri-apps/api/app";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Press = (press: OnBackButtonPressPayload) => void;

const mockInvoke = vi.fn();
const mockUnregister = vi.fn();
let backChannel: { onmessage: Press } | undefined;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke,
  Channel: class {
    readonly id = 42;
    constructor(readonly onmessage: Press) {
      backChannel = this;
    }
  },
  PluginListener: class {
    constructor(
      readonly plugin: string,
      readonly event: string,
      readonly channelId: number
    ) {}
    unregister() {
      return mockUnregister(this);
    }
  },
}));

const LISTENER_KEY = "unyt-back-button-listener";

/** A fresh module per test, since the one native listener lives for the page. */
async function platform(name?: string) {
  if (name) vi.stubGlobal("__unytPlatform", name);
  return import("../platform");
}

/** On Android, Tauri reports the splash screen's history, which never has a page to go back to. */
function pressBack(): void {
  backChannel!.onmessage({ canGoBack: false });
}

function backListenerRegistrations() {
  return mockInvoke.mock.calls.filter(([command]) => command === "plugin:app|register_listener");
}

beforeEach(() => {
  mockInvoke.mockResolvedValue(undefined);
  mockUnregister.mockResolvedValue(undefined);
});

afterEach(() => {
  sessionStorage.clear();
  document.documentElement.removeAttribute("style");
  backChannel = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  vi.clearAllMocks();
});

it("reads the platform the app's init script names", async () => {
  expect((await platform()).isAndroid()).toBe(false);
  vi.resetModules();
  expect((await platform("linux")).isAndroid()).toBe(false);
  vi.resetModules();
  expect((await platform("android")).isAndroid()).toBe(true);
});

describe("an Android back press", () => {
  it("goes to the newest handler that uses it, once, past any that fail", async () => {
    const { onBackPress } = await platform("android");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const page = vi.fn(() => true);
    const dialog = vi.fn(() => false);
    onBackPress(page);
    onBackPress(() => {
      throw new Error("closed already");
    });
    onBackPress(dialog);

    await vi.waitFor(() => expect(backChannel).toBeDefined());
    pressBack();

    expect(backListenerRegistrations()).toEqual([
      ["plugin:app|register_listener", { event: "back-button", handler: backChannel }],
    ]);
    expect(dialog).toHaveBeenCalledTimes(1);
    expect(page).toHaveBeenCalledTimes(1);
    expect(mockInvoke).not.toHaveBeenCalledWith("move_task_to_back");
  });

  it("no handler uses goes back one page while the page has one, else sends the app to the background", async () => {
    const { onBackPress } = await platform("android");
    vi.stubGlobal("navigation", { canGoBack: true });
    const back = vi.spyOn(history, "back").mockImplementation(() => {});
    const page = vi.fn(() => false);
    onBackPress(page);
    const unsubscribe = onBackPress(() => true);
    unsubscribe();
    unsubscribe();

    await vi.waitFor(() => expect(backChannel).toBeDefined());
    pressBack();
    expect(page).toHaveBeenCalledTimes(1);
    expect(back).toHaveBeenCalledTimes(1);
    expect(mockInvoke).not.toHaveBeenCalledWith("move_task_to_back");

    vi.stubGlobal("navigation", { canGoBack: false });
    pressBack();
    expect(back).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledWith("move_task_to_back");
  });

  it("replaces the listener a reloaded page left behind, since Tauri keeps it", async () => {
    sessionStorage.setItem(LISTENER_KEY, "7");

    await platform("android");

    await vi.waitFor(() => expect(sessionStorage.getItem(LISTENER_KEY)).toBe("42"));
    expect(mockUnregister).toHaveBeenCalledWith({
      plugin: "app",
      event: "back-button",
      channelId: 7,
    });
    expect(mockUnregister.mock.invocationCallOrder[0]).toBeLessThan(
      mockInvoke.mock.invocationCallOrder[0]!
    );
  });

  it("is listened for again when Tauri refused it before the page started", async () => {
    mockInvoke.mockRejectedValueOnce(
      'app.register_listener not allowed on window "main", webview "main", URL: about:blank'
    );

    await platform("android");

    await vi.waitFor(() => expect(sessionStorage.getItem(LISTENER_KEY)).toBe("42"));
    expect(backListenerRegistrations()).toHaveLength(2);
  });

  it("is not listened for off Android", async () => {
    await platform("linux");
    expect(backListenerRegistrations()).toHaveLength(0);
  });
});

describe("the system bars", () => {
  const barHeight = (edge: string) =>
    document.documentElement.style.getPropertyValue(`--system-bar-${edge}`);

  it("are kept clear of on Android at the heights MainActivity gives, as they change", async () => {
    const bars = { top: 24, bottom: 48 };
    vi.stubGlobal("UnytSystemBars", { insets: () => JSON.stringify(bars) });

    await platform("android");
    expect([barHeight("top"), barHeight("bottom")]).toEqual(["24px", "48px"]);

    Object.assign(bars, { top: 31.5, bottom: 0 });
    dispatchEvent(new Event("unyt-system-bars"));
    expect([barHeight("top"), barHeight("bottom")]).toEqual(["31.5px", "0px"]);
  });

  it("are set on the properties safe-area.css reads", async () => {
    vi.stubGlobal("UnytSystemBars", { insets: () => '{"top":24,"bottom":48}' });

    await platform("android");

    const style = document.documentElement.style;
    const set = Array.from({ length: style.length }, (_, i) => style.item(i));
    const css = readFileSync(join(__dirname, "../../styles/safe-area.css"), "utf8");
    const read = [...css.matchAll(/var\((--system-bar-[\w-]+)/g)].map(match => match[1]);
    expect(new Set(set.filter(name => name.startsWith("--system-bar-")))).toEqual(new Set(read));
  });

  it("are logged as missing when MainActivity gives no heights", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await platform("android");

    expect(error).toHaveBeenCalledWith(
      "system bars: MainActivity gives the page no UnytSystemBars"
    );
    expect(barHeight("top")).toBe("");
  });

  it("leave the page to load when MainActivity's heights cannot be read", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const unreadable = new Error("Java exception");
    vi.stubGlobal("UnytSystemBars", {
      insets: () => {
        throw unreadable;
      },
    });

    await expect(platform("android")).resolves.toBeDefined();
    expect(error).toHaveBeenCalledWith("system bars:", unreadable);
  });

  it("are left to the platform off Android", async () => {
    const insets = vi.fn(() => '{"top":24,"bottom":48}');
    vi.stubGlobal("UnytSystemBars", { insets });

    await platform("linux");

    expect(insets).not.toHaveBeenCalled();
    expect(barHeight("top")).toBe("");
  });
});

describe("saving a text file", () => {
  it("asks where through the app's save command", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    const { saveTextFile } = await platform();
    mockInvoke.mockResolvedValue({ outcome: "saved", file_name: "history.csv" });

    await expect(saveTextFile("transaction-history.csv", "a,b\n", "text/csv")).resolves.toEqual({
      outcome: "saved",
      file_name: "history.csv",
    });
    expect(mockInvoke).toHaveBeenCalledWith("save_text_file", {
      fileName: "transaction-history.csv",
      contents: "a,b\n",
    });
  });

  it("downloads the file outside the app", async () => {
    const { saveTextFile } = await platform();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      expect(this.download).toBe("lanes.json");
    });

    await expect(saveTextFile("lanes.json", "{}", "application/json")).resolves.toEqual({
      outcome: "saved",
      file_name: "lanes.json",
    });
    expect(click).toHaveBeenCalledOnce();
    expect(mockInvoke).not.toHaveBeenCalled();
  });
});
