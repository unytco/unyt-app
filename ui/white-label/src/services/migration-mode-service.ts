import { Signal } from "@tnesh-stack/signals";
import { getCopy } from "../copy/copy";
import { connectionService } from "./client/connection-service";
import { networkManager } from "./client/network-manager";
import { sessionManager } from "./client/session-manager";
import { isClosed } from "./migration-close-service";
import { showToast } from "../utils/toast";
import {
  STARTED_KEY,
  CLOSED_KEY,
  currentLineage,
  lineageKey,
  readClosedForLineage,
  readStartedForLineage,
} from "./migration-lock-keys";

/**
 * Migration mode: once the user begins the close ceremony (or any of their
 * chains is observed closed), this install becomes browse-only — every
 * chain-mutating action surface checks `guardAction()` before proceeding.
 *
 * The lock is one-way. Chain state is the authority that RE-establishes it
 * (a closed chain can never reopen), so a wiped localStorage re-locks on the
 * next boot probe / wizard visit; nothing ever revokes it. `startedFlag`
 * covers the window between "Begin migration" and the first confirmed close,
 * which only local storage can know about.
 *
 * One conductor session is live at a time, so boot cannot probe every
 * network's chain. Instead: the active app is probed on boot, and the wizard
 * records each close it confirms via `isClosed()` — those observations are
 * cached across restarts and reconciled against chain truth whenever a
 * network is re-probed.
 */

export interface MigrationModeState {
  /** Browse-only: ceremony begun or at least one chain observed closed. */
  locked: boolean;
  /** Every enabled network's chain observed closed — drives the permanent
   * "migration complete, install the new version" banner (W6b). */
  allClosed: boolean;
  /** installedAppIds observed closed (chain-derived, cached). */
  closedAppIds: string[];
}

// The lock's persisted signals are LINEAGE-SCOPED (see `migration-lock-keys`): a migration release
// upgrades a lineage IN PLACE (same app identifier → same webview storage; `carry_forward_identity` brings
// the lair across), so unscoped keys would boot the new version already-locked and block the very join
// that performs its migration open. Scoping keeps each version's lock to itself — a fresh install/join on
// the new lineage is never locked, exactly as version-migration `unyt-ui.md` § Migration mode requires.

/** The ceremony's own zome writes — the only mutations allowed through the
 * chokepoint while locked. Read-only calls are exempted upstream. */
const CEREMONY_FNS: ReadonlySet<string> = new Set([
  "drop_off_fees",
  "prepare_closing_summary",
  "request_close_check",
  "close_agent_chain",
]);

/** Injectable seams (storage, network list, chain probe, toast) so the lock
 * logic is unit-testable without a conductor — same pattern as
 * MigrationUpdateDeps. Defaults are the real implementations. */
export interface MigrationModeDeps {
  loadStarted: () => boolean;
  saveStarted: () => void;
  loadClosed: () => string[];
  saveClosed: (appIds: string[]) => void;
  listEnabledAppIds: () => string[];
  /** True only on positive chain evidence that the ACTIVE app's chain is
   * closed; false covers both "not closed" and "could not tell". */
  probeActiveClosed: () => Promise<boolean>;
  activeAppId: () => string;
  toast: () => void;
}

const defaultDeps: MigrationModeDeps = {
  loadStarted: () => {
    try {
      return readStartedForLineage(localStorage, currentLineage());
    } catch {
      return false;
    }
  },
  saveStarted: () => {
    try {
      localStorage.setItem(lineageKey(STARTED_KEY), "1");
    } catch {
      /* storage unavailable — chain derivation still re-locks after first close */
    }
  },
  loadClosed: () => {
    try {
      return readClosedForLineage(localStorage, currentLineage());
    } catch {
      return [];
    }
  },
  saveClosed: appIds => {
    try {
      localStorage.setItem(lineageKey(CLOSED_KEY), JSON.stringify(appIds));
    } catch {
      /* storage unavailable — see saveStarted */
    }
  },
  // Optional-chained: the singleton constructs at module init, which can land
  // before these managers exist (early boot, partially-mocked tests).
  listEnabledAppIds: () =>
    (networkManager.networks?.get() ?? []).filter(n => n.enabled).map(n => n.installedAppId),
  probeActiveClosed: async () => (await isClosed()) !== null,
  activeAppId: () => sessionManager.currentAppId?.get() ?? "",
  toast: () => showLockToast(),
};

