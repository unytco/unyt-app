import type { AgentPubKeyB64 } from "@holochain/client";
import { Task } from "@lit/task";
import { invoke } from "@tauri-apps/api/core";
import type { ReactiveControllerHost } from "lit";
import { sessionManager } from "../../../services/client/session-manager";
import { syncStateService } from "../../../services/client/sync-state-service";
import { agreementService } from "../../../services/components/agreement/agreement-service";
import type { SmartAgreement } from "../../../types/agreement";
import type { ReserveUnits } from "../../../types/global";
import { BACKEND_COMMANDS } from "../../../types/runtime";
import { isTauriContext } from "../../../utils/conts";
import { compareDecimals } from "../../../utils/formatters";

export interface ReserveSwap {
  reserver: AgentPubKeyB64;
  units: ReserveUnits;
}

/** The HF the agent can swap back for HOT, and the HOT the reserver holds. */
export interface HotExit {
  allowance: string;
  reserve: string;
}

interface AdjustmentRead {
  adjustment: string;
  units: ReserveUnits | null;
}

/** Null wherever the reserver would accept no swap. */
export function reserveUnitsOf(
  agreement: Pick<SmartAgreement, "input_rules">
): ReserveUnits | null {
  const rule = agreement.input_rules?.find(r => r.name === "reserve_units");
  const units = (rule?.instruction as { Fixed?: Partial<ReserveUnits> } | undefined)?.Fixed;
  const debit = units?.debit_unit_index;
  const credit = units?.credit_unit_index;
  if (typeof debit !== "string" || typeof credit !== "string" || debit === credit) return null;
  return { debit_unit_index: debit, credit_unit_index: credit };
}

const warned = new Set<string>();

function warnOnce(key: string, message: string, detail: unknown): void {
  const log = warned.has(key) ? console.debug : console.warn;
  warned.add(key);
  log(message, detail);
}

export class ReserveSwapController {
  private readonly read: Task<readonly [string | null | undefined, number], AdjustmentRead | null>;
  private readonly exitRead: Task<readonly [string, boolean, number], HotExit | null>;
  private readBeforeSwap: HotExit | null | undefined;

  constructor(host: ReactiveControllerHost) {
    this.read = new Task(host, {
      // Every check of the definition retries a read that failed. One that answered stands,
      // since an action hash names one version of an agreement.
      args: () => {
        const { globalDefinition, lastChecked } = syncStateService.state.get();
        const laneDef = globalDefinition?.lane_def;
        const adjustment = laneDef?.special_agents.reserver
          ? laneDef.rave_agreements.credit_limit_adjustment
          : null;
        return [adjustment, lastChecked] as const;
      },
      task: async ([adjustment]) => {
        if (!adjustment) return null;
        const last = this.read.value;
        if (last?.adjustment === adjustment) return last;
        let agreement: SmartAgreement | null;
        try {
          agreement = await agreementService.getAgreementSimple(adjustment);
        } catch (e) {
          this.noSwap(adjustment, "could not be read", e);
          return null;
        }
        if (!agreement) {
          this.noSwap(adjustment, "answered nothing");
          return null;
        }
        const units = reserveUnitsOf(agreement);
        if (!units) this.noSwap(adjustment, "names no reserve_units a swap can pay", agreement);
        return { adjustment, units };
      },
    });
    this.exitRead = new Task(host, {
      args: () => {
        const { phase, lastChecked } = syncStateService.state.get();
        // A read walks the agent's whole chain, so it repeats at the synced pace, never at
        // every check of a sync.
        const check = phase === "synced" ? lastChecked : 0;
        return [sessionManager.currentAppId.get(), this.swap !== null, check] as const;
      },
      task: async ([installedAppId, offered]) => {
        if (!offered || !installedAppId || !isTauriContext()) return null;
        try {
          return await invoke<HotExit | null>(BACKEND_COMMANDS.HOT_EXIT_ALLOWANCE, {
            installedAppId,
          });
        } catch (e) {
          warnOnce(
            installedAppId,
            `No HF to HOT swap is offered: ${installedAppId}'s allowance could not be read.`,
            e
          );
          return null;
        }
      },
    });
  }

  private noSwap(adjustment: string, why: string, detail?: unknown): void {
    warnOnce(
      adjustment,
      `No swap is offered: the credit limit adjustment ${adjustment} ${why}.`,
      detail ?? ""
    );
  }

  get swap(): ReserveSwap | null {
    const laneDef = syncStateService.state.get().globalDefinition?.lane_def;
    const reserver = laneDef?.special_agents.reserver?.pub_key;
    // A Task keeps its last value while the next read runs.
    const read = this.read.value;
    const current = read?.adjustment === laneDef?.rave_agreements.credit_limit_adjustment;
    return reserver && current && read?.units ? { reserver, units: read.units } : null;
  }

  /** An empty reserve still offers the swap back, so its form can say why it cannot swap. */
  get exit(): HotExit | null {
    const exit = this.exitRead.value;
    if (!this.swap || !exit || exit === this.readBeforeSwap) return null;
    return compareDecimals(exit.allowance, "0") > 0 ? exit : null;
  }

  /** A swap out lowers the allowance as soon as it is sent, so the figure read before it stays
   * hidden until a read after it lands. */
  readExitAgain(): void {
    this.readBeforeSwap = this.exitRead.value;
    void this.exitRead.run();
  }
}
