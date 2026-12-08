import type {
  Action,
  ActionData,
  ActionHash,
  CreateLink,
  DeleteLink,
  HoloHash,
  Link,
  SignedActionHashed,
  HoloHashB64,
} from "@holochain/client";
import isEqual from "fast-deep-equal";
import { AppClient } from "@holochain/client";
import { AsyncSignal, AsyncResult } from "@tnesh-stack/signals";
import { HoloHashMap } from "@tnesh-stack/utils";
import { Signal } from "signal-polyfill";
import { hurryOnSignal } from "../signal-hurry";

export interface PaginatedItems<T> {
  items: T[];
  lastChunkId: number | null;
  endOfDataReached: boolean;
}

export interface CustomSignalConfig<T> {
  /** The client whose data this signal holds. NOT what it subscribes on: the
   * store captures its client once at construction, so a subscription taken on
   * that object stops hearing the app the moment a reconnect replaces it. The
   * subscription goes on `signalBus`, which follows whichever client is current. */
  client: AppClient;
  fetchSingle?: ((id: HoloHashB64) => Promise<T> | Error) | null;
  localFetchCollection?: (() => Promise<T[] | Error>) | null;
  fetchCollection: (context?: any) => Promise<T[] | PaginatedItems<T> | Error>;
  incompleteFn?: ((item: T) => boolean) | null;
  semicompleteFn?: ((item: T) => boolean) | null;
  localCompleteFn?: ((items: T[]) => Promise<T[] | Error>) | null;
  completeFn?: ((items: T[]) => Promise<T[]>) | null;
  secondCompleteFn?: ((item: T) => Promise<T>) | null;
  mergeFn?: ((existing: T, incoming: T) => T) | null;
  tombstoneIdFn?: ((item: T) => HoloHashB64[]) | null;
  sortFn: (a: T, b: T) => number;
  identifyFn?: ((item: T) => HoloHashB64) | null;
  pollIntervalMs?: number | null;
  persistant?: boolean;
  skipWatchFetch?: boolean;
  paginated?: boolean;
  /** Polls every few seconds while a transaction signal is recent. */
  hurriedBySignals?: boolean;
  /** When set, every Nth poll tick replaces items with fresh data instead of
   *  merging. This removes stale items that are no longer returned by the
   *  backend. Only safe for non-paginated signals where `fetchCollection`
   *  returns the full list. Ignored when `paginated` is true. */
  reconcileEveryNTicks?: number | null;
}

/** `identifyFn` for a signal that holds one value. With `persistant`, every fetch keys to the
 *  same slot, so a fetch returning nothing leaves in place whatever the signal already holds.
 *  Never call `removeItem` on such a signal: it tombstones the one key, and a lone tombstone
 *  is never evicted, so every later fetch would be dropped for the life of the signal. */
export const singleValueId = (): HoloHashB64 => "0";

export type CustomSignal<T> = AsyncSignal<Array<T>> & {
  refresh: (context?: any) => Promise<void>;
  clear: () => Promise<void>;
  getRecord: (id: HoloHashB64, cacheOnly?: boolean) => Promise<T | undefined>;
  removeItem: (id: HoloHashB64) => void;
  lastCallSuccessful: () => boolean;
  endOfDataReached: () => boolean;
  lastChunkId: () => number | null;
  subscriberCount: () => number;
};

