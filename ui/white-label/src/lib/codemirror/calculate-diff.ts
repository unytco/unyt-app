import { diffLines, type Change } from "diff";

export interface DiffLine {
  type: "added" | "removed" | "unchanged";
  content: string;
  lineNumber?: number;
}

export interface DiffResult {
  lines: DiffLine[];
  additions: number;
  deletions: number;
  unchanged: number;
}

/** Line-by-line diff; matches explorer `calculateDiff` for CodeMirror + summary stats. */
export function calculateDiff(oldText: string, newText: string): DiffResult {
  const changes: Change[] = diffLines(oldText || "", newText || "");
  const lines: DiffLine[] = [];
  let additions = 0;
  let deletions = 0;
  let unchanged = 0;

  changes.forEach(change => {
    const content = change.value;
    const splitLines = content.split("\n").filter((line, idx, arr) => {
      return idx < arr.length - 1 || line !== "";
    });

    if (change.added) {
      additions += splitLines.length;
      splitLines.forEach(line => lines.push({ type: "added", content: line }));
    } else if (change.removed) {
      deletions += splitLines.length;
      splitLines.forEach(line => lines.push({ type: "removed", content: line }));
    } else {
      unchanged += splitLines.length;
      splitLines.forEach(line => lines.push({ type: "unchanged", content: line }));
    }
  });

  return { lines, additions, deletions, unchanged };
}

export function diffResultToText(diffResult: DiffResult): string {
  return diffResult.lines
    .map(line => {
      switch (line.type) {
        case "added":
          return `+ ${line.content}`;
        case "removed":
          return `- ${line.content}`;
        case "unchanged":
          return `  ${line.content}`;
      }
    })
    .join("\n");
}
