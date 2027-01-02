import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/spinner/spinner.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/alert/alert.js";
import { css, html, LitElement } from "lit";
import { customElement, state } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { customStyles } from "../../styles/custom-css";
import {
  migrationUpdateService,
  isAllowedReleaseUrl,
  versionFromReleaseUrl,
  type PendingNetwork,
} from "../../services/migration-update-service";
import {
  switchToNetwork,
  previewActiveNetwork,
  closedNetworkPreview,
  prepareClose,
  collectApprovals,
  closeChain,
  isClosed,
  formatBalance,
  saveCloseSummaryText,
  type NetworkClosePreview,
} from "../../services/migration-close-service";
import { migrationModeService } from "../../services/migration-mode-service";
import { unitByIndex } from "../../utils/formatters";
import { CopyController } from "../../utils/copy-controller";
import { BackPressController } from "../../utils/back-press";
import { openExternal } from "../../utils/open-external";
import { sessionManager } from "../../services/client/session-manager";
import { networkManager } from "../../services/client/network-manager";
import type { UnitDetail } from "../../types/lane";
import { getCopy } from "../../copy/copy";

type Phase = "intro" | "network" | "done";
type NetStatus = "queued" | "review" | "checking" | "closing" | "closed" | "failed";

/** One W4 notary row. A replaced notary keeps its row (struck through) and the
 * substitute appends a fresh one. */
interface NotaryRow {
  key: string;
  status: "waiting" | "approved" | "replaced";
  /** StateMismatch retry count currently shown ("retrying (n)…"). */
  attempt?: number | undefined;
  note?: string | undefined;
  startedAt: number;
}

/** Per-network run state — drives the W5 status rail, the active panel, and
 * the W6 summary rows. */
interface NetworkRun {
  net: PendingNetwork;
  status: NetStatus;
  preview?: NetworkClosePreview | undefined;
  error?: string | undefined;
  rows: NotaryRow[];
  approved: number;
  threshold: number;
}

const APP_NAME = (import.meta as any).env?.VITE_APP_NAME || "Unyt";

/** Per-notary timing policy for the ceremony. The defaults are the production
 * values (generous 120s per request, no overall deadline). ONLY mocked builds
 * (VITE_MOCK_CONDUCTOR=1) may override them via window.__unytMockMigration.policy
 * — the tauri specs shrink the timeout to drive a substitute row in seconds. */
function ceremonyPolicy(): { perRequestTimeoutMs?: number; mismatchBackoffMs?: number } {
  if (import.meta.env.VITE_MOCK_CONDUCTOR === "1") {
    return (globalThis as any).__unytMockMigration?.policy ?? {};
  }
  return {};
}

/** Every unit index the closing balance carries an amount for, unioned with every unit the
 * value network defines — so a unit the network holds at zero still gets a row instead of
 * silently vanishing. Falls back to the balance's own keys when `units` hasn't resolved, so a
 * degraded close (units unavailable) never invents a row for a unit it can't name. */
function balanceEntries(
  balance: Record<string, unknown>,
  units: UnitDetail[]
): [string, unknown][] {
  const keys = new Set([...Object.keys(balance), ...units.map(u => String(u.index))]);
  return Array.from(keys)
    .sort((a, b) => Number(a) - Number(b))
    .map(k => [k, balance[k] ?? 0] as [string, unknown]);
}

/**
 * The close ceremony (W2–W6): strictly sequential across every network — no
 * skipping, a failed network can only be retried. "Begin migration" flips the
 * app into migration mode (browse-only, permanent). Per network: re-derive
 * closed-ness from the chain (`isClosed` — resume ticks past finished work),
 * review the closing summary, have M of N notaries approve it (rows with
 * elapsed time; substitutes on timeout), close the chain, advance. Done is
 * gated on ALL networks closed.
 */
@customElement("migration-wizard")
export class MigrationWizard extends LitElement {
  @state() private phase: Phase = "intro";
  @state() private runs: NetworkRun[] = [];
  @state() private current = 0;
  @state() private loading = false;

  private _copy = new CopyController(this);
  private _back = new BackPressController(
    this,
    () => true,
    () => {
      if (!this._ceremonyInFlight) this._close();
    }
  );
  private originalAppId = "";
  private disposed = false;
  // Monotonic owner of the shared `loading` flag: each `_enterNetwork` claims
  // the next token, and only the still-current claimant clears `loading`.
  private _enterToken = 0;
  private elapsedTimer: ReturnType<typeof setInterval> | null = null;
  // Min floor (ms) for the "closing" spinner; a field so tests can zero it.
  private _closeMinSpinnerMs = 2000;

