import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Unit tests for TransactionService — the zome boundary for the transaction
 * reducers (accept / reject / reclaim / create). Mocks only the connection
 * layer; the payload assembly, the tx_type dispatch in acceptTransaction, the
 * TTL cache invalidation after mutations, and the DHT-propagation retry
 * wrapper are exercised for real.
 */

// Mock the connection-service module so we can inspect enqueueZomeCall/callZome
// and control the unytStore the service pulls lane definitions from.
vi.mock("../../client/connection-service", () => ({
  connectionService: {
    enqueueZomeCall: vi.fn(),
    callZome: vi.fn(),
    unytStore: undefined,
    client: undefined,
  },
}));

import { connectionService } from "../../client/connection-service";
import type { Transaction } from "../../../types/transactions";
import { TransactionService } from "../transaction-service";

const enqueueZomeCall = connectionService.enqueueZomeCall as ReturnType<typeof vi.fn>;
const callZome = (connectionService as any).callZome as ReturnType<typeof vi.fn>;

const LANE_DEFS = ["uhCEk_lane_def_1", "uhCEk_lane_def_2"];

/** Minimal unytStore: lane-definition lookup + boot signal. */
function makeStore(appReady = false) {
  return {
    getLaneDefinitionsForUnitMap: vi.fn(async () => LANE_DEFS),
    boot: { get: () => ({ appReady }) },
  };
}

function makeTx(id: string, tx_type: string): Transaction {
  return { id, tx_type } as unknown as Transaction;
}

/** All enqueueZomeCall invocations for one extern. */
function callsTo(fnName: string) {
  return enqueueZomeCall.mock.calls.filter((c: any[]) => c[0].fn_name === fnName);
}

let svc: TransactionService;

