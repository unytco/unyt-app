import "@shoelace-style/shoelace/dist/components/alert/alert.js";
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/input/input.js";
import "@shoelace-style/shoelace/dist/components/option/option.js";
import "@shoelace-style/shoelace/dist/components/select/select.js";
import type SlDialog from "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import { css, html, nothing } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { getCopy } from "../../copy/copy";
import { LiveLitElement } from "../../services/client/signal-store/store";
import { migrationModeService } from "../../services/migration-mode-service";
import { isClaimableAmount, type Voucher } from "../../services/voucher-service";
import { customStyles } from "../../styles/custom-css";
import { sharedStyles } from "../../styles/global-css";
import { formatNumberExact } from "../../utils/formatters";
import {
  handleSelectAwareRequestClose,
  selectStillOpen,
} from "../transactions/shared/dialog-close-request";
import {
  guardMigrationPaused,
  isMigrationRequired,
  renderMigrationPausedDialog,
} from "../transactions/shared/migration-paused";
import { wizardModalStyles } from "../transactions/shared/wizard-modal-css";
import { SERVICE_UNAVAILABLE, type GrantedClaim, type VoucherSession } from "./voucher-session";
import { shortVoucherId, voucherUnit } from "./vouchers-panel";

/** One string, because the select shows the picked option's text with its whitespace as is. */
const optionLabel = (voucher: Voucher) =>
  `${voucher.type} · ${formatNumberExact(voucher.remaining)} ${voucherUnit(voucher)} · ${shortVoucherId(voucher.id)}`;

/** A claim this opening made that the service granted, and whose payment request went out unless
 * the service answered it as already paid. */
interface ClaimDone {
  voucher: Voucher;
  amount: string;
}

/** What the modal says when a granted claim's payment request failed, offering Retry. */
const CLAIM_FAILED = "Claim failed.";

/**
 * Claims an amount from one listed voucher, laid out as Transfer Out is: the voucher, then the
 * amount, then Claim. It fires `close-dialog` when it closes, and reloads the list if it claimed.
 */
@customElement("redeem-voucher")
export class RedeemVoucher extends LiveLitElement {
  @property({ attribute: false }) session!: VoucherSession;
  @property({ type: Boolean }) isOpen = false;

  @state() private _voucherId: string | null = null;
  @state() private _amount = "0";
  @state() private _claiming = false;
  @state() private _error: string | null = null;
  /** The service did not answer the last claim: Claim waits until the alert goes or the claim
   * changes. */
  @state() private _offline = false;
  /** A granted claim whose payment request failed: Retry sends it again. */
  @state() private _unsent: GrantedClaim | null = null;
  @state() private _retrying = false;
  @state() private _done: ClaimDone | null = null;
  @state() private _isSelectOpen = false;

  @query("sl-dialog") private _dialog!: SlDialog;

  override willUpdate(changed: Map<string, unknown>) {
    super.willUpdate(changed);
    this._isSelectOpen = selectStillOpen(this.shadowRoot, this._isSelectOpen);
    if (changed.has("isOpen") && this.isOpen) {
      this._voucherId = null;
      this._amount = "0";
      this._error = null;
      this._offline = false;
      this._unsent = null;
      this._done = null;
    }
  }

  /** The claim changed, so a service that did not answer may be tried again. */
  private _clearOffline() {
    if (!this._offline) return;
    this._offline = false;
    this._error = null;
  }

  /** The selected voucher as the list now has it, or undefined once it has left the list. */
  private get _voucher(): Voucher | undefined {
    return this.session.state.get().vouchers.find(voucher => voucher.id === this._voucherId);
  }

  private _selectVoucher(e: Event) {
    e.stopPropagation();
    const index = Number((e.target as HTMLSelectElement).value);
    const voucher = this.session.state.get().vouchers[index];
    if (!voucher || voucher.id === this._voucherId) return;
    this._voucherId = voucher.id;
    this._amount = "0";
    this._clearOffline();
  }

