import type { AppClient, HoloHashB64 } from "@holochain/client";
import { decodeHashFromBase64, encodeHashToBase64 } from "@holochain/client";
import { isWeaveContext, WAL, WeaveClient } from "@theweave/api";
import { Signal, SignalWatcher } from "@tnesh-stack/signals";
import { LitElement } from "lit";
import {
  extractBadgeText,
  extractNote,
} from "../../../components/transactions/shared/shared-render";
import { getCopy } from "../../../copy/copy";
import type { ConversionSheetExt } from "../../../types/conversion";
import { LaneResponse, UnitDetail } from "../../../types/lane";
import { CodeTemplate } from "../../../types/templates";
import { LedgerStatus, PaginationParams, Transaction } from "../../../types/transactions";
import { fireAndForget } from "../../../utils/fire-and-forget";
import { generateWAL } from "../../../utils/general";
import {
  attachReclaimsToRejectParents,
  getInteractionType,
  groupTransactionsByFlow,
} from "../../../utils/transaction-helpers";
import { laneService } from "../../components/admin/lane-service";
import { agreementService } from "../../components/agreement/agreement-service";
import { codeTemplateService } from "../../components/code-template-service";
import { globalDefinitionService } from "../../components/global-definition-service";
import { ledgerService } from "../../components/ledger-service";
import { transactionService } from "../../components/transaction-service";

import { statusService } from "../agent-status-service";
import { connectionService } from "../connection-service";
import { valueNetworkNow } from "../current-value-network";
import { customSignalGeneric, singleValueId, type CustomSignal } from "./signal";

import { RUNTIME_STATUS, RuntimeStatus } from "../../../types/runtime";

export interface BootState {
  status: RuntimeStatus;
  isConnecting: boolean;
  appReady: boolean;
  isInitializing: boolean;
  isProgenitor: boolean | undefined;
  /** Whether a global definition is in this agent's own store (connectionService
   * .checkLocalGlobalDefinition). Tri-state on purpose: `undefined` means the read
   * has not answered yet, and the setup wizard treats that as "don't know" rather
   * than "absent" — the difference between a considered decision and a flash. */
  hasLocalGlobalDefinition: boolean | undefined;
}

export interface SmartAgreement {
  id: string;
  title: string;
  code_template_id?: string;

  [key: string]: any;
}

const LEGACY_UNIT_CACHE_PREFIX = "local_units_";
const UNIT_CACHE_PREFIX = "unit_registry_";

function appVersion(): string {
  // @ts-ignore
  return __APP_VERSION__ || "0.0.0";
}

/**
 * Where this network's unit registry is cached. Neither axis subsumes the other: one device
 * holds several value networks on one app version, and one network is read by successive app
 * versions, whose `UnitDetail` shape can differ.
 *
 * The synchronous accessor, so a first paint never waits on a deadline-free wait. It also never
 * asks: only `currentValueNetwork` starts the network list loading. Both of its empty answers
 * mean the same thing to a cache, which is to leave it alone.
 */
function unitCacheKey(): string | undefined {
  const valueNetwork = valueNetworkNow();
  if (!valueNetwork) return undefined;
  return `${UNIT_CACHE_PREFIX}${valueNetwork}_${appVersion()}`;
}

/**
 * Entries written before the key named a network hold some network's units with no way to tell
 * which, so they are dropped rather than shown under a network they may not belong to. The cost
 * is a fetch before the registry paints, once per network on this app version.
 *
 * Superseded versions go with them, or every upgrade would orphan one entry per joined network.
 */
function pruneStaleUnitCaches(): void {
  const current = `_${appVersion()}`;
  for (const key of Object.keys(localStorage)) {
    const legacy = key.startsWith(LEGACY_UNIT_CACHE_PREFIX);
    const superseded = key.startsWith(UNIT_CACHE_PREFIX) && !key.endsWith(current);
    if (legacy || superseded) localStorage.removeItem(key);
  }
}

/** A cache that cannot be written costs a repaint on the next boot, never the units just read. */
function cacheUnitRegistry(key: string | undefined, units: UnitDetail[]): void {
  if (!key) return;
  try {
    localStorage.setItem(key, JSON.stringify(units));
  } catch (e) {
    console.warn("Fetched the unit registry but could not cache it:", e);
  }
}

const RETRY_DELAYS_MS = [15_000, 30_000, 60_000];

/**
 * Reads one value, answering an attempt that produced nothing with an error rather than an
 * empty list. An empty list reads as "the answer is nothing", which for a signal that has
 * never answered means a zero balance on screen instead of a loading one.
 *
 * The retry never gives up, because these signals have no poll and so the chain is their only
 * recovery: one that stopped left a balance the app could not read on its first attempt
 * unreadable for the rest of the session. It widens to the longest delay and stays there.
 * Every attempt that produces nothing arms it, including one made before the app is ready,
 * and only one is ever outstanding, so several failing refreshes cannot compound into several
 * chains. `target` is the signal's own accessor rather than the current store's, because
 * `connectionService.unytStore` is null through a teardown and the chain would end there.
 */
