import { fillCopy } from "../copy/copy";
import { formatTimeAgoShort } from "../utils/formatters";
import { MAX_SHEET_AGE_HOURS, type ValueProblem } from "./deep-link-amounts";
import { LAYOUT_CHARACTERS, MAX_LINK_LENGTH, type LinkProblem } from "./deep-link-grammar";

const QUOTE_LENGTH = 40;
const NOT_SHOWN_IN_QUOTE = new RegExp(`[\\u0000-\\u001F\\u007F-\\u009F${LAYOUT_CHARACTERS}]`, "g");

const VALUE_PROBLEM_COPY: Record<string, string> = {
  "unknown-unit": "link-unknown-unit",
  "ambiguous-unit": "link-ambiguous-unit",
  "unit-not-linkable": "link-unit-not-linkable",
  "unit-not-monetary": "link-unit-not-monetary",
  "unit-repeated": "link-unit-repeated",
  "unit-on-both-sides": "link-unit-on-both-sides",
  "bad-number": "link-bad-number",
  "too-many-decimals": "link-too-many-decimals",
  "no-price-table": "link-no-price-table",
  "currency-not-in-price-table": "link-currency-not-in-price-table",
  "bad-rate": "link-bad-rate",
  "no-unit-price": "link-no-unit-price",
  "bad-unit-price": "link-bad-unit-price",
  "already-ran": "link-already-ran",
  "unknown-role": "link-unknown-role",
  "wrong-role-kind": "link-wrong-role-kind",
  "not-your-role": "link-not-your-role",
  "no-invoice-input": "link-no-invoice-input",
  "not-an-input": "link-not-an-input",
  "wrong-type": "link-wrong-type",
  "agreement-not-public": "link-agreement-not-public",
  "input-not-linkable": "link-input-not-linkable",
};

/** Replaces control, direction and line separator characters, so a value from a link cannot hide, reorder or break the message text around it. */
export function quote(value: string): string {
  const characters = Array.from(value);
  const shown =
    characters.length > QUOTE_LENGTH ? `${characters.slice(0, QUOTE_LENGTH).join("")}…` : value;
  return shown.replace(NOT_SHOWN_IN_QUOTE, "\uFFFD");
}

export function linkProblemMessage({ parameter, reason }: LinkProblem): string {
  if (reason === "too-long") return fillCopy("link-too-long", { limit: String(MAX_LINK_LENGTH) });
  return fillCopy("link-not-valid", { parameter: quote(parameter) });
}

export function valueProblemMessage({ value, reason }: ValueProblem): string {
  if (reason === "price-table-too-old") {
    const ageMicros = Number(value);
    return fillCopy("link-price-table-too-old", {
      age: formatTimeAgoShort(new Date(Date.now() - ageMicros / 1000)),
      hours: String(MAX_SHEET_AGE_HOURS),
    });
  }
  return fillCopy(VALUE_PROBLEM_COPY[reason] ?? "link-value-not-usable", { value: quote(value) });
}
