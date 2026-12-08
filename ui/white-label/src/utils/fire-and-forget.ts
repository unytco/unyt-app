/**
 * Attaches a `.catch()` handler that logs failures to console.warn.
 * Use for promises whose rejection is non-fatal and should not crash the caller.
 */
export function fireAndForget(promise: Promise<unknown>, context: string): void {
  promise.catch(err => console.warn(`[fireAndForget] ${context}:`, err));
}