function retryingSingleValueFetch<T>(
  label: string,
  target: () => CustomSignal<T>,
  isReady: () => boolean,
  read: () => Promise<T>
): () => Promise<T[] | Error> {
  let attempt = 0;
  let pendingRetry: ReturnType<typeof setTimeout> | null = null;

  const holdsValue = (): boolean => {
    const result = target().get();
    return result?.status === "completed" && result.value.length > 0;
  };

  const cancelRetry = (): void => {
    if (pendingRetry === null) return;
    clearTimeout(pendingRetry);
    pendingRetry = null;
  };

  const armRetry = (): void => {
    if (pendingRetry !== null) return;
    const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)]!;
    attempt++;
    pendingRetry = setTimeout(() => {
      pendingRetry = null;
      void target()
        .refresh()
        .catch(e => console.warn(`${label} retry refresh failed:`, e))
        // A refresh that returns without fetching, because the first load is still in
        // flight, would otherwise end the chain having done nothing.
        .finally(() => {
          if (!holdsValue()) armRetry();
        });
    }, delay);
  };

  return async () => {
    if (!isReady()) {
      armRetry();
      return [];
    }
    try {
      const value = await read();
      if (value == null) throw new Error(`${label} answered nothing`);
      attempt = 0;
      cancelRetry();
      return [value];
    } catch (e) {
      console.warn(`Failed to fetch ${label}:`, e);
      armRetry();
      return e instanceof Error ? e : new Error(String(e));
    }
  };
}

export class UnytStore {
  public boot = new Signal.State<BootState>({
    status: { status: RUNTIME_STATUS.STARTING },
    isConnecting: true,
    appReady: false,
    isInitializing: false,
    isProgenitor: undefined,
    hasLocalGlobalDefinition: undefined,
  });

  /** True after preloadCriticalData() has successfully fetched all critical data (critical data is ledger, globalUnits, etc...). */
  public criticalDataPreloaded = new Signal.State<boolean>(false);

  /** True if preloadCriticalData() timed out before all data arrived. */
  public preloadTimedOut = new Signal.State<boolean>(false);

  public contacts = customSignalGeneric<any>({
    client: this.client,
    fetchCollection: async () => {
      const { contactsDB } = await import("../../db/contacts-db");
      return await contactsDB.getContacts();
    },
    identifyFn: (item: any) => item.pubkey,
    pollIntervalMs: 1000 * 60,
    sortFn: (a: any, b: any) => (a.name || "").localeCompare(b.name || ""),
  });

  public agentSettings = customSignalGeneric<any>({
    client: this.client,
    fetchCollection: async () => {
      const { agentSettingsDB } = await import("../../db/agent-settings-db");
      const settings = await agentSettingsDB.getSettings();
      return [settings]; // Wrap in array for customSignalGeneric
    },
    identifyFn: singleValueId,
    pollIntervalMs: 1000 * 60,
    sortFn: () => 0,
  });

  public agreements = customSignalGeneric<any>({
    client: this.client,
    fetchSingle: (id: HoloHashB64) => {
      return import("../../components/agreement/agreement-service").then(({ agreementService }) =>
        agreementService.getAgreementSimple(id).then(sa => [sa])
      );
    },
    fetchCollection: async () => {
      // Don't fetch until app is ready to prevent queue stalls and race conditions
      const boot = connectionService.unytStore?.boot.get();
      if (!boot?.appReady) {
        console.debug("Agreements signal: App not ready, skipping fetch...");
        return [];
      }

      const { agreementService } = await import("../../components/agreement/agreement-service");
      const types: Array<"Public" | "System" | "Lane" | "Private"> = [
        "Public",
        "System",
        "Lane",
        "Private",
      ];

      const results = await Promise.all(
        types.map(async t => {
          try {
            const agreements = await agreementService.getAgreements(t);
            if (!Array.isArray(agreements)) return [];
            return agreements.map((a: any) => ({
              ...a,
              agreement_type: t,
            }));
          } catch (e) {
            console.warn(`Failed to fetch agreements for folder ${t}:`, e);
            return [];
          }
        })
      );
      return results.flat();
    },
    identifyFn: (item: any) => item.id,
    pollIntervalMs: 1000 * 60 * 5,
    sortFn: (a: any, b: any) => (a.title || "").localeCompare(b.title || ""),
  });

  constructor(
    public client: AppClient,
    public weaveClient?: WeaveClient
  ) {}