  override connectedCallback(): void {
    super.connectedCallback();
    this.disposed = false;
    // The network active BEFORE the wizard opened, so we can restore it at the end.
    // Not the first pending network — that's the first chain we close.
    this.originalAppId = sessionManager.currentAppId.get();
    this._init();
  }

  /** Build the run list and, on a resume, enter the first network immediately.
   * A resume after an OFFLINE restart can find `pending` empty (detection hasn't
   * repopulated it): the runs are built from the enabled-network fallback right
   * away — entry is never serialized behind a detection round trip, which
   * offline can only fail and (fetch has no bounded timeout) may black-hole —
   * and detection re-runs in the background, patching each run's bound target
   * in place when it lands (the close pre-check needs it). */
  private _init(): void {
    this.runs = this._buildRuns();
    if (!migrationModeService.isLocked()) return;
    if (this.runs.length === 0 || this.runs.some(r => !r.net.target?.to_dna_hash)) {
      void this._resolveTargets();
    }
    // Resume (W5): migration already begun on this install — skip the intro and
    // re-derive each network's status from its chain; closed ones tick through.
    if (this.runs.length > 0) {
      this.phase = "network";
      void this._enterNetwork(0);
    }
  }

  /** Background target re-resolution: one detection pass, then fill the bound
   * target of every not-yet-closed run it resolved. Also the cure the
   * empty-target close guard's "Reconnect and retry" promises: the run list
   * never rebuilds within a mount, so Retry re-kicks this (see
   * `_retryCurrent`) — without it, no reconnect could ever re-arm the close. */
  private async _resolveTargets(): Promise<void> {
    await migrationUpdateService.runCheck();
    if (this.disposed) return;
    const { pending, everyResponded } = migrationUpdateService.state.get();
    if (this.runs.length === 0) {
      // A locked resume that had nothing to build from (no detection state,
      // no loaded network list): build from the repopulated pending list.
      this.runs = this._buildRuns();
      if (this.runs.length > 0 && this.phase !== "network") {
        this.phase = "network";
        void this._enterNetwork(0);
      }
      return;
    }
    const resolved = new Map(pending.map(p => [p.installedAppId, p] as const));
    this.runs = this.runs.map(r => {
      const p = resolved.get(r.net.installedAppId);
      return p && r.status !== "closed" && !r.net.target?.to_dna_hash ? { ...r, net: p } : r;
    });
    // Prune a targetless fallback run only on an AUTHORITATIVE census —
    // `everyResponded`, i.e. every network's probe answered. Then a run still
    // without a target genuinely has no pending migration (completed elsewhere,
    // or the router no longer reports it) and would only wedge the ceremony on a
    // close that can never bind a target. A PARTIAL pass (some probe failed)
    // also omits the unreachable network from `pending`; pruning on that would
    // drop a still-pending migration and tick the ceremony to "done" with that
    // network's balance stranded on v1. A partial/unreachable pass keeps every
    // run — its close re-detects on Retry (the pre-prune fallback semantics).
    if (everyResponded && resolved.size > 0) {
      this._pruneTargetlessRuns();
    }
  }

  private _pruneTargetlessRuns(): void {
    const keep = this.runs.filter(r => r.status === "closed" || r.net.target?.to_dna_hash);
    if (keep.length === this.runs.length) return;
    const currentAppId = this.runs[this.current]?.net.installedAppId;
    this.runs = keep;
    const idx = this.runs.findIndex(r => r.net.installedAppId === currentAppId);
    if (idx >= 0) {
      this.current = idx;
      return;
    }
    // The run being shown was itself pruned — advance to the next unclosed
    // network (or complete the ceremony).
    if (this.phase === "network") this._advance();
  }

  override disconnectedCallback(): void {
    this.disposed = true;
    this._stopElapsedTimer();
    super.disconnectedCallback();
  }

