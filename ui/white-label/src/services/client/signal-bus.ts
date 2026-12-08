import type { AppClient, Signal as HoloSignal } from "@holochain/client";

export type SignalHandler = (signal: HoloSignal) => void | Promise<void>;

export interface SignalSource {
  /** Whether the transport is ours to close. False for a client someone else
   * owns: Moss hands an applet its own, and a cached session holds one for a
   * later restore. Closing either takes down a connection we did not open. */
  closable: boolean;
}

/** Both transports stop delivering signals on `close()`: the Tauri one drops its
 * subscription to the plugin's signal bridge, the websocket one closes the
 * socket. */
interface ClosableTransport {
  client?: { close?: () => unknown };
}

/**
 * The one place a conductor signal subscription lives.
 *
 * Consumers register here rather than on an `AppClient`, because a client does
 * not survive a reconnect and a handler must: `UnytStore` captures its client
 * once at construction, so a subscription taken on that object goes on listening
 * to a transport the app has already replaced.
 *
 * Releasing also closes the transport it leaves behind, when that transport is
 * ours. A Tauri transport holds its own subscription to the plugin's signal
 * bridge and nothing else ever drops it, so without that close every reconnect
 * and every app switch leaves one more copy of the app decoding every signal.
 */
export class SignalBus {
  private handlers = new Set<SignalHandler>();
  private client: AppClient | null = null;
  private source: SignalSource = { closable: false };
  private unsubscribe: (() => void) | null = null;

  /** The registration outlives whichever client serves it. */
  subscribe(handler: SignalHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  /** Re-attaching the client already attached is a no-op, so a caller may attach
   * on every connect without checking. */
  attach(client: AppClient, source: SignalSource): void {
    if (client === this.client) {
      // Still take the new verdict on who owns it: the same client can be handed
      // over twice, once by a connect and once by a session restore, and the two
      // do not agree about whose it is to close.
      this.source = source;
      return;
    }
    this.release();
    // Subscribe before committing, and never swallow: every signal handler in the
    // app is on this one object, so a half-attached bus that kept the client but
    // lost the subscription would take the identity fast path above on the retry
    // and leave the whole app deaf for the life of the window.
    const unsubscribe = client.on("signal", signal => this.deliver(signal));
    this.client = client;
    this.source = source;
    this.unsubscribe = unsubscribe;
  }

  /** Handlers stay registered, so the next attach serves them again. */
  release(): void {
    const released = this.client;
    const closable = this.source.closable;
    const unsubscribe = this.unsubscribe;
    this.client = null;
    this.source = { closable: false };
    this.unsubscribe = null;

    try {
      unsubscribe?.();
    } catch (e) {
      console.debug("[SignalBus] unsubscribe failed (ignored):", e);
    }
    if (!released || !closable) return;
    try {
      (released as unknown as ClosableTransport).client?.close?.();
    } catch (e) {
      console.debug("[SignalBus] transport close failed (ignored):", e);
    }
  }

  /** Release, and forget every handler. For a session ending rather than a
   * connection dropping: the handlers belong to the store the session is
   * discarding, and left registered they would take delivery of the next
   * session's signals into it. */
  reset(): void {
    this.release();
    this.handlers.clear();
  }

  get attachedClient(): AppClient | null {
    return this.client;
  }

  get handlerCount(): number {
    return this.handlers.size;
  }

  /** A handler is never allowed to stop the ones after it, so it is walked over a
   * copy of the list and each failure is absorbed: sync throw and rejected
   * promise alike, since most handlers here are `async`. */
  private deliver(signal: HoloSignal): void {
    for (const handler of [...this.handlers]) {
      try {
        const settled = handler(signal);
        if (settled instanceof Promise) {
          settled.catch(e => console.error("[SignalBus] signal handler failed:", e));
        }
      } catch (e) {
        console.error("[SignalBus] signal handler failed:", e);
      }
    }
  }
}

export const signalBus = new SignalBus();
