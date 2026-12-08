import { isDecimalText } from "../utils/decimal-text";

export const MAX_LINK_LENGTH = 2000;

const ACTIONS = ["pay", "request", "trade", "view", "agreement-pay", "agreement-request"] as const;
type Action = (typeof ACTIONS)[number];

export type Side =
  | { kind: "empty" }
  | { kind: "amounts"; amounts: { value: string; unit: string }[] }
  | { kind: "price"; value: string; currency: string; unit: string };

export type ParsedLink = { network: string } & (
  | { action: "pay" | "request"; to?: string; side: Side; memo?: string }
  | { action: "trade"; to?: string; give: Side; get: Side; memo?: string }
  | { action: "view"; transaction: string }
  | {
      action: "agreement-pay" | "agreement-request";
      agreement: string;
      role: string;
      side: Side;
      inputs: Map<string, unknown>;
    }
);

/** The link breaks a rule of the grammar. */
export type LinkProblem = { parameter: string; reason: string };

export type LinkParse = { link: ParsedLink } | { problem: LinkProblem };

const NAMES: Record<Action, readonly string[]> = {
  pay: ["to", "amount", "memo", "price", "unit"],
  request: ["to", "amount", "memo", "price", "unit"],
  trade: ["to", "give", "get", "memo", "give_price", "give_unit", "get_price", "get_unit"],
  view: ["transaction"],
  "agreement-pay": ["agreement", "role", "amount", "inputs", "price", "unit"],
  "agreement-request": ["agreement", "role", "amount", "inputs", "price", "unit"],
};
const REPEATS = new Set(["amount", "give", "get"]);

const hashOf = (prefix: string): RegExp => new RegExp(`^${prefix}[A-Za-z0-9_-]{48}$`);
const DNA_HASH = hashOf("uhC0k");
const AGENT_KEY = hashOf("uhCAk");
const ACTION_HASH = hashOf("uhCkk");
/** Characters other than controls that change the direction or the lines of the text around them. */
export const LAYOUT_CHARACTERS =
  "\\u061C\\u200E\\u200F\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069";
const UNSAFE_TEXT = new RegExp(
  `[\\u0000-\\u0009\\u000B-\\u001F\\u007F-\\u009F${LAYOUT_CHARACTERS}]`
);
const JSON_TOKEN = /[{}[\]:,]|"(?:[^"\\]|\\.)*"|[^\s{}[\]:,"]+/g;
const JSON_NUMBER = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;

class Refused {
  constructor(readonly problem: LinkProblem) {}
}

function refuse(parameter: string, reason: string): never {
  throw new Refused({ parameter, reason });
}

/** Reads a link in this build's scheme. An `https` link reaches the app only through the
 * Worker, which hands it on in the scheme. */
export function parseLink(text: string): LinkParse {
  try {
    return { link: readLink(text) };
  } catch (error) {
    if (error instanceof Refused) return { problem: error.problem };
    throw error;
  }
}

function readLink(text: string): ParsedLink {
  if (text.length > MAX_LINK_LENGTH) refuse("link", "too-long");
  const scheme = __DEEP_LINK_SCHEMES__.find(
    s => text.slice(0, s.length + 3).toLowerCase() === `${s.toLowerCase()}://`
  );
  if (scheme === undefined) refuse("scheme", "other-app");
  const rest = text.slice(scheme.length + 3);
  if (rest.includes("#")) refuse("fragment", "not-allowed");

  const [location, query = ""] = splitOnce(rest, "?");
  const [network, path] = splitOnce(location, "/");
  if (network.includes("@")) refuse("user", "not-allowed");
  if (network.includes(":")) refuse("port", "not-allowed");
  if (!DNA_HASH.test(network)) refuse("network", "bad-format");
  if (path === undefined) refuse("action", "missing");
  const [action, after] = splitOnce(path, "/");
  if (!isAction(action)) refuse("action", "unknown");
  if (after !== undefined) refuse("action", "path-after-action");

  const parameters = readParameters(query, NAMES[action]);
  switch (action) {
    case "pay":
    case "request":
      return {
        network,
        action,
        ...readTo(parameters),
        side: readSide(parameters, "amount", "price", "unit"),
        ...readMemo(parameters),
      };
    case "trade": {
      const give = readSide(parameters, "give", "give_price", "give_unit");
      const get = readSide(parameters, "get", "get_price", "get_unit");
      const given = new Set(unitsOf(give));
      if (unitsOf(get).some(unit => given.has(unit))) {
        refuse(get.kind === "price" ? "get_unit" : "get", "unit-on-both-sides");
      }
      return { network, action, ...readTo(parameters), give, get, ...readMemo(parameters) };
    }
    case "view":
      return { network, action, transaction: readHash(parameters, "transaction", ACTION_HASH) };
    case "agreement-pay":
    case "agreement-request":
      return {
        network,
        action,
        agreement: readHash(parameters, "agreement", ACTION_HASH),
        role: readRole(parameters),
        side: readSide(parameters, "amount", "price", "unit"),
        inputs: readInputs(parameters),
      };
  }
}

function splitOnce(text: string, separator: string): [string, string | undefined] {
  const at = text.indexOf(separator);
  return at === -1 ? [text, undefined] : [text.slice(0, at), text.slice(at + 1)];
}

function isAction(text: string): text is Action {
  return (ACTIONS as readonly string[]).includes(text);
}

function decode(text: string): string | null {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return null;
  }
}

