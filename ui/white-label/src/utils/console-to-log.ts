import { isTauri } from "@tauri-apps/api/core";
import { debug, error, info, warn } from "@tauri-apps/plugin-log";

type ConsoleLevel = "error" | "warn" | "info" | "log" | "debug";

const WRITERS: Record<ConsoleLevel, (message: string) => Promise<void>> = {
  error,
  warn,
  info,
  log: debug,
  debug,
};

const MAX_LINE_BYTES = 4096;
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;
const NAMED_ESCAPES: Record<string, string> = { "\n": "\\n", "\r": "\\r", "\t": "\\t" };
const encoder = new TextEncoder();
const lineBuffer = new Uint8Array(MAX_LINE_BYTES);

/** `JSON.stringify` writes an Error as `{}`. */
function keepErrors(_key: string, value: unknown): unknown {
  return value instanceof Error ? { name: value.name, message: value.message } : value;
}

function describe(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    if (value instanceof Error) {
      const head = String(value);
      const stack = value.stack ?? "";
      return stack.startsWith(head) ? stack : `${head} ${stack}`.trimEnd();
    }
    return JSON.stringify(value, keepErrors) ?? String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

export function logLine(args: unknown[]): string {
  const line = args
    .map(describe)
    .join(" ")
    .replace(
      CONTROL_CHARS,
      c => NAMED_ESCAPES[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`
    );
  // encodeInto stops before a character that does not fit, so the cut never splits one.
  const { read } = encoder.encodeInto(line, lineBuffer);
  return line.slice(0, read);
}

function write(level: ConsoleLevel, args: unknown[]) {
  // Reporting the failure on the console would forward it again.
  WRITERS[level](logLine(args)).catch(() => {});
}

export function forwardConsoleToLog(): void {
  if (!isTauri()) return;
  for (const level of Object.keys(WRITERS) as ConsoleLevel[]) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      original(...args);
      write(level, args);
    };
  }
  window.addEventListener("error", e => write("error", ["Uncaught", e.error ?? e.message]));
  window.addEventListener("unhandledrejection", e =>
    write("error", ["Unhandled rejection", e.reason])
  );
}

forwardConsoleToLog();
