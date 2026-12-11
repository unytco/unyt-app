import { describe, expect, it, vi } from "vitest";
import { fillCopy, getCopy } from "../../../copy/copy";

vi.mock("page", () => ({ default: vi.fn() }));

import "../history-view";

async function exportHistory(save: () => Promise<unknown>, el: any = null): Promise<any> {
  el ??= document.createElement("history-view");
  vi.spyOn(el, "ensureCSVExporterInitialized").mockResolvedValue(undefined);
  el.csvExporter = { downloadDetailedHistory: vi.fn(save) };
  await el.downloadDetailedHistory();
  return el;
}

describe("history-view: export", () => {
  it("names the file it saved", async () => {
    const el = await exportHistory(async () => ({ outcome: "saved", file_name: "history.csv" }));

    expect(el._toastVariant).toBe("success");
    expect(el._toastMessage[0]).toBe(fillCopy("file-saved", { file: "history.csv" }));
  });

  it("says nothing when the save is cancelled, and clears what the last export said", async () => {
    const el = await exportHistory(async () => ({ outcome: "saved", file_name: "history.csv" }));
    await exportHistory(async () => ({ outcome: "cancelled" }), el);

    expect(el._toastMessage).toBeFalsy();
  });

  it("asks for another folder when the file could not be written", async () => {
    const el = await exportHistory(async () => {
      throw { kind: "write", message: "read-only folder" };
    });

    expect(el._toastVariant).toBe("error");
    expect(el._toastMessage[0]).toBe(getCopy("file-not-saved-choose-folder"));
  });

  it("says the file was not saved when the save failed for another reason", async () => {
    const el = await exportHistory(async () => {
      throw { kind: "failed", message: "The save stopped" };
    });

    expect(el._toastMessage[0]).toBe(getCopy("file-not-saved"));
  });
});
