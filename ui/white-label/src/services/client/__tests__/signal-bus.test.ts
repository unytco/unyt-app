import { describe, it, expect, vi } from "vitest";
import { SignalBus } from "../signal-bus";

/** A client the bus can attach to: an `on` that hands back a working unsubscribe,
 * over a transport that records being closed. */
function makeClient() {
  const listeners = new Set<(signal: any) => void>();
  const transport = { close: vi.fn() };
  return {
    client: transport,
    transport,
    on: (_event: string, cb: (signal: any) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    emit: (signal: any) => [...listeners].forEach(cb => cb(signal)),
    listenerCount: () => listeners.size,
  } as any;
}

describe("the signal bus", () => {
  it("delivers to every handler until each unsubscribes", () => {
    const bus = new SignalBus();
    const client = makeClient();
    const first = vi.fn();
    const second = vi.fn();
    const dropFirst = bus.subscribe(first);
    bus.subscribe(second);
    bus.attach(client, { closable: true });

    client.emit({ id: 1 });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    dropFirst();
    client.emit({ id: 2 });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
  });

  it("takes one subscription per client, however often it is attached", () => {
    const bus = new SignalBus();
    const client = makeClient();
    const handler = vi.fn();
    bus.subscribe(handler);

    bus.attach(client, { closable: true });
    bus.attach(client, { closable: true });

    expect(bus.attachedClient).toBe(client);
    expect(client.listenerCount()).toBe(1);
    client.emit({ id: 1 });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("takes the later word on whose a re-attached client is", () => {
    // A connect says it is ours; a session restore says the cache is holding it.
    // Whichever spoke last is the one that knows.
    const bus = new SignalBus();
    const client = makeClient();
    bus.attach(client, { closable: true });
    bus.attach(client, { closable: false });

    bus.release();

    expect(client.transport.close).not.toHaveBeenCalled();
  });

  it("closes the transport it leaves, when that transport is ours", () => {
    const bus = new SignalBus();
    const ours = makeClient();
    bus.attach(ours, { closable: true });
    bus.attach(makeClient(), { closable: true });

    expect(ours.transport.close).toHaveBeenCalled();
    expect(ours.listenerCount()).toBe(0);
  });

  it("leaves a transport it does not own open", () => {
    // Moss hands an applet its own client, and a cached session holds one for a
    // later restore. Closing either takes down a connection we did not open.
    const bus = new SignalBus();
    const theirs = makeClient();
    bus.attach(theirs, { closable: false });
    bus.release();

    expect(theirs.transport.close).not.toHaveBeenCalled();
    // Still unsubscribed: not closing it is not a reason to go on hearing it.
    expect(theirs.listenerCount()).toBe(0);
  });

  it("releasing with nothing attached is safe", () => {
    const bus = new SignalBus();
    expect(() => bus.release()).not.toThrow();
    expect(bus.attachedClient).toBeNull();
  });

  it("a handler that throws does not stop the handlers after it", () => {
    const bus = new SignalBus();
    const client = makeClient();
    const after = vi.fn();
    bus.subscribe(() => {
      throw new Error("handler blew up");
    });
    bus.subscribe(after);
    bus.attach(client, { closable: true });

    expect(() => client.emit({ id: 1 })).not.toThrow();
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("a handler that rejects does not stop the handlers after it", async () => {
    const bus = new SignalBus();
    const client = makeClient();
    const after = vi.fn();
    bus.subscribe(async () => {
      throw new Error("handler blew up");
    });
    bus.subscribe(after);
    bus.attach(client, { closable: true });

    client.emit({ id: 1 });
    await Promise.resolve();

    expect(after).toHaveBeenCalledTimes(1);
  });

  it("reset forgets the handlers, where release keeps them", () => {
    const bus = new SignalBus();
    const handler = vi.fn();
    bus.subscribe(handler);
    bus.attach(makeClient(), { closable: true });

    bus.release();
    expect(bus.handlerCount).toBe(1);

    // A session ending, not a connection dropping: these handlers belong to the
    // store being discarded with it.
    bus.reset();
    expect(bus.handlerCount).toBe(0);
  });

  it("a client whose subscribe throws leaves the bus detached, not half-attached", () => {
    // Half-attached is the worst outcome: the identity fast path would take the
    // retry and the whole app would go deaf for the life of the window.
    const bus = new SignalBus();
    const broken = {
      client: { close: vi.fn() },
      on: () => {
        throw new Error("transport died");
      },
    } as any;

    expect(() => bus.attach(broken, { closable: true })).toThrow();
    expect(bus.attachedClient).toBeNull();
  });

  it("a handler that unsubscribes mid-delivery does not skip the one after it", () => {
    const bus = new SignalBus();
    const client = makeClient();
    const after = vi.fn();
    const drop = bus.subscribe(() => drop());
    bus.subscribe(after);
    bus.attach(client, { closable: true });

    client.emit({ id: 1 });

    expect(after).toHaveBeenCalledTimes(1);
  });
});
