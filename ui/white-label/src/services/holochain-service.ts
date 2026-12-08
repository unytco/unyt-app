import { AppClient, AppInfoResponse, CapSecret } from "@holochain/client";
import { connectionService } from "./client/connection-service";
import { isWeaveContext } from "@theweave/api";

export class HolochainService {
  private client: AppClient | null = null;

  async connect(): Promise<AppClient> {
    if (this.client) return this.client;
    console.log("IS WEAVE CT", isWeaveContext());

    this.client = await connectionService.connect();
    return this.client;
  }

  async callZome<T = any>(params: {
    cap_secret: CapSecret | null;
    role_name: string;
    zome_name: string;
    fn_name: string;
    payload: any;
  }): Promise<T> {
    // Route through connectionService so calls go through the queue / retry path.
    return connectionService.enqueueZomeCall({
      cap_secret: params.cap_secret || null,
      role_name: params.role_name,
      zome_name: params.zome_name,
      fn_name: params.fn_name,
      payload: params.payload,
    });
  }

  async whoami() {
    return this.callZome({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "whoami",
      payload: null,
    });
  }

  async getAppInfo(): Promise<AppInfoResponse | null> {
    const client = await this.connect();
    return client.appInfo();
  }

  async getDnaInfo() {
    try {
      const appInfo = await this.getAppInfo();
      if (!appInfo) {
        throw new Error("No app info available");
      }

      const cellInfoList = appInfo.cell_info["alliance"];
      if (!cellInfoList || cellInfoList.length === 0) {
        throw new Error("Alliance role has no cells");
      }

      const cellInfo = cellInfoList[0] as any;
      let dnaHash: Uint8Array;

      if ("provisioned" in cellInfo) {
        dnaHash = cellInfo.provisioned.cell_id[0];
      } else if (cellInfo?.value?.cell_id) {
        dnaHash = cellInfo.value.cell_id[0];
      } else {
        throw new Error("No valid cell found");
      }

      // Convert to base64 and format for display
      const shortDnaHash = this.formatDnaHash(dnaHash);

      // Get the app version
      const version = "v0.8.1"; // This could be retrieved from elsewhere if needed

      return {
        version,
        dnaHash: shortDnaHash,
        fullDnaHash: dnaHash,
      };
    } catch (error) {
      console.error("Error getting DNA info:", error);
      return {
        version: "unknown version",
        dnaHash: "unknown dna", // Fallback to hardcoded value
        fullDnaHash: null,
      };
    }
  }

  private formatDnaHash(dnaHash: Uint8Array): string {
    // Convert the hash to a string
    const hashBase64 = btoa(String.fromCharCode(...new Uint8Array(dnaHash)));

    // Take first 5 chars and last 5 chars
    if (hashBase64.length > 10) {
      return `${hashBase64.substring(0, 5)}...${hashBase64.substring(hashBase64.length - 5)}`;
    }

    return hashBase64;
  }
}

// Create a singleton instance
export const holochainService = new HolochainService();
