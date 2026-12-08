import type { MigrationPackage } from "../services/migration-open-service";
import { decodeNetworkJoiningInfo, type NetworkJoiningInfo } from "./network-joining-info";

const STORAGE_KEY = "unyt-pending-join";

export interface PendingJoinMigration {
  /** The DNA checks its notary signatures and agent before the chain opens on it. */
  package: MigrationPackage;
  fromDnaB64: string;
  toDnaB64: string;
}

export interface PendingJoin {
  agentKey: string;
  joiningServiceUrl: string;
  happId?: string;
  joiningCode?: string;
  email?: string;
  migration?: PendingJoinMigration;
}

export interface ResumableJoin {
  pending: PendingJoin & { joiningCode: string };
  decoded: NetworkJoiningInfo;
}

/**
 * Only this record says which network a join the app was closed during was joining: the agent
 * key is in lair either way. `localStorage`, not `sessionStorage`, so it outlives the process.
 */
export function recordPendingJoin(pending: PendingJoin): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(pending));
  } catch (e) {
    console.warn("[pending-join-store] Could not record the pending join, storage unavailable:", e);
  }
}

const OPTIONAL_STRINGS = ["happId", "joiningCode", "email"] as const;

/** An unreadable record is cleared, so it is reported once and not on every read. */
export function readPendingJoin(): PendingJoin | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch (e) {
    console.warn("[pending-join-store] Could not read the pending join:", e);
    return null;
  }
  if (!raw) return null;
  let parsed: Partial<PendingJoin> | null;
  try {
    parsed = JSON.parse(raw) as Partial<PendingJoin> | null;
  } catch {
    parsed = null;
  }
  const readable =
    typeof parsed?.agentKey === "string" &&
    typeof parsed.joiningServiceUrl === "string" &&
    OPTIONAL_STRINGS.every(
      field => parsed?.[field] === undefined || typeof parsed[field] === "string"
    );
  if (!readable) {
    console.warn("[pending-join-store] Clearing an unreadable pending join record");
    clearPendingJoin();
    return null;
  }
  return parsed as PendingJoin;
}

/** A record with no joining code resumes only on the boot screen, through `readBootJoin`. A
 * record for an installed network is one its install missed clearing: resuming it would install
 * the network twice. */
export function readResumableJoin(
  isInstalled: (dnaHash: Uint8Array) => boolean
): ResumableJoin | null {
  const pending = readPendingJoin();
  if (!pending?.joiningCode) return null;
  let decoded: NetworkJoiningInfo;
  try {
    decoded = decodeNetworkJoiningInfo(pending.joiningCode);
  } catch (e) {
    console.warn("[pending-join-store] Clearing a pending join whose code does not decode:", e);
    clearPendingJoin();
    return null;
  }
  if (isInstalled(decoded.originalDnaHash)) {
    console.info("[pending-join-store] Clearing a pending join whose network is installed");
    clearPendingJoin();
    return null;
  }
  return { pending: { ...pending, joiningCode: pending.joiningCode }, decoded };
}

export function readBootJoin(agentKey: string, joiningServiceUrl: string): PendingJoin | null {
  const pending = readPendingJoin();
  return pending &&
    !pending.joiningCode &&
    pending.agentKey === agentKey &&
    pending.joiningServiceUrl === joiningServiceUrl
    ? pending
    : null;
}

export function clearPendingJoin(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (e) {
    console.warn("[pending-join-store] Could not clear the pending join, storage unavailable:", e);
  }
}
