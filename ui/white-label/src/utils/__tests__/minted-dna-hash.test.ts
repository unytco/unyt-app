import { describe, it, expect } from "vitest";
import { encodeHashToBase64 } from "@holochain/client";
import { isMintedDnaHash } from "../validation";

/**
 * The check that stands between an operator typed string in the router's registry and a key the app
 * partitions contacts by. The registry validates a `dna_hash` as present and unique and nothing
 * further, so everything else is checked here.
 */

const hash = (prefix: number[], fill = 7) =>
  encodeHashToBase64(new Uint8Array([...prefix, ...Array(39 - prefix.length).fill(fill)]));

const DNA = hash([0x84, 0x2d, 0x24]);
const AGENT = hash([0x84, 0x20, 0x24]);
const ENTRY = hash([0x84, 0x21, 0x24]);

describe("isMintedDnaHash", () => {
  it("accepts a DNA hash this app minted", () => {
    expect(DNA.startsWith("uhC0k")).toBe(true);
    expect(isMintedDnaHash(DNA)).toBe(true);
  });

  it("refuses the placeholder the migration router ships", () => {
    // The worker's own config carries this until an operator replaces it, and a prefix check would
    // wave it through: it starts with the DNA marker and is a plausible length.
    const placeholder = "uhC0kREPLACE_WITH_v0_1_DNA_HASH";
    expect(placeholder.startsWith("uhC0k")).toBe(true);
    expect(isMintedDnaHash(placeholder)).toBe(false);
  });

  it("refuses a hash of another kind, however well formed", () => {
    expect(isMintedDnaHash(AGENT)).toBe(false);
    expect(isMintedDnaHash(ENTRY)).toBe(false);
  });

  it("refuses a near miss rather than repairing it", () => {
    // 0xfb encodes with both characters base64url spells differently from standard base64, so the
    // swapped form below is a real alternative spelling of these very bytes rather than a no-op.
    const spelled = hash([0x84, 0x2d, 0x24], 0xfb);
    expect(spelled.includes("-") && spelled.includes("_")).toBe(true);

    // Each of these is the same value to a forgiving reader. None is what the app mints, and
    // accepting one would assert that a value nobody here produced names a DNA this device holds.
    const nearMisses = [
      ` ${DNA}`,
      `${DNA} `,
      `${DNA}\n`,
      spelled.replace(/-/g, "+").replace(/_/g, "/"),
      spelled.toUpperCase(),
    ];

    expect(isMintedDnaHash(spelled)).toBe(true);
    for (const near of nearMisses) {
      expect(isMintedDnaHash(near)).toBe(false);
    }
  });

  it("refuses the shapes a config file produces by accident", () => {
    for (const value of ["", "uhC0k", "not a hash", "null", DNA.slice(0, -1), `${DNA}${DNA}`]) {
      expect(isMintedDnaHash(value)).toBe(false);
    }
  });
});
