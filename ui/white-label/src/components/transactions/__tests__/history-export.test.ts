import { describe, expect, it, vi } from "vitest";
import { fillCopy, getCopy } from "../../../copy/copy";
import { toUserError } from "../../../utils/formatters";

vi.mock("page", () => ({ default: vi.fn() }));

import "../history-view";

type Export = "downloadDetailedHistory" | "downloadASmartAgreementInteraction";

async function exportHistory(
  save: () => Promise<unknown>,
  el: any = null,
  which: Export = "downloadDetailedHistory"
): Promise<any> {
  el ??= document.createElement("history-view");
  vi.spyOn(el, "ensureCSVExporterInitialized").mockResolvedValue(undefined);
  el.csvExporter = { [which]: vi.fn(save) };
  await el[which]();
  return el;
}

const saved = async () => ({ outcome: "saved", file_name: "history.csv" });
const cancelled = async () => ({ outcome: "cancelled" });

describe("history-view: export", () => {
  it("names the file it saved", async () => {
    const el = await exportHistory(saved);

    expect(el._toastVariant).toBe("success");
    expect(el._toastMessage[0]).toBe(fillCopy("file-saved", { file: "history.csv" }));
  });

  it.each<Export>(["downloadDetailedHistory", "downloadASmartAgreementInteraction"])(
    "%s says nothing when the save is cancelled, and clears what the last export said",
    async which => {
      const el = await exportHistory(saved);
      await exportHistory(cancelled, el, which);

      expect(el._toastMessage).toBeFalsy();
    }
  );

  it("says once that there is nothing to export when the history holds nothing of the kind", async () => {
    const el = await exportHistory(async () => null);

    expect(el._toastVariant).toBe("error");
    expect(el._toastMessage).toEqual([getCopy("no-transaction-data-to-export"), ""]);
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

  it("says what went wrong when building the file failed", async () => {
    const failure = new Error("The units did not load");
    const el = await exportHistory(async () => {
      throw failure;
    });

    expect(el._toastVariant).toBe("error");
    expect(el._toastMessage).toEqual(toUserError(failure));
  });
});
