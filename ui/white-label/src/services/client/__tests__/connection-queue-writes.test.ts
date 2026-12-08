import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ConnectionService } from "../connection-service";

/**
 * Two writes to this agent's source chain must never be in flight at once: the conductor
 * refuses the loser with HeadMoved, and nothing retries it. The queue is the only thing that
 * serialises them, and it holds until a call is abandoned, at the 65s timeout or by a dropped
 * connection: the slot passes on while that call may still be committing. Which files may
 * dispatch outside the queue is a whole-tree rule, held in
 * src/__tests__/source-conventions.test.ts.
 */

const ALLIANCE = { cap_secret: null, role_name: "alliance", zome_name: "transactor" };

/** A service whose conductor answers only when the test says so, over the real queue.
 *  `answers` is in dispatch order, so `answers[n]` settles `dispatched[n]`. */
function serviceOverPausedConductor() {
  const dispatched: string[] = [];
  const answers: Array<(value: unknown) => void> = [];

  const service = new ConnectionService();
  // A booted app, which is what releases the enforced boot trio's hold on every other call.
  (service as any).unytStore = { boot: { get: () => ({ appReady: true }) } };
  service.connect = (async () => ({
    callZome: (params: { fn_name: string }) => {
      dispatched.push(params.fn_name);
      return new Promise(resolve => answers.push(resolve));
    },
  })) as unknown as ConnectionService["connect"];

  return { service, dispatched, answers };
}

const call = (service: ConnectionService, fn_name: string, payload: unknown = {}) =>
  service.enqueueZomeCall({ ...ALLIANCE, fn_name, payload });

/** Let the queue dispatch: enqueue → processZomeCall → callZome → connect all await. */
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

function silenceQueueLogging() {
  beforeEach(() => {
    vi.spyOn(console, "debug").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // The call history persists to IndexedDB, which happy-dom does not provide.
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });
}

describe("writes enqueued together", () => {
  silenceQueueLogging();

  it("reach the conductor one at a time, the second only once the first has answered", async () => {
    const { service, dispatched, answers } = serviceOverPausedConductor();

    const inFlight = new Map([
      ["create_commitment", call(service, "create_commitment")],
      ["create_proposal", call(service, "create_proposal")],
    ]);
    await settle();

    expect(dispatched).toHaveLength(1);

    // Whichever the queue picked first: the other one must still be waiting on it.
    answers[0]!("first-hash");
    await expect(inFlight.get(dispatched[0]!)).resolves.toBe("first-hash");
    await settle();

    expect(dispatched).toHaveLength(2);
    answers[1]!("second-hash");
    await expect(inFlight.get(dispatched[1]!)).resolves.toBe("second-hash");
  });

  it("are both sent when they are the same payment twice, never collapsed into one", async () => {
    const { service, dispatched, answers } = serviceOverPausedConductor();

    // Two genuine payments of the same amount to the same person, with no note, are
    // byte-identical: the payload carries no nonce. Only the read-only test in
    // enqueueZomeCall keeps them out of the in-flight dedup, and one hash answering both
    // would leave the ledger short of what the app said it sent.
    const payment = {
      counterparty: "uhCAk_counterparty",
      amount: { "0": "100" },
      note: null,
      lane_definitions: [],
    };
    const first = call(service, "create_commitment", payment);
    const second = call(service, "create_commitment", payment);
    await settle();

    expect(dispatched).toEqual(["create_commitment"]);

    answers[0]!("first-hash");
    await expect(first).resolves.toBe("first-hash");
    await settle();

    expect(dispatched).toEqual(["create_commitment", "create_commitment"]);
    answers[1]!("second-hash");
    await expect(second).resolves.toBe("second-hash");
  });
});

describe("a write behind a queue of reads", () => {
  silenceQueueLogging();

  // Making a payment wait is acceptable only because it waits for the call in flight rather
  // than for the backlog. That is one clause of sortZomeCalls, and this holds it: drop the
  // clause and the payment goes last instead of next.
  it("goes next, ahead of the reads already waiting", async () => {
    const { service, dispatched, answers } = serviceOverPausedConductor();

    const inFlight = call(service, "get_history");
    await settle();
    expect(dispatched).toEqual(["get_history"]);

    call(service, "get_transaction");
    call(service, "get_actionable_transactions");
    // On the bypass list, which outranks everything else while the app is still booting.
    call(service, "get_current_global_definition");
    call(service, "create_commitment");
    await settle();
    expect(dispatched).toHaveLength(1);

    answers[0]!("history");
    await inFlight;
    await settle();

    expect(dispatched[1]).toBe("create_commitment");
  });
});
