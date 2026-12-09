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
const WITH_PASSPHRASE = { backed_up: true, has_passphrase: true };
const WITHOUT_PASSPHRASE = { backed_up: true, has_passphrase: false };

function saveCalls(): unknown[][] {
  return mockInvoke.mock.calls.filter(args => args[0] === BACKEND_COMMANDS.EXPORT_AGENT_KEY);
}

function answer(status: { backed_up: boolean; has_passphrase: boolean }, save: unknown = SAVED) {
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
async function openFromMenu(status = WITH_PASSPHRASE, save: unknown = SAVED): Promise<any> {
  answer(status, save);
  const el = await mountModal();
  // `mockListen` declares no parameters, so its recorded calls type as the empty tuple.
  const subscriptions = mockListen.mock.calls as unknown as [string, () => void][];
  const subscription = subscriptions.find(([event]) => event === "agent-key-export");
  if (!subscription) throw new Error("the modal never subscribed to agent-key-export");
  subscription[1]();
  await settle(el);
  return el;
}

async function prompted(hasPassphrase = true): Promise<any> {
  answer({ backed_up: false, has_passphrase: hasPassphrase });
  const el = await mountModal();
  await backupPrompt.check();
  await el.updateComplete;
  return el;
}

const dialog = (el: any) => el.shadowRoot.querySelector("sl-dialog");
const body = (el: any) => el.shadowRoot.querySelector(".form").textContent.replace(/\s+/g, " ");
const fields = (el: any): any[] => [...el.shadowRoot.querySelectorAll("sl-input")];
const footerLabels = (el: any) =>
  [...el.shadowRoot.querySelectorAll('[slot="footer"] sl-button')].map((b: any) =>
    b.textContent.trim()
  );
const saveButton = (el: any) => footerButton(el, getCopy("save-backup"));
const alert = (el: any) => el.shadowRoot.querySelector(".error[role=alert]")?.textContent.trim();

async function type(el: any, ...values: string[]) {
  values.forEach((value, i) => {
    const field = fields(el)[i];
    field.value = value;
    field.dispatchEvent(new CustomEvent("sl-input"));
  });
  await el.updateComplete;
}

async function save(el: any, label = getCopy("save-backup")) {
  footerButton(el, label).click();
  await settle(el);
}

beforeEach(() => {
  resetTauriMocks();
  setTauriContext(true);
  backupPrompt.required.set(false);
  backupPrompt.hasPassphrase = false;
  (backupPrompt as any)._ended = false;
});

afterEach(() => {
  document.body.innerHTML = "";
  setTauriContext(false);
  vi.restoreAllMocks();
});

describe("Export Agent Key from the menu", () => {
  it("export-01 asks for the passphrase that unlocks Unyt, saves only with one, and Cancel closes it", async () => {
    const el = await openFromMenu(WITH_PASSPHRASE);

    expect(dialog(el).getAttribute("label")).toBe("Export Agent Key");
    expect(dialog(el).classList.contains("required")).toBe(false);
    expect(body(el)).toContain(getCopy("backup-save-privately"));
    expect(body(el)).toContain(getCopy("backup-passphrase-yours"));
    expect(fields(el).map(f => f.label)).toEqual([getCopy("passphrase")]);
    expect(el.shadowRoot.activeElement).toBe(fields(el)[0]);
    expect(footerLabels(el)).toEqual([getCopy("cancel"), getCopy("save-backup")]);
    expect(saveButton(el).hasAttribute("disabled")).toBe(true);
    await type(el, "correct horse");
    expect(saveButton(el).hasAttribute("disabled")).toBe(false);
    expect(requestClose(el, "keyboard").defaultPrevented).toBe(false);

    footerButton(el, getCopy("cancel")).click();
    await el.updateComplete;
    expect(dialog(el)).toBeNull();
  });

  it("export-04 asks to choose a passphrase twice, and saves only once both fields match", async () => {
    const el = await openFromMenu(WITHOUT_PASSPHRASE);

    expect(body(el)).toContain(getCopy("backup-passphrase-choose"));
    expect(fields(el).map(f => f.label)).toEqual([
      getCopy("passphrase"),
      getCopy("init-confirm-passphrase"),
    ]);
    await type(el, "correct horse");
    expect(saveButton(el).hasAttribute("disabled")).toBe(true);
    expect(fields(el)[1].helpText).toBe("");

    await type(el, "correct horse", "correct hose");
    expect(saveButton(el).hasAttribute("disabled")).toBe(true);
    expect(fields(el)[1].helpText).toBe(getCopy("init-passphrases-mismatch"));

    await type(el, "correct horse", "correct horse");
    expect(fields(el)[1].helpText).toBe("");
    await save(el);
    expect(saveCalls()).toEqual([
      [BACKEND_COMMANDS.EXPORT_AGENT_KEY, { passphrase: "correct horse" }],
    ]);
  });

  it("Enter in the first field of export-04 moves to the second, and Enter there saves", async () => {
    const el = await openFromMenu(WITHOUT_PASSPHRASE);
    await type(el, "pass", "pass");
    // Under happy-dom, Shoelace's focus trap takes focus back off the second field. WebKit keeps it.
    const focused = vi.spyOn(fields(el)[1], "focus");

    fields(el)[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await settle(el);
    expect(saveCalls()).toHaveLength(0);
    expect(focused).toHaveBeenCalled();

    fields(el)[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await settle(el);
    expect(saveCalls()).toHaveLength(1);
  });

  it("saves once for two clicks, and shows the saved file until the X closes it", async () => {
    const call = inFlight<unknown>();
    const el = await openFromMenu(WITH_PASSPHRASE, call.promise);
    await type(el, "correct horse");

    saveButton(el).click();
    saveButton(el).click();
    await el.updateComplete;
    expect(saveButton(el).hasAttribute("disabled")).toBe(true);
    expect(fields(el)[0].disabled).toBe(true);
    expect(requestClose(el, "keyboard").defaultPrevented).toBe(true);
    call.settle(SAVED);
    await settle(el);

    expect(saveCalls()).toEqual([
      [BACKEND_COMMANDS.EXPORT_AGENT_KEY, { passphrase: "correct horse" }],
    ]);
    expect(el.shadowRoot.querySelector(".success[role=status]").textContent).toContain(
      `Saved ${SAVED.file_name}`
    );
    expect(footerLabels(el)).toEqual([]);

    expect(requestClose(el, "close-button").defaultPrevented).toBe(false);
    dialog(el).dispatchEvent(new CustomEvent("sl-after-hide"));
    await el.updateComplete;
    expect(dialog(el)).toBeNull();
  });

  it("keeps an export going when the status reply of an open before it lands after Save", async () => {
    const call = inFlight<unknown>();
    const el = await openFromMenu(WITH_PASSPHRASE, call.promise);
    const status = inFlight<unknown>();
    mockInvoke.mockReturnValueOnce(status.promise);
    const reopened = el.open();

    await type(el, "correct horse");
    saveButton(el).click();
    status.settle(WITHOUT_PASSPHRASE);
    await reopened;
    await settle(el);
    expect(saveButton(el).hasAttribute("loading")).toBe(true);
    expect(fields(el).map(f => [f.value, f.disabled])).toEqual([["correct horse", true]]);

    call.settle(SAVED);
    await settle(el);
    expect(el.shadowRoot.querySelector(".success[role=status]")).not.toBeNull();
  });

  it("stays ready with the passphrase kept when the save dialog is cancelled", async () => {
    const el = await openFromMenu(WITH_PASSPHRASE, Promise.resolve({ outcome: "cancelled" }));
    await type(el, "correct horse");
    await save(el);

    expect(footerLabels(el)).toEqual([getCopy("cancel"), getCopy("save-backup")]);
    expect(el.shadowRoot.querySelector(".error, .success")).toBeNull();
    expect(fields(el)[0].value).toBe("correct horse");
  });

  it("export-05 says a wrong passphrase, clears it, and waits for another", async () => {
    const el = await openFromMenu(
      WITH_PASSPHRASE,
      Promise.resolve({ outcome: "wrong_passphrase" })
    );
    await type(el, "wrong");
    await save(el);

    expect(alert(el)).toBe(getCopy("wrong-passphrase"));
    expect(fields(el)[0].value).toBe("");
    expect(fields(el)[0].classList.contains("invalid")).toBe(true);
    expect(el.shadowRoot.activeElement).toBe(fields(el)[0]);
    expect(footerLabels(el)).toEqual([getCopy("cancel"), getCopy("save-backup")]);
    expect(saveButton(el).hasAttribute("disabled")).toBe(true);

    mockInvoke.mockResolvedValueOnce(SAVED);
    await type(el, "right");
    await save(el);
    expect(saveCalls().slice(-1)[0]).toEqual([
      BACKEND_COMMANDS.EXPORT_AGENT_KEY,
      { passphrase: "right" },
    ]);
    expect(el.shadowRoot.querySelector(".success")).not.toBeNull();
  });

  it("export-03 says a failed save was not saved, and Try again saves with the same passphrase", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const el = await openFromMenu(
      WITHOUT_PASSPHRASE,
      Promise.reject({ kind: "write", message: "EACCES: /readonly" })
    );
    await type(el, "chosen", "chosen");
    await save(el);

    expect(alert(el)).toBe(getCopy("backup-not-saved"));
    expect(body(el)).not.toContain("EACCES");
    expect(footerLabels(el)).toEqual([getCopy("cancel"), getCopy("try-again-ellipsis")]);

    mockInvoke.mockResolvedValueOnce(SAVED);
    await save(el, getCopy("try-again-ellipsis"));
    expect(saveCalls().map(call => call[1])).toEqual([
      { passphrase: "chosen" },
      { passphrase: "chosen" },
    ]);
  });

  it("says the backup is not made when the dialog cannot read the keystore's status", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockInvoke.mockRejectedValue("no account key");
    const el = await mountModal();
    await el.open();
    await settle(el);

    expect(alert(el)).toBe(getCopy("backup-not-made"));
    expect(footerLabels(el)).toEqual([]);
  });
});

describe("the backup prompt", () => {
  it("opens nothing while this account is backed up", async () => {
    answer(WITH_PASSPHRASE);
    const el = await mountModal();
    await backupPrompt.check();
    await el.updateComplete;

    expect(dialog(el)).toBeNull();
  });

  it.each([
    [true, "backup-passphrase-yours", 1],
    [false, "backup-passphrase-choose", 2],
  ])(
    "opens required on the form the keystore needs (has_passphrase %s): no Cancel, no X, and nothing closes it",
    async (hasPassphrase, line, fieldCount) => {
      const el = await prompted(hasPassphrase);

      expect(dialog(el).classList.contains("required")).toBe(true);
      expect(body(el)).toContain(getCopy(line));
      expect(fields(el)).toHaveLength(fieldCount);
      expect(footerLabels(el)).toEqual([getCopy("save-backup")]);
      for (const source of ["keyboard", "overlay", "close-button"]) {
        expect(requestClose(el, source).defaultPrevented).toBe(true);
      }
      dialog(el).dispatchEvent(new CustomEvent("sl-after-hide"));
      await el.updateComplete;
      expect(dialog(el)).not.toBeNull();
    }
  );

  it("stays required after a cancelled save, a wrong passphrase or a failed write", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const el = await prompted();

    for (const outcome of [
      Promise.resolve({ outcome: "cancelled" }),
      Promise.resolve({ outcome: "wrong_passphrase" }),
      Promise.reject({ kind: "write", message: "no space" }),
    ]) {
      await type(el, "pass");
      mockInvoke.mockReturnValueOnce(outcome);
      await save(el);
      expect(dialog(el).classList.contains("required")).toBe(true);
      expect(requestClose(el, "keyboard").defaultPrevented).toBe(true);
    }
    expect(footerLabels(el)).toEqual([getCopy("try-again-ellipsis")]);
  });

  it("ends with a save, which neither a check in flight nor a later check reopens", async () => {
    const el = await prompted();
    const status = inFlight<unknown>();
    mockInvoke.mockReturnValueOnce(status.promise);
    const late = backupPrompt.check();

    mockInvoke.mockResolvedValueOnce(SAVED);
    await type(el, "pass");
    await save(el);
    status.settle({ backed_up: false, has_passphrase: true });
    await late;
    answer({ backed_up: false, has_passphrase: true });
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

      await type(el, "pass");
      mockInvoke.mockRejectedValueOnce(error);
      await save(el);
      answer({ backed_up: false, has_passphrase: true });
      await backupPrompt.check();
      await el.updateComplete;

      expect(alert(el)).toBe(getCopy("backup-not-made"));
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
