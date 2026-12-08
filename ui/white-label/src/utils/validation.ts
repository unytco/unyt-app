import * as AJV from "ajv";
import { decodeHashFromBase64, encodeHashToBase64 } from "@holochain/client";

/** Regex for valid project web addresses (https://, http://, www., or https?://www. + domain) */
export const WEB_ADDRESS_PATTERN =
  /^((https?:\/\/)|(www\.)|(https?:\/\/www\.))[^.\s]+\.[^.\s]+(?:\/.*)?$/;

export function isWebAddressValid(webAddress: string | undefined): boolean {
  if (!webAddress || !webAddress.trim()) return false;
  return WEB_ADDRESS_PATTERN.test(webAddress.trim());
}

/**
 * The address to link a stored web address to, or nothing when it may not be linked. A lane's url
 * is DHT data any of its editors can write, so only an absolute `http` or `https` address is
 * followed: a `javascript:` one would run inside the app on click.
 *
 * What comes back is the parsed address rather than the string as stored, so the address the
 * browser resolves is the one checked here. They differ where a scheme carries no `//`:
 * `http:example.com` parses as `http://example.com/`, but bound as written it resolves against the
 * page's own origin instead.
 */
export function linkableWebAddress(webAddress: string | undefined): string | undefined {
  if (!webAddress) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(webAddress);
  } catch {
    return undefined;
  }
  return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : undefined;
}

export function validatePubkey(pubkey: string): boolean {
  return (
    isHolochainKey(pubkey) || isEthereumKey(pubkey) || isSolanaKey(pubkey) || isBitcoinKey(pubkey)
  );
}

export function isHolochainKey(pubkey: string): boolean {
  return isHolochainAgentKey(pubkey) || isHolochainEntryKey(pubkey);
}

export function isHolochainAgentKey(pubkey: string): boolean {
  if (!pubkey.startsWith("uhCAk")) return false;
  const pubkeyRegex = /^uhCAk[a-zA-Z0-9_\-]{48}$/;
  return pubkeyRegex.test(pubkey);
}

export function isHolochainEntryKey(pubkey: string): boolean {
  if (!pubkey.startsWith("uhCEk")) return false;
  const pubkeyRegex = /^uhCEk[a-zA-Z0-9_\-]{48}$/;
  return pubkeyRegex.test(pubkey);
}

/** The three bytes every DNA hash carries, and the length every Holochain hash has. */
const DNA_HASH_PREFIX = [0x84, 0x2d, 0x24];
const HOLOCHAIN_HASH_BYTES = 39;

/**
 * Whether a string is a DNA hash in the exact form this app mints, which is what makes it usable as
 * a key for state the app partitions by DNA. It must decode, carry the DNA marker, and encode back
 * to the very same string.
 *
 * The round trip is the point. A value is only proof of the DNA it names if the app can reproduce
 * it byte for byte, so a near miss is refused rather than repaired: trimming, re-casing or
 * translating between base64 alphabets would assert that a value nobody here minted names a DNA
 * this device holds, and acting on that moves one network's data into another on a guess.
 */
export function isMintedDnaHash(value: string): boolean {
  let bytes: Uint8Array;
  try {
    bytes = decodeHashFromBase64(value);
  } catch {
    return false;
  }
  if (bytes.length !== HOLOCHAIN_HASH_BYTES) return false;
  if (!DNA_HASH_PREFIX.every((byte, index) => bytes[index] === byte)) return false;
  return encodeHashToBase64(bytes) === value;
}

export function isEthereumKey(pubkey: string): boolean {
  return /^0x[a-fA-F0-9]{40}$/.test(pubkey);
}

export function isSolanaKey(pubkey: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pubkey);
}

export function isBitcoinKey(pubkey: string): boolean {
  // Supports P2PKH (1...), P2SH (3...), and Bech32 (bc1...)
  return /^(1|3)[a-km-zA-HJ-NP-Z1-9]{25,39}$|^(bc1)[a-z0-9]{8,87}$/.test(pubkey);
}

export type Infrastructure = "ethereum" | "solana" | "bitcoin" | "holochain";

export function inferInfrastructure(networkName: string): Infrastructure {
  const lower = networkName.toLowerCase();
  if (lower.includes("eth") || lower.includes("blockchain")) return "ethereum";
  if (lower.includes("solana") || lower.includes("sol")) return "solana";
  if (lower.includes("bitcoin") || lower.includes("btc")) return "bitcoin";
  return "holochain";
}

