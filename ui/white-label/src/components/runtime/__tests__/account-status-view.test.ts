import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fillCopy, getCopy } from "../../../copy/copy";
import { footerButton } from "../../../__test-utils__/dialog-driving";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import "../account-status-view";

const check = (state: string, secs: number | null = null) => ({
  status: "AccountCheck",
  data: { state, next_attempt_in_secs: secs },
});
const restoring = (
  step: string,
  waiting_secs = 0,
  { chain_returned = false, network_name = "HoloFuel" as string | null } = {}
) => ({
  status: "Restoring",
  data: { step, waiting_secs, chain_returned, network_name },
});
const failed = (reason: string) => ({ status: "RestoreFailed", data: { reason } });

async function settle(el: any) {
  for (let i = 0; i < 3; i++) {
    await new Promise(r => setTimeout(r, 0));
    await el.updateComplete;
    await inner(el)?.updateComplete;
  }
}

const inner = (el: any) =>
  el.shadowRoot.querySelector("account-check-view, account-restoring-view") as any;
const text = (el: any): string => inner(el).shadowRoot.textContent.replace(/\s+/g, " ").trim();
const buttons = (el: any): HTMLButtonElement[] => [
  ...inner(el).shadowRoot.querySelectorAll("button"),
];
const labels = (el: any) => buttons(el).map(b => b.textContent!.trim());
const note = (el: any) => inner(el).shadowRoot.querySelector(".note");
const fork = (el: any) => inner(el).shadowRoot.querySelector(".migration-card");
const failure = (el: any) => inner(el).shadowRoot.querySelector(".error")?.textContent.trim();
const marks = (el: any) => [...inner(el).shadowRoot.querySelectorAll("li")].map(li => li.className);
const calls = (cmd: string) => invokeMock.mock.calls.filter(([c]) => c === cmd);

async function mount(status: unknown): Promise<any> {
  const el: any = document.createElement("account-status-view");
  el.status = status;
  document.body.appendChild(el);
  await settle(el);
  return el;
}

async function show(el: any, status: unknown) {
  el.status = status;
  await settle(el);
}

async function press(el: any, label: string) {
  const found = buttons(el).find(b => b.textContent!.trim() === label);
  if (!found) throw new Error(`no "${label}" button in: ${text(el)}`);
  found.click();
  await settle(el);
}

