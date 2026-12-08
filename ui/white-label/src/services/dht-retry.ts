/**
 * Shared DHT propagation retry utility.
 * Wraps async actions with automatic retry on transient Holochain DHT errors.
 */

/** Extract a comparable message from any thrown value. Holochain/Tauri errors
 * arrive as `Error`s, bare strings, or plain objects with a `message` field —
 * not just `Error` instances. */
export function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof (error as { message: unknown }).message === "string"
  ) {
    return (error as { message: string }).message;
  }
  return "";
}

/** Why an in-flight call is abandoned when the connection drops under it. Named
 * once because it is both what the user reads and what {@link isConnectionError}
 * matches. */
export const CONNECTION_LOST_MESSAGE = "Lost the connection to the conductor";

/** Covers our own {@link CONNECTION_LOST_MESSAGE} as well as the wording the
 * client library and the browser use. */
export function isConnectionError(error: unknown): boolean {
  const msg = (errorMessage(error) || String(error)).toLowerCase();
  return (
    msg.includes(CONNECTION_LOST_MESSAGE.toLowerCase()) ||
    msg.includes("websocket is not open") ||
    msg.includes("socket hang up") ||
    msg.includes("not connected") ||
    msg.includes("failed to fetch")
  );
}

/** The link a mutation had to consume is not there. On a path that reads the link
 * before it can offer the action, that means the action is already done; on a path
 * driven by a link that may still be arriving, it means "not yet". Only the caller
 * knows which it is on. */
export function isLinkConsumedError(error: unknown): boolean {
  return errorMessage(error).toLowerCase().includes("link does not exist");
}

/** What the DNA says when the action was already made. */
const ALREADY_DONE_PHRASES = [
  "already executed",
  "already accepted",
  "already completed",
  "receipt already",
  "already committed",
];

/** The action this error came from was already made: either the link it had to
 * consume is gone, or the DNA refused it in so many words. */
export function isAlreadyHandled(error: unknown): boolean {
  if (isLinkConsumedError(error)) return true;
  const msg = errorMessage(error).toLowerCase();
  return ALREADY_DONE_PHRASES.some(phrase => msg.includes(phrase));
}

/**
 * Detect transient DHT propagation errors that are safe to retry.
 *
 * Holochain's `SourceChainError::HeadMoved` is deliberately not among them, though it
 * reads as transient. The head moved because another write landed first, and from here
 * there is no telling whether that write was an earlier attempt at this same action, so
 * reissuing could pay twice. It is classified for the user's message only, by
 * `isSourceChainHeadMovedError` in `utils/formatters`.
 */
export function isDHTPropagationError(error: unknown): boolean {
  const msg = errorMessage(error).toLowerCase();
  if (!msg) return false;
  return (
    msg.includes("mandatory record is missing") ||
    msg.includes("the commit could not be completed but may be retried") ||
    isLinkConsumedError(error)
  );
}

export interface DHTRetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  /** Errors this path must fail on immediately, whatever the shared classifier
   * makes of them. */
  terminal?: (error: unknown) => boolean;
}

/**
 * Wrap an async action with automatic retry on DHT propagation errors.
 * Uses progressive backoff (5s, 10s, 15s) for up to 3 retries (~30s total).
 * Non-retryable errors pass through immediately.
 */
export async function retryOnDHTPropagation<T>(
  fn: () => Promise<T>,
  context: string,
  options: DHTRetryOptions = {}
): Promise<T> {
  const { maxRetries = 3, baseDelayMs = 5000, terminal } = options;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (attempt < maxRetries && !terminal?.(error) && isDHTPropagationError(error)) {
        const delay = baseDelayMs * (attempt + 1);
        console.warn(
          `[DHT Retry] ${context}: DHT propagation delay, ` +
            `retrying in ${delay / 1000}s (${attempt + 1}/${maxRetries})...`
        );
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }
      throw error;
    }
  }
  throw new Error("unreachable");
}