export function validatePubkeyForNetwork(pubkey: string, networkName?: string): boolean {
  if (!networkName) return validatePubkey(pubkey);
  switch (inferInfrastructure(networkName)) {
    case "ethereum":
      return isEthereumKey(pubkey);
    case "solana":
      return isSolanaKey(pubkey);
    case "bitcoin":
      return isBitcoinKey(pubkey);
    case "holochain":
      return isHolochainKey(pubkey);
  }
}

/**
 * Checks if a schema is valid for a run-once
 * "structured transaction" agreement
 */
export function isValidRunOnceSchema(inputSignature: any): boolean {
  const structuredTransaction = {
    type: "object",
    properties: {
      // STANDARD FOR ALL TRANSACTION TYPE CODE TEMPLATES (IN META SCHEMA)
      units: {
        type: "array",
        items: {
          type: "object",
          properties: {
            value: { type: "number" },
            unit_shortcode: {
              type: "string",
              enum: ["FUL"], // populated dynamically at runtime
            },
          },
          required: ["value", "unit_shortcode"],
        },
      },
      spender: { type: "string", format: "agent_key" },
      receiver: { type: "string", format: "agent_key" },
      executor: { type: "string", format: "agent_key" },
      notes: { type: "string", maxLength: 500 },
    },
    required: ["units", "spender", "receiver", "executor"],
    additionalProperties: true,
  };

  // Check if the input signature matches the structured transaction schema using AJV
  const ajv = new AJV.default();

  // Add custom format for agent_key
  ajv.addFormat("agent_key", {
    type: "string",
    validate: validatePubkey,
  });

  const validate = ajv.compile(structuredTransaction);
  const isValid = validate(inputSignature);
  if (!isValid) {
    console.error("Invalid input signature for run-once structured transaction:", validate.errors);
  }
  return isValid;
}

/**
 * Validates if a schema is compatible with the run-once structured transaction format
 */
export function isCompatibleRunOnceSchema(candidateSchema: any): {
  valid: boolean;
  errors: AJV.ErrorObject[] | null;
} {
  // Define the meta-schema that describes what a valid run-once schema should look like
  const runOnceMetaSchema = {
    type: "object",
    properties: {
      type: { const: "object" },
      properties: {
        type: "object",
        properties: {
          // Required standard properties
          allocation: {
            type: "object",
            properties: {
              type: { const: "array" },
              items: {
                type: "object",
                properties: {
                  type: { const: "object" },
                  properties: {
                    type: "object",
                    properties: {
                      value: { type: "object", properties: { type: { const: "number" } } },
                      unit_shortcode: {
                        type: "object",
                        properties: {
                          type: { const: "string" },
                          enum: { type: "array" },
                        },
                      },
                    },
                    required: ["value", "unit_shortcode"],
                  },
                },
              },
            },
          },
          spender: {
            type: "object",
            properties: {
              type: { const: "string" },
              format: { const: "agent_key" },
            },
            required: ["type", "format"],
          },
          receiver: {
            type: "object",
            properties: {
              type: { const: "string" },
              format: { const: "agent_key" },
            },
            required: ["type", "format"],
          },
          executor: {
            type: "object",
            properties: {
              type: { const: "string" },
              format: { const: "agent_key" },
            },
            required: ["type", "format"],
          },
          notes: {
            type: "object",
            properties: {
              type: { const: "string" },
              maxLength: { type: "string" },
            },
            required: ["type"],
          },
        },
        required: ["spender_allocations", "spender", "receiver", "executor", "notes"],
      },
    },
    required: ["type", "properties"],
    additionalProperties: true,
  };

  console.log(
    "Validating candidate schema against run-once structured transaction format...",
    runOnceMetaSchema
  );

  const ajv = new AJV.default();
  const validateMetaSchema = ajv.compile(runOnceMetaSchema);
  const isValid = validateMetaSchema(candidateSchema);

  if (!isValid) {
    console.error(
      "Schema is not compatible with run-once structured transaction format:",
      validateMetaSchema.errors?.map(err => err.message).join(", ")
    );
    console.log("Full result:", validateMetaSchema.errors);
  }

  return {
    valid: isValid,
    errors: validateMetaSchema.errors || [],
  };
}
