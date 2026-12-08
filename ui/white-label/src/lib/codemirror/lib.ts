import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { rust } from "@codemirror/lang-rust";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { basicSetup } from "./basic-setup";
import { diffHighlightExtension, diffHighlightTheme } from "./diff-highlighting";

/** Token color palette stacked on top of `oneDark` for richer JSON / Rhai highlighting. */
const buildHighlightStyle = HighlightStyle.define([
  { tag: t.keyword, color: "#c678dd", fontWeight: "bold" },
  { tag: t.operator, color: "#56b6c2" },
  { tag: t.variableName, color: "#e06c75" },
  { tag: t.propertyName, color: "#e06c75", fontWeight: "bold" },
  { tag: t.string, color: "#98c379" },
  { tag: t.number, color: "#d19a66" },
  { tag: t.bool, color: "#d19a66", fontWeight: "bold" },
  { tag: t.null, color: "#d19a66" },
  { tag: t.comment, color: "#7f848e", fontStyle: "italic" },
  { tag: t.brace, color: "#abb2bf" },
  { tag: t.bracket, color: "#abb2bf" },
  { tag: t.punctuation, color: "#abb2bf" },
]);

export interface CodeMirrorOptions {
  value?: string;
  readOnly?: boolean;
  language?: string;
  enableDiffHighlight?: boolean;
  lineWrapping?: boolean;
}

function getLanguageSupport(lang: string) {
  const l = String(lang).toLowerCase();
  if (l === "json") return json();
  if (l === "javascript" || l === "js") return javascript();
  if (l === "rhai") return rust();
  return rust();
}

/**
 * CM6 factory: `basicSetup`, lang support, `oneDark`, stacked highlighter, then a small
 * `EditorView.theme` for transparent background and gutter color.
 *
 * Shadow-DOM note: CM6 auto-detects `view.root` via the parent's slotted ancestry. When the editor
 * host is a slotted child of another LitElement (e.g. `<unyt-code-block>`), CM6 picks the slot
 * owner's shadow root instead of the shadow root that actually contains the rendered `.cm-content`.
 * Because `oneDark`, the user theme, and `HighlightStyle` are adopted into `view.root`, this would
 * land them in the wrong shadow and produce an unstyled editor (gutter+content stacked, no syntax
 * colors). We force `root` to `element.getRootNode()` to keep them aligned.
 */
export function createCodeMirror(element: HTMLElement, options: CodeMirrorOptions = {}) {
  const {
    value = "",
    readOnly = false,
    language = "json",
    enableDiffHighlight = false,
    lineWrapping = false,
  } = options;

  const extensions: Extension[] = [
    basicSetup,
    getLanguageSupport(language),
    oneDark,
    syntaxHighlighting(buildHighlightStyle),
    EditorView.theme({
      "&": { backgroundColor: "transparent", height: "auto", width: "100%" },
      ".cm-scroller": { overflow: "auto" },
      ".cm-content": { width: "100%", overflowWrap: "anywhere" },
      ".cm-line": { whiteSpace: "pre-wrap", wordBreak: "break-all" },
      ".cm-gutters": {
        backgroundColor: "transparent",
        border: "none",
        color: "var(--sl-color-neutral-500, #64748b)",
      },
    }),
  ];

  if (enableDiffHighlight) {
    extensions.push(diffHighlightExtension());
    extensions.push(diffHighlightTheme);
  }

  if (readOnly) {
    extensions.push(EditorState.readOnly.of(true));
    extensions.push(EditorView.editable.of(false));
  }

  if (lineWrapping) {
    extensions.push(EditorView.lineWrapping);
  }

  const state = EditorState.create({ doc: value, extensions });
  const editorRoot = element.getRootNode() as Document | ShadowRoot;
  const view = new EditorView({ state, parent: element, root: editorRoot });

  return {
    destroy: () => view.destroy(),
    setValue: (val: string) =>
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: val } }),
    getValue: () => view.state.doc.toString(),
  };
}

export type CodeMirrorHandle = ReturnType<typeof createCodeMirror>;