  /** The ceremony's network list. Primary source: the update service's pending
   * list (set when the banner gate opened). Resume fallback: if migration has
   * begun but detection hasn't repopulated (offline restart), every enabled
   * network is in scope — the all-or-nothing gate guaranteed that at Begin. */
  private _buildRuns(): NetworkRun[] {
    let nets: PendingNetwork[] = migrationUpdateService.state.get().pending;
    if (nets.length === 0 && migrationModeService.isLocked()) {
      nets = networkManager.networks
        .get()
        .filter(n => n.enabled)
        .map(n => ({
          installedAppId: n.installedAppId,
          displayName: n.displayName,
          currentDnaHashB64: "",
          target: { to_dna_hash: "", to_version: "" },
        }));
    }
    return nets.map(net => ({
      net,
      status: "queued" as NetStatus,
      rows: [],
      approved: 0,
      threshold: 0,
    }));
  }

  private _close() {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  /** Dismissing the wizard now would drop the notary approvals, or the result of a chain close already sent. */
  private get _ceremonyInFlight(): boolean {
    return this.runs.some(r => r.status === "checking" || r.status === "closing");
  }

  /** W2 "Begin migration": locks the app (browse-only from here on), then enters
   * the first network. */
  private _begin() {
    migrationModeService.begin();
    this.phase = "network";
    void this._enterNetwork(0);
  }

  private _patchRun(i: number, patch: Partial<NetworkRun>) {
    this.runs = this.runs.map((r, idx) => (idx === i ? { ...r, ...patch } : r));
  }

  /** Enter network `i`: switch the conductor session to it, ask the chain first
   * (already closed → tick and advance — the resume path), otherwise load the
   * closing preview for review. Failures are retry-only. */
  private async _enterNetwork(i: number) {
    this.current = i;
    // Pin the run's identity: a background `_resolveTargets` prune can reindex
    // `this.runs` across any await below, so index `i` may point at a DIFFERENT
    // run (or none) when we resume — `stale` bails before touching it, leaving
    // the prune's own `_advance` to (re)enter whatever is current now. Without
    // this, a pruned currently-entering run could mark/fail/preview its
    // successor by mistake during a locked offline resume.
    const appId = this.runs[i]?.net.installedAppId;
    if (!appId) return;
    const token = ++this._enterToken;
    const stale = () => this.disposed || this.runs[i]?.net.installedAppId !== appId;
    this._patchRun(i, { status: "review", error: undefined });
    this.loading = true;
    try {
      await switchToNetwork(appId);
      if (stale()) return;
      const closed = await isClosed();
      if (stale()) return;
      if (closed) {
        // Record before the units round trip below: a concurrent prune can drop a run
        // still marked "review", losing the record of a chain that is already closed.
        this._recordClosed(i);
        const preview = await closedNetworkPreview(closed);
        if (stale()) return;
        this._patchRun(i, { preview });
        this._advance();
        return;
      }
      const preview = await previewActiveNetwork();
      if (stale()) return;
      this._patchRun(i, { preview });
    } catch (err: any) {
      if (stale()) return;
      this._patchRun(i, { status: "failed", error: this._mapError(err) });
      // A failed switch leaves sessionManager.lifecycle === "error", which makes
      // the app shell unmount this wizard (the error view) — losing the progress
      // rail mid-ceremony. The failure is per-network and recoverable, so clear
      // the global error and keep the wizard mounted; the W5 row + Retry is the
      // right surface, not a full-app error banner.
      this._clearGlobalSwitchError();
    } finally {
      // `loading` is one shared flag, but several `_enterNetwork` calls can be
      // in flight: a predecessor hands off to a successor via `_advance` — when
      // a background prune reindexes the rail, OR when an already-closed network
      // ticks through on resume (`isClosed` → `_advance`). In the second case
      // the predecessor is NOT stale (its run is still valid, just closed), so a
      // `stale()`-based clear would fire and clobber the successor's ownership.
      // Only the most recent claimant owns the flag: a superseded predecessor
      // must not clear it while the successor is still entering, or "Close this
      // network" (rendered on `review && !loading`) would show — and
      // `_closeCurrent` could `prepareClose` — before the successor's preview
      // has landed. The successor clears it from its own finally when it lands.
      if (this._enterToken === token && !this.disposed) this.loading = false;
    }
  }

  /** Reset the global lifecycle if a failed network switch flipped it to "error",
   * so the app shell keeps this wizard mounted instead of unmounting it for the
   * full-app error banner. No-op unless the lifecycle is actually in "error". */
  private _clearGlobalSwitchError() {
    if (sessionManager.lifecycle.get() === "error") {
      sessionManager.lifecycle.set("idle");
    }
  }

  private _recordClosed(i: number) {
    this._patchRun(i, { status: "closed" });
    migrationModeService.recordClosed(this.runs[i]!.net.installedAppId);
  }

  /** W3 "Close this value network" → the W4 ceremony: prepare (fees dropped first),
   * collect M notary approvals (rows tick as events arrive), then commit the close.
   * The chain is the authority — `closeChain`'s already-closed recovery and the
   * `isClosed` probe on retry make this safe to re-run after any failure. */
  private async _closeCurrent() {
    const i = this.current;
    const run = this.runs[i]!;
    if (run.status === "checking" || run.status === "closing") return; // re-entry guard
    this._patchRun(i, { status: "checking", error: undefined, rows: [], approved: 0 });
    this._startElapsedTimer();
    try {
      // The close binds to the detected target. On an OFFLINE resume the fallback run can
      // carry an empty target (detection couldn't repopulate `pending`); sending an empty
      // target_dna_hash would be rejected by the close pre-check and wedge the locked
      // install on every retry. Surface a retryable "reconnect" notice instead.
      const targetDna = run.net.target?.to_dna_hash;
      if (!targetDna) {
        this._patchRun(i, {
          status: "failed",
          error: getCopy("migration-error-no-target"),
        });
        return;
      }
      const prep = await prepareClose(targetDna);
      if (this.disposed) return;
      this._patchRun(i, { threshold: prep.threshold });

      let approved = 0;
      let failure: string | null = null;
      for await (const ev of collectApprovals(prep, ceremonyPolicy())) {
        if (this.disposed) return; // stop consuming — nothing irreversible has happened yet
        const rows = [...this.runs[i]!.rows];
        switch (ev.kind) {
          case "contacted":
            rows.push({ key: ev.notary, status: "waiting", startedAt: Date.now() });
            break;
          case "approved": {
            const row = rows.find(r => r.key === ev.notary && r.status === "waiting");
            if (row) {
              row.status = "approved";
              row.attempt = undefined;
            }
            approved++;
            this._patchRun(i, { approved });
            break;
          }
          case "replaced": {
            const row = rows.find(r => r.key === ev.notary && r.status === "waiting");
            if (row) {
              row.status = "replaced";
              row.note = getCopy("migration-notary-failed");
            }
            rows.push({ key: ev.substitute, status: "waiting", startedAt: Date.now() });
            break;
          }
          case "retrying": {
            const row = rows.find(r => r.key === ev.notary && r.status === "waiting");
            if (row) row.attempt = ev.attempt;
            break;
          }
          case "failed":
            failure =
              ev.reason === "warranted"
                ? getCopy("migration-error-warranted")
                : getCopy("migration-error-exhausted");
            break;
        }
        this._patchRun(i, { rows });
      }

      if (failure) {
        this._patchRun(i, { status: "failed", error: failure });
        return;
      }

      this._patchRun(i, { status: "closing" });
      // Hold "closing" for at least the floor even when closeChain is instant, so the close
      // reads as deliberate work rather than a flash (max(actual, floor), not an added delay).
      await Promise.all([
        closeChain(prep.payload),
        new Promise(resolve => setTimeout(resolve, this._closeMinSpinnerMs)),
      ]);
      if (this.disposed) return;
      this._recordClosed(i);
      this._advance();
    } catch (err: any) {
      this._patchRun(i, { status: "failed", error: this._mapError(err) });
    } finally {
      this._stopElapsedTimer();
    }
  }

  /** Strictly sequential: the next network is only ever the first un-closed one;
   * when none remain the ceremony is complete (done is gated on ALL closed). */
  private _advance() {
    const next = this.runs.findIndex(r => r.status !== "closed");
    if (next !== -1) {
      void this._enterNetwork(next);
      return;
    }
    this.phase = "done";
    // The W6b banner keeps offering "Copy summary" across restarts.
    saveCloseSummaryText(this._summaryText());
    // Best-effort: return to the network that was active before we started. If
    // even that fails, don't let the resulting "error" lifecycle unmount the
    // done step (and its summaries) — clear it and stay put.
    if (this.originalAppId)
      void switchToNetwork(this.originalAppId)
        .catch(() => {})
        .finally(() => this._clearGlobalSwitchError());
  }

  private _retryCurrent() {
    // An empty-target failure is cured only by re-detection — re-kick it so a
    // reconnect actually resolves the target this run's close will bind to.
    if (!this.runs[this.current]?.net.target?.to_dna_hash) void this._resolveTargets();
    void this._enterNetwork(this.current);
  }

  private _mapError(err: any): string {
    const msg = err?.message || String(err);
    if (msg.includes("Fees are still owed")) {
      return getCopy("migration-error-fees");
    }
    return msg;
  }

  private _download() {
    // release_url is router-sourced; only open it if it passes the https +
    // host-allowlist check, so a compromised/misconfigured router can't drive
    // shell.open() to an arbitrary target.
    const url = this.runs[0]?.net.target.release_url;
    if (isAllowedReleaseUrl(url)) void openExternal(url);
  }

  private get _downloadLabel(): string {
    const version = versionFromReleaseUrl(this.runs[0]?.net.target.release_url);
    return version ? `${getCopy("download")} v${version}` : getCopy("download");
  }

  private _summaryText(): string {
    return this.runs
      .map(r => {
        const balance: Record<string, unknown> = r.preview?.summary?.closing_balance ?? {};
        const units = r.preview?.units ?? [];
        const rows = balanceEntries(balance, units).map(
          // Persisted past the close, so an unresolved unit stays identifiable here, not
          // nameless as in the rendered row.
          ([unit, amount]) =>
            `  ${unitByIndex(unit, units)?.unit_name ?? `unit ${unit}`}: ${formatBalance(amount as any, unit, units)}`
        );
        return `${r.net.displayName}: ${getCopy("migration-status-closed")}\n${rows.length ? rows.join("\n") : `  ${getCopy("migration-summary-balance-on-chain")}`}`;
      })
      .join("\n\n");
  }

  private async _copySummary() {
    await this._copy.copy(this._summaryText(), { context: "migration summary" });
  }

  /** The base unit's amount, plus a fixed-width count of everything else the value network
   * defines ("40 HOT", "40 HOT and 1 other unit balance") — never the full list, so the line's
   * width doesn't depend on how many units happen to carry a balance. W6 is permanent and
   * unreachable once dismissed, so the base amount is always shown, even at zero — UNLESS
   * neither the balance nor the (possibly unresolved) unit list ever named a base unit, in
   * which case there is nothing to collapse around and every entry is named directly instead. */
  private _carriedBalances(run: NetworkRun): string {
    const balance: Record<string, unknown> = run.preview?.summary?.closing_balance ?? {};
    const units = run.preview?.units ?? [];
    const entries = balanceEntries(balance, units);
    if (entries.length === 0) return "";
    const baseEntry = entries.find(([unit]) => unit === "0");
    if (!baseEntry) {
      const amounts = entries.map(([unit, amount]) => formatBalance(amount as any, unit, units));
      if (amounts.length === 1) return amounts[0]!;
      return `${amounts.slice(0, -1).join(", ")} ${getCopy("and")} ${amounts[amounts.length - 1]}`;
    }
    const base = formatBalance(baseEntry[1] as string | number, "0", units);
    const otherCount = entries.length - 1;
    if (otherCount === 0) return base;
    const label = getCopy(
      otherCount === 1 ? "migration-other-unit-balance" : "migration-other-unit-balances"
    );
    return `${base} ${getCopy("and")} ${otherCount} ${label}`;
  }

  // ----- elapsed-time ticker (W4 rows: slow is visibly different from stuck) -----

  private _startElapsedTimer() {
    if (this.elapsedTimer) return;
    this.elapsedTimer = setInterval(() => this.requestUpdate(), 1000);
  }

  private _stopElapsedTimer() {
    if (this.elapsedTimer) {
      clearInterval(this.elapsedTimer);
      this.elapsedTimer = null;
    }
  }

  private _shortKey(b64: string): string {
    return b64.length > 12 ? `${b64.slice(0, 5)}…${b64.slice(-4)}` : b64;
  }

  private _elapsed(row: NotaryRow): string {
    const s = Math.max(0, Math.floor((Date.now() - row.startedAt) / 1000));
    return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
  }

  // ----- rendering -----

  private _renderSummary(summary: any, units: UnitDetail[]) {
    if (!summary) return html`<p class="muted">${getCopy("migration-no-summary")}</p>`;
    const balance: Record<string, unknown> = summary.closing_balance ?? {};
    const entries = balanceEntries(balance, units);

    return html`
      <div class="summary">
        <h4>${getCopy("migration-closing-balances")}</h4>
        ${entries.length === 0
          ? html`<p class="muted">${getCopy("migration-no-balance")}</p>`
          : html`<ul>
              ${entries.map(
                ([unit, amount]) =>
                  html`<li>
                    <span class="unit">${unitByIndex(unit, units)?.unit_name ?? ""}</span
                    ><span>${formatBalance(amount as any, unit, units)}</span>
                  </li>`
              )}
            </ul>`}
      </div>
    `;
  }

  /** The W5 status rail: every network with its derived state; the failed one
   * carries its reason and the Retry control (no skip anywhere). The label depends only on
   * `status`, never on `isCurrent` — becoming the highlighted row is not a state change, so a
   * still-open network reads the same whether it is the current row or still queued. */
  private _renderRail() {
    return html`
      <ul class="rail" data-testid="unyt-migration-rail">
        ${this.runs.map((r, i) => {
          const isCurrent = this.phase === "network" && i === this.current;
          const icon =
            r.status === "closed"
              ? html`<sl-icon library="material" name="check" class="ok"></sl-icon>`
              : r.status === "failed"
                ? html`<sl-icon library="material" name="close" class="bad"></sl-icon>`
                : isCurrent
                  ? html`<sl-icon library="material" name="hub"></sl-icon>`
                  : html`<span class="dot">◌</span>`;
          const label =
            r.status === "closed"
              ? getCopy("migration-status-closed")
              : r.status === "failed"
                ? r.error
                  ? `${getCopy("migration-status-failed")}: ${r.error}`
                  : getCopy("migration-status-failed")
                : r.status === "checking"
                  ? getCopy("migration-status-checking")
                  : r.status === "closing"
                    ? getCopy("migration-status-closing")
                    : getCopy("migration-status-needs-closing");
          return html`<li class=${isCurrent ? "current" : ""} data-testid="unyt-migration-rail-row">
            ${icon}
            <span class="rail-name">${r.net.displayName}</span>
            <span class="rail-label ${r.status === "failed" ? "bad" : ""}">${label}</span>
            ${r.status === "failed" && isCurrent
              ? html`<sl-button
                  size="small"
                  variant="primary"
                  data-testid="unyt-migration-retry"
                  @click=${this._retryCurrent}
                  >${getCopy("retry")}</sl-button
                >`
              : ""}
          </li>`;
        })}
      </ul>
    `;
  }

  private _renderCheck(run: NetworkRun) {
    return html`
      <div data-testid="unyt-migration-checking">
        <div class="checking-header">
          <span>${getCopy("migration-notaries-checking")}</span>
          <span data-testid="unyt-migration-check-progress"
            >${run.approved} ${getCopy("migration-check-of")} ${run.threshold || "?"}
            ${getCopy("migration-check-required")}</span
          >
        </div>
        <ul class="notaries">
          ${run.rows.map(
            row => html`
              <li class="notary ${row.status}" data-testid="unyt-migration-notary-row">
                ${row.status === "approved"
                  ? html`<sl-icon library="material" name="check" class="ok"></sl-icon>`
                  : row.status === "replaced"
                    ? html`<sl-icon library="material" name="close" class="bad"></sl-icon>`
                    : html`<sl-spinner class="row-spinner"></sl-spinner>`}
                <span class="notary-key"
                  >${getCopy("migration-notary-label")} ${this._shortKey(row.key)}</span
                >
                <span class="notary-state">
                  ${row.status === "approved"
                    ? getCopy("migration-notary-approved")
                    : row.status === "replaced"
                      ? (row.note ?? getCopy("migration-notary-failed"))
                      : row.attempt
                        ? `${getCopy("migration-notary-retrying")} (${row.attempt})… ${this._elapsed(row)}`
                        : `${getCopy("migration-notary-waiting")}… ${this._elapsed(row)}`}
                </span>
              </li>
            `
          )}
        </ul>
        ${run.status === "closing"
          ? html`<div class="closing-line" data-testid="unyt-migration-closing">
              <span>${getCopy("migration-closing-chain")}</span
              ><sl-spinner class="row-spinner"></sl-spinner>
            </div>`
          : ""}
      </div>
    `;
  }

  private _renderNetworkPanel() {
    const run = this.runs[this.current]!;
    switch (run.status) {
      case "review":
        return this.loading
          ? html`<div class="center">
              <sl-spinner></sl-spinner>
              <p>${getCopy("migration-loading-network")}</p>
            </div>`
          : html`
              ${this._renderSummary(run.preview?.summary, run.preview?.units ?? [])}
              <p class="modal-description">
                ${getCopy("migration-closing-permanent-prefix")}
                ${APP_NAME}${getCopy("migration-closing-permanent-suffix")}
              </p>
              <div class="actions">
                <sl-button
                  variant="danger"
                  data-testid="unyt-migration-close-network"
                  @click=${this._closeCurrent}
                  >${getCopy("migration-close-network-action")}</sl-button
                >
              </div>
            `;
      case "checking":
      case "closing":
        return this._renderCheck(run);
      case "failed":
        // The rail row carries the reason + Retry. Below that, only the one-closed-one-failed
        // mix gets extra guidance — a lone failure needs none.
        return this._hasMixedState()
          ? html`<p class="modal-description">${getCopy("migration-mixed-state-guidance")}</p>`
          : "";
      default:
        return "";
    }
  }

  /** True once at least one network has closed and at least one has failed — the state where a
   * user could otherwise install the new version thinking they are done, stranding the open one. */
  private _hasMixedState(): boolean {
    return this.runs.some(r => r.status === "closed") && this.runs.some(r => r.status === "failed");
  }

  private _renderBody() {
    if (this.runs.length === 0) {
      return html`<div class="panel">
        <p>${getCopy("migration-none-available")}</p>
        <sl-button @click=${this._close}>${getCopy("back")}</sl-button>
      </div>`;
    }

    switch (this.phase) {
      case "intro":
        return html`
          <div class="panel">
            <p class="modal-description">${getCopy("migration-intro-p1")}</p>
            <p class="modal-description">${getCopy("migration-intro-p2")}</p>
            <ul class="network-list">
              ${this.runs.map(
                r =>
                  html`<li>
                    <sl-icon library="material" name="hub"></sl-icon>
                    <span>${r.net.displayName}</span>
                    <span class="muted">${getCopy("migration-queued")}</span>
                  </li>`
              )}
            </ul>
            <div class="actions">
              <sl-button variant="text" @click=${this._close}>${getCopy("not-now")}</sl-button>
              <sl-button variant="primary" data-testid="unyt-migration-begin" @click=${this._begin}
                >${getCopy("migration-begin")}</sl-button
              >
            </div>
          </div>
        `;
      case "network": {
        const run = this.runs[this.current]!;
        return html`
          <div class="panel">
            <p class="subheading">
              ${getCopy("migration-subheading-label")} ${this.current + 1}
              ${getCopy("migration-subheading-of")} ${this.runs.length}: ${run.net.displayName}
            </p>
            ${this._renderRail()} ${this._renderNetworkPanel()}
          </div>
        `;
      }
      case "done": {
        return html`
          <div class="panel" data-testid="unyt-migration-done">
            <p class="subheading">
              <sl-icon library="material" name="check_circle"></sl-icon>
              ${this.runs.length === 1
                ? getCopy("migration-done-singular")
                : html`${getCopy("migration-done-prefix")} ${this.runs.length}
                  ${getCopy("migration-done-suffix-plural")}`}
            </p>
            <ul class="rail">
              ${this.runs.map(r => {
                const carried = this._carriedBalances(r);
                const note = carried
                  ? `${getCopy("migration-status-closed")}, ${carried} ${getCopy("migration-ready-to-restore")}`
                  : `${getCopy("migration-status-closed")}, ${getCopy("migration-ready-to-restore")}`;
                return html`<li>
                  <sl-icon library="material" name="check" class="ok"></sl-icon>
                  <span class="rail-name">${r.net.displayName}</span>
                  <span class="rail-label">${note}</span>
                </li>`;
              })}
            </ul>
            <div class="actions">
              <sl-button
                variant="default"
                data-testid="unyt-migration-copy-summary"
                @click=${this._copySummary}
              >
                <sl-icon
                  slot="prefix"
                  library="material"
                  name=${this._copy.copied ? "check" : "content_copy"}
                ></sl-icon
                >${this._copy.copied ? getCopy("copied") : getCopy("copy-summary")}
              </sl-button>
              <sl-button
                variant="success"
                data-testid="unyt-migration-download"
                ?disabled=${!isAllowedReleaseUrl(this.runs[0]?.net.target.release_url)}
                @click=${this._download}
              >
                <sl-icon slot="prefix" library="material" name="download"></sl-icon>${this
                  ._downloadLabel}
              </sl-button>
              <sl-button variant="primary" data-testid="unyt-migration-finish" @click=${this._close}
                >${getCopy("done")}</sl-button
              >
            </div>
          </div>
        `;
      }
    }
  }

  override render() {
    // No ✕ while a ceremony is in flight. It returns between networks and on the done
    // screen; the overlay never closes on outside clicks.
    return html`
      <div class="overlay">
        <div class="wizard" data-testid="unyt-migration-wizard">
          <header>
            <span class="title">${getCopy("migrate")} ${APP_NAME}</span>
            ${this._ceremonyInFlight
              ? ""
              : html`<sl-button
                  variant="text"
                  circle
                  @click=${this._close}
                  aria-label=${getCopy("close")}
                >
                  <sl-icon library="material" name="close"></sl-icon>
                </sl-button>`}
          </header>
          ${this._renderBody()}
        </div>
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    customStyles,
    css`
      /* Modal over the home dashboard (W2–W6): the ceremony walks every
         network while the user keeps their dashboard in view behind it. */
      :host {
        position: fixed;
        inset: 0;
        z-index: 10000;
        display: block;
      }
      .overlay {
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.6);
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .wizard {
        background: rgba(20, 20, 28, 0.95);
        border: 1px solid rgba(255, 255, 255, 0.12);
        /* Shares the app's dark modal recipe (bg/text/border) with the join
           dialog and update modal — only the wider ceremony width differs. The
           explicit color keeps headings/body from inheriting the dashboard's
           text color through the overlay. */
        color: #d1d1d4;
        border-radius: 12px;
        box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
        width: min(820px, 94vw);
        max-height: 90vh;
        overflow-y: auto;
        padding: 2rem;
      }
      @media (max-width: 425px) {
        .wizard {
          padding: 1.25rem;
        }
      }
      .title {
        color: #fff;
      }
      /* Local override of the shared .modal-description (global-css sets it to
         neutral-500 — unreadable on this dark card). Only the color changes;
         font-size/weight/margin fall through to the shared rule. */
      .modal-description {
        color: rgba(255, 255, 255, 0.75);
      }
      header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 0.5rem;
      }
      .title {
        font-size: 1.25rem;
        font-weight: 700;
      }
      .subheading {
        font-size: 0.95rem;
        font-weight: 500;
        color: rgba(255, 255, 255, 0.6);
        margin: 0;
      }
      .panel {
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }
      .center {
        text-align: center;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: 0.5rem;
        margin-top: 0.5rem;
      }
      .network-list,
      .rail {
        list-style: none;
        padding: 0;
        margin: 0;
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }
      .network-list li,
      .rail li {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        padding: 0.5rem 0.75rem;
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: var(--sl-border-radius-medium);
      }
      .network-list li .muted {
        margin-left: auto;
      }
      .rail li.current {
        border-color: var(--sl-color-primary-300);
      }
      .rail-name {
        font-weight: 500;
      }
      .rail-label {
        margin-left: auto;
        color: rgba(255, 255, 255, 0.6);
        font-size: 0.85rem;
      }
      .rail-label.bad {
        color: var(--sl-color-danger-600);
      }
      .row-spinner {
        font-size: 0.9rem;
      }
      .dot {
        color: var(--sl-color-neutral-400);
      }
      .ok {
        color: #5fd9a2;
      }
      .bad {
        color: var(--sl-color-danger-600);
      }
      .checking-header {
        display: flex;
        justify-content: space-between;
        font-weight: 500;
        margin-bottom: 0.5rem;
      }
      .notaries {
        list-style: none;
        padding: 0;
        margin: 0;
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }
      .notary {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        padding: 0.4rem 0.75rem;
        border-bottom: 1px solid rgba(255, 255, 255, 0.1);
      }
      .notary.replaced .notary-key {
        text-decoration: line-through;
        color: var(--sl-color-neutral-400);
      }
      .notary-key {
        font-family: var(--sl-font-mono, monospace);
        font-size: 0.85rem;
      }
      .notary-state {
        margin-left: auto;
        color: rgba(255, 255, 255, 0.6);
        font-size: 0.85rem;
      }
      .closing-line {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        justify-content: flex-end;
        padding-top: 0.5rem;
        color: rgba(255, 255, 255, 0.6);
      }
      .summary ul {
        list-style: none;
        padding: 0;
        margin: 0.25rem 0 0.75rem;
      }
      .summary li {
        display: flex;
        justify-content: space-between;
        padding: 0.25rem 0;
        border-bottom: 1px solid rgba(255, 255, 255, 0.1);
      }
      .summary .unit {
        font-weight: 500;
      }
      .muted {
        color: rgba(255, 255, 255, 0.6);
      }
      h3,
      h4 {
        font-size: 1rem;
        margin: 0 0 0.25rem;
      }
    `,
  ];
}
