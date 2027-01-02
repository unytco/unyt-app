import { EXPIRATION_THRESHOLDS, EXPIRATION_COLORS } from "./config/expiration";
import { getLocale, subscribe as subscribeLocale } from "../copy/locale-store";
import type { Locale } from "../copy/locale-store";
import { getCopy } from "../copy/copy";
import { errorMessage, isConnectionError } from "../services/dht-retry";
import { getUnytTypeProperties } from "../types/lane";
import type { UnitDetail } from "../types/lane";
import numeral from "numeral";
import TimeAgo from "javascript-time-ago";
import en from "javascript-time-ago/locale/en";
import fr from "javascript-time-ago/locale/fr";
import ru from "javascript-time-ago/locale/ru";
import it from "javascript-time-ago/locale/it";
import de from "javascript-time-ago/locale/de";
import es from "javascript-time-ago/locale/es";
import tr from "javascript-time-ago/locale/tr";
import nl from "javascript-time-ago/locale/nl";

// Initialize TimeAgo with supported locales
TimeAgo.addDefaultLocale(en);
TimeAgo.addLocale(fr);
TimeAgo.addLocale(ru);
TimeAgo.addLocale(it);
TimeAgo.addLocale(de);
TimeAgo.addLocale(es);
TimeAgo.addLocale(tr);
TimeAgo.addLocale(nl);

// ---------------------------------------------------------------------------
// Numeral.js locale setup
// ---------------------------------------------------------------------------

const NUMERAL_LOCALE_MAP: Record<Locale, string> = {
  "en-US": "en",
  "de-DE": "de",
  "fr-FR": "fr",
  "it-IT": "it",
  "es-ES": "es",
  "ru-RU": "ru",
  "tr-TR": "tr",
  "nl-NL": "nl",
};

const LOCALE_CONFIGS: Record<
  string,
  {
    delimiters: { thousands: string; decimal: string };
    abbreviations: { thousand: string; million: string; billion: string; trillion: string };
    ordinal: (n: number) => string;
    currency: { symbol: string };
  }
> = {
  de: {
    delimiters: { thousands: ".", decimal: "," },
    abbreviations: { thousand: "k", million: "m", billion: "b", trillion: "t" },
    ordinal: () => ".",
    currency: { symbol: "€" },
  },
  fr: {
    delimiters: { thousands: " ", decimal: "," },
    abbreviations: { thousand: "k", million: "m", billion: "b", trillion: "t" },
    ordinal: n => (n === 1 ? "er" : "ème"),
    currency: { symbol: "€" },
  },
  it: {
    delimiters: { thousands: ".", decimal: "," },
    abbreviations: { thousand: "k", million: "m", billion: "b", trillion: "t" },
    ordinal: () => "°",
    currency: { symbol: "€" },
  },
  es: {
    delimiters: { thousands: ".", decimal: "," },
    abbreviations: { thousand: "k", million: "m", billion: "b", trillion: "t" },
    ordinal: () => "°",
    currency: { symbol: "€" },
  },
  ru: {
    delimiters: { thousands: " ", decimal: "," },
    abbreviations: { thousand: "тыс", million: "млн", billion: "млрд", trillion: "трлн" },
    ordinal: () => ".",
    currency: { symbol: "₽" },
  },
  tr: {
    delimiters: { thousands: ".", decimal: "," },
    abbreviations: { thousand: "b", million: "mn", billion: "mr", trillion: "t" },
    ordinal: () => ".",
    currency: { symbol: "₺" },
  },
  nl: {
    delimiters: { thousands: ".", decimal: "," },
    abbreviations: { thousand: "k", million: "mln", billion: "mld", trillion: "bln" },
    ordinal: () => "e",
    currency: { symbol: "€" },
  },
};

let _numeralInitialized = false;

/** Register all supported locales with numeral and activate the current one. */
export function initNumeralLocale(): void {
  if (!_numeralInitialized) {
    for (const [key, cfg] of Object.entries(LOCALE_CONFIGS)) {
      numeral.register("locale", key, cfg);
    }
    _numeralInitialized = true;
    subscribeLocale(locale => {
      const numeralKey = NUMERAL_LOCALE_MAP[locale] || "en";
      numeral.locale(numeralKey);
    });
  }
}

