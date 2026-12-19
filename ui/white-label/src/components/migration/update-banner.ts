import "@shoelace-style/shoelace/dist/components/alert/alert.js";
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { sharedStyles } from "../../styles/global-css";
import { customStyles } from "../../styles/custom-css";
import {
  isAllowedReleaseUrl,
  versionFromReleaseUrl,
} from "../../services/migration-update-service";
import { loadCloseSummaryText } from "../../services/migration-close-service";
import { CopyController } from "../../utils/copy-controller";
import { ResponsiveController } from "../../utils/responsive-controller";
import { openExternal } from "../../utils/open-external";
import { getCopy } from "../../copy/copy";

/**
 * Undismissable banner pinned to the top slot, above the navigation bar, on
 * every screen (W1). Two variants:
 *
 * - `update`: a migration is pending on every network; the only affordance is
 *   Migrate (emits `open-update-modal` → the update modal, whose "Start migration"
 *   opens the wizard). No dismiss: migration is mandatory. A warning banner stacks
 *   below it: Pay/Request/Trade stay enabled, so it is the only warning against using them.
 * - `migrated`: permanent W6b state after the last chain closed; the install is
 *   browse-only forever, so no warning banner; offers Download and Copy summary.
 */
@customElement("migration-update-banner")
export class MigrationUpdateBanner extends LitElement {
  @property({ type: Number }) count = 0;
  @property({ type: String }) appName = "Unyt";
  @property({ type: String }) variant: "update" | "migrated" = "update";
  @property({ type: String }) releaseUrl: string | undefined = undefined;

  private _copy = new CopyController(this);
  private _responsive = new ResponsiveController(this);
  @state() private _opened = new Set<string>();

  /** A one-line banner has room for its first action only; More shows the rest. */
  private _oneLine(banner: string): boolean {
    return this._responsive.isMobileNarrow && !this._opened.has(banner);
  }

  private _renderMore(banner: string) {
    if (!this._responsive.isMobileNarrow) return nothing;
    const opened = this._opened.has(banner);
    return html`<button
      class="more"
      data-testid="unyt-banner-more"
      aria-expanded=${opened ? "true" : "false"}
      @click=${() => {
        const next = new Set(this._opened);
        if (opened) next.delete(banner);
        else next.add(banner);
        this._opened = next;
      }}
    >
      ${opened ? getCopy("less") : getCopy("more")}
    </button>`;
  }

  /** Open the update / migration modal — the detail + action surface — from the banner. The modal
   * reads the ALREADY-CACHED detection state (no re-check) and its "Start migration" hands off to the
   * wizard. The banner stays undismissable, so this only ADDS a detail view; it is not an exit. */
  private _openModal() {
    this.dispatchEvent(new CustomEvent("open-update-modal", { bubbles: true, composed: true }));
  }

  private _download() {
    // release_url is router-sourced; only open it if it passes the https +
    // host-allowlist check, so a compromised/misconfigured router can't drive
    // shell.open() to an arbitrary target.
    if (isAllowedReleaseUrl(this.releaseUrl)) void openExternal(this.releaseUrl);
  }

  private async _copySummary() {
    const text = loadCloseSummaryText();
    if (text) await this._copy.copy(text, { context: "migration summary" });
  }

  private get _downloadLabel(): string {
    const version = versionFromReleaseUrl(this.releaseUrl);
    return version ? `${getCopy("download")} v${version}` : getCopy("download");
  }