beforeEach(() => {
  enqueueZomeCall.mockReset();
  callZome.mockReset();
  (connectionService as any).unytStore = makeStore();
  svc = new TransactionService();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("TransactionService.acceptTransaction", () => {
  it("Proposal → create_commit_to_proposal with { proposal: id, note: null }", async () => {
    enqueueZomeCall.mockResolvedValueOnce("commit-hash-1");

    const returned = await svc.acceptTransaction(makeTx("uhCkk_prop_1", "Proposal"));

    expect(enqueueZomeCall).toHaveBeenCalledTimes(1);
    expect(enqueueZomeCall).toHaveBeenCalledWith({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "create_commit_to_proposal",
      payload: { proposal: "uhCkk_prop_1", note: null },
    });
    expect(returned).toBe("commit-hash-1");
  });

  it("Commitment → create_accept with { commitment: id, note: null }", async () => {
    const acceptResult = { id: "uhCkk_accept_1", tx_type: "Accept" };
    enqueueZomeCall.mockResolvedValueOnce(acceptResult);

    const returned = await svc.acceptTransaction(makeTx("uhCkk_comm_1", "Commitment"));

    expect(enqueueZomeCall).toHaveBeenCalledTimes(1);
    expect(enqueueZomeCall).toHaveBeenCalledWith({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "create_accept",
      payload: { commitment: "uhCkk_comm_1", note: null },
    });
    expect(returned).toBe(acceptResult);
  });

  it("unsupported tx_type rejects and makes no zome call", async () => {
    await expect(svc.acceptTransaction(makeTx("uhCkk_acc_1", "Accept"))).rejects.toThrow(
      "Cannot accept transaction of type: Accept"
    );
    expect(enqueueZomeCall).not.toHaveBeenCalled();
    expect(callZome).not.toHaveBeenCalled();
  });
});

describe("TransactionService.rejectTransaction", () => {
  it("calls ignore_notification with the full transaction object as payload", async () => {
    const tx = {
      id: "uhCkk_prop_2",
      tx_type: "Proposal",
      links: [{ tag: "x" }],
    } as unknown as Transaction;
    const ignored = { id: "uhCkk_ignored_1" };
    enqueueZomeCall.mockResolvedValueOnce(ignored);

    const returned = await svc.rejectTransaction(tx);

    expect(enqueueZomeCall).toHaveBeenCalledTimes(1);
    const arg = enqueueZomeCall.mock.calls[0]![0];
    expect(arg.cap_secret).toBeNull();
    expect(arg.role_name).toBe("alliance");
    expect(arg.zome_name).toBe("transactor");
    expect(arg.fn_name).toBe("ignore_notification");
    // Whole transaction (not just the id) is the payload.
    expect(arg.payload).toBe(tx);
    expect(returned).toBe(ignored);
  });
});

describe("TransactionService.reclaimBalance", () => {
  it("calls create_reclaim_balance with { rejection: id, note: null }", async () => {
    const reclaimed = { id: "uhCkk_reclaim_1" };
    enqueueZomeCall.mockResolvedValueOnce(reclaimed);

    const returned = await svc.reclaimBalance(makeTx("uhCkk_reject_1", "Reject"));

    expect(enqueueZomeCall).toHaveBeenCalledTimes(1);
    expect(enqueueZomeCall).toHaveBeenCalledWith({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "create_reclaim_balance",
      payload: { rejection: "uhCkk_reject_1", note: null },
    });
    expect(returned).toBe(reclaimed);
  });
});

describe("TransactionService.createCommitment", () => {
  const amount = { "0": "100", "1": "5" };

  it("assembles the payload (amount, counterparty, note, lane_definitions from the store) and returns { id: result }", async () => {
    enqueueZomeCall.mockResolvedValueOnce("uhCkk_commitment_hash");

    const returned = await svc.createCommitment(amount, "uhCAk_counterparty", "thanks");

    const store = (connectionService as any).unytStore;
    expect(store.getLaneDefinitionsForUnitMap).toHaveBeenCalledWith(amount);

    expect(enqueueZomeCall).toHaveBeenCalledTimes(1);
    expect(enqueueZomeCall).toHaveBeenCalledWith({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "create_commitment",
      payload: {
        counterparty: "uhCAk_counterparty",
        amount,
        note: "thanks",
        lane_definitions: LANE_DEFS,
      },
    });
    // The zome returns an ActionHash string; the service wraps it as { id }.
    expect(returned).toEqual({ id: "uhCkk_commitment_hash" });
  });

  it("still goes through the queue when boot reports appReady", async () => {
    (connectionService as any).unytStore = makeStore(true);
    enqueueZomeCall.mockResolvedValueOnce("uhCkk_ready_hash");

    const returned = await svc.createCommitment(amount, "uhCAk_counterparty");

    expect(enqueueZomeCall).toHaveBeenCalledTimes(1);
    expect(enqueueZomeCall.mock.calls[0]![0].fn_name).toBe("create_commitment");
    expect(callZome).not.toHaveBeenCalled();
    expect(returned).toEqual({ id: "uhCkk_ready_hash" });
  });
});

describe("TransactionService.createProposal", () => {
  it("assembles the same payload shape via create_proposal, with note null when omitted", async () => {
    const amount = { "0": "42" };
    enqueueZomeCall.mockResolvedValueOnce("uhCkk_proposal_hash");

    const returned = await svc.createProposal(amount, "uhCAk_counterparty");

    expect(enqueueZomeCall).toHaveBeenCalledTimes(1);
    expect(enqueueZomeCall).toHaveBeenCalledWith({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "create_proposal",
      payload: {
        counterparty: "uhCAk_counterparty",
        amount,
        note: null,
        lane_definitions: LANE_DEFS,
      },
    });
    expect(returned).toEqual({ id: "uhCkk_proposal_hash" });
  });

  it("still goes through the queue when boot reports appReady", async () => {
    (connectionService as any).unytStore = makeStore(true);
    enqueueZomeCall.mockResolvedValueOnce("uhCkk_ready_hash");

    const returned = await svc.createProposal({ "0": "42" }, "uhCAk_counterparty");

    expect(enqueueZomeCall).toHaveBeenCalledTimes(1);
    expect(enqueueZomeCall.mock.calls[0]![0].fn_name).toBe("create_proposal");
    expect(callZome).not.toHaveBeenCalled();
    expect(returned).toEqual({ id: "uhCkk_ready_hash" });
  });
});

describe("TransactionService cache invalidation", () => {
  it("acceptTransaction invalidates the status cache: getStatus refetches instead of serving stale", async () => {
    enqueueZomeCall.mockImplementation(async (req: any) => {
      if (req.fn_name === "get_status") return { status: "Pending" };
      if (req.fn_name === "create_accept") return { id: "uhCkk_accept_1" };
      throw new Error(`unexpected zome call: ${req.fn_name}`);
    });

    // Two reads → one zome call (15s TTL cache, same object served back).
    const s1 = await svc.getStatus("uhCkk_comm_1");
    const s2 = await svc.getStatus("uhCkk_comm_1");
    expect(s2).toBe(s1);
    expect(callsTo("get_status")).toHaveLength(1);

    await svc.acceptTransaction(makeTx("uhCkk_comm_1", "Commitment"));

    // Post-accept read must hit the zome again.
    await svc.getStatus("uhCkk_comm_1");
    expect(callsTo("get_status")).toHaveLength(2);
  });

  it("getStatus throws a clear error when the backend returns no status (no TypeError on null)", async () => {
    enqueueZomeCall.mockImplementation(async (req: any) => {
      if (req.fn_name === "get_status") return null;
      throw new Error(`unexpected zome call: ${req.fn_name}`);
    });

    await expect(svc.getStatus("uhCkk_missing")).rejects.toThrow(/No status returned/);
  });

  it("rejectTransaction invalidates the transaction cache: getTransaction refetches", async () => {
    enqueueZomeCall.mockImplementation(async (req: any) => {
      if (req.fn_name === "get_transaction") return { id: req.payload };
      if (req.fn_name === "ignore_notification") return { id: "uhCkk_ignored_1" };
      throw new Error(`unexpected zome call: ${req.fn_name}`);
    });

    await svc.getTransaction("uhCkk_prop_1");
    await svc.getTransaction("uhCkk_prop_1");
    expect(callsTo("get_transaction")).toHaveLength(1);

    await svc.rejectTransaction(makeTx("uhCkk_prop_1", "Proposal"));

    await svc.getTransaction("uhCkk_prop_1");
    expect(callsTo("get_transaction")).toHaveLength(2);
  });

  it("getTransaction maps a not-yet-propagated error to { id: null } and does not cache it", async () => {
    enqueueZomeCall
      .mockRejectedValueOnce(new Error("Failed to get Record uhCkk_x"))
      .mockResolvedValueOnce({ id: "uhCkk_late_1" });

    const first = await svc.getTransaction("uhCkk_late_1");
    expect(first).toEqual({ id: null });

    // The miss was not cached — the next read goes back to the zome.
    const second = await svc.getTransaction("uhCkk_late_1");
    expect(second).toEqual({ id: "uhCkk_late_1" });
    expect(callsTo("get_transaction")).toHaveLength(2);
  });
});

describe("TransactionService retry on DHT propagation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("retries a transient DHT propagation failure and succeeds", async () => {
    enqueueZomeCall
      .mockRejectedValueOnce(new Error("Mandatory record is missing from the DHT"))
      .mockResolvedValueOnce("commit-hash-after-retry");

    const pending = svc.acceptTransaction(makeTx("uhCkk_prop_1", "Proposal"));
    // retryOnDHTPropagation sleeps 5s before the second attempt.
    await vi.runAllTimersAsync();

    await expect(pending).resolves.toBe("commit-hash-after-retry");
    expect(enqueueZomeCall).toHaveBeenCalledTimes(2);
    expect(enqueueZomeCall.mock.calls[1]![0].fn_name).toBe("create_commit_to_proposal");
  });

  it("propagates a permanent error immediately without retrying", async () => {
    enqueueZomeCall.mockRejectedValueOnce(new Error("InvalidCommit: counterparty not found"));

    await expect(svc.rejectTransaction(makeTx("uhCkk_prop_1", "Proposal"))).rejects.toThrow(
      "InvalidCommit: counterparty not found"
    );
    expect(enqueueZomeCall).toHaveBeenCalledTimes(1);
  });

  it("gives up after 3 retries (4 attempts) when the transient error persists", async () => {
    enqueueZomeCall.mockRejectedValue(new Error("Link does not exist"));

    const settled = svc
      .reclaimBalance(makeTx("uhCkk_reject_1", "Reject"))
      .then(() => null as Error | null)
      .catch((e: Error) => e);
    // Walk through the 5s / 10s / 15s backoff sleeps.
    await vi.runAllTimersAsync();

    const err = await settled;
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toBe("Link does not exist");
    expect(enqueueZomeCall).toHaveBeenCalledTimes(4);
  });

  it("fails an accept on a consumed link at once, without the 30s of retries", async () => {
    // The accept button exists only because the commitment's notification link was
    // read locally, so a missing link means already accepted, not not-yet-arrived.
    enqueueZomeCall.mockRejectedValue(new Error("Link does not exist"));

    const settled = svc
      .create_accept("uhCkk_commitment_1")
      .then(() => null as Error | null)
      .catch((e: Error) => e);
    await vi.runAllTimersAsync();

    const err = await settled;
    expect(err!.message).toBe("Link does not exist");
    expect(enqueueZomeCall).toHaveBeenCalledTimes(1);
  });

  it("still retries an accept through a genuine propagation delay", async () => {
    enqueueZomeCall
      .mockRejectedValueOnce(new Error("Mandatory record is missing from the DHT"))
      .mockResolvedValueOnce("uhCkk_accept");

    const pending = svc.create_accept("uhCkk_commitment_1");
    await vi.runAllTimersAsync();

    await expect(pending).resolves.toBe("uhCkk_accept");
    expect(enqueueZomeCall).toHaveBeenCalledTimes(2);
  });
});