function _ensureNumeralLocale(): void {
  if (!_numeralInitialized) initNumeralLocale();
}

/**
 * Format a number with locale-appropriate separators: rounded to `precision` decimals when one
 * is given, otherwise the value's own decimals with trailing zeros trimmed.
 * A string is read as a double, so an amount carrying more digits than one holds needs
 * formatNumberExact instead.
 */
export function formatNumber(value: string | number, precision?: number): string {
  const num = typeof value === "string" ? parseFloat(value) : value;
  if (!Number.isFinite(num)) return String(value);

  const plain = _toPlainDecimalString(num);
  // A unit's precision reaches here unvalidated from its DNA properties. Capped at the ceiling
  // `toFixed` itself imposes, because padding to an arbitrary one throws inside a render.
  const decimals =
    precision != null && precision >= 0
      ? Math.min(Math.trunc(precision), 100)
      : _decimalPlaces(plain);
  const formatted = formatNumberExact(_roundDecimalString(plain, decimals));
  return precision == null ? _trimTrailingDecimalZeros(formatted) : formatted;
}

/** The digits of `num` in plain decimal notation. `Number.prototype.toString` switches to
 * exponent form below 1e-6 and from 1e21 up, which no digit-by-digit reader can consume. */
function _toPlainDecimalString(num: number): string {
  const text = String(num);
  const exponential = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (!exponential) return text;
  const [, sign = "", whole = "", fraction = "", exponent = "0"] = exponential;
  const digits = whole + fraction;
  const point = whole.length + Number(exponent);
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return sign + digits + "0".repeat(point - digits.length);
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

function _decimalPlaces(plain: string): number {
  const point = plain.indexOf(".");
  return point === -1 ? 0 : plain.length - point - 1;
}

/** Round a plain decimal string to `decimals` places, reading the digits rather than scaling the
 * double so that no value is too small or too large. Ties go toward +Infinity. */
function _roundDecimalString(plain: string, decimals: number): string {
  const negative = plain.startsWith("-");
  const unsigned = negative ? plain.slice(1) : plain;
  const point = unsigned.indexOf(".");
  const whole = point === -1 ? unsigned : unsigned.slice(0, point);
  const fraction = point === -1 ? "" : unsigned.slice(point + 1);

  let digits: string;
  if (fraction.length <= decimals) {
    digits = whole + fraction.padEnd(decimals, "0");
  } else {
    const kept = whole + fraction.slice(0, decimals);
    digits = _roundsAwayFromZero(fraction.slice(decimals), negative)
      ? _incrementDigits(kept)
      : kept;
  }

  const wholeLength = digits.length - decimals;
  const rounded =
    decimals > 0 ? `${digits.slice(0, wholeLength)}.${digits.slice(wholeLength)}` : digits;
  return negative && /[1-9]/.test(digits) ? `-${rounded}` : rounded;
}

function _roundsAwayFromZero(dropped: string, negative: boolean): boolean {
  const [lead = "0"] = dropped;
  if (lead !== "5") return Number(lead) > 5;
  return /[1-9]/.test(dropped.slice(1)) || !negative;
}

function _incrementDigits(digits: string): string {
  const out = [...digits];
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i] === "9") {
      out[i] = "0";
      continue;
    }
    out[i] = String(Number(out[i]) + 1);
    return out.join("");
  }
  return `1${out.join("")}`;
}

/** Trim trailing zeros after the decimal separator (locale-aware). */
function _trimTrailingDecimalZeros(formatted: string): string {
  const locale = NUMERAL_LOCALE_MAP[getLocale()] || "en";
  const decSep = LOCALE_CONFIGS[locale]?.delimiters.decimal ?? ".";
  if (formatted.includes(decSep)) {
    return formatted.replace(new RegExp(`\\${decSep}?0+$`), "");
  }
  return formatted;
}

/**
 * Format a number for balance/amount display: only show decimals up to the last significant (non-zero) digit.
 * If maxDecimalPlaces is provided (e.g. from unit config), formats with that cap then trims trailing zeros.
 */
