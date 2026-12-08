import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock the conts module so `isTauriContext` is a toggleable spy. The real
// implementation reads `window.__TAURI__` / URL params; here we drive the
// branch directly.
vi.mock("../conts", () => ({
  isTauriContext: vi.fn(),
}));

// Mock the Tauri shell plugin. The package is not installed in this
// environment, but `vi.mock` intercepts the dynamic `import()` in
// open-external.ts before module resolution, so the factory below stands in
// for the real `@tauri-apps/plugin-shell`.
vi.mock("@tauri-apps/plugin-shell", () => ({
  open: vi.fn(),
}));

import { isWebUrl, openExternal } from "../open-external";
import { isTauriContext } from "../conts";
import { open as tauriShellOpen } from "@tauri-apps/plugin-shell";

const isTauriContextMock = vi.mocked(isTauriContext);
const tauriShellOpenMock = vi.mocked(tauriShellOpen);

/**
 * The values reaching this are links a value network publishes (an agreement's
 * `source_bridging_link`, a claim URL), so the scheme is the boundary between opening a page
 * and handing the OS something else to run. The host is deliberately not checked: a bridge on
 * a new domain has to work without shipping a new app.
 */
describe("isWebUrl", () => {
  it.each([
    "https://hot-bridge.unyt.dev/lock",
    "https://hot-bridge.unyt.dev/claim?c=abc",
    "http://localhost:8080/lock",
    "HTTPS://Hot-Bridge.Unyt.Dev/lock",
    "https://a-bridge-we-have-never-heard-of.example/lock",
  ])("accepts %s", url => {
    expect(isWebUrl(url)).toBe(true);
  });

  it.each([
    "javascript:alert(document.cookie)",
    "JavaScript:alert(1)",
    "java\nscript:alert(1)",
    "  javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "vbscript:msgbox(1)",
    "ms-msdt:/id",
    "smb://attacker.example/share",
    "//hot-bridge.unyt.dev/lock",
    "/lock",
    "hot-bridge.unyt.dev/lock",
    "",
  ])("refuses %s", url => {
    expect(isWebUrl(url)).toBe(false);
  });

  it.each([[undefined], [null], [42], [{ toString: () => "https://x.example" }]])(
    "refuses the non-string %s",
    value => {
      expect(isWebUrl(value)).toBe(false);
    }
  );
});

describe("openExternal", () => {
  let windowOpenSpy: any;

  beforeEach(() => {
    windowOpenSpy = vi.spyOn(window, "open").mockReturnValue(null as unknown as Window);
  });

  afterEach(() => {
    vi.clearAllMocks();
    windowOpenSpy.mockRestore();
  });

  describe("non-Tauri context", () => {
    beforeEach(() => {
      isTauriContextMock.mockReturnValue(false);
    });

    it("opens the URL in a new browser tab via window.open", async () => {
      await openExternal("https://example.com");

      expect(windowOpenSpy).toHaveBeenCalledTimes(1);
      expect(windowOpenSpy).toHaveBeenCalledWith("https://example.com", "_blank", "noopener");
    });

    it("does NOT hand off to the Tauri shell plugin", async () => {
      await openExternal("https://example.com");

      expect(tauriShellOpenMock).not.toHaveBeenCalled();
    });
  });

  describe("Tauri context", () => {
    beforeEach(() => {
      isTauriContextMock.mockReturnValue(true);
    });

    it("hands the URL off to the shell plugin's open()", async () => {
      await openExternal("https://example.com");

      expect(tauriShellOpenMock).toHaveBeenCalledTimes(1);
      expect(tauriShellOpenMock).toHaveBeenCalledWith("https://example.com");
    });

    it("does NOT call window.open", async () => {
      await openExternal("https://example.com");

      expect(windowOpenSpy).not.toHaveBeenCalled();
    });
  });
});