export function customSignalGeneric<T>(config: CustomSignalConfig<T>): CustomSignal<T> {
  const {
    fetchSingle = null,
    localFetchCollection = null,
    fetchCollection,
    incompleteFn = null,
    semicompleteFn = null,
    localCompleteFn = null,
    completeFn = null,
    secondCompleteFn = null,
    mergeFn = null,
    tombstoneIdFn = null,
    sortFn,
    identifyFn = null,
    pollIntervalMs = null,
    persistant = false,
    skipWatchFetch = false,
    paginated = false,
    hurriedBySignals = false,
    reconcileEveryNTicks = null,
  } = config;
  let subscriberCount = 0;
  let items: Set<T> = new Set();
  let tickCount = 0;
  // Use Map for O(1) lookup with creation timestamps for time-based eviction
  let tombstones: Map<HoloHashB64, number> = new Map();
  // Trigger time-based eviction scan when tombstones exceed this threshold
  const TOMBSTONE_EVICTION_TRIGGER = 500;
  const MIN_TOMBSTONE_AGE_MS = 10 * 60 * 1000; // 10 minutes
  let interval: ReturnType<typeof setInterval> | null = null;
  let unhurry: (() => void) | null = null;
  let tick: (context?: any) => Promise<void>;
  let reconcileTick: () => Promise<void>;
  // Assigned inside the watched handler once the signal exists.
  let maybeSet: (newItems: T[] | PaginatedItems<T> | Error) => void;
  let networkFetch: (context?: any) => Promise<void>;
  let recheckCount = 0;
  let secondRecheckCount = 0;
  let lastCallSuccessful = true;
  let checkCompleteTimeout: ReturnType<typeof setTimeout> | null = null;
  let secondCheckCompleteTimeout: ReturnType<typeof setTimeout> | null = null;
  let secondCheckRunning = false;
  const itemFailureCounts = new Map<string, number>();
  const MAX_FAILURES_BEFORE_DEPRIORITIZE = 3;
  let endOfDataReached = false;
  let lastChunkId: number | null = null;
  // Promise-based lock to serialize ALL shared-state mutations (items, tombstones,
  // signal.set): tick, refresh, removeItem, getRecord, and
  // scheduled checkComplete/secondCheckComplete callbacks.
  let stateLock: Promise<void> = Promise.resolve();

  // Flag to prevent timeout callbacks from mutating state after unwatch cleanup.
  let disposed = false;
  // Tracks the initial doFetch promise so refresh() can await it instead of
  // triggering a duplicate fetchCollection while the initial load is in-flight.
  let initialFetchInFlight: Promise<void> | null = null;

  // Extracted to outer scope so both the watched handler and
  // the unwatched refresh path can use it.
  const combineTwoSets = (setA: Set<T>, setB: T[]): Set<T> => {
    const resultSet = new Set<T>();

    if (persistant && identifyFn) {
      const map = new Map<HoloHashB64, T>();

      // Process existing items from setA
      setA.forEach(item => {
        // Check tombstones with custom function
        let tombstoneFound: boolean = false;
        if (tombstoneIdFn) {
          const tombstoneIds = tombstoneIdFn(item);
          for (const tombstoneId of tombstoneIds) {
            if (tombstones.has(tombstoneId)) {
              tombstoneFound = true;
              break;
            }
          }
        }

        // If not tombstoned, add to map
        const id = identifyFn(item);
        if (!tombstoneFound && !tombstones.has(id)) {
          const existing = map.get(id);
          if (existing && mergeFn) {
            const merged = mergeFn(existing, item);
            map.set(id, merged);
          } else {
            map.set(id, item);
          }
        }
      });

      // Process items from setB
      setB.forEach(item => {
        // Check tombstones with custom function
        let tombstoneFound: boolean = false;
        if (tombstoneIdFn) {
          const tombstoneIds = tombstoneIdFn(item);
          for (const tombstoneId of tombstoneIds) {
            if (tombstones.has(tombstoneId)) {
              tombstoneFound = true;
              break;
            }
          }
        }

        // If not tombstoned, add to map
        const id = identifyFn(item);
        if (!tombstoneFound && !tombstones.has(id)) {
          const existing = map.get(id);
          if (existing && mergeFn) {
            const merged = mergeFn(existing, item);
            map.set(id, merged);
          } else {
            map.set(id, item);
          }
        }
      });

      map.forEach(item => resultSet.add(item));
    } else {
      // If not persistent, just use setB
      setB.forEach(item => resultSet.add(item));
    }

    return resultSet;
  };

  const signal = new Signal.State<AsyncResult<Array<T>>>(
    { status: "pending" },
    {
      [Signal.subtle.watched]: () => {
        subscriberCount++;
        if (subscriberCount !== 1) return;
        disposed = false;
        // Reset completion counters so a re-watch starts with fast retries.
        recheckCount = 0;
        secondRecheckCount = 0;
        secondCheckRunning = false;
        itemFailureCounts.clear();

        // If we have cached data, emit it through stateLock so it serializes
        // with any pending removeItem operations (S1).
        const resumeOp = stateLock
          .then(() => {
            if (disposed) return;
            if (items.size > 0) {
              const orderedItems = Array.from(items).sort(sortFn);
              signal.set({ status: "completed", value: orderedItems });
            }
          })
          .catch(() => {});
        stateLock = resumeOp;

        maybeSet = (newItems: T[] | PaginatedItems<T> | Error) => {
          if (newItems instanceof Error) {
            lastCallSuccessful = false;
            console.error("Error setting items:", newItems);
            return;
          }
          if (paginated) {
            const paginatedData = newItems as PaginatedItems<T>;
            newItems = paginatedData.items as T[];
            lastChunkId = paginatedData.lastChunkId;
            endOfDataReached = paginatedData.endOfDataReached;
          } else {
            newItems = newItems as T[];
          }
          // if newitems is error or null, do not update
          if (newItems == null || newItems == undefined || newItems instanceof Error) {
            lastCallSuccessful = false;
            console.warn("Fetched items is null or error, not updating signal.", newItems);
            return;
          } else if (identifyFn == null) {
            lastCallSuccessful = true;
            const newSet = combineTwoSets(items, newItems);
            items = newSet;
            const orderedItems = Array.from(newSet).sort(sortFn);
            signal.set({ status: "completed", value: orderedItems });
            return;
          } else {
            lastCallSuccessful = true;
            const newSet = combineTwoSets(items, newItems);
            const validItems = Array.from(newSet).filter(item => item != null);
            const ordered = Array.from(
              new Map(validItems.map(i => [identifyFn(i), i])).values()
            ).sort(sortFn);

            const currentArray = Array.from(items);
            if (
              items.size === 0 ||
              !areArrayHashesEqual(
                // @ts-ignore
                ordered.map(identifyFn),
                currentArray.map(identifyFn)
              ) ||
              !areValuesEqual(ordered, currentArray)
            ) {
              items = new Set(ordered);
              signal.set({ status: "completed", value: ordered });
              // console.log('Store updated with new items.', ordered);
            } else {
              signal.set({ status: "completed", value: Array.from(items).sort(sortFn) });
              // console.log('No changes in items, signal not updated.');
            }
          }
        };

        networkFetch = async (context?: any) => {
          try {
            const res = await fetchCollection(context);
            const mergeOp = stateLock
              .then(() => {
                if (disposed) return;
                maybeSet(res);
              })
              .catch(() => {});
            stateLock = mergeOp;
          } catch (err) {
            const errOp = stateLock
              .then(() => {
                if (disposed) return;
                lastCallSuccessful = false;
                signal.set({ status: "error", error: err });
              })
              .catch(() => {});
            stateLock = errOp;
          }
        };

        tick = async (context?: any) => {
          // Phase B: fetch outside lock
          let res: any;
          try {
            res = await fetchCollection(context);
          } catch (err) {
            const errOp = stateLock
              .then(() => {
                if (disposed) return;
                lastCallSuccessful = false;
                signal.set({ status: "error", error: err });
              })
              .catch(() => {});
            stateLock = errOp;
            return;
          }
          // Phase C: merge under lock
          const mergeOp = stateLock
            .then(() => {
              if (disposed) return;
              maybeSet(res);
            })
            .catch(() => {});
          stateLock = mergeOp;
          await mergeOp;
          await runCheckComplete();
        };

        reconcileTick = async () => {
          let res: any;
          try {
            res = await fetchCollection();
          } catch (err) {
            const errOp = stateLock
              .then(() => {
                if (disposed) return;
                lastCallSuccessful = false;
                signal.set({ status: "error", error: err });
              })
              .catch(() => {});
            stateLock = errOp;
            return;
          }
          if (res == null || res instanceof Error) {
            // An Error is already logged by the fetcher that returned it; a null is not.
            if (res == null) console.warn("Reconcile fetch answered null, keeping held items.");
            lastCallSuccessful = false;
            return;
          }
          const replaceOp = stateLock
            .then(() => {
              if (disposed) return;
              const arr = res as T[];
              const newSet = new Set<T>();
              if (identifyFn) {
                const map = new Map<HoloHashB64, T>();
                for (const item of arr) {
                  const id = identifyFn(item);
                  if (tombstones.has(id)) continue;
                  const existing = map.get(id);
                  if (existing && mergeFn) {
                    map.set(id, mergeFn(existing, item));
                  } else {
                    map.set(id, item);
                  }
                }
                map.forEach(item => newSet.add(item));
              } else {
                arr.forEach(item => newSet.add(item));
              }
              items = newSet;
              const ordered = Array.from(items).sort(sortFn);
              signal.set({ status: "completed", value: ordered });
            })
            .catch(() => {});
          stateLock = replaceOp;
          await replaceOp;
          await runCheckComplete();
        };

        // Only fetch new data if `skipwatchfetch` is false and there is no data yet.
        // Polling (if configured) will handle the subsequent updates separately.
        // This supports a "preload-then-poll" pattern where data can be preloaded
        // before any component subscribes, thereby avoiding duplicate fetches on subscribe.
        if (skipWatchFetch !== true && items.size === 0 && !initialFetchInFlight) {
          const initialFetchHasLocal = !!localFetchCollection;
          const doFetch = async () => {
            if (disposed) return;
            if (localFetchCollection) {
              // Local-first: only fetch local data here; network is deferred below
              let localRes: any;
              try {
                localRes = await localFetchCollection();
              } catch (err) {
                console.error("localFetchCollection failed:", err);
                const errOp = stateLock
                  .then(() => {
                    if (disposed) return;
                    lastCallSuccessful = false;
                    signal.set({ status: "error", error: err });
                  })
                  .catch(() => {});
                stateLock = errOp;
                return;
              }
              // Merge local under lock so the UI renders immediately
              const localMerge = stateLock
                .then(() => {
                  if (!disposed) maybeSet(localRes);
                })
                .catch(() => {});
              stateLock = localMerge;
              await localMerge;
            } else {
              // No local source -- fetch from network directly
              let netRes: any;
              try {
                netRes = await fetchCollection();
              } catch (err) {
                const errOp = stateLock
                  .then(() => {
                    if (disposed) return;
                    lastCallSuccessful = false;
                    signal.set({ status: "error", error: err });
                  })
                  .catch(() => {});
                stateLock = errOp;
                return;
              }
              const netMerge = stateLock
                .then(() => {
                  if (!disposed) maybeSet(netRes);
                })
                .catch(() => {});
              stateLock = netMerge;
              await netMerge;
            }
          };
          const op = doFetch();
          initialFetchInFlight = op;
          void op
            .then(() => {
              if (disposed) return;
              return initialFetchHasLocal ? runCheckComplete(true) : runCheckComplete();
            })
            .then(() => {
              // Deferred network fetch: yield to let the UI paint local data and
              // other queued zome calls proceed before starting the network call.
              if (!initialFetchHasLocal || disposed) return;
              return new Promise<void>(resolve => setTimeout(resolve, 0));
            })
            .then(() => {
              if (!initialFetchHasLocal || disposed) return;
              return networkFetch();
            })
            .then(() => {
              if (!initialFetchHasLocal || disposed) return;
              return runCheckComplete();
            })
            .finally(() => {
              initialFetchInFlight = null;
            });
        }

        if (pollIntervalMs) {
          interval = setInterval(() => {
            if (disposed) return;
            tickCount++;
            // For paginated signals, pass the current item count as context so
            // the polling fetch doesn't reset pagination state.
            if (paginated && items.size > 0) {
              tick({ per_page: Math.max(10, items.size) });
            } else if (
              reconcileEveryNTicks &&
              !paginated &&
              tickCount % reconcileEveryNTicks === 0
            ) {
              reconcileTick();
            } else {
              tick();
            }
          }, pollIntervalMs);
        }
        if (hurriedBySignals) {
          unhurry = hurryOnSignal(() =>
            tick(paginated && items.size > 0 ? { per_page: Math.max(10, items.size) } : undefined)
          );
        }
      },

      [Signal.subtle.unwatched]: () => {
        subscriberCount--;
        if (subscriberCount > 0) return;
        disposed = true;
        itemFailureCounts.clear();

        if (interval !== null) {
          clearInterval(interval);
          interval = null;
        }

        if (checkCompleteTimeout) {
          clearTimeout(checkCompleteTimeout);
          checkCompleteTimeout = null;
        }

        if (secondCheckCompleteTimeout) {
          clearTimeout(secondCheckCompleteTimeout);
          secondCheckCompleteTimeout = null;
        }

        unhurry?.();
        unhurry = null;
      },
    }
  );

  // ── Phased completion checks ──
  // These functions manage their own lock phases internally, so callers
  // must invoke them OUTSIDE of a `stateLock` to avoid nested lock holds.

  const runSecondCheckComplete = async (): Promise<void> => {
    if (disposed) return;
    if (secondCheckRunning) return; // prevent overlapping runs

    if (secondCheckCompleteTimeout) {
      clearTimeout(secondCheckCompleteTimeout);
      secondCheckCompleteTimeout = null;
    }
    if (!semicompleteFn || !secondCompleteFn) return;

    // --- Phase A: snapshot under lock ---
    let semicompleteItems: T[] = [];
    const snapOp = stateLock
      .then(() => {
        if (disposed) return;
        semicompleteItems = Array.from(items).filter(item => semicompleteFn!(item));
      })
      .catch(() => {});
    stateLock = snapOp;
    await snapOp;

    if (disposed || semicompleteItems.length === 0) return;

    secondCheckRunning = true;
    try {
      // --- Phase B: network I/O OUTSIDE lock ---
      const firstSemicomplete = semicompleteItems[0] as T;
      const completed = await secondCompleteFn!(firstSemicomplete);

      if (disposed) return;

      // --- Phase C: merge under lock ---
      let newSemicompleteItems: T[] = [];
      const mergeOp = stateLock
        .then(() => {
          if (disposed) return;
          maybeSet([completed]);
          newSemicompleteItems = Array.from(items).filter(item => semicompleteFn!(item));

          // Reset counter when new semicomplete items appear that weren't in
          // the previous batch, so they get the fast retry cadence.
          if (identifyFn) {
            const prevIds = new Set(semicompleteItems.map(i => identifyFn!(i)));
            const hasNewItems = newSemicompleteItems.some(i => !prevIds.has(identifyFn!(i)));
            if (hasNewItems) secondRecheckCount = 0;
          }
        })
        .catch(() => {});
      stateLock = mergeOp;
      await mergeOp;

      if (disposed) return;

      // --- Decision (no lock needed) ---
      if (
        semicompleteItems.length > 1 &&
        newSemicompleteItems.length === semicompleteItems.length - 1
      ) {
        secondRecheckCount = 0;
        secondCheckRunning = false; // release before recursive call
        await runSecondCheckComplete();
      } else if (newSemicompleteItems.length > 0 && secondRecheckCount < 5) {
        secondCheckCompleteTimeout = setTimeout(() => {
          if (disposed) return;
          secondRecheckCount++;
          runSecondCheckComplete();
        }, 5000);
      } else if (newSemicompleteItems.length > 0) {
        console.warn(
          `${newSemicompleteItems.length} item(s) stuck in validation, switching to slow retry (2.5 min).`,
          identifyFn ? newSemicompleteItems.map(i => identifyFn(i)) : []
        );
        secondCheckCompleteTimeout = setTimeout(
          () => {
            if (disposed) return;
            secondRecheckCount++;
            runSecondCheckComplete();
          },
          1000 * 60 * 2.5
        );
      }
    } catch (err) {
      console.error("secondCompleteFn failed:", err);
    } finally {
      secondCheckRunning = false;
    }
  };

  const runCheckComplete = async (local: boolean = false): Promise<void> => {
    if (disposed) return;
    if (checkCompleteTimeout) {
      clearTimeout(checkCompleteTimeout);
      checkCompleteTimeout = null;
    }
    if (!incompleteFn || (!completeFn && !(local && localCompleteFn))) return;

    // --- Phase A: snapshot under lock ---
    let incompleteItems: T[] = [];
    const snapOp = stateLock
      .then(() => {
        if (disposed) return;
        incompleteItems = Array.from(items).filter(item => incompleteFn!(item));
      })
      .catch(() => {});
    stateLock = snapOp;
    await snapOp;

    if (disposed) return;

    if (incompleteItems.length === 0) {
      await runSecondCheckComplete();
      return;
    }

    // --- Phase B: network I/O OUTSIDE lock ---
    // Sort so items that have repeatedly failed to complete are tried last,
    // preventing one stuck item from blocking the rest of the queue.
    if (identifyFn) {
      incompleteItems.sort((a, b) => {
        const aFails = itemFailureCounts.get(identifyFn!(a)) || 0;
        const bFails = itemFailureCounts.get(identifyFn!(b)) || 0;
        return aFails - bFails;
      });
    }
    const batch = incompleteItems.slice(0, 5);
    console.log("Found incomplete items, attempting to complete first five...", batch);
    let completed: T[] | Error;
    try {
      completed =
        local && localCompleteFn ? await localCompleteFn!(batch) : await completeFn!(batch);
    } catch (e) {
      console.error("completeFn failed:", e);
      if (identifyFn) {
        for (const item of batch) {
          const id = identifyFn!(item);
          itemFailureCounts.set(id, (itemFailureCounts.get(id) || 0) + 1);
        }
      }
      if (recheckCount < 5) {
        checkCompleteTimeout = setTimeout(() => {
          if (disposed) return;
          recheckCount++;
          runCheckComplete(local);
        }, 5000);
      }
      return;
    }
    console.log("Completed items:", completed);

    if (disposed) return;

    // --- Phase C: merge under lock ---
    let newIncompleteCount = 0;
    const mergeOp = stateLock
      .then(() => {
        if (disposed) return;
        maybeSet(completed);
        newIncompleteCount = Array.from(items).filter(item => incompleteFn!(item)).length;

        // Track per-item failures so stuck items get deprioritized in future batches.
        if (identifyFn) {
          const currentIncompleteIds = new Set(
            Array.from(items)
              .filter(item => incompleteFn!(item))
              .map(item => identifyFn!(item))
          );
          for (const item of batch) {
            const id = identifyFn!(item);
            if (currentIncompleteIds.has(id)) {
              itemFailureCounts.set(id, (itemFailureCounts.get(id) || 0) + 1);
            } else {
              itemFailureCounts.delete(id);
            }
          }
        }
      })
      .catch(() => {});
    stateLock = mergeOp;
    await mergeOp;

    if (disposed) return;

    console.log(`There are ${newIncompleteCount} incomplete items after completion attempt.`);

    // --- Decision (no lock needed) ---
    const madeProgress = newIncompleteCount < incompleteItems.length;
    const hasHealthyIncomplete = identifyFn
      ? Array.from(items)
          .filter(i => incompleteFn!(i))
          .some(
            i => (itemFailureCounts.get(identifyFn!(i)) || 0) < MAX_FAILURES_BEFORE_DEPRIORITIZE
          )
      : false;

    if (madeProgress && newIncompleteCount > 0 && hasHealthyIncomplete) {
      console.log("Completion made progress and healthy items remain, processing next batch...");
      recheckCount = 0;
      await runCheckComplete(local);
    } else if (incompleteItems.length > 5 && newIncompleteCount === incompleteItems.length - 5) {
      console.log("Completion made progress, checking next batch of incomplete items...");
      recheckCount = 0;
      await runCheckComplete(local);
    } else if (newIncompleteCount > 0 && recheckCount < 5) {
      console.log("There are persisting incomplete items, will check again later.");
      checkCompleteTimeout = setTimeout(() => {
        if (disposed) return;
        recheckCount++;
        runCheckComplete(local);
      }, 5000);
    } else if (newIncompleteCount > 0) {
      console.log("Max rechecks reached, rechecking at slow interval.", Date.now());
      checkCompleteTimeout = setTimeout(
        () => {
          if (disposed) return;
          recheckCount++;
          runCheckComplete(local);
        },
        1000 * 60 * 2.5
      );
    } else if (newIncompleteCount === 0 && items.size > 0) {
      console.log("All items complete. Running second check for semicomplete items...");
      await runSecondCheckComplete();
    }
  };

  // Add refresh method to signal
  (signal as any).refresh = async (context?: any) => {
    if (initialFetchInFlight) {
      await initialFetchInFlight;
      return;
    }
    if (tick) {
      await tick(context);
    } else if (localFetchCollection && items.size === 0) {
      const doRefresh = async () => {
        if (disposed) return;
        // Local-first: only fetch local data here; network is deferred below
        let localRes: any;
        try {
          localRes = await localFetchCollection();
        } catch (err) {
          console.error("refresh local-first: localFetchCollection failed:", err);
          const errOp = stateLock
            .then(() => {
              if (disposed) return;
              lastCallSuccessful = false;
              signal.set({ status: "error", error: err });
            })
            .catch(() => {});
          stateLock = errOp;
          return;
        }
        if (localRes != null && !(localRes instanceof Error)) {
          // Merge local under lock so the UI renders immediately
          const localMerge = stateLock
            .then(() => {
              if (disposed) return;
              const arr = localRes as T[];
              const merged = combineTwoSets(items, arr);
              items = merged;
              const ordered = Array.from(items).sort(sortFn);
              signal.set({ status: "completed", value: ordered });
            })
            .catch(() => {});
          stateLock = localMerge;
          await localMerge;
        }
      };
      const op = doRefresh();
      initialFetchInFlight = op;
      void op
        .then(() => {
          if (disposed) return;
          return runCheckComplete(true);
        })
        .then(() => {
          // Deferred network fetch: yield to let the UI paint local data and
          // other queued zome calls proceed before starting the network call.
          if (disposed) return;
          return new Promise<void>(resolve => setTimeout(resolve, 0));
        })
        .then(() => {
          if (disposed || !networkFetch) return;
          return networkFetch(context);
        })
        .then(() => {
          if (disposed) return;
          return runCheckComplete();
        })
        .finally(() => {
          initialFetchInFlight = null;
        });
      await op;
    } else {
      // Phase B: fetch outside lock
      let res: any;
      try {
        res = await fetchCollection(context);
      } catch (err) {
        const errOp = stateLock
          .then(() => {
            if (disposed) return;
            lastCallSuccessful = false;
            signal.set({ status: "error", error: err });
          })
          .catch(() => {});
        stateLock = errOp;
        return;
      }
      if (res == null || res instanceof Error) {
        // An Error is already logged by the fetcher that returned it; a null is not.
        if (res == null) console.warn("Refresh fetch answered null, keeping held items.");
        lastCallSuccessful = false;
        return;
      }
      // Phase C: merge under lock
      const mergeOp = stateLock
        .then(() => {
          if (disposed) return;
          let arr: T[];
          if (paginated) {
            const paginatedData = res as PaginatedItems<T>;
            arr = paginatedData.items as T[];
            lastChunkId = paginatedData.lastChunkId;
            endOfDataReached = paginatedData.endOfDataReached;
          } else {
            arr = res as T[];
          }
          const merged = combineTwoSets(items, arr);
          items = merged;
          const ordered = Array.from(items).sort(sortFn);
          signal.set({ status: "completed", value: ordered });
        })
        .catch(() => {});
      stateLock = mergeOp;
      await mergeOp;
    }
  };

  // Reset in-memory state so the next refresh() fetches everything fresh,
  // equivalent to what happens on a full page reload. Persistent storage
  // (e.g. IndexedDB) is untouched — only the signal's runtime cache is cleared.
  (signal as any).clear = () => {
    const op = stateLock
      .then(() => {
        if (disposed) return;
        items = new Set();
        tombstones = new Map();
        itemFailureCounts.clear();
        lastChunkId = null;
        endOfDataReached = false;
        initialFetchInFlight = null;
        tickCount = 0;
        signal.set({ status: "pending" });
      })
      .catch(() => {});
    stateLock = op;
    return op;
  };

  // Add removeItem method to signal, queued through stateLock to
  // prevent races with concurrent tick operations.
  (signal as any).removeItem = (id: HoloHashB64) => {
    if (!identifyFn) {
      console.warn("removeItem called but no identifyFn provided");
      return;
    }
    const op = stateLock
      .then(() => {
        const itemToRemove = Array.from(items).find(item => identifyFn(item) === id);
        if (itemToRemove) {
          items.delete(itemToRemove);
          const orderedItems = Array.from(items).sort(sortFn);
          signal.set({ status: "completed", value: orderedItems });

          if ((import.meta as any).env?.VITE_DISABLE_TOMBSTONE == "true") {
            return;
          }
          const tombstoneNow = Date.now();
          if (tombstoneIdFn) {
            const tombstoneIds = tombstoneIdFn(itemToRemove);
            for (const tid of tombstoneIds) tombstones.set(tid, tombstoneNow);
          } else {
            tombstones.set(id, tombstoneNow);
          }
          // Evict tombstones older than MIN_TOMBSTONE_AGE_MS when threshold exceeded
          if (tombstones.size > TOMBSTONE_EVICTION_TRIGGER) {
            const currentTime = Date.now();
            for (const [tid, createdAt] of tombstones) {
              if (tombstones.size <= TOMBSTONE_EVICTION_TRIGGER) break;
              if (currentTime - createdAt > MIN_TOMBSTONE_AGE_MS) {
                tombstones.delete(tid);
              }
            }
          }
        }
      })
      .catch(() => {});
    stateLock = op;
  };

  // Add lastCallSuccessful method to signal
  (signal as any).lastCallSuccessful = () => {
    return lastCallSuccessful;
  };

  // Add pagination properties to signal
  (signal as any).endOfDataReached = () => {
    return endOfDataReached;
  };
  (signal as any).lastChunkId = () => {
    return lastChunkId;
  };

  // Add subscriberCount method to signal
  (signal as any).subscriberCount = () => {
    return subscriberCount;
  };

  // Add getRecord method to signal
  // This uses phased locking to avoid holding stateLock during the network fetch,
  // ..matching the `runCheckComplete` pattern.
  (signal as any).getRecord = async (
    id: HoloHashB64,
    cacheOnly?: boolean
  ): Promise<T | undefined> => {
    if (!identifyFn) {
      console.warn("getRecord called but no identifyFn provided");
      return undefined;
    }

    // --- Phase A: cache check under lock ---
    let result: T | undefined;
    let needsFetch = false;
    const snapOp = stateLock
      .then(() => {
        const existing = Array.from(items).find(item => identifyFn(item) === id);
        if (existing) {
          result = existing;
        } else if (!cacheOnly && fetchSingle) {
          needsFetch = true;
        }
      })
      .catch(() => {});
    stateLock = snapOp;
    await snapOp;

    if (result || !needsFetch) return result;

    // --- Phase B: network I/O OUTSIDE lock ---
    let fetchedItem: T | Error | undefined;
    try {
      fetchedItem = await fetchSingle!(id);
    } catch (err) {
      console.error("Error fetching single item:", err);
      return undefined;
    }

    if (!fetchedItem || fetchedItem instanceof Error) return undefined;
    if (identifyFn(fetchedItem) !== id) return undefined;

    // --- Phase C: merge under lock ---
    const mergeOp = stateLock
      .then(() => {
        if (disposed) return;
        const itemId = identifyFn(fetchedItem as T);
        if (tombstones.has(itemId)) return;
        if (tombstoneIdFn) {
          const tIds = tombstoneIdFn(fetchedItem as T);
          for (const tid of tIds) {
            if (tombstones.has(tid)) return;
          }
        }
        // Dedup: remove any stale reference with the same logical ID
        const stale = Array.from(items).find(i => identifyFn(i) === itemId);
        if (stale) items.delete(stale);
        items.add(fetchedItem as T);
        const orderedItems = Array.from(items).sort(sortFn);
        signal.set({ status: "completed", value: orderedItems });
        result = fetchedItem as T;
      })
      .catch(() => {});
    stateLock = mergeOp;
    await mergeOp;

    return result;
  };

  return signal as CustomSignal<T>;
}

