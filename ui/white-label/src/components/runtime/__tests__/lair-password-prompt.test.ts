import { describe, it, expect, vi, afterEach } from "vitest";
import { RUNTIME_STATUS } from "../../../types/runtime";
import { INIT_MESSAGES } from "../../../utils/conts";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import "../lair-password-prompt";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("lair-password-prompt: the unlock screen", () => {
  it.each([
    { status: RUNTIME_STATUS.LAIR_AWAITING_PASSWORD, data: { is_initial_setup: false } },
    { status: RUNTIME_STATUS.LAIR_INVALID_PASSWORD },
  ])("offers only Unlock, and asks the backend nothing ($status)", async status => {
    const el: any = document.createElement("lair-password-prompt");
    el.status = status;
    document.body.appendChild(el);
    await new Promise(r => setTimeout(r, 0));
    await el.updateComplete;

    const labels = [...el.shadowRoot.querySelectorAll("button")].map((b: any) =>
      b.textContent.trim()
    );
    expect(labels).toEqual([INIT_MESSAGES.UNLOCK_LAIR]);
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