function readParameters(query: string, names: readonly string[]): Map<string, string[]> {
  const read = new Map<string, string[]>();
  for (const pair of query.split("&")) {
    const [rawName, rawValue = ""] = splitOnce(pair, "=");
    const name = decode(rawName);
    if (name === null || !names.includes(name)) continue;
    const value = decode(rawValue) ?? refuse(name, "bad-encoding");
    const values = read.get(name) ?? [];
    if (values.length > 0 && !REPEATS.has(name)) refuse(name, "repeated");
    read.set(name, [...values, value]);
  }
  return read;
}

function readHash(parameters: Map<string, string[]>, name: string, format: RegExp): string {
  const value = parameters.get(name)?.[0] ?? refuse(name, "missing");
  if (!format.test(value)) refuse(name, "bad-format");
  return value;
}

function readTo(parameters: Map<string, string[]>): { to?: string } {
  return parameters.has("to") ? { to: readHash(parameters, "to", AGENT_KEY) } : {};
}

function readMemo(parameters: Map<string, string[]>): { memo?: string } {
  const memo = parameters.get("memo")?.[0];
  if (memo === undefined) return {};
  if (UNSAFE_TEXT.test(memo)) refuse("memo", "bad-character");
  return { memo };
}

function readRole(parameters: Map<string, string[]>): string {
  const role = parameters.get("role")?.[0];
  if (!role) refuse("role", "missing");
  if (UNSAFE_TEXT.test(role)) refuse("role", "bad-character");
  if (role === "executor") refuse("role", "executor");
  return role;
}

function readSide(
  parameters: Map<string, string[]>,
  amountName: string,
  priceName: string,
  unitName: string
): Side {
  const amounts = parameters.get(amountName) ?? [];
  const price = parameters.get(priceName)?.[0];
  const unit = parameters.get(unitName)?.[0];
  if (price === undefined) {
    if (unit !== undefined) refuse(unitName, "without-price");
    if (amounts.length === 0) return { kind: "empty" };
    const read = amounts.map(amount => readQuantity(amount, amountName));
    if (new Set(read.map(amount => amount.unit)).size < read.length) {
      refuse(amountName, "unit-repeated");
    }
    return { kind: "amounts", amounts: read };
  }
  if (amounts.length > 0) refuse(amountName, "with-price");
  const { value, unit: currency } = readQuantity(price, priceName);
  if (unit === undefined) refuse(unitName, "missing");
  if (unit === "" || unit.includes(" ")) refuse(unitName, "bad-format");
  return { kind: "price", value, currency, unit };
}

function readQuantity(text: string, parameter: string): { value: string; unit: string } {
  const [value, unit] = splitOnce(text, " ");
  if (unit === undefined || unit === "" || unit.includes(" ")) refuse(parameter, "not-one-space");
  if (!isDecimalText(value)) refuse(parameter, "bad-number");
  if (!/[1-9]/.test(value)) refuse(parameter, "zero");
  return { value, unit };
}

function unitsOf(side: Side): string[] {
  switch (side.kind) {
    case "empty":
      return [];
    case "amounts":
      return side.amounts.map(amount => amount.unit);
    case "price":
      return [side.unit];
  }
}

function readInputs(parameters: Map<string, string[]>): Map<string, unknown> {
  const text = parameters.get("inputs")?.[0];
  if (text === undefined) return new Map();
  let inputs: unknown;
  try {
    inputs = JSON.parse(text);
  } catch {
    refuse("inputs", "not-json");
  }
  if (typeof inputs !== "object" || inputs === null || Array.isArray(inputs)) {
    refuse("inputs", "not-an-object");
  }
  checkJsonText(text);
  return new Map(Object.entries(inputs));
}

/** Reads the text that `JSON.parse` took for what the parse hides: it keeps the last of a key
 * that repeats in one object, and rounds a number to the nearest double. */
function checkJsonText(text: string): void {
  const objects: (Set<string> | null)[] = [];
  let atKey = false;
  for (const [token] of text.matchAll(JSON_TOKEN)) {
    const keys = objects[objects.length - 1] ?? null;
    switch (token[0]) {
      case "{":
        objects.push(new Set());
        atKey = true;
        break;
      case "[":
        objects.push(null);
        break;
      case "}":
      case "]":
        objects.pop();
        break;
      case ",":
        atKey = keys !== null;
        break;
      case '"': {
        const value: string = JSON.parse(token);
        if (UNSAFE_TEXT.test(value)) refuse("inputs", "bad-character");
        if (atKey && keys) {
          if (keys.has(value)) refuse("inputs", "repeated-key");
          keys.add(value);
        }
        atKey = false;
        break;
      }
      case ":":
      case "t":
      case "f":
      case "n":
        break;
      default:
        if (!readsBackAsWritten(token)) refuse("inputs", "inexact-number");
    }
  }
}

function readsBackAsWritten(text: string): boolean {
  const read = Number(text);
  return Number.isFinite(read) && decimalOf(text) === decimalOf(String(read));
}

/** A number as its significant digits and the power of ten of the last one: `120.50` is `1205e-1`. */
function decimalOf(text: string): string {
  const [, sign = "", whole = "", fraction = "", exponent = "0"] = JSON_NUMBER.exec(text) ?? [];
  const digits = `${whole}${fraction}`.replace(/^0+/, "");
  const significant = digits.replace(/0+$/, "");
  if (significant === "") return "0";
  const power = Number(exponent) - fraction.length + digits.length - significant.length;
  return `${sign}${significant}e${power}`;
}
