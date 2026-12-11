import { LitElement, html, css, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { SignalWatcher } from "@tnesh-stack/signals";
import { invoke } from "@tauri-apps/api/core";
import { encodeHashToBase64 } from "@holochain/client";
import { sharedVars } from "../../styles/global-vars";
import { defaultButtonStyles } from "../../styles/global-css";
import { runtimeComponentStyles, translucentOverlayStyles } from "../../styles/runtime-boot.styles";
import { networkManager, type NetworkInfo } from "../../services/client/network-manager";
import { joinCodeOffer } from "../../services/client/join-code-offer";
import { migrationModeService } from "../../services/migration-mode-service";
import { backupPrompt } from "../../services/backup-prompt-service";
import { fireAndForget } from "../../utils/fire-and-forget";
import { devFeaturesEnabled } from "../../services/dev-features";
import { migrationUpdateService, type BuildInfo } from "../../services/migration-update-service";
import {
  outcomeFor,
  outcomeText,
  runInAppUpdate,
  type InAppUpdateAttempt,
} from "../../services/build-update-service";
import { CopyController } from "../../utils/copy-controller";
import { BackPressController } from "../../utils/back-press";
import { isTauriContext } from "../../utils/conts";
import { BACKEND_COMMANDS } from "../../types/runtime";
import { fillCopy, getCopy } from "../../copy/copy";
import { isHoloFuelNetwork } from "../../utils/holofuel-network";
import { readResumableJoin } from "../../utils/pending-join-store";
import "./network-create-dialog";
import "./network-join-dialog";
import "./network-share-dialog";
import "../runtime/boot-logo-ring";

// Home-dashboard onboarding identity fetch: a transient `get_onboarding_identity`
// failure — a rejection OR a hang (each call is bounded by `_TIMEOUT_MS`, so a backend
// killed mid-call can't stick the spinner) — is retried a bounded number of times. After
// they exhaust, the flow lands on an actionable Retry affordance — never a permanent
// spinner, never a silent wrong-branch default.
const ONBOARDING_IDENTITY_MAX_RETRIES = 3;
const ONBOARDING_IDENTITY_RETRY_MS = 300;
const ONBOARDING_IDENTITY_TIMEOUT_MS = 5000;

// The dialog refuses to be dismissed while the call is in flight, so a conductor that
// never answers would otherwise leave the user in a modal with no way out.
const UNINSTALL_TIMEOUT_MS = 30000;

/** The seed a network installed without one runs on. A value, not a word: the card shows
 * it and the button beside it copies it, so it reads the same in every language. */
const DEFAULT_SEED = "default";

@customElement("network-dashboard")
export class NetworkDashboard extends SignalWatcher(LitElement) {
  @property({ type: Boolean }) isFirstLaunch = false;
  @property({ type: Boolean }) isDialog = false;
  @property({ type: Boolean }) isHomePage = false;
  // Set by app-element ONLY on the home-dashboard onboarding card (the neutral-700
  // .main-content.apps.onboarding surface), so the first-launch overlay unifies to that card there
  // but stays translucent in every other first-launch context (transient boot view, error banner).
  @property({ type: Boolean }) onboardingCard = false;
  /** The boot-resolved agent key (b64) the "Your Agent Key" beat shows. The home-dashboard
   * instance resolves it itself in `_loadOnboardingIdentity`. */
  @property({ type: String }) agentKey = "";

  @state() private _showCreateDialog = false;
  @state() private _showJoinDialog = false;
  /** Set once the join dialog shows here. A recorded join opens by itself only before then, so
   * closing the dialog keeps it shut. */
  private _joinDialogShown = false;
  @state() private _gettingJoinCode = false;
  @state() private _showShareDialog = false;
  @state() private _shareNetwork: NetworkInfo | null = null;
  @state() private _removeNetwork: NetworkInfo | null = null;
  @state() private _removing = false;
  @state() private _removeError = "";
  @state() private _removeAbandoned = false;
  @state() private _error = "";
  @state() private _showFabMenu = false;
  private _back = new BackPressController(
    this,
    () => this._showFabMenu && !this.onboardingCard && this._joinsByHand,
    () => this._closeFabMenu()
  );
  private _copy = new CopyController(this, 1500);
  @state() private _showCreateButton = false;

  // Tracks the last agent key published to the app shell so `updated()` re-dispatches the header
  // identicon key only on a real change (the navbar renders the identicon in its own slot).
  private _lastEmittedAgentKey = "";

  @state() private _updateAttempt: InAppUpdateAttempt | null = null;

  // First-run identity step (E1b)
  @state() private _identityConfirmed = false;

  // Home-dashboard onboarding (Option A): the empty state hosts the first-run identity
  // flow, and resolves its agent key itself from the boot-captured `get_onboarding_identity`.
  // The load runs as one EPISODE per empty-state entry. `_onboardingLoad` is the single
  // gate for which beat the empty state shows (mutually exclusive by construction):
  //   'loading' — fetch in flight / retrying (neutral spinner);
  //   'ready'   — identity resolved (the first-launch beats render);
  //   'failed'  — bounded retries exhausted (an actionable Retry affordance).
  @state() private _onboardingLoad: "loading" | "ready" | "failed" = "loading";
  @state() private _creatingKey = false;
  // Non-reactive episode bookkeeping (mutating these must NOT schedule a render, or
  // `updated()` would loop): `_onboardingWasEmpty` detects the empty↔grid transitions;
  // `_onboardingEpoch` is bumped on every enter / leave / disconnect, so a chain that
  // captured an epoch can tell whether its episode is still current before it writes
  // state or reschedules — scoping the async fetch + retry chain to one live episode.
  private _onboardingWasEmpty = false;
  private _onboardingEpoch = 0;
  private _onboardingRetryTimer: ReturnType<typeof setTimeout> | null = null;

  static override styles = [
    sharedVars,
    defaultButtonStyles,
    runtimeComponentStyles,
    translucentOverlayStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: flex-start;
        width: 100%;
        height: 100%;
      }

      :host([isDialog]) {
        height: auto;
      }

      /* The home-dashboard onboarding card is a solid neutral-700 surface (app-element sets
         .main-content.apps.onboarding and passes onboardingCard); there the shared translucent tint is
         overridden to the same opaque token so the center panel and its frame read as one seamless
         surface. Applied via the .home-onboarding class only when onboardingCard is set, so every other
         first-launch context (transient boot view, error banner) — with no neutral-700 card behind
         it — keeps the base translucent overlay. */
      .translucent-overlay.home-onboarding {
        background-color: var(--sl-color-neutral-700);
      }

      /* ── First-launch page ── */

      .first-launch-page {
        position: relative;
        z-index: 2;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        width: 100%;
        height: 100%;
        color: #d1d1d4;
        font-family: var(--sl-font-sans);
      }

      .first-launch-page h2 {
        margin: 24px 0 0;
        font-size: 24px;
        font-weight: 600;
        color: #fff;
      }

      .first-launch-page .action-buttons {
        display: flex;
        gap: 12px;
        margin-top: 24px;
      }

      .first-launch-page .action-btn {
        white-space: nowrap;
        padding: 10px 24px;
        border: none;
        border-radius: 6px;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.2s;
      }

      .first-launch-page .action-btn.primary {
        background: #084fa2;
        color: #fff;
      }

      .first-launch-page .action-btn.primary:hover {
        background: #0a5fbe;
      }

      .first-launch-page .action-btn.secondary {
        background: rgba(255, 255, 255, 0.1);
        color: #d1d1d4;
        border: 1px solid rgba(255, 255, 255, 0.15);
      }

      .first-launch-page .action-btn.secondary:hover {
        background: rgba(255, 255, 255, 0.15);
      }

      /* Migration mode: join/create are locked — keep the buttons visible but
         inert so the browse-only state is legible at a glance. */
      .action-btn:disabled,
      .fab-menu-item:disabled {
        opacity: 0.45;
        cursor: not-allowed;
        pointer-events: none;
      }

      /* ── First-run identity step (E1b) ── */

      .identity-key {
        margin-top: 14px;
        padding: 6px 14px;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.12);
        font-family: monospace;
        font-size: 13px;
        color: #9fc1ee;
        letter-spacing: 0.3px;
      }

      /* ── Home page dashboard layout ── */

      .home-dashboard {
        position: relative;
        width: 100%;
        max-width: 1200px;
        padding: 32px 48px;
        box-sizing: border-box;
        font-family: var(--sl-font-sans);
        color: var(--sl-color-neutral-700, #333);
        margin: 0 auto;
        display: flex;
        flex-direction: column;
        flex: 1;
        justify-content: center;
        gap: 32px;
        overflow: auto;
      }

      .home-networks-section {
        flex: 1;
      }

      .home-section-header {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 16px;
        margin-bottom: 28px;
      }

      .onboarding-loading {
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 48px 0;
      }

      .update-check-notice {
        text-align: center;
        font-size: 13px;
        color: var(--sl-color-neutral-500, #8a8a8e);
        margin: -16px 0 16px;
      }

      .home-section-header h2 {
        margin: 0;
        font-size: 24px;
        font-weight: 600;
        color: var(--sl-color-neutral-800, #333);
      }

      .home-header-actions {
        display: flex;
        gap: 8px;
      }

      .compact-btn {
        padding: 6px 14px;
        border: 1px solid rgba(255, 255, 255, 0.15);
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.06);
        color: rgba(255, 255, 255, 0.8);
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.2s;
      }

      .compact-btn:hover {
        background: rgba(255, 255, 255, 0.12);
        border-color: rgba(255, 255, 255, 0.25);
        color: #fff;
      }

      .compact-btn.primary {
        background: #084fa2;
        border-color: #084fa2;
        color: #fff;
      }

      .compact-btn.primary:hover {
        background: #0a5fbe;
        border-color: #0a5fbe;
      }

      /* ── Empty state (home page) ── */

      .home-empty {
        text-align: center;
        padding: 48px 24px;
        background: rgba(255, 255, 255, 0.03);
        border: 1px dashed rgba(255, 255, 255, 0.12);
        border-radius: 12px;
      }

      .home-empty-icon {
        font-size: 56px;
        margin-bottom: 16px;
        opacity: 0.4;
      }

      .home-empty h3 {
        margin: 0 0 8px;
        font-size: 16px;
        font-weight: 600;
        color: rgba(255, 255, 255, 0.85);
      }

      .home-empty p {
        margin: 0 0 24px;
        font-size: 14px;
        color: rgba(255, 255, 255, 0.5);
        line-height: 1.5;
      }

      .home-empty .action-buttons {
        display: flex;
        gap: 12px;
        justify-content: center;
      }

      .home-empty .action-btn {
        padding: 10px 24px;
        border: none;
        border-radius: 6px;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.2s;
      }

      .home-empty .action-btn.primary {
        background: #084fa2;
        color: #fff;
      }

      .home-empty .action-btn.primary:hover {
        background: #0a5fbe;
      }

      .home-empty .action-btn.secondary {
        background: var(--sl-color-neutral-100, #eee);
        color: var(--sl-color-neutral-800, #333);
        border: 1px solid var(--sl-color-neutral-300, #ccc);
      }

      .home-empty .action-btn.secondary:hover {
        background: var(--sl-color-neutral-200, #ddd);
      }

      /* ── Network card grid ── */

      .network-grid {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 24px;
        max-width: 1068px;
        margin: 0 auto;
      }

      .network-card {
        position: relative;
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        box-sizing: border-box;
        padding: 24px 24px 20px;
        background: var(--sl-color-neutral-0, #fff);
        border: 2px solid var(--sl-color-neutral-200, #6c862c);
        border-radius: 14px;
        cursor: pointer;
        transition: all 0.25s ease;
        width: 340px;
        min-height: 140px;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.04);
      }

      .network-card:hover {
        background: var(--sl-color-neutral-50, #f5f5f5);
        transform: translateY(-3px);
        box-shadow: 0 8px 28px rgba(0, 0, 0, 0.1);
      }

      .network-card.active {
        border-color: #084fa2;
        background: rgba(8, 79, 162, 0.04);
      }

      .network-card.active:hover {
        background: rgba(8, 79, 162, 0.08);
      }

      .network-card.disabled {
        opacity: 0.45;
        cursor: default;
      }

      .network-card.disabled:hover {
        transform: none;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.04);
      }

      /* Alternating card accent: green (odd) / teal (even) */
      .network-card:not(.active):nth-child(odd) {
        border-color: var(--green-6, #a1c26b);
      }
      .network-card:not(.active):nth-child(even) {
        border-color: var(--teal-6, #02b4b3);
      }
      .network-card:not(.active):nth-child(odd) .card-icon {
        background: rgba(161, 194, 107, 0.18);
        color: var(--green-7, #8fae56);
      }
      .network-card:not(.active):nth-child(even) .card-icon {
        background: rgba(2, 180, 179, 0.15);
        color: var(--teal-6, #02b4b3);
      }

      .card-icon {
        width: 48px;
        height: 48px;
        border-radius: 10px;
        background: rgba(8, 79, 162, 0.15);
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 36px;
        margin-bottom: 16px;
        color: #6db3f8;
        overflow: hidden;
      }

      .card-name {
        font-weight: 600;
        font-size: 16px;
        color: var(--sl-color-neutral-900, #333);
        margin-bottom: 6px;
        word-break: break-word;
      }

      .card-seed {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        font-size: 11px;
        color: var(--sl-color-neutral-500, #888);
        font-family: monospace;
        line-height: 1.4;
        max-width: 100%;
      }

      .card-seed-label {
        word-break: break-all;
      }

      .card-seed-copy {
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 2px;
        background: none;
        border: none;
        border-radius: 4px;
        color: var(--sl-color-neutral-400, #a1a1aa);
        cursor: pointer;
        transition:
          color 0.15s,
          background 0.15s;
      }

      .card-seed-copy:hover {
        color: var(--sl-color-neutral-700, #4f4f5e);
        background: var(--sl-color-neutral-100, #eee);
      }

      .card-seed-copy sl-icon {
        font-size: 13px;
      }

      .card-seed-copy.copied {
        color: var(--teal-6, #02b4b3);
      }

      @media (max-width: 425px) {
        .card-seed-copy {
          padding: 16px;
          margin: -14px;
        }
      }

      .card-dna {
        font-size: 11px;
        color: var(--sl-color-neutral-400, #999);
        font-family: monospace;
        word-break: break-all;
        line-height: 1.4;
        margin-top: 6px;
        cursor: pointer;
        transition: color 0.15s;
      }

      .card-dna:hover {
        color: var(--sl-color-neutral-600, #52525b);
        text-decoration: underline;
      }

      .card-dna.copied {
        color: var(--teal-6, #02b4b3);
      }

      .card-footer {
        display: flex;
        align-items: center;
        gap: 4px;
        justify-content: flex-end;
        margin-top: auto;
        padding-top: 16px;
        width: 100%;
      }

      /* Migration-mode card badges: top-left so they coexist with Active. */
      .card-badge-migrated,
      .card-badge-needs-migration {
        position: absolute;
        top: 10px;
        left: 10px;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 10px;
        border-radius: 12px;
        font-size: 11px;
        font-weight: 600;
      }

      .card-badge-migrated {
        background: rgba(46, 160, 100, 0.18);
        color: #1f9e60;
      }

      .card-badge-needs-migration {
        background: rgba(214, 150, 14, 0.18);
        color: #c07c00;
      }

      .card-badge-active {
        position: absolute;
        top: 10px;
        right: 10px;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 10px;
        border-radius: 12px;
        background: rgba(8, 79, 162, 0.15);
        color: #084fa2;
        font-size: 11px;
        font-weight: 600;
      }

      .card-badge-active .status-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: #084fa2;
      }

      .card-action-btn {
        background: none;
        border: 1px solid transparent;
        color: var(--sl-color-neutral-400, #a1a1aa);
        cursor: pointer;
        padding: 6px 8px;
        border-radius: 6px;
        font-size: 16px;
        font-weight: 500;
        transition: all 0.15s;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }

      .card-action-btn:hover {
        background: var(--sl-color-neutral-100, #eee);
        border-color: var(--sl-color-neutral-200, #e2e2e5);
        color: var(--sl-color-neutral-700, #4f4f5e);
      }

      /* Red at rest, not only on hover: on touch there is no hover, so two identical grey
         icons would sit 4px apart with only one of them destructive. */
      .card-action-btn.danger {
        color: var(--sl-color-danger-600, #d0433a);
      }

      .card-action-btn.danger:hover {
        background: var(--sl-color-danger-100, #fde8e8);
        border-color: var(--sl-color-danger-200, #f8c9c9);
        color: var(--sl-color-danger-800, #b42318);
      }

      .remove-network-dialog::part(panel) {
        max-width: 400px;
      }

      .remove-network-dialog::part(title) {
        font-size: var(--sl-font-size-x-large);
        font-weight: 600;
        color: var(--sl-color-neutral-700);
      }

      .remove-network-content {
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        gap: 12px;
        padding: 16px 0;
      }

      .remove-network-content .warning-icon {
        font-size: 3rem;
        color: var(--sl-color-danger-800);
      }

      .remove-network-content p {
        margin: 0;
        color: var(--sl-color-neutral-700);
      }

      .remove-network-content .warning-text {
        font-size: var(--sl-font-size-small);
        color: var(--sl-color-danger-800);
        font-weight: 600;
      }

      .remove-network-dialog .buttons {
        display: flex;
        justify-content: flex-end;
        gap: 12px;
      }

      .remove-network-dialog sl-button[variant="danger"]::part(base) {
        background-color: var(--sl-color-danger-800);
        border-color: var(--sl-color-danger-800);
      }

      .remove-network-dialog sl-button[variant="danger"]::part(label) {
        color: var(--sl-color-neutral-100);
      }

      .remove-network-dialog sl-button[variant="danger"] sl-icon {
        color: var(--sl-color-neutral-100);
      }

      .remove-network-dialog sl-button[variant="danger"]:hover::part(base) {
        background-color: var(--sl-color-danger-900);
        border-color: var(--sl-color-danger-900);
      }

      /* ── Floating Action Button (FAB) ── */

      .fab-container {
        position: fixed;
        bottom: calc(52px + env(safe-area-inset-bottom, 0px));
        right: 32px;
        z-index: 100;
      }

      .fab-btn {
        width: 64px;
        height: 64px;
        border-radius: 14px;
        border: none;
        background: transparent;
        color: var(--blue-6, #084fa2);
        font-size: 44px;
        font-weight: 700;
        cursor: pointer;
        box-shadow: 0 2px 12px rgba(8, 79, 162, 0.2);
        transition: all 0.25s ease;
        display: flex;
        align-items: center;
        justify-content: center;
        line-height: 1;
      }

      .fab-btn:hover {
        background: transparent;
        box-shadow: 0 6px 28px rgba(8, 79, 162, 0.3);
        transform: scale(1.08);
      }

      .fab-btn.open {
        background: transparent;
        color: var(--blue-8, #063e7f);
      }

      /* Rotate only the + glyph into a ✕ — rotating the whole button turned
         the rounded square into a diamond. */
      .fab-btn sl-icon {
        transition: transform 0.2s;
      }

      .fab-btn.open sl-icon {
        transform: rotate(45deg);
      }

      .fab-menu {
        position: absolute;
        bottom: 78px;
        right: 0;
        background: var(--sl-color-neutral-0, #fff);
        border: 1px solid var(--sl-color-neutral-200, #e2e2e5);
        border-radius: 12px;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.12);
        min-width: 200px;
        padding: 8px;
        opacity: 0;
        transform: translateY(8px) scale(0.95);
        transition: all 0.2s ease;
        pointer-events: none;
      }

      .fab-menu.visible {
        opacity: 1;
        transform: translateY(0) scale(1);
        pointer-events: auto;
      }

      .fab-menu-item {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        padding: 12px 16px;
        border: none;
        border-radius: 8px;
        background: none;
        color: var(--sl-color-neutral-800, #333);
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
        transition: background 0.15s;
        text-align: left;
        box-sizing: border-box;
      }

      .fab-menu-item:hover {
        background: var(--sl-color-neutral-100, #f4f4f5);
      }

      .fab-menu-item .menu-icon {
        width: 32px;
        height: 32px;
        border-radius: 8px;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 16px;
        flex-shrink: 0;
      }

      .fab-menu-item .menu-icon.create {
        background: rgba(8, 79, 162, 0.1);
        color: var(--blue-6, #084fa2);
      }

      .fab-menu-item .menu-icon.join {
        background: rgba(2, 180, 179, 0.12);
        color: var(--teal-6, #02b4b3);
      }

      .fab-backdrop {
        position: fixed;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        z-index: 99;
      }

      /* ── Dialog mode (inline in settings) ── */

      .dialog-card {
        background: var(--sl-color-neutral-0, #fff);
        color: var(--sl-color-neutral-900, #333);
        border: 1px solid var(--sl-color-neutral-200, #e2e2e5);
        box-shadow: none;
        max-width: 100%;
        width: 100%;
        padding: 16px;
        border-radius: 12px;
      }

      .dialog-card h2 {
        margin: 0 0 8px;
        font-size: 20px;
        font-weight: 600;
        color: var(--sl-color-neutral-900, #333);
      }

      .dialog-card .subtitle {
        color: var(--sl-color-neutral-600, #666);
      }

      .dialog-card .network-item {
        background: var(--sl-color-neutral-50, #f5f5f5);
        border-color: var(--sl-color-neutral-200, #e2e2e5);
      }

      .dialog-card .network-item:hover {
        background: var(--sl-color-neutral-100, #eee);
      }

      .dialog-card .network-item.active {
        border-color: var(--sl-color-primary-600, #084fa2);
        background: rgba(8, 79, 162, 0.08);
      }

      .dialog-card .network-seed {
        color: var(--sl-color-neutral-500, #888);
      }

      .dialog-card .icon-btn {
        color: var(--sl-color-neutral-600, #666);
      }

      .dialog-card .icon-btn:hover {
        background: var(--sl-color-neutral-200, #e2e2e5);
        color: var(--sl-color-neutral-900, #333);
      }

      .dialog-card .action-btn.secondary {
        background: var(--sl-color-neutral-100, #eee);
        color: var(--sl-color-neutral-900, #333);
        border-color: var(--sl-color-neutral-300, #ccc);
      }

      .dialog-card .action-btn.secondary:hover {
        background: var(--sl-color-neutral-200, #ddd);
      }

      /* ── Shared list styles (dialog mode) ── */

      .network-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin-bottom: 20px;
        max-height: 300px;
        overflow-y: auto;
      }

      .network-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 16px;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.08);
        cursor: pointer;
        transition: all 0.2s;
      }

      .network-item:hover {
        background: rgba(255, 255, 255, 0.1);
        border-color: rgba(255, 255, 255, 0.15);
      }

      .network-item.active {
        border-color: #084fa2;
        background: rgba(8, 79, 162, 0.15);
      }

      .network-item.disabled {
        opacity: 0.5;
      }

      .network-name {
        font-weight: 500;
        font-size: 14px;
      }

      .network-seed {
        font-size: 11px;
        color: rgba(255, 255, 255, 0.4);
        font-family: monospace;
        margin-top: 2px;
      }

      .network-badge {
        display: inline-block;
        padding: 2px 8px;
        background: rgba(8, 79, 162, 0.3);
        border-radius: 4px;
        font-size: 11px;
        font-weight: 500;
        color: #6db3f8;
        margin-left: 8px;
      }

      .network-actions {
        display: flex;
        gap: 6px;
        align-items: center;
      }

      .icon-btn {
        background: none;
        border: none;
        color: rgba(255, 255, 255, 0.5);
        cursor: pointer;
        padding: 4px 8px;
        border-radius: 4px;
        font-size: 12px;
        transition: all 0.2s;
      }

      .icon-btn:hover {
        background: rgba(255, 255, 255, 0.1);
        color: #fff;
      }

      .action-buttons {
        display: flex;
        gap: 12px;
        margin-top: 8px;
      }

      .action-btn {
        flex: 1;
        padding: 10px 20px;
        border: none;
        border-radius: 6px;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.2s;
      }

      .action-btn.primary {
        background: #084fa2;
        color: #fff;
      }

      .action-btn.primary:hover {
        background: #0a5fbe;
      }

      .action-btn.secondary {
        background: var(--sl-color-neutral-100, #eee);
        color: var(--sl-color-neutral-800, #333);
        border: 1px solid var(--sl-color-neutral-300, #ccc);
      }

      .action-btn.secondary:hover {
        background: var(--sl-color-neutral-200, #ddd);
      }

      .error-msg {
        color: #ff4d4d;
        font-size: 13px;
        margin-bottom: 12px;
      }
    `,
  ];

  get networks(): NetworkInfo[] {
    return networkManager.networks.get();
  }

  get activeAppId(): string {
    return networkManager.activeAppId;
  }

  private _onKeyDown = (e: KeyboardEvent) => {
    if (devFeaturesEnabled() && e.ctrlKey && e.shiftKey && e.key === "L") {
      this._showCreateButton = !this._showCreateButton;
    }
  };

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("keydown", this._onKeyDown);
    void joinCodeOffer.readUrl();
  }

  override willUpdate(changed: PropertyValues) {
    // First, so a join waiting to resume claims the dialog and the offer counts it as opened.
    this._openPendingJoin();
    this._offerJoinCode(changed);
    if (this._showJoinDialog) this._joinDialogShown = true;
  }

  /** A join the app was closed during reopens here by itself, once the installed list is known:
   * the home dashboard is where a start settles once the backend is ready. */
  private _openPendingJoin() {
    // Read before the guards: networksKnown is not a signal, so this read is what re-runs the
    // check once the list arrives.
    void this.networks;
    if (!this.isHomePage || this._showJoinDialog || this._joinDialogShown) return;
    if (!networkManager.networksKnown) return;
    if (!readResumableJoin(hash => networkManager.findByDnaHash(hash) !== undefined)) return;
    this._showJoinDialog = true;
  }

  private _offerJoinCode(changed: PropertyValues) {
    if (!this._onEmptyHome) return;
    if (this._showJoinDialog || this._showCreateDialog) {
      joinCodeOffer.opened = true;
    }
    if (!networkManager.networksKnown) return;
    if (changed.has("_showJoinDialog") && this._showJoinDialog) {
      void joinCodeOffer.build();
    }
    if (!networkManager.startFoundNoNetwork) return;
    joinCodeOffer.buildForStart();
    if (joinCodeOffer.opened || this._onboardingLoad !== "ready") return;
    if (joinCodeOffer.code.get() === null) return;
    joinCodeOffer.opened = true;
    this._showJoinDialog = true;
  }

  private get _onEmptyHome(): boolean {
    return this.isHomePage && isTauriContext() && this.networks.length === 0;
  }

  // Joining and creating by hand return to builds with a joining service in a future release.
  private get _joinsByHand(): boolean {
    return joinCodeOffer.url.get() === null;
  }

  override disconnectedCallback() {
    window.removeEventListener("keydown", this._onKeyDown);
    this._invalidateOnboardingLoad();
    super.disconnectedCallback();
  }

  override updated() {
    // The onboarding home dashboard has no client yet, so the navbar cannot resolve its own
    // identicon.
    if (this.isHomePage && this.agentKey !== this._lastEmittedAgentKey) {
      this._lastEmittedAgentKey = this.agentKey;
      this.dispatchEvent(
        new CustomEvent("onboarding-agent-key", {
          detail: { agentKey: this.agentKey },
          bubbles: true,
          composed: true,
        })
      );
    }
    // Only the home-dashboard onboarding resolves its own identity; the transient
    // first-launch view receives it as props and renders directly. Runs after every
    // render (so the `isHomePage` binding has committed) — act only on the empty↔grid
    // transitions so a load begins exactly once per empty episode and can't loop.
    if (!this.isHomePage) return;
    const isEmpty = this.networks.length === 0;
    if (isEmpty && !this._onboardingWasEmpty) {
      // ENTER the empty state: begin a fresh, epoch-scoped load episode. Covers first
      // render, the cold-boot networks-refresh gap, and a networks→empty transition.
      this._onboardingWasEmpty = true;
      this._beginOnboardingLoad();
    } else if (!isEmpty && this._onboardingWasEmpty) {
      // LEAVE the empty state (grid): invalidate the current chain — a pending retry or
      // an in-flight fetch — and reset the gate so a later re-entry shows the loading
      // beat until it re-resolves, rather than flashing a stale branch.
      this._onboardingWasEmpty = false;
      this._invalidateOnboardingLoad();
      this._onboardingLoad = "loading";
    }
  }

  /** Begin a fresh onboarding-identity load episode: invalidate any prior chain, reset
   * the sub-beat flags so this episode starts at the correct beat, then either resolve
   * the boot identity (Tauri) or — with no async source (browser/tests) — open the branch
   * immediately on the prop-provided values. */
  private _beginOnboardingLoad() {
    this._invalidateOnboardingLoad();
    this._resetOnboardingBeats();
    if (isTauriContext()) {
      this._onboardingLoad = "loading";
      void this._loadOnboardingIdentity();
    } else {
      this._onboardingLoad = "ready";
    }
  }

  /** Invalidate the current load episode: bump the epoch (so a running chain's captured
   * epoch goes stale and its continuation aborts) and drop any pending retry timer. */
  private _invalidateOnboardingLoad() {
    this._onboardingEpoch++;
    if (this._onboardingRetryTimer) {
      clearTimeout(this._onboardingRetryTimer);
      this._onboardingRetryTimer = null;
    }
  }

  /** Clear every sticky first-launch sub-beat flag so a fresh empty-state episode starts
   * at the correct beat, not a later one left over from a prior episode on this persistent
   * home instance (e.g. `_identityConfirmed` from an earlier Continue). ONE home
   * for the reset: a new beat flag added elsewhere must be cleared here too. */
  private _resetOnboardingBeats() {
    this._identityConfirmed = false;
    this._creatingKey = false;
    this._error = "";
  }

  /** Race a promise against a bounded timeout so a hung IPC (a never-settling call — the
   * backend killed/restarting mid-call while the webview stays up) rejects instead of
   * hanging a beat forever; the timer is cleared once the promise settles, so a fast
   * answer leaks nothing. Shared by both onboarding timeouts (the getter + create-key).
   * Onboarding-local on purpose — the pre-existing app-wide hand-rolled copies are a
   * separate DRY chore, out of scope here. */
  private _withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error: Error & { timedOut?: true } = new Error(`${label} timed out`);
        error.timedOut = true;
        reject(error);
      }, ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  /** The onboarding getter, bounded by a timeout so a HANG (never-settling call) is turned
   * into a rejection and flows into the same bounded-retry → Retry-affordance path as an
   * IPC rejection, instead of sticking the loading spinner forever. */
  private _fetchOnboardingIdentity(): Promise<{ agent_key: string }> {
    return this._withTimeout(
      invoke<{ agent_key: string }>(BACKEND_COMMANDS.GET_ONBOARDING_IDENTITY),
      ONBOARDING_IDENTITY_TIMEOUT_MS,
      "get_onboarding_identity"
    );
  }

  /** Fetch the boot-resolved agent key for the "Your Agent Key" beat. The chain
   * is epoch-scoped: a captured epoch that no longer matches means the episode ended
   * (left the empty state, re-entered, or disconnected), so the stale continuation
   * aborts with no state write and no reschedule — no retries on the grid, no leaked
   * timer, no fire on a detached component. Commits `'ready'` ONLY on success: the
   * loading beat holds while a bounded number of retries run, and if they all fail
   * `'failed'` surfaces an actionable Retry affordance so the empty state is never
   * permanently stuck. */
  private async _loadOnboardingIdentity(attempt = 0) {
    const epoch = this._onboardingEpoch;
    try {
      const id = await this._fetchOnboardingIdentity();
      if (epoch !== this._onboardingEpoch) return; // stale episode — abort
      this.agentKey = id.agent_key;
      // Prime network-manager so the "Your Agent Key" beat's ensureAgentKey() is a
      // no-op reuse (the boot key), keeping install/identicon on one identity.
      if (id.agent_key) networkManager.setSetupData(id.agent_key);
      this._onboardingLoad = "ready";
    } catch (err) {
      if (epoch !== this._onboardingEpoch) return; // stale episode — abort, no reschedule
      console.warn(
        `[network-dashboard] onboarding identity load failed (attempt ${attempt + 1}):`,
        err
      );
      if (attempt < ONBOARDING_IDENTITY_MAX_RETRIES) {
        this._onboardingRetryTimer = setTimeout(
          () => void this._loadOnboardingIdentity(attempt + 1),
          ONBOARDING_IDENTITY_RETRY_MS
        );
      } else {
        this._onboardingLoad = "failed";
      }
    }
  }

  /** Re-attempt the onboarding identity fetch from the failure affordance — a fresh
   * episode, so any lingering chain is invalidated first. */
  private _retryOnboardingIdentity = () => {
    this._invalidateOnboardingLoad();
    this._onboardingLoad = "loading";
    void this._loadOnboardingIdentity();
  };

  private async _handleUpdateNow(build: BuildInfo) {
    if (outcomeFor(this._updateAttempt, build) === "working") return;
    this._updateAttempt = { version: build.version, outcome: "working" };
    this._updateAttempt = await runInAppUpdate(build);
  }

  private _buildNoticeText(build: BuildInfo): string {
    return (
      outcomeText(outcomeFor(this._updateAttempt, build), build.version) ??
      fillCopy("update-available", { version: `v${build.version}` })
    );
  }

  private _renderBuildUpdateNotice() {
    const build = migrationUpdateService.buildNotice();
    if (!build) return nothing;
    const working = outcomeFor(this._updateAttempt, build) === "working";
    return html`<div class="update-check-notice" data-testid="unyt-build-update-notice">
      <span>${this._buildNoticeText(build)}</span>
      <button
        data-testid="unyt-build-update-download"
        ?disabled=${working}
        @click=${() => this._handleUpdateNow(build)}
      >
        ${working ? getCopy("updating") : getCopy("update-now")}
      </button>
      <button
        data-testid="unyt-build-update-dismiss"
        @click=${() => migrationUpdateService.dismissBuildNotice(build.version)}
      >
        ${getCopy("dismiss")}
      </button>
    </div>`;
  }

  private _handleOpen(network: NetworkInfo) {
    if (!network.enabled) return;
    this.dispatchEvent(
      new CustomEvent("open-network", {
        detail: { installedAppId: network.installedAppId },
        bubbles: true,
        composed: true,
      })
    );
  }

  private _handleShare(network: NetworkInfo) {
    this._shareNetwork = network;
    this._showShareDialog = true;
  }

  private _handleRemove(network: NetworkInfo) {
    this._removeError = "";
    this._removeAbandoned = false;
    this._removeNetwork = network;
  }

  /** A network the migration window has not yet closed. Removing it destroys the chain
   * `close_agent_chain` would have to be authored from, so its state can never reach the
   * successor. The removal is still offered, because a network whose `init` failed is
   * exactly what a migration can strand, but it says what it costs. */
  private get _removeLosesMigration(): boolean {
    const network = this._removeNetwork;
    if (!network) return false;
    const migration = migrationModeService.state.get();
    return migration.locked && !migration.closedAppIds.includes(network.installedAppId);
  }

  private _cancelRemove() {
    if (this._removing) return;
    this._removeNetwork = null;
    this._removeError = "";
    this._removeAbandoned = false;
  }

  /** Uninstall the confirmed network. This is the only exit from a network whose
   * `init` failed: that app stays Enabled, so readiness counts it, every zome call
   * rejects, and re-joining installs a second copy rather than repairing the first.
   * A failure holds the dialog open, since the dashboard behind it has nowhere to
   * report one. */
  private async _confirmRemove() {
    const network = this._removeNetwork;
    if (!network || this._removing || this._removeAbandoned) return;
    this._removing = true;
    this._removeError = "";
    try {
      await this._withTimeout(
        networkManager.uninstall(network.installedAppId),
        UNINSTALL_TIMEOUT_MS,
        "uninstall_network_app"
      );
      // The enabled set just changed, and nothing else observes that: without this the
      // "migration complete" banner stays withheld until the next boot.
      migrationModeService.recompute();
      this._removeNetwork = null;
    } catch (err: any) {
      if (err?.timedOut) {
        // The race was lost, not cancelled: the uninstall is still running and may yet
        // succeed, so a second one would hit an app that is probably already gone.
        this._removeAbandoned = true;
        this._removeError = getCopy("remove-value-network-timed-out");
      } else {
        this._removeError = err?.message || String(err);
      }
    } finally {
      this._removing = false;
    }
  }

  private _handleNetworkCreated(e: CustomEvent) {
    e.stopPropagation();
    this._showCreateDialog = false;
    networkManager.refreshNetworks();
    this.dispatchEvent(
      new CustomEvent("network-created", {
        detail: e.detail,
        bubbles: true,
        composed: true,
      })
    );
  }

  private async _handleJoin() {
    if (this._joinsByHand) {
      this._showJoinDialog = true;
      return;
    }
    this._error = "";
    this._gettingJoinCode = true;
    try {
      await joinCodeOffer.build();
    } finally {
      this._gettingJoinCode = false;
    }
    if (joinCodeOffer.code.get() === null) {
      this._error = getCopy("join-network-failed");
      return;
    }
    this._showJoinDialog = true;
  }

  private _handleNetworkJoined(e: CustomEvent) {
    e.stopPropagation();
    this._showJoinDialog = false;
    networkManager.refreshNetworks();
    this.dispatchEvent(
      new CustomEvent("network-joined", {
        detail: e.detail,
        bubbles: true,
        composed: true,
      })
    );
  }

  private async _handleCopyDna(e: Event, fullHash: string) {
    e.stopPropagation();
    await this._copy.copy(fullHash, { key: fullHash, context: "DNA hash" });
  }

  /** Copy a card's network seed. `stopPropagation` keeps the card's open-on-click from firing;
   * on success the card's copy icon flips to a check briefly (keyed by installedAppId). */
  private async _handleCopySeed(e: Event, seed: string, installedAppId: string) {
    e.stopPropagation();
    await this._copy.copy(seed, { key: installedAppId, context: "network seed" });
  }

  private _closeFabMenu() {
    this._showFabMenu = false;
  }

  override render() {
    if (this.isFirstLaunch && !this.isHomePage) {
      return this._renderFirstLaunch();
    }
    if (this.isHomePage) {
      return this._renderHomeDashboard();
    }
    return this._renderDialogMode();
  }

  // ── First Launch (pre-install overlay) ──

  // Migration RESTORE stays entirely in the join dialog's W8 check: this flow never
  // decides migration. The home dashboard shows "Your Agent Key" before Welcome/Join,
  // whether or not the key existed before; the transient boot view goes straight to
  // create/join (it flashes past in direct mode).
  private _renderFirstLaunch() {
    if (!this._identityConfirmed && this.isHomePage) return this._renderCreateKey();
    return this._renderCreateJoin();
  }

  private _renderFirstLaunchShell(
    heading: string,
    subtitle: string,
    body: unknown,
    testid = "unyt-first-launch"
  ) {
    return html`
      <div class="translucent-overlay${this.onboardingCard ? " home-onboarding" : ""}"></div>
      <div class="first-launch-page" data-testid=${testid}>
        <boot-logo-ring stationary></boot-logo-ring>
        <h2>${heading}</h2>
        <p class="subtitle">${subtitle}</p>
        ${body}
      </div>
    `;
  }

  private _renderKeyChip() {
    if (!this.agentKey) return nothing;
    return html`<div class="identity-key" title=${this.agentKey}>
      ${this._shortKey(this.agentKey)}
    </div>`;
  }

  private _renderCreateKey() {
    return this._renderFirstLaunchShell(
      getCopy("your-identity-key"),
      getCopy("identity-key-generated"),
      html`
        ${this._renderKeyChip()}
        ${this._error ? html`<div class="error-msg">${this._error}</div>` : nothing}

        <div class="action-buttons">
          <button
            class="action-btn primary"
            ?disabled=${this._creatingKey}
            @click=${this._handleCreateKey}
          >
            ${this._creatingKey ? getCopy("setting-up") : getCopy("continue")}
          </button>
        </div>
      `
    );
  }

  private async _handleCreateKey() {
    if (this._creatingKey) return;
    // Epoch-guard like the load chain: a create-key that completes after the empty-state
    // episode changed (a network appeared / the last one was uninstalled) must not mutate
    // the newer episode's beat.
    const epoch = this._onboardingEpoch;
    this._creatingKey = true;
    this._error = "";
    try {
      // Idempotent: returns the boot-resolved key (primed via setSetupData), so no new
      // key is minted — this beat only acknowledges the identity. Bounded by a timeout so
      // a hung GENERATE_AGENT_KEY IPC (the unprimed-key path) rejects into the catch/finally
      // below instead of leaving the button stuck disabled on "Setting up…".
      const key = await this._withTimeout(
        networkManager.ensureAgentKey(),
        ONBOARDING_IDENTITY_TIMEOUT_MS,
        "ensureAgentKey"
      );
      if (epoch !== this._onboardingEpoch) return; // stale episode — don't advance a newer beat
      if (key) this.agentKey = key;
      this._identityConfirmed = true;
      fireAndForget(backupPrompt.check(), "network-dashboard backup-prompt check");
    } catch (err: any) {
      if (epoch !== this._onboardingEpoch) return; // stale episode — abort
      // A timeout is the app's own doing, and its Error names the IPC command: the user
      // is told what happened instead, in their own language.
      this._error = err?.timedOut
        ? getCopy("identity-key-setup-timed-out")
        : err?.message || String(err);
    } finally {
      if (epoch === this._onboardingEpoch) this._creatingKey = false;
    }
  }

  private _renderCreateJoin() {
    return html`
      ${this._renderFirstLaunchShell(
        getCopy("welcome"),
        getCopy("join-with-code-desc"),
        html`
          ${this._error ? html`<div class="error-msg">${this._error}</div>` : nothing}

          <div class="action-buttons">
            ${this._showCreateButton && this._joinsByHand
              ? html`<button
                  class="action-btn secondary"
                  ?disabled=${migrationModeService.state.get().locked}
                  @click=${() => (this._showCreateDialog = true)}
                >
                  ${getCopy("create-network")}
                </button>`
              : nothing}
            <button
              class="action-btn primary"
              ?disabled=${migrationModeService.state.get().locked || this._gettingJoinCode}
              @click=${this._handleJoin}
            >
              ${this._gettingJoinCode
                ? getCopy("connecting-to-joining-service")
                : getCopy("join-network")}
            </button>
          </div>
        `
      )}

      <!-- The home dashboard renders one shared set of dialogs; only the transient
           first-launch view needs its own. -->
      ${this.isHomePage ? nothing : this._renderDialogs()}
    `;
  }

  private _shortKey(k: string): string {
    if (!k) return "";
    return k.length > 18 ? `${k.slice(0, 10)}…${k.slice(-6)}` : k;
  }

  // ── Home page dashboard ──

  // Terminal failure affordance for the home-dashboard onboarding: shown once the
  // identity fetch exhausts its retries, so the empty state is never a permanent
  // spinner. Retry re-attempts the fetch and, on success, routes to the right beat.
  private _renderOnboardingLoadError() {
    return this._renderFirstLaunchShell(
      getCopy("onboarding-load-failed-title"),
      getCopy("onboarding-load-failed-body"),
      html`
        <div class="action-buttons">
          <button class="action-btn primary" @click=${this._retryOnboardingIdentity}>
            ${getCopy("retry")}
          </button>
        </div>
      `,
      "unyt-onboarding-load-error"
    );
  }

  private _renderHomeDashboard() {
    const networks = this.networks;
    const hasNetworks = networks.length > 0;
    return html`
      <div class="home-dashboard">
        <div class="home-networks-section">
          ${hasNetworks
            ? html`<div class="home-section-header">
                <h2>${getCopy("your-unyt-networks")}</h2>
              </div>`
            : nothing}
          ${this._renderBuildUpdateNotice()}
          ${hasNetworks
            ? html`
                <div class="network-grid">${networks.map(n => this._renderNetworkCard(n))}</div>
              `
            : this._onboardingLoad === "ready"
              ? this._renderFirstLaunch()
              : this._onboardingLoad === "failed"
                ? this._renderOnboardingLoadError()
                : html`<div class="onboarding-loading">
                    <boot-logo-ring stationary></boot-logo-ring>
                  </div>`}
        </div>
      </div>

      ${this.onboardingCard || !this._joinsByHand ? nothing : this._renderFab()}
      ${this._renderDialogs()}
    `;
  }

  // The create/join FAB (menu + backdrop). Rendered only off the onboarding start page — during
  // onboarding the create/join actions live in the Welcome/Join beat, so the FAB would duplicate them.
  private _renderFab() {
    return html`
      ${this._showFabMenu
        ? html`<div class="fab-backdrop" @click=${this._closeFabMenu}></div>`
        : nothing}

      <div class="fab-container">
        <div class="fab-menu ${this._showFabMenu ? "visible" : ""}">
          <button
            class="fab-menu-item"
            ?disabled=${migrationModeService.state.get().locked}
            @click=${() => {
              this._closeFabMenu();
              this._showCreateDialog = true;
            }}
          >
            <span class="menu-icon create">+</span>
            ${getCopy("create-network")}
          </button>
          <button
            class="fab-menu-item"
            ?disabled=${migrationModeService.state.get().locked}
            @click=${() => {
              this._closeFabMenu();
              this._showJoinDialog = true;
            }}
          >
            <span class="menu-icon join">&#x2192;</span>
            ${getCopy("join-network")}
          </button>
        </div>
        <button
          class="fab-btn ${this._showFabMenu ? "open" : ""}"
          @click=${() => (this._showFabMenu = !this._showFabMenu)}
        >
          <sl-icon library="material" name="add"></sl-icon>
        </button>
      </div>
    `;
  }

  // ── Dialog / settings inline mode ──

  private _renderDialogMode() {
    const networks = this.networks;
    const isEmpty = networks.length === 0;

    return html`
      <div class="dialog-card">
        <h2>${getCopy("networks-heading")}</h2>
        ${isEmpty
          ? html`<p class="subtitle">${getCopy("no-networks-configured")}</p>`
          : html`
              <p class="subtitle">${getCopy("select-network-desc")}</p>
              <div class="network-list">${networks.map(n => this._renderNetworkListItem(n))}</div>
            `}
        ${this._error ? html`<div class="error-msg">${this._error}</div>` : nothing}

        <div class="action-buttons">
          <button
            class="action-btn primary"
            ?disabled=${migrationModeService.state.get().locked}
            @click=${() => (this._showCreateDialog = true)}
          >
            ${getCopy("create-unyt-network")}
          </button>
          <button
            class="action-btn secondary"
            ?disabled=${migrationModeService.state.get().locked}
            @click=${() => (this._showJoinDialog = true)}
          >
            ${getCopy("join-unyt-network")}
          </button>
        </div>
      </div>

      ${this._renderDialogs()}
    `;
  }

  // ── Network card (home page grid) ──

  private _renderNetworkCard(network: NetworkInfo) {
    const isActive = network.installedAppId === this.activeAppId;
    const dnaHash = encodeHashToBase64(network.originalDnaHash);
    const dnaCopied = this._copy.copiedIs(dnaHash);
    // In migration mode every card says where it stands: chain closed →
    // Migrated; still open → Needs migration (failed or not yet run — the
    // wizard's Retry completes it).
    const migrationState = migrationModeService.state.get();
    const migrationBadge = !migrationState.locked
      ? nothing
      : migrationState.closedAppIds.includes(network.installedAppId)
        ? html`<span class="card-badge-migrated" data-testid="unyt-card-migrated"
            >✓ ${getCopy("migrated")}</span
          >`
        : html`<span class="card-badge-needs-migration" data-testid="unyt-card-needs-migration"
            >${getCopy("needs-migration")}</span
          >`;

    return html`
      <div
        class="network-card ${isActive ? "active" : ""} ${!network.enabled ? "disabled" : ""}"
        @click=${() => this._handleOpen(network)}
      >
        ${migrationBadge}
        ${isActive
          ? html`<span class="card-badge-active"
              ><span class="status-dot"></span> ${getCopy("active")}</span
            >`
          : nothing}
        <div class="card-icon">
          <sl-icon
            name=${isHoloFuelNetwork(network.displayName) ? "holofuel-network-logo" : "unyt-logo"}
            library="unyt"
          ></sl-icon>
        </div>
        <div class="card-name" title=${network.displayName}>${network.displayName}</div>
        <div class="card-seed">
          <span class="card-seed-label"
            >${getCopy("network-seed")}: ${network.networkSeed || DEFAULT_SEED}</span
          >
          <button
            class="card-seed-copy ${this._copy.copiedIs(network.installedAppId) ? "copied" : ""}"
            title=${getCopy("copy-network-seed")}
            aria-label=${getCopy("copy-network-seed")}
            @click=${(e: Event) =>
              this._handleCopySeed(e, network.networkSeed || DEFAULT_SEED, network.installedAppId)}
          >
            <sl-icon
              library="material"
              name=${this._copy.copiedIs(network.installedAppId) ? "check" : "content_copy"}
            ></sl-icon>
          </button>
        </div>
        <div
          class="card-dna ${dnaCopied ? "copied" : ""}"
          title=${getCopy("copy-full-hash")}
          @click=${(e: Event) => this._handleCopyDna(e, dnaHash)}
        >
          ${dnaCopied ? getCopy("copied") : `DNA: ${dnaHash}`}
        </div>
        <div class="card-footer" @click=${(e: Event) => e.stopPropagation()}>
          <sl-tooltip content=${getCopy("share-invite-code")} placement="top" hoist>
            <button class="card-action-btn" @click=${() => this._handleShare(network)}>
              <sl-icon library="material" name="share"></sl-icon>
            </button>
          </sl-tooltip>
          <sl-tooltip content=${getCopy("remove-value-network")} placement="top" hoist>
            <button
              class="card-action-btn danger"
              aria-label=${getCopy("remove-value-network")}
              @click=${() => this._handleRemove(network)}
            >
              <sl-icon library="material" name="delete"></sl-icon>
            </button>
          </sl-tooltip>
        </div>
      </div>
    `;
  }

  // ── Network list item (dialog mode) ──

  private _renderNetworkListItem(network: NetworkInfo) {
    const isActive = network.installedAppId === this.activeAppId;

    return html`
      <div
        class="network-item ${isActive ? "active" : ""} ${!network.enabled ? "disabled" : ""}"
        @click=${() => this._handleOpen(network)}
      >
        <div>
          <div class="network-name">
            ${network.displayName}
            ${isActive ? html`<span class="network-badge">${getCopy("active")}</span>` : nothing}
          </div>
          <div class="network-seed">
            ${network.networkSeed
              ? network.networkSeed.length > 20
                ? network.networkSeed.substring(0, 20) + "..."
                : network.networkSeed
              : getCopy("default-seed")}
          </div>
        </div>
        <div class="network-actions" @click=${(e: Event) => e.stopPropagation()}>
          <button
            class="icon-btn"
            title=${getCopy("share-joining-code")}
            @click=${() => this._handleShare(network)}
          >
            ${getCopy("share")}
          </button>
        </div>
      </div>
    `;
  }

  // ── Shared dialog instances ──

  private _renderDialogs() {
    return html`
      <network-create-dialog
        ?open=${this._showCreateDialog}
        ?disabled=${true}
        @close=${() => (this._showCreateDialog = false)}
        @network-created=${this._handleNetworkCreated}
      ></network-create-dialog>

      <network-join-dialog
        ?open=${this._showJoinDialog}
        .offeredCode=${this.networks.length === 0 ? (joinCodeOffer.code.get() ?? "") : ""}
        @close=${() => (this._showJoinDialog = false)}
        @network-joined=${this._handleNetworkJoined}
      ></network-join-dialog>

      <network-share-dialog
        ?open=${this._showShareDialog}
        .network=${this._shareNetwork}
        @close=${() => (this._showShareDialog = false)}
      ></network-share-dialog>

      <!-- sl-dialog and sl-button are registered by settings-dialog, which app-element
           imports statically alongside this component. Moving that import behind a lazy
           chunk would render this dialog's contents inline and unmodal. -->
      <sl-dialog
        ?open=${this._removeNetwork !== null}
        @sl-request-close=${(e: CustomEvent) => {
          // A dismissal here hides the outcome while the removal goes ahead regardless.
          if (this._removing) e.preventDefault();
        }}
        @sl-after-hide=${(e: Event) => {
          if ((e.target as HTMLElement).classList.contains("remove-network-dialog")) {
            this._cancelRemove();
          }
        }}
        label=${getCopy("remove-value-network")}
        class="remove-network-dialog"
      >
        <div class="remove-network-content">
          <sl-icon name="exclamation" library="material" class="warning-icon"></sl-icon>
          <p>
            ${getCopy("remove-value-network-confirm-prefix")}
            <strong>${this._removeNetwork?.displayName ?? ""}</strong>
            ${getCopy("remove-value-network-confirm-suffix")}
          </p>
          <p class="warning-text">${getCopy("action-cannot-be-undone")}</p>
          ${this._removeLosesMigration
            ? html`<p class="warning-text" data-testid="remove-network-unmigrated">
                ${getCopy("remove-value-network-unmigrated")}
              </p>`
            : nothing}
          ${this._removeError
            ? html`<p class="warning-text" data-testid="remove-network-error">
                ${this._removeError}
              </p>`
            : nothing}
        </div>
        <div class="buttons" slot="footer">
          <sl-button variant="default" ?disabled=${this._removing} @click=${this._cancelRemove}>
            ${getCopy("cancel")}
          </sl-button>
          <sl-button
            variant="danger"
            ?disabled=${this._removing || this._removeAbandoned}
            @click=${this._confirmRemove}
          >
            <sl-icon slot="prefix" name="delete" library="material"></sl-icon>
            ${getCopy("remove")}
          </sl-button>
        </div>
      </sl-dialog>
    `;
  }
}