export function formatNumberSignificant(value: string | number, maxDecimalPlaces?: number): string {
  const formatted =
    maxDecimalPlaces != null && maxDecimalPlaces >= 0
      ? formatNumber(value, maxDecimalPlaces)
      : formatNumber(value);
  if (maxDecimalPlaces != null && maxDecimalPlaces > 0) {
    return _trimTrailingDecimalZeros(formatted);
  }
  return formatted;
}

/** Decimal separator for the current locale (for splitting formatted numbers). */
export function getDecimalSeparator(): string {
  const locale = NUMERAL_LOCALE_MAP[getLocale()] || "en";
  return LOCALE_CONFIGS[locale]?.delimiters.decimal ?? ".";
}

/** Thousands separator for the current locale. */
export function getThousandsSeparator(): string {
  const locale = NUMERAL_LOCALE_MAP[getLocale()] || "en";
  return LOCALE_CONFIGS[locale]?.delimiters.thousands ?? ",";
}

/**
 * Locale-format a numeric string using pure string manipulation.
 * Unlike formatNumber(), this never routes the value through a double,
 * so digits beyond a double's precision survive and nothing is rounded.
 */
export function formatNumberExact(value: string, precision?: number): string {
  if (!value) return "0";
  let truncated = value;
  if (precision != null) {
    const dot = value.indexOf(".");
    if (dot !== -1) {
      truncated = value.slice(0, dot + 1 + precision);
    }
  }
  const parts = truncated.split(".");
  const intPart = parts[0] ?? "0";
  const decPart = parts[1];
  const formatted = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, getThousandsSeparator());
  if (!decPart) return formatted;
  return formatted + getDecimalSeparator() + decPart;
}

/**
 * Split a formatted number string into integer and decimal parts for decimal-point alignment.
 * E.g. "9,998.5" -> { integerPart: "9,998", decimalPart: ".5" }; "2" -> { integerPart: "2", decimalPart: "" }.
 */
export function splitFormattedAmount(formatted: string): {
  integerPart: string;
  decimalPart: string;
} {
  const decSep = getDecimalSeparator();
  const i = formatted.indexOf(decSep);
  if (i === -1) {
    return { integerPart: formatted, decimalPart: "" };
  }
  return {
    integerPart: formatted.slice(0, i),
    decimalPart: decSep + formatted.slice(i + decSep.length),
  };
}

/**
 * If the formatted number exceeds maxChars, abbreviate with a `≈` prefix
 * (e.g. `≈100.23m`). The `≈` is omitted when the abbreviation is exact
 * (e.g. 10,000 → `10k`). Before abbreviating, tries a version with trailing
 * decimal zeros trimmed — if that fits, it's used as-is.
 * Returns both the display string and the full formatted value for tooltips.
 */
export function abbreviateNumber(
  value: string | number,
  maxChars: number,
  precision?: number
): { display: string; full: string; abbreviated: boolean } {
  const full = formatNumber(value, precision);
  if (full.length <= maxChars) {
    return { display: full, full, abbreviated: false };
  }

  _ensureNumeralLocale();
  const locale = NUMERAL_LOCALE_MAP[getLocale()] || "en";
  const decSep = LOCALE_CONFIGS[locale]?.delimiters.decimal ?? ".";

  let trimmed = full;
  if (trimmed.includes(decSep)) {
    trimmed = trimmed.replace(new RegExp(`\\${decSep}?0+$`), "");
  }
  if (trimmed.length <= maxChars) {
    return { display: trimmed, full, abbreviated: false };
  }

  const num = typeof value === "string" ? parseFloat(value) : value;
  if (!Number.isFinite(num)) return { display: full, full, abbreviated: false };

  // numeral only abbreviates from 1000 up, and it renders any value whose toString() is
  // exponential as the literal "NaN": a value under 1e-6, and 1e33 and up, where even its
  // trillion tier leaves an exponent.
  const abbreviable = Math.abs(num) >= 1000 && Math.abs(num) < 1e33;
  const abbr = abbreviable ? numeral(num).format("0.00a") : formatNumber(num, 2);
  let cleaned = abbr;
  if (cleaned.includes(decSep)) {
    cleaned = cleaned.replace(new RegExp(`\\${decSep}?0+(?=[a-zA-Zа-яА-Я]|$)`), "");
  }

  const parsedBack = numeral(cleaned).value();
  const prefix = parsedBack !== null && parsedBack === num ? "" : "≈";
  return { display: `${prefix}${cleaned}`, full, abbreviated: true };
}

