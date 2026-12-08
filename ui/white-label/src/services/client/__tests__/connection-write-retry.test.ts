import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ConnectionService } from "../connection-service";
import { CONNECTION_LOST_MESSAGE } from "../../dht-retry";

/**
 * A connection that drops under a zome call says nothing about whether the
 * conductor ran it. Reissuing a call that writes can therefore commit it twice:
 * the payment the user sent once is sent again on the retry. Reads are safe to
 * repeat, so they keep the in-place retry.
 */

/** Every wording `isConnectionError` accepts, so dropping one from it fails here
 * rather than quietly returning the retry to writes. */
const CONNECTION_FAILURES = [
  CONNECTION_LOST_MESSAGE,
  "WebSocket is not open: readyState 3",
  "socket hang up",
  "Client is not connected",
  "Failed to fetch",
];

/** A service over a conductor that answers each call from `answers` in turn, and a
 * record of which client object served each one. `connect()` hands back a distinct
 * client every time, so a retry over a fresh connection is visible. */
function serviceOver(answers: Array<() => unknown>) {
  const served: string[] = [];
  let connects = 0;

  const service = new ConnectionService();
  // callZome's only other collaborator is connect(); stubbing it keeps the test on
  // the retry decision rather than on the reconnect machinery.
  service.connect = (async () => {
    const name = `client-${++connects}`;
    return {
      callZome: async (params: { fn_name: string }) => {
        served.push(`${name}:${params.fn_name}`);
        const answer = answers.shift();
        if (!answer) throw new Error("unexpected extra zome call");
        return answer();
      },
    };
  }) as unknown as ConnectionService["connect"];

  return { service, served, connectCount: () => connects };
}

const fails = (message: string) => () => {
  throw new Error(message);
};
const succeeds = (value: unknown) => () => value;

const call = (service: ConnectionService, fn_name: string) =>
  service.callZome({ role_name: "alliance", zome_name: "transactor", fn_name, payload: {} });

describe("callZome retry after a dropped connection", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "debug").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(CONNECTION_FAILURES)(
    "issues a write once when the connection fails with %s",
    async message => {
      const { service, served } = serviceOver([fails(message), succeeds("second attempt ran")]);

      await expect(call(service, "create_transaction")).rejects.toThrow(message);

      expect(served).toEqual(["client-1:create_transaction"]);
    }
  );

  it("issues no write twice, whichever write it is", async () => {
    for (const fn_name of ["accept_transaction", "reject_transaction", "define_unit", "init"]) {
      const { service, served } = serviceOver([
        fails(CONNECTION_LOST_MESSAGE),
        succeeds("second attempt ran"),
      ]);

      await expect(call(service, fn_name)).rejects.toThrow(CONNECTION_LOST_MESSAGE);

      expect(served).toEqual([`client-1:${fn_name}`]);
    }
  });

  it("retries a read over a fresh connection and returns what it answers", async () => {
    // `whoami` and `verify_if_migrated` are reads carrying no read-ish prefix, so they
    // are named one by one in the classifier and lose the retry the moment that list
    // drops them. `whoami` is one of the three enforced boot calls.
    for (const fn_name of ["get_transaction", "check_migration", "whoami", "verify_if_migrated"]) {
      const { service, served } = serviceOver([
        fails(CONNECTION_LOST_MESSAGE),
        succeeds("the retry's answer"),
      ]);

      await expect(call(service, fn_name)).resolves.toBe("the retry's answer");

      expect(served).toEqual([`client-1:${fn_name}`, `client-2:${fn_name}`]);
    }
  });

  it("gives a read one retry only, then reports the failure", async () => {
    const { service, served } = serviceOver([
      fails(CONNECTION_LOST_MESSAGE),
      fails(CONNECTION_LOST_MESSAGE),
    ]);

    await expect(call(service, "get_transaction")).rejects.toThrow(CONNECTION_LOST_MESSAGE);

    expect(served).toEqual(["client-1:get_transaction", "client-2:get_transaction"]);
  });

  it("reconnects for the next call after abandoning a write", async () => {
    const { service, served, connectCount } = serviceOver([
      fails(CONNECTION_LOST_MESSAGE),
      succeeds("later read"),
    ]);

    await expect(call(service, "create_transaction")).rejects.toThrow(CONNECTION_LOST_MESSAGE);
    await expect(call(service, "get_ledger")).resolves.toBe("later read");

    expect(connectCount()).toBe(2);
    expect(served).toEqual(["client-1:create_transaction", "client-2:get_ledger"]);
  });

  it("says the connection is down after abandoning a write", async () => {
    const { service } = serviceOver([fails(CONNECTION_LOST_MESSAGE)]);
    service.connectionHealth.set("connected");

    await expect(call(service, "create_transaction")).rejects.toThrow(CONNECTION_LOST_MESSAGE);

    expect(service.connectionHealth.get()).toBe("reconnecting");
  });

  it("passes a non-connection failure straight back, unretried", async () => {
    const { service, served } = serviceOver([
      fails("InvalidCommit: rejected by validation"),
      succeeds("second attempt ran"),
    ]);

    await expect(call(service, "get_transaction")).rejects.toThrow("InvalidCommit");

    expect(served).toEqual(["client-1:get_transaction"]);
  });
});
