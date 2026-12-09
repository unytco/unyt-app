import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  mockInvoke,
  mockListen,
  resetTauriMocks,
  setTauriContext,
} from "../../__test-utils__/tauri-mock";

/** export_agent_key opens a native save dialog for each call, so a second save that got
 * through would write the keys to a second file. */

import "../agent-key-backup-modal";
import { BACKEND_COMMANDS } from "../../types/runtime";
import { backupPrompt } from "../../services/backup-prompt-service";
import { footerButton, inFlight, requestClose } from "../../__test-utils__/dialog-driving";
import { settle } from "../../__test-utils__/settle";
import { getCopy } from "../../copy/copy";

const SAVED = { outcome: "saved", file_name: "unyt-agent-key-v1-2026-11-08.unytkey" };

function saveCalls(): unknown[][] {
  return mockInvoke.mock.calls.filter(args => args[0] === BACKEND_COMMANDS.EXPORT_AGENT_KEY);
}

function answer(status: { backed_up: boolean }, save: unknown = SAVED) {
  mockInvoke.mockImplementation((cmd: string) => {
    if (cmd === BACKEND_COMMANDS.BACKUP_STATUS) return Promise.resolve(status);
    if (cmd === BACKEND_COMMANDS.EXPORT_AGENT_KEY) return save;
    return Promise.resolve(undefined);
  });
}

async function mountModal(): Promise<any> {
  const el: any = document.createElement("agent-key-backup-modal");
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

/** Opens the modal through the agent-key-export event, which the Export Agent Key menu item emits. */
async function openFromMenu(): Promise<any> {
  const el = await mountModal();
  // `mockListen` declares no parameters, so its recorded calls type as the empty tuple.
  const subscriptions = mockListen.mock.calls as unknown as [string, () => void][];
  const subscription = subscriptions.find(([event]) => event === "agent-key-export");
  if (!subscription) throw new Error("the modal never subscribed to agent-key-export");
  subscription[1]();
  await el.updateComplete;
  return el;
}

async function prompted(): Promise<any> {
  answer({ backed_up: false });
  const el = await mountModal();
  await backupPrompt.check();
  await el.updateComplete;
  return el;
}

const dialog = (el: any) => el.shadowRoot.querySelector("sl-dialog");
const body = (el: any) => el.shadowRoot.querySelector(".form").textContent.replace(/\s+/g, " ");
const footerLabels = (el: any) =>
  [...el.shadowRoot.querySelectorAll('[slot="footer"] sl-button')].map((b: any) =>
    b.textContent.trim()
  );

beforeEach(() => {
  resetTauriMocks();
  setTauriContext(true);
  backupPrompt.required.set(false);
  (backupPrompt as any)._ended = false;
});

afterEach(() => {
  document.body.innerHTML = "";
  setTauriContext(false);
  vi.restoreAllMocks();
});

describe("Export Agent Key from the menu", () => {
  it("shows the title, the line and both actions, and Cancel closes it", async () => {
    const el = await openFromMenu();

    expect(dialog(el).getAttribute("label")).toBe("Export Agent Key");
    expect(dialog(el).classList.contains("required")).toBe(false);
    expect(body(el)).toContain(getCopy("backup-save-privately"));
    expect(footerLabels(el)).toEqual([getCopy("cancel"), getCopy("save-backup")]);
    expect(requestClose(el, "keyboard").defaultPrevented).toBe(false);

    footerButton(el, getCopy("cancel")).click();
    await el.updateComplete;
    expect(dialog(el)).toBeNull();
  });

  it("saves once for two clicks, with no input, and shows the saved file until the X closes it", async () => {
    answer({ backed_up: true });
    const call = inFlight<unknown>();
    mockInvoke.mockImplementation(() => call.promise);
    const el = await openFromMenu();

    const save = footerButton(el, getCopy("save-backup"));
    save.click();
    save.click();
    await el.updateComplete;
    expect(footerButton(el, getCopy("save-backup")).hasAttribute("disabled")).toBe(true);
    expect(requestClose(el, "keyboard").defaultPrevented).toBe(true);
    call.settle(SAVED);
    await settle(el);

    expect(saveCalls()).toEqual([[BACKEND_COMMANDS.EXPORT_AGENT_KEY]]);
    expect(el.shadowRoot.querySelector(".success[role=status]").textContent).toContain(
      `Saved ${SAVED.file_name}`
    );
    expect(footerLabels(el)).toEqual([]);

    expect(requestClose(el, "close-button").defaultPrevented).toBe(false);
    dialog(el).dispatchEvent(new CustomEvent("sl-after-hide"));
    await el.updateComplete;
    expect(dialog(el)).toBeNull();
  });

  it("stays ready when the save dialog is cancelled", async () => {
    answer({ backed_up: true }, Promise.resolve({ outcome: "cancelled" }));
    const el = await openFromMenu();

    footerButton(el, getCopy("save-backup")).click();
    await settle(el);

    expect(footerLabels(el)).toEqual([getCopy("cancel"), getCopy("save-backup")]);
    expect(el.shadowRoot.querySelector(".error, .success")).toBeNull();
  });

  it("says a failed save was not saved, offers Try again, and keeps the backend's reason out of view", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    answer({ backed_up: true }, Promise.reject({ kind: "write", message: "EACCES: /readonly" }));
    const el = await openFromMenu();

    footerButton(el, getCopy("save-backup")).click();
    await settle(el);

    expect(el.shadowRoot.querySelector(".error[role=alert]").textContent).toContain(
      getCopy("backup-not-saved")
    );
    expect(body(el)).not.toContain("EACCES");
    expect(footerLabels(el)).toEqual([getCopy("cancel"), getCopy("try-again-ellipsis")]);
  });
});