/** Attempt JSON.parse; return the raw string on failure. */
export function parseOrRaw(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
}

export function isTimeoutError(error: unknown): boolean {
  // Holochain/Tauri errors arrive as Errors, bare strings, or plain {message}
  // objects — extract robustly, not only for Error instances.
  const raw =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : ((error as { message?: unknown } | null)?.message ?? "");
  if (typeof raw !== "string") return false;
  const msg = raw.toLowerCase();
  return (
    msg.includes("request timed out") ||
    msg.includes("zome call timeout") ||
    msg.includes("zome call stalled")
  );
}

/** The conductor may already hold this call, so a write may have landed and history is
 * worth checking. The queue's stall is out because the call never left the queue, so a
 * later lookalike in history would be credited to a write that was never made
 * ({@link isTimeoutError} keeps the stall, for retry decisions). A dropped connection is
 * out too: it may have committed, and its own copy says to check first. */
export function mayHaveCommitted(error: unknown): boolean {
  const msg = String(errorMessage(error)).toLowerCase();
  return msg.includes("request timed out") || msg.includes("zome call timeout");
}

/** The successor GlobalDefinition is not yet in effect at the DNA's `init` — its
 * open.rs wraps the inner "No Global Definition found for current timestamp" with
 * a "too-early install retries once one is in effect" hint. One home for that
 * DNA-error wording (the migration restore's retry classifier + the display map
 * below); takes an already-lowercased message. */
export function isNoGlobalDefinitionError(lowerCaseMessage: string): boolean {
  return (
    isTooEarlyInstallError(lowerCaseMessage) ||
    lowerCaseMessage.includes("no global definition found")
  );
}

/** The narrower half of the above: the DNA's `init` itself FAILED because no successor
 * GlobalDefinition was in effect, so the cell never opened and EVERY zome call on it
 * rejects. Distinct from a plain absence because it says nothing about whether a
 * definition exists — the read never ran. A caller that must not confuse "there is none"
 * with "I could not ask" has to test this FIRST: open.rs nests the plain absence wording
 * inside this error, so the two matchers overlap. Takes an already-lowercased message. */
export function isTooEarlyInstallError(lowerCaseMessage: string): boolean {
  return lowerCaseMessage.includes("too-early install");
}

/**
 * Holochain's `SourceChainError::HeadMoved`: the chain advanced between this call
 * reading its head and trying to flush, so the flush was rejected before writing
 * anything. This call committed nothing, unlike a timeout or a dropped connection,
 * where the call may still be running and may still land.
 *
 * That is not on its own a licence to tell someone to retry. The head moved because some
 * other write landed first, and from here there is no telling whether that write was an
 * earlier attempt at this same action. Hence copy that asks the reader to check first.
 *
 * The copy must also stay neutral about what was being written. This mapper is shared by
 * every write surface, code templates and admin definitions included, so wording that
 * names a transaction would be false on most of them.
 *
 * Deliberately narrower than "head has moved", which would also catch `ChcHeadMoved`.
 * That one needs the chain resynced with the chain head coordinator first.
 */
export function isSourceChainHeadMovedError(lowerCaseMessage: string): boolean {
  return lowerCaseMessage.includes("source chain head has moved");
}

const DESCRIBED_SEPARATELY = new Set(["name", "message", "stack"]);

/** JSON that cannot itself throw inside an error handler: cycles and BigInts,
 * which `JSON.stringify` rejects outright, are rendered instead of raised. */
function safeJson(value: unknown): string {
  const seen = new WeakSet<object>();
  try {
    return (
      JSON.stringify(value, (_key, entry) => {
        if (typeof entry === "bigint") return entry.toString();
        if (typeof entry === "object" && entry !== null) {
          if (seen.has(entry)) return "[circular]";
          seen.add(entry);
        }
        return entry;
      }) ?? String(value)
    );
  } catch {
    return String(value);
  }
}