  lanes = customSignalGeneric<LaneResponse>({
    client: this.client,
    localFetchCollection: async () => {
      return laneService.getAllLanes(true);
    },
    fetchCollection: async () => {
      // Don't fetch until app is ready to prevent hangs during boot
      const boot = connectionService.unytStore?.boot.get();
      if (!boot?.appReady) return [];
      try {
        return await laneService.getAllLanes(false);
      } catch (e) {
        // An Error, never a throw: refresh() answers a thrown fetch by setting the
        // signal to `error`, and every reader takes anything but `completed` as an
        // empty list, so one failed read empties the lane picker and unlabels every
        // lane-scoped row. Returning the Error holds what is already on screen.
        console.warn("Failed to fetch lanes:", e);
        return e instanceof Error ? e : new Error(String(e));
      }
    },
    mergeFn: (existing: LaneResponse, incoming: LaneResponse) => {
      const boot = connectionService.unytStore?.boot.get();
      if (boot?.isProgenitor && !incoming.definition && existing.definition) {
        return { ...incoming, definition: existing.definition };
      }
      return incoming;
    },
    sortFn: (a, b) => (a.basic_properties.name || "").localeCompare(b.basic_properties.name || ""),
    identifyFn: (item: LaneResponse) => item.basic_properties.id as unknown as HoloHashB64,
  });

  globalUnits = customSignalGeneric<UnitDetail>({
    client: this.client,
    localFetchCollection: async () => {
      try {
        pruneStaleUnitCaches();
        const key = unitCacheKey();
        if (!key) {
          console.debug("Unit registry: no value network named yet, so no cache to paint from.");
          return [];
        }

        const cached = localStorage.getItem(key);
        if (!cached || cached === "undefined") return [];
        const units: unknown = JSON.parse(cached);
        // An entry that is not a list of indexed units would reach `identifyFn` as one.
        // Dropping it clears it, so the same bad entry cannot fail every boot.
        if (!Array.isArray(units) || units.some(u => typeof u?.index !== "number")) {
          console.warn(`Discarding a unit registry cache that is not a list of units: ${key}`);
          localStorage.removeItem(key);
          return [];
        }
        return units as UnitDetail[];
      } catch (e) {
        console.warn("Could not read the cached unit registry, so the fetch is what paints:", e);
        return [];
      }
    },
    fetchCollection: async () => {
      // Don't fetch until app is ready to prevent race conditions during boot
      const boot = connectionService.unytStore?.boot.get();
      if (!boot?.appReady) {
        console.debug("Global units signal: App not ready, skipping fetch...");
        return [];
      }

      // Read before the await: a network switch while the fetch is in flight would otherwise
      // file the network being left under the key of the one being entered.
      const key = unitCacheKey();
      try {
        const globalUnits = await globalDefinitionService.getGlobalUnitsDetails();
        cacheUnitRegistry(key, globalUnits);
        return globalUnits;
      } catch (e) {
        console.warn("Failed to fetch global units:", e);
        return e instanceof Error ? e : new Error(String(e));
      }
    },
    sortFn: (a, b) => a.index - b.index,
    // A unit's index is its identity in the registry, which the DNA only ever adds to or
    // updates in place. With `persistant`, a fetch that answers nothing therefore leaves
    // the registry on screen rather than emptying it.
    identifyFn: (item: UnitDetail) => String(item.index) as HoloHashB64,
    persistant: true,
    pollIntervalMs: 1000 * 60 * 5, //Every five minutes
  });

  latestConversionSheet = customSignalGeneric<ConversionSheetExt>({
    client: this.client,
    localFetchCollection: async () => {
      try {
        const sheet = await globalDefinitionService.getLatestConversionSheet(true);
        return sheet ? [sheet] : [];
      } catch (e) {
        console.warn("Failed to read the local conversion sheet:", e);
        return [];
      }
    },
    fetchCollection: async () => {
      const boot = connectionService.unytStore?.boot.get();
      if (!boot?.appReady) {
        console.debug("Conversion sheet signal: App not ready, skipping fetch...");
        return [];
      }
      try {
        const sheet = await globalDefinitionService.getLatestConversionSheet();
        return sheet ? [sheet] : [];
      } catch (e) {
        console.warn("Failed to fetch latest conversion sheet:", e);
        return e instanceof Error ? e : new Error(String(e));
      }
    },
    sortFn: () => 0,
    identifyFn: singleValueId,
    persistant: true,
    pollIntervalMs: 1000 * 60 * 5,
  });

