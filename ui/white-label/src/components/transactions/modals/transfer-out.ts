import { AppClient, encodeHashToBase64 } from "@holochain/client";
import "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/input/input.js";
import "@shoelace-style/shoelace/dist/components/select/select.js";
import "@shoelace-style/shoelace/dist/components/option/option.js";
import "@shoelace-style/shoelace/dist/components/alert/alert.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/spinner/spinner.js";
import { getCopy } from "../../../copy/copy";
import { css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { Task } from "@lit/task";
import { sharedStyles } from "../../../styles/global-css";
import { customStyles } from "../../../styles/custom-css";
import { LiveLitElement, UnytStore } from "../../../services/client/signal-store/store";
import { globalDefinitionService } from "../../../services/components/global-definition-service";
import { laneService } from "../../../services/components/admin/lane-service";
import { agreementService } from "../../../services/components/agreement/agreement-service";
import { codeTemplateService } from "../../../services/components/code-template-service";
import { transactionService } from "../../../services/components/transaction-service";
import { connectionService } from "../../../services/client/connection-service";
import { migrationModeService } from "../../../services/migration-mode-service";
import {
  guardMigrationPaused,
  isMigrationRequired,
  renderMigrationPausedDialog,
} from "../shared/migration-paused";
import { handleSelectAwareRequestClose, selectStillOpen } from "../shared/dialog-close-request";
import { wizardModalStyles } from "../shared/wizard-modal-css";
import type { LaneResponse, UnitDetail } from "../../../types/lane";
import {
  extractErrorMessage,
  mayHaveCommitted,
  toToastMessage,
  addDecimalStrings,
  getUnitPrecision,
  unitByIndex,
} from "../../../utils/formatters";
import {
  beginParkedSpendAttempt,
  matchesParkedSpendAttempt,
  type ParkedSpendAttempt,
} from "../../../utils/transaction-helpers";
import { fireAndForget } from "../../../utils/fire-and-forget";
import { contactsDB } from "../../../services/db/contacts-db";
import { watchedTransactionsDB } from "../../../services/db/watched-transactions-db";
import type { BridgingAgreementUiProperties } from "../../../types/bridging";
import type { LedgerStatus } from "../../../types/transactions";
import type { UnitFee } from "../../../types/global";
import { chargeOn, maxSpendableWithFee, unitFeeFor } from "../../../utils/fees";
import { inferInfrastructure } from "../../../utils/validation";
import "../../dropdowns/select-contact";

interface BridgingAgreementOption {
  laneId: string;
  laneName: string;
  agreementId: string;
  agreementTitle: string;
  bridgingAgentPubkey: string;
  uiProperties: BridgingAgreementUiProperties;
  laneDefinitionHash: string | null;
}

@customElement("transfer-out")
export class TransferOut extends LiveLitElement {
  @property({ type: Object }) client!: AppClient;
  @property({ type: Boolean }) isOpen: boolean = false;
  @property() unytStore: UnytStore | null = null;
  @property({ type: Object }) prepopulatedData?: {
    laneId?: string;
    unitIndex?: number;
    amount?: string;
    withdrawToAddress?: string;
    withdrawContractAddress?: string;
  } | null = null;

  @state() private selectedUnitIndex: number | null = null;
  @state() private bridgeableUnitsMap: Map<number, BridgingAgreementOption[]> = new Map();
  @state()
  private bridgeableUnits: { index: number; name?: string; symbol?: string }[] = [];
  @state() private availableAgreements: BridgingAgreementOption[] = [];
  @state() private selectedAgreementIndex: number = 0;
  @state() private fromAmount: string = "0";
  @state() private withdrawToAddress: string = "";
  @state() private withdrawToAddressSaved: boolean = false;
  @state() private isLoading: boolean = false;
  @state() private isLoadingAgreement: boolean = false;
  @state() private toastMessage: [string, string] | null = null;
  @state() private isSelectOpen: boolean = false;
  /** null until the global definition has been read. Not knowing what a unit costs
   * is not the same as it costing nothing, and only one of them is safe to offer. */
  @state() private unitFees: UnitFee[] | null = null;

  private _contactSavedHandler = (e: Event) => {
    const pubkey = (e as CustomEvent<{ pubkey?: string }>).detail?.pubkey?.trim();
    if (pubkey) {
      this.withdrawToAddress = pubkey;
      this.withdrawToAddressSaved = true;
    }
  };

  override connectedCallback() {
    super.connectedCallback();
    document.addEventListener("contact-saved", this._contactSavedHandler);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("contact-saved", this._contactSavedHandler);
  }

  override willUpdate(changedProperties: Map<string, unknown>) {
    super.willUpdate(changedProperties);
    this.isSelectOpen = selectStillOpen(this.shadowRoot, this.isSelectOpen);
  }

  private _initTask = new Task(this, {
    args: () => [this.isOpen] as const,
    task: async ([isOpen]) => {
      if (!isOpen) return;
      await this.initializeModal();
    },
    autoRun: true,
  });

  // Reactive getter - reads from preloaded store
  private get lanes(): LaneResponse[] {
    const result = connectionService.unytStore?.lanes.get();
    return result?.status === "completed" ? (result.value as LaneResponse[]) : [];
  }

  private get ledgerStatus(): LedgerStatus | null {
    const result = connectionService.unytStore?.ledger.get();
    if (result?.status === "completed") {
      const ledgerArray = result.value as LedgerStatus[];
      return ledgerArray[0] || null;
    }
    return null;
  }

  private get creditLimit(): Record<string, string> | null {
    const result = connectionService.unytStore?.creditLimit.get();
    if (result?.status === "completed") {
      const value = result.value;
      if (Array.isArray(value) && value.length > 0) {
        return value[0] as unknown as Record<string, string>;
      } else if (value && typeof value === "object" && !Array.isArray(value)) {
        return value as Record<string, string>;
      }
    }
    return null;
  }

  private async initializeModal() {
    this.resetForm();
    this.isLoadingAgreement = true;

    try {
      // Build bridgeable units map (lanes, ledger, creditLimit are reactive getters from store)
      await this.loadBridgeableUnits();

      // Apply prepopulated data if available
      if (this.prepopulatedData) {
        // Preload unit and agreement selection if unitIndex is provided
        if (this.prepopulatedData.unitIndex !== undefined) {
          this.selectedUnitIndex = this.prepopulatedData.unitIndex;
          // Populate available agreements for the selected unit
          await this.handleUnitChange();

          // Find and select the agreement matching the laneId
          if (this.prepopulatedData.laneId && this.availableAgreements.length > 0) {
            const matchingAgreementIndex = this.availableAgreements.findIndex(
              agreement => agreement.laneId === this.prepopulatedData!.laneId
            );
            if (matchingAgreementIndex >= 0) {
              this.selectedAgreementIndex = matchingAgreementIndex;
            } else {
              // If no exact match, select the first available agreement
              this.selectedAgreementIndex = 0;
            }
          } else if (this.availableAgreements.length > 0) {
            // If no laneId specified, select the first available agreement
            this.selectedAgreementIndex = 0;
          }
        } else {
          // Don't auto-select unit - let user experience the wizard flow
          this.selectedUnitIndex = null;
          this.availableAgreements = [];
          this.selectedAgreementIndex = -1;
        }

        // Pre-fill amount and address
        if (this.prepopulatedData.amount) {
          this.fromAmount = this.prepopulatedData.amount;
        }
        if (this.prepopulatedData.withdrawToAddress) {
          this.withdrawToAddress = this.prepopulatedData.withdrawToAddress;
          // If prepopulated address is already in contacts, enable submit without re-selecting
          const trimmed = this.withdrawToAddress.trim();
          if (trimmed) {
            const existing = await contactsDB.getContact(trimmed);
            if (existing) {
              this.withdrawToAddressSaved = true;
            }
          }
        }
      } else {
        // Don't auto-select unit - let user experience the wizard flow
        this.selectedUnitIndex = null;
        this.availableAgreements = [];
        this.selectedAgreementIndex = -1;
      }
    } catch (error) {
      console.error("Error initializing modal:", error);
      this.showToast("error", extractErrorMessage(error));
    } finally {
      this.isLoadingAgreement = false;
    }
  }

  private async loadBridgeableUnits() {
    this.bridgeableUnitsMap.clear();
    this.bridgeableUnits = [];
    this.unitFees = null;
    const agreementsMap = new Map<number, BridgingAgreementOption[]>();

    try {
      const globalDef = await globalDefinitionService.getCurrentGlobalDefinition();
      const feeCompute = globalDef?.system_rave_agreements?.compute_transaction_fee;
      this.unitFees = Array.isArray(feeCompute?.unit_fees) ? feeCompute.unit_fees : null;
      const globalAgreementId = globalDef?.lane_def?.rave_agreements?.bridging_agreement;

      if (globalAgreementId) {
        const agreementOption = await this.loadAgreementOption(
          "global",
          "Global",
          globalAgreementId,
          globalDef?.lane_def?.special_agents?.bridging_agent?.pub_key ?? null,
          null
        );
        if (agreementOption) {
          const unitIndex = agreementOption.uiProperties?.transfer_out?.bridging_unit?.index ?? 0;
          if (!agreementsMap.has(unitIndex)) {
            agreementsMap.set(unitIndex, []);
          }
          agreementsMap.get(unitIndex)!.push(agreementOption);
        }
      }

      for (const lane of this.lanes) {
        const agreementOption = await this.loadLaneAgreementOption(lane);
        if (agreementOption) {
          const unitIndex = agreementOption.uiProperties?.transfer_out?.bridging_unit?.index ?? 0;
          if (!agreementsMap.has(unitIndex)) {
            agreementsMap.set(unitIndex, []);
          }
          agreementsMap.get(unitIndex)!.push(agreementOption);
        }
      }

      this.bridgeableUnitsMap = agreementsMap;
      // Build unit list from ui_properties.transfer_out.bridging_unit
      this.bridgeableUnits = Array.from(agreementsMap.entries())
        .map(([index, options]) => {
          const unit = options?.[0]?.uiProperties?.transfer_out?.bridging_unit;
          return {
            index,
            ...(unit?.name ? { name: unit.name } : {}),
            ...(unit?.symbol ? { symbol: unit.symbol } : {}),
          };
        })
        .sort((a, b) => a.index - b.index);
    } catch (error) {
      console.error("Error loading bridgeable units:", error);
      this.showToast("error", extractErrorMessage(error));
    }
  }

  /** A lane's bridge as its settings in force define it, so a lane whose edit is still
   * pending offers what is in force and a lane with nothing in force yet offers nothing. */
  private async loadLaneAgreementOption(
    newest: LaneResponse
  ): Promise<BridgingAgreementOption | null> {
    try {
      const lane = await laneService.laneInForce(newest);
      const agreementId = lane?.definition.rave_agreements?.bridging_agreement;
      if (!lane || !agreementId) return null;
      return await this.loadAgreementOption(
        lane.basic_properties.id,
        lane.basic_properties.name,
        agreementId,
        lane.definition.special_agents?.bridging_agent?.pub_key ?? null,
        lane.definition.definition_hash
      );
    } catch (error) {
      console.error(
        `Error reading the settings in force for ${newest.basic_properties.id}:`,
        error
      );
      return null;
    }
  }

  private async loadAgreementOption(
    laneId: string,
    laneName: string,
    agreementId: string,
    bridgingAgent: string | null,
    laneDefHash: string | null
  ): Promise<BridgingAgreementOption | null> {
    try {
      if (!bridgingAgent) {
        return null;
      }

      // Get agreement details
      const agreement = await agreementService.getAgreementSimple(agreementId);
      if (!agreement || !agreement.code_template_id) {
        return null;
      }

      // Get code template to access agreement_definition_input
      const codeTemplate = await codeTemplateService.getCodeTemplateSimple(
        agreement.code_template_id
      );
      if (!codeTemplate || !codeTemplate.agreement_definition_input) {
        return null;
      }

      // Extract ui_properties
      const uiProps = codeTemplate.agreement_definition_input.properties?.ui_properties;
      if (!uiProps) {
        return null;
      }

      return {
        laneId,
        laneName,
        agreementId,
        agreementTitle: agreement.title || laneName,
        bridgingAgentPubkey: bridgingAgent,
        uiProperties: uiProps.properties,
        laneDefinitionHash: laneDefHash,
      };
    } catch (error) {
      console.error(`Error loading agreement option for ${laneId}:`, error);
      return null;
    }
  }

  private async handleUnitChange() {
    if (this.selectedUnitIndex === null) {
      this.availableAgreements = [];
      this.selectedAgreementIndex = -1;
      return;
    }

    const agreements = this.bridgeableUnitsMap.get(this.selectedUnitIndex) || [];
    this.availableAgreements = agreements;
    // Don't auto-select agreement - let user experience the wizard flow
    this.selectedAgreementIndex = -1;
    this.fromAmount = "0";
  }

  private async handleUnitSelectChange(e: CustomEvent) {
    e.stopPropagation();
    e.preventDefault();
    const event = e as any;
    try {
      // Shoelace select: value is in event.target.value
      const selectElement = event.target;
      if (!selectElement) {
        return;
      }
      const value = selectElement.value || "";
      const unitIndex = parseInt(value);
      if (!isNaN(unitIndex) && unitIndex !== this.selectedUnitIndex) {
        this.selectedUnitIndex = unitIndex;
        await this.handleUnitChange();
      }
    } catch (error) {
      console.error("Error handling unit change:", error);
      this.showToast("error", extractErrorMessage(error));
    }
  }

  private handleAgreementChange(e: CustomEvent) {
    e.stopPropagation();
    e.preventDefault();
    const event = e as any;
    try {
      // Shoelace select: value is in event.target.value
      const selectElement = event.target;
      if (!selectElement) {
        return;
      }
      const value = selectElement.value || "";
      const agreementIndex = parseInt(value);
      if (!isNaN(agreementIndex)) {
        this.selectedAgreementIndex = agreementIndex;
      }
    } catch (error) {
      console.error("Error handling agreement change:", error);
      this.showToast("error", extractErrorMessage(error));
    }
  }

  private handleFromAmountChange(e: Event) {
    const input = e.target as HTMLInputElement;
    this.fromAmount = input.value;
  }

  private focusAmountInputValueWhenZero(e: Event) {
    const input = e.currentTarget as
      | (HTMLElement & { value?: string; input?: HTMLInputElement })
      | null;
    if (!input || input.value !== "0") return;
    this.fromAmount = "";
  }

  private handleMaxAmount() {
    if (this.selectedUnitIndex === null) {
      return;
    }

    const maxAmount = this.getMaxAmount(this.selectedUnitIndex);
    if (maxAmount === null) {
      this.showToast("error", "Could not read this network's fees. Try reopening this window.");
      return;
    }
    this.fromAmount = maxAmount;
  }

  private handleWithdrawToAddressChange(e: Event) {
    const input = e.target as HTMLInputElement;
    this.withdrawToAddress = input.value;
  }

  private resetForm() {
    this.fromAmount = "0";
    this.withdrawToAddress = "";
    this.withdrawToAddressSaved = false;
    this.toastMessage = null;
    this.selectedUnitIndex = null;
    this.selectedAgreementIndex = 0;
    this.availableAgreements = [];
    this.unitFees = null;
  }

  private showToast(variant: "success" | "error", message: string | false | [string, string]) {
    this.toastMessage = [variant, toToastMessage(message)];
  }

  /** The watch write is not awaited: the spend is already parked, so a watch-list failure
   * must not report a withdrawal that already left as failed and invite a second one.
   * `parked-spend-created` has to reach the parent before the close, which clears the
   * transfer-in request id that handler needs. `message` never reaches the screen: the close
   * nulls the toast in the same synchronous block. */
  private finishParkedSpend(id: string, message: string) {
    fireAndForget(watchedTransactionsDB.watchItem(id, "Bridging"), "watch parked spend");
    this.showToast("success", message);
    this.dispatchEvent(new CustomEvent("parked-spend-created", { bubbles: true, composed: true }));
    this._handleDialogClose();
  }

  private async handleTransfer() {
    if (migrationModeService.guardAction()) return;
    if (guardMigrationPaused("bridge")) return;
    // `?disabled` alone cannot hold this: Lit re-renders on a microtask and Shoelace's
    // button has no re-entry guard, so a second click lands before the attribute does.
    if (this.isLoading) return;
    if (!this.validateForm()) {
      return;
    }

    this.isLoading = true;

    let attempt: ParkedSpendAttempt | undefined;
    try {
      const selectedAgreement = this.availableAgreements[this.selectedAgreementIndex];
      if (!selectedAgreement) {
        throw new Error("No bridging network selected");
      }

      if (this.selectedUnitIndex === null) {
        throw new Error("No unit selected");
      }

      const withdrawContractAddress =
        this.prepopulatedData?.withdrawContractAddress ||
        selectedAgreement.uiProperties?.transfer_out?.contract_address ||
        "";

      const ctRoleId = selectedAgreement.uiProperties?.transfer_out?.ct_role_id || "withdrawer";

      const unitIndex = this.selectedUnitIndex;

      const amount: Record<string, string> = {
        [unitIndex.toString()]: this.fromAmount,
      };

      const spenderPayload = {
        withdraw_contract_address: withdrawContractAddress,
        withdraw_to_address: this.withdrawToAddress,
      };

      const laneDefinitions = selectedAgreement.laneDefinitionHash
        ? [selectedAgreement.laneDefinitionHash]
        : [];

      attempt = beginParkedSpendAttempt(
        selectedAgreement.agreementId,
        ctRoleId,
        this.withdrawToAddress,
        amount
      );

      const parkedSpendId = await transactionService.createParkedSpend(
        selectedAgreement.agreementId,
        selectedAgreement.bridgingAgentPubkey,
        ctRoleId,
        amount,
        spenderPayload,
        laneDefinitions
      );

      this.finishParkedSpend(parkedSpendId, "Transfer out initiated successfully");
    } catch (error) {
      if (attempt && mayHaveCommitted(error)) {
        const startedAttempt = attempt;
        this.showToast("error", getCopy("action-timeout-verifying"));

        // getHistorySafe swallows errors to an empty page, so the recheck below
        // never throws — no surrounding try/catch (it would be dead scaffolding).
        await new Promise(resolve => setTimeout(resolve, 5000));
        const historyResult = await transactionService.getHistorySafe({ per_page: 10 });
        const found = historyResult.items.find(tx => matchesParkedSpendAttempt(tx, startedAttempt));

        if (found) {
          this.finishParkedSpend(found.id, getCopy("action-timeout-verified"));
          return;
        }

        await new Promise(resolve => setTimeout(resolve, 30_000));
        const recheckResult = await transactionService.getHistorySafe({ per_page: 10 });
        const recheckFound = recheckResult.items.find(tx =>
          matchesParkedSpendAttempt(tx, startedAttempt)
        );

        if (recheckFound) {
          this.finishParkedSpend(recheckFound.id, getCopy("action-timeout-verified"));
          return;
        }

        this.showToast("error", getCopy("action-timeout-unverified-creation"));
      } else {
        console.error("Error creating parked spend:", error);
        this.showToast("error", extractErrorMessage(error));
      }
    } finally {
      this.isLoading = false;
    }
  }

  private validateForm(): boolean {
    const amount = parseFloat(this.fromAmount);
    if (!this.fromAmount || isNaN(amount) || amount <= 0) {
      this.showToast("error", "Please enter a valid amount greater than 0");
      return false;
    }
    if (!this.withdrawToAddress || this.withdrawToAddress.trim() === "") {
      this.showToast("error", "Please enter a withdrawal address");
      return false;
    }
    if (this.selectedUnitIndex === null) {
      this.showToast("error", "Please select a unit");
      return false;
    }
    if (this.selectedAgreementIndex < 0 || !this.availableAgreements[this.selectedAgreementIndex]) {
      this.showToast("error", "Please select a bridging network");
      return false;
    }
    return true;
  }

  private _handleDialogClose() {
    this.resetForm();
    this.dispatchEvent(new CustomEvent("close-dialog", { bubbles: true, composed: true }));
  }

  private getAvailableBalance(unitIndex: number): string {
    if (!this.ledgerStatus) {
      return "0";
    }
    return addDecimalStrings(
      this.ledgerStatus.balance[unitIndex.toString()] || "0",
      this.ledgerStatus.proposed_balance?.[unitIndex.toString()] || "0"
    );
  }

  private getCreditLimit(unitIndex: number): string {
    if (!this.creditLimit) {
      return "0";
    }
    return this.creditLimit[unitIndex.toString()] || "0";
  }

  private getMaxAmount(unitIndex: number): string | null {
    if (this.unitFees === null) return null;
    const totalStr = addDecimalStrings(
      this.getAvailableBalance(unitIndex),
      this.getCreditLimit(unitIndex)
    );
    const fee = unitFeeFor(this.unitFees, unitIndex, connectionService.myPubKeyB64);
    if (!fee) return totalStr;
    return maxSpendableWithFee(totalStr, fee, this.unitPrecision(unitIndex));
  }

  private feeOnAmount(unitIndex: number, amount: string): string | null {
    return chargeOn(this.unitFees ?? undefined, unitIndex, amount, connectionService.myPubKeyB64);
  }

  private unitPrecision(unitIndex: number): number | undefined {
    const result = connectionService.unytStore?.globalUnits.get();
    if (result?.status !== "completed") return undefined;
    return getUnitPrecision(unitByIndex(unitIndex, result.value as UnitDetail[]));
  }

  private getUnitDisplayName(unitIndex: number): string {
    const bridgeUnit = this.bridgeableUnits.find(u => u.index === unitIndex);
    if (bridgeUnit?.name && bridgeUnit?.symbol) {
      return `${bridgeUnit.name} (${bridgeUnit.symbol})`;
    }
    // Fallback display only (do not source list from global units)
    return `Unit ${unitIndex}`;
  }

  override render() {
    const bridgeableUnitIndices = this.bridgeableUnits.map(u => u.index);
    const selectedAgreement = this.availableAgreements[this.selectedAgreementIndex];
    const toName = selectedAgreement?.uiProperties?.transfer_out?.network_name || "";

    // Derived states for progressive enabling
    const canSelectAgreement = this.selectedUnitIndex !== null;
    const hasSelectedAgreement =
      this.selectedAgreementIndex >= 0 && this.availableAgreements.length > 0;
    const canEnterAmount = canSelectAgreement;
    const canEnterAddress = canSelectAgreement && hasSelectedAgreement;

    if (isMigrationRequired()) {
      return renderMigrationPausedDialog({
        open: this.isOpen,
        label: "Transfer Out",
        agent: "bridge",
        onClose: () => this._handleDialogClose(),
      });
    }

    return html`
      <sl-dialog
        ?open=${this.isOpen}
        @sl-request-close=${(e: CustomEvent) =>
          handleSelectAwareRequestClose(e, {
            shadowRoot: this.shadowRoot,
            isSelectOpen: this.isSelectOpen,
          })}
        @sl-hide=${this._handleDialogClose}
        style="--width: 600px;"
      >
        <div slot="label">
          <div>Transfer Out</div>
          <div class="modal-description">${getCopy("transfer-out-modal-desc")}</div>
        </div>
        ${this.toastMessage
          ? html`
              <sl-alert
                variant=${this.toastMessage[0]}
                open
                closable
                duration="5000"
                @sl-hide="${(e: Event) => e.stopPropagation()}"
                @sl-after-hide="${() => {
                  this.toastMessage = null;
                }}"
              >
                <sl-icon
                  slot="icon"
                  library="material"
                  name=${this.toastMessage[0] === "success" ? "check_circle" : "warning"}
                ></sl-icon>
                ${this.toastMessage[1]}
              </sl-alert>
            `
          : ""}
        ${this.isLoadingAgreement
          ? html`
              <div class="loading-container">
                <sl-spinner></sl-spinner>
                <p>Loading bridging networks.</p>
                <p>Get yourself a coffee, this could take a few minutes.</p>
              </div>
            `
          : html`
              <div class="form-content wizard-layout">
                ${bridgeableUnitIndices.length === 0
                  ? html`
                      <div class="inline-warning">
                        <sl-icon library="material" name="info"></sl-icon>
                        <span
                          >No bridgeable units found. Please ensure bridging networks are
                          configured.</span
                        >
                      </div>
                    `
                  : html`
                      <!-- Step 1: Unit Selection (Always Active) -->
                      <div class="wizard-section section-active">
                        <div class="form-group">
                          <label for="unit-select">Units to Transfer Out</label>
                          <sl-select
                            id="unit-select"
                            .value=${this.selectedUnitIndex?.toString() || ""}
                            @sl-change=${this.handleUnitSelectChange}
                            @sl-show=${(e: Event) => {
                              e.stopPropagation();
                              this.isSelectOpen = true;
                            }}
                            @sl-hide=${(e: Event) => {
                              e.stopPropagation();
                              this.isSelectOpen = false;
                            }}
                            ?disabled=${this.isLoading}
                          >
                            ${bridgeableUnitIndices.map(unitIndex => {
                              const displayName = this.getUnitDisplayName(unitIndex);
                              return html`
                                <sl-option value=${unitIndex.toString()}>
                                  ${displayName}
                                </sl-option>
                              `;
                            })}
                          </sl-select>
                        </div>
                      </div>

                      <!-- Step 2: Amount Input (Enabled when unit selected) -->
                      <div
                        class="wizard-section ${canEnterAmount
                          ? "section-active"
                          : "section-inactive"}"
                      >
                        <div class="form-group">
                          <label for="amount-input" class=${canEnterAmount ? "" : "field-disabled"}
                            >Amount</label
                          >
                          <div class="amount-input-group ${canEnterAmount ? "" : "field-disabled"}">
                            <sl-input
                              id="amount-input"
                              type="number"
                              step="any"
                              min="0"
                              .value=${this.fromAmount}
                              @sl-focus=${this.focusAmountInputValueWhenZero}
                              @click=${this.focusAmountInputValueWhenZero}
                              @sl-input=${this.handleFromAmountChange}
                              placeholder="0"
                              ?disabled=${!canEnterAmount || this.isLoading}
                            ></sl-input>
                            <sl-button
                              variant="default"
                              size="small"
                              @click=${this.handleMaxAmount}
                              ?disabled=${!canEnterAmount ||
                              this.isLoading ||
                              this.unitFees === null}
                              class="max-button"
                            >
                              Max
                            </sl-button>
                          </div>
                          ${canEnterAmount && this.selectedUnitIndex !== null
                            ? html`
                                <small class="form-text">
                                  Available: ${this.getAvailableBalance(this.selectedUnitIndex)}
                                  ${(() => {
                                    const creditLimit = this.getCreditLimit(this.selectedUnitIndex);
                                    if (parseFloat(creditLimit) > 0) {
                                      return html`<span class="credit-limit-display"
                                        >(<span class="credit-limit-plus">+</span>${creditLimit}
                                        credit)</span
                                      >`;
                                    }
                                    return "";
                                  })()}
                                  ${(() => {
                                    const charged = this.feeOnAmount(
                                      this.selectedUnitIndex!,
                                      this.fromAmount
                                    );
                                    return charged
                                      ? html`<span class="transfer-fee-display"
                                          >· fee ${charged}</span
                                        >`
                                      : "";
                                  })()}
                                </small>
                              `
                            : html`
                                <small class="form-text field-disabled"
                                  >Select a unit above to enter amount</small
                                >
                              `}
                        </div>
                      </div>

                      <!-- Step 3: Bridging Network Selection (Skeleton when no unit, Active when unit selected) -->
                      <div
                        class="wizard-section ${canSelectAgreement
                          ? "section-active"
                          : "section-inactive"}"
                      >
                        <div class="form-group">
                          <label for="agreement-select">Bridging Network</label>
                          ${!canSelectAgreement
                            ? html`
                                <div class="section-skeleton">
                                  <div class="skeleton-content">
                                    <sl-icon library="material" name="info"></sl-icon>
                                    <span
                                      >Select a unit above to see available bridging networks</span
                                    >
                                  </div>
                                </div>
                              `
                            : this.isLoadingAgreement
                              ? html`
                                  <div class="section-skeleton">
                                    <div class="skeleton-content">
                                      <sl-spinner style="font-size: 1rem;"></sl-spinner>
                                      <span>Loading bridging networks...</span>
                                    </div>
                                  </div>
                                `
                              : this.availableAgreements.length > 0
                                ? html`
                                    <sl-select
                                      id="agreement-select"
                                      .value=${this.selectedAgreementIndex >= 0
                                        ? this.selectedAgreementIndex.toString()
                                        : ""}
                                      placeholder="Select a bridging network"
                                      @sl-change=${this.handleAgreementChange}
                                      @sl-show=${(e: Event) => {
                                        e.stopPropagation();
                                        this.isSelectOpen = true;
                                      }}
                                      @sl-hide=${(e: Event) => {
                                        e.stopPropagation();
                                        this.isSelectOpen = false;
                                      }}
                                      ?disabled=${this.isLoading}
                                    >
                                      ${this.availableAgreements.map(
                                        (agreement, index) => html`
                                          <sl-option value=${index.toString()}>
                                            ${agreement.uiProperties?.transfer_out?.network_name ||
                                            "Unnamed network"}
                                          </sl-option>
                                        `
                                      )}
                                    </sl-select>
                                  `
                                : html`
                                    <div class="inline-warning">
                                      <sl-icon library="material" name="info"></sl-icon>
                                      <span>No bridging networks found for the selected unit.</span>
                                    </div>
                                  `}
                        </div>
                      </div>

                      <!-- Step 4: Address Input (Disabled until agreement selected) -->
                      <div
                        class="wizard-section ${canEnterAddress
                          ? "section-active"
                          : "section-inactive"}"
                      >
                        <div class="form-group">
                          <div
                            style="display: flex; justify-content: flex-start; align-items: center; gap: 8px;"
                          >
                            <label
                              for="withdraw-address"
                              class=${canEnterAddress ? "" : "field-disabled"}
                            >
                              ${canEnterAddress ? `${toName} Address` : "Network Address"}
                            </label>
                          </div>
                          ${canEnterAddress
                            ? html`
                                <small class="form-text"
                                  >Address on the ${toName} network where you want to receive the
                                  units</small
                                >
                              `
                            : html`
                                <small class="form-text field-disabled"
                                  >Select a bridging network above to enter address</small
                                >
                              `}
                          ${canEnterAddress
                            ? html`
                                <select-contact
                                  id="withdraw-address"
                                  .selectedPubkey=${this.withdrawToAddress}
                                  .hideMyContact=${true}
                                  .transferModalMode=${true}
                                  .filterByChain=${this.availableAgreements[
                                    this.selectedAgreementIndex
                                  ]?.uiProperties?.transfer_out?.network_name || null}
                                  .infrastructure=${inferInfrastructure(
                                    this.availableAgreements[this.selectedAgreementIndex]
                                      ?.uiProperties?.transfer_out?.network_name || ""
                                  )}
                                  .placeholder=${"Search contacts or enter an address"}
                                  @contact-selected=${(e: CustomEvent) => {
                                    this.withdrawToAddress = e.detail.pubkey || "";
                                    this.withdrawToAddressSaved = e.detail.isSaved || false;
                                  }}
                                  class=${canEnterAddress ? "" : "field-disabled"}
                                ></select-contact>
                              `
                            : html`
                                <sl-input
                                  id="withdraw-address"
                                  type="text"
                                  .value=${this.withdrawToAddress}
                                  @sl-input=${this.handleWithdrawToAddressChange}
                                  placeholder="Select a bridging network above"
                                  ?disabled=${true}
                                  class="field-disabled"
                                ></sl-input>
                              `}
                        </div>
                      </div>
                    `}
              </div>
            `}

        <div slot="footer" class="modal-footer">
          <sl-button
            variant="primary"
            @click=${this.handleTransfer}
            ?loading=${this.isLoading}
            ?disabled=${this.isLoading ||
            !this.fromAmount ||
            parseFloat(this.fromAmount) <= 0 ||
            !this.withdrawToAddress ||
            !this.withdrawToAddressSaved ||
            this.selectedUnitIndex === null ||
            this.selectedAgreementIndex < 0 ||
            !this.availableAgreements[this.selectedAgreementIndex] ||
            this.isLoadingAgreement ||
            this.withdrawToAddress ===
              (this.client?.myPubKey ? encodeHashToBase64(this.client.myPubKey) : "")}
          >
            <sl-icon slot="prefix" library="material" name="check"></sl-icon>
            Transfer
          </sl-button>
        </div>
      </sl-dialog>
    `;
  }

  static override styles = [
    sharedStyles,
    customStyles,
    wizardModalStyles,
    css`
      .loading-container {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        min-height: 460px;
        padding: 2rem;
        text-align: center;
      }

      .loading-container p:not(:last-child) {
        margin-bottom: 0;
      }

      .loading-container p + p {
        margin-top: var(--sl-spacing-x-small);
      }

      .unit-option-content {
        display: flex;
        flex-direction: column;
        align-items: center;
        padding: 1.5rem;
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border: 2px solid var(--sl-color-neutral-200);
        border-radius: var(--sl-border-radius-large);
        gap: 0.75rem;
        min-width: 0;
      }

      .from-box {
        border-color: var(--sl-color-danger-300);
      }

      .to-box {
        border-color: var(--sl-color-success-300);
      }

      .transfer-arrow {
        font-size: 2.5rem;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }

      .red-arrow {
        color: var(--sl-color-danger-600);
      }

      .green-arrow {
        color: var(--sl-color-success-600);
      }

      .transfer-amount {
        width: 100%;
        display: flex;
        justify-content: center;
        align-items: center;
        gap: 0.5rem;
        width: 100%;
      }

      .unit-name {
        flex-shrink: 0;
      }

      .unit-balances {
        display: flex;
        align-items: center;
        gap: 0.25rem;
        margin-left: auto;
      }

      .amount-display {
        padding: 0.75rem;
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border: 1px solid var(--sl-color-neutral-300);
        border-radius: var(--sl-border-radius-medium);
        font-size: 1.1rem;
        font-weight: 600;
        white-space: nowrap;
      }

      .balance-display {
        color: var(--sl-color-success-600);
        font-weight: 600;
        white-space: nowrap;
      }

      .credit-limit-display {
        margin-left: 0.25rem;
      }

      .credit-limit-plus {
        color: var(--sl-color-success-600);
        font-weight: 600;
      }

      .transfer-fee-display {
        margin-left: 0.25rem;
      }

      .section-skeleton {
        pointer-events: none;
        border: 2px dashed var(--sl-color-neutral-300);
        padding: 1rem;
        border-radius: var(--sl-border-radius-medium);
        background: var(--sl-color-neutral-50);
        display: flex;
        align-items: center;
        justify-content: left;
        min-height: 48px;
      }

      .skeleton-content {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        color: var(--sl-color-neutral-500);
        font-size: 0.875rem;
      }

      .skeleton-content sl-icon {
        font-size: 1.25rem;
      }

      @media (max-width: 768px) {
        .transfer-display {
          grid-template-columns: 1fr;
          gap: 1rem;
        }

        .transfer-arrow {
          display: none;
        }
      }
    `,
  ];
}
