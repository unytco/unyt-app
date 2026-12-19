import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "lit";
import { mockInvoke, resetTauriMocks, setTauriContext } from "../../__test-utils__/tauri-mock";

vi.mock("../../services/db/lane-db", () => ({ laneDB: {} }));
vi.mock("../../services/db/agreement-db", () => ({ agreementDB: {} }));
vi.mock("page", () => ({ default: vi.fn() }));

import { fillCopy, getCopy } from "../../copy/copy";
import { renderSaveNotice } from "../common/save-notice-alert";
import "../admin/lane-wizard/lane-wizard";
import "../dev/agreement-wizard/agreement-wizard";

const DRAFT = { id: "draft-1", name: "Rides" };

afterEach(() => {
  resetTauriMocks();
  setTauriContext(false);
  vi.useRealTimers();
});

describe.each([
  ["lane-wizard", "lane-design"],
  ["agreement-wizard", "agreement-design"],
])("%s: saving the draft as JSON", (tag, prefix) => {
  async function saveDraft(outcome: () => Promise<unknown>, el: any = null): Promise<any> {
    setTauriContext(true);
    mockInvoke.mockImplementation(outcome);
    el ??= Object.assign(document.createElement(tag), { draft: DRAFT });
    await el.downloadJson();
    return el;
  }

  it("asks where to save it, offering today's name, and names the file it saved", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 19, 12) });
    const el = await saveDraft(async () => ({ outcome: "saved", file_name: "my-draft.json" }));

    expect(mockInvoke).toHaveBeenCalledWith("save_text_file", {
      fileName: `${prefix}-2026-12-19.json`,
      contents: JSON.stringify(DRAFT, null, 2),
    });
    expect(el._saveNotice).toEqual({
      variant: "success",
      message: [fillCopy("file-saved", { file: "my-draft.json" }), ""],
    });
  });

  it("says nothing when the save is cancelled, and clears what the last save said", async () => {
    const el = await saveDraft(async () => ({ outcome: "saved", file_name: "my-draft.json" }));
    await saveDraft(async () => ({ outcome: "cancelled" }), el);

    expect(el._saveNotice).toBeNull();
  });

  it("asks for another folder when the file could not be written", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const el = await saveDraft(async () => {
      throw { kind: "write", message: "read-only folder" };
    });

    expect(el._saveNotice).toEqual({
      variant: "error",
      message: [getCopy("file-not-saved-choose-folder"), ""],
    });
  });
});

it("shows a save's notice in view inside the dialog it was saved from, and hides it when dismissed", () => {
  const dialog = document.createElement("div");
  const dismiss = vi.fn();
  render(
    renderSaveNotice({ variant: "success", message: ["Saved my-draft.json", ""] }, dismiss),
    dialog
  );

  const notice = dialog.querySelector<HTMLElement & { variant: string }>(
    '[data-testid="unyt-save-notice"]'
  )!;
  expect(notice.textContent).toContain("Saved my-draft.json");
  expect(notice.getAttribute("variant")).toBe("success");
  const frame = dialog.querySelector<HTMLElement>('[data-testid="unyt-save-notice-frame"]')!;
  expect(frame.contains(notice)).toBe(true);
  expect(frame.style.position).toBe("sticky");
  expect(frame.style.flexShrink).toBe("0");
  notice.dispatchEvent(new Event("sl-after-hide"));
  expect(dismiss).toHaveBeenCalledOnce();

  render(renderSaveNotice(null, dismiss), dialog);
  expect(dialog.querySelector('[data-testid="unyt-save-notice-frame"]')).toBeNull();
});