  transactions = customSignalGeneric<Transaction>({
    client: this.client,
    incompleteFn: (item: Transaction) => {
      return item.completeness === "Incomplete";
    },
    semicompleteFn: (item: Transaction) => {
      return item.completeness === "Unverified";
    },
    // localCompleteFn: (items: Transaction[]) => {
    //   return transactionService
    //     .completeNotificationLinks(items, true)
    //     .then((res: Transaction[]) => {
    //       return items.map(item => {
    //         const completedItem =
    //           res.find(r => r.id === item.id) ||
    //           res.find(r =>
    //             r.details?.GroupedParked?.attached_transactions?.some((t: Transaction) => t.id === item.id)
    //           );
    //         return completedItem || item;
    //       });
    //     });
    // },
    completeFn: (items: Transaction[]) => {
      return transactionService.completeNotificationLinks(items).then((res: Transaction[]) => {
        return items.map(item => {
          const completedItem =
            res.find(r => r.id === item.id) ||
            res.find(r =>
              r.details?.GroupedParked?.attached_transactions?.some(
                (t: Transaction) => t.id === item.id
              )
            );
          return completedItem || item;
        });
      });
    },
    secondCompleteFn: async (item: Transaction): Promise<Transaction> => {
      try {
        const isValid = await statusService.validRecord(decodeHashFromBase64(item.id));
        if (isValid instanceof Error) {
          console.warn("Error validating record for transaction", item.id, ":", isValid);
          return item;
        }
        if (isValid) {
          if (isWeaveContext()) {
            const wal: WAL = await generateWAL(item.id, {
              assetType: getInteractionType(item),
              title: extractBadgeText(item)?.label || getCopy("transaction"),
            });
            const nameAndBadge = extractBadgeText(item);
            connectionService.weaveClient?.notifyFrame([
              {
                title: `${nameAndBadge.label}`,
                body: `${extractNote(item)}`,
                notification_type: "new-action-item",
                icon_src: undefined,
                urgency: "high",
                timestamp: item.timestamp / 1000,
                aboutWal: wal,
                fromAgent: decodeHashFromBase64(item.creator),
              },
            ]);
          }
          return {
            ...item,
            completeness: "Complete",
          };
        } else {
          return item;
        }
      } catch (e) {
        console.error("Error in secondCompleteFn:", e);
        return item;
      }
    },
    localFetchCollection: () => {
      return transactionService.getActionableLinks(true);
    },
    fetchCollection: () => {
      return transactionService.getActionableLinks();
    },
    mergeFn: (existing: Transaction, incoming: Transaction) => {
      const existingLinks = existing.links || [];
      const incomingLinks = incoming.links || [];
      let mergedLinks = [...existingLinks];
      incomingLinks.forEach(link => {
        const linkTargetB64 = encodeHashToBase64(link.target);
        if (!mergedLinks.some(l => encodeHashToBase64(l.target) === linkTargetB64)) {
          mergedLinks.push(link);
        }
      });

      // return the one that isn't incomplete
      if (incoming.completeness === "Incomplete") {
        const result: Transaction = {
          ...existing,
          links: mergedLinks,
        };

        if (incoming.link_type !== undefined) {
          result.link_type = incoming.link_type;
        }

        // Only mark as Incomplete if existing isn't already further along
        const completeness =
          incoming.link_type === "Execute"
            ? existing.completeness === "Complete" || existing.completeness === "Unverified"
              ? existing.completeness
              : "Incomplete"
            : existing.completeness;
        if (completeness !== undefined) {
          result.completeness = completeness;
        }

        return result;
      } else {
        const result: Transaction = {
          ...incoming,
          links: mergedLinks,
        };

        // Preserve "Complete" if existing is already fully validated.
        result.completeness =
          existing.completeness === "Complete"
            ? "Complete"
            : incoming.completeness === "Complete"
              ? "Complete"
              : "Unverified";

        return result;
      }
    },
    tombstoneIdFn: (item: Transaction): string[] => {
      return item.links?.map(link => encodeHashToBase64(link.target)) || [];
    },
    sortFn: (a: Transaction, b: Transaction) => b.timestamp - a.timestamp,
    identifyFn: (item: Transaction) => item.id as unknown as HoloHashB64,
    pollIntervalMs: 1000 * 60 * 2.5, // Every 2.5 minutes,
    hurriedBySignals: true,
    persistant: true,
    reconcileEveryNTicks: 5, // Every 5th tick (~12.5 min): replace instead of merge to remove stale items
  });

  history = customSignalGeneric<Transaction>({
    client: this.client,
    fetchCollection: (pagination?: PaginationParams) => {
      return transactionService.getHistory(pagination);
    },
    sortFn: (a: Transaction, b: Transaction) => {
      const initiationTs = (tx: Transaction): number => {
        if (tx.history?.length) {
          let min = tx.timestamp;
          for (const h of tx.history) {
            if (h.timestamp < min) min = h.timestamp;
          }
          return min;
        }
        return tx.timestamp;
      };
      return initiationTs(b) - initiationTs(a);
    },
    identifyFn: (item: Transaction) => item.id as unknown as HoloHashB64,
    mergeFn: (existing: Transaction, incoming: Transaction) => {
      const merged = { ...incoming };
      if (
        merged.details &&
        typeof merged.details === "object" &&
        existing.details &&
        typeof existing.details === "object"
      ) {
        const variants = [
          "Accept",
          "Commitment",
          "Proposal",
          "Reclaim",
          "Receipt",
          "Reject",
        ] as const;
        for (const v of variants) {
          const exD = (existing.details as Record<string, any>)[v];
          const inD = (incoming.details as Record<string, any>)[v];
          const outD = (merged.details as Record<string, any>)[v];
          const inBal = inD?.ledger?.balance;
          const inHasBalance = inBal && typeof inBal === "object" && Object.keys(inBal).length > 0;
          if (exD?.ledger?.balance && !inHasBalance && outD) {
            (merged.details as Record<string, any>)[v] = {
              ...outD,
              ledger: { ...(outD.ledger || {}), balance: exD.ledger.balance },
            };
          }
        }
      }
      if (incoming.history === undefined && (existing.history?.length ?? 0) > 0)
        merged.history = existing.history;
      return merged;
    },
    persistant: true,
    paginated: true,
  });

