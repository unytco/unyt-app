import { BaseDB } from "./base-db";

export interface TransferInRequest {
  id: string;
  mirroring_agent_address: string;
  amount: Record<string, string>;
  contract_address: string;
  timestamp: number;
  status: "pending" | "completed" | "dismissed";
  lane_id: string | null;
}

class TransferInRequestsDB extends BaseDB {
  transferInRequests: import("dexie").Table<TransferInRequest, string>;

  constructor() {
    // @ts-ignore
    const version = __APP_VERSION__ || "0.0.0";
    const dbName = `TransferInRequests-${version}`;
    super(dbName);
    this.version(1).stores({
      transferInRequests: "id, timestamp, status, mirroring_agent_address",
    });
    this.transferInRequests = this.table("transferInRequests");
  }

  async addTransferInRequest(
    request: Omit<TransferInRequest, "id"> & { id?: string }
  ): Promise<string> {
    // Use provided ID or generate one
    const id = request.id || `${request.timestamp}_${request.mirroring_agent_address}`;
    try {
      await this.transferInRequests.add({ ...request, id });
      console.log("Transfer in request added to database:", id);
      return id;
    } catch (e: any) {
      console.error("Error adding transfer in request:", e);
      // If it's a constraint error, then the request already exists - update it instead of throwing
      if (e.name === "ConstraintError") {
        await this.transferInRequests.put({ ...request, id });
        console.log("Transfer in request updated in database:", id);
        return id;
      }
      throw e;
    }
  }

  async getTransferInRequests(
    status?: "pending" | "completed" | "dismissed"
  ): Promise<TransferInRequest[]> {
    if (status) {
      return await this.transferInRequests.where("status").equals(status).toArray();
    }
    return await this.transferInRequests.toArray();
  }

  async getPendingTransferInRequests(): Promise<TransferInRequest[]> {
    return await this.getTransferInRequests("pending");
  }

  /** Pending requests whose lane could not be resolved when they arrived. Every
   * view reads an absent lane as the fallback one, so until these are refiled a
   * lane-scoped request is offered under the wrong lane. Pending only: a request
   * already completed or dismissed is not acted on again, and scanning the whole
   * table on every signal would grow without bound. */
  async getUnfiledTransferInRequests(): Promise<TransferInRequest[]> {
    return await this.transferInRequests
      .where("status")
      .equals("pending")
      .filter(request => request.lane_id == null)
      .toArray();
  }

  async setTransferInRequestLane(id: string, lane_id: string): Promise<void> {
    await this.transferInRequests.update(id, { lane_id });
  }

  async updateTransferInRequestStatus(
    id: string,
    status: "pending" | "completed" | "dismissed"
  ): Promise<void> {
    await this.transferInRequests.update(id, { status });
  }

  async deleteTransferInRequest(id: string): Promise<void> {
    await this.transferInRequests.delete(id);
  }

  async clearTransferInRequests(): Promise<void> {
    await this.transferInRequests.clear();
  }
}

export const transferInRequestsDB = new TransferInRequestsDB();
