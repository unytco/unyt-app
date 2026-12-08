/**
 * Spreads `value` in as a trailing call argument, or omits it entirely when
 * `undefined`. `fn(a, ...maybeArg(b))` calls `fn(a)` rather than `fn(a,
 * undefined)` when `b` is absent, so a test asserting a mock's exact call
 * arguments isn't broken by an explicit `undefined` the caller never meant
 * to send.
 */
export function maybeArg<T>(value: T | undefined): [T] | [] {
  return value === undefined ? [] : [value];
}