  groupedHistory = new Signal.Computed<{
    parentTransactions: Transaction[];
    childTxIds: Set<string>;
  }>(() => {
    const result = this.history.get();
    const history = result?.status === "completed" ? result.value : [];
    const flat = attachReclaimsToRejectParents(history);
    const { parentTransactions, childTxIds } = groupTransactionsByFlow(flat);

    return {
      parentTransactions,
      childTxIds,
    };
  });

  ledger: CustomSignal<LedgerStatus> = customSignalGeneric<LedgerStatus>({
    client: this.client,
    fetchCollection: retryingSingleValueFetch(
      "ledger status",
      () => this.ledger,
      () => this.boot.get().appReady,
      () => ledgerService.getLedgerStatus()
    ),
    sortFn: () => 0,
    identifyFn: singleValueId,
    persistant: true,
  });

  creditLimit: CustomSignal<any> = customSignalGeneric<any>({
    client: this.client,
    fetchCollection: retryingSingleValueFetch(
      "credit limit",
      () => this.creditLimit,
      () => this.boot.get().appReady,
      () => ledgerService.getCreditLimit()
    ),
    sortFn: () => 0,
    identifyFn: singleValueId,
    persistant: true,
  });

  transferInRequests = customSignalGeneric<
    import("../../db/transfer-in-requests-db").TransferInRequest
  >({
    client: this.client,
    localFetchCollection: async () => {
      const { transferInRequestsDB } = await import("../../db/transfer-in-requests-db");
      return await transferInRequestsDB.getPendingTransferInRequests();
    },
    fetchCollection: async () => {
      const { transferInRequestsDB } = await import("../../db/transfer-in-requests-db");
      return await transferInRequestsDB.getPendingTransferInRequests();
    },
    sortFn: (a, b) => b.timestamp - a.timestamp,
    identifyFn: item => item.id as unknown as HoloHashB64,
    pollIntervalMs: 1000 * 60 * 1, // Every minute
  });

  publicAgreements = customSignalGeneric<SmartAgreement[]>({
    client: this.client,
    fetchSingle: (id: HoloHashB64) => {
      console.log("Fetching agreement with id:", id, decodeHashFromBase64(id));
      return agreementService.getAgreementSimple(id).then(sa => [sa]);
    },
    localFetchCollection: () => {
      return agreementService.getAgreements("Public", true);
    },
    fetchCollection: () => {
      return agreementService.getAgreements("Public");
    },
    sortFn: (a: SmartAgreement[], b: SmartAgreement[]) =>
      (a[a.length - 1]?.title || "").localeCompare(b[b.length - 1]?.title || ""),
  });

  systemAgreements = customSignalGeneric<SmartAgreement[]>({
    client: this.client,
    fetchSingle: (id: HoloHashB64) => {
      return agreementService.getAgreementSimple(id).then(sa => [sa]);
    },
    localFetchCollection: () => {
      return agreementService.getAgreements("System", true);
    },
    fetchCollection: () => {
      return agreementService.getAgreements("System");
    },
    sortFn: (a: SmartAgreement[], b: SmartAgreement[]) =>
      (a[a.length - 1]?.title || "").localeCompare(b[b.length - 1]?.title || ""),
  });

  laneAgreements = customSignalGeneric<SmartAgreement[]>({
    client: this.client,
    fetchSingle: (id: HoloHashB64) => {
      return agreementService.getAgreementSimple(id).then(sa => [sa]);
    },
    localFetchCollection: () => {
      return agreementService.getAgreements("Lane", true);
    },
    fetchCollection: () => {
      return agreementService.getAgreements("Lane");
    },
    sortFn: (a: SmartAgreement[], b: SmartAgreement[]) =>
      (a[a.length - 1]?.title || "").localeCompare(b[b.length - 1]?.title || ""),
  });

  privateAgreements = customSignalGeneric<SmartAgreement[]>({
    client: this.client,
    fetchSingle: (id: HoloHashB64) => {
      return agreementService.getAgreementSimple(id).then(sa => [sa]);
    },
    fetchCollection: () => {
      return agreementService.getAgreements("Private");
    },
    sortFn: (a: SmartAgreement[], b: SmartAgreement[]) =>
      (a[a.length - 1]?.title || "").localeCompare(b[b.length - 1]?.title || ""),
  });

