import type { Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";

export function diffHighlightExtension(): Extension {
  const addedLineDecoration = Decoration.line({ class: "cm-diff-added" });
  const removedLineDecoration = Decoration.line({ class: "cm-diff-removed" });

  function getLineDecoration(lineText: string) {
    if (lineText.startsWith("+ ")) return addedLineDecoration;
    if (lineText.startsWith("- ")) return removedLineDecoration;
    return null;
  }

  return ViewPlugin.fromClass(
    class {
      decorations: ReturnType<typeof Decoration.set>;
      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) this.decorations = this.build(update.view);
      }
      build(view: EditorView) {
        const decorations: { from: number; to: number; value: Decoration }[] = [];
        for (const { from } of view.viewportLineBlocks) {
          const line = view.state.doc.lineAt(from);
          const deco = getLineDecoration(line.text);
          if (deco) decorations.push(deco.range(line.from));
        }
        return Decoration.set(decorations, true);
      }
    },
    { decorations: (v: { decorations: ReturnType<typeof Decoration.set> }) => v.decorations }
  );
}

export const diffHighlightTheme = EditorView.baseTheme({
  ".cm-line.cm-diff-added": {
    backgroundColor: "var(--color-diff-added-bg, rgba(45, 164, 78, 0.35)) !important",
    borderLeft: "4px solid var(--color-diff-added-border, #34d399) !important",
  },
  ".cm-line.cm-diff-removed": {
    backgroundColor: "var(--color-diff-removed-bg, rgba(209, 36, 47, 0.35)) !important",
    borderLeft: "4px solid var(--color-diff-removed-border, #f87171) !important",
  },
});