/** A signed action narrowed to one `ActionData` variant. */
type SignedActionOf<D extends ActionData> = SignedActionHashed<Action & { data: D }>;

export const sortDeletedLinksByTimestampAscending = (
  linkA: [SignedActionOf<CreateLink>, SignedActionOf<DeleteLink>[]],
  linkB: [SignedActionOf<CreateLink>, SignedActionOf<DeleteLink>[]]
) => linkA[0].hashed.content.header.timestamp - linkB[0].hashed.content.header.timestamp;

export const sortActionsByTimestampAscending = (
  actionA: SignedActionHashed,
  actionB: SignedActionHashed
) => actionA.hashed.content.header.timestamp - actionB.hashed.content.header.timestamp;

export function uniquify<H extends HoloHash>(array: Array<H>): Array<H> {
  const strArray = array.map(h => h);
  const uniqueArray = [...new Set(strArray)];
  return uniqueArray.map(h => h as H);
}

export function uniquifyLinks(links: Array<Link>): Array<Link> {
  const map = new HoloHashMap<ActionHash, Link>();
  for (const link of links) {
    map.set(link.create_link_hash, link);
  }

  return Array.from(map.values());
}

function areArrayHashesEqual(array1: Array<HoloHashB64>, array2: Array<HoloHashB64>): boolean {
  if (array1.length !== array2.length) return false;

  for (let i = 0; i < array1.length; i += 1) {
    const h1 = array1[i];
    const h2 = array2[i];
    if (h1 === undefined || h2 === undefined) return false;
    if (h1 !== h2) {
      return false;
    }
  }

  return true;
}

function areValuesEqual<T>(array1: Array<T>, array2: Array<T>): boolean {
  if (array1.length !== array2.length) return false;

  for (let i = 0; i < array1.length; i += 1) {
    if (!isEqual(array1[i], array2[i])) {
      return false;
    }
  }

  return true;
}