  publicCodeTemplates = customSignalGeneric<CodeTemplate[]>({
    client: this.client,
    fetchSingle: (id: HoloHashB64) => {
      return codeTemplateService.getCodeTemplateSimple(id).then(ct => [ct]);
    },
    localFetchCollection: () => {
      return codeTemplateService.getCodeTemplatesByFolder("Public", true);
    },
    fetchCollection: () => {
      return codeTemplateService.getCodeTemplatesByFolder("Public");
    },
    sortFn: (a: CodeTemplate[], b: CodeTemplate[]) =>
      (a[a.length - 1]?.title || "").localeCompare(b[b.length - 1]?.title || ""),
  });

  systemCodeTemplates = customSignalGeneric<CodeTemplate[]>({
    client: this.client,
    fetchSingle: (id: HoloHashB64) => {
      return codeTemplateService.getCodeTemplateSimple(id).then(ct => [ct]);
    },
    localFetchCollection: () => {
      return codeTemplateService.getCodeTemplatesByFolder("System", true);
    },
    fetchCollection: () => {
      return codeTemplateService.getCodeTemplatesByFolder("System");
    },
    sortFn: (a: CodeTemplate[], b: CodeTemplate[]) =>
      (a[a.length - 1]?.title || "").localeCompare(b[b.length - 1]?.title || ""),
  });

  laneCodeTemplates = customSignalGeneric<CodeTemplate[]>({
    client: this.client,
    fetchSingle: (id: HoloHashB64) => {
      return codeTemplateService.getCodeTemplateSimple(id).then(ct => [ct]);
    },
    localFetchCollection: () => {
      return codeTemplateService.getCodeTemplatesByFolder("Lane", true);
    },
    fetchCollection: () => {
      return codeTemplateService.getCodeTemplatesByFolder("Lane");
    },
    sortFn: (a: CodeTemplate[], b: CodeTemplate[]) =>
      (a[a.length - 1]?.title || "").localeCompare(b[b.length - 1]?.title || ""),
  });

  privateCodeTemplates = customSignalGeneric<CodeTemplate[]>({
    client: this.client,
    fetchSingle: (id: HoloHashB64) => {
      return codeTemplateService.getCodeTemplateSimple(id).then(ct => [ct]);
    },
    fetchCollection: () => {
      return codeTemplateService.getCodeTemplatesByFolder("Private");
    },
    sortFn: (a: CodeTemplate[], b: CodeTemplate[]) =>
      (a[a.length - 1]?.title || "").localeCompare(b[b.length - 1]?.title || ""),
  });

  private _lanesRefreshRequested = false;

  // Mapping from unit index to lane definition hashes
  unitIndexToLaneDefinition = new Signal.Computed<Map<string, Set<string>>>(() => {
    const mapping = new Map<string, Set<string>>();
    const lanesResult = this.lanes.get();

    // Handle AsyncResult - get the actual lanes array if status is completed
    const lanes = lanesResult?.status === "completed" ? lanesResult.value : [];

    if (lanes && Array.isArray(lanes) && lanes.length > 0) {
      lanes.forEach(lane => {
        const serviceUnits = lane.definition?.service_units;
        if (serviceUnits && typeof serviceUnits === "object") {
          // service_units can be a Map<string, string> or plain object
          // where: key = unit index, value = unit definition hash
          const entries =
            serviceUnits instanceof Map
              ? Array.from(serviceUnits.entries())
              : Object.entries(serviceUnits);

          entries.forEach(([unitIndex, _unitDefHash]) => {
            // Map unit index to lane definition hash
            if (!mapping.has(unitIndex)) {
              mapping.set(unitIndex, new Set());
            }
            mapping.get(unitIndex)!.add(lane.definition.definition_hash);
          });
        }
      });
    } else {
      // If lanes are not loaded, trigger a refresh
      if (lanesResult?.status !== "completed" && !this._lanesRefreshRequested) {
        this._lanesRefreshRequested = true;
        this.lanes.refresh().catch(err => {
          console.warn("Failed to refresh lanes in computed signal:", err);
          this._lanesRefreshRequested = false;
        });
      }
    }

    return mapping;
  });

