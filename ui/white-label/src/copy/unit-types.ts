import { copy, getCopy } from "./copy";
import type { Locale } from "./locale-store";

const UNIT_TYPE_SCOPE = "unit-type.";

/** "MonetaryUnit" and "monetaryunit" both name the `monetary_unit` copy key. */
function normalizeKey(key: string): string {
  return key
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/([a-z])unit$/, "$1_unit");
}

function held(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(copy, key);
}

export function getUnitTypeCopy(key: string, locale?: Locale): string {
  for (const name of new Set([normalizeKey(key), key])) {
    const candidate = [`${UNIT_TYPE_SCOPE}${name}`, name].find(held);
    if (candidate) return getCopy(candidate, locale);
  }
  return key;
}