describe("TransactionService.executeRave: the global definition it names", () => {
  /** How a conductor reports the DNA refusing a RAVE that names `hash` out of its window.
   * `reason` stands for the DNA's text after the hash, which carries a source path. */
  function notInEffect(
    hash: string,
    reason = 'which is not in effect: rave_engine::types::entries::global_definition:120: Guest("Lane definition has expired")'
  ): Error {
    return new Error(
      `Source chain error: InvalidCommit error: Validation failed while committing: RAVE names global definition ${hash}, ${reason}`
    );
  }

  function network(ids: string[], rave: (definition: string) => unknown) {
    enqueueZomeCall.mockImplementation(async ({ fn_name, payload }: any) => {
      if (fn_name === "get_current_global_definition") return { id: ids.shift() };
      if (fn_name === "execute_rave") return rave(payload.global_definition);
      return null;
    });
  }

  function definitionsNamed(): string[] {
    return callsTo("execute_rave").map((c: any[]) => c[0].payload.global_definition);
  }

  beforeEach(async () => {
    const { globalDefinitionService } = await import("../global-definition-service");
    globalDefinitionService.invalidateGlobalDefCache();
  });

  it("names the definition in force once the cached one is refused as no longer in effect", async () => {
    network(["uhCkk_gd_old", "uhCkk_gd_new"], definition => {
      if (definition === "uhCkk_gd_old") throw notInEffect("uhCkk_gd_old");
      return "uhCkk_rave";
    });

    await expect(svc.executeRave("uhCkk_ea", {})).resolves.toBe("uhCkk_rave");

    expect(definitionsNamed()).toEqual(["uhCkk_gd_old", "uhCkk_gd_new"]);
    expect(callsTo("get_current_global_definition").map((c: any[]) => c[0].payload)).toEqual([
      null,
      null,
    ]);
  });

  it("recognises the refusal whatever the DNA's reason after the hash says", async () => {
    network(["uhCkk_gd_old", "uhCkk_gd_new"], definition => {
      if (definition === "uhCkk_gd_old") {
        throw notInEffect("uhCkk_gd_old", 'which lapsed: rave_engine::moved:7: Guest("x")');
      }
      return "uhCkk_rave";
    });

    await expect(svc.executeRave("uhCkk_ea", {})).resolves.toBe("uhCkk_rave");
    expect(definitionsNamed()).toEqual(["uhCkk_gd_old", "uhCkk_gd_new"]);
  });

  it("recognises the refusal when it arrives as a plain object", async () => {
    network(["uhCkk_gd_old", "uhCkk_gd_new"], definition => {
      if (definition === "uhCkk_gd_old") throw { message: notInEffect("uhCkk_gd_old").message };
      return "uhCkk_rave";
    });

    await expect(svc.executeRave("uhCkk_ea", {})).resolves.toBe("uhCkk_rave");
    expect(definitionsNamed()).toEqual(["uhCkk_gd_old", "uhCkk_gd_new"]);
  });

  it("gives up with the refusal when the network still names the refused definition, as a lapsed one does", async () => {
    network(["uhCkk_gd_old", "uhCkk_gd_old"], () => {
      throw notInEffect("uhCkk_gd_old");
    });

    await expect(svc.executeRave("uhCkk_ea", {})).rejects.toThrow("which is not in effect");
    expect(definitionsNamed()).toEqual(["uhCkk_gd_old"]);
  });

  it("gives up with the refusal, not the read's error, when the definition in force cannot be read", async () => {
    let reads = 0;
    enqueueZomeCall.mockImplementation(async ({ fn_name }: any) => {
      if (fn_name === "get_current_global_definition") {
        if (reads++ === 0) return { id: "uhCkk_gd_old" };
        throw new Error("Zome call timeout");
      }
      if (fn_name === "execute_rave") throw notInEffect("uhCkk_gd_old");
      return null;
    });

    await expect(svc.executeRave("uhCkk_ea", {})).rejects.toThrow("which is not in effect");
    expect(definitionsNamed()).toEqual(["uhCkk_gd_old"]);
  });

  it("does not read the definition again for any other refusal", async () => {
    network(["uhCkk_gd_old", "uhCkk_gd_new"], () => {
      throw new Error("InvalidCommit: the executor is not authorized");
    });

    await expect(svc.executeRave("uhCkk_ea", {})).rejects.toThrow("not authorized");
    expect(callsTo("get_current_global_definition")).toHaveLength(1);
  });
});