/** A thrown value as text worth reading and pasting into a report: an Error's name,
 * message and stack, plus anything else hung on it. `JSON.stringify` cannot do this,
 * because `message` and `stack` are non-enumerable, so it renders every Error as `{}`.
 * Empty when the value carries nothing to say, so a caller can omit the detail
 * rather than show an empty one. */
export function describeThrown(error: unknown): string {
  if (error === null || error === undefined) return "";
  if (typeof error !== "object") return String(error);

  const thrown = error as Partial<Error> & Record<string, unknown>;
  const headline = thrown.message ? `${thrown.name || "Error"}: ${thrown.message}` : "";
  const stack = thrown.stack ? String(thrown.stack) : "";
  const parts: string[] = [];

  if (stack && headline && stack.startsWith(headline)) {
    parts.push(stack);
  } else {
    if (headline) parts.push(headline);
    if (stack) parts.push(stack);
  }

  const attached = Object.entries(thrown).filter(([key]) => !DESCRIBED_SEPARATELY.has(key));
  if (attached.length > 0) parts.push(safeJson(Object.fromEntries(attached)));

  return parts.join("\n");
}

export const extractErrorMessage = (error: any): [string, string] | false => {
  const extractQuotedSegmentAfterMarker = (message: string, marker: string): string | null => {
    const markerIndex = message.indexOf(marker);
    if (markerIndex === -1) return null;

    const afterMarker = message.slice(markerIndex + marker.length);
    const quotedMatch = afterMarker.match(/\\?"((?:\\.|[^"\\])*)\\?"/);
    if (!quotedMatch) return null;

    return quotedMatch[1]!.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  };

  // The connection went down under the call, which says nothing about whether the
  // conductor ran it. Ahead of the `instanceof Error` guard because direct mode rejects
  // through Tauri's `invoke`, which throws bare strings and plain `{ message }` objects:
  // inside the guard those reach the caller as the generic "an error occurred" instead of
  // the warning that the write may have landed. Ahead of the wording-based branches too,
  // whose copy all speaks to a verdict the DNA actually returned.
  if (isConnectionError(error)) {
    return [getCopy("connection-lost-mid-request"), describeThrown(error)];
  }

  if (error instanceof Error) {
    const lowerCaseMessage = error.message.toLowerCase();
    // handle known erros
    if (lowerCaseMessage.includes("error while accepting tx:")) {
      return [getCopy("error-accepting-tx"), describeThrown(error)];
    } else if (lowerCaseMessage.includes("no executors available for fee collection")) {
      return [getCopy("no-executors-available"), describeThrown(error)];
    } else if (lowerCaseMessage.includes("a mandatory record is missing, dht hash:")) {
      return [getCopy("mandatory-record-missing"), describeThrown(error)];
    } else if (
      lowerCaseMessage.includes(
        "source chain error: the commit could not be completed but may be retried"
      )
    ) {
      return [getCopy("commit-not-completed"), describeThrown(error)];
    } else if (isSourceChainHeadMovedError(lowerCaseMessage)) {
      return [getCopy("source-chain-head-moved"), describeThrown(error)];
    } else if (lowerCaseMessage.includes("error accepting transaction: file:")) {
      return ["There was an error accepting the transaction. Please retry.", describeThrown(error)];
    } else if (lowerCaseMessage.includes("request timed out")) {
      return [getCopy("request-timed-out"), describeThrown(error)];
    } else if (isNoGlobalDefinitionError(lowerCaseMessage)) {
      return [getCopy("no-global-definitions"), describeThrown(error)];
    } else if (lowerCaseMessage.includes("exceeds credit limit")) {
      return [getCopy("exceeds-credit-limit"), getCopy("exceeds-credit-limit-details")];
    } else if (lowerCaseMessage.includes("cannot transfer from credit")) {
      return [getCopy("insufficient-credits-transfer"), describeThrown(error)];
    }
    // Opposite verdicts: the timeout abandons a call the conductor already has, so it may
    // still commit; the stall drops one that never left the queue, so nothing ran.
    else if (lowerCaseMessage.includes("zome call timeout")) {
      return [getCopy("request-timed-out"), describeThrown(error)];
    } else if (lowerCaseMessage.includes("zome call stalled")) {
      return [getCopy("request-not-sent"), describeThrown(error)];
    }
    // {"name":"internal_error","message":"Source chain error: InvalidCommit error: Validation failed while committing: RAVE smart_agreement is already executed"}
    else if (lowerCaseMessage.includes("rave smart_agreement is already executed")) {
      return [getCopy("agreement-already-executed"), describeThrown(error)];
    }
    // {"name":"internal_error","message":"Wasm runtime error while working with Ribosome: RuntimeError: WasmError { file: \"crates/rave_engine/src/rhai_engine/mod.rs\", line: 210, error: Guest(\"Rhai Engine Execution Error: ErrorVariableNotFound(\\\"receiver\\\", 11:3)\") }"}
    else if (lowerCaseMessage.includes("rhai engine execution error:")) {
      if (error.message.includes("ErrorVariableNotFound")) {
        const extracted = error.message.match(/\\"([^"]+)\\"/);
        return [
          getCopy("input") + " '" + extracted?.[1] + "' " + getCopy("not-found-ending"),
          describeThrown(error),
        ];
      }

      // Error: internal_error: Wasm runtime error while working with Ribosome: RuntimeError: WasmError { file: "crates/rave_engine/src/rhai_engine/mod.rs", line: 210, error: Guest("
      // Rhai Engine Execution Error: ErrorRuntime(\"Invoice not paid - insufficient funds. Total Invoiced: 2, Total Available Spends: 1\", 78:5)") }
      else if (error.message.includes("ErrorRuntime")) {
        const extracted = error.message.match(/\\"([^"]+)\\"/);
        return [
          extracted?.[1]
            ? getCopy("execution-error") + ": " + extracted[1]
            : getCopy("runtime-error"),
          describeThrown(error),
        ];
      }

      // get text in between the last "Rhai Engine Execution Error:" and the next "}"
      // it can be a long string so we need to get the last "}"
      const endIdx = error.message.lastIndexOf("}");
      if (endIdx === -1) {
        return [getCopy("runtime-error"), describeThrown(error)];
      }
      const message = error.message.substring(
        error.message.lastIndexOf("Rhai Engine Execution Error:") + 28,
        endIdx
      );
      return [message, describeThrown(error)];
    }
    // Source chain error: InvalidCommit error: Validation failed while committing: RAVE input RAVEInput
    else if (
      lowerCaseMessage.includes("validation failed while committing: rave input raveinput")
    ) {
      return [getCopy("execution-failed"), describeThrown(error)];
    } else if (lowerCaseMessage.includes("validation failed while committing: invalid source")) {
      return [getCopy("invalid-source"), describeThrown(error)];
    }

    // Error: internal_error: Wasm runtime error while working with Ribosome: RuntimeError: WasmError { file: "crates/rave_engine/src/rhai_engine/mod.rs", line: 210, error: Guest("
    // Rhai Engine Execution Error: ErrorRuntime(\"Invoice not paid - insufficient funds. Total Invoiced: 2, Total Available Spends: 1\", 78:5)") }
    // handle unknown errors

    if (
      lowerCaseMessage.includes("already") &&
      (lowerCaseMessage.includes("executed") ||
        lowerCaseMessage.includes("accepted") ||
        lowerCaseMessage.includes("completed") ||
        lowerCaseMessage.includes("receipt") ||
        lowerCaseMessage.includes("committed"))
    ) {
      return [getCopy("transaction-already-completed"), describeThrown(error)];
    }

    const deserializedError = error.message.includes("Deserialize(");
    if (deserializedError) {
      return ["Invalid data format, please contact support.", describeThrown(error)];
    }

    const guestError = error.message.includes(`Guest(`);
    if (guestError) {
      const output =
        extractQuotedSegmentAfterMarker(error.message, "Guest(") ||
        error.message.substring(error.message.indexOf(`Guest(`) + 6);
      return [output, describeThrown(error)];
    }

    const wasmError = error.message.includes("WasmError {");
    if (wasmError) {
      const output = getCopy("wasm-host-error");
      console.error("Wasm error:", output);
      return [output, describeThrown(error)];
    }

    const hostError = error.message.includes(`Host(`);
    if (hostError) {
      const content =
        extractQuotedSegmentAfterMarker(error.message, "Host(") ||
        error.message.substring(error.message.indexOf(`Host(`) + 5);
      if (content.includes("A mandatory record is missing")) {
        return [getCopy("mandatory-record-missing-2"), describeThrown(error)];
      }
      return [getCopy("wasm-host-error"), describeThrown(error)];
    }

    return [error.message, describeThrown(error)];
  } else {
    return false;
  }
};

