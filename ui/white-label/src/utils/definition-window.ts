import { formatFullDateTime } from "./formatters";

/**
 * A global or lane definition is in force for its window, and a replacement
 * starts exactly where the one it replaces ends. So an edit never changes the
 * rules in force: it writes a definition that takes over where the newest one
 * ends.
 */

/**
 * The window the definition written when a network is created gets, and
 * therefore how long the first edit after it waits. A day, because edits queue:
 * each one lands a window after the one in front of it, and a fresh network is
 * configured over several of them. How long a network then runs is whatever its
 * last write asked for.
 */
export const NEW_NETWORK_WINDOW_DAYS = 1;

export const MICROSECONDS_PER_DAY = 24 * 60 * 60 * 1000 * 1000;

/** When an edit made now takes effect, for a reader: where the newest definition ends. */
export function takesEffectLabel(expirationDateMicroseconds: number): string {
  return formatFullDateTime(expirationDateMicroseconds);
}