  // Method to get lane definitions from UnitMap
  async getLaneDefinitionsForUnitMap(unitMap: Record<string, string>): Promise<string[]> {
    const laneDefHashes = new Set<string>();

    // Wait for lanes to be loaded if they're still pending
    let lanesResult = this.lanes.get();

    if (lanesResult?.status === "pending") {
      // Lanes are already loading, just wait for them to complete
      console.log("Lanes are loading, waiting for completion...");

      // Poll until lanes are loaded or timeout after 10 seconds
      const maxAttempts = 20; // 20 attempts * 500ms = 10 seconds
      let attempts = 0;

      while (attempts < maxAttempts) {
        lanesResult = this.lanes.get();
        if (lanesResult?.status === "completed") {
          break;
        }
        console.debug("Lanes result:", lanesResult);
        // Wait 500ms before checking again
        await new Promise(resolve => setTimeout(resolve, 500));
        attempts++;
      }

      if (attempts >= maxAttempts) {
        console.warn("Timeout waiting for lanes to load");
      }
    } else if (lanesResult?.status !== "completed") {
      // Lanes are not loading and not completed, trigger a refresh
      console.log("Lanes not loaded, triggering refresh...");
      try {
        await this.lanes.refresh();
      } catch (err) {
        console.warn("Failed to refresh lanes:", err);
      }
    }

    // Now get the mapping - lanes should be loaded
    const mapping = this.unitIndexToLaneDefinition.get();

    if (!mapping || mapping.size === 0) {
      const finalLanesResult = this.lanes.get();
      if (
        finalLanesResult?.status === "completed" &&
        finalLanesResult.value &&
        finalLanesResult.value.length > 0
      ) {
        // Lanes are loaded but mapping is empty - this shouldn't happen
        console.warn(
          "Lanes are loaded but mapping is empty. Lanes count:",
          finalLanesResult.value.length
        );
      } else {
        console.warn("Failed to load lanes for unit mapping", finalLanesResult);
      }
    }

    for (const unitIndex of Object.keys(unitMap)) {
      // Skip index "0" (global/base unit) - doesn't need lane definition
      if (unitIndex === "0") continue;

      const laneDefHashSet = mapping?.get(unitIndex);
      if (laneDefHashSet && laneDefHashSet.size > 0) {
        // Add all lane definitions for this unit index
        laneDefHashSet.forEach(hash => laneDefHashes.add(hash));
      }
    }

    if (laneDefHashes.size === 0) return [];

    // A lane's newest definition is the pending one whenever an edit is waiting,
    // and a spend citing a pending definition is refused. The DNA answers which
    // version is in force; nothing in the lane list says it.
    const inForce = await connectionService.enqueueZomeCall({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "get_lane_definitions_in_force",
      payload: Array.from(laneDefHashes).map(hash => decodeHashFromBase64(hash)),
    });
    return (inForce as Uint8Array[]).map(hash => encodeHashToBase64(hash));
  }

  private _afterActionCallbacks: Set<() => void> = new Set();

  public onAfterAction(cb: () => void): () => void {
    this._afterActionCallbacks.add(cb);
    return () => this._afterActionCallbacks.delete(cb);
  }

  // A hidden page fires no animation frames, so the timer racing the frame is what makes
  // a refresh after an action land at all.
  private _refreshRAF: number | null = null;
  private _refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private static readonly REFRESH_BATCH_MS = 16;

  private _pendingIncludeTransactions = false;
  private _pendingBasicRefresh = false;

  private _refreshInFlight = false;

  private _cancelScheduledRefresh(): void {
    if (this._refreshRAF !== null) {
      cancelAnimationFrame(this._refreshRAF);
      this._refreshRAF = null;
    }
    if (this._refreshTimer !== null) {
      clearTimeout(this._refreshTimer);
      this._refreshTimer = null;
    }
  }

