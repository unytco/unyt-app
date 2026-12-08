/**
 * The connection lifecycle the Build screen actually sees, as `connection-service` produces it.
 *
 * A reconnect nulls `client` and leaves the cached agent key alone, then hands over a new
 * `AppWebsocket` seconds later. A session change runs `teardown()`, which nulls the client and
 * clears the cached key as well. The key is a device key reused across every network, so the
 * clear is the only thing that distinguishes a session change from a reconnect: two networks
 * can present the same agent.
 */

/** The mutable half of the mocked `connectionService`, driven by these helpers. */
export interface ConnectionState {
  client: unknown;
  myPubKeyB64: string | null;
}

export const AGENT_KEY = "uhCAkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

/** Two different objects that are both usable clients, as a reconnect produces. */
export const firstClient = { myPubKey: new Uint8Array([1]) };
export const replacementClient = { myPubKey: new Uint8Array([1]) };

interface ClientHost {
  client: unknown;
  updateComplete: Promise<unknown>;
}

/**
 * Drain the element's update cycle and the microtasks a `@lit/task` body awaits, so an
 * assertion reads the state a person would see rather than one mid-load. Eight turns is well
 * past the longest chain these views run, and every await in them is a microtask, so nothing
 * here waits on a timer.
 */
export async function settle(el: { updateComplete: Promise<unknown> }): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await el.updateComplete;
    await Promise.resolve();
  }
}

export async function connect(
  state: ConnectionState,
  el: ClientHost,
  client: unknown = firstClient
): Promise<void> {
  state.client = client;
  state.myPubKeyB64 = AGENT_KEY;
  el.client = client;
  await settle(el);
}

/** The outage window: the client is gone and the key it resolved is still cached. */
export async function dropClient(state: ConnectionState, el: ClientHost): Promise<void> {
  state.client = null;
  el.client = null;
  await settle(el);
}

/** `teardown()`: the client is gone and the cached key with it. */
export async function endSession(state: ConnectionState, el: ClientHost): Promise<void> {
  state.client = null;
  state.myPubKeyB64 = null;
  el.client = null;
  await settle(el);
}
