import { describe, it, expect } from "vitest";
import { productionSources } from "./production-sources";

/**
 * The screens a first run meets before the app is usable render no bare English.
 *
 * Every string a user reads on the boot, keystore, identity, join and network screens
 * goes through `getCopy`, so choosing a language changes what the first screen says.
 * The rule is read off the tree rather than off a list of files, so the next screen
 * added to `components/runtime` or `components/network`, or pulled in by one of them,
 * is scanned the day it lands.
 *
 * What it cannot see: a key built at runtime, a string the backend hands back (a Rust
 * or Holochain error reaches these screens verbatim through `e.message`), and a single
 * word assigned to a state property rather than rendered inline. It reads the closure of
 * the two directories, which today is exactly the files in them: a screen added in a
 * third directory is covered only once one of these imports it.
 */

/** Without the `../` prefix, so imports resolve plainly. */
const BY_PATH = new Map(
  productionSources.map(([path, source]) => [path.replace(/^\.\.\//, ""), source])
);

/** The directories a first-run screen lives in. A new one lands in one of these. */
const FIRST_RUN_DIRECTORIES = ["components/runtime/", "components/network/"];

function resolveImport(from: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const segments = from.split("/").slice(0, -1).concat(specifier.split("/"));
  const stack: string[] = [];
  for (const segment of segments) {
    if (segment === "." || segment === "") continue;
    if (segment === "..") stack.pop();
    else stack.push(segment);
  }
  const base = stack.join("/");
  for (const candidate of [base, `${base}.ts`, `${base}/index.ts`]) {
    if (BY_PATH.has(candidate)) return candidate;
  }
  return null;
}

const IMPORT_SPECIFIER = /(?:^|\n)\s*import\s+(?:[\s\S]*?\sfrom\s+)?["']([^"']+)["']/g;

/** The first-run directories plus every component they reach, however deep. */
function firstRunPath(): string[] {
  const reached = new Set(
    [...BY_PATH.keys()].filter(path => FIRST_RUN_DIRECTORIES.some(dir => path.startsWith(dir)))
  );
  const queue = [...reached];
  while (queue.length > 0) {
    const path = queue.shift()!;
    for (const match of BY_PATH.get(path)!.matchAll(IMPORT_SPECIFIER)) {
      const target = resolveImport(path, match[1]!);
      if (target && target.startsWith("components/") && !reached.has(target)) {
        reached.add(target);
        queue.push(target);
      }
    }
  }
  return [...reached].sort();
}

// ── Reading one component for the strings it renders ────────────────────────────

const LETTER = /[A-Za-z]/;
/** Stands where a ${} expression sat, so a tag split across one still reads as a tag. */
const EXPRESSION = "\u0000";
/** The attributes a user reads. `name`, `class`, `variant` and friends are machinery. */
const VISIBLE_ATTRIBUTE =
  /\b(placeholder|title|aria-label|label|content|alt)=("([^"]*)"|'([^']*)')/g;
const HTML_ENTITY = /&[#\w]+;/g;
const LETTERS_ONLY = /[^A-Za-z]/g;
/** Letters, an apostrophe and trailing punctuation: a word of prose, not an identifier. */
const PLAIN_WORD = /^[A-Za-z][A-Za-z'’]*[.,:;!?)"'’]*$/;

/**
 * Two plain words in a row, one of them three letters or longer. A lone word, words
 * joined by `-` or `_` (a class name), and a unit format like `5m 03s` are tokens.
 */
export function isProse(value: string): boolean {
  const words = value.split(/[\s\u0000]+/).filter(Boolean);
  return words.some(
    (word, i) =>
      i > 0 &&
      PLAIN_WORD.test(word) &&
      PLAIN_WORD.test(words[i - 1]!) &&
      Math.max(
        word.replace(LETTERS_ONLY, "").length,
        words[i - 1]!.replace(LETTERS_ONLY, "").length
      ) >= 3
  );
}

/**
 * Prose, a Title Case or sentence opening, or a trailing ellipsis. A value carrying no
 * lower case letter is punctuation or an acronym such as `DNA:`, which reads the same
 * in every locale.
 */
export function readsAsCopy(value: string): boolean {
  if (!/[a-z]/.test(value)) return false;
  return isProse(value) || /^[A-Z]/.test(value) || /(\.\.\.|…)$/.test(value);
}

interface Literal {
  value: string;
  console: boolean;
  exempt: boolean;
  tag: string;
  rendered: boolean;
}

/**
 * Walks the source once, tracking which construct the cursor is inside, so a quote in a
 * css`` block, a `//` in a URL and a nested html`` inside a ternary each read correctly.
 * Returns the markup of every html`` template and every string and template literal.
 */
function scan(source: string): { markups: string[]; literals: Literal[] } {
  interface Template {
    tag: string;
    chunks: string[];
    expression: { depth: number } | null;
  }
  const templates: Template[] = [];
  const markups: string[] = [];
  const literals: Literal[] = [];
  /** One frame per open paren or brace, carrying whether a console call encloses it. */
  const calls: boolean[] = [];
  const inConsole = () => calls.some(Boolean);
  /** Inside a ${} of an html`` template: a rendering position. */
  const rendered = () => templates.some(t => t.tag === "html" && t.expression);

  const before = (index: number, pattern: RegExp) =>
    pattern.test(source.slice(Math.max(0, index - 40), index));

  let i = 0;
  while (i < source.length) {
    const top = templates[templates.length - 1];
    const text = top && !top.expression ? top : null;
    const c = source[i]!;

    if (text) {
      if (c === "\\") {
        text.chunks[text.chunks.length - 1] += source[i + 1] ?? "";
        i += 2;
      } else if (c === "$" && source[i + 1] === "{") {
        text.chunks.push("");
        text.expression = { depth: 0 };
        i += 2;
      } else if (c === "`") {
        templates.pop();
        const markup = text.chunks.join(EXPRESSION);
        if (text.tag === "html") markups.push(markup);
        else
          literals.push({
            value: markup,
            console: inConsole(),
            exempt: false,
            tag: text.tag,
            rendered: rendered(),
          });
        i++;
      } else {
        text.chunks[text.chunks.length - 1] += c;
        i++;
      }
      continue;
    }

    if (c === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const start = i++;
      let value = "";
      while (i < source.length && source[i] !== c) {
        if (source[i] === "\\") {
          value += source[i + 1] ?? "";
          i += 2;
        } else value += source[i++];
      }
      i++;
      literals.push({
        value,
        console: inConsole(),
        // `context:` names a copied value for a log reader; `e.key === "Enter"` names a
        // keyboard key. Neither is ever rendered.
        exempt: before(start, /\bcontext:\s*$/) || before(start, /\.(key|code)\s*[=!]==?\s*$/),
        tag: "",
        rendered: rendered(),
      });
      continue;
    }
    if (c === "`") {
      templates.push({
        tag: (/([A-Za-z_$][\w$]*)\s*$/.exec(source.slice(Math.max(0, i - 40), i)) ?? [])[1] ?? "",
        chunks: [""],
        expression: null,
      });
      i++;
      continue;
    }
    if (c === "(" || c === "{") {
      if (top?.expression) top.expression.depth++;
      calls.push(before(i, /console\s*\.\s*\w+\s*$/));
      i++;
      continue;
    }
    if (c === ")" || c === "}") {
      if (top?.expression) {
        if (top.expression.depth === 0 && c === "}") {
          top.expression = null;
          i++;
          continue;
        }
        top.expression.depth--;
      }
      calls.pop();
      i++;
      continue;
    }
    i++;
  }
  return { markups, literals };
}

/** The text nodes of one html`` markup: tags, entities and expressions removed. */
function textNodes(markup: string): string[] {
  return markup
    .replace(/<[^<>]*>/g, "\n")
    .replace(HTML_ENTITY, " ")
    .split("\n")
    .map(node => node.split(EXPRESSION).join(" ").trim())
    .filter(node => LETTER.test(node));
}

/**
 * Literal text in the attributes a user reads, from the tags of one markup. An attribute
 * that mixes literal text with a ${} is read in its literal pieces rather than skipped,
 * because `placeholder="Enter your ${kind} code"` is as bare as a whole literal is.
 */
function visibleAttributes(markup: string): string[] {
  return (markup.match(/<[^<>]*>/g) ?? []).flatMap(tag =>
    [...tag.matchAll(VISIBLE_ATTRIBUTE)]
      .flatMap(match => (match[3] ?? match[4]!).split(EXPRESSION))
      .filter(readsAsCopy)
  );
}

/** A comment renders nothing, so markup inside one is not copy this rule reaches. */
const withoutHtmlComments = (source: string) => source.replace(/<!--[\s\S]*?-->/g, " ");

/** Every string in one component that a user would read, unless it goes through copy. */
export function bareLiterals(source: string): string[] {
  const { markups, literals } = scan(withoutHtmlComments(source));
  const bare = markups.flatMap(markup => [...textNodes(markup), ...visibleAttributes(markup)]);
  for (const literal of literals) {
    if (literal.console || literal.exempt || literal.tag === "css") continue;
    if (literal.rendered ? readsAsCopy(literal.value) : isProse(literal.value)) {
      bare.push(literal.value);
    }
  }
  return bare;
}

// ── The rule ───────────────────────────────────────────────────────────────────

/**
 * Strings on these screens that are not copy, each with why. A value here that the scan
 * no longer finds fails the test below, so the list cannot outlive what it excuses.
 */
const NOT_COPY: Record<string, string> = {
  "uhCAk...": "the opening characters of an agent key, showing the field's shape",
  [`${EXPRESSION} timed out`]:
    "a diagnostic Error naming the IPC command that hung; every screen that catches one renders copy instead",
};

const firstRun = firstRunPath();

describe("a first run reads in the language the user chose", () => {
  it("scans every screen in the first-run directories and what they pull in", () => {
    expect(firstRun.length).toBeGreaterThanOrEqual(13);
    expect(firstRun).toContain("components/runtime/runtime-boot-view.ts");
    expect(firstRun).toContain("components/network/network-dashboard.ts");
    expect(firstRun).toContain("components/runtime/joining-view.ts");
  });

  it("renders no string a user reads without going through the copy table", () => {
    const offenders = firstRun.flatMap(path =>
      bareLiterals(BY_PATH.get(path)!)
        .filter(value => !(value in NOT_COPY))
        .map(value => `${path}: ${JSON.stringify(value)}`)
    );

    expect(offenders).toEqual([]);
  });

  it("still finds every string the exception list excuses", () => {
    const found = new Set(firstRun.flatMap(path => bareLiterals(BY_PATH.get(path)!)));

    expect(Object.keys(NOT_COPY).filter(value => !found.has(value))).toEqual([]);
  });

  /** The rule is worth nothing if the scanner cannot see a bare string, so show it one. */
  it("catches a bare string in each place a screen can put one", () => {
    const screen = `
      import { html, css } from "lit";
      class Example {
        static styles = css\`.btn { font-family: "Segoe UI"; }\`;
        private _fail() {
          console.error("Failed to open the thing:", 1);
          this._error = "Could not reach the server.";
        }
        render() {
          return html\`
            <div class="btn btn-primary" title="Copy this value" aria-label='Close it'>
              Welcome back
              <input placeholder="Paste your \${this.kind} code here" />
              <button>\${this.busy ? "Joining..." : "Join"}</button>
            </div>
          \`;
        }
      }
    `;

    expect(bareLiterals(screen).sort()).toEqual([
      " code here",
      "Close it",
      "Copy this value",
      "Could not reach the server.",
      "Join",
      "Joining...",
      "Paste your ",
      "Welcome back",
    ]);
  });
});
