import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { SignalWatcher } from "@tnesh-stack/signals";
import "@shoelace-style/shoelace/dist/components/spinner/spinner.js";
import { sharedVars } from "../../styles/global-vars";
import { BackPressController } from "../../utils/back-press";
import {
  migrationUpdateService,
  getMigrationServiceUrl,
  type BuildInfo,
  type UpdateCheckOutcome,
} from "../../services/migration-update-service";
import {
  outcomeFor,
  outcomeText,
  runInAppUpdate,
  type InAppUpdateAttempt,
} from "../../services/build-update-service";
import { getCopy } from "../../copy/copy";

/**
 * The unified update / migration modal — a centered detail + action surface for the update
 * check, driven by {@link migrationUpdateService}'s state signal (plus the props the openers
 * feed it). It is a SUPERSET view of the two axes the service detects:
 *
 *   - MAJOR = migration axis (`state.pending`): a superseded DNA must migrate. Authoritative
 *     from cached state and, mirroring the service, SUPPRESSES the minor axis.
 *   - MINOR = build axis (`state.newerBuild`): a newer app binary on the same lineage.
 *
 * Enforcement of a mandatory migration lives in the undismissable banner, NOT here: this modal
 * always closes via ✕ / Escape (returning to that persistent banner), and its "Start migration"
 * button hands off to the existing wizard ceremony via a `start-migration` event.
 *
 * The two openers drive different props:
 *   - the header check-updates button runs a FRESH check → sets `checking` while it's in flight,
 *     then passes the resulting `outcome`;
 *   - the migration banner opens it from the ALREADY-CACHED state → no re-check, `outcome` null.
 */

/** The mutually-exclusive states the modal renders, in the order the service's axes resolve. */
type ModalView =
  | "checking"
  | "open-app"
  | "unresolved"
  | "clear-watch"
  | "not-configured"
  | "migration"
  | "build"
  | "up-to-date"
  | "no-info"
  | "unreachable";

@customElement("migration-update-modal")
export class MigrationUpdateModal extends SignalWatcher(LitElement) {
  @property({ type: Boolean, reflect: true }) open = false;
  /** A fresh `runCheck()` is in flight (the header-button path) — show the spinner. */
  @property({ type: Boolean }) checking = false;
  /** Set by the shell when Start-migration is blocked: "open-app" (pressed on the app-less
   * dashboard), "unresolved" (real pending items) or "clear-watch" (only completed watch items).
   * "" = not blocked. Overrides the migration view. */
  @property({ type: String }) blockReason: "" | "open-app" | "unresolved" | "clear-watch" = "";
  @property({ type: String }) appName = "Unyt";
  /** The outcome of the most recent manual check, or null when opened from cache (the banner
   * path). Only needed to tell "unreachable" apart from "up-to-date" — cached state alone can't,
   * since an unreachable check keeps the prior state rather than recording the failure. */
  @property({ attribute: false }) outcome: UpdateCheckOutcome | null = null;

  @state() private _buildAttempt: InAppUpdateAttempt | null = null;