/**
 * Extract a user-friendly [message, details] tuple from any thrown error.
 * Wraps `extractErrorMessage` with a guaranteed fallback so callers never need
 * their own `|| [getCopy("error-occurred"), String(error)]` guard.
 */
export function toUserError(error: unknown): [string, string] {
  return extractErrorMessage(error) || [getCopy("error-occurred"), String(error)];
}

/** The line to show a person for whatever a caller hands a toast: a plain string,
 * the human half of an `extractErrorMessage` tuple, or nothing at all. */
export function toToastMessage(message: string | false | [string, string]): string {
  if (typeof message === "string") return message;
  return message ? message[0] : getCopy("error-occurred");
}

export const formatFullDateTime = (timestamp: number): string =>
  new Date(timestamp / 1000).toLocaleString(getLocale(), {
    dateStyle: "medium",
    timeStyle: "short",
    hourCycle: "h23",
  });

/**
 * Compact "5m ago" relative time via javascript-time-ago's `twitter` labels
 * (s/m/h/d), with a localized "ago" appended. The regex guards non-relative
 * outputs (e.g. "now") where the suffix doesn't belong.
 */
export const formatTimeAgoShort = (date: Date, locale: Locale = getLocale()): string => {
  let result = new TimeAgo(locale).format(date, "twitter");
  if (/^\d+[smhd]$/.test(result)) {
    result += ` ${getCopy("ago", locale)}`;
  }
  return result;
};