  override render() {
    if (this.variant === "migrated") {
      return html`
        <sl-alert variant="success" open class="banner compact" data-testid="unyt-migrated-banner">
          <sl-icon slot="icon" library="unyt" name="unyt-logo" class="app-icon"></sl-icon>
          <div class="row ${this._oneLine("migrated") ? "one-line" : ""}">
            <span class="message">
              <strong>${this.appName}</strong> ${getCopy("update-banner-migrated")}
            </span>
            ${this._renderMore("migrated")}
            <span class="actions">
              <sl-button
                size="small"
                variant="primary"
                data-testid="unyt-migrated-download"
                ?disabled=${!isAllowedReleaseUrl(this.releaseUrl)}
                @click=${this._download}
                >${this._downloadLabel}</sl-button
              >
              ${loadCloseSummaryText() && !this._oneLine("migrated")
                ? html`<sl-button
                    size="small"
                    variant="text"
                    data-testid="unyt-migrated-copy-summary"
                    @click=${this._copySummary}
                    >${this._copy.copied ? getCopy("copied") : getCopy("copy-summary")}</sl-button
                  >`
                : ""}
            </span>
          </div>
        </sl-alert>
      `;
    }

    return html`
      <sl-alert variant="primary" open class="banner compact" data-testid="unyt-update-banner">
        <sl-icon slot="icon" library="unyt" name="unyt-logo" class="app-icon"></sl-icon>
        <div class="row ${this._oneLine("update") ? "one-line" : ""}">
          <span class="message">
            ${getCopy("update-banner-prefix")} <strong>${this.appName}</strong>
            ${this.count === 1
              ? html`${getCopy("update-banner-available")} ${getCopy("update-banner-one")}`
              : html`${getCopy("update-banner-available")} ${this.count}
                ${getCopy("update-banner-many")}`}
          </span>
          ${this._renderMore("update")}
          <span class="actions">
            <sl-button
              size="small"
              variant="primary"
              data-testid="unyt-update-migrate"
              @click=${this._openModal}
              >${getCopy("migrate")}</sl-button
            >
          </span>
        </div>
      </sl-alert>
      <sl-alert
        variant="warning"
        open
        class="banner compact warning"
        data-testid="unyt-update-banner-warning"
      >
        <sl-icon slot="icon" library="material" name="warning"></sl-icon>
        <div class="row ${this._oneLine("warning") ? "one-line" : ""}">
          <span class="message">${getCopy("update-banner-warning")}</span>
          ${this._renderMore("warning")}
        </div>
      </sl-alert>
    `;
  }

  static override styles = [
    sharedStyles,
    customStyles,
    css`
      :host {
        display: block;
      }
      /* Pinned top slot: a full-bleed bar above the navigation, app chrome, not a floating toast.
         The icon column is one shared measure, so both banners' text starts at the same x. */
      .banner {
        --banner-icon-inset: 0.9rem;
        --banner-icon-size: 2.25rem;
        display: block;
        margin: 0;
      }
      .banner::part(base) {
        border-radius: 0;
        border-left: none;
        border-right: none;
        border-top: none;
      }
      /* sl-alert's default --sl-spacing-large message padding makes too tall a bar, so every
         banner in the stack is tightened to the same slim strip. */
      .banner.compact::part(message) {
        padding-top: 0.55rem;
        padding-bottom: 0.55rem;
      }
      .banner.compact::part(icon) {
        box-sizing: border-box;
        width: calc(var(--banner-icon-inset) + var(--banner-icon-size));
        padding-inline-start: var(--banner-icon-inset);
        align-items: center;
        justify-content: center;
      }
      /* The bar's height comes from the small action buttons plus the message padding above, both
         taller than this glyph, so sizing the logomark up fills the strip without growing it. */
      .app-icon {
        font-size: var(--banner-icon-size);
      }
      .row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 1rem;
        flex-wrap: wrap;
        line-height: 1.3;
      }
      /* .banner strips the sl-alert variant's top rule, so the amber fill is what makes this read
         as a warning. The rule is restored here, where it also divides the two banners. */
      .banner.warning::part(base) {
        background-color: var(--sl-color-warning-100);
        border-top: 3px solid var(--sl-color-warning-600);
      }
      .actions {
        display: inline-flex;
        gap: 0.25rem;
      }
      .row.one-line {
        flex-wrap: nowrap;
        gap: 0.5rem;
      }
      .one-line .message {
        flex: 1 1 auto;
        min-width: 0;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .more {
        flex-shrink: 0;
        min-height: 44px;
        margin-block: -0.55rem;
        padding: 0 0.25rem;
        border: none;
        background: none;
        color: inherit;
        font: inherit;
        font-weight: 600;
        text-decoration: underline;
        cursor: pointer;
      }
    `,
  ];
}
