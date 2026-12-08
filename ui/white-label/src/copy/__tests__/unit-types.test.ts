import { describe, it, expect, afterEach } from "vitest";

import { getUnitTypeCopy } from "../unit-types";
import { copy, getCopy } from "../copy";
import { getLocale, setLocale, type Locale } from "../locale-store";
import type { UnytTypeName } from "../../types/lane";

const DECLARED_LOCALES: Locale[] = [
  "en-US",
  "ru-RU",
  "it-IT",
  "fr-FR",
  "de-DE",
  "es-ES",
  "tr-TR",
  "nl-NL",
];

const SCOPE = "unit-type.";

/** The scoped key each unit type reads. The resolver builds it from the type's name, so no
 * source file names it and no text scan can find it. A new variant fails to compile here. */
const SCOPED_KEY: Record<UnytTypeName, string> = {
  MonetaryUnit: "unit-type.monetary_unit",
  MeasurementUnit: "unit-type.measurement_unit",
  RatedUnit: "unit-type.rated_unit",
  NameableUnit: "unit-type.nameable_unit",
};
const UNIT_TYPE_NAMES = Object.keys(SCOPED_KEY) as UnytTypeName[];

describe("getUnitTypeCopy", () => {
  afterEach(() => {
    setLocale("en-US");
  });

  describe("the unit types the app can name", () => {
    it("reads each one through its own scoped key, in every locale", () => {
      const wrong: string[] = [];
      for (const name of UNIT_TYPE_NAMES) {
        for (const locale of DECLARED_LOCALES) {
          const value = getUnitTypeCopy(name, locale);
          const expected = getCopy(SCOPED_KEY[name], locale);
          if (value !== expected) wrong.push(`${name} → ${locale}: ${value} (want ${expected})`);
        }
      }

      expect(wrong).toEqual([]);
    });

    it("answers none of them with the key or the missing-copy placeholder", () => {
      const unresolved: string[] = [];
      for (const name of UNIT_TYPE_NAMES) {
        for (const locale of DECLARED_LOCALES) {
          const value = getUnitTypeCopy(name, locale);
          if (value === name || value === "---" || value === "") {
            unresolved.push(`${name} → ${locale}: ${value}`);
          }
        }
      }

      expect(unresolved).toEqual([]);
    });

    /** Pinned rather than compared, because every check that reads both sides out of the
     * table passes just as well when two of the four have been swapped. */
    it("names them in English", () => {
      expect(UNIT_TYPE_NAMES.map(name => getUnitTypeCopy(name, "en-US"))).toEqual([
        "Monetary",
        "Measurements",
        "Rated",
        "Nameable",
      ]);
    });

    it("tells the four apart within every locale", () => {
      for (const locale of DECLARED_LOCALES) {
        const labels = UNIT_TYPE_NAMES.map(name => getUnitTypeCopy(name, locale));

        expect(new Set(labels).size).toBe(UNIT_TYPE_NAMES.length);
      }
    });

    it("prefers the unit type's own wording over the shared label of the same name", () => {
      expect(getCopy("rated_unit", "en-US")).toBe("Rated Units");
      expect(getUnitTypeCopy("RatedUnit", "en-US")).not.toBe(getCopy("rated_unit", "en-US"));
    });
  });

  /** `src/__tests__/source-conventions.test.ts` exempts this scope, because nothing names a
   * key the resolver builds. This stands in for it. */
  it("holds a scoped key for each unit type and for nothing else", () => {
    const scoped = Object.keys(copy).filter(key => key.startsWith(SCOPE));

    expect(scoped.sort()).toEqual(Object.values(SCOPED_KEY).sort());
  });

  /** The wording this resolver owns, which the generic table guards cannot tell from a locale
   * slot left holding the English it was copied from. */
  it("answers no locale with the English it was translated from", () => {
    const untranslated: string[] = [];
    for (const key of Object.keys(copy)) {
      if (!key.startsWith(SCOPE)) continue;
      const named = key.slice(SCOPE.length);
      for (const locale of DECLARED_LOCALES) {
        if (locale === "en-US") continue;
        if (getUnitTypeCopy(named, locale) === getUnitTypeCopy(named, "en-US")) {
          untranslated.push(`${named} → ${locale}`);
        }
      }
    }

    expect(untranslated).toEqual([]);
  });

  describe("naming a key", () => {
    it("reads the same entry however the caller cased it", () => {
      const canonical = getUnitTypeCopy("monetary_unit", "fr-FR");

      expect(getUnitTypeCopy("MonetaryUnit", "fr-FR")).toBe(canonical);
      expect(getUnitTypeCopy("monetaryunit", "fr-FR")).toBe(canonical);
      expect(canonical).not.toBe("monetary_unit");
    });

    it("hands back an unknown key unchanged rather than a placeholder", () => {
      expect(getUnitTypeCopy("SomeUnitTypeWeDoNotShip", "de-DE")).toBe("SomeUnitTypeWeDoNotShip");
    });

    it("does not mistake an inherited property of the table for copy", () => {
      expect(getUnitTypeCopy("constructor", "de-DE")).toBe("constructor");
    });
  });

  describe("without an explicit locale", () => {
    it("follows the locale store", () => {
      setLocale("tr-TR");

      expect(getUnitTypeCopy("MeasurementUnit")).toBe(getCopy(SCOPED_KEY.MeasurementUnit, "tr-TR"));
      expect(getLocale()).toBe("tr-TR");
    });
  });
});

/**
 * `select-unit-type.ts` reads three strings per type straight from the table, so nothing above
 * sees them, and two types sharing a description would offer the same help text under both.
 */
describe("the unit type picker's own wording", () => {
  const PICKER_SUFFIXES = ["-label", "-description", "-help"];
  const PICKER_TYPES = ["monetary_unit", "measurement_unit", "rated_unit", "nameable_unit"];

  it.each(PICKER_SUFFIXES)("tells the four apart in every locale, for %s", suffix => {
    for (const locale of DECLARED_LOCALES) {
      const values = PICKER_TYPES.map(type => getCopy(`${type}${suffix}`, locale));

      expect(values).not.toContain("---");
      expect(new Set(values).size).toBe(PICKER_TYPES.length);
    }
  });
});
