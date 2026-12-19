import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { OnBackButtonPressPayload } from "@tauri-apps/api/app";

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

const mockOnKeyboardShown = vi.fn();
const mockOnKeyboardHidden = vi.fn();
vi.mock("@saurl/tauri-plugin-safe-area-insets-css-api", () => ({
  onKeyboardShown: mockOnKeyboardShown,
  onKeyboardHidden: mockOnKeyboardHidden,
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

describe("the system bars and the keyboard", () => {
  it("load the safe area plugin on Android, and fit the page to each keyboard event", async () => {
    await platform("android");
    await vi.waitFor(() => expect(mockOnKeyboardHidden).toHaveBeenCalledTimes(1));

    for (const keyboardEvent of [mockOnKeyboardShown, mockOnKeyboardHidden]) {
      mockInvoke.mockClear();
      keyboardEvent.mock.calls[0]![0]();
      expect(mockInvoke).toHaveBeenCalledWith("fit_to_keyboard");
    }
  });

  it("are left to the platform off Android", async () => {
    await platform("linux");
    await vi.dynamicImportSettled();
    expect(mockOnKeyboardShown).not.toHaveBeenCalled();
    expect(mockOnKeyboardHidden).not.toHaveBeenCalled();
  });
});

it("saves a text file through the app's save command", async () => {
  const { saveTextFile } = await platform();
  mockInvoke.mockResolvedValue({ outcome: "saved", file_name: "history.csv" });

  await expect(saveTextFile("transaction-history.csv", "a,b\n")).resolves.toEqual({
    outcome: "saved",
    file_name: "history.csv",
  });
  expect(mockInvoke).toHaveBeenCalledWith("save_text_file", {
    fileName: "transaction-history.csv",
    contents: "a,b\n",
  });
});