  private _back = new BackPressController(
    this,
    () => this.open,
    () => this._close()
  );

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("keydown", this._onKeyDown);
  }

  override disconnectedCallback(): void {
    document.removeEventListener("keydown", this._onKeyDown);
    super.disconnectedCallback();
  }

  override updated(changed: Map<string, unknown>): void {
    super.updated(changed);
    if (changed.has("open") && this.open && this._buildAttempt?.outcome !== "working") {
      this._buildAttempt = null;
    }
  }

  /** Escape dismisses — same as the ✕. Guarded on `open` so it no-ops while hidden. There is
   * deliberately NO outside-click dismiss (an accidental backdrop click shouldn't close it). */
  private _onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && this.open) this._close();
  };

  private _close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  /** Hand off to the existing migration wizard ceremony (the shell owns `_openMigrationWizard`). */
  private _startMigration(): void {
    this.dispatchEvent(new CustomEvent("start-migration", { bubbles: true, composed: true }));
  }

  /** Ask the shell to enter a network — migration can only be started from inside one. */
  private _openApp(): void {
    this.dispatchEvent(new CustomEvent("open-app", { bubbles: true, composed: true }));
  }

  private async _updateNow(build: BuildInfo): Promise<void> {
    if (outcomeFor(this._buildAttempt, build) === "working") return;
    this._buildAttempt = { version: build.version, outcome: "working" };
    this._buildAttempt = await runInAppUpdate(build);
  }

  private _newerBuild(): BuildInfo | null {
    return migrationUpdateService.state.get().newerBuild;
  }

  private _view(): ModalView {
    if (this.checking) return "checking";
    // The shell blocked Start-migration — the block view overrides the migration view.
    if (this.blockReason === "open-app") return "open-app";
    if (this.blockReason === "unresolved") return "unresolved";
    if (this.blockReason === "clear-watch") return "clear-watch";
    if (!getMigrationServiceUrl()) return "not-configured";
    const st = migrationUpdateService.state.get();
    // Major axis wins and is authoritative from cached state (the banner path), suppressing minor.
    if (st.pending.length > 0) return "migration";
    // A just-run manual check reports these explicitly; cached state alone can't distinguish them.
    // "none" is NOT up-to-date — the router had no update info for this build (dev / unknown lineage).
    if (this.outcome === "unreachable") return "unreachable";
    if (this.outcome === "none") return "no-info";
    if (st.newerBuild) return "build"; // minor axis
    // A build answer present but not newer (or the cache/banner path) → "you're current".
    return "up-to-date";
  }

  override render() {
    if (!this.open) return nothing;
    return html`
      <div class="overlay">
        <div class="dialog" data-testid="unyt-update-modal">
          <button
            class="dialog-close"
            data-testid="unyt-update-modal-close"
            aria-label=${getCopy("close")}
            title=${getCopy("close")}
            @click=${this._close}
          >
            ✕
          </button>
          ${this._renderBody()}
        </div>
      </div>
    `;
  }

  private _renderBody() {
    switch (this._view()) {
      case "checking":
        return html`
          <div class="center" data-testid="unyt-update-modal-checking">
            <sl-spinner class="big-spinner"></sl-spinner>
            <h2>${getCopy("update-modal-checking")}</h2>
          </div>
        `;
      case "open-app":
        return html`
          <div data-testid="unyt-update-modal-open-app">
            <h2>${getCopy("update-modal-open-app-title")}</h2>
            <p class="desc">${getCopy("update-modal-open-app-desc")}</p>
            <div class="btn-row end">
              <button class="btn secondary" @click=${this._close}>${getCopy("not-now")}</button>
              <button
                class="btn primary"
                data-testid="unyt-update-modal-open-app-action"
                @click=${this._openApp}
              >
                ${getCopy("update-modal-open-app-action")}
              </button>
            </div>
          </div>
        `;
      case "unresolved":
        return html`
          <div data-testid="unyt-update-modal-unresolved">
            <h2>${getCopy("update-modal-unresolved-title")}</h2>
            <p class="desc">${getCopy("update-modal-unresolved-desc")}</p>
            <p class="desc">${getCopy("update-modal-gate-guidance")}</p>
            <div class="btn-row end">
              <button class="btn secondary" @click=${this._close}>${getCopy("close")}</button>
            </div>
          </div>
        `;
      case "clear-watch":
        return html`
          <div data-testid="unyt-update-modal-clear-watch">
            <h2>${getCopy("update-modal-clear-watch-title")}</h2>
            <p class="desc">${getCopy("update-modal-clear-watch-desc")}</p>
            <p class="desc">${getCopy("update-modal-gate-guidance")}</p>
            <div class="btn-row end">
              <button class="btn secondary" @click=${this._close}>${getCopy("close")}</button>
            </div>
          </div>
        `;
      case "migration":
        return this._renderMigration();
      case "build":
        return this._renderBuild();
      case "up-to-date":
        return html`
          <div data-testid="unyt-update-modal-uptodate">
            <h2>${getCopy("update-modal-uptodate-title")}</h2>
            <p class="desc">${getCopy("update-modal-uptodate-desc")}</p>
            <div class="btn-row end">
              <button class="btn secondary" @click=${this._close}>${getCopy("close")}</button>
            </div>
          </div>
        `;
      case "no-info":
        return html`
          <div data-testid="unyt-update-modal-no-info">
            <h2>${getCopy("update-modal-no-info-title")}</h2>
            <p class="desc">${getCopy("update-modal-no-info-desc")}</p>
            <div class="btn-row end">
              <button class="btn secondary" @click=${this._close}>${getCopy("close")}</button>
            </div>
          </div>
        `;
      case "unreachable":
        return html`
          <div data-testid="unyt-update-modal-unreachable">
            <h2>${getCopy("update-modal-unreachable-title")}</h2>
            <p class="desc">${getCopy("update-modal-unreachable-desc")}</p>
            <p class="fine">${getCopy("update-modal-unreachable-recovery")}</p>
            <div class="btn-row end">
              <button class="btn secondary" @click=${this._close}>${getCopy("close")}</button>
            </div>
          </div>
        `;
      case "not-configured":
        return html`
          <div data-testid="unyt-update-modal-not-configured">
            <h2>${getCopy("update-modal-not-configured-title")}</h2>
            <p class="desc">${getCopy("update-modal-not-configured-desc")}</p>
            <div class="btn-row end">
              <button class="btn secondary" @click=${this._close}>${getCopy("close")}</button>
            </div>
          </div>
        `;
    }
  }

  private _renderMigration() {
    const pending = migrationUpdateService.state.get().pending;
    const count = pending.length;
    return html`
      <div data-testid="unyt-update-modal-migration">
        <h2>${getCopy("update-modal-migration-title")}</h2>
        <p class="desc">
          ${getCopy("update-modal-migration-required")}
          ${count === 1
            ? html`${getCopy("update-modal-migration-one")}`
            : html`${getCopy("update-modal-migration-many-prefix")}
                <strong>${count}</strong> ${getCopy("update-modal-migration-many-suffix")}`}
        </p>
        <p class="fine">
          <strong>${this.appName}</strong> ${getCopy("update-modal-stays-read-only")}
        </p>
        <div class="btn-row end">
          <button class="btn secondary" @click=${this._close}>${getCopy("not-now")}</button>
          <button
            class="btn primary"
            data-testid="unyt-update-modal-start-migration"
            @click=${this._startMigration}
          >
            ${getCopy("update-modal-start-migration")}
          </button>
        </div>
      </div>
    `;
  }

  private _renderBuild() {
    const build = this._newerBuild();
    if (!build) return nothing; // reactive guard: state changed out from under us
    const outcome = outcomeFor(this._buildAttempt, build);
    const working = outcome === "working";
    const hint = outcomeText(outcome, build.version);
    return html`
      <div data-testid="unyt-update-modal-build">
        <h2>${getCopy("update-modal-build-title")}</h2>
        <p class="desc">
          ${getCopy("update-modal-build-desc")} <strong>v${build.version}</strong>.
        </p>
        ${hint
          ? html`<p class="fine" data-testid="unyt-update-modal-build-hint">${hint}</p>`
          : html`<p class="fine">${getCopy("update-modal-ui-only")}</p>`}
        <div class="btn-row end">
          <button class="btn secondary" @click=${this._close}>${getCopy("not-now")}</button>
          <button
            class="btn primary"
            data-testid="unyt-update-modal-build-action"
            ?disabled=${working}
            @click=${() => this._updateNow(build)}
          >
            ${working ? getCopy("updating") : getCopy("update-now")}
          </button>
        </div>
      </div>
    `;
  }

  static override styles = [
    sharedVars,
    css`
      :host {
        display: none;
      }

      :host([open]) {
        display: block;
        position: fixed;
        inset: 0;
        z-index: 10000;
      }

      .overlay {
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.6);
        display: flex;
        align-items: center;
        justify-content: center;
      }

      .dialog {
        position: relative;
        background: rgba(20, 20, 28, 0.95);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 12px;
        padding: 32px 36px;
        /* Match the join dialog's 480px exactly — the two read as one decision-surface family. */
        max-width: 480px;
        width: 90%;
        box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
        color: #d1d1d4;
        font-family: var(--sl-font-sans);
      }

      /* Explicit dismiss — the only pointer way to close (no outside-click). Sits in the
         dialog's top-right padding, clear of the h2. */
      .dialog-close {
        position: absolute;
        top: 12px;
        right: 12px;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 28px;
        height: 28px;
        padding: 0;
        background: transparent;
        border: none;
        border-radius: 6px;
        color: rgba(255, 255, 255, 0.5);
        font-size: 16px;
        line-height: 1;
        cursor: pointer;
        transition:
          color 0.2s,
          background 0.2s;
      }

      .dialog-close:hover {
        color: #fff;
        background: rgba(255, 255, 255, 0.1);
      }

      @media (max-width: 425px) {
        .dialog-close {
          top: 4px;
          right: 4px;
          width: 44px;
          height: 44px;
        }
      }

      h2 {
        margin: 0 0 8px;
        font-size: 20px;
        font-weight: 600;
        color: #fff;
      }

      .desc {
        font-size: 14px;
        color: rgba(255, 255, 255, 0.75);
        margin: 0 0 12px;
        line-height: 1.5;
      }

      /* Fine print: the mandatory-migration note and the build hint. */
      .fine {
        font-size: 12px;
        color: rgba(255, 255, 255, 0.5);
        margin: 0 0 16px;
        line-height: 1.5;
      }

      .center {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 12px;
        padding: 12px 0;
        text-align: center;
      }

      .big-spinner {
        font-size: 2rem;
        --track-width: 3px;
      }

      .btn-row {
        display: flex;
        gap: 12px;
        margin-top: 8px;
      }

      .btn-row.end {
        justify-content: flex-end;
      }

      .btn {
        padding: 10px 20px;
        border: none;
        border-radius: 6px;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.2s;
      }

      .btn.primary {
        background: #084fa2;
        color: #fff;
      }

      .btn.primary:hover:not(:disabled) {
        background: #0a5fbe;
      }

      .btn.primary:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      .btn.secondary {
        background: rgba(255, 255, 255, 0.1);
        color: #d1d1d4;
        border: 1px solid rgba(255, 255, 255, 0.15);
      }

      .btn.secondary:hover {
        background: rgba(255, 255, 255, 0.15);
      }
    `,
  ];
}