export const getRelativeTimeInfo = (
  timestamp: number
): { display: string; full: string; isRelative: boolean } => {
  const date = new Date(timestamp / 1000);
  const now = new Date();
  const diffInMs = now.getTime() - date.getTime();
  const diffInDays = diffInMs / (1000 * 60 * 60 * 24);
  const full = formatFullDateTime(timestamp);

  // Only use relative format for past dates within the last 30 days
  if (diffInMs >= 0 && diffInDays < 30) {
    return {
      display: formatTimeAgoShort(date),
      full,
      isRelative: true,
    };
  }

  return { display: full, full, isRelative: false };
};

export const formatDate = (timestamp: number): string => {
  return getRelativeTimeInfo(timestamp).display;
};

export const formatTimestamp = (timestamp: number, mobile = false) => {
  if (mobile) {
    // Convert microseconds to milliseconds by dividing by 1,000
    const ms = Math.floor(timestamp / 1_000);
    const date = new Date(ms);
    return date.toLocaleDateString(getLocale(), {
      month: "short",
      day: "numeric",
    });
  }
  return getRelativeTimeInfo(timestamp).display;
};

export const updateVersion = (version: string): string => {
  console.log("Current version:", version);
  const parts = version.split(".");
  if (parts.length < 3) {
    return version;
  }
  const major = parseInt(parts[0]!, 10);
  const minor = parseInt(parts[1]!, 10);
  const patch = parseInt(parts[2]!, 10) + 1;
  return `${major}.${minor}.${patch}`;
};

export function trimTrailingZeros(numStr: string): string {
  if (!numStr.includes(".")) return numStr;
  return numStr.replace(/\.?0+$/, "");
}

/** Compared as exact decimals, not floats, so an amount at the limit of a unit's precision is
 * never let through or held back by rounding. */
