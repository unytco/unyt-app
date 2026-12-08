import { describe, it, expect, vi, afterEach } from "vitest";

// The locale store reads localStorage and import.meta.env when it loads, so driving
// getLocale() directly is what makes a locale change observable in a test.
const { getLocaleMock } = vi.hoisted(() => ({ getLocaleMock: vi.fn(() => "en-US") }));
vi.mock("../../copy/locale-store", () => ({ getLocale: getLocaleMock }));

import { INIT_MESSAGES, BOOT_STEPS, p2pMessage } from "../conts";
import { copy } from "../../copy/copy";
import type { Locale } from "../../copy/locale-store";

/**
 * The boot screen is the first thing a non-English user sees, and its words live in
 * `INIT_MESSAGES` rather than in the components. Each one resolves on read, so it
 * follows the locale chosen after this module loaded, while a white-label build's
 * env override still wins over the table.
 */
describe("boot copy", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    getLocaleMock.mockReturnValue("en-US");
  });

  it("reads a message in the locale the store holds now", () => {
    getLocaleMock.mockReturnValue("de-DE");
    expect(INIT_MESSAGES.WELCOME).toBe(copy["init-welcome"]!["de-DE"]);

    getLocaleMock.mockReturnValue("tr-TR");
    expect(INIT_MESSAGES.WELCOME).toBe(copy["init-welcome"]!["tr-TR"]);
  });

  it("follows the locale for the boot step labels the splash lists", () => {
    getLocaleMock.mockReturnValue("fr-FR");
    const labels = BOOT_STEPS.map(step => step.label);

    expect(labels).toContain(copy["init-getting-dna"]!["fr-FR"]);
    expect(labels).toContain(copy["init-welcome"]!["fr-FR"]);
  });

  it("follows the locale for the peer-to-peer banner", () => {
    getLocaleMock.mockReturnValue("es-ES");

    expect(p2pMessage()).toBe(copy["p2p-start-up-notice"]!["es-ES"]);
  });

  it("lets a white-label override win over the table", () => {
    vi.stubEnv("VITE_INIT_WELCOME", "Welcome to Circulo!");
    vi.stubEnv("VITE_P2P_MESSAGE", "This build says its own thing.");
    getLocaleMock.mockReturnValue("ru-RU");

    expect(INIT_MESSAGES.WELCOME).toBe("Welcome to Circulo!");
    expect(p2pMessage()).toBe("This build says its own thing.");
  });

  /** `getCopy` answers an absent key with "---", which would ship as the boot screen. */
  it("resolves every message in every locale, in the table and not as a placeholder", () => {
    const locales: Locale[] = [
      "en-US",
      "ru-RU",
      "it-IT",
      "fr-FR",
      "de-DE",
      "es-ES",
      "tr-TR",
      "nl-NL",
    ];
    const unresolved: string[] = [];

    for (const locale of locales) {
      getLocaleMock.mockReturnValue(locale);
      for (const [name, message] of Object.entries(INIT_MESSAGES)) {
        if (message === "---" || message === "") unresolved.push(`${name} → ${locale}`);
      }
    }

    expect(unresolved).toEqual([]);
    expect(Object.keys(INIT_MESSAGES)).toHaveLength(36);
  });
});
