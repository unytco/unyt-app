import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/input/input.js";
import "@shoelace-style/shoelace/dist/components/spinner/spinner.js";
import { css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { getCopy } from "../../copy/copy";
import { connectionService } from "../../services";
import { LiveLitElement } from "../../services/client/signal-store/store";
import { normalizeEmail, voucherPageUrl, type Voucher } from "../../services/voucher-service";
import { customStyles } from "../../styles/custom-css";
import { sharedStyles } from "../../styles/global-css";
import type { UnitDetail } from "../../types/lane";
import { formatNumberExact, unitSymbol } from "../../utils/formatters";
import { openExternal } from "../../utils/open-external";
import { settingsTabStyles } from "../settings-tab-css";
import { transactionStyles } from "../transactions/shared/transaction-table-css";
import { SERVICE_UNAVAILABLE, type VoucherSession } from "./voucher-session";

/** The voucher's unit as the network names it. */
export function voucherUnit(voucher: Voucher): string {
  const result = connectionService.unytStore?.globalUnits.get();
  const units = result?.status === "completed" ? (result.value as UnitDetail[]) : [];
  return unitSymbol(units, voucher.unit_index);
}

export function shortVoucherId(id: string): string {
  return `${id.slice(0, 3)}..${id.slice(-4)}`;
}

/**
 * The Vouchers tab of Settings: the balance of each voucher, and Redeem Voucher, which fires
 * `redeem-voucher` for Settings to open the modal.
 */
@customElement("vouchers-panel")
export class VouchersPanel extends LiveLitElement {
  @property({ attribute: false }) session!: VoucherSession;

  /** What the user typed in the email prompt, or null to show the email the prompt holds. */
  @state() private _emailInput: string | null = null;

  private _submitEmail(input: string, e?: Event) {
    e?.preventDefault();
    if (!normalizeEmail(input)) return;
    this._emailInput = null;
    void this.session.submitEmail(input);
  }

  private _renderError(message: string) {
    return html`<div class="inline-danger" role="alert">
      <sl-icon library="material" name="warning"></sl-icon><span>${message}</span>
    </div>`;
  }

  /** One state's content in the tab's box. */
  private _boxed(content: unknown) {
    return html`<div class="tab-content"><div>${content}</div></div>`;
  }

  private _renderEmail(email: string, unverified: boolean) {
    const input = this._emailInput ?? email;
    return html`
      <form class="email-form" @submit=${(e: Event) => this._submitEmail(input, e)}>
        <p class="intro">Enter the email address where you received your vouchers.</p>
        <sl-input
          type="email"
          autocomplete="email"
          label=${getCopy("email-address")}
          .value=${input}
          @sl-input=${(e: Event) => {
            this._emailInput = (e.target as HTMLInputElement).value;
          }}
        >
          ${unverified
            ? html`<div slot="help-text" class="email-error" role="alert">
                The email you entered does not match the email where your vouchers were sent. Please
                contact customer support and we'll get it sorted out.
              </div>`
            : nothing}
        </sl-input>
        <sl-button
          variant="primary"
          size="small"
          ?disabled=${!normalizeEmail(input)}
          @click=${() => this._submitEmail(input)}
          >${getCopy("save")}</sl-button
        >
      </form>
    `;
  }

  private _renderList(vouchers: Voucher[], error: string | undefined) {
    const failed = error ? this._renderError(error) : nothing;
    if (vouchers.length === 0) {
      return this._boxed(
        html`<p class="empty">You have no vouchers to redeem.</p>
          ${failed}`
      );
    }
    return html`
      <div class="tab-content table-box">
        <table class="transactions-table">
          <thead>
            <tr>
              <th>${getCopy("type")}</th>
              <th>${getCopy("balance")}</th>
              <th>Voucher</th>
            </tr>
          </thead>
          <tbody>
            ${vouchers.map(
              voucher => html`
                <tr>
                  <td>${voucher.type}</td>
                  <td>${formatNumberExact(voucher.remaining)} ${voucherUnit(voucher)}</td>
                  <td class="voucher-id">
                    <a
                      href=${voucherPageUrl(voucher.id)}
                      title=${voucher.id}
                      @click=${(e: Event) => {
                        e.preventDefault();
                        void openExternal(voucherPageUrl(voucher.id));
                      }}
                      >${shortVoucherId(voucher.id)}</a
                    >
                  </td>
                </tr>
              `
            )}
          </tbody>
        </table>
      </div>
      <div class="list-actions">
        <sl-button
          class="redeem-button"
          variant="primary"
          size="small"
          @click=${() => this.dispatchEvent(new CustomEvent("redeem-voucher"))}
          >${getCopy("redeem-voucher")}</sl-button
        >
        ${failed}
      </div>
    `;
  }

  override render() {
    const { view, vouchers } = this.session.state.get();
    switch (view.kind) {
      case "loading":
        return this._boxed(
          html`<div class="loading-container">
            <sl-spinner></sl-spinner>
            <span>${getCopy("loading")}</span>
          </div>`
        );
      case "email":
        return this._boxed(this._renderEmail(view.email, view.unverified));
      case "offline":
        return this._boxed(
          html`<div class="modal-notice offline">
            <sl-icon library="material" name="cloud_off"></sl-icon>
            <p>No voucher service online yet</p>
            <sl-button size="small" class="check-again" @click=${() => this.session.reload()}
              >${getCopy("check-again")}</sl-button
            >
          </div>`
        );
      case "error":
        return this._boxed(html`
          ${this._renderError(view.message)}
          <sl-button size="small" class="retry-button" @click=${() => this.session.reload()}
            >${getCopy("retry")}</sl-button
          >
        `);
      case "list":
        return this._renderList(vouchers, view.error);
    }
  }

  static override styles = [
    sharedStyles,
    transactionStyles,
    customStyles,
    settingsTabStyles,
    css`
      /* Fills the tab, so a long voucher table scrolls inside it and Redeem Voucher stays at the
         bottom of Settings. */
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        overflow-y: auto;
        scrollbar-gutter: auto;
      }

      /* The box's top and bottom space sits on the table, so the header row sticks to the box's
         top edge as the table scrolls. */
      .table-box {
        flex: 0 1 auto;
        min-height: 0;
        overflow-y: auto;
        padding-top: 0;
        padding-bottom: 0;
      }

      /* Visible, so the header row can stick. Its corners round on their own then. */
      .table-box table {
        overflow: visible;
        margin: 12px 0;
      }

      .table-box th:first-child {
        border-top-left-radius: 8px;
      }

      .table-box th:last-child {
        border-top-right-radius: 8px;
      }

      .list-actions {
        margin-top: auto;
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 12px 0 20px;
      }

      .redeem-button::part(base) {
        width: 100%;
      }

      .loading-container {
        flex-direction: column;
        gap: 0.75rem;
        min-height: 160px;
      }

      .email-form {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
      }

      .intro {
        margin: 0;
      }

      /* Expected while the service is not yet running, so no warning colors. */
      .offline sl-icon {
        color: var(--sl-color-neutral-600);
        margin-bottom: 0;
      }

      .offline p {
        margin: 0.5rem 0 1rem;
      }

      .retry-button {
        margin-top: 0.5rem;
      }

      /* The shared danger red falls under 4.5:1 on the tab's gray panel. */
      .inline-danger,
      .email-error {
        color: var(--sl-color-danger-700);
      }

      .voucher-id {
        font-family: var(--sl-font-mono);
        white-space: nowrap;
      }

      .voucher-id a {
        color: var(--sl-color-primary-600);
      }

      .empty {
        text-align: center;
        padding: 2rem 1rem;
        margin: 0;
        color: var(--sl-color-neutral-600);
      }
    `,
  ];
}
