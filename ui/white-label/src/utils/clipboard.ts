/**
 * Copy text to the system clipboard with built-in error handling.
 * Returns true on success, false on failure.
 */
export async function copyToClipboard(text: string, context = ""): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) {
    // Logged even when the fallback saves the copy: an async clipboard that is refusing
    // every write is otherwise undiagnosable, because nothing else reports it.
    console.warn(`[Clipboard] Failed to copy${context ? ` (${context})` : ""}:`, err);
    return copyBySelection(text);
  }
}

/**
 * Deprecated, and the only path left once `writeText` has refused. It clears the user's
 * selection and moves focus, so it runs nowhere else; its boolean is what keeps a genuine
 * refusal honest. It needs user activation, which an await may already have spent, so
 * treat it as a bonus rather than a guarantee.
 */
function copyBySelection(text: string): boolean {
  if (typeof document.execCommand !== "function") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  try {
    textarea.select();
    // `select()` skips a readonly element's contents on iOS; this selects them either way.
    textarea.setSelectionRange(0, text.length);
    return document.execCommand("copy") === true;
  } catch {
    return false;
  } finally {
    textarea.remove();
  }
}
