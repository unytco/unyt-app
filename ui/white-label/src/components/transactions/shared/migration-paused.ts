import { html, type TemplateResult } from "lit";
import { getCopy } from "../../../copy/copy";
import { isMigrationRequired } from "../../../services/migration-update-service";
import { showToast } from "../../../utils/toast";

/**
 * The pause the EXTERNAL-SERVICE modals show while a migration is pending ({@link
 * isMigrationRequired}). Scope is deliberately narrow: only the actions that depend on a service the
 * operator runs pause. Those are the HOT Reserve (the HOT↔HF swap's counterparty), the bridge
 * orchestrator (the transfer-in / transfer-out mirroring agent) and a voucher's payer agent
 * (which pays a voucher claim's payment request). All go DOWN for the migration window, so the
 * action would be accepted and then never collected, transferred or paid. Everything else the user
 * does is local to their chain and keeps working: proposals, pay/request, commitments, accepts,
 * structured transactions.
 *
 * One home for the pause, in two shapes that MUST agree: the dialog a modal renders in place of its
 * form, and the guard its submit handler calls. These modals are opened programmatically too, by a
 * deep link or a prepopulated flow, so the handler cannot rely on the render alone. Distinct from
 * `migrationModeService.guardAction()`, the stronger browse-only lock once the ceremony has begun;
 * a handler checks both, in that order.
 */

/** Which operator-run service this modal's action depends on — each body says a different thing
 * closed, because a different agent is down for the window. */
export type PausedAgent = "swap" | "bridge" | "voucher";

const BODY_KEY: Record<PausedAgent, string> = {
  swap: "migration-locked-swap-body",
  bridge: "migration-locked-bridge-body",
  voucher: "migration-locked-voucher-body",
};

/** Replaces an external-service modal's body while the pause is on: says why, and offers the way out —
 * `open-update-modal` is the banner's own event, caught by the shell's host-level listener, so the
 * user lands on the migration modal they would otherwise have to hunt for. */
export function renderMigrationPausedDialog(opts: {
  open: boolean;
  label: string;
  agent: PausedAgent;
  onClose: () => void;
  /** Standalone (Weave) surfaces where the dialog IS the whole view: keep it undismissable, as the
   * form it replaces is — closing there leaves an empty panel with nothing to reopen. */
  preventClose?: boolean;
  /** The body's lines balanced in width, and Migrate Now centered close under them. */
  centered?: boolean;
}): TemplateResult {
  return html`
    <sl-dialog
      ?open=${opts.open}
      @sl-hide=${opts.onClose}
      @sl-request-close=${opts.preventClose ? (e: CustomEvent) => e.preventDefault() : undefined}
    >
      <div slot="label"><div>${opts.label}</div></div>
      <div
        class="migration-paused ${opts.centered ? "centered" : ""}"
        data-testid="unyt-migration-paused"
      >
        <sl-icon library="material" name="timer_pause"></sl-icon>
        <h2>${getCopy("migration-locked-title")}</h2>
        <p>${getCopy(BODY_KEY[opts.agent])}</p>
      </div>
      <div slot="footer">
        <div style="display: flex; justify-content: ${opts.centered ? "center" : "flex-end"};">
          <sl-button
            variant="primary"
            data-testid="unyt-migration-paused-migrate"
            @click=${(e: Event) =>
              e.target?.dispatchEvent(
                new CustomEvent("open-update-modal", { bubbles: true, composed: true })
              )}
          >
            ${getCopy("migrate-now")}
          </sl-button>
        </div>
      </div>
    </sl-dialog>
  `;
}

/** Call at the top of an EXTERNAL-SERVICE submit handler (the swap, the two bridge transfers, a
 * voucher claim), beside `migrationModeService.guardAction()`. Returns true (and says why) when the
 * action must not proceed. Do NOT add this to a local-chain flow — those keep working through a
 * migration. */
export function guardMigrationPaused(agent: PausedAgent): boolean {
  if (!isMigrationRequired()) return false;
  showToast({
    variant: "warning",
    icon: "exclamation-triangle",
    message: getCopy(BODY_KEY[agent]),
  });
  return true;
}

export { isMigrationRequired };
