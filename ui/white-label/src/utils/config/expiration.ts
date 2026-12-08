export const EXPIRATION_THRESHOLDS = {
  CRITICAL: 24 * 60 * 60 * 1000, // 1 day in milliseconds
  WARNING: 5 * 24 * 60 * 60 * 1000, // 5 days in milliseconds
} as const;

export const EXPIRATION_COLORS = {
  EXPIRED: "rgba(220, 53, 69, 0.15)", // Bootstrap-like danger color
  CRITICAL: "rgba(255, 193, 7, 0.15)", // Bootstrap-like warning color
  WARNING: "rgba(108, 117, 125, 0.1)", // Bootstrap-like secondary color
} as const;
