import { LitElement, css, html, nothing } from "lit";
import { customElement, property, query } from "lit/decorators.js";
import { fillCopy, getCopy } from "../../copy/copy";
import { getLocale } from "../../copy/locale-store";
import { accountCardStyles } from "../../styles/account-card.styles";
import type { AccountCheckState } from "../../types/runtime";
import { isAndroid } from "../../utils/platform";
import "../agent-key-backup-modal";
import type { AgentKeyBackupModal } from "../agent-key-backup-modal";

type Action = "check-again" | "quit" | "export-key";

interface Screen {
  title: () => string;
  line: (secs: number | null) => string;
  actions: [Action, () => string][];
}

const inSeconds = (secs: number) => new Intl.RelativeTimeFormat(getLocale()).format(secs, "second");

const SCREENS: Record<Exclude<AccountCheckState, "checking">, Screen> = {
  behind: {
    title: () => getCopy("old-copy-title"),
    line: () => getCopy("old-copy-line"),
    actions: [
      ["quit", () => getCopy("quit-unyt")],
      ["export-key", () => getCopy("export-agent-key-ellipsis")],
    ],
  },
  conflict: {
    title: () => getCopy("account-conflict-title"),
    line: () => getCopy("account-conflict-line"),
    actions: [
      ["quit", () => getCopy("quit-unyt")],
      ["check-again", () => getCopy("check-again")],
    ],
  },
  behind_after_restore: {
    title: () => getCopy("still-downloading-history"),
    line: () => getCopy("quit-unyt-on-your-old-device"),
    actions: [
      ["check-again", () => getCopy("check-again")],
      ["quit", () => getCopy("quit-unyt")],
    ],
  },
  unreachable: {
    title: () => getCopy("cannot-reach-network"),
    line: secs => (secs === null ? "" : fillCopy("trying-again-when", { when: inSeconds(secs) })),
    actions: [
      ["check-again", () => getCopy("try-again-now")],
      ["quit", () => getCopy("quit-unyt")],
    ],
  },
};

@customElement("account-check-view")
export class AccountCheckView extends LitElement {
  @property() state: AccountCheckState = "checking";
  @property({ type: Number }) secs: number | null = null;
  @property() error = "";
  @property({ type: Boolean }) busy = false;

  @query("agent-key-backup-modal") private _exportDialog?: AgentKeyBackupModal;

  override updated(changed: Map<string, unknown>) {
    if (changed.has("state") || (changed.has("error") && this.error)) {
      this.renderRoot.querySelector<HTMLButtonElement>("button.primary")?.focus();
    }
  }

  override render() {
    if (this.state === "checking") {
      return html`
        <section class="card" aria-labelledby="check-title">
          <h2 id="check-title">${getCopy("checking-your-account")}</h2>
          <p class="box row status" role="status">
            <span class="spinner" aria-hidden="true"></span>${getCopy("looking-for-newer-copy")}
          </p>
        </section>
      `;
    }
    const screen = SCREENS[this.state];
    const line = screen.line(this.secs);
    // Android apps offer no Quit: Back or Home sends the app to the background.
    const actions = screen.actions.filter(([action]) => action !== "quit" || !isAndroid());
    return html`
      <section class="card" aria-labelledby="check-title">
        <h2 id="check-title">${screen.title()}</h2>
        ${line ? html`<p class="note">${line}</p>` : nothing}
        ${this.error ? html`<p class="note error" role="alert">${this.error}</p>` : nothing}
        <div class="actions">
          ${actions.map(
            ([action, label], i) =>
              html`<button
                class=${i === 0 ? "primary" : "secondary"}
                ?disabled=${this.busy}
                @click=${(e: Event) => this._act(action, e.currentTarget as HTMLButtonElement)}
              >
                ${label()}
              </button>`
          )}
        </div>
      </section>
      ${this.state === "behind" ? html`<agent-key-backup-modal></agent-key-backup-modal>` : nothing}
    `;
  }

  private _act(action: Action, button: HTMLButtonElement) {
    if (action === "export-key") {
      this._exportDialog?.open(button);
      return;
    }
    this.dispatchEvent(new CustomEvent(`account-${action}`, { bubbles: true, composed: true }));
  }

  static override styles = [
    accountCardStyles,
    css`
      .status {
        padding: 14px 16px;
      }
    `,
  ];
}
