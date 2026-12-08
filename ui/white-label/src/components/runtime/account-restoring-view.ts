import { LitElement, css, html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { fillCopy, getCopy } from "../../copy/copy";
import { accountCardStyles } from "../../styles/account-card.styles";
import { migrationCardStyles } from "../../styles/migration-card.styles";
import { cancelIcon, checkCircleIcon } from "./restore-icons";

export const RESTORE_STEPS = ["backup", "joining", "downloading", "checking"] as const;
export type RestoreStep = (typeof RESTORE_STEPS)[number];

const STEP_LABELS: Record<RestoreStep, () => string> = {
  backup: () => getCopy("restore-step-backup"),
  joining: () => getCopy("restore-step-joining"),
  downloading: () => getCopy("restore-step-downloading"),
  checking: () => getCopy("restore-step-checking"),
};

type Mark = "done" | "pending" | "active" | "failed";

@customElement("account-restoring-view")
export class AccountRestoringView extends LitElement {
  @property() step: RestoreStep = "backup";
  @property({ type: Boolean }) failed = false;
  @property() reason = "";
  @property({ type: Boolean }) canRetry = true;
  /** restoring-02: is the account new here, or a member whose history has not come back? */
  @property({ type: Boolean }) asking = false;
  @property() network = "";
  @property() notice = "";
  @property() error = "";
  @property({ type: Boolean }) busy = false;

  override updated(changed: Map<string, unknown>) {
    const asks = (name: "failed" | "asking" | "error") => changed.has(name) && this[name];
    if (asks("failed") || asks("asking") || asks("error")) {
      this.renderRoot.querySelector<HTMLButtonElement>("button.primary")?.focus();
    }
  }

  private _emit(name: string) {
    this.dispatchEvent(new CustomEvent(name, { bubbles: true, composed: true }));
  }

  override render() {
    const current = RESTORE_STEPS.indexOf(this.step);
    const mark = (i: number): Mark =>
      i < current ? "done" : i > current ? "pending" : this.failed ? "failed" : "active";
    return html`
      <section class="card" aria-labelledby="restore-title">
        <h2 id="restore-title">
          ${getCopy(this.failed ? "restore-failed" : "restoring-your-account")}
        </h2>
        <ol class="box steps">
          ${RESTORE_STEPS.map(
            (step, i) =>
              html`<li
                class="row ${mark(i)}"
                aria-current=${mark(i) === "active" ? "step" : nothing}
              >
                ${this._marker(mark(i))}<span>${STEP_LABELS[step]()}</span>
              </li>`
          )}
        </ol>
        ${this.failed
          ? this._renderFailed()
          : this.asking
            ? this._renderQuestion()
            : this.notice
              ? html`<p class="note" role="status">${this.notice}</p>`
              : nothing}
      </section>
    `;
  }

  private _renderFailed() {
    return html`
      ${this.reason ? html`<p class="note" role="alert">${this.reason}</p>` : nothing}
      ${this._renderError()}
      <div class="actions">
        ${this.canRetry ? this._button("primary", "restore-retry", getCopy("try-again")) : nothing}
        ${this._button(
          this.canRetry ? "secondary" : "primary",
          "restore-start-over",
          getCopy("cancel-and-start-over")
        )}
      </div>
    `;
  }

  private _renderQuestion() {
    const name = { name: this.network };
    return html`
      <div class="migration-card" role="group" aria-labelledby="fork-question">
        <div class="card-heading" id="fork-question">
          ${fillCopy("restore-fork-question", name)}
        </div>
        <div class="found-line">${fillCopy("restore-no-history", name)}</div>
        ${this._renderError()}
        <div class="actions row">
          ${this._button("secondary", "restore-join-fresh", getCopy("migration-join-fresh"))}
          ${this._button("primary", "restore-keep-checking", getCopy("restore-check-again"))}
        </div>
        <p class="note explainer">${getCopy("restore-fork-explainer")}</p>
      </div>
    `;
  }

  private _renderError() {
    return this.error ? html`<p class="note error" role="alert">${this.error}</p>` : nothing;
  }

  private _button(kind: "primary" | "secondary", event: string, label: string) {
    return html`<button class=${kind} ?disabled=${this.busy} @click=${() => this._emit(event)}>
      ${label}
    </button>`;
  }

  private _marker(mark: Mark) {
    switch (mark) {
      case "done":
        return checkCircleIcon;
      case "failed":
        return cancelIcon;
      case "active":
        return html`<span class="spinner" aria-hidden="true"></span>`;
      default:
        return html`<span class="pending-mark" aria-hidden="true"></span>`;
    }
  }

  static override styles = [
    accountCardStyles,
    migrationCardStyles,
    css`
      .steps {
        display: flex;
        flex-direction: column;
        gap: 14px;
        padding: 16px;
        list-style: none;
      }

      li.active {
        font-weight: 600;
      }

      li.pending {
        color: #a9a9a9;
      }

      li.failed {
        color: #fecaca;
      }

      li.done .icon {
        color: #4caf50;
      }

      li.failed .icon {
        color: #ff4d4d;
      }

      .migration-card {
        margin: 0;
      }

      .migration-card .error {
        margin-bottom: 12px;
      }

      .actions.row {
        flex-direction: row;
        flex-wrap: wrap;
        margin-top: 8px;
      }

      .actions.row button {
        flex: 1 1 140px;
      }

      .explainer {
        margin-top: 8px;
      }
    `,
  ];
}
