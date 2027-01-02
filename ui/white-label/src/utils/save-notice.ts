import { fillCopy, getCopy } from "../copy/copy";
import { commandErrorKind, type SaveOutcome } from "../types/runtime";
import { toUserError } from "./formatters";
import { saveTextFile } from "./platform";

export type SaveNotice = { variant: "success" | "error"; message: [string, string] };

export function savedNotice(saved: SaveOutcome): SaveNotice | null {
  if (saved.outcome === "cancelled") return null;
  return { variant: "success", message: [fillCopy("file-saved", { file: saved.file_name }), ""] };
}

/** A thrown Error comes from this side; anything else is the save command's own failure. */
export function saveFailedNotice(err: unknown): SaveNotice {
  if (err instanceof Error) return { variant: "error", message: toUserError(err) };
  if (commandErrorKind(err) === "write") {
    return { variant: "error", message: [getCopy("file-not-saved-choose-folder"), ""] };
  }
  return { variant: "error", message: [getCopy("file-not-saved"), ""] };
}

export async function exportJson(fileName: string, value: unknown): Promise<SaveNotice | null> {
  try {
    return savedNotice(
      await saveTextFile(fileName, JSON.stringify(value, null, 2), "application/json")
    );
  } catch (err) {
    console.error(`Failed to export ${fileName}:`, err);
    return saveFailedNotice(err);
  }
}
