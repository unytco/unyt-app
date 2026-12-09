import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { getCopy } from "../../../copy/copy";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import "../keystore-restore-flow";

type Answer = unknown | ((args?: any) => unknown);

const FILE = "unyt-agent-key-v1-2026-11-08.unytkey";
const ACCEPTED = { outcome: "accepted" };

function answer(answers: Record<string, Answer>) {
  invokeMock.mockImplementation(async (cmd: string, args?: unknown) => {
    const a = answers[cmd];
    return typeof a === "function" ? a(args) : a;
  });
}

async function settle(el: any) {
  for (let i = 0; i < 4; i++) {
    await new Promise(r => setTimeout(r, 0));
    await el.updateComplete;
  }
}

const text = (el: any): string => el.shadowRoot.textContent.replace(/\s+/g, " ");

function button(el: any, label: string): HTMLButtonElement {
  const root = el.shadowRoot.querySelector("account-restoring-view")?.shadowRoot ?? el.shadowRoot;
  const found = [...root.querySelectorAll("button")].find(
    (b: any) => b.textContent.trim() === label
  ) as HTMLButtonElement | undefined;
  if (!found) throw new Error(`no "${label}" button in: ${text(el)}`);
  return found;
}

const rows = (el: any): any[] => [
  ...el.shadowRoot.querySelector("account-restoring-view").shadowRoot.querySelectorAll("li"),
];
const marks = (el: any) => rows(el).map(li => li.className);
const steps = (el: any) => rows(el).map(li => li.textContent.trim());

async function click(el: any, label: string) {
  button(el, label).click();
  await settle(el);
}

async function mount(answers: Record<string, Answer>) {
  answer({
    choose_keystore_backup: { outcome: "chosen", file_name: FILE },
    read_keystore_backup: ACCEPTED,
    check_backup_passphrase: { outcome: "accepted" },
    discard_pending_restore: null,
    restore_account: null,
    ...answers,
  });
  const el: any = document.createElement("keystore-restore-flow");
  const closed = vi.fn();
  el.addEventListener("restore-closed", closed);
  document.body.appendChild(el);
  await el.updateComplete;
  return { el, closed };
}

async function enterPassphrase(el: any, passphrase: string) {
  const input = el.shadowRoot.querySelector("input[type=password]") as HTMLInputElement;
  input.value = passphrase;
  input.dispatchEvent(new InputEvent("input"));
  await el.updateComplete;
  return input;
}

const calls = (cmd: string) => invokeMock.mock.calls.filter(([c]) => c === cmd);

