import { AppInfoResponse, encodeHashToBase64 } from "@holochain/client";
import { connectionService } from "./connection-service";

/**
 * Interface for DNA information
 */
export interface DnaInfo {
  version: string;
  dnaHash: string;
  fullDnaHash: Uint8Array | null;
  appName: string;
}

const MAX_RETRIES = 10; // Increased retries for slower standalone boot
const APP_INFO_TIMEOUT_MS = 5000;
const RETRY_PAUSE_MS = 1000;

/** How long the lookup can take to report its own failure: every attempt spending its
 * whole timeout, with a pause between each pair. A real ceiling rather than the read's
 * share of one, because `getAppInfo` bounds the connect too. A caller that gives up
 * sooner reports its own timeout in place of the cause. */
export const DNA_LOOKUP_WORST_CASE_MS =
  MAX_RETRIES * APP_INFO_TIMEOUT_MS + (MAX_RETRIES - 1) * RETRY_PAUSE_MS;

/**
 * Service for handling DNA-related information
 */
export class DnaService {
  private dnaInfoPromise: Promise<DnaInfo> | null = null;

  /**
   * Retrieves DNA information from the conductor. One lookup serves every caller in
   * a session, and `connectionService.resetVolatileState()` clears it on every
   * teardown and reconnect, so no CACHED answer outlives the app it was read for. A
   * lookup already in flight when the app switches still resolves with the app it
   * started on, as it did before there was a cache. A failure is never cached.
   */
  async getDnaInfo(): Promise<DnaInfo> {
    const cached = this.dnaInfoPromise;
    if (cached) return cached;

    const inFlight: Promise<DnaInfo> = this._getDnaInfoInternal().catch(error => {
      if (this.dnaInfoPromise === inFlight) this.dnaInfoPromise = null;
      throw error;
    });
    this.dnaInfoPromise = inFlight;
    return inFlight;
  }

  clearCache(): void {
    this.dnaInfoPromise = null;
  }

  private async _getDnaInfoInternal(): Promise<DnaInfo> {
    let retryCount = 0;
    let lastError: unknown;

    while (retryCount < MAX_RETRIES) {
      try {
        const appInfo = await this.getAppInfo();
        if (!appInfo) {
          throw new Error("No app info available");
        }

        const cellInfoList = appInfo.cell_info["alliance"];
        if (!cellInfoList || cellInfoList.length === 0) {
          throw new Error("Alliance role has no cells");
        }

        const cellInfoAny = cellInfoList[0] as any;

        let dnaHash: Uint8Array;
        const type = (cellInfoAny.type || "").toLowerCase();
        if ("provisioned" in cellInfoAny || type === "provisioned") {
          const data = cellInfoAny.provisioned || cellInfoAny.value;
          dnaHash = data.cell_id[0];
        } else if ("stem" in cellInfoAny || type === "stem") {
          throw new Error("Cell is still in 'stem' state (initializing)");
        } else {
          const keys = Object.keys(cellInfoAny).join(", ");
          throw new Error(`Unknown cell state (keys: ${keys}, type: ${cellInfoAny.type})`);
        }

        // Convert to base64 and format for display
        const shortDnaHash = this.formatDnaHash(dnaHash);

        let appName = "Unyt";
        if (typeof (import.meta as any).env.VITE_APP_NAME !== "undefined") {
          appName = (import.meta as any).env.VITE_APP_NAME;
        }

        return {
          version: __APP_VERSION__ || "0.0.0",
          dnaHash: shortDnaHash,
          fullDnaHash: dnaHash,
          appName,
        };
      } catch (error) {
        lastError = error;
        retryCount++;
        console.warn(`DnaService: Attempt ${retryCount} to get DNA info failed:`, error);
        if (retryCount >= MAX_RETRIES) break;
        await new Promise(resolve => setTimeout(resolve, RETRY_PAUSE_MS));
      }
    }

    // Exhaustion is a failure, not a value: a `fullDnaHash: null` fallback reads as
    // an answer, and `app-element` gates the migration chokepoint on that hash being
    // truthy behind a catch that only logs.
    const detail = lastError instanceof Error ? lastError.message : String(lastError);
    throw new Error(`Could not read DNA info after ${MAX_RETRIES} attempts: ${detail}`);
  }

  /**
   * Gets app information from the conductor. Two things it deliberately does not do.
   * It does not catch: the cause has to reach the retry loop, which names the last one
   * in what it throws, and catching here reported "no app info" for a refused
   * connection and a read timeout alike. And it bounds the whole attempt rather than
   * the read, because `connect()` falls through to a retry loop of its own that runs
   * for tens of minutes. That connect is single-flighted, so a later attempt joins the
   * same one. `null` stays the conductor's own answer for an app it does not have.
   */
  private async getAppInfo(): Promise<AppInfoResponse | null> {
    return await Promise.race([
      connectionService.connect().then(client => client.appInfo()),
      new Promise<null>((_, reject) =>
        setTimeout(() => reject(new Error("appInfo timeout")), APP_INFO_TIMEOUT_MS)
      ),
    ]);
  }

  /**
   * Formats a DNA hash for display
   */
  private formatDnaHash(dnaHash: Uint8Array): string {
    const hashBase64 = encodeHashToBase64(dnaHash);

    // Take first 5 chars and last 5 chars
    if (hashBase64.length > 10) {
      return `${hashBase64.substring(0, 5)}...${hashBase64.substring(hashBase64.length - 5)}`;
    }

    return hashBase64;
  }
}

// Create a singleton instance
export const dnaService = new DnaService();