export function compareDecimals(a: string, b: string): number {
  const [aWhole = "", aFraction = ""] = a.split(".");
  const [bWhole = "", bFraction = ""] = b.split(".");
  const places = Math.max(aFraction.length, bFraction.length);
  const x = BigInt(aWhole + aFraction.padEnd(places, "0"));
  const y = BigInt(bWhole + bFraction.padEnd(places, "0"));
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * Precision-safe addition of decimal strings using BigInt scaling.
 * Avoids parseFloat entirely so no IEEE-754 noise is introduced.
 */
export function addDecimalStrings(...values: string[]): string {
  if (values.length === 0) return "0";
  let maxDp = 0;
  for (const v of values) {
    const dot = v.indexOf(".");
    if (dot !== -1) maxDp = Math.max(maxDp, v.length - dot - 1);
  }
  let total = BigInt(0);
  for (const v of values) {
    const dot = v.indexOf(".");
    const dp = dot === -1 ? 0 : v.length - dot - 1;
    const stripped = v.replace(".", "").replace(/^(-?)0+(?=\d)/, "$1");
    const scaled = stripped + "0".repeat(maxDp - dp);
    total += BigInt(scaled || "0");
  }
  const neg = total < 0n;
  let abs = (neg ? -total : total).toString();
  if (maxDp === 0) return neg ? `-${abs}` : abs;
  abs = abs.padStart(maxDp + 1, "0");
  const intPart = abs.slice(0, abs.length - maxDp) || "0";
  const decPart = abs.slice(abs.length - maxDp).replace(/0+$/, "");
  const result = decPart ? `${intPart}.${decPart}` : intPart;
  return neg ? `-${result}` : result;
}

export function unitByIndex(
  unitIndex: number | string,
  units: UnitDetail[] | undefined
): UnitDetail | undefined {
  return units?.find(u => u.index === Number(unitIndex));
}

export function unitSymbol(units: UnitDetail[] | undefined, unitIndex: number | string): string {
  return unitByIndex(unitIndex, units)?.unit_symbol || `Unit ${Number(unitIndex)}`;
}

/** Extract the precision (decimal places) configured for a unit, if available. */
export function getUnitPrecision(unit?: UnitDetail): number | undefined {
  if (!unit) return undefined;
  try {
    const props = getUnytTypeProperties(unit.unit_type);
    return "precision" in props ? (props as { precision: number }).precision : undefined;
  } catch {
    return undefined;
  }
}

export const formatAgreementType = (type: string): string => {
  return type
    .split("_")
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
};

export const getExpirationStyle = (expirationDate: number) => {
  const now = Date.now();
  const timeLeft = expirationDate - now;

  if (timeLeft < 0) {
    return { backgroundColor: EXPIRATION_COLORS.EXPIRED };
  }
  if (timeLeft < EXPIRATION_THRESHOLDS.CRITICAL) {
    return { backgroundColor: EXPIRATION_COLORS.CRITICAL };
  }
  if (timeLeft < EXPIRATION_THRESHOLDS.WARNING) {
    return { backgroundColor: EXPIRATION_COLORS.WARNING };
  }
  return {};
};

const TRUNCATE_FIRST = 0;
const TRUNCATE_LAST = 6;

/** Suffix-only format: `...<last 6>`. */
export const truncateHash = (hash: string, _chars = 4): string => {
  if (!hash) return "";
  return truncateHashProgressive(hash, 3 + TRUNCATE_LAST);
};

/** Compact form for narrow spaces: `...<last N>`. */
export const truncateHashCompact = (hash: string, chars = 6): string => {
  return truncateHashProgressive(hash, 3 + chars);
};

/**
 * Progressive truncation: expands based on maxChars.
 * - Min: `...` + last 1 char
 * - Grows right: `...` + last 2, 3, … up to last 6
 */
export const truncateHashProgressive = (hash: string, maxChars: number): string => {
  if (!hash) return "";
  const len = hash.length;
  if (len <= 6) return hash;
  if (len <= maxChars) return hash;
  if (maxChars < 4) return `...${hash.slice(-1)}`;
  const ellipsisPlusLast = 3 + TRUNCATE_LAST;
  if (maxChars < ellipsisPlusLast) {
    const lastN = Math.min(maxChars - 3, TRUNCATE_LAST, len);
    return `...${hash.slice(-lastN)}`;
  }
  const firstM = Math.min(maxChars - ellipsisPlusLast, TRUNCATE_FIRST, len);
  const lastPart = hash.slice(-TRUNCATE_LAST);
  if (firstM <= 0) return `...${lastPart}`;
  return `${hash.slice(0, firstM)}...${lastPart}`;
};