beforeEach(() => invokeMock.mockReset());

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("keystore-restore-flow: choosing the file", () => {
  it("restore-01 offers Choose file, and Back discards and returns to the start", async () => {
    const { el, closed } = await mount({});
    expect(text(el)).toContain(getCopy("restore-from-backup"));
    expect(el.shadowRoot.activeElement).toBe(button(el, getCopy("choose-file")));

    await click(el, getCopy("back"));

    expect(closed).toHaveBeenCalledTimes(1);
    expect(calls("discard_pending_restore")).toHaveLength(1);
  });

  it("a cancelled picker stays on restore-01 and reads nothing", async () => {
    const { el } = await mount({ choose_keystore_backup: { outcome: "cancelled" } });
    await click(el, getCopy("choose-file"));

    expect(calls("read_keystore_backup")).toHaveLength(0);
    expect(button(el, getCopy("choose-file"))).toBeTruthy();
  });

  it("restore-02 names the file while it is read, and offers no way out", async () => {
    let read!: (outcome: unknown) => void;
    const { el } = await mount({ read_keystore_backup: () => new Promise(r => (read = r)) });
    await click(el, getCopy("choose-file"));

    expect(el.shadowRoot.querySelector(".file-name").textContent).toBe(FILE);
    expect(el.shadowRoot.querySelector(".spinner")).toBeTruthy();
    expect(button(el, getCopy("back")).disabled).toBe(true);

    read(ACCEPTED);
    await settle(el);
    expect(text(el)).toContain(getCopy("backup-passphrase-prompt"));
  });

  it.each([
    ["not_a_backup", "This is not a Unyt backup."],
    ["old_format", "This is an older key backup. It cannot restore an account."],
    ["damaged", "This backup is damaged."],
  ])(
    "restore-03 says why %s was refused, and Back discards and returns to the start",
    async (reason, says) => {
      const { el, closed } = await mount({ read_keystore_backup: { outcome: "refused", reason } });
      await click(el, getCopy("choose-file"));

      expect(el.shadowRoot.querySelector("[role=alert]").textContent.trim()).toBe(says);
      expect(el.shadowRoot.querySelector(".file.refused .file-name").textContent).toBe(FILE);
      expect(el.shadowRoot.activeElement).toBe(button(el, getCopy("choose-another-file")));

      await click(el, getCopy("back"));
      expect(calls("discard_pending_restore")).toHaveLength(1);
      expect(closed).toHaveBeenCalledTimes(1);
    }
  );

  it("a read that fails says the file could not be read, and Choose another file picks again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let reads = 0;
    const { el } = await mount({
      read_keystore_backup: () =>
        ++reads === 1 ? Promise.reject("io error") : Promise.resolve(ACCEPTED),
    });
    await click(el, getCopy("choose-file"));
    expect(text(el)).toContain(getCopy("backup-unreadable"));

    await click(el, getCopy("choose-another-file"));
    expect(calls("choose_keystore_backup")).toHaveLength(2);
    expect(text(el)).toContain(getCopy("backup-passphrase-prompt"));
  });

  it("a picker that fails says so on restore-03, with no file named", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { el } = await mount({ choose_keystore_backup: () => Promise.reject("not allowed") });
    await click(el, getCopy("choose-file"));

    expect(text(el)).toContain(getCopy("backup-unreadable"));
    expect(el.shadowRoot.querySelector(".file")).toBeNull();
    expect(calls("read_keystore_backup")).toHaveLength(0);
  });

  it("renders the file name as text", async () => {
    const { el } = await mount({
      choose_keystore_backup: { outcome: "chosen", file_name: "<img src=x onerror=alert(1)>.zip" },
      read_keystore_backup: { outcome: "refused", reason: "not_a_backup" },
    });
    await click(el, getCopy("choose-file"));

    expect(el.shadowRoot.querySelector("img")).toBeNull();
    expect(el.shadowRoot.querySelector(".file-name").textContent).toBe(
      "<img src=x onerror=alert(1)>.zip"
    );
  });
});

describe("keystore-restore-flow: the passphrase", () => {
  async function atPassphrase(answers: Record<string, Answer> = {}) {
    const mounted = await mount(answers);
    await click(mounted.el, getCopy("choose-file"));
    return mounted;
  }

  it("restore-04 asks for the passphrase of the backup, sends it, and moves to restore-06", async () => {
    const { el } = await atPassphrase();
    const input = el.shadowRoot.querySelector("input[type=password]") as HTMLInputElement;
    expect(text(el)).toContain(getCopy("backup-passphrase-prompt"));
    expect(el.shadowRoot.getElementById(input.getAttribute("aria-describedby")!).textContent).toBe(
      "Unyt on this device unlocks with it."
    );
    expect(button(el, getCopy("continue")).disabled).toBe(true);

    await enterPassphrase(el, "correct horse");
    await click(el, getCopy("continue"));

    expect(invokeMock).toHaveBeenCalledWith("check_backup_passphrase", {
      passphrase: "correct horse",
    });
    expect(text(el)).toContain(getCopy("uninstall-unyt-on-old-device"));
  });

  it("restore-05 marks a wrong passphrase, clears it, and Enter tries again", async () => {
    let checks = 0;
    const { el } = await atPassphrase({
      check_backup_passphrase: () =>
        ++checks === 1 ? { outcome: "wrong_passphrase" } : { outcome: "accepted" },
    });
    await enterPassphrase(el, "wrong");
    await click(el, getCopy("continue"));

    const input = el.shadowRoot.querySelector("input[type=password]") as HTMLInputElement;
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.value).toBe("");
    expect(el.shadowRoot.activeElement).toBe(input);
    expect(el.shadowRoot.querySelector("[role=alert]").textContent.trim()).toBe(
      getCopy("wrong-passphrase")
    );

    await enterPassphrase(el, "right");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await settle(el);
    expect(checks).toBe(2);
    expect(text(el)).toContain(getCopy("uninstall-unyt-on-old-device"));
  });

  it("a backup the key test finds damaged is refused on restore-03", async () => {
    const { el } = await atPassphrase({
      check_backup_passphrase: { outcome: "refused", reason: "damaged" },
    });
    await enterPassphrase(el, "pass");
    await click(el, getCopy("continue"));

    expect(text(el)).toContain(getCopy("backup-refused-damaged"));
  });

  it.each([
    ["restore-04", false],
    ["restore-05", true],
  ])("Back from %s discards the backup and returns to restore-01", async (_, wrong) => {
    const { el } = await atPassphrase({ check_backup_passphrase: { outcome: "wrong_passphrase" } });
    if (wrong) {
      await enterPassphrase(el, "wrong");
      await click(el, getCopy("continue"));
      expect(text(el)).toContain(getCopy("wrong-passphrase"));
    }
    await click(el, getCopy("back"));

    expect(calls("discard_pending_restore")).toHaveLength(1);
    expect(button(el, getCopy("choose-file"))).toBeTruthy();
  });
});

