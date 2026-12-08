import { css, html, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { getCopy } from "../../copy/copy";
import { connectionService } from "../../services";
import { LiveLitElement, UnytStore } from "../../services/client/signal-store/store";
import { globalDefinitionService } from "../../services/components/global-definition-service";
import { invalidateCheckNetworkSyncCache } from "../../utils/network_status";
import { customStyles } from "../../styles/custom-css";
import { sharedStyles } from "../../styles/global-css";
import { prototypeSubtabSectionStyles } from "../../styles/prototype-subtab-section-styles";
import type { GlobalDefinition, TransactionFeeCompute } from "../../types/global";
import type { AddressBook, UnitDetail } from "../../types/lane";
import { describeUnitFees, NO_UNIT_FEES } from "../../utils/fees";
import { truncateHash } from "../../utils/formatters";
import "../identicon/identicon-component";
import "../admin/edit-units";
import "./global-init-wizard";
import "./service-unit-card";

@customElement("global-display")
export class GlobalDisplay extends LiveLitElement {
  @state() private globalDefinition: GlobalDefinition | null = null;
  @state() private error: string = "";
  @state() private showEditModal: boolean = false;
  @state() private showEditUnitsModal: boolean = false;
  /** Snapshot when opening edit-units (global mode) to avoid redundant zome calls. */
  private _globalUnitsBaseline: UnitDetail[] | null = null;

  // Helper getter to access unytStore from connectionService
  get unytStore(): UnytStore {
    return connectionService.unytStore!;
  }

  private get isProgenitor(): boolean {
    return connectionService.unytStore?.boot?.get()?.isProgenitor === true;
  }

  override async connectedCallback() {
    super.connectedCallback();
    try {
      await this.fetchGlobalDefinition();
    } catch (err) {
      console.error("Failed to fetch global definition on init:", err);
    }
  }

  private async fetchGlobalDefinition() {
    try {
      // The newest, not the one in force: this is the edit wizard's base, and
      // whether it is null is what routes a save between creating the network's
      // first definition and replacing the one it has.
      const result = await globalDefinitionService.getLatestGlobalDefinition();
      this.globalDefinition = result as GlobalDefinition;
      this.error = "";
    } catch (e: any) {
      console.error("Error fetching global definition:", e);
      this.error = "No global definition set";
      this.globalDefinition = null;
    }
  }

  private renderUnitFees(fee: TransactionFeeCompute | undefined): TemplateResult {
    const unitsResult = connectionService.unytStore?.globalUnits.get();
    const units = unitsResult?.status === "completed" ? unitsResult.value : undefined;
    const lines = describeUnitFees(fee?.unit_fees, units);
    return html`
      <div class="info-item">
        <strong>Transaction Fees:</strong>
        <span>${lines.length ? lines.join("; ") : NO_UNIT_FEES}</span>
      </div>
    `;
  }

  private renderDate(timestamp: number) {
    return html`<date-display .timestamp=${timestamp}></date-display>`;
  }

  private renderAddressBook(addressBook: AddressBook) {
    return html`
      <div class="agreement-id-cell">
        <identicon-component
          pubkey=${addressBook.pub_key}
          size="25"
          avatarType="discs"
          shape="circle"
        ></identicon-component>
        <span class="agreement-id-hash">${truncateHash(addressBook.pub_key)}</span>
      </div>
    `;
  }

  /** Identicon + truncated hash for agreement pubkey table cells (square identicons; agents use circles in renderAddressBook). */
  private renderAgreementId(pubkey: string | null | undefined): TemplateResult {
    if (!pubkey) return html`<span class="tool-muted">(None)</span>`;
    return html`
      <div class="agreement-id-cell">
        <identicon-component
          pubkey=${pubkey}
          size="25"
          avatarType="discs"
          shape="square"
        ></identicon-component>
        <span class="agreement-id-hash">${truncateHash(pubkey)}</span>
      </div>
    `;
  }

  private renderOpsAccounts(ops: AddressBook[]): TemplateResult {
    if (ops.length === 0) {
      return html`
        <div class="tool-subsection tool-agent-inline">
          <span class="tool-agent-inline-label"
            >Ops Accounts<span class="tool-agent-inline-sep">:</span></span
          >
          <span class="tool-agent-inline-value"><span class="tool-muted">—</span></span>
        </div>
      `;
    }
    if (ops.length === 1) {
      return html`
        <div class="tool-subsection tool-agent-inline">
          <span class="tool-agent-inline-label"
            >Ops Accounts<span class="tool-agent-inline-sep">:</span></span
          >
          <span class="tool-agent-inline-value">${this.renderAddressBook(ops[0]!)}</span>
        </div>
      `;
    }
    return html`
      <div class="tool-subsection">
        <div class="tool-agent-inline tool-ops-multiple-label">
          <span class="tool-agent-inline-label"
            >Ops Accounts<span class="tool-agent-inline-sep">:</span></span
          >
          <span class="tool-agent-inline-value tool-agent-inline-value--empty"></span>
        </div>
        <div class="tool-stack">${ops.map(account => this.renderAddressBook(account))}</div>
      </div>
    `;
  }

  private openEditModal() {
    this.showEditModal = true;
  }

  private closeEditModal() {
    this.showEditModal = false;
  }

  private openEditUnitsModal() {
    const r = this.unytStore.globalUnits.get();
    if (r.status === "completed") {
      this._globalUnitsBaseline = r.value.map(u => structuredClone(u));
    } else {
      this._globalUnitsBaseline = null;
    }
    this.showEditUnitsModal = true;
  }

  private closeEditUnitsModal() {
    this.showEditUnitsModal = false;
    this._globalUnitsBaseline = null;
  }

  private async handleSaveGlobalUnits(e: CustomEvent<{ units: UnitDetail[] }>) {
    const updated = e.detail.units;
    const baseline = this._globalUnitsBaseline;
    try {
      for (const unit of updated) {
        const b = baseline?.find(x => x.index === unit.index);
        const changed =
          !b ||
          b.unit_symbol !== unit.unit_symbol ||
          b.unit_name !== unit.unit_name ||
          b.unit_description !== unit.unit_description ||
          JSON.stringify(b.unit_type) !== JSON.stringify(unit.unit_type) ||
          b.unit_color !== unit.unit_color;
        if (!changed) continue;

        const payload: Record<string, unknown> = {
          index: unit.index,
          unit_type: unit.unit_type,
          unit_symbol: unit.unit_symbol,
          unit_name: unit.unit_name,
          unit_description: unit.unit_description,
        };
        if (unit.unit_color) {
          payload["unit_color"] = unit.unit_color;
        }

        await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "update_unit_def",
          payload,
        });
      }

      await this.unytStore.globalUnits.refresh();
      invalidateCheckNetworkSyncCache();
      await this.fetchGlobalDefinition();
      this.dispatchEvent(
        new CustomEvent("global-definition-updated", { bubbles: true, composed: true })
      );
      this.closeEditUnitsModal();
    } catch (err: unknown) {
      console.error("Failed to update global units:", err);
    }
  }

  private async handleSubmit(event: CustomEvent) {
    const wizard = event.target as any;
    try {
      await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "initialize_global_definition",
        payload: event.detail,
      });
      invalidateCheckNetworkSyncCache();
      await this.fetchGlobalDefinition();
      await connectionService.unytStore?.globalUnits.refresh();
      await connectionService.unytStore?.lanes.refresh();
      this.showEditModal = false;
      this.dispatchEvent(
        new CustomEvent("global-definition-updated", {
          bubbles: true,
          composed: true,
        })
      );
      if (wizard && typeof wizard.setSubmittingComplete === "function") {
        wizard.setSubmittingComplete();
      }
    } catch (e: any) {
      console.error("Error submitting global definition:", e);
      if (wizard && typeof wizard.setSubmittingComplete === "function") {
        wizard.setSubmittingComplete();
      }
      alert(
        `Failed to ${this.globalDefinition ? "update" : "initialize"} global definition: ${e.message}`
      );
    }
  }

  private hasAdditionalSection(gd: GlobalDefinition): boolean {
    return (
      gd.lane_def.additional_special_agents.length > 0 ||
      gd.lane_def.additional_rave_agreements.length > 0
    );
  }

  private renderServiceUnitsBlock(): TemplateResult {
    if (!connectionService.unytStore) {
      return html`<div class="loading-dots">
        <span class="dot">.</span>
        <span class="dot">.</span>
        <span class="dot">.</span>
      </div>`;
    }
    const unitsResult = this.unytStore.globalUnits.get();
    if (unitsResult.status === "pending") {
      return html`<div class="loading-dots">
        <span class="dot">.</span>
        <span class="dot">.</span>
        <span class="dot">.</span>
      </div>`;
    }
    if (unitsResult.status === "error") {
      return html`<p class="tool-muted">Unable to load units.</p>`;
    }
    const units = unitsResult.value;
    if (units.length === 0) {
      return html`<p class="tool-muted">No units found.</p>`;
    }
    return html`${units.map(
      (unit: UnitDetail) => html`
        <service-unit-card .unit=${unit} .showUnitType=${true}></service-unit-card>
      `
    )}`;
  }

  override render() {
    const gd = this.globalDefinition;
    return html`
      <div class="global-display global-admin-container">
        <h2 class="prototype-section-heading">${getCopy("global-admin")}</h2>
        <div class="warning-section">
          <p>
            <strong>⚠️ Caution:</strong>
            Global definition controls lanes, agreements, and units network-wide. Edit or initialize
            only when you understand the impact.
          </p>
        </div>

        ${this.error
          ? html`
              <div class="empty-state">
                <p>Waiting to catch up with the global configuration</p>
              </div>
            `
          : !gd
            ? html`
                <div class="loading-container">
                  <div class="loading-dots">
                    <span class="dot">.</span>
                    <span class="dot">.</span>
                    <span class="dot">.</span>
                  </div>
                </div>
              `
            : html`
                <div class="grid fade-in-content">
                  <div class="tool-section">
                    <div class="tool-section-header-row">
                      <h3>
                        <sl-icon library="material" name="settings" class="icon"></sl-icon>
                        Global Configuration
                      </h3>
                      ${this.isProgenitor
                        ? html`<sl-button variant="primary" @click=${this.openEditModal}>
                            <sl-icon slot="prefix" library="material" name="edit"></sl-icon>
                            ${this.globalDefinition
                              ? "Edit Global Configuration"
                              : "Initialize global configuration"}
                          </sl-button>`
                        : ""}
                    </div>
                    <p>Current global definition summary and effective dates.</p>
                    <div class="tool-info-block">
                      <div class="info-item">
                        <strong>Global Definition ID:</strong>
                        <div class="agreement-id-cell">
                          <identicon-component
                            pubkey=${gd.id}
                            size="25"
                            avatarType="discs"
                            shape="square"
                          ></identicon-component>
                          <span class="agreement-id-hash">${truncateHash(gd.id)}</span>
                        </div>
                      </div>
                      <div class="info-item">
                        <strong>Effective Start Date:</strong>
                        ${this.renderDate(gd.lane_def.effective_start_date)}
                      </div>
                      <div class="info-item">
                        <strong>Expiration Date:</strong>
                        ${this.renderDate(gd.lane_def.expiration_date)}
                      </div>
                    </div>
                  </div>

                  <div class="tool-section">
                    <h3>
                      <sl-icon library="material" name="groups" class="icon"></sl-icon>
                      Special Agents
                    </h3>
                    <p>Bridging, operations, and infrastructure accounts.</p>
                    <div class="tool-special-agents-fields">
                      ${gd.lane_def.special_agents.service_infrastructure_account
                        ? html`
                            <div class="tool-subsection tool-agent-inline">
                              <span class="tool-agent-inline-label"
                                >Service Infrastructure Account<span class="tool-agent-inline-sep"
                                  >:</span
                                ></span
                              >
                              <span class="tool-agent-inline-value"
                                >${this.renderAddressBook(
                                  gd.lane_def.special_agents.service_infrastructure_account
                                )}</span
                              >
                            </div>
                          `
                        : ""}
                      <div class="tool-subsection tool-agent-inline">
                        <span class="tool-agent-inline-label"
                          >Bridging Agent<span class="tool-agent-inline-sep">:</span></span
                        >
                        <span class="tool-agent-inline-value"
                          >${this.renderAddressBook(
                            gd.lane_def.special_agents.bridging_agent
                          )}</span
                        >
                      </div>
                      ${this.renderOpsAccounts(gd.lane_def.special_agents.ops_accounts)}
                    </div>
                  </div>

                  <div class="tool-section">
                    <h3>
                      <sl-icon library="material" name="handshake" class="icon"></sl-icon>
                      System Smart Agreements
                    </h3>
                    <p>System-level RAVE agreements and compute fee settings.</p>
                    <div class="tool-info-block tool-info-block--before-agreements-table">
                      ${this.renderUnitFees(gd.system_rave_agreements.compute_transaction_fee)}
                    </div>
                    <table class="agreements-table">
                      <thead>
                        <tr>
                          <th>Name</th>
                          <th>Agreement ID</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td>Compute Credit Limit Agreement</td>
                          <td>
                            ${this.renderAgreementId(
                              gd.system_rave_agreements.compute_credit_limit
                            )}
                          </td>
                        </tr>
                        <tr>
                          <td>Compute Transaction Fee Agreement</td>
                          <td>
                            ${this.renderAgreementId(
                              gd.system_rave_agreements.compute_transaction_fee.agreement
                            )}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  <div class="tool-section">
                    <h3>
                      <sl-icon library="material" name="link" class="icon"></sl-icon>
                      Common Rave Agreements
                    </h3>
                    <p>Lane-level RAVE agreements for credit, bridging, and proof of service.</p>
                    <table class="agreements-table">
                      <thead>
                        <tr>
                          <th>Name</th>
                          <th>Agreement ID</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td>Credit Limit Adjustment</td>
                          <td>
                            ${this.renderAgreementId(
                              gd.lane_def.rave_agreements.credit_limit_adjustment
                            )}
                          </td>
                        </tr>
                        <tr>
                          <td>Bridging Agreement</td>
                          <td>
                            ${this.renderAgreementId(
                              gd.lane_def.rave_agreements.bridging_agreement
                            )}
                          </td>
                        </tr>
                        <tr>
                          <td>Proof of Service</td>
                          <td>
                            ${this.renderAgreementId(gd.lane_def.rave_agreements.proof_of_service)}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  <div class="tool-section tool-section--grid-full-width tool-section--units-panel">
                    <div class="tool-section-header-row">
                      <h3>
                        <sl-icon library="material" name="list_alt" class="icon"></sl-icon>
                        ${getCopy("units")}
                      </h3>
                      ${this.isProgenitor
                        ? html`<sl-button variant="primary" @click=${this.openEditUnitsModal}>
                            <sl-icon slot="prefix" library="material" name="edit"></sl-icon>
                            ${getCopy("edit-units")}
                          </sl-button>`
                        : ""}
                    </div>
                    <p>Monetary and non-monetary units defined for this global configuration.</p>
                    <div class="service-units-list">${this.renderServiceUnitsBlock()}</div>
                  </div>

                  ${this.hasAdditionalSection(gd)
                    ? html`
                        <div class="tool-section tool-section--grid-full-width">
                          <h3>
                            <sl-icon library="material" name="info" class="icon"></sl-icon>
                            Additional Information
                          </h3>
                          <p>Extra special agents and agreements attached to this definition.</p>
                          ${gd.lane_def.additional_special_agents.length > 0
                            ? html`
                                <div class="tool-subsection">
                                  <h4 class="tool-subsection-title">Additional Special Agents</h4>
                                  <div class="tool-stack">
                                    ${gd.lane_def.additional_special_agents.map(agent =>
                                      this.renderAddressBook(agent)
                                    )}
                                  </div>
                                </div>
                              `
                            : ""}
                          ${gd.lane_def.additional_rave_agreements.length > 0
                            ? html`
                                <div class="tool-subsection">
                                  <h4 class="tool-subsection-title">Additional Agreements</h4>
                                  <table class="data-table">
                                    <thead>
                                      <tr>
                                        <th>Agreement ID</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      ${gd.lane_def.additional_rave_agreements.map(
                                        agreement => html`
                                          <tr>
                                            <td>${this.renderAgreementId(agreement)}</td>
                                          </tr>
                                        `
                                      )}
                                    </tbody>
                                  </table>
                                </div>
                              `
                            : ""}
                        </div>
                      `
                    : ""}
                </div>
              `}
      </div>

      <global-init-wizard
        ?isOpen=${this.showEditModal}
        ?isProgenitorContext=${this.isProgenitor}
        .globalDefinition=${this.globalDefinition}
        @close=${this.closeEditModal}
        @submit=${this.handleSubmit}
      ></global-init-wizard>

      <edit-units
        global-mode
        .isOpen=${this.showEditUnitsModal}
        .draft=${{}}
        @close=${this.closeEditUnitsModal}
        @save-global-units=${this.handleSaveGlobalUnits}
      ></edit-units>
    `;
  }

  static override styles = [
    sharedStyles,
    prototypeSubtabSectionStyles,
    css`
      .global-display {
        width: 100%;
        margin: 0;
        max-width: none;
        background-color: transparent;
        border: none;
        border-radius: 0;
        padding: 0;
        box-shadow: none;
      }

      .global-admin-container {
        width: 100%;
        max-width: none;
        margin: 0;
        padding: 0;
        box-sizing: border-box;
        text-align: left;
      }

      .warning-section {
        background-color: var(--sl-color-warning-900);
        border: 2px solid var(--sl-color-warning-500);
        border-radius: var(--sl-border-radius-medium);
        padding: var(--sl-spacing-medium);
        margin-bottom: var(--sl-spacing-large);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
      }

      .warning-section p {
        color: var(--sl-color-warning-200);
        margin: 0;
        font-size: 14px;
      }

      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(500px, 1fr));
        gap: var(--sl-spacing-large);
      }

      .tool-section {
        background-color: var(--sl-color-neutral-700);
        border: 2px solid var(--sl-color-neutral-500);
        border-radius: var(--sl-border-radius-medium);
        padding: var(--sl-spacing-large);
        margin-bottom: 0;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
      }

      .tool-section-header-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--sl-spacing-medium);
        flex-wrap: wrap;
        margin-bottom: var(--sl-spacing-medium);
      }

      .tool-section h3 {
        color: var(--sl-color-neutral-0);
        margin-top: 0;
        margin-bottom: var(--sl-spacing-medium);
        font-size: 18px;
        font-weight: 600;
        display: flex;
        align-items: center;
        gap: var(--sl-spacing-small);
      }

      .tool-section .tool-section-header-row h3 {
        margin-bottom: 0;
      }

      .tool-section p {
        color: var(--sl-color-neutral-200);
        margin: 0 0 var(--sl-spacing-medium) 0;
        line-height: 1.6;
        font-size: 14px;
      }

      .tool-section .icon {
        font-size: 16px;
      }

      .button-group {
        display: flex;
        gap: var(--sl-spacing-small);
        margin-top: var(--sl-spacing-medium);
      }

      .tool-section--grid-full-width {
        grid-column: 1 / -1;
      }

      /* Full row width; inner unit chips stay left (see .service-units-list). */
      .tool-section--units-panel {
        width: 100%;
        max-width: 100%;
        box-sizing: border-box;
      }

      .tool-info-block {
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-medium);
      }

      .tool-info-block--before-agreements-table {
        margin-bottom: var(--sl-spacing-medium);
      }

      .tool-subsection {
        margin-bottom: var(--sl-spacing-medium);
      }

      .tool-subsection:last-child {
        margin-bottom: 0;
      }

      .tool-subsection-title {
        margin: 0 0 var(--sl-spacing-small) 0;
        font-size: 14px;
        font-weight: 600;
        color: var(--sl-color-neutral-200);
      }

      .tool-stack {
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-small);
      }

      .tool-agent-inline {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--sl-spacing-x-small);
      }

      .tool-agent-inline-label {
        font-size: 14px;
        font-weight: 600;
        color: var(--sl-color-neutral-200);
        flex-shrink: 0;
      }

      .tool-agent-inline-sep {
        color: var(--sl-color-neutral-400);
        flex-shrink: 0;
        font-weight: 600;
      }

      .tool-agent-inline-value {
        display: inline-flex;
        align-items: center;
        min-width: 0;
      }

      /* Fixed label column so values line up (same idea as .tool-info-block .info-item strong) */
      .tool-special-agents-fields {
        --special-agents-label-width: 16.5rem;
      }

      .tool-special-agents-fields .tool-agent-inline {
        display: grid;
        grid-template-columns: var(--special-agents-label-width) 1fr;
        align-items: center;
        column-gap: 12px;
        row-gap: var(--sl-spacing-x-small);
      }

      .tool-special-agents-fields .tool-agent-inline-label {
        font-weight: 400;
        line-height: 1.6;
        min-width: 0;
      }

      .tool-special-agents-fields .tool-agent-inline-label .tool-agent-inline-sep {
        font-weight: 400;
        color: inherit;
      }

      .tool-special-agents-fields .tool-stack {
        padding-left: calc(var(--special-agents-label-width) + 12px);
      }

      .tool-ops-multiple-label {
        margin-bottom: var(--sl-spacing-small);
      }

      .tool-muted {
        color: var(--sl-color-neutral-400);
        margin: 0;
      }

      .agreement-id-cell {
        display: flex;
        align-items: center;
        gap: 8px;
      }

      .agreement-id-hash {
        font-size: 12px;
        color: var(--sl-color-neutral-300);
      }

      .empty-state {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        min-height: 200px;
        color: var(--sl-color-neutral-0);
        background-color: var(--sl-color-neutral-700);
        border-radius: 8px;
        padding: 32px;
      }

      /* Match .tool-section p typography (description under Global Configuration title) */
      .tool-info-block .info-item {
        display: flex;
        align-items: center;
        gap: 12px;
        font-size: 14px;
        font-weight: 400;
        line-height: 1.6;
        color: var(--sl-color-neutral-200);
      }

      .tool-info-block .info-item strong {
        font-weight: 400;
        min-width: 180px;
        color: var(--sl-color-neutral-200);
      }

      /* Match Networks tab Value Networks — .vn-global-panel-grid .agreements-table */
      .agreements-table {
        width: 100%;
        border-collapse: separate;
        border-spacing: 0;
        border: none;
        background: transparent;
        box-shadow:
          0 1px 3px rgba(0, 0, 0, 0.1),
          0 4px 14px rgba(0, 0, 0, 0.2);
        table-layout: fixed;
        margin-bottom: 0;
        overflow: hidden;
      }

      .agreements-table th:first-child,
      .agreements-table td:first-child {
        width: 70%;
      }

      .agreements-table th,
      .agreements-table td {
        padding: 12px 16px;
        text-align: left;
      }

      .agreements-table th {
        background: var(--unyt-build-left-panel-bg);
        font-weight: 600;
        font-size: 16px;
        color: var(--sl-color-neutral-0);
        border-right: 1px solid rgba(255, 255, 255, 0.06);
        border-bottom: 1px solid rgba(0, 0, 0, 0.2);
        overflow-wrap: anywhere;
        word-break: break-word;
      }

      .agreements-table td {
        border-right: 1px solid rgba(255, 255, 255, 0.04);
        color: var(--sl-color-neutral-0);
        overflow-wrap: anywhere;
        word-break: break-word;
      }

      .agreements-table th:last-child,
      .agreements-table td:last-child {
        border-right: none;
      }

      .agreements-table tr:not(:last-child) td {
        border-bottom: 1px solid rgba(255, 255, 255, 0.06);
      }

      .tool-section .agreements-table {
        margin-bottom: 0;
      }

      /* Additional agreements single-column table — same family as Networks tables */
      .data-table {
        width: 100%;
        border-collapse: separate;
        border-spacing: 0;
        border: none;
        background: transparent;
        box-shadow:
          0 1px 3px rgba(0, 0, 0, 0.1),
          0 4px 14px rgba(0, 0, 0, 0.2);
        table-layout: fixed;
        margin-bottom: 0;
        overflow: hidden;
      }

      .tool-section .data-table {
        margin-bottom: 0;
      }

      .data-table th,
      .data-table td {
        padding: 12px 16px;
        text-align: left;
      }

      .data-table th {
        background: var(--unyt-build-left-panel-bg);
        font-weight: 600;
        font-size: 16px;
        color: var(--sl-color-neutral-0);
        border-bottom: 1px solid rgba(0, 0, 0, 0.2);
        overflow-wrap: anywhere;
        word-break: break-word;
      }

      .data-table td {
        color: var(--sl-color-neutral-0);
        overflow-wrap: anywhere;
        word-break: break-word;
      }

      .data-table tr:not(:last-child) td {
        border-bottom: 1px solid rgba(255, 255, 255, 0.06);
      }

      .service-units-list {
        display: flex;
        flex-wrap: wrap;
        gap: 24px;
        justify-content: flex-start;
        width: auto;
        max-width: 100%;
      }

      identicon-component {
        flex-shrink: 0;
      }

      @media screen and (max-width: 768px) {
        .grid {
          grid-template-columns: 1fr;
        }
      }
    `,
    customStyles,
  ];
}
