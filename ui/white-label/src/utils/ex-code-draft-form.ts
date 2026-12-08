import { getCopy } from "../copy/copy";
import type { ExCodeDraft } from "../services/db/code-template-db";
export type BuildExCodeDraftResult =
  | { ok: true; draft: ExCodeDraft }
  | { ok: false; error: [string, string] };

/**
 * Reads the create-template form from a shadow root or element (same selectors as code-template.makeCodeDraft).
 */
export function buildExCodeDraftFromForm(
  root: HTMLElement | ShadowRoot | DocumentFragment,
  getEditorValue?: (id: "editor0" | "editor1" | "editor2" | "editor3") => string
): BuildExCodeDraftResult {
  const titleInput = root.querySelector("#title-input") as { value?: string } | null;
  const title = titleInput?.value?.trim();
  if (!title) {
    return { ok: false, error: [getCopy("title-required"), "Title is required."] };
  }

  const runOnceToggle = root.querySelector("#run-once-toggle") as { checked?: boolean } | null;
  const aggregateToggle = root.querySelector("#aggregate-toggle") as { checked?: boolean } | null;
  const runOnce = !!runOnceToggle?.checked;
  const aggregate = !!aggregateToggle?.checked;

  const fromSlot = (id: "editor0" | "editor1" | "editor2" | "editor3") =>
    getEditorValue?.(id) ?? (root.querySelector(`#${id}`) as { value?: string } | null)?.value;

  const editor0Val = fromSlot("editor0");
  if (!editor0Val?.trim()) {
    return { ok: false, error: [getCopy("input-rules-required"), "Input rules is required."] };
  }

  const editor1Val = fromSlot("editor1");
  if (!editor1Val?.trim()) {
    return {
      ok: false,
      error: [getCopy("input-signature-required"), "Input Signature is required."],
    };
  }

  const editor2Val = fromSlot("editor2");
  if (!editor2Val?.trim()) {
    return {
      ok: false,
      error: [getCopy("execution-code-required"), "Execution Code is required."],
    };
  }

  const editor3Val = fromSlot("editor3");
  if (!editor3Val?.trim()) {
    return {
      ok: false,
      error: [getCopy("output-signature-required"), "Output Signature is required."],
    };
  }

  const description = (
    (root.querySelector("#template-description") as HTMLTextAreaElement | null)?.value || ""
  ).trim();

  const draft: ExCodeDraft = {
    title,
    agreement_definition_input: editor0Val || "",
    one_time_run: runOnce,
    aggregate_execution: aggregate,
    runtime_input_signature: editor1Val || "",
    execution_code: new TextEncoder().encode(editor2Val || ""),
    output_signature: editor3Val || "",
    tags: [],
  };
  if (description) {
    draft.description = description;
  }
  return { ok: true, draft };
}