  private _setAmount(amount: string) {
    this._amount = amount;
    this._clearOffline();
  }

  private _clearZero(e: Event) {
    if ((e.currentTarget as HTMLInputElement).value === "0") this._amount = "";
  }

  private async _claim() {
    if (migrationModeService.guardAction()) return;
    if (guardMigrationPaused("voucher")) return;
    const voucher = this._voucher;
    const amount = this._amount;
    if (!voucher || this._claiming || !isClaimableAmount(amount, voucher.remaining)) return;
    this._claiming = true;
    this._error = null;
    try {
      const outcome = await this.session.claim(voucher, amount);
      switch (outcome.kind) {
        case "requested":
          this._done = { voucher, amount };
          // Closed while the claim ran: the list it changed loads now.
          if (!this.isOpen) void this.session.reload();
          break;
        case "unverified":
          // The tab says why; nothing here can be claimed with this email.
          this._dialog?.hide();
          break;
        case "offline":
          this._error = SERVICE_UNAVAILABLE;
          this._offline = true;
          break;
        case "unsent":
          this._unsent = outcome.granted;
          this._error = CLAIM_FAILED;
          break;
        case "failed":
          this._error = outcome.message;
          break;
      }
    } finally {
      this._claiming = false;
    }
  }

  /** Sends the failed payment request of the granted claim again. Never claims. */
  private async _retry() {
    if (migrationModeService.guardAction()) return;
    if (guardMigrationPaused("voucher")) return;
    const granted = this._unsent;
    if (!granted || this._retrying) return;
    this._retrying = true;
    this._error = null;
    try {
      if (await this.session.requestPayment(granted)) {
        this._unsent = null;
        this._done = { voucher: granted.voucher, amount: granted.amount };
      } else {
        this._error = CLAIM_FAILED;
      }
    } finally {
      this._retrying = false;
    }
  }

  private _closed(e: Event) {
    if (e.target !== e.currentTarget || !this.isOpen) return;
    // A granted claim changed the list. One whose request failed is sent by that load too.
    if (this._done || this._unsent) void this.session.reload();
    this.dispatchEvent(new CustomEvent("close-dialog"));
  }

  private _renderForm(vouchers: Voucher[]) {
    const voucher = this._voucher;
    const selected = voucher ? vouchers.indexOf(voucher) : -1;
    const unit = voucher ? voucherUnit(voucher) : "";
    const locked = this._claiming || this._retrying || this._unsent !== null;
    return html`
      <div class="form-content wizard-layout">
        <div class="wizard-section section-active">
          <div class="form-group">
            <label for="voucher-select">Voucher</label>
            <sl-select
              id="voucher-select"
              placeholder="Select a voucher"
              .value=${selected >= 0 ? String(selected) : ""}
              ?disabled=${locked}
              @sl-change=${this._selectVoucher}
              @sl-show=${(e: Event) => {
                e.stopPropagation();
                this._isSelectOpen = true;
              }}
              @sl-hide=${(e: Event) => {
                e.stopPropagation();
                this._isSelectOpen = false;
              }}
            >
              ${vouchers.map(
                (option, index) => html`
                  <sl-option value=${String(index)}>${optionLabel(option)}</sl-option>
                `
              )}
            </sl-select>
          </div>
        </div>

        <div class="wizard-section ${voucher ? "section-active" : "section-inactive"}">
          <div class="form-group">
            <label for="amount-input" class=${voucher ? "" : "field-disabled"}
              >${getCopy("amount")}</label
            >
            <div class="amount-input-group ${voucher ? "" : "field-disabled"}">
              <sl-input
                id="amount-input"
                type="number"
                step="any"
                min="0"
                placeholder="0"
                .value=${this._amount}
                ?disabled=${!voucher || locked}
                @sl-focus=${this._clearZero}
                @click=${this._clearZero}
                @sl-input=${(e: Event) => this._setAmount((e.target as HTMLInputElement).value)}
              >
                <span slot="suffix" class="unit">${unit}</span>
              </sl-input>
              <sl-button
                variant="default"
                size="small"
                class="max-button"
                ?disabled=${!voucher || locked}
                @click=${() => {
                  if (voucher) this._setAmount(voucher.remaining);
                }}
                >${getCopy("max")}</sl-button
              >
            </div>
            ${voucher
              ? html`<small class="form-text"
                  >${getCopy("balance")}: ${formatNumberExact(voucher.remaining)} ${unit}</small
                >`
              : nothing}
          </div>
        </div>
      </div>
    `;
  }

