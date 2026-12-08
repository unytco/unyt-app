// The transfer in store against a REAL Dexie and a real IndexedDB. The lane refile
// reads through an index, and an in-memory fake that filters linearly would answer
// the same whether the query names one or not.

import "fake-indexeddb/auto";
import { describe, it, expect, beforeEach } from "vitest";
import { transferInRequestsDB, type TransferInRequest } from "../transfer-in-requests-db";

function request(overrides: Partial<TransferInRequest>): TransferInRequest {
  return {
    id: "request",
    mirroring_agent_address: "agent",
    amount: { "0": "1" },
    contract_address: "0xabc",
    timestamp: 1,
    status: "pending",
    lane_id: null,
    ...overrides,
  };
}

describe("the transfer in requests still waiting on a lane", () => {
  beforeEach(async () => {
    await transferInRequestsDB.clearTransferInRequests();
  });

  it("are the pending ones with no lane, and only those", async () => {
    await transferInRequestsDB.addTransferInRequest(request({ id: "unfiled" }));
    await transferInRequestsDB.addTransferInRequest(request({ id: "filed", lane_id: "lane-1" }));
    await transferInRequestsDB.addTransferInRequest(
      request({ id: "dismissed", status: "dismissed" })
    );
    await transferInRequestsDB.addTransferInRequest(
      request({ id: "completed", status: "completed" })
    );

    const unfiled = await transferInRequestsDB.getUnfiledTransferInRequests();

    // A settled request is not offered again and its lane is no longer what
    // anything reads it by, so re-resolving one is work that only grows.
    expect(unfiled.map(row => row.id)).toEqual(["unfiled"]);
  });

  it("lose the one that gets a lane, and keep the rest", async () => {
    await transferInRequestsDB.addTransferInRequest(request({ id: "a" }));
    await transferInRequestsDB.addTransferInRequest(request({ id: "b" }));

    await transferInRequestsDB.setTransferInRequestLane("a", "lane-1");

    const rows = await transferInRequestsDB.getTransferInRequests();
    expect(rows.find(row => row.id === "a")!.lane_id).toBe("lane-1");
    expect(rows.find(row => row.id === "b")!.lane_id).toBeNull();
    expect(await transferInRequestsDB.getUnfiledTransferInRequests()).toHaveLength(1);
  });
});
