import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { OnBackButtonPressPayload } from "@tauri-apps/api/app";

const mockInvoke = vi.fn();
const mockOnBackButtonPress = vi.fn();
const mockUnregister = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke,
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
vi.mock("@tauri-apps/api/app", () => ({ onBackButtonPress: mockOnBackButtonPress }));

type Press = (press: OnBackButtonPressPayload) => void;

const LISTENER_KEY = "unyt-back-button-listener";

/** A fresh module per test, since the one native listener lives for the page. */
async function platform(name?: string) {
  if (name) vi.stubGlobal("__unytPlatform", name);
  return import("../platform");
}

function pressBack(canGoBack = true): void {
  const listener = mockOnBackButtonPress.mock.calls[0]?.[0] as Press;
  listener({ canGoBack });
}

beforeEach(() => {
  mockInvoke.mockResolvedValue(undefined);
  mockUnregister.mockResolvedValue(undefined);
  mockOnBackButtonPress.mockResolvedValue({ channelId: 42 });
});

afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  vi.clearAllMocks();
});

it("reads the platform under the name the app's init script gives it", async () => {
  const plugin = (import.meta as any).glob("../../../../../src-tauri/src/launch_values.rs", {
    eager: true,
    query: "?raw",
    import: "default",
  })["../../../../../src-tauri/src/launch_values.rs"] as string;
  expect(plugin).toContain("window.__unytPlatform = {}");
  expect(plugin).toContain("std::env::consts::OS");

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

    pressBack();

    expect(mockOnBackButtonPress).toHaveBeenCalledTimes(1);
    expect(dialog).toHaveBeenCalledWith({ canGoBack: true });
    expect(page).toHaveBeenCalledTimes(1);
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("no handler uses goes back one page, else sends the app to the background", async () => {
    const { onBackPress } = await platform("android");
    const back = vi.spyOn(history, "back").mockImplementation(() => {});
    const page = vi.fn(() => false);
    onBackPress(page);
    const unsubscribe = onBackPress(() => true);
    unsubscribe();
    unsubscribe();

    pressBack(true);
    expect(page).toHaveBeenCalledTimes(1);
    expect(back).toHaveBeenCalledTimes(1);
    expect(mockInvoke).not.toHaveBeenCalled();

    pressBack(false);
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
      mockOnBackButtonPress.mock.invocationCallOrder[0]!
    );
  });

  it("is not listened for off Android", async () => {
    await platform("linux");
    expect(mockOnBackButtonPress).not.toHaveBeenCalled();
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