  private _renderDone(done: ClaimDone) {
    return html`
      <div class="modal-notice claim-done">
        <sl-icon library="material" name="check_circle"></sl-icon>
        <h2>Claim submitted</h2>
        <p>
          ${formatNumberExact(done.amount)} ${voucherUnit(done.voucher)} from ${done.voucher.id}
        </p>
      </div>
    `;
  }

  override render() {
    if (isMigrationRequired()) {
      return renderMigrationPausedDialog({
        open: this.isOpen,
        label: getCopy("redeem-voucher"),
        agent: "voucher",
        centered: true,
        onClose: () => this.dispatchEvent(new CustomEvent("close-dialog")),
      });
    }
    const { vouchers } = this.session.state.get();
    const voucher = this._voucher;
    const claimable = !!voucher && isClaimableAmount(this._amount, voucher.remaining);
    return html`
      <sl-dialog
        ?open=${this.isOpen}
        style="--width: 600px;"
        @sl-request-close=${(e: CustomEvent) =>
          handleSelectAwareRequestClose(e, {
            shadowRoot: this.shadowRoot,
            isSelectOpen: this._isSelectOpen,
          })}
        @sl-hide=${this._closed}
      >
        <div slot="label">
          <div>${getCopy("redeem-voucher")}</div>
          ${this._done
            ? nothing
            : html`<div class="modal-description">Claim an amount from one of your vouchers.</div>`}
        </div>
        ${this._error
          ? html`
              <sl-alert
                variant="error"
                open
                closable
                @sl-after-hide=${() => {
                  this._error = null;
                  this._offline = false;
                }}
              >
                <sl-icon slot="icon" library="material" name="warning"></sl-icon>
                ${this._error}
              </sl-alert>
            `
          : ""}
        ${this._done ? this._renderDone(this._done) : this._renderForm(vouchers)}
        <div slot="footer" class="modal-footer">
          ${this._done
            ? html`<sl-button variant="primary" @click=${() => this._dialog.hide()}
                >${getCopy("close")}</sl-button
              >`
            : this._unsent
              ? html`<sl-button
                  variant="primary"
                  ?loading=${this._retrying}
                  ?disabled=${this._retrying}
                  @click=${this._retry}
                  >${getCopy("retry")}</sl-button
                >`
              : html`<sl-button
                  variant="primary"
                  ?loading=${this._claiming}
                  ?disabled=${this._claiming || this._offline || !claimable}
                  @click=${this._claim}
                >
                  <sl-icon slot="prefix" library="material" name="check"></sl-icon>
                  ${getCopy("claim")}
                </sl-button>`}
        </div>
      </sl-dialog>
    `;
  }

  static override styles = [
    sharedStyles,
    customStyles,
    wizardModalStyles,
    css`
      /* Settings, beside which it opens, sets a light text color. */
      :host {
        color: var(--sl-color-neutral-900);
      }

      .unit {
        color: var(--sl-color-neutral-600);
        font-size: var(--sl-font-size-small);
      }

      .claim-done h2 {
        margin: 0;
      }

      /* The theme's lighter greens fall under 3:1 on this panel. */
      .claim-done sl-icon {
        color: var(--sl-color-success-900);
      }
    `,
  ];
}
