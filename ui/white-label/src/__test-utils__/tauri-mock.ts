import { vi } from "vitest";

export const mockInvoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

export const mockListen = vi.fn(() => Promise.resolve(() => {}));
vi.mock("@tauri-apps/api/event", () => ({ listen: mockListen }));

export function setTauriContext(enabled: boolean) {
  if (enabled) {
    (window as any).__TAURI_INTERNALS__ = {};
  } else {
    delete (window as any).__TAURI_INTERNALS__;
    delete (window as any).__TAURI__;
  }
}

export function resetTauriMocks() {
  mockInvoke.mockReset();
  mockListen.mockReset().mockReturnValue(Promise.resolve(() => {}));
}
