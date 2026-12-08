import type { Signal as HoloSignal } from "@holochain/client";
import { transactionService } from "../components/transaction-service";
import { signalBus } from "./signal-bus";

export const HURRY_EVERY_MS = 3_000;
/** How long the window stays open after the latest signal. */
export const HURRY_FOR_MS = 30_000;
/** The longest a window stays open, however often signals keep arriving. */
export const HURRY_AT_MOST_MS = 60_000;
/** How long signals are ignored once a window closes. */
export const HURRY_COOLDOWN_MS = 120_000;

type Poll = () => unknown;

const polls = new Set<Poll>();
const running = new Set<Poll>();
let windowOpened = 0;
let hurryUntil = 0;
let ticker: ReturnType<typeof setInterval> | null = null;
let unsubscribe: (() => void) | null = null;

function isTransactionSignal(signal: HoloSignal): boolean {
  const value = (signal as any)?.value;
  return value?.zome_name === "transactor" && value.payload?.type !== "transfer_in_request";
}

function onSignal(signal: HoloSignal): void {
  if (!isTransactionSignal(signal)) return;
  const now = Date.now();
  if (now > hurryUntil) {
    if (now < hurryUntil + HURRY_COOLDOWN_MS) return;
    windowOpened = now;
  }
  hurryUntil = Math.min(now + HURRY_FOR_MS, windowOpened + HURRY_AT_MOST_MS);
  ticker ??= setInterval(tick, HURRY_EVERY_MS);
}

function tick(): void {
  if (Date.now() > hurryUntil || polls.size === 0) {
    clearInterval(ticker!);
    ticker = null;
    return;
  }
  if (document.hidden) return;
  transactionService.invalidateTransactionCache();
  for (const poll of polls) {
    if (running.has(poll)) continue;
    running.add(poll);
    void Promise.resolve()
      .then(() => poll())
      .catch(e => console.error("A hurried poll failed:", e))
      .finally(() => running.delete(poll));
  }
}

/**
 * Runs `poll` every few seconds, on top of its own interval, while a transaction signal is recent.
 * Any agent can send one, so only its zome and `type` are read: it says a table may be stale, and
 * each poll re-reads what its table shows. A burst extends the window up to its cap, and signals
 * are then ignored for a cooldown, so a stranger can hurry the tables for at most a third of the time.
 */
export function hurryOnSignal(poll: Poll): () => void {
  polls.add(poll);
  unsubscribe ??= signalBus.subscribe(onSignal);
  if (Date.now() <= hurryUntil) ticker ??= setInterval(tick, HURRY_EVERY_MS);
  return () => {
    polls.delete(poll);
    if (polls.size > 0) return;
    unsubscribe?.();
    unsubscribe = null;
  };
}