/** Transient "actions are disabled during migration" notice. Deduped so a
 * burst of clicks doesn't stack toasts. */
let lockToastOpen = false;
function showLockToast(): void {
  if (lockToastOpen) return;
  const alert = showToast({
    variant: "warning",
    icon: "lock",
    message: getCopy("migrationLocked"),
    duration: 4000,
  });
  if (!alert) return;
  lockToastOpen = true;
  alert.addEventListener("sl-after-hide", () => {
    lockToastOpen = false;
  });
}

export class MigrationModeService {
  readonly state: Signal.State<MigrationModeState>;

  private started: boolean;
  private closed: Set<string>;

  constructor(private deps: MigrationModeDeps = defaultDeps) {
    this.started = this.deps.loadStarted();
    this.closed = new Set(this.deps.loadClosed());
    this.state = new Signal.State(this.compute());
  }

  private compute(): MigrationModeState {
    const enabled = this.deps.listEnabledAppIds();
    return {
      locked: this.started || this.closed.size > 0,
      // length guard: an empty enabled list (early boot, before the network
      // list loads) must not vacuously count as "all closed".
      allClosed: enabled.length > 0 && enabled.every(id => this.closed.has(id)),
      closedAppIds: [...this.closed],
    };
  }

  /** Re-derive state from the current network list — call after the enabled
   * set changes (e.g. networks finish loading after boot). */
  recompute(): void {
    this.state.set(this.compute());
  }

  /** The user pressed "Begin migration" — lock now, before the first close
   * lands on any chain. Idempotent. */
  begin(): void {
    if (!this.started) {
      this.started = true;
      this.deps.saveStarted();
    }
    this.recompute();
  }

  /** A chain probe (`isClosed()`) confirmed this network's chain is closed.
   * Chain evidence only ever adds — closed chains cannot reopen. */
  recordClosed(installedAppId: string): void {
    if (installedAppId && !this.closed.has(installedAppId)) {
      this.closed.add(installedAppId);
      this.deps.saveClosed([...this.closed]);
    }
    this.recompute();
  }

  /** Boot derivation: apply the stored observations immediately, then probe
   * the active app's chain so a wiped cache re-locks from chain truth. */
  async deriveOnBoot(): Promise<void> {
    this.recompute();
    try {
      if (await this.deps.probeActiveClosed()) {
        this.recordClosed(this.deps.activeAppId());
      }
    } catch {
      /* best-effort — the wizard and the next boot re-probe */
    }
  }

  /** Install the zome-call chokepoint: while locked, every chain mutation
   * except the ceremony's own calls is rejected inside connection-service —
   * regardless of which surface (or future surface) issued it. Surface-level
   * `guardAction()` checks remain the user-facing notice; this is the net
   * underneath them. Called once at app boot, next to `deriveOnBoot()`. */
  installChokepointGate(): void {
    connectionService.setMutationGate(fn_name =>
      !CEREMONY_FNS.has(fn_name) && this.isLocked()
        ? new Error(`Migration mode: '${fn_name}' is blocked because this install is read-only`)
        : null
    );
  }

  isLocked(): boolean {
    return this.state.get().locked;
  }

  /** Call at the top of every chain-mutating action handler. Returns true
   * (and shows the standard notice) when the action must not proceed. */
  guardAction(): boolean {
    if (!this.isLocked()) return false;
    this.deps.toast();
    return true;
  }
}

export const migrationModeService = new MigrationModeService();
