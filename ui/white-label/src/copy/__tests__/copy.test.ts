import { describe, it, expect, vi, afterEach } from "vitest";

// Hoisted spy so the vi.mock factory below can reference it. Mocking the
// locale store keeps the test deterministic (the real module reads
// localStorage / import.meta.env at load time) and lets each test drive
// what getLocale() returns.
const { getLocaleMock } = vi.hoisted(() => ({
  getLocaleMock: vi.fn(),
}));

vi.mock("../locale-store", () => ({
  getLocale: getLocaleMock,
}));

import { fillCopy, getCopy, copy } from "../copy";
import type { Locale } from "../locale-store";

// Mirrors the Locale union in locale-store.ts (and the list in
// exportCopyAsCSV) — a type union cannot be enumerated at runtime.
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

describe("getCopy", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("explicit locale", () => {
    it("returns that locale's string", () => {
      expect(getCopy("close", "de-DE")).toBe("Schließen");
      expect(getCopy("close", "ru-RU")).toBe("Закрыть");
      expect(getCopy("cancel", "tr-TR")).toBe("İptal");
    });

    it("does not consult the locale store", () => {
      getCopy("close", "es-ES");

      expect(getLocaleMock).not.toHaveBeenCalled();
    });
  });

  describe("undefined locale", () => {
    it("falls back to getLocale() from the locale store", () => {
      getLocaleMock.mockReturnValue("it-IT");

      expect(getCopy("close")).toBe("Chiudi");
      expect(getLocaleMock).toHaveBeenCalledTimes(1);
    });

    it("tracks the store across locale changes", () => {
      getLocaleMock.mockReturnValueOnce("fr-FR").mockReturnValueOnce("es-ES");

      expect(getCopy("cancel")).toBe("Annuler");
      expect(getCopy("cancel")).toBe("Cancelar");
    });
  });

  describe("missing key", () => {
    it('returns "---" by default', () => {
      expect(getCopy("definitely-not-a-real-key", "en-US")).toBe("---");
    });

    it("returns the key itself when fallbackToKey is true", () => {
      expect(getCopy("definitely-not-a-real-key", "en-US", true)).toBe("definitely-not-a-real-key");
    });

    it("applies the same fallback when the locale comes from the store", () => {
      getLocaleMock.mockReturnValue("de-DE");

      expect(getCopy("definitely-not-a-real-key")).toBe("---");
      expect(getCopy("definitely-not-a-real-key", undefined, true)).toBe(
        "definitely-not-a-real-key"
      );
    });
  });

  describe("locale missing for a key", () => {
    // No shipped key is missing a declared locale today (the consistency
    // suite below proves that), so simulate the gap with a locale outside
    // the table — e.g. a freshly added Locale variant whose translations
    // haven't landed yet.
    it("falls back to the en-US string for an explicit unknown locale", () => {
      expect(getCopy("close", "pt-BR" as Locale)).toBe("Close");
    });

    it("falls back to en-US when the store returns an unknown locale", () => {
      getLocaleMock.mockReturnValue("pt-BR" as Locale);

      expect(getCopy("loading")).toBe("Loading...");
    });

    it("still honors fallbackToKey when even en-US is absent", () => {
      expect(getCopy("definitely-not-a-real-key", "pt-BR" as Locale, true)).toBe(
        "definitely-not-a-real-key"
      );
    });
  });

  describe("fillCopy", () => {
    it("fills a slot with the value given", () => {
      getLocaleMock.mockReturnValue("en-US");

      expect(fillCopy("join-happ", { name: "Riverside" })).toBe("Join Riverside");
    });

    /**
     * The values are network names, which come from a joining service's response or from a
     * joining code someone pasted. `String.replace` would read `$&`, `` $` `` and `$1` in
     * a replacement as patterns and rewrite the sentence around them.
     */
    it("substitutes literally, whatever the value looks like", () => {
      getLocaleMock.mockReturnValue("en-US");

      expect(fillCopy("join-happ", { name: "Ridge $& Vale" })).toBe("Join Ridge $& Vale");
      expect(fillCopy("join-happ", { name: "A $` B" })).toBe("Join A $` B");
      expect(fillCopy("join-happ", { name: "$1 Collective" })).toBe("Join $1 Collective");
    });

    it("does not read a slot token inside a substituted value", () => {
      getLocaleMock.mockReturnValue("en-US");

      expect(fillCopy("join-happ", { name: "{name} Collective" })).toBe("Join {name} Collective");
    });

    /**
     * The component used to append the name after the string, which put it after the verb
     * in the two verb-final locales and broke the sentence. The slot is in the copy, so
     * each language places it where its own grammar needs it.
     */
    it("lets a language put the name somewhere other than last", () => {
      getLocaleMock.mockReturnValue("de-DE");
      expect(fillCopy("complete-verification-create", { name: "Riverside" })).toBe(
        'Schließen Sie die Überprüfung ab, um das Netzwerk "Riverside" zu erstellen.'
      );

      getLocaleMock.mockReturnValue("tr-TR");
      expect(fillCopy("complete-verification-create", { name: "Riverside" })).toBe(
        '"Riverside" ağını oluşturmak için doğrulamayı tamamlayın.'
      );
    });

    /**
     * The share dialog splits this one at its slot and renders the network's name between
     * the halves, in the network's own styling, so both halves have to carry something:
     * a locale that ends on the slot leaves the sentence without its full stop.
     */
    it("share-network-desc reads on both sides of its slot in every locale", () => {
      const broken: string[] = [];
      for (const locale of DECLARED_LOCALES) {
        const [before, after] = getCopy("share-network-desc", locale).split("{name}");
        if (!before?.trim() || !after?.trim()) broken.push(locale);
      }

      expect(broken).toEqual([]);
      expect(getCopy("share-network-desc", "en-US").replace("{name}", "Riverside")).toBe(
        "Share this code with others so they can join Riverside."
      );
    });

    /**
     * The join dialog fills these three with the network's name, or, when it does not know
     * one, with the `this-network` phrase, which is lower case in every locale. A slot at
     * the very front would render that phrase as the sentence's opening word. Keys whose
     * slot only ever takes a real name (`join-happ`) are free to open with it, and German
     * wants to. A quoted slot is fine anywhere: the quote opens the sentence.
     */
    const FALLS_BACK_TO_A_PHRASE = [
      "migration-checking",
      "migration-no-record",
      "migration-warranted-join",
    ];

    it("no translation filled with a fallback phrase opens with its slot", () => {
      const leading: string[] = [];
      for (const key of FALLS_BACK_TO_A_PHRASE) {
        for (const [locale, value] of Object.entries(copy[key]!)) {
          if (/^\{\w+\}/.test(value)) leading.push(`${key} → ${locale}: ${value}`);
        }
      }

      expect(leading).toEqual([]);
    });

    it("the fallback phrase itself is lower case, which is what that rule is about", () => {
      for (const locale of DECLARED_LOCALES) {
        const phrase = getCopy("this-network", locale);
        expect(phrase[0]).toBe(phrase[0]!.toLowerCase());
      }
    });

    it("every key carrying a slot carries it in all eight locales", () => {
      const missing: string[] = [];
      for (const [key, translations] of Object.entries(copy)) {
        const slots = [...(translations["en-US"] ?? "").matchAll(/\{(\w+)\}/g)].map(m => m[1]!);
        for (const slot of slots) {
          for (const locale of DECLARED_LOCALES) {
            if (!translations[locale]!.includes(`{${slot}}`)) missing.push(`${key} → ${locale}`);
          }
        }
      }

      expect(missing).toEqual([]);
    });
  });

  describe("copy table consistency", () => {
    it("every key carries an entry for every declared locale", () => {
      const missing: string[] = [];
      for (const [key, translations] of Object.entries(copy)) {
        for (const locale of DECLARED_LOCALES) {
          if (!(locale in translations)) missing.push(`${key} → ${locale}`);
        }
      }

      expect(missing).toEqual([]);
    });

    it("each locale's key set matches en-US exactly (no extra locales either)", () => {
      const declared = new Set<string>(DECLARED_LOCALES);
      const stray: string[] = [];
      for (const [key, translations] of Object.entries(copy)) {
        for (const locale of Object.keys(translations)) {
          if (!declared.has(locale)) stray.push(`${key} → ${locale}`);
        }
      }

      expect(stray).toEqual([]);
    });

    it("no translation is an empty string (getCopy's || would silently mask it)", () => {
      const empty: string[] = [];
      for (const [key, translations] of Object.entries(copy)) {
        for (const [locale, value] of Object.entries(translations)) {
          if (value === "") empty.push(`${key} → ${locale}`);
        }
      }

      expect(empty).toEqual([]);
    });

    // Product copy never joins clauses with a dash: it reads as machine-written.
    it("no translation joins clauses with a dash, in any locale", () => {
      const DASH_PUNCTUATION = /[—–]|--|(?:^|\s)-(?:\s|$)/;
      const offenders: string[] = [];
      for (const [key, translations] of Object.entries(copy)) {
        for (const [locale, value] of Object.entries(translations)) {
          if (DASH_PUNCTUATION.test(value)) offenders.push(`${key} → ${locale}: ${value}`);
        }
      }

      expect(offenders).toEqual([]);
    });

    /**
     * Letters and words that belong to exactly one of the eight locales, so finding
     * one under a different locale means that locale is holding another's text. Kept
     * to markers no other locale here can legitimately produce: a borrowed proper
     * noun would need adding as an exception rather than widening the set.
     */
    const FOREIGN_TO: Record<string, RegExp[]> = {
      "en-US": [/[şğı]/, /ß/, /[ñ¿¡]/, /\bVeuillez\b/, /\bBitte\b/],
      "ru-RU": [/[şğı]/, /ß/, /[ñ¿¡]/, /\bVeuillez\b/, /\bBitte\b/],
      "it-IT": [/[şğı]/, /ß/, /[ñ¿¡]/, /\bVeuillez\b/, /\bBitte\b/],
      "fr-FR": [/[şğı]/, /\bLütfen\b/, /ß/, /[ñ¿¡]/, /\bBitte\b/],
      "de-DE": [/[şğı]/, /\bLütfen\b/, /[ñ¿¡]/, /\bVeuillez\b/],
      "es-ES": [/[şğı]/, /\bLütfen\b/, /ß/, /\bVeuillez\b/, /\bBitte\b/],
      "tr-TR": [/ß/, /[ñ¿¡]/, /\bVeuillez\b/, /\bBitte\b/],
      "nl-NL": [/[şğı]/, /ß/, /[ñ¿¡]/, /\bVeuillez\b/, /\bBitte\b/],
    };

    it("no locale holds another locale's text", () => {
      const misplaced: string[] = [];
      for (const [key, translations] of Object.entries(copy)) {
        for (const [locale, value] of Object.entries(translations)) {
          const marker = FOREIGN_TO[locale]?.find(pattern => pattern.test(value));
          if (marker) misplaced.push(`${key} → ${locale} matched ${marker}: ${value}`);
        }
      }

      expect(misplaced).toEqual([]);
    });

    /**
     * The markers above only see a language's exclusive letters and words, which short
     * labels do not carry: fourteen keys shipped with their last four locales shifted one
     * position, and the marker check sees only the wordy ones. This asks the shape of that
     * defect directly. Each locale column is profiled by character trigram from the table
     * itself, which needs no word list and works on any script, and a key is flagged when
     * all four of its slots read more like the next locale round than like their own.
     *
     * The rotated columns are a small minority of a thousand keys, so each profile is
     * dominated by the text that does belong to it. Keys whose slots hold the same string
     * (a proper noun) score identically either way and are not flagged.
     */
    const ROTATED_FROM: Record<string, Locale> = {
      "fr-FR": "tr-TR",
      "de-DE": "fr-FR",
      "es-ES": "de-DE",
      "tr-TR": "es-ES",
    };
    const ROTATION_SLOTS = Object.keys(ROTATED_FROM) as Locale[];

    function trigrams(text: string): string[] {
      const padded = ` ${text
        .toLowerCase()
        .replace(/[^\p{L}\p{M} ]+/gu, " ")
        .replace(/\s+/g, " ")
        .trim()} `;
      return Array.from({ length: Math.max(0, padded.length - 2) }, (_, i) =>
        padded.slice(i, i + 3)
      );
    }

    const profiles = new Map<Locale, { counts: Map<string, number>; total: number }>();
    for (const locale of ROTATION_SLOTS) {
      const counts = new Map<string, number>();
      let total = 0;
      for (const translations of Object.values(copy)) {
        for (const gram of trigrams(translations[locale] ?? "")) {
          counts.set(gram, (counts.get(gram) ?? 0) + 1);
          total++;
        }
      }
      profiles.set(locale, { counts, total });
    }

    /** How much one string reads like a locale's column, per trigram so length cancels. */
    function likeness(text: string, locale: Locale): number {
      const { counts, total } = profiles.get(locale)!;
      const grams = trigrams(text);
      if (grams.length === 0) return 0;
      const smoothing = 5000;
      return (
        grams.reduce(
          (sum, gram) =>
            sum + Math.log(((counts.get(gram) ?? 0) + 0.5) / (total + 0.5 * smoothing)),
          0
        ) / grams.length
      );
    }

    it("no locale column is shifted one position round", () => {
      const shifted: string[] = [];
      for (const [key, translations] of Object.entries(copy)) {
        const scores = ROTATION_SLOTS.map(locale => ({
          own: likeness(translations[locale]!, locale),
          next: likeness(translations[locale]!, ROTATED_FROM[locale]!),
        }));
        const readsRotated = scores.every(({ own, next }) => next > own);
        const margin = scores.reduce((sum, { own, next }) => sum + next - own, 0);
        if (readsRotated && margin > 0) shifted.push(`${key} (margin ${margin.toFixed(2)})`);
      }

      expect(shifted).toEqual([]);
    });

    /**
     * Pinned verbatim because the generic guards below are statistical: a short string can
     * sit in the wrong slot without tripping either. Every locale is named here, so a bulk
     * edit that rotates the column fails on the exact text rather than on a likeness score.
     */
    it("copy-failed holds the agreed sentence in each locale's own slot", () => {
      expect(copy["copy-failed"]).toEqual({
        "en-US": "Could not copy to the clipboard.",
        "ru-RU": "Не удалось скопировать в буфер обмена.",
        "it-IT": "Non è stato possibile copiare negli appunti.",
        "fr-FR": "Impossible de copier dans le presse-papiers.",
        "de-DE": "Kopieren in die Zwischenablage nicht möglich.",
        "es-ES": "No se pudo copiar al portapapeles.",
        "tr-TR": "Panoya kopyalanamadı.",
        "nl-NL": "Kopiëren naar het klembord is niet gelukt.",
      });

      // Read back through the accessor the app uses, not the table it reads from.
      for (const locale of DECLARED_LOCALES) {
        expect(getCopy("copy-failed", locale)).toBe(copy["copy-failed"]![locale]);
      }
    });

    it("spot-checks a sampled key across every declared locale", () => {
      for (const locale of DECLARED_LOCALES) {
        const value = getCopy("close", locale);
        expect(value).not.toBe("---");
        expect(value).toBe(copy["close"]![locale]);
      }
    });
  });
});