beforeEach(() => {
  invokeMock.mockReset().mockResolvedValue(undefined);
  localStorage.clear();
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("account-status-view: the old-copy check", () => {
  it("copycheck-01 shows the check running, with no action", async () => {
    const el = await mount(check("checking"));

    expect(text(el)).toBe(
      `${getCopy("checking-your-account")} ${getCopy("looking-for-newer-copy")}`
    );
    expect(labels(el)).toEqual([]);
  });

  it.each([
    ["behind", "old-copy-title", "old-copy-line", ["quit-unyt", "export-agent-key-ellipsis"]],
    ["conflict", "account-conflict-title", "account-conflict-line", ["quit-unyt", "check-again"]],
    [
      "behind_after_restore",
      "still-downloading-history",
      "quit-unyt-on-your-old-device",
      ["check-again", "quit-unyt"],
    ],
  ])("%s shows its title, its line and its actions", async (state, title, line, actions) => {
    const el = await mount(check(state, state === "behind_after_restore" ? 30 : null));

    expect(inner(el).shadowRoot.querySelector("h2").textContent.trim()).toBe(getCopy(title));
    expect(note(el).textContent.trim()).toBe(getCopy(line));
    expect(labels(el)).toEqual(actions.map(key => getCopy(key)));
    expect(inner(el).shadowRoot.activeElement).toBe(buttons(el)[0]);
  });

  it("Check again asks for another check, and Quit Unyt quits the app", async () => {
    const el = await mount(check("conflict"));

    await press(el, getCopy("check-again"));
    expect(calls("check_account_again")).toHaveLength(1);

    await press(el, getCopy("quit-unyt"));
    expect(calls("quit_app")).toHaveLength(1);
  });

  it("on Android offers no Quit Unyt, and keeps the way on", async () => {
    vi.stubGlobal("__unytPlatform", "android");
    const el = await mount(check("behind"));

    expect(labels(el)).toEqual([getCopy("export-agent-key-ellipsis")]);
  });

  it("Export Agent Key... on copycheck-02 opens the dialog over the card, which saves there and gives focus back", async () => {
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === "backup_status"
        ? { backed_up: false, has_passphrase: true }
        : { outcome: "saved", file_name: "unyt-agent-key-v1-2026-12-08.unytkey" }
    );
    const el = await mount(check("behind"));
    const modal = inner(el).shadowRoot.querySelector("agent-key-backup-modal");
    const dialog = () => modal.shadowRoot.querySelector("sl-dialog");
    expect(dialog()).toBeNull();

    await press(el, getCopy("export-agent-key-ellipsis"));
    await settle(modal);
    expect(dialog().getAttribute("label")).toBe(getCopy("export-agent-key-title"));
    const field = modal.shadowRoot.querySelector("sl-input");
    field.value = "correct horse";
    field.dispatchEvent(new CustomEvent("sl-input"));
    await modal.updateComplete;
    footerButton(modal, getCopy("save-backup")).click();
    await settle(modal);
    expect(calls("export_agent_key")).toEqual([
      ["export_agent_key", { passphrase: "correct horse" }],
    ]);
    expect(modal.shadowRoot.querySelector(".success").textContent).toContain(
      "unyt-agent-key-v1-2026-12-08.unytkey"
    );

    dialog().dispatchEvent(new CustomEvent("sl-after-hide"));
    await settle(el);
    expect(dialog()).toBeNull();
    expect(inner(el).shadowRoot.activeElement).toBe(buttons(el)[1]);
  });

  it("copycheck-04 counts down with each status, and Try again now checks at once", async () => {
    const el = await mount(check("unreachable", 30));
    expect(note(el).textContent.trim()).toBe("Trying again in 30 seconds.");

    await show(el, check("unreachable", 29));
    expect(note(el).textContent.trim()).toBe("Trying again in 29 seconds.");
    await show(el, check("unreachable", 1));
    expect(note(el).textContent.trim()).toBe("Trying again in 1 second.");
    expect(labels(el)).toEqual([getCopy("try-again-now"), getCopy("quit-unyt")]);

    await press(el, getCopy("try-again-now"));
    expect(calls("check_account_again")).toHaveLength(1);
  });
});

describe("account-status-view: the account restore", () => {
  it.each([
    ["joining", ["row done", "row active", "row pending", "row pending"]],
    ["downloading", ["row done", "row done", "row active", "row pending"]],
    ["checking", ["row done", "row done", "row done", "row active"]],
  ])("restoring-01 at %s marks every step before it done, with no action", async (step, rows) => {
    const el = await mount(restoring(step));

    expect(marks(el)).toEqual(rows);
    expect(labels(el)).toEqual([]);
  });

  it("restoring-02 asks after 2 minutes with no history back, and keep checking or a new wait gives 2 minutes again", async () => {
    const el = await mount(restoring("downloading", 119));
    expect(fork(el)).toBeNull();

    await show(el, restoring("downloading", 120));
    expect(fork(el).textContent.replace(/\s+/g, " ").trim()).toBe(
      [
        fillCopy("restore-fork-question", { name: "HoloFuel" }),
        fillCopy("restore-no-history", { name: "HoloFuel" }),
        getCopy("migration-join-fresh"),
        getCopy("restore-check-again"),
        getCopy("restore-fork-explainer"),
      ].join(" ")
    );
    expect(inner(el).shadowRoot.activeElement).toBe(buttons(el)[1]);

    await press(el, getCopy("restore-check-again"));
    expect(fork(el)).toBeNull();
    await show(el, restoring("downloading", 239));
    expect(fork(el)).toBeNull();
    await show(el, restoring("downloading", 240));
    expect(labels(el)).toEqual([getCopy("migration-join-fresh"), getCopy("restore-check-again")]);

    await press(el, getCopy("restore-check-again"));
    await show(el, restoring("downloading", 0));
    await show(el, restoring("downloading", 120));
    expect(fork(el)).not.toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it.each([
    ["once the chain came back", restoring("downloading", 600, { chain_returned: true })],
    ["at another step", restoring("joining", 600)],
  ])("restoring-02 never asks %s", async (_, status) => {
    const el = await mount(status);
    expect(fork(el)).toBeNull();
  });

  it("restoring-02 names the network, as text, or this network before the name is known", async () => {
    const el = await mount(restoring("downloading", 120, { network_name: "<b>Test Net</b>" }));
    expect(fork(el).textContent).toContain(
      fillCopy("restore-no-history", { name: "<b>Test Net</b>" })
    );
    expect(fork(el).querySelector("b")).toBeNull();

    await show(el, restoring("downloading", 121, { network_name: null }));
    expect(fork(el).textContent).toContain(
      fillCopy("restore-fork-question", { name: getCopy("this-network") })
    );
  });

  it("I'm new, join fresh asks the backend to join fresh; its failure goes with keep checking", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    invokeMock.mockRejectedValue({ kind: "failed", message: "marker" });
    const el = await mount(restoring("downloading", 125));

    await press(el, getCopy("migration-join-fresh"));
    expect(calls("join_fresh_after_restore")).toHaveLength(1);
    expect(failure(el)).toBe(getCopy("account-action-failed"));

    await press(el, getCopy("restore-check-again"));
    await show(el, restoring("downloading", 245));
    expect(fork(el)).not.toBeNull();
    expect(failure(el)).toBeUndefined();
  });

  it("a join fresh refused because the history came back closes the card and says the restore goes on", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    invokeMock.mockRejectedValue({ kind: "history_returned", message: "chain returned" });
    const el = await mount(restoring("downloading", 125));

    await press(el, getCopy("migration-join-fresh"));
    await show(el, restoring("downloading", 400));
    expect(fork(el)).toBeNull();
    expect(failure(el)).toBeUndefined();
    expect(inner(el).shadowRoot.querySelector("[role=status]").textContent.trim()).toBe(
      getCopy("restore-history-returned")
    );

    await show(el, restoring("checking"));
    expect(inner(el).shadowRoot.querySelector("[role=status]")).toBeNull();
  });

  it.each([
    ["unreachable", "restore-failed-unreachable", ["try-again", "cancel-and-start-over"]],
    ["install", "restore-failed-install", ["try-again", "cancel-and-start-over"]],
    ["warranted", "restore-failed-warranted", ["cancel-and-start-over"]],
  ])("restoring-03 says why %s failed, with its actions", async (reason, line, actions) => {
    const el = await mount(failed(reason));

    expect(inner(el).shadowRoot.querySelector("[role=alert]").textContent.trim()).toBe(
      getCopy(line)
    );
    expect(labels(el)).toEqual(actions.map(key => getCopy(key)));
    expect(inner(el).shadowRoot.activeElement).toBe(buttons(el)[0]);
  });

  it("restoring-03 marks the step the restore was on; Try again retries, Cancel and start over abandons", async () => {
    const el = await mount(failed("unreachable"));
    expect(marks(el)).toEqual(["row done", "row failed", "row pending", "row pending"]);

    await show(el, restoring("downloading"));
    await show(el, failed("install"));
    expect(marks(el)).toEqual(["row done", "row done", "row failed", "row pending"]);

    await press(el, getCopy("try-again"));
    expect(calls("retry_account_restore")).toHaveLength(1);

    await press(el, getCopy("cancel-and-start-over"));
    expect(calls("abandon_account_restore")).toHaveLength(1);
  });

  it("a command that fails says so until its screen changes, and gives the actions back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    invokeMock.mockRejectedValue("not allowed");
    const el = await mount(failed("install"));

    await press(el, getCopy("try-again"));
    expect(failure(el)).toBe(getCopy("account-action-failed"));
    expect(buttons(el).every(b => !b.disabled)).toBe(true);
    expect(inner(el).shadowRoot.activeElement).toBe(buttons(el)[0]);

    await show(el, check("unreachable", 30));
    await press(el, getCopy("try-again-now"));
    await show(el, check("unreachable", 29));
    expect(failure(el)).toBe(getCopy("account-action-failed"));

    await show(el, check("checking"));
    await show(el, check("unreachable", 30));
    expect(failure(el)).toBeUndefined();
  });
});