describe("the backup prompt", () => {
  it("opens nothing while this account is backed up", async () => {
    answer({ backed_up: true });
    const el = await mountModal();
    await backupPrompt.check();
    await el.updateComplete;

    expect(dialog(el)).toBeNull();
  });

  it("opens required: no Cancel, no X, and neither Escape, the overlay nor the X closes it", async () => {
    const el = await prompted();

    expect(dialog(el).classList.contains("required")).toBe(true);
    expect(footerLabels(el)).toEqual([getCopy("save-backup")]);
    for (const source of ["keyboard", "overlay", "close-button"]) {
      expect(requestClose(el, source).defaultPrevented).toBe(true);
    }
    dialog(el).dispatchEvent(new CustomEvent("sl-after-hide"));
    await el.updateComplete;
    expect(dialog(el)).not.toBeNull();
  });

  it("stays required after a cancelled or failed save", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const el = await prompted();

    for (const save of [
      Promise.resolve({ outcome: "cancelled" }),
      Promise.reject({ kind: "write", message: "no space" }),
    ]) {
      mockInvoke.mockReturnValueOnce(save);
      footerButton(el, footerLabels(el)[0]!).click();
      await settle(el);
      expect(dialog(el).classList.contains("required")).toBe(true);
      expect(requestClose(el, "keyboard").defaultPrevented).toBe(true);
    }
  });

  it("ends with a save, which neither a check in flight nor a later check reopens", async () => {
    const el = await prompted();
    const status = inFlight<unknown>();
    mockInvoke.mockReturnValueOnce(status.promise);
    const late = backupPrompt.check();

    mockInvoke.mockResolvedValueOnce(SAVED);
    footerButton(el, getCopy("save-backup")).click();
    await settle(el);
    status.settle({ backed_up: false });
    await late;
    answer({ backed_up: false });
    await backupPrompt.check();
    await el.updateComplete;

    expect(backupPrompt.required.get()).toBe(false);
    expect(dialog(el).classList.contains("required")).toBe(false);
    expect(requestClose(el, "close-button").defaultPrevented).toBe(false);
  });

  it.each([{ kind: "keystore", message: "locked" }, "no runtime"])(
    "ends for this run when no folder fixes the save (%o), and says so with only the X",
    async error => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const el = await prompted();

      mockInvoke.mockRejectedValueOnce(error);
      footerButton(el, getCopy("save-backup")).click();
      await settle(el);
      answer({ backed_up: false });
      await backupPrompt.check();
      await el.updateComplete;

      expect(el.shadowRoot.querySelector(".error[role=alert]").textContent).toContain(
        getCopy("backup-not-made")
      );
      expect(footerLabels(el)).toEqual([]);
      expect(dialog(el).classList.contains("required")).toBe(false);
      expect(requestClose(el, "close-button").defaultPrevented).toBe(false);
    }
  );

  it("waits for the next trigger when the status cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockInvoke.mockRejectedValue("backend gone");
    const el = await mountModal();
    await backupPrompt.check();
    await el.updateComplete;

    expect(dialog(el)).toBeNull();
    expect(console.error).toHaveBeenCalled();
  });
});