  /**
   * Batched refresh of common stores after a transaction action. Removals happen
   * immediately so the list responds at once; the network refreshes are debounced, and
   * a call arriving inside the window restarts it rather than extending a fixed one.
   */
  public refreshAfterAction(opts?: {
    removeTransactionId?: string | undefined;
    includeTransactions?: boolean | undefined;
  }): void {
    if (opts?.removeTransactionId) {
      this.transactions.removeItem(opts.removeTransactionId);
    }

    for (const cb of this._afterActionCallbacks) {
      try {
        cb();
      } catch (e) {
        console.error("afterAction callback error:", e);
      }
    }

    if (opts?.includeTransactions) {
      this._pendingIncludeTransactions = true;
    }

    this._pendingBasicRefresh = true;

    // If a refresh is already in flight, just accumulate instead of opening another window.
    if (this._refreshInFlight) return;

    this._cancelScheduledRefresh();

    const runBatch = () => {
      this._cancelScheduledRefresh();
      this._refreshInFlight = true;
      const includeTransactions = this._pendingIncludeTransactions;

      try {
        const defaultHistoryCount = 10;
        const historyResult = this.history.get();
        const currentHistoryCount =
          historyResult?.status === "completed"
            ? (historyResult.value?.length ?? defaultHistoryCount)
            : defaultHistoryCount;

        const historyPerPage = Math.max(defaultHistoryCount, currentHistoryCount);
        const started: Array<[string, CustomSignal<any>, Promise<unknown>]> = [
          ["history", this.history, this.history.refresh({ per_page: historyPerPage })],
          ["ledger", this.ledger, this.ledger.refresh()],
          ["credit limit", this.creditLimit, this.creditLimit.refresh()],
        ];
        if (includeTransactions) {
          started.push(["transactions", this.transactions, this.transactions.refresh()]);
        }

        // Every refresh is under way, so this batch owns what was accumulated. Clearing
        // earlier would drop it if any of the calls above threw.
        this._pendingIncludeTransactions = false;
        this._pendingBasicRefresh = false;

        // A second pass once the action's own record has had time to propagate.
        setTimeout(() => {
          fireAndForget(
            this.history.refresh({ per_page: historyPerPage }),
            "post-action history follow-up"
          );
        }, 4000);

        Promise.allSettled(started.map(([, , promise]) => promise))
          .then(() => {
            this._refreshInFlight = false;

            // A refresh resolves whether or not it read anything, so ask each signal rather
            // than its promise. Reported and not retried here: the ledger and credit limit
            // carry their own retry, and reopening the window on a failure would spin it
            // every frame for as long as the conductor is unreachable.
            const stale = started.filter(([, signal]) => !signal.lastCallSuccessful());
            if (stale.length > 0) {
              console.error(
                `refreshAfterAction: ${stale.map(([name]) => name).join(", ")} did not refresh, what is shown may predate the action`
              );
            }

            // Open another window for anything that accumulated while we were in flight,
            // so it is not silently dropped.
            if (this._pendingBasicRefresh || this._pendingIncludeTransactions) {
              this._pendingBasicRefresh = false;
              this.refreshAfterAction({});
            }
          })
          .catch(err => {
            // Without this the in-flight flag stays set and every later action is dropped.
            console.error("refreshAfterAction could not settle its refreshes:", err);
            this._refreshInFlight = false;
          });
      } catch (err) {
        console.error("refreshAfterAction batched callback failed:", err);
        this._refreshInFlight = false;
      }
    };

    this._refreshRAF = requestAnimationFrame(runBatch);
    this._refreshTimer = setTimeout(runBatch, UnytStore.REFRESH_BATCH_MS);
  }

  /**
   * Preload critical data that should be available immediately throughout the app.
   * Call this after appReady becomes true to ensure data is cached before components render.
   * This supports the "preload-then-poll" pattern - data is fetched once here,
   * then polling continues at configured intervals for updates.
   */
  private _preloadTimeoutHandle: ReturnType<typeof setTimeout> | null = null;

  public async preloadCriticalData(): Promise<void> {
    console.info("UnytStore: Preloading critical data...");

    // NOTE: no separate get_global_units_details prefetch here — it duplicated
    // the fetch that `this.globalUnits.refresh()` below already performs (both
    // call getGlobalUnitsDetails and write the same unit registry cache), adding
    // one serial round trip to every boot. Preload runs post-appReady, so the
    // signal refresh's appReady guard is satisfied.

    const PRELOAD_TIMEOUT_MS = 60_000;
    let didTimeout = false;

    const preload = Promise.allSettled([
      this.globalUnits.refresh(),
      this.ledger.refresh(),
      this.creditLimit.refresh(),
    ]).then(results => {
      results.forEach((result, index) => {
        const names = ["globalUnits", "ledger", "creditLimit"];
        if (result.status === "rejected") {
          console.warn(`UnytStore: Failed to preload ${names[index]}:`, result.reason);
        }
      });

      // Only set preloaded if the timeout hasn't already fired - prevents
      // both flags from being true simultaneously.
      if (!didTimeout) {
        // Cancel the timeout since we succeeded
        if (this._preloadTimeoutHandle !== null) {
          clearTimeout(this._preloadTimeoutHandle);
          this._preloadTimeoutHandle = null;
        }
        this.criticalDataPreloaded.set(true);
        console.info("UnytStore: Critical data preloaded");
      }

      fireAndForget(this.lanes.refresh(), "lanes-background-preload");
    });

    const timeout = new Promise<void>(resolve => {
      this._preloadTimeoutHandle = setTimeout(() => {
        this._preloadTimeoutHandle = null;
        if (!this.criticalDataPreloaded.get()) {
          didTimeout = true;
          this.preloadTimedOut.set(true);
          console.warn("UnytStore: Preload timed out after 60s");
        }
        resolve();
      }, PRELOAD_TIMEOUT_MS);
    });

    await Promise.race([preload, timeout]);
  }

  /** Retry preloading critical data after a timeout. */
  public async retryPreload(): Promise<void> {
    console.info("UnytStore: Retrying preload...");
    // Cancel any lingering timeout from the previous attempt
    if (this._preloadTimeoutHandle !== null) {
      clearTimeout(this._preloadTimeoutHandle);
      this._preloadTimeoutHandle = null;
    }
    this.preloadTimedOut.set(false);
    this.criticalDataPreloaded.set(false);
    await this.preloadCriticalData();
  }
}

export const LiveLitElement = SignalWatcher(LitElement);