describe("keystore-restore-flow: the old device and the landing", () => {
  async function atOldDevice(answers: Record<string, Answer> = {}) {
    const mounted = await mount(answers);
    await click(mounted.el, getCopy("choose-file"));
    await enterPassphrase(mounted.el, "pass");
    await click(mounted.el, getCopy("continue"));
    return mounted;
  }

  async function tick(el: any) {
    const box = el.shadowRoot.querySelector("input[type=checkbox]") as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    await el.updateComplete;
  }

  it("Back from restore-06 keeps the backup and returns to restore-04", async () => {
    const { el } = await atOldDevice();
    await click(el, getCopy("back"));

    expect(text(el)).toContain(getCopy("backup-passphrase-prompt"));
    expect(calls("discard_pending_restore")).toHaveLength(0);
  });

  it("Restore account waits for I have done it, then rejoins the network while the auth server has not answered", async () => {
    let answered!: () => void;
    const { el } = await atOldDevice({
      restore_account: () => new Promise<void>(resolve => (answered = resolve)),
    });
    const box = el.shadowRoot.querySelector("input[type=checkbox]");
    expect(el.shadowRoot.getElementById(box.getAttribute("aria-describedby")).textContent).toBe(
      "If Unyt is still on your old device, uninstall it there first."
    );
    expect(box.closest("label").textContent.trim()).toBe("I have done it");
    expect(button(el, getCopy("restore-account")).disabled).toBe(true);

    await tick(el);
    await click(el, getCopy("restore-account"));

    expect(calls("restore_account")).toHaveLength(1);
    expect(marks(el)).toEqual(["row done", "row active", "row pending", "row pending"]);
    expect(steps(el)).toEqual([
      "Keystore restored",
      "Rejoining the network",
      "Downloading your history",
      "Checking for a newer copy",
    ]);

    answered();
    await settle(el);
    expect(marks(el)).toEqual(["row done", "row active", "row pending", "row pending"]);
  });

  it("a failed landing shows restoring-03; Try again restores again, Cancel and start over discards", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { el, closed } = await atOldDevice({
      restore_account: () => Promise.reject("The keystore did not land: cannot remove x"),
    });
    await tick(el);
    await click(el, getCopy("restore-account"));

    const view = el.shadowRoot.querySelector("account-restoring-view");
    expect(marks(el)).toEqual(["row failed", "row pending", "row pending", "row pending"]);
    expect(view.reason).toBe(getCopy("restore-landing-failed"));

    await click(el, getCopy("try-again"));
    expect(calls("restore_account")).toHaveLength(2);

    await click(el, getCopy("cancel-and-start-over"));
    expect(calls("discard_pending_restore")).toHaveLength(1);
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
