import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "lit";
import { mockInvoke, resetTauriMocks, setTauriContext } from "../../__test-utils__/tauri-mock";

const db = vi.hoisted(() => {
  const draft = {
    id: "draft-1",
    name: "Rides",
    description: "",
    themeColor: "#084fa2",
    currentStep: 1,
  };
  return {
    draft,
    laneDB: { getCurrentDraft: async () => draft, saveDraft: async () => {} },
    agreementDB: {
      getCurrentDraft: async () => null,
      createEmptyDraft: () => draft,
      saveDraft: async () => {},
    },
  };
});

vi.mock("../../services/db/lane-db", () => ({ laneDB: db.laneDB }));
vi.mock("../../services/db/agreement-db", () => ({ agreementDB: db.agreementDB }));
vi.mock("page", () => ({ default: vi.fn() }));

import { fillCopy, getCopy } from "../../copy/copy";
import { renderSaveNotice } from "../common/save-notice-alert";
import "../admin/lane-wizard/lane-wizard";
import "../dev/agreement-wizard/agreement-wizard";

afterEach(() => {
  document.body.replaceChildren();
  resetTauriMocks();
  setTauriContext(false);
  vi.useRealTimers();
});

describe.each([
  ["lane-wizard", "lane-design"],
  ["agreement-wizard", "agreement-design"],
])("%s: saving the draft as JSON", (tag, prefix) => {
  async function openWizard(): Promise<any> {
    const el: any = document.createElement(tag);
    document.body.append(el);
    await vi.waitFor(() => expect(el.draft === db.draft && !el.loading).toBe(true));
    return el;
  }

  async function saveDraft(el: any, outcome: () => Promise<unknown>): Promise<HTMLElement | null> {
    setTauriContext(true);
    mockInvoke.mockImplementation(outcome);
    await el.downloadJson();
    await el.updateComplete;
    return el.shadowRoot.querySelector('[data-testid="unyt-save-notice"]');
  }

  it("asks where to save it, offering today's name, and names the file it saved", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 19, 12) });
    const el = await openWizard();
    const notice = await saveDraft(el, async () => ({
      outcome: "saved",
      file_name: "my-draft.json",
    }));

    expect(mockInvoke).toHaveBeenCalledWith("save_text_file", {
      fileName: `${prefix}-2026-12-19.json`,
      contents: JSON.stringify(db.draft, null, 2),
    });
    expect(notice?.getAttribute("variant")).toBe("success");
    expect(notice?.textContent).toContain(fillCopy("file-saved", { file: "my-draft.json" }));
  });

  it("clears what the last save said while the next one asks where, and says nothing when it is cancelled", async () => {
    const el = await openWizard();
    await saveDraft(el, async () => ({ outcome: "saved", file_name: "my-draft.json" }));

    let whileAsking: Element | null | undefined;
    const notice = await saveDraft(el, async () => {
      await el.updateComplete;
      whileAsking = el.shadowRoot.querySelector('[data-testid="unyt-save-notice"]');
      return { outcome: "cancelled" };
    });
    expect(whileAsking).toBeNull();
    expect(notice).toBeNull();
  });

  it("asks for another folder when the file could not be written", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const el = await openWizard();
    const notice = await saveDraft(el, async () => {
      throw { kind: "write", message: "read-only folder" };
    });

    expect(notice?.getAttribute("variant")).toBe("danger");
    expect(notice?.textContent).toContain(getCopy("file-not-saved-choose-folder"));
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
