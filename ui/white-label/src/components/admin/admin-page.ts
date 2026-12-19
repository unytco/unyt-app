import { AgentPubKeyB64, AppClient, encodeHashToBase64 } from "@holochain/client";
import { Task } from "@lit/task";
import { AsyncResult } from "@tnesh-stack/signals";
import { css, html, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import page from "page";
import { fillCopy, getCopy } from "../../copy/copy";
import { registerForLocaleRefresh } from "../../copy/locale-refresh";
import { LaneResponse, laneService } from "../../services";
import { connectionService } from "../../services/client/connection-service";
import { LiveLitElement, UnytStore } from "../../services/client/signal-store/store";
import { agreementService } from "../../services/components/agreement/agreement-service";
import { globalDefinitionService } from "../../services/components/global-definition-service";
import { customStyles } from "../../styles/custom-css";
import { sharedStyles } from "../../styles/global-css";
import { SmartAgreement } from "../../types/agreement";
import type { GlobalDefinition, MigrationConfig, TransactionFeeCompute } from "../../types/global";
import type {
  AddressBook,
  CommonRAVEAgreements,
  LaneDefinition,
  SpecialAgents,
  UnitDetail,
} from "../../types/lane";
import { newestVersion } from "../../utils/agreement-versions";
import { takesEffectLabel } from "../../utils/definition-window";
import { agreementsForBridgingAgent } from "../../utils/init_script";
import { formatFeePercent } from "../../utils/fees";
import {
  extractErrorMessage,
  formatFullDateTime,
  formatNumberExact,
  getUnitPrecision,
  truncateHash,
  unitByIndex,
  unitSymbol,
} from "../../utils/formatters";
import { linkableWebAddress } from "../../utils/validation";
import "../contacts/contact-label";
import "../error-message";
import "../prototype/service-unit-card";
import "./edit-agreements";
import "./edit-basic";
import "./edit-editors";
import "./edit-special-agents";
import "./edit-units";
import "./lane-wizard/lane-wizard";

import "../identicon/identicon-component";
import { UiMode, showDeveloperFeatures } from "../../services/ui-mode";
import { visuallyHidden } from "../../styles/visually-hidden";

export const EMPTY_VALUE = "\u2014";

/** An agreement a definition names. Its enforced and upcoming versions are kept under
 * `${owner}:${slot}`, where the owner is a lane ID or "global". */
interface AgreementSlot {
  slot: string;
  label: string;
  id: string | null | undefined;
}

function raveAgreementSlots(agreements: CommonRAVEAgreements | undefined): AgreementSlot[] {
  return [
    {
      slot: "credit_limit_adjustment",
      label: getCopy("credit-limit-adjustment"),
      id: agreements?.credit_limit_adjustment,
    },
    {
      slot: "bridging_agreement",
      label: getCopy("bridging-agreement"),
      id: agreements?.bridging_agreement,
    },
    {
      slot: "proof_of_service",
      label: getCopy("proof-of-service"),
      id: agreements?.proof_of_service,
    },
  ];
}

function additionalAgreementSlots(ids: string[] | undefined): AgreementSlot[] {
  return (ids ?? []).map(id => ({
    slot: `additional:${id}`,
    label: getCopy("additional-agreement"),
    id,
  }));
}

function laneAgreementSlots(definition: LaneDefinition | undefined): AgreementSlot[] {
  return [
    ...raveAgreementSlots(definition?.rave_agreements),
    ...additionalAgreementSlots(definition?.additional_rave_agreements),
  ];
}

function globalAgreementSlots(g: GlobalDefinition): AgreementSlot[] {
  const sys = g.system_rave_agreements;
  return [
    ...raveAgreementSlots(g.lane_def?.rave_agreements),
    ...(sys?.compute_credit_limit
      ? [
          {
            slot: "compute_credit_limit",
            label: getCopy("compute-credit-limit"),
            id: sys.compute_credit_limit,
          },
        ]
      : []),
    ...(sys?.compute_transaction_fee?.agreement
      ? [
          {
            slot: "compute_transaction_fee",
            label: getCopy("compute-transaction-fee"),
            id: sys.compute_transaction_fee.agreement,
          },
        ]
      : []),
    { slot: "unit_recovery", label: getCopy("unit-recovery"), id: g.unit_recovery?.agreement },
    ...additionalAgreementSlots(g.lane_def?.additional_rave_agreements),
  ];
}

@customElement("admin-page")
export class AdminPage extends LiveLitElement {
  @state() private activeTabIndex: number = 0;
  @state() private showLaneWizard: boolean = false;
  @state() private pendingSelectLastTab: boolean = false;
  @property({ type: Object, attribute: false }) client!: AppClient;
  @property({ type: Object }) activeTab!: string;
  @state() private _hasConnected = false;
  @state() private enforcedAgreements: Map<string, SmartAgreement> = new Map();
  @state() private _unsubLocale: (() => void) | null = null;

  // Helper getter to access unytStore from connectionService
  get unytStore(): UnytStore {
    return connectionService.unytStore!;
  }
  @state() private upcomingAgreements: Map<string, SmartAgreement> = new Map();
  @state() private editBasicOpen: boolean = false;
  @state() private editUnitsOpen: boolean = false;
  @state() private editEditorsOpen: boolean = false;
  @state() private editAgreementsOpen: boolean = false;
  @state() private editSpecialAgentsOpen: boolean = false;
  @state() private editGlobalSpecialAgentsOpen: boolean = false;
  @state() private _availableLaneAgreements: SmartAgreement[] = [];
  @state() private toastMessage: [string, string] | null = null;
  @state() private toastVariant: "error" | "success" | "warning" = "error";
  /** The page has one notice banner, so every writer names its variant rather
   * than inheriting the last one's. */
  private notify(variant: "error" | "success" | "warning", message: [string, string] | null): void {
    this.toastVariant = variant;
    this.toastMessage = message;
  }
  private showError(err: unknown): void {
    this.notify("error", extractErrorMessage(err) || null);
  }
  /** An edit to a definition shapes the pending one rather than the one in
   * force, and starts where the definition it was built on ends. `expiry` is
   * that definition's expiry, so it says when this change takes effect and
   * nothing about what holds until then: with another change already queued,
   * the settings in force give way to that one first. */
  private changeIsPending(subject: string, expiry: number | undefined): void {
    if (expiry === undefined) return;
    this.notify("success", [
      "Saved, and pending",
      `${subject} takes this change on ${takesEffectLabel(expiry)}, when the settings it was built on expire.`,
    ]);
  }
  /** Used to decide Editors + inline Units layout (viewport + fit heuristic). */
  @state() private _vnLayoutInnerWidth = typeof window !== "undefined" ? window.innerWidth : 0;

  private static readonly VN_INLINE_UNIT_VIEWPORT_MIN = 1400;
  private static readonly VN_INLINE_UNIT_CARD_WIDTH_PX = 120;
  private static readonly VN_INLINE_UNIT_CARD_GAP_PX = 12;
  /** Shell padding, scrollbar, admin chrome — keeps inline column estimate conservative. */
  private static readonly VN_INLINE_GRID_LAYOUT_FUDGE_PX = 96;

  private readonly _onVnResize = (): void => {
    this._vnLayoutInnerWidth = window.innerWidth;
    this.requestUpdate();
  };

  /** Max unit cards that fit in one horizontal row in the inline column; 0 if viewport below min or column too narrow. */
  private maxServiceUnitsFitInlineColumn(viewportWidth: number): number {
    if (viewportWidth < AdminPage.VN_INLINE_UNIT_VIEWPORT_MIN) return 0;
    const gridW = Math.max(320, viewportWidth - AdminPage.VN_INLINE_GRID_LAYOUT_FUDGE_PX);
    const rightColW = gridW * (0.92 / (1.08 + 0.92));
    const betweenEditorsAndUnitPx = 24;
    const editorsUnitFlexInner = Math.max(0, rightColW - betweenEditorsAndUnitPx);
    const unitColW = editorsUnitFlexInner * (3 / 5);
    const cw = AdminPage.VN_INLINE_UNIT_CARD_WIDTH_PX;
    const g = AdminPage.VN_INLINE_UNIT_CARD_GAP_PX;
    if (unitColW < cw) return 0;
    return Math.floor((unitColW + g) / (cw + g));
  }

  /** Icon-only card header edit control. sl-button does not pass an aria-label to the button
   * it renders, so the icon's label names it. */
  private vnEditIconButton(label: string, onClick: () => void): TemplateResult {
    return html`
      <span class="vn-header-edit-wrap">
        <sl-tooltip content=${getCopy("edit")} placement="top" hoist>
          <sl-button variant="neutral" size="small" class="vn-header-edit-button" @click=${onClick}>
            <sl-icon library="material" name="edit" label=${label}></sl-icon>
          </sl-button>
        </sl-tooltip>
      </span>
    `;
  }

  private get _uiMode(): UiMode {
    const settingsResponse = this.unytStore.agentSettings.get();
    if (settingsResponse.status === "completed" && settingsResponse.value?.[0]) {
      return settingsResponse.value[0].uiMode ?? UiMode.Basic;
    }
    return UiMode.Basic;
  }
  get _isAdminMode(): boolean {
    return showDeveloperFeatures(this._uiMode);
  }
  get _canWriteDefinitions(): boolean {
    return this._isAdminMode && !!this.unytStore.boot.get().isProgenitor;
  }
  get _hasBuildPermission(): boolean {
    return showDeveloperFeatures(this._uiMode);
  }
  private handleAgreementClick(agreementId: string | null | undefined): void {
    if (!agreementId) return;
    if (!this._hasBuildPermission) {
      this.notify("error", [
        "Permission required",
        'You don\'t have the permissions needed to view this agreement. You must have the "Build" permissions enabled to view this agreement.',
      ]);
      return;
    }
    page(`/dev/System/agreements/${agreementId}`);
  }
  @state() private globalDefinition: GlobalDefinition | null = null;
  @state() private globalDefinitionError: string | null = null;

  private handleTabChange(index: number) {
    this.activeTabIndex = index;
    this.showLaneWizard = false;
  }

  async updateUnits() {
    this.unytStore.globalUnits.refresh();
  }
  // private startLaneWizard() {
  //   this.showLaneWizard = true;
  // }

  override async connectedCallback() {
    super.connectedCallback?.();
    this._vnLayoutInnerWidth = window.innerWidth;
    window.addEventListener("resize", this._onVnResize);
    this._hasConnected = true;
    this._unsubLocale = registerForLocaleRefresh(this);
    // The newest, not the one in force: this screen is where a global edit is
    // built, and an edit built on the one in force writes a pending change back
    // out.
    globalDefinitionService
      .getLatestGlobalDefinition()
      .then((g: GlobalDefinition) => {
        this.globalDefinition = g;
        this.globalDefinitionError = null;
        this.fetchAgreementsForGlobal(g);
        this.requestUpdate();
      })
      .catch((e: unknown) => {
        this.globalDefinition = null;
        this.globalDefinitionError = (e as Error)?.message || getCopy("waiting-global-config");
        this.requestUpdate();
      });
    // Fetch available Lane + Public agreements for the edit-agreements dialog
    this.fetchAvailableLaneAgreements();
  }

  private async fetchAvailableLaneAgreements() {
    try {
      const [laneAgreements, publicAgreements] = await Promise.all([
        agreementService.getAgreements("Lane", false),
        agreementService.getAgreements("Public", false),
      ]);
      const lane = (laneAgreements as any[]).flat() || [];
      const pub = (publicAgreements as any[]).flat() || [];
      this._availableLaneAgreements = [...lane, ...pub];
    } catch (e) {
      console.error("Error fetching available lane agreements:", e);
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback?.();
    window.removeEventListener("resize", this._onVnResize);
    this._hasConnected = false;
    this._unsubLocale?.();
  }

  override async firstUpdated() {
    // No-op: handled in connectedCallback
  }

  private async fetchEnforcedAgreement(laneId: string, typeKey: string, agreementId: string) {
    if (!agreementId) return;

    const key = `${laneId}:${typeKey}`;

    try {
      // Fallback to direct service call (avoids reading agreements signal in async context)
      const res = await agreementService.getAgreement(agreementId);
      this.enforcedAgreements.set(key, res?.smart_agreement || { title: EMPTY_VALUE });
      const newest = newestVersion<SmartAgreement>(res);
      this.upcomingAgreements.set(
        key,
        newest.id === agreementId ? ({ title: EMPTY_VALUE } as any) : newest
      );
    } catch (e) {
      console.error(`Error fetching agreement ${agreementId} for ${key}:`, e);
      this.enforcedAgreements.set(key, { title: EMPTY_VALUE } as any);
      this.upcomingAgreements.set(key, { title: EMPTY_VALUE } as any);
    }
  }

  private async handleLaneWizardCompleted() {
    console.log("Lane wizard completed");
    this.showLaneWizard = false;
    this.pendingSelectLastTab = true;

    // Refresh global units when wizard is completed to ensure the new ones are visible
    try {
      await this.unytStore.globalUnits.refresh();
    } catch (err) {
      console.error("Failed to refresh units after lane wizard:", err);
    }
  }

  /**
   * Synchronous tab-index adjustment when lanes data changes.
   * Runs before render so the correct tab is shown immediately.
   */
  override willUpdate(_changedProps: Map<string, any>) {
    if (!this._hasConnected) return;

    const lanesResult = this.unytStore.lanes.get();
    if (lanesResult.status === "completed") {
      const lanes = lanesResult.value;
      if (this.pendingSelectLastTab && lanes.length > 0) {
        this.activeTabIndex = lanes.length;
        this.pendingSelectLastTab = false;
      } else if (this.activeTabIndex > lanes.length) {
        this.activeTabIndex = 0;
      }
    }
  }

  /**
   * Async Task to fetch enforced/upcoming agreements for all lanes.
   * NB: Because this task is instantiated as a class field, it is
   * registed as a reactive controller that will be automatically updated
   * whenever the lane data changes (keyed by lane agreement IDs).
   */
  private _fetchLaneAgreementsTask = new Task(this, {
    args: (): readonly [string] => {
      if (!this._hasConnected) return ["off"] as const;
      const result = this.unytStore.lanes.get();
      if (result.status !== "completed" || !result.value) {
        return [`p:${result.status}`] as const;
      }
      // Stable key: lane IDs + agreement IDs (do not use result.value in args; its identity can churn)
      const key = result.value
        .map(l => {
          const ids = laneAgreementSlots(l.definition).map(slot => slot.id);
          return [l.basic_properties.id, ...ids].join(":");
        })
        .join("|");
      return [key] as const;
    },
    task: async () => {
      if (!this._hasConnected) return;
      const result = this.unytStore.lanes.get();
      if (result.status !== "completed" || !result.value) return;
      for (const lane of result.value) {
        if (lane) await this.fetchAgreements(lane);
      }
      this.requestUpdate();
    },
    autoRun: true,
  });

  private async fetchDefinitionAgreements(owner: string, slots: AgreementSlot[]) {
    for (const { slot, id } of slots) {
      if (id && !this.enforcedAgreements.has(`${owner}:${slot}`)) {
        await this.fetchEnforcedAgreement(owner, slot, id);
      }
    }
  }

  private async fetchAgreements(lane: LaneResponse) {
    await this.fetchDefinitionAgreements(
      lane.basic_properties.id,
      laneAgreementSlots(lane.definition)
    );
  }

  private async fetchAgreementsForGlobal(g: GlobalDefinition) {
    await this.fetchDefinitionAgreements("global", globalAgreementSlots(g));
    this.requestUpdate();
  }

  private renderDefinitionDate(timestamp: number): TemplateResult {
    return html`<span>${formatFullDateTime(timestamp)}</span>`;
  }

  /**
   * A panel shows the newest definition, because that is what an edit here builds on. Until
   * its window opens the network is still running on the one before it, so the panel says so
   * rather than showing pending settings under headings that read as enforced.
   */
  private renderPendingNotice(
    effectiveStartDate: number | undefined,
    scope: "network" | "lane"
  ): TemplateResult | string {
    if (effectiveStartDate === undefined || effectiveStartDate <= Date.now() * 1000) return "";
    const date = takesEffectLabel(effectiveStartDate);
    return this.renderPanelNotice(
      "vn-pending-notice",
      "watch_later",
      scope === "network"
        ? fillCopy("pending-settings-network", { date })
        : fillCopy("pending-settings-lane", { date })
    );
  }

  private renderPanelNotice(className: string, icon: string, text: string): TemplateResult {
    return html`
      <p class="vn-panel-notice ${className}">
        <sl-icon library="material" name=${icon}></sl-icon>
        <span>${text}</span>
      </p>
    `;
  }

  private renderHash(hash: string): TemplateResult {
    return html`
      <sl-tooltip content=${hash} placement="top" hoist>
        <span class="vn-hash">
          <identicon-component pubkey=${hash} size="20" shape="square"></identicon-component>
          ${truncateHash(hash)}
        </span>
      </sl-tooltip>
    `;
  }

  private renderAgent(pubkey: string): TemplateResult {
    return html`<contact-label theme="dark" hideRole pubkey=${pubkey}></contact-label>`;
  }

  private renderAgentList(pubkeys: string[]): TemplateResult {
    if (pubkeys.length === 0) return html`${getCopy("none")}`;
    return html`<div class="vn-agent-list">${pubkeys.map(key => this.renderAgent(key))}</div>`;
  }

  private renderAgentRow(label: string, pubkeys: string[]): TemplateResult {
    const labelSpan = html`<span class="tool-agent-inline-label"
      >${label}<span class="tool-agent-inline-sep">:</span></span
    >`;
    if (pubkeys.length > 1) {
      return html`
        <div class="tool-subsection">
          <div class="tool-agent-inline tool-ops-multiple-label">
            ${labelSpan}
            <span class="tool-agent-inline-value tool-agent-inline-value--empty"></span>
          </div>
          <div class="tool-stack">${pubkeys.map(key => this.renderAgent(key))}</div>
        </div>
      `;
    }
    return html`
      <div class="tool-subsection tool-agent-inline">
        ${labelSpan}
        <span class="tool-agent-inline-value"
          >${pubkeys[0] ? this.renderAgent(pubkeys[0]) : EMPTY_VALUE}</span
        >
      </div>
    `;
  }

  private renderSpecialAgentRows(
    agents: SpecialAgents | undefined,
    additional: AddressBook[],
    reserverLabel: string
  ): TemplateResult {
    const keyOf = (address: AddressBook | null | undefined) =>
      address?.pub_key ? [address.pub_key] : [];
    return html`
      ${this.renderAgentRow(getCopy("bridging-agent"), keyOf(agents?.bridging_agent))}
      ${this.renderAgentRow(reserverLabel, keyOf(agents?.reserver))}
      ${this.renderAgentRow(
        getCopy("service-infrastructure-account"),
        keyOf(agents?.service_infrastructure_account)
      )}
      ${this.renderAgentRow(
        getCopy("operations-accounts"),
        (agents?.ops_accounts ?? []).map(account => account.pub_key)
      )}
      ${additional.length > 0
        ? this.renderAgentRow(
            getCopy("additional-agents"),
            additional.map(account => account.pub_key)
          )
        : ""}
    `;
  }

  private renderUnitIssuers(issuers: string[] | undefined): TemplateResult | string {
    if (!issuers?.length) return "";
    return html`
      <div class="vn-unit-issuers">
        <span class="vn-unit-issuers-label">${getCopy("issued-only-by")}:</span>
        ${issuers.map(key => this.renderAgent(key))}
      </div>
    `;
  }

  private renderUnitCards(
    indices: string[],
    units: UnitDetail[],
    issuers: Record<string, string[]>
  ): (TemplateResult | string)[] {
    return indices.map(index => {
      const unit = unitByIndex(index, units);
      return unit
        ? html`
            <div class="vn-unit">
              <service-unit-card .unit=${unit} .showUnitType=${true}></service-unit-card>
              ${this.renderUnitIssuers(issuers[index])}
            </div>
          `
        : "";
    });
  }

  /** A definition can name issuers for a unit it does not hold: a unit two lanes share is
   * gated in the global definition. */
  private renderOtherUnitIssuers(
    indices: string[],
    units: UnitDetail[],
    issuers: Record<string, string[]>
  ): TemplateResult[] {
    return Object.keys(issuers)
      .filter(index => !indices.includes(index))
      .map(
        index => html`
          <div class="vn-unit-issuers vn-unit-issuers--other">
            <strong>${unitSymbol(units, index)}</strong>
            ${this.renderUnitIssuers(issuers[index])}
          </div>
        `
      );
  }

  private renderAgreementChip(agreementId: string, title: string): TemplateResult {
    return html`
      <span class="agreement-chip">
        <div class="identicon-outer">
          <identicon-component
            pubkey=${agreementId}
            size="20"
            avatarType="discs"
            shape="square"
            copies="id"
          ></identicon-component>
        </div>
        <button
          type="button"
          class="agreement-link"
          @click=${() => this.handleAgreementClick(agreementId)}
        >
          ${title}
        </button>
      </span>
    `;
  }

  private renderAgreementRow(owner: string, { slot, label, id }: AgreementSlot): TemplateResult {
    const key = `${owner}:${slot}`;
    const upcoming = this.upcomingAgreements.get(key);
    return html`
      <tr>
        <td data-label=${getCopy("type")}>${label}</td>
        <td data-label=${getCopy("enforced-agreement")}>
          ${id
            ? this.renderAgreementChip(
                id,
                this.enforcedAgreements.get(key)?.title || getCopy("loading")
              )
            : getCopy("none")}
        </td>
        <td data-label=${getCopy("upcoming-agreements")}>
          ${!id
            ? EMPTY_VALUE
            : upcoming === undefined
              ? getCopy("loading")
              : upcoming.id
                ? this.renderAgreementChip(upcoming.id, upcoming.title)
                : EMPTY_VALUE}
        </td>
      </tr>
    `;
  }

  private unitAmount(amount: string, unitIndex: number, units: UnitDetail[]): string {
    const precision = getUnitPrecision(unitByIndex(unitIndex, units));
    return `${formatNumberExact(amount, precision)} ${unitSymbol(units, unitIndex)}`;
  }

  private renderFeesCard(
    fee: TransactionFeeCompute | undefined,
    units: UnitDetail[]
  ): TemplateResult {
    const unitFees = fee?.unit_fees ?? [];
    return html`
      <div class="tool-section tool-section--grid-full-width">
        <h3>
          <sl-icon library="material" name="toll" class="tool-section-icon"></sl-icon>
          ${getCopy("transaction-fees")}
        </h3>
        ${unitFees.length === 0
          ? html`<p class="tool-section-lede">${getCopy("no-fee")}</p>`
          : html`
              <table class="agreements-table">
                <thead>
                  <tr>
                    <th>${getCopy("unit")}</th>
                    <th>${getCopy("fee-rate")}</th>
                    <th>${getCopy("fee-cap-per-transaction")}</th>
                    <th>${getCopy("fee-collected-when-owed-reaches")}</th>
                    <th>${getCopy("fee-exempt-agents")}</th>
                  </tr>
                </thead>
                <tbody>
                  ${unitFees.map(
                    unitFee => html`
                      <tr>
                        <td data-label=${getCopy("unit")}>
                          ${unitSymbol(units, unitFee.unit_index)}
                        </td>
                        <td data-label=${getCopy("fee-rate")}>
                          ${formatFeePercent(unitFee.spender_pay_percent)}%
                        </td>
                        <td data-label=${getCopy("fee-cap-per-transaction")}>
                          ${unitFee.fee_cap
                            ? this.unitAmount(unitFee.fee_cap, unitFee.unit_index, units)
                            : getCopy("no-fee-cap")}
                        </td>
                        <td data-label=${getCopy("fee-collected-when-owed-reaches")}>
                          ${this.unitAmount(unitFee.fee_trigger, unitFee.unit_index, units)}
                        </td>
                        <td data-label=${getCopy("fee-exempt-agents")}>
                          ${this.renderAgentList(unitFee.exempt_agents)}
                        </td>
                      </tr>
                    `
                  )}
                </tbody>
              </table>
            `}
      </div>
    `;
  }

  private renderMigrationCard(migration: MigrationConfig | undefined): TemplateResult {
    const notaries = (migration?.closing_notaries ?? []).map(encodeHashToBase64);
    const targets = (migration?.upgrade_targets ?? []).map(encodeHashToBase64);
    const predecessors = migration?.opening_predecessors ?? [];
    const configured = notaries.length > 0 || targets.length > 0 || predecessors.length > 0;
    return html`
      <div class="tool-section tool-section--grid-full-width">
        <h3>
          <sl-icon library="material" name="autorenew" class="tool-section-icon"></sl-icon>
          ${getCopy("migration-config")}
        </h3>
        ${!configured
          ? html`<p class="tool-section-lede">${getCopy("no-migration-configured")}</p>`
          : html`
              <div class="tool-info-block">
                <div class="info-item">
                  <strong
                    >${fillCopy("closing-notaries-threshold", {
                      threshold: String(migration!.closing_threshold),
                      count: String(notaries.length),
                    })}:</strong
                  >
                  ${this.renderAgentList(notaries)}
                </div>
                <div class="info-item">
                  <strong>${getCopy("upgrade-targets")}:</strong>
                  <div class="vn-agent-list">
                    ${targets.length
                      ? targets.map(target => this.renderHash(target))
                      : getCopy("none")}
                  </div>
                </div>
              </div>
              ${predecessors.length > 0
                ? html`
                    <table class="agreements-table vn-migration-table">
                      <thead>
                        <tr>
                          <th>${getCopy("accepted-predecessor")}</th>
                          <th>${getCopy("predecessor-closing-notaries")}</th>
                          <th>${getCopy("signatures-required")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${predecessors.map(
                          predecessor => html`
                            <tr>
                              <td data-label=${getCopy("accepted-predecessor")}>
                                ${this.renderHash(encodeHashToBase64(predecessor.dna_hash))}
                              </td>
                              <td data-label=${getCopy("predecessor-closing-notaries")}>
                                ${this.renderAgentList(
                                  predecessor.notaries.map(encodeHashToBase64)
                                )}
                              </td>
                              <td data-label=${getCopy("signatures-required")}>
                                ${fillCopy("threshold-of-count", {
                                  threshold: String(predecessor.threshold),
                                  count: String(predecessor.notaries.length),
                                })}
                              </td>
                            </tr>
                          `
                        )}
                      </tbody>
                    </table>
                  `
                : ""}
            `}
      </div>
    `;
  }

  /** Theme color row: swatch + hex when value is a #rgb / #rrggbb / #rrggbbaa string. */
  private vnThemeColorDisplay(theme: string | null | undefined): TemplateResult {
    const t = (theme ?? "").trim();
    if (!t || t === EMPTY_VALUE) {
      return html`<span>${EMPTY_VALUE}</span>`;
    }
    if (/^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/.test(t)) {
      return html`
        <span class="vn-theme-color-value">
          <span class="vn-theme-color-swatch" style="background-color: ${t}"></span>
          <span>${t}</span>
        </span>
      `;
    }
    return html`<span>${t}</span>`;
  }

  private renderGlobalPanel(g: GlobalDefinition, units: UnitDetail[]) {
    const ld = g.lane_def;
    const serviceUnits = (g as { lane_def?: { service_units?: Record<string, unknown> } }).lane_def
      ?.service_units as Record<string, unknown> | undefined;
    const unitKeys = serviceUnits ? Object.keys(serviceUnits) : [];
    const unitIssuers = ld?.special_agents?.unit_issuers ?? {};
    const pricingOracle = g.oracles?.pricing_oracle;
    const maxInlineUnits = this.maxServiceUnitsFitInlineColumn(this._vnLayoutInnerWidth);
    const allGlobalUnitKeysResolved =
      unitKeys.length > 0 &&
      unitKeys.every((idx: string) => units?.some(u => u.index === Number(idx)));
    const globalEditorsUnitInlineRow =
      maxInlineUnits > 0 &&
      unitKeys.length > 0 &&
      unitKeys.length <= maxInlineUnits &&
      allGlobalUnitKeysResolved;

    const globalSaEditorsCombined = html`
      <div class="tool-section tool-section--vn-sa-editors-combined">
        <div class="vn-sa-editors-split">
          <div class="vn-sa-editors-col vn-sa-editors-col--agents">
            <div class="tool-section-header-row">
              <h3>
                <sl-icon library="material" name="groups" class="tool-section-icon"></sl-icon>
                ${getCopy("special-agents")}
              </h3>
              ${this._canWriteDefinitions
                ? this.vnEditIconButton(getCopy("edit-special-agents"), () => {
                    this.editGlobalSpecialAgentsOpen = true;
                  })
                : ""}
            </div>
            <div class="tool-special-agents-fields">
              ${this.renderSpecialAgentRows(
                ld?.special_agents,
                ld?.additional_special_agents ?? [],
                getCopy("hot-reserve")
              )}
            </div>
          </div>
          <div class="vn-sa-editors-col vn-sa-editors-col--editors">
            <div class="tool-section-header-row">
              <h3>
                <sl-icon library="material" name="groups" class="tool-section-icon"></sl-icon>
                ${getCopy("editors")}
              </h3>
            </div>
            <p class="tool-section-lede">${getCopy("global-editors-na")}</p>
          </div>
        </div>
      </div>
    `;
    const globalUnitsInlineRail = html`
      <div class="vn-editors-unit-row vn-editors-unit-row--units-only">
        <div class="tool-section tool-section--vn-unit-inline">
          <h3>
            <sl-icon library="material" name="list_alt" class="tool-section-icon"></sl-icon>
            ${unitKeys.length === 1 ? getCopy("unit") : getCopy("units")}
          </h3>
          <div class="service-units-list-tool service-units-list-tool--inline">
            ${this.renderUnitCards(unitKeys, units, unitIssuers)}
          </div>
          ${this.renderOtherUnitIssuers(unitKeys, units, unitIssuers)}
        </div>
      </div>
    `;
    const globalUnitsFullSpan = html`
      <div class="tool-section tool-section--vn-units-span">
        <h3>
          <sl-icon library="material" name="list_alt" class="tool-section-icon"></sl-icon>
          ${unitKeys.length === 1 ? getCopy("unit") : getCopy("units")}
        </h3>
        <div class="service-units-list-tool">
          ${units?.length > 0 && unitKeys.length > 0
            ? this.renderUnitCards(unitKeys, units, unitIssuers)
            : html`<p class="tool-section-lede">${getCopy("no-service-units")}</p>`}
        </div>
        ${this.renderOtherUnitIssuers(unitKeys, units, unitIssuers)}
      </div>
    `;

    return html`
      ${this.renderPendingNotice(ld?.effective_start_date, "network")}
      <div class="vn-global-panel-grid fade-in-content">
        <div class="tool-section tool-section--vn-basic-info">
          <h3>
            <sl-icon library="material" name="settings" class="tool-section-icon"></sl-icon>
            ${getCopy("basic-info")}
          </h3>
          <div class="vn-basic-info-layout">
            <div class="vn-basic-info-row">
              <div class="vn-basic-info-group">
                <div class="tool-info-block">
                  <div class="info-item">
                    <strong>${getCopy("name")}:</strong>
                    <span>${getCopy("global-network")}</span>
                  </div>
                  <div class="info-item">
                    <strong>${getCopy("short-code")}:</strong>
                    <span>GLOBAL</span>
                  </div>
                  <div class="info-item">
                    <strong>${getCopy("global-definition-id")}:</strong>
                    ${this.renderHash(g.id)}
                  </div>
                </div>
              </div>
              <div class="vn-basic-info-group">
                <div class="tool-info-block">
                  ${ld?.effective_start_date != null
                    ? html`
                        <div class="info-item">
                          <strong>${getCopy("effective-start")}:</strong>
                          ${this.renderDefinitionDate(ld.effective_start_date)}
                        </div>
                        <div class="info-item">
                          <strong>${getCopy("expiration")}:</strong>
                          ${this.renderDefinitionDate(ld.expiration_date)}
                        </div>
                      `
                    : ""}
                </div>
              </div>
            </div>
            <div class="vn-basic-info-group vn-basic-info-group--full">
              <div class="tool-info-block">
                <div class="info-item">
                  <strong>${getCopy("pricing-oracle")}:</strong>
                  ${pricingOracle
                    ? this.renderAgent(encodeHashToBase64(pricingOracle))
                    : html`<span>${getCopy("none")}</span>`}
                </div>
                <div class="info-item">
                  <strong>${getCopy("unit-recovery")}:</strong>
                  ${g.unit_recovery
                    ? this.renderAgent(g.unit_recovery.agent)
                    : html`<span>${getCopy("none")}</span>`}
                </div>
              </div>
            </div>
          </div>
        </div>

        ${globalEditorsUnitInlineRow
          ? html`<div class="vn-right-rail-stack">
              ${globalSaEditorsCombined}${globalUnitsInlineRail}
            </div>`
          : html`${globalSaEditorsCombined}${globalUnitsFullSpan}`}

        <div class="tool-section tool-section--grid-full-width">
          <h3>
            <sl-icon library="material" name="list_alt" class="tool-section-icon"></sl-icon>
            ${getCopy("core-agreements")}
          </h3>
          <table class="agreements-table">
            <thead>
              <tr>
                <th>${getCopy("type")}</th>
                <th>${getCopy("enforced-agreement")}</th>
                <th>${getCopy("upcoming-agreements")}</th>
              </tr>
            </thead>
            <tbody>
              ${globalAgreementSlots(g).map(slot => this.renderAgreementRow("global", slot))}
            </tbody>
          </table>
        </div>
        ${this.renderFeesCard(g.system_rave_agreements?.compute_transaction_fee, units)}
        ${this._isAdminMode || this.unytStore.boot.get().isProgenitor
          ? this.renderMigrationCard(g.migration)
          : ""}
      </div>
      <edit-special-agents
        globalLane
        .isOpen=${this.editGlobalSpecialAgentsOpen}
        .draft=${ld?.special_agents || {
          bridging_agent: { pub_key: "", address_book_data: {} },
          ops_accounts: [],
        }}
        @close=${() => {
          this.editGlobalSpecialAgentsOpen = false;
        }}
        @save=${async (e: CustomEvent) => {
          const updatedSpecialAgents = e.detail;
          this.editGlobalSpecialAgentsOpen = false;
          try {
            const globalDef = {
              lane_def: {
                ...ld,
                special_agents: updatedSpecialAgents,
                rave_agreements: await agreementsForBridgingAgent(
                  ld.rave_agreements,
                  updatedSpecialAgents.bridging_agent.pub_key
                ),
              },
              oracles: g.oracles,
              system_rave_agreements: g.system_rave_agreements,
              unit_recovery: g.unit_recovery,
            };
            await globalDefinitionService.initializeGlobalDefinition(globalDef);
            this.globalDefinition = await globalDefinitionService.getLatestGlobalDefinition();
            this.changeIsPending("The network", ld?.expiration_date);
          } catch (err: any) {
            console.error("Error updating global special agents:", err);
            this.showError(err);
          }
        }}
      >
      </edit-special-agents>
    `;
  }

  private renderLaneNetworkPanel(
    lane: LaneResponse,
    units: UnitDetail[],
    globalUnitsResult: AsyncResult<UnitDetail[]>
  ) {
    // Guard the client deref: the panel can render while disconnected, and a
    // non-null assertion on a null client would crash the whole render.
    const myPubKeyB64 = connectionService.client?.myPubKey
      ? (connectionService.myPubKeyB64 ?? "")
      : null;
    const canEditLane =
      this._isAdminMode &&
      !!myPubKeyB64 &&
      lane.basic_properties.lane_editors.includes(myPubKeyB64);
    // get_all_lane answers no definition for a lane whose definition it cannot read.
    const definition = lane.definition as LaneDefinition | null;
    const canWriteDefinition = this._canWriteDefinitions && !!definition;
    const unitIssuers = definition?.special_agents?.unit_issuers ?? {};
    const laneServiceUnits = lane?.definition?.service_units;
    const laneUnitIndices = laneServiceUnits
      ? laneServiceUnits instanceof Map
        ? Array.from(laneServiceUnits.keys())
        : Object.keys(laneServiceUnits)
      : [];
    const maxInlineUnitsLane = this.maxServiceUnitsFitInlineColumn(this._vnLayoutInnerWidth);
    const laneEditorsUnitInlineRow =
      maxInlineUnitsLane > 0 &&
      laneUnitIndices.length > 0 &&
      laneUnitIndices.length <= maxInlineUnitsLane &&
      (globalUnitsResult.status === "pending" ||
        laneUnitIndices.every((idx: string) => units.some(u => u.index === Number(idx))));

    const laneSaEditorsCombined = html`
      <div class="tool-section tool-section--vn-sa-editors-combined">
        <div class="vn-sa-editors-split">
          <div class="vn-sa-editors-col vn-sa-editors-col--agents">
            <div class="tool-section-header-row">
              <h3>
                <sl-icon library="material" name="groups" class="tool-section-icon"></sl-icon>
                ${getCopy("special-agents")}
              </h3>
              ${canWriteDefinition
                ? this.vnEditIconButton(getCopy("edit-special-agents"), () => {
                    this.editSpecialAgentsOpen = true;
                  })
                : ""}
            </div>
            <div class="tool-special-agents-fields">
              ${definition
                ? this.renderSpecialAgentRows(
                    definition.special_agents,
                    definition.additional_special_agents ?? [],
                    getCopy("reserver")
                  )
                : html`<p class="tool-section-lede">${getCopy("unavailable")}</p>`}
            </div>
          </div>
          <div class="vn-sa-editors-col vn-sa-editors-col--editors">
            <div class="tool-section-header-row">
              <h3>
                <sl-icon library="material" name="groups" class="tool-section-icon"></sl-icon>
                ${getCopy("editors")}
              </h3>
              ${canEditLane
                ? this.vnEditIconButton(getCopy("edit-lane-editors"), () => {
                    this.editEditorsOpen = true;
                  })
                : ""}
            </div>
            <div class="vn-lane-editors">
              ${(lane.basic_properties.lane_editors || []).map(
                (agentPubKey: AgentPubKeyB64) => html`
                  <contact-label theme="dark" hideRole pubkey=${agentPubKey}></contact-label>
                `
              )}
            </div>
          </div>
        </div>
      </div>
    `;
    const laneUnitsInlineRail = html`
      <div class="vn-editors-unit-row vn-editors-unit-row--units-only">
        <div class="tool-section tool-section--vn-unit-inline">
          <div class="tool-section-header-row">
            <h3>
              <sl-icon library="material" name="list_alt" class="tool-section-icon"></sl-icon>
              ${laneUnitIndices.length === 1 ? getCopy("unit") : getCopy("units")}
            </h3>
            ${canWriteDefinition
              ? this.vnEditIconButton(getCopy("edit-units"), () => {
                  this.editUnitsOpen = true;
                })
              : ""}
          </div>
          <div class="service-units-list-tool service-units-list-tool--inline">
            ${globalUnitsResult.status === "pending"
              ? html`<div class="loading-container"><sl-spinner></sl-spinner></div>`
              : laneUnitIndices.length === 0
                ? html`<p class="tool-section-lede">${getCopy("no-service-units")}</p>`
                : this.renderUnitCards(laneUnitIndices, units, unitIssuers)}
          </div>
          ${this.renderOtherUnitIssuers(laneUnitIndices, units, unitIssuers)}
        </div>
      </div>
    `;
    const laneUnitsFullSpan = html`
      <div class="tool-section tool-section--vn-units-span">
        <div class="tool-section-header-row">
          <h3>
            <sl-icon library="material" name="list_alt" class="tool-section-icon"></sl-icon>
            ${laneUnitIndices.length === 1 ? getCopy("unit") : getCopy("units")}
          </h3>
          ${canWriteDefinition
            ? this.vnEditIconButton(getCopy("edit-units"), () => {
                this.editUnitsOpen = true;
              })
            : ""}
        </div>
        <div class="service-units-list-tool">
          ${globalUnitsResult.status === "pending"
            ? html`<div class="loading-container"><sl-spinner></sl-spinner></div>`
            : laneUnitIndices.length === 0
              ? html`<p class="tool-section-lede">${getCopy("no-service-units")}</p>`
              : this.renderUnitCards(laneUnitIndices, units, unitIssuers)}
        </div>
        ${this.renderOtherUnitIssuers(laneUnitIndices, units, unitIssuers)}
      </div>
    `;
    const webAddressHref = linkableWebAddress(lane.basic_properties.url);

    return html`
      ${definition
        ? this.renderPendingNotice(definition.effective_start_date, "lane")
        : this.renderPanelNotice(
            "vn-unreadable-notice",
            "warning",
            getCopy("lane-definition-unreadable")
          )}
      <div class="vn-global-panel-grid fade-in-content">
        <div class="tool-section tool-section--vn-basic-info">
          <div class="tool-section-header-row">
            <h3>
              <sl-icon library="material" name="settings" class="tool-section-icon"></sl-icon>
              ${getCopy("basic-info")}
            </h3>
            ${canEditLane
              ? this.vnEditIconButton(getCopy("edit-basic-info"), () => {
                  this.editBasicOpen = true;
                })
              : ""}
          </div>
          <div class="vn-basic-info-layout">
            <div class="vn-basic-info-row">
              <div class="vn-basic-info-group">
                <div class="tool-info-block">
                  <div class="info-item">
                    <strong>${getCopy("name")}:</strong>
                    <span>${lane.basic_properties.name || EMPTY_VALUE}</span>
                  </div>
                  <div class="info-item">
                    <strong>${getCopy("short-code")}:</strong>
                    <span>${lane.basic_properties.abbreviation || EMPTY_VALUE}</span>
                  </div>
                  ${lane.definition?.definition_hash
                    ? html`
                        <div class="info-item">
                          <strong>Definition ID:</strong>
                          <sl-tooltip
                            content=${lane.definition.definition_hash}
                            placement="top"
                            hoist
                          >
                            <span class="definition-hash">
                              <identicon-component
                                pubkey=${lane.definition.definition_hash}
                                size="20"
                                shape="square"
                              ></identicon-component>
                              ${truncateHash(lane.definition.definition_hash)}
                            </span>
                          </sl-tooltip>
                        </div>
                      `
                    : ""}
                  <div class="info-item">
                    <strong>Network ID:</strong>
                    <sl-tooltip content=${lane.basic_properties.id} placement="top" hoist>
                      <span class="network-id">
                        <identicon-component
                          pubkey=${lane.basic_properties.id}
                          size="20"
                          shape="square"
                        ></identicon-component>
                        ${truncateHash(lane.basic_properties.id)}
                      </span>
                    </sl-tooltip>
                  </div>
                </div>
              </div>
              <div class="vn-basic-info-group">
                <div class="tool-info-block">
                  <div class="info-item">
                    <strong>${getCopy("project-web-address")}:</strong>
                    <span
                      >${webAddressHref
                        ? html`<a target="_blank" rel="noopener noreferrer" href=${webAddressHref}
                            >${lane.basic_properties.url}</a
                          >`
                        : lane.basic_properties.url?.trim() || EMPTY_VALUE}</span
                    >
                  </div>
                  <div class="info-item">
                    <strong>${getCopy("theme-color")}:</strong>
                    ${this.vnThemeColorDisplay(lane.basic_properties?.theme)}
                  </div>
                  ${definition
                    ? html`
                        <div class="info-item">
                          <strong>${getCopy("effective-start")}:</strong>
                          ${this.renderDefinitionDate(definition.effective_start_date)}
                        </div>
                        <div class="info-item">
                          <strong>${getCopy("expiration")}:</strong>
                          ${this.renderDefinitionDate(definition.expiration_date)}
                        </div>
                      `
                    : ""}
                </div>
              </div>
            </div>
            <div class="vn-basic-info-group vn-basic-info-group--full">
              <div class="tool-info-block">
                <div class="info-item">
                  <strong>${getCopy("description")}:</strong>
                  <span>${lane.basic_properties.description || EMPTY_VALUE}</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        ${laneEditorsUnitInlineRow
          ? html`<div class="vn-right-rail-stack">
              ${laneSaEditorsCombined}${laneUnitsInlineRail}
            </div>`
          : html`${laneSaEditorsCombined}${definition ? laneUnitsFullSpan : ""}`}
        ${definition
          ? html`
              <div class="tool-section tool-section--grid-full-width">
                <div class="tool-section-header-row">
                  <h3>
                    <sl-icon library="material" name="list_alt" class="tool-section-icon"></sl-icon>
                    ${getCopy("core-agreements")}
                  </h3>
                  ${canWriteDefinition
                    ? this.vnEditIconButton(getCopy("edit-core-agreements"), () => {
                        this.editAgreementsOpen = true;
                      })
                    : ""}
                </div>
                <table class="agreements-table">
                  <thead>
                    <tr>
                      <th>${getCopy("type")}</th>
                      <th>${getCopy("enforced-agreement")}</th>
                      <th>${getCopy("upcoming-agreements")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${laneAgreementSlots(definition).map(slot =>
                      this.renderAgreementRow(lane.basic_properties.id, slot)
                    )}
                  </tbody>
                </table>
              </div>
            `
          : ""}
      </div>
    `;
  }

  override render() {
    const lanesResult = this._hasConnected
      ? this.unytStore.lanes.get()
      : ({ status: "pending" } as AsyncResult<LaneResponse[]>);
    const globalUnitsResult = this._hasConnected
      ? this.unytStore.globalUnits.get()
      : ({ status: "pending" } as AsyncResult<UnitDetail[]>);

    const lanes = lanesResult.status === "completed" ? lanesResult.value : [];
    const units = globalUnitsResult.status === "completed" ? globalUnitsResult.value : [];

    return html`
      <div class="admin-page">
        <slot name="header"></slot>
        ${this.toastMessage
          ? html`<error-message
              .toastMessage=${this.toastMessage}
              .variant=${this.toastVariant}
              @error-dismissed=${() => (this.toastMessage = null)}
            ></error-message>`
          : ""}
        ${this.showLaneWizard
          ? html`
              <div class="wizard-container">
                <lane-wizard
                  @cancel=${() => (this.showLaneWizard = false)}
                  @completed=${this.handleLaneWizardCompleted}
                ></lane-wizard>
              </div>
            `
          : html`
              ${lanesResult.status === "pending"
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
                    <div class="fade-in-content">
                      <edit-basic
                        .client=${connectionService.client as any}
                        .isOpen=${this.editBasicOpen}
                        .draft=${lanes[this.activeTabIndex - 1]?.basic_properties}
                        @close=${() => {
                          this.editBasicOpen = false;
                        }}
                        @save=${async (e: CustomEvent) => {
                          const updatedBasicProperties = e.detail;
                          console.log("Updating basic properties:", updatedBasicProperties);
                          this.editBasicOpen = false;
                          try {
                            await laneService.updateLaneDefinition(updatedBasicProperties);
                            await this.updateUnits();
                            this.unytStore.lanes.refresh();
                            this.unytStore.globalUnits.refresh();
                          } catch (err: any) {
                            console.error("Error updating lane:", err);
                            this.showError(err);
                          }
                        }}
                      >
                      </edit-basic>
                      <edit-editors
                        .isOpen=${this.editEditorsOpen}
                        .draft=${lanes[this.activeTabIndex - 1]?.basic_properties?.lane_editors ||
                        []}
                        @close=${() => {
                          this.editEditorsOpen = false;
                        }}
                        @save=${async (e: CustomEvent) => {
                          const updatedEditors = e.detail;
                          console.log("Updating editors:", updatedEditors);
                          this.editEditorsOpen = false;
                          try {
                            await laneService.updateLaneDefinition({
                              ...lanes[this.activeTabIndex - 1]!.basic_properties,
                              lane_editors: updatedEditors,
                            });
                            this.unytStore.lanes.refresh();
                          } catch (err: any) {
                            console.error("Error updating lane:", err);
                            this.showError(err);
                          }
                        }}
                      >
                      </edit-editors>
                      <edit-units
                        .isOpen=${this.editUnitsOpen}
                        .draft=${lanes[this.activeTabIndex - 1]}
                        @close=${() => {
                          this.editUnitsOpen = false;
                        }}
                        @save=${async (e: CustomEvent) => {
                          const updatedBasicProperties = e.detail?.draft?.basic_properties;
                          console.log("Updating basic properties:", updatedBasicProperties);
                          this.editUnitsOpen = false;
                          try {
                            await laneService.updateLaneDefinition(updatedBasicProperties);
                            for (const unit of e.detail.old_service_units) {
                              await laneService.updateUnit(unit);
                            }
                            if (e.detail.new_service_units?.length > 0) {
                              await laneService.addUnitsToLane(
                                updatedBasicProperties.id,
                                e.detail.new_service_units
                              );
                            }
                            await this.updateUnits();
                            await this.unytStore.lanes.refresh();
                          } catch (err: any) {
                            console.error("Error updating lane units:", err);
                            this.showError(err);
                          }
                        }}
                      >
                      </edit-units>
                      <edit-agreements
                        .isOpen=${this.editAgreementsOpen}
                        .draft=${lanes[this.activeTabIndex - 1]?.definition?.rave_agreements || {
                          credit_limit_adjustment: null,
                          bridging_agreement: null,
                          proof_of_service: "",
                        }}
                        .laneAgreements=${this._availableLaneAgreements}
                        @close=${() => {
                          this.editAgreementsOpen = false;
                        }}
                        @save=${async (e: CustomEvent) => {
                          const updatedAgreements = e.detail;
                          this.editAgreementsOpen = false;
                          const lane = lanes[this.activeTabIndex - 1];
                          if (!lane) return;
                          try {
                            await laneService.updateLaneAgreements(lane, updatedAgreements);
                            this.changeIsPending("The lane", lane.definition?.expiration_date);
                          } catch (err: any) {
                            console.error("Error updating lane agreements:", err);
                            this.showError(err);
                            return;
                          }
                          // Clear cached enforced/upcoming agreements so they re-fetch
                          const laneId = lane.basic_properties.id;
                          for (const key of this.enforcedAgreements.keys()) {
                            if (key.startsWith(`${laneId}:`)) {
                              this.enforcedAgreements.delete(key);
                            }
                          }
                          for (const key of this.upcomingAgreements.keys()) {
                            if (key.startsWith(`${laneId}:`)) {
                              this.upcomingAgreements.delete(key);
                            }
                          }
                          this.unytStore.lanes.refresh();
                        }}
                      >
                      </edit-agreements>
                      <edit-special-agents
                        .isOpen=${this.editSpecialAgentsOpen}
                        .draft=${lanes[this.activeTabIndex - 1]?.definition?.special_agents || {
                          bridging_agent: { pub_key: "", address_book_data: {} },
                          ops_accounts: [],
                        }}
                        @close=${() => {
                          this.editSpecialAgentsOpen = false;
                        }}
                        @save=${async (e: CustomEvent) => {
                          const updatedSpecialAgents = e.detail;
                          this.editSpecialAgentsOpen = false;
                          const lane = lanes[this.activeTabIndex - 1];
                          if (!lane) return;
                          try {
                            await laneService.updateLaneSpecialAgents(lane, updatedSpecialAgents);
                            this.changeIsPending("The lane", lane.definition?.expiration_date);
                            this.unytStore.lanes.refresh();
                          } catch (err: any) {
                            console.error("Error updating lane special agents:", err);
                            this.showError(err);
                          }
                        }}
                      >
                      </edit-special-agents>
                      <div class="admin-tabs">
                        <nav class="admin-nav">
                          <div class="nav-tabs" role="tablist">
                            <button
                              type="button"
                              role="tab"
                              aria-selected=${this.activeTabIndex === 0 ? "true" : "false"}
                              class="tab ${this.activeTabIndex === 0 ? "active" : ""}"
                              @click=${() => this.handleTabChange(0)}
                            >
                              ${getCopy("global-network")}
                            </button>
                            ${lanes.map(
                              (lane, index) => html`
                                <button
                                  type="button"
                                  role="tab"
                                  aria-selected=${this.activeTabIndex === index + 1
                                    ? "true"
                                    : "false"}
                                  class="tab ${this.activeTabIndex === index + 1 ? "active" : ""}"
                                  @click=${() => this.handleTabChange(index + 1)}
                                >
                                  ${lane.basic_properties.name}
                                </button>
                              `
                            )}
                          </div>
                        </nav>

                        <div class="tab-panels">
                          ${this.activeTabIndex === 0
                            ? html`
                                <div class="tab-panel active" role="tabpanel">
                                  <div class="admin-network-tab-shell">
                                    ${this.globalDefinitionError
                                      ? html`<div class="empty-state" style="min-height: 200px;">
                                          ${this.globalDefinitionError}
                                        </div>`
                                      : !this.globalDefinition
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
                                            <div class="fade-in-content">
                                              ${this.renderGlobalPanel(
                                                this.globalDefinition!,
                                                units
                                              )}
                                            </div>
                                          `}
                                  </div>
                                </div>
                              `
                            : ""}
                          ${lanes.map((lane, index) =>
                            this.activeTabIndex === index + 1
                              ? html`
                                  <div class="tab-panel active" role="tabpanel">
                                    <div class="admin-network-tab-shell">
                                      <div class="fade-in-content">
                                        ${this.renderLaneNetworkPanel(
                                          lane,
                                          units,
                                          globalUnitsResult
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                `
                              : ""
                          )}
                        </div>
                      </div>
                    </div>
                  `}
            `}
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    css`
      a {
        color: var(--sl-color-primary-0);
      }

      identicon-component {
        flex-shrink: 0;
      }

      .identicon-outer {
        width: 40px;
      }

      sl-tab-panel {
        padding: 1rem 2rem;
        border: none;
      }

      sl-tab-group {
        --track-color: transparent;
      }

      sl-tab-group::part(nav) {
        border-bottom: none;
        padding-left: 2.2rem;
      }

      sl-tab-group::part(body) {
        border-radius: 8px;
        margin-top: 0;
      }

      sl-tab-panel::slot(base) {
        padding: 0;
      }

      .tab-content {
        display: flex;
        justify-content: center;
        flex-wrap: wrap;
        gap: 48px;
        margin-bottom: 24px;
        width: 100%;
      }

      .basic-and-editors-section {
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 32px;
        min-width: 300px;
        width: 100%;
      }

      .lane-editors {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: 8px;
        font-size: 16px;
        line-height: 1.2;
      }

      .tab-content > .info-section-outer:first-child {
        width: 100%;
      }

      .info-section-outer {
        display: flex;
        flex-direction: column;
        width: 100%;
        max-width: 1000px;
        margin: 0 auto 32px auto;
      }

      .side-by-side-row {
        display: flex;
        flex-direction: row;
        gap: 32px;
        width: 100%;
        max-width: 1000px;
        margin: 0 auto;
      }

      .side-by-side-row .info-section-outer {
        flex: 0 0 calc(50% - 16px);
        margin: 0;
        min-width: 0;
      }

      @media (max-width: 600px) {
        .side-by-side-row {
          flex-direction: column;
          gap: 32px;
        }

        .side-by-side-row .info-section-outer {
          flex: 1;
          width: 100%;
        }
      }

      .info-section {
        background-color: var(--sl-color-neutral-700);
        width: 100%;
        display: flex;
        flex-direction: column;
        justify-content: flex-start;
        gap: 16px;
        color: var(--sl-color-neutral-0);
        border-radius: 8px;
        padding: 24px;
        border: 1px solid var(--sl-color-neutral-600);
        box-sizing: border-box;
      }

      .info-row {
        display: flex;
        flex-direction: row;
        flex-wrap: wrap;
        gap: 32px;
        align-items: center;
      }

      .info-item {
        font-size: 16px;
        display: flex;
        align-items: flex-start;
        gap: 8px;
        line-height: 1.4;
        white-space: normal;
        word-break: break-word;
        font-weight: 300;
      }

      .info-item strong {
        color: var(--sl-color-neutral-300);
        font-weight: 700;
      }
      .network-id,
      .vn-hash {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        cursor: default;
        white-space: nowrap;
      }

      @media (max-width: 769px) {
        .info-item {
          font-size: 16px;
        }
        .info-row {
          gap: 16px;
        }
      }

      sl-tab[aria-selected="false"]::part(base) {
        color: var(--sl-color-neutral-0);
        font-weight: 500;
      }

      sl-tab[aria-selected="true"]::part(base) {
        color: var(--sl-color-primary-400);
        font-weight: 600;
      }

      sl-tab:hover::part(base) {
        color: var(--sl-color-primary-400);
      }

      sl-tab-group::part(active-tab-indicator) {
        border-bottom: solid var(--track-width) var(--sl-color-primary-400);
      }

      sl-button[variant="neutral"]::part(base) {
        background-color: var(--sl-color-neutral-500);
      }

      .admin-page {
        width: 100%;
        color: var(--sl-color-neutral-0);
        display: flex;
        flex-direction: column;
        flex: 1;
        min-height: 0;
        height: 100%;
        /* Match prototype / Build: no horizontal padding hack; bottom gap lives on .admin-tabs */
        padding: 0;
        box-sizing: border-box;
        overflow: hidden;
      }

      .admin-page > .fade-in-content {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }

      .admin-page > slot,
      .admin-page > error-message {
        flex-shrink: 0;
      }

      .admin-page > .loading-container {
        flex: 1;
        min-height: 0;
      }

      .admin-page .wizard-container {
        flex: 1;
        min-height: 0;
        overflow: auto;
      }

      .admin-nav {
        padding: 12px;
        margin: 0 1rem;
        background-color: var(--sl-color-neutral-900);
        border: 1px solid var(--sl-color-neutral-600);
        border-radius: 8px;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }

      /* Network tabs: shared shell (System + lane). Borderless; depth via shadow only. */
      .admin-network-tab-shell {
        max-width: none;
        width: 100%;
        margin: 0;
        box-sizing: border-box;
        background-color: var(--sl-color-neutral-800);
        border: 1px solid var(--sl-color-neutral-600);
        /* Match Build tab .two-column / breadcrumbs (8px) */
        border-radius: var(--unyt-dialog-panel-border-radius);
        padding: var(--sl-spacing-large);
        box-shadow:
          0 2px 4px rgba(0, 0, 0, 0.14),
          0 10px 28px rgba(0, 0, 0, 0.32);
        flex: 1;
      }

      .vn-panel-notice {
        display: flex;
        align-items: center;
        gap: var(--sl-spacing-small);
        margin: 0 0 var(--sl-spacing-large);
        font-size: 14px;
        line-height: 1.6;
        color: var(--sl-color-warning-600);
      }

      .vn-panel-notice sl-icon {
        flex-shrink: 0;
        font-size: 18px;
      }

      /* Shared grid + cards for renderGlobalPanel + renderLaneNetworkPanel */
      .vn-global-panel-grid {
        display: grid;
        /* Basic Info left; right column = SA+Editors (+ optional stacked Units); then Core full width */
        grid-template-columns: minmax(0, 1.08fr) minmax(0, 0.92fr);
        grid-auto-rows: min-content;
        align-items: stretch;
        gap: var(--sl-spacing-large);
        width: 100%;
        min-width: 0;
      }

      .vn-global-panel-grid .tool-section {
        background-color: var(--sl-color-neutral-700);
        border: none;
        border-radius: var(--sl-border-radius-medium);
        padding: var(--sl-spacing-large);
        box-shadow:
          0 2px 4px rgba(0, 0, 0, 0.12),
          0 8px 22px rgba(0, 0, 0, 0.28),
          inset 0 1px 0 rgba(255, 255, 255, 0.05);
        min-width: 0;
      }

      .vn-global-panel-grid .tool-section--vn-basic-info {
        grid-column: 1;
        grid-row: 1 / span 2;
        justify-self: stretch;
        align-self: stretch;
      }

      /* Inline units: one grid row; Basic Info stretches to match SA + Units stack height */
      .vn-global-panel-grid:has(> .vn-right-rail-stack) .tool-section--vn-basic-info {
        grid-row: 1;
        display: flex;
        flex-direction: column;
      }

      .vn-global-panel-grid:has(> .vn-right-rail-stack) .vn-basic-info-layout {
        flex: 1;
      }

      .vn-global-panel-grid > .vn-right-rail-stack {
        grid-column: 2;
        grid-row: 1;
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-large);
        min-width: 0;
        align-self: stretch;
      }

      .vn-basic-info-layout {
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-medium);
        min-width: 0;
      }

      .vn-basic-info-row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        gap: var(--sl-spacing-medium);
        align-items: stretch;
        min-width: 0;
      }

      /* Same surface as parent .tool-section (neutral-700); light lift like Prototype Automation nested panels */
      .vn-basic-info-group {
        background-color: var(--sl-color-neutral-800);
        border-radius: var(--sl-border-radius-medium);
        padding: var(--sl-spacing-medium) var(--sl-spacing-large);
        border: 1px solid var(--sl-color-neutral-600);
        box-shadow: 0 2px 10px rgba(0, 0, 0, 0.14);
        min-width: 0;
        box-sizing: border-box;
      }

      .vn-basic-info-group--full {
        width: 100%;
      }

      .vn-basic-info-group .tool-info-block {
        gap: var(--sl-spacing-small);
      }

      /*
       * Label + value on one row. Must beat .vn-global-panel-grid .tool-info-block .info-item
       * (flex + wrap + strong min-width) which appears later in this stylesheet — use higher specificity.
       */
      .vn-global-panel-grid .vn-basic-info-group .tool-info-block .info-item {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        column-gap: 12px;
        align-items: start;
        flex-wrap: unset;
      }

      .vn-global-panel-grid .vn-basic-info-group .tool-info-block .info-item strong {
        min-width: auto;
        flex: unset;
      }

      .vn-global-panel-grid .vn-basic-info-group .tool-info-block .info-item > :not(strong) {
        flex: unset;
        min-width: 0;
      }

      .vn-global-panel-grid .vn-basic-info-group .tool-info-block .info-item sl-tooltip {
        display: block;
        min-width: 0;
      }

      /* Special Agents + Editors: padding always; grid placement only as direct grid child */
      .vn-global-panel-grid .tool-section--vn-sa-editors-combined {
        padding: var(--sl-spacing-medium) var(--sl-spacing-large);
        box-sizing: border-box;
      }

      .vn-global-panel-grid > .tool-section--vn-sa-editors-combined {
        grid-column: 2;
        grid-row: 1 / span 2;
        justify-self: stretch;
        align-self: start;
      }

      .vn-global-panel-grid .vn-sa-editors-split {
        display: grid;
        /* ≥1440px: slightly wider Editors column */
        grid-template-columns: minmax(0, 6fr) minmax(0, 4fr);
        column-gap: 0;
        align-items: stretch;
        min-width: 0;
        min-height: 0;
      }

      @media screen and (max-width: 1439px) {
        .vn-global-panel-grid .vn-sa-editors-split {
          grid-template-columns: minmax(0, 7fr) minmax(0, 3fr);
        }
      }

      .vn-global-panel-grid .vn-sa-editors-col {
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 0.4rem;
      }

      /* Divider on agents side so it spans full row height (tallest column) */
      .vn-global-panel-grid .vn-sa-editors-col--agents {
        border-right: 1px solid rgba(255, 255, 255, 0.14);
        padding-right: var(--sl-spacing-large);
        box-sizing: border-box;
        container-type: inline-size;
        container-name: vn-sa-agents;
      }

      .vn-global-panel-grid .vn-sa-editors-col--editors {
        padding-left: var(--sl-spacing-medium);
        box-sizing: border-box;
      }

      /* Units-only row under combined card (replaces editors + units inline) */
      .vn-global-panel-grid .vn-editors-unit-row {
        grid-column: 2;
        grid-row: auto;
        display: flex;
        flex-direction: row;
        align-items: stretch;
        gap: var(--sl-spacing-large);
        min-width: 0;
      }

      .vn-global-panel-grid .vn-editors-unit-row--units-only .tool-section--vn-unit-inline {
        flex: 1;
        width: 100%;
        min-width: 0;
        padding: var(--sl-spacing-medium) var(--sl-spacing-small);
        box-sizing: border-box;
      }

      .vn-global-panel-grid
        .vn-editors-unit-row
        .tool-section--vn-unit-inline
        .tool-section-header-row {
        margin-bottom: var(--sl-spacing-small);
      }

      .vn-global-panel-grid .service-units-list-tool--inline {
        display: flex;
        flex-direction: row;
        flex-wrap: wrap;
        align-items: flex-start;
        justify-content: flex-start;
        gap: 12px;
        width: 100%;
        overflow-x: auto;
        min-width: 0;
      }

      .vn-global-panel-grid .tool-section--vn-sa-editors-combined .tool-section-header-row {
        margin-bottom: var(--sl-spacing-small);
      }

      .vn-global-panel-grid .tool-section--vn-sa-editors-combined h3,
      .vn-global-panel-grid .vn-editors-unit-row .tool-section--vn-unit-inline h3 {
        margin-bottom: var(--sl-spacing-small);
        font-size: 16px;
      }

      .vn-global-panel-grid
        .tool-section--vn-sa-editors-combined
        .tool-special-agents-fields
        .tool-subsection {
        margin-bottom: var(--sl-spacing-small);
      }

      .vn-global-panel-grid
        .tool-section--vn-sa-editors-combined
        .tool-special-agents-fields
        .tool-subsection:last-child {
        margin-bottom: 0;
      }

      .vn-global-panel-grid .tool-section--vn-units-span,
      .vn-global-panel-grid .tool-section--grid-full-width {
        grid-column: 1 / -1;
      }

      @media screen and (max-width: 1100px) {
        .vn-global-panel-grid {
          grid-template-columns: 1fr;
        }

        .vn-basic-info-row {
          grid-template-columns: 1fr;
        }

        .vn-global-panel-grid .tool-section--vn-basic-info {
          grid-column: 1;
          grid-row: auto;
        }

        .vn-global-panel-grid > .tool-section--vn-sa-editors-combined {
          grid-column: 1;
          grid-row: auto;
          padding: var(--sl-spacing-large);
          min-height: 0;
        }

        .vn-global-panel-grid > .vn-right-rail-stack {
          grid-column: 1;
          grid-row: auto;
        }

        .vn-global-panel-grid .vn-sa-editors-split {
          grid-template-columns: 1fr;
          row-gap: var(--sl-spacing-large);
        }

        .vn-global-panel-grid .vn-sa-editors-col--agents {
          border-right: none;
          padding-right: 0;
        }

        .vn-global-panel-grid .vn-sa-editors-col--editors {
          padding-left: 0;
          border-top: 1px solid rgba(255, 255, 255, 0.14);
          padding-top: var(--sl-spacing-large);
        }

        .vn-global-panel-grid .vn-editors-unit-row {
          grid-column: 1;
          grid-row: auto;
          flex-direction: column;
        }

        .vn-global-panel-grid .vn-editors-unit-row--units-only .tool-section--vn-unit-inline {
          flex: none;
          width: 100%;
          padding: var(--sl-spacing-large);
        }

        .vn-global-panel-grid .tool-section--vn-sa-editors-combined h3,
        .vn-global-panel-grid .vn-editors-unit-row .tool-section--vn-unit-inline h3 {
          font-size: 18px;
          margin-bottom: var(--sl-spacing-medium);
        }

        .vn-global-panel-grid .tool-section--vn-sa-editors-combined .tool-section-header-row,
        .vn-global-panel-grid
          .vn-editors-unit-row
          .tool-section--vn-unit-inline
          .tool-section-header-row {
          margin-bottom: var(--sl-spacing-medium);
        }

        .vn-global-panel-grid
          .tool-section--vn-sa-editors-combined
          .tool-special-agents-fields
          .tool-subsection {
          margin-bottom: var(--sl-spacing-medium);
        }
      }

      .vn-global-panel-grid .tool-section h3 {
        color: var(--sl-color-neutral-0);
        margin-top: 0;
        margin-bottom: var(--sl-spacing-medium);
        font-size: 18px;
        font-weight: 600;
        display: flex;
        align-items: center;
        gap: var(--sl-spacing-small);
      }

      .vn-global-panel-grid .tool-section-header-row {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: var(--sl-spacing-medium);
        flex-wrap: wrap;
        margin-bottom: var(--sl-spacing-medium);
      }

      .vn-global-panel-grid .tool-section-header-row h3 {
        margin-bottom: 0;
      }

      .vn-global-panel-grid .vn-header-edit-wrap {
        flex-shrink: 0;
        margin-top: -4px;
        margin-right: -8px;
        line-height: 0;
      }

      .vn-global-panel-grid .vn-header-edit-button {
        color: var(--sl-color-neutral-400);
      }

      .vn-global-panel-grid .vn-header-edit-button:hover,
      .vn-global-panel-grid .vn-header-edit-button:focus-visible {
        color: var(--sl-color-neutral-300);
      }

      .vn-global-panel-grid .vn-header-edit-button::part(label) {
        color: var(--sl-color-neutral-400);
      }

      .vn-global-panel-grid .vn-header-edit-button:hover::part(label),
      .vn-global-panel-grid .vn-header-edit-button:focus-visible::part(label) {
        color: var(--sl-color-neutral-300);
      }

      .vn-global-panel-grid .vn-header-edit-button::part(base) {
        padding: 0;
        border: 1px solid var(--sl-color-neutral-700);
        background-color: transparent;
      }

      .vn-global-panel-grid .vn-header-edit-button::part(base):hover,
      .vn-global-panel-grid .vn-header-edit-button::part(base):focus-visible {
        background-color: transparent;
      }

      .vn-global-panel-grid .tool-section-icon {
        font-size: 16px;
      }

      .vn-global-panel-grid .tool-section-lede {
        color: var(--sl-color-neutral-200);
        margin: 0;
        line-height: 1.6;
        font-size: 14px;
      }

      .vn-global-panel-grid .tool-info-block {
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-medium);
      }

      .vn-global-panel-grid .tool-info-block .info-item {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        gap: 12px;
        font-size: 14px;
        font-weight: 400;
        line-height: 1.6;
        color: var(--sl-color-neutral-200);
      }

      .vn-global-panel-grid .tool-info-block .info-item strong {
        font-weight: 400;
        flex: 0 0 auto;
        min-width: min(180px, 100%);
        color: var(--sl-color-neutral-200);
      }

      .vn-global-panel-grid .tool-info-block .info-item > :not(strong) {
        flex: 1 1 12rem;
        min-width: 0;
        overflow-wrap: anywhere;
        word-break: break-word;
      }

      .vn-global-panel-grid .tool-info-block .info-item sl-tooltip {
        display: block;
        min-width: 0;
      }

      .vn-global-panel-grid .tool-info-block .network-id,
      .vn-global-panel-grid .tool-info-block .definition-hash {
        overflow-wrap: anywhere;
        word-break: break-all;
      }

      .vn-global-panel-grid .vn-agent-list {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sl-spacing-x-small) var(--sl-spacing-medium);
      }

      .vn-global-panel-grid .vn-unit {
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-x-small);
        width: 120px;
      }

      .vn-global-panel-grid .vn-unit-issuers {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        font-size: 13px;
        color: var(--sl-color-neutral-200);
      }

      .vn-global-panel-grid .vn-unit-issuers--other {
        flex-direction: row;
        flex-wrap: wrap;
        gap: var(--sl-spacing-small);
        margin-top: var(--sl-spacing-medium);
      }

      .vn-global-panel-grid .vn-migration-table {
        margin-top: var(--sl-spacing-large);
      }

      .vn-global-panel-grid .vn-theme-color-value {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        min-width: 0;
      }

      .vn-global-panel-grid .vn-theme-color-swatch {
        display: inline-block;
        width: 14px;
        height: 14px;
        border-radius: 3px;
        border: 1px solid rgba(255, 255, 255, 0.28);
        flex-shrink: 0;
        box-sizing: border-box;
      }

      .vn-global-panel-grid .tool-special-agents-fields {
        --special-agents-label-width: min(16.5rem, 42%);
      }

      .vn-global-panel-grid .tool-special-agents-fields .tool-agent-inline {
        display: grid;
        grid-template-columns: minmax(0, var(--special-agents-label-width)) minmax(0, 1fr);
        align-items: start;
        column-gap: 12px;
        row-gap: var(--sl-spacing-x-small);
      }

      .vn-global-panel-grid .tool-special-agents-fields .tool-agent-inline-label {
        font-weight: 400;
        line-height: 1.6;
        min-width: 0;
        color: var(--sl-color-neutral-200);
      }

      .vn-global-panel-grid .tool-special-agents-fields .tool-agent-inline-sep {
        font-weight: 400;
        color: inherit;
      }

      .vn-global-panel-grid .tool-special-agents-fields .tool-agent-inline-value {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        min-width: 0;
        overflow-wrap: anywhere;
        word-break: break-word;
      }

      .vn-global-panel-grid .tool-subsection {
        margin-bottom: var(--sl-spacing-medium);
      }

      .vn-global-panel-grid .tool-subsection:last-child {
        margin-bottom: 0;
      }

      .vn-global-panel-grid .tool-stack {
        display: flex;
        flex-direction: column;
        gap: var(--sl-spacing-small);
      }

      .vn-global-panel-grid .tool-special-agents-fields .tool-stack {
        padding-left: calc(var(--special-agents-label-width) + 12px);
      }

      .vn-global-panel-grid .tool-ops-multiple-label {
        margin-bottom: var(--sl-spacing-small);
      }

      /*
       * Horizontal row for Bridging / Service infra / Ops. Container is only ~half the viewport
       * wide, so a 52rem nowrap threshold never fired; 11rem min-width per item forced a wrap.
       * Use nowrap + flex: 1 1 0; min-width: 0 so all three stay on one row; labels wrap inside.
       */
      @container vn-sa-agents (min-width: 36rem) {
        .tool-special-agents-fields {
          display: flex;
          flex-direction: row;
          align-items: flex-start;
          gap: var(--sl-spacing-medium);
        }

        .tool-special-agents-fields:not(:has(.tool-stack)) {
          flex-wrap: nowrap;
        }

        .tool-special-agents-fields:has(.tool-stack) {
          flex-wrap: wrap;
        }

        .tool-special-agents-fields > .tool-subsection {
          margin-bottom: 0;
        }

        .tool-special-agents-fields > .tool-subsection:not(:has(.tool-stack)) {
          flex: 1 1 0;
          min-width: 0;
        }

        .tool-special-agents-fields > .tool-subsection:not(:has(.tool-stack)) .tool-agent-inline {
          min-width: 0;
        }

        .tool-special-agents-fields > .tool-subsection:has(.tool-stack) {
          flex: 1 1 100%;
        }

        .tool-special-agents-fields .tool-stack {
          padding-left: 0;
          flex-direction: row;
          flex-wrap: wrap;
        }
      }

      .vn-global-panel-grid .service-units-list-tool {
        display: flex;
        flex-wrap: wrap;
        gap: 24px;
        width: 100%;
      }

      .vn-global-panel-grid .vn-lane-editors {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
      }

      .vn-global-panel-grid .agreements-table {
        border: none;
        box-shadow:
          0 1px 3px rgba(0, 0, 0, 0.1),
          0 4px 14px rgba(0, 0, 0, 0.2);
        table-layout: fixed;
        width: 100%;
      }

      .vn-global-panel-grid .agreements-table th {
        background: var(--unyt-build-left-panel-bg);
        border-right: 1px solid rgba(255, 255, 255, 0.06);
        border-bottom: 1px solid rgba(0, 0, 0, 0.2);
        overflow-wrap: anywhere;
        word-break: break-word;
      }

      .vn-global-panel-grid .agreements-table td {
        border-right: 1px solid rgba(255, 255, 255, 0.04);
        color: var(--sl-color-neutral-0);
        overflow-wrap: anywhere;
        word-break: break-word;
      }

      .vn-global-panel-grid .agreements-table th:last-child,
      .vn-global-panel-grid .agreements-table td:last-child {
        border-right: none;
      }

      .vn-global-panel-grid .agreements-table tr:not(:last-child) td {
        border-bottom: 1px solid rgba(255, 255, 255, 0.06);
      }

      .vn-global-panel-grid .agreements-table tbody tr {
        transition: background-color 0.15s ease;
      }

      .vn-global-panel-grid .agreements-table tbody tr:hover td {
        background-color: rgba(255, 255, 255, 0.08);
      }

      .vn-global-panel-grid .agreements-table .agreement-chip:hover {
        color: inherit;
      }

      @media screen and (max-width: 768px) {
        .vn-global-panel-grid .tool-special-agents-fields .tool-agent-inline {
          grid-template-columns: 1fr;
        }

        .vn-global-panel-grid .tool-special-agents-fields .tool-stack {
          padding-left: 0;
        }
      }

      .nav-tabs {
        display: flex;
        gap: 10px;
        align-items: center;
      }

      .tab {
        display: flex;
        align-items: center;
        padding: 6px 16px;
        background: none;
        border: none;
        border-radius: 0;
        font: inherit;
        cursor: pointer;
        transition: background-color 0.2s;
        font-size: 16px;
        color: var(--sl-input-background-color);
        font-weight: 400;
        gap: 8px;
      }

      .tab:hover {
        background-color: #52525b8c;
        border-radius: var(--sl-border-radius-small);
      }

      .tab.active {
        border-bottom: 1px solid var(--sl-color-neutral-500);
        color: var(--sl-color-neutral-0);
        font-weight: 590;
      }

      .tab:focus-visible,
      .agreement-link:focus-visible {
        outline: var(--sl-focus-ring);
        outline-offset: var(--sl-focus-ring-offset);
      }

      .wizard-container {
        display: flex;
        justify-content: center;
        align-items: center;
        flex: 1;
        width: 100%;
        min-height: 0;
      }

      :host {
        display: block;
        width: 100%;
        /* The app's ring colours fall under 3:1 on this page's neutral-700 cards. */
        --sl-focus-ring: var(--sl-focus-ring-style) var(--sl-focus-ring-width)
          var(--sl-color-primary-200);
      }

      .admin-tabs {
        /* Space below network shell (matches .prototype-content / Build .two-column bottom inset) */
        margin-bottom: 1rem;
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        /* Align tab content with .admin-nav (margin: 0 1rem) */
        gap: var(--sl-spacing-small);
        overflow: hidden;
      }

      sl-tab-group {
        --track-color: transparent;
        flex: 1;
        display: flex;
        flex-direction: column;
      }

      sl-tab-group::part(base) {
        flex: 1;
        display: flex;
        flex-direction: column;
      }

      sl-tab-group::part(body) {
        border-radius: 8px;
        margin-top: 0;
        flex: 1;
        display: flex;
        flex-direction: column;
      }

      .tab-panels {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }

      .tab-panel {
        display: none;
        padding: 0 1rem;
        height: 100%;
        min-height: 0;
        flex: 1;
        flex-direction: column;
        overflow: hidden;
      }

      .tab-panel.active {
        display: flex;
      }

      @media (max-width: 768px) {
        .tab-panel {
          padding: 0 1rem;
        }

        .admin-nav {
          padding: 12px 16px;
          flex-direction: column;
          gap: 12px;
          align-items: flex-start;
        }

        .nav-tabs {
          width: 100%;
          overflow-x: auto;
          padding-bottom: 4px;
        }
      }

      sl-tab-panel::part(base) {
        height: 100%;
        display: flex;
        flex-direction: column;
      }
      .section-title {
        font-size: 28px;
        font-weight: 600;
        margin-bottom: 24px;
        color: var(--sl-color-neutral-900);
      }
      .section-header {
        display: flex;
        align-items: center;
        gap: 12px;
        margin-bottom: 16px;
      }
      .section-header h3 {
        margin: 0;
      }
      .agreements-section {
        width: 100%;
        max-width: 1000px;
        margin: 0 auto;
        display: flex;
        flex-direction: column;
      }

      .agreements-section h3,
      .service-units-section h3 {
        margin-top: 0;
        margin-bottom: 16px;
        font-size: 20px;
        font-weight: 500;
      }
      .agreements-table {
        width: 100%;
        border-collapse: separate;
        border-spacing: 0;
        background: var(--sl-color-neutral-700);
        border-radius: 8px;
        overflow: hidden;
        margin-bottom: 0;
      }
      .agreements-table th,
      .agreements-table td {
        padding: 12px 16px;
        text-align: left;
      }
      .agreements-table th {
        background: var(--sl-color-neutral-600);
        font-weight: 600;
        font-size: 16px;
      }
      .agreements-table tr:not(:last-child) td {
        border-bottom: 1px solid var(--sl-color-neutral-600);
      }
      @media (max-width: 600px) {
        .agreements-table,
        .agreements-table tbody,
        .agreements-table tr,
        .agreements-table td {
          display: block;
        }
        .agreements-table,
        .vn-global-panel-grid .agreements-table {
          background: none;
          box-shadow: none;
          border-radius: 0;
        }
        .agreements-table thead {
          ${visuallyHidden}
        }
        .agreements-table tbody tr {
          background: var(--sl-color-neutral-800);
          border-radius: 8px;
          padding: 4px 12px;
        }
        .agreements-table tbody tr td:first-child {
          display: block;
          font-weight: 600;
        }
        .agreements-table tbody tr td:first-child::before {
          content: none;
        }
        .agreements-table tbody tr + tr {
          margin-top: 8px;
        }
        .agreements-table tbody tr td {
          display: grid;
          grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
          gap: 12px;
          align-items: center;
          padding: 8px 0;
        }
        .agreements-table tr td:not(:last-child) {
          border-bottom: 1px solid var(--sl-color-neutral-600);
        }
        .agreements-table tr td:last-child,
        .vn-global-panel-grid .agreements-table tr td:last-child {
          border-bottom: none;
        }
        .vn-global-panel-grid .agreements-table td {
          border-right: none;
        }
        .agreements-table td::before {
          content: attr(data-label);
          font-size: 12px;
          font-weight: 600;
          color: var(--sl-color-neutral-300);
        }
        .tab-panel {
          padding: 0 0.5rem;
        }
        .admin-network-tab-shell,
        .vn-global-panel-grid .tool-section {
          padding: var(--sl-spacing-medium);
        }
      }
      .agreement-chip {
        display: flex;
        gap: 4px;
      }
      .agreement-link {
        padding: 0;
        background: none;
        border: none;
        font: inherit;
        color: inherit;
        text-align: left;
        cursor: pointer;
      }
      .agreement-chip:hover {
        color: var(--sl-color-neutral-400);
      }
      .service-units-section {
        display: flex;
        gap: 24px;
      }
      .service-units-column > h4 {
        margin-top: 0;
      }
      .service-units-list {
        display: flex;
        gap: 24px;
        flex-wrap: wrap;
        justify-content: center;
        font-size: 16px;
      }
      .empty-state {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        min-height: 400px;
        color: var(--sl-color-neutral-0);
      }
      .empty-state .icon {
        font-size: 64px;
        margin-bottom: 16px;
      }
      .empty-title {
        font-size: 24px;
        font-weight: 600;
        margin-bottom: 8px;
      }
      .empty-desc {
        font-size: 16px;
        margin-bottom: 24px;
      }
      .loader-wrap {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        min-height: 300px;
        font-size: 1.2rem;
        color: var(--sl-color-neutral-700);
      }
    `,
    customStyles,
  ];
}
