import type { AgentPubKeyB64 } from "@holochain/client";
import { Task } from "@lit/task";
import type { ReactiveControllerHost } from "lit";
import { syncStateService } from "../../../services/client/sync-state-service";
import { agreementService } from "../../../services/components/agreement/agreement-service";
import type { SmartAgreement } from "../../../types/agreement";
import type { ReserveUnits } from "../../../types/global";

export interface ReserveSwap {
  reserver: AgentPubKeyB64;
  units: ReserveUnits;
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

export class ReserveSwapController {
  private readonly read: Task<readonly [string | null | undefined, number], AdjustmentRead | null>;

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
  }

  private noSwap(adjustment: string, why: string, detail?: unknown): void {
    const log = warned.has(adjustment) ? console.debug : console.warn;
    warned.add(adjustment);
    log(`No swap is offered: the credit limit adjustment ${adjustment} ${why}.`, detail ?? "");
  }

  get swap(): ReserveSwap | null {
    const laneDef = syncStateService.state.get().globalDefinition?.lane_def;
    const reserver = laneDef?.special_agents.reserver?.pub_key;
    // A Task keeps its last value while the next read runs.
    const read = this.read.value;
    const current = read?.adjustment === laneDef?.rave_agreements.credit_limit_adjustment;
    return reserver && current && read?.units ? { reserver, units: read.units } : null;
  }
}
