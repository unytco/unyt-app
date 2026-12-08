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
import { migrationModeService } from "../../../services/migration-mode-service";
import {
  guardMigrationPaused,
  isMigrationRequired,
  renderMigrationPausedDialog,
} from "../shared/migration-paused";
import { handleSelectAwareRequestClose, selectStillOpen } from "../shared/dialog-close-request";
import { transactionService } from "../../../services/components/transaction-service";
import { connectionService } from "../../../services/client/connection-service";
import type { LaneResponse } from "../../../types/lane";
import { extractErrorMessage, isTimeoutError, toToastMessage } from "../../../utils/formatters";
import { validatePubkey, inferInfrastructure } from "../../../utils/validation";
import { isTauriContext } from "../../../utils/conts";
import { isWebUrl } from "../../../utils/open-external";
import { CopyController } from "../../../utils/copy-controller";
import type { BridgingAgreementUiProperties } from "../../../types/bridging";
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

interface BridgeableTransferInOption {
  agreement: BridgingAgreementOption;
  unitIndex: number;
  name?: string;
  symbol?: string;
}

@customElement("transfer-in")
export class TransferIn extends LiveLitElement {
  @property({ type: Object }) client!: AppClient;
  @property({ type: Boolean }) isOpen: boolean = false;
  @property() unytStore: UnytStore | null = null;

  @state() private bridgeableOptions: BridgeableTransferInOption[] = [];
  @state() private selectedOptionIndex: number = -1;
  @state() private toAmount: string = "0";
  @state() private withdrawerAddress: string = "";
  @state() private withdrawerAddressSaved: boolean = false;
  @state() private isLoading: boolean = false;
  @state() private isLoadingAgreement: boolean = false;
  @state() private toastMessage: [string, string] | null = null;
  @state() private transferSucceeded: boolean = false;
  @state() private successAmount: string = "0";
  @state() private successUnitSymbol: string = "";
  @state() private isSelectOpen: boolean = false;
  @state() private showBridgingConfirmation: boolean = false;
  @state() private bridgingLinkUrl: string = "";
  @state() private isOpeningBridgingLink: boolean = false;

  private _copy = new CopyController(this);

  private _contactSavedHandler = (e: Event) => {
    const pubkey = (e as CustomEvent<{ pubkey?: string }>).detail?.pubkey?.trim();
    if (pubkey) {
      this.withdrawerAddress = pubkey;
      this.withdrawerAddressSaved = true;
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

  private async initializeModal() {
    this.resetForm();
    this.isLoadingAgreement = true;

    try {
      await this.loadBridgeableUnits();
      this.selectedOptionIndex = -1;
    } catch (error) {
      console.error("Error initializing modal:", error);
      this.showToast("error", extractErrorMessage(error));
    } finally {
      this.isLoadingAgreement = false;
    }
  }

  private async loadBridgeableUnits() {
    const options: BridgeableTransferInOption[] = [];

    try {
      // Check global definition
      const globalDef = await globalDefinitionService.getCurrentGlobalDefinition();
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
          const bridgingUnit = agreementOption.uiProperties?.transfer_in?.bridging_unit;
          const unitIndex = bridgingUnit?.index;
          if (unitIndex !== undefined) {
            options.push({
              agreement: agreementOption,
              unitIndex,
              ...(bridgingUnit?.name ? { name: bridgingUnit.name } : {}),
              ...(bridgingUnit?.symbol ? { symbol: bridgingUnit.symbol } : {}),
            });
          }
        }
      }

      for (const lane of this.lanes) {
        const agreementOption = await this.loadLaneAgreementOption(lane);
        if (agreementOption) {
          const bridgingUnit = agreementOption.uiProperties?.transfer_in?.bridging_unit;
          const unitIndex = bridgingUnit?.index;
          if (unitIndex !== undefined) {
            options.push({
              agreement: agreementOption,
              unitIndex,
              ...(bridgingUnit?.name ? { name: bridgingUnit.name } : {}),
              ...(bridgingUnit?.symbol ? { symbol: bridgingUnit.symbol } : {}),
            });
          }
        }
      }

      this.bridgeableOptions = options.sort(
        (a, b) =>
          a.unitIndex - b.unitIndex ||
          (
            a.agreement.uiProperties?.transfer_in?.network_name ?? a.agreement.laneName
          ).localeCompare(
            b.agreement.uiProperties?.transfer_in?.network_name ?? b.agreement.laneName
          )
      );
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

  private handleOptionChange() {
    this.toAmount = "0";
  }

  private handleOptionSelectChange(e: CustomEvent) {
    e.stopPropagation();
    e.preventDefault();
    const event = e as any;
    try {
      const selectElement = event.target;
      if (!selectElement) {
        return;
      }
      const value = selectElement.value || "";
      const optionIndex = parseInt(value);
      if (!isNaN(optionIndex) && optionIndex >= 0 && optionIndex !== this.selectedOptionIndex) {
        this.selectedOptionIndex = optionIndex;
        this.handleOptionChange();
      }
    } catch (error) {
      console.error("Error handling option change:", error);
      this.showToast("error", extractErrorMessage(error));
    }
  }

  private handleAmountChange(e: Event) {
    const input = e.target as HTMLInputElement;
    this.toAmount = input.value;
  }

  private handleWithdrawerAddressChange(e: Event) {
    const input = e.target as HTMLInputElement;
    this.withdrawerAddress = input.value;
  }

  private resetForm() {
    this.toAmount = "0";
    this.withdrawerAddress = "";
    this.withdrawerAddressSaved = false;
    this.toastMessage = null;
    this.transferSucceeded = false;
    this.selectedOptionIndex = -1;
    this.successAmount = "0";
    this.successUnitSymbol = "";
    this.showBridgingConfirmation = false;
    this.bridgingLinkUrl = "";
    this._copy.clear();
  }

  private showToast(variant: "success" | "error", message: string | false | [string, string]) {
    this.toastMessage = [variant, toToastMessage(message)];
  }

  /** Step 1 of the SOURCE-BRIDGE path: prepare the external deposit link (the user's agent key
   * rides it) and offer it. This is a second way into the bridge, so it carries the same guards
   * as handleTransfer — the render gate alone would miss a `pending` that flips while the dialog
   * is open, and a prepopulated/programmatic entry never passes through the render at all. */
  private async handleInitializeTransfer() {
    if (migrationModeService.guardAction()) return;
    if (guardMigrationPaused("bridge")) return;
    const selectedOption = this.bridgeableOptions[this.selectedOptionIndex];
    const selectedAgreement = selectedOption?.agreement;
    if (!selectedAgreement) {
      this.showToast("error", "No bridging agreement selected");
      return;
    }

    const sourceBridgingLink = selectedAgreement.uiProperties?.transfer_in?.source_bridging_link;
    if (!sourceBridgingLink) {
      this.showToast("error", "Source bridging link not found");
      return;
    }
    if (!isWebUrl(sourceBridgingLink)) {
      this.showToast("error", getCopy("link-not-openable"));
      return;
    }

    try {
      const myPubKey = await this.getMyPubKey();

      const url = new URL(sourceBridgingLink);
      if (myPubKey) {
        url.searchParams.set("agent", myPubKey);
      } else {
        url.searchParams.set("agent", "");
      }

      this.bridgingLinkUrl = url.toString();
      this.showBridgingConfirmation = true;
    } catch (error) {
      console.error("Error preparing bridging link:", error);
      this.showToast("error", extractErrorMessage(error));
    }
  }

  /** Step 2: open that link. Guarded in its own right — a URL prepared before the migration
   * landed must not still be openable after it, and this is the step that actually sends the
   * user off to deposit against a bridge that is down. */
  private async handleProceedToBridgingLink() {
    if (migrationModeService.guardAction()) return;
    if (guardMigrationPaused("bridge")) return;
    if (!this.bridgingLinkUrl) return;
    // The shell plugin is imported dynamically, so a second click has that whole round
    // trip to land in, and lands on a deposit address. Deliberately not cleared by
    // `resetForm`: closing the dialog mid-open would hand the guard back while the open
    // is still running, and a reopened dialog could then open the address a second time.
    // The cost is that an `open` that never answers leaves Proceed disabled, which no
    // timeout bounds.
    if (this.isOpeningBridgingLink) return;
    this.isOpeningBridgingLink = true;

    try {
      if (isTauriContext()) {
        try {
          const { open } = await import("@tauri-apps/plugin-shell");
          await open(this.bridgingLinkUrl);
        } catch (error) {
          console.error("Failed to open URL in Tauri:", error);
          this.showToast("error", "Failed to open browser");
          return;
        }
      } else {
        window.open(this.bridgingLinkUrl, "_blank", "noopener");
      }

      this._handleDialogClose();
    } catch (err) {
      console.error("Failed to proceed to bridging link:", err);
    } finally {
      this.isOpeningBridgingLink = false;
    }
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

    try {
      const selectedOption = this.bridgeableOptions[this.selectedOptionIndex];
      const selectedAgreement = selectedOption?.agreement;
      if (!selectedAgreement) {
        throw new Error("No bridging agreement selected");
      }

      const unitIndex = selectedOption.unitIndex;

      // Contract address should match what the backend emits in the transfer_in_request signal.
      // New schema: transfer_in.contract_address (deposit contract address)
      const contractAddress = selectedAgreement.uiProperties?.transfer_in?.contract_address || "";

      // Get current user's pubkey for mirroring_agent_address
      const myPubKey = await this.getMyPubKey();
      if (!myPubKey) {
        throw new Error("Could not get current user's pubkey");
      }

      // Generate unique ID for transfer in request
      const id = `${Date.now()}_${myPubKey}`;

      // Create amount map - user enters amount they want to receive
      const amount: Record<string, string> = {
        [unitIndex.toString()]: this.toAmount,
      };

      // Extract bridging information from ui_properties.transfer_in
      // New schema: source_bridging_agent + source_dna_hash
      const sourceBridgingAgent =
        selectedAgreement.uiProperties?.transfer_in?.source_bridging_agent || "";
      const sourceDnaHash = selectedAgreement.uiProperties?.transfer_in?.source_dna_hash || "";

      // Store success view data
      this.successAmount = this.toAmount;
      this.successUnitSymbol =
        selectedAgreement.uiProperties?.transfer_in?.bridging_unit?.symbol || "";

      // Trigger transfer in request
      await transactionService.triggerTransferInRequest(
        id,
        myPubKey, // mirroring_agent_address: current user (receiving)
        this.withdrawerAddress, // source_agent_address: agent on source network
        amount,
        contractAddress,
        selectedAgreement.bridgingAgentPubkey, // mirroring_bridging_agent: bridging agent on current network
        sourceBridgingAgent, // source_bridging_agent: bridging agent on source network
        sourceDnaHash // source_dna_hash: DNA hash of source network
      );

      // Mark transfer as succeeded to show success view
      this.transferSucceeded = true;

      // Dispatch event for parent to refresh data
      this.dispatchEvent(
        new CustomEvent("transfer-in-requested", {
          bubbles: true,
          composed: true,
          detail: { unitSymbol: this.successUnitSymbol },
        })
      );
    } catch (error) {
      if (isTimeoutError(error)) {
        this.showToast("error", getCopy("action-timeout-unverified-creation"));
      } else {
        console.error("Error triggering transfer in request:", error);
        this.showToast("error", extractErrorMessage(error));
      }
    } finally {
      this.isLoading = false;
    }
  }

  private async getMyPubKey(): Promise<string | null> {
    try {
      if (this.client) {
        return this.client?.myPubKey ? encodeHashToBase64(this.client.myPubKey) : "";
      }
      // Fallback: try to get from connectionService
      if (connectionService.client?.myPubKey) {
        return connectionService.myPubKeyB64 ?? "";
      }
      return null;
    } catch (error) {
      console.error("Error getting my pubkey:", error);
      return null;
    }
  }

  private validateForm(): boolean {
    if (this.selectedOptionIndex < 0 || this.selectedOptionIndex >= this.bridgeableOptions.length) {
      this.showToast("error", "Please select a unit and bridging network");
      return false;
    }
    const selectedAgreement = this.bridgeableOptions[this.selectedOptionIndex]?.agreement;

    // Check if this is a blockchain bridging transaction (has source_bridging_link)
    const hasSourceBridgingLink =
      !!selectedAgreement?.uiProperties?.transfer_in?.source_bridging_link;

    // Skip amount/address validation for blockchain bridging transactions
    if (hasSourceBridgingLink) {
      return true;
    }

    // Regular transfer validation (when no source_bridging_link)
    const amount = parseFloat(this.toAmount);
    if (!this.toAmount || isNaN(amount) || amount <= 0) {
      this.showToast("error", "Please enter a valid amount greater than 0");
      return false;
    }
    if (!this.withdrawerAddress || this.withdrawerAddress.trim() === "") {
      this.showToast("error", "Please enter a withdrawer address");
      return false;
    }
    if (!validatePubkey(this.withdrawerAddress)) {
      this.showToast("error", "Please enter a valid agent pubkey for the withdrawer address");
      return false;
    }
    const contractAddress = selectedAgreement?.uiProperties?.transfer_in?.contract_address || "";
    if (!contractAddress) {
      this.showToast("error", "Contract address not found in agreement definition");
      return false;
    }
    const sourceBridgingAgent = selectedAgreement?.uiProperties?.transfer_in?.source_bridging_agent;
    if (!sourceBridgingAgent) {
      this.showToast("error", "Source bridging agent not found in agreement definition");
      return false;
    }
    const sourceDnaHash = selectedAgreement?.uiProperties?.transfer_in?.source_dna_hash;
    if (!sourceDnaHash) {
      this.showToast("error", "Source DNA hash not found in agreement definition");
      return false;
    }
    return true;
  }

  private _handleDialogClose() {
    this.resetForm();
    this.dispatchEvent(new CustomEvent("close-dialog", { bubbles: true, composed: true }));
  }

  private getOptionDisplayName(opt: BridgeableTransferInOption): string {
    const networkName =
      opt.agreement.uiProperties?.transfer_in?.network_name ?? opt.agreement.laneName;
    if (opt.name && opt.symbol) {
      return `${opt.name} (${opt.symbol}) on ${networkName}`;
    }
    return `Unit ${opt.unitIndex} on ${networkName}`;
  }

  override render() {
    if (isMigrationRequired()) {
      return renderMigrationPausedDialog({
        open: this.isOpen,
        label: "Transfer In",
        agent: "bridge",
        onClose: () => this._handleDialogClose(),
      });
    }

    const selectedOption = this.bridgeableOptions[this.selectedOptionIndex];
    const selectedAgreement = selectedOption?.agreement;
    const networkName = selectedAgreement?.uiProperties?.transfer_in?.network_name || "";

    const hasSelection =
      this.selectedOptionIndex >= 0 && this.selectedOptionIndex < this.bridgeableOptions.length;
    const canEnterAmount = hasSelection;
    const canEnterAddress = hasSelection;

    const hasSourceBridgingLink =
      !!selectedAgreement?.uiProperties?.transfer_in?.source_bridging_link;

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
          <div>Transfer In</div>
          <div class="modal-description">${getCopy("transfer-in-modal-desc")}</div>
        </div>
        ${this.toastMessage
          ? html`
              <sl-alert
                variant=${this.toastMessage[0]}
                open
                closable
                duration="10000"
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
        ${this.transferSucceeded
          ? html`
              <!-- Success View - Simplified to show only one amount -->
              <div style="text-align: center; padding: 2rem;">
                <sl-icon
                  name="check_circle"
                  library="material"
                  style="font-size: 4rem; color: var(--sl-color-success-600); margin-bottom: 1rem;"
                ></sl-icon>
                <h2 style="margin: 0 0 1rem 0;">Successfully requested a transfer</h2>

                <!-- Single Amount Display -->
                <div
                  style="margin-top: 2rem; padding: 1.5rem; background: var(--sl-color-neutral-50); border-radius: var(--sl-border-radius-large);"
                >
                  <div
                    style="font-size: 2rem; font-weight: 600; color: var(--sl-color-neutral-900);"
                  >
                    ${this.successAmount}
                    <span style="font-size: 1.5rem; color: var(--sl-color-neutral-700);"
                      >${this.successUnitSymbol}</span
                    >
                  </div>
                  <div
                    style="margin-top: 0.5rem; color: var(--sl-color-neutral-600); font-size: 0.875rem;"
                  >
                    You will receive this amount
                  </div>
                </div>

                <p style="margin-top: 2rem; color: var(--sl-color-neutral-600);">
                  You will need to continue the transfer on the ${this.successUnitSymbol} network
                </p>
              </div>
            `
          : this.showBridgingConfirmation
            ? html`
                <!-- Blockchain Bridging Confirmation View -->
                <div class="modal-notice">
                  <sl-icon name="info" library="material"></sl-icon>
                  <h2 style="margin: 0 0 1rem 0;">Proceed to the bridging link</h2>
                  <p>
                    Clicking proceed will leave the Unyt app and open a link in your default browser
                    where you will use your preferred wallet to sign the blockchain transfer
                    actions.
                  </p>
                </div>
              `
            : this.isLoadingAgreement
              ? html`
                  <div class="loading-container">
                    <sl-spinner></sl-spinner>
                    <p>Loading bridging agreements...</p>
                  </div>
                `
              : html`
                  <div class="form-content wizard-layout">
                    ${this.bridgeableOptions.length === 0
                      ? html`
                          <div class="inline-warning">
                            <sl-icon library="material" name="info"></sl-icon>
                            <span
                              >No bridgeable units found. Please ensure bridging agreements are
                              configured.</span
                            >
                          </div>
                        `
                      : html`
                          <!-- Step 1: Unit and Network Selection (Always Active) -->
                          <div class="wizard-section section-active">
                            <div class="form-group">
                              <label for="unit-select">Units to Transfer In</label>
                              <sl-select
                                id="unit-select"
                                .value=${this.selectedOptionIndex >= 0
                                  ? this.selectedOptionIndex.toString()
                                  : ""}
                                @sl-change=${this.handleOptionSelectChange}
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
                                ${this.bridgeableOptions.map(
                                  (opt, i) => html`
                                    <sl-option value=${i.toString()}>
                                      ${this.getOptionDisplayName(opt)}
                                    </sl-option>
                                  `
                                )}
                              </sl-select>
                            </div>
                          </div>

                          ${hasSelection
                            ? hasSourceBridgingLink
                              ? html`
                                  <!-- Blockchain Bridging Transaction Info -->
                                  <sl-alert variant="warning" open>
                                    <sl-icon slot="icon" library="material" name="info"></sl-icon>
                                    <strong>Important:</strong>
                                    <ul style="margin: 0.5rem 0 0 0; padding-left: 1.25rem;">
                                      <li>
                                        You will be redirected to a browser to complete this process
                                      </li>
                                      <li>You must confirm the transfer in MetaMask</li>
                                      <li>Processing is not instant -- this is expected</li>
                                    </ul>
                                  </sl-alert>
                                `
                              : html`
                                  <!-- Step 3: Amount Input (Only shown when no source_bridging_link) -->
                                  <div
                                    class="wizard-section ${canEnterAmount
                                      ? "section-active"
                                      : "section-inactive"}"
                                  >
                                    <div class="form-group">
                                      <label
                                        for="amount-input"
                                        class=${canEnterAmount ? "" : "field-disabled"}
                                        >Amount to Receive</label
                                      >
                                      ${canEnterAmount
                                        ? html`
                                            <small class="form-text"
                                              >Enter the amount you want to receive</small
                                            >
                                          `
                                        : html`
                                            <small class="form-text field-disabled"
                                              >Select a unit and network above to enter
                                              amount</small
                                            >
                                          `}
                                      <sl-input
                                        id="amount-input"
                                        type="number"
                                        step="any"
                                        min="0"
                                        .value=${this.toAmount}
                                        @sl-input=${this.handleAmountChange}
                                        placeholder="0"
                                        ?disabled=${!canEnterAmount || this.isLoading}
                                        class=${canEnterAmount ? "" : "field-disabled"}
                                      ></sl-input>
                                    </div>
                                  </div>

                                  <!-- Step 4: Withdrawer Address (Only shown when no source_bridging_link) -->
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
                                          for="withdrawer-address"
                                          class=${canEnterAddress ? "" : "field-disabled"}
                                        >
                                          ${canEnterAddress
                                            ? `${networkName} Address`
                                            : "Network Address"}
                                        </label>
                                      </div>
                                      ${canEnterAddress
                                        ? html`
                                            <small class="form-text"
                                              >Agent address on the ${networkName} where you will
                                              initiate the withdrawal</small
                                            >
                                          `
                                        : html`
                                            <small class="form-text field-disabled"
                                              >Select a unit and network above to enter
                                              address</small
                                            >
                                          `}
                                      ${canEnterAddress
                                        ? html`
                                            <select-contact
                                              id="withdrawer-address"
                                              .selectedPubkey=${this.withdrawerAddress}
                                              .hideMyContact=${true}
                                              .filterByChain=${this.bridgeableOptions[
                                                this.selectedOptionIndex
                                              ]?.agreement?.uiProperties?.transfer_in
                                                ?.network_name || null}
                                              .infrastructure=${inferInfrastructure(
                                                this.bridgeableOptions[this.selectedOptionIndex]
                                                  ?.agreement?.uiProperties?.transfer_in
                                                  ?.network_name || ""
                                              )}
                                              .transferModalMode=${true}
                                              .placeholder=${"Search contacts or enter an address"}
                                              @contact-selected=${(e: CustomEvent) => {
                                                this.withdrawerAddress = e.detail.pubkey || "";
                                                this.withdrawerAddressSaved =
                                                  e.detail.isSaved || false;
                                              }}
                                              class=${canEnterAddress ? "" : "field-disabled"}
                                            ></select-contact>
                                          `
                                        : html`
                                            <sl-input
                                              id="withdrawer-address"
                                              type="text"
                                              .value=${this.withdrawerAddress}
                                              @sl-input=${this.handleWithdrawerAddressChange}
                                              placeholder="Select a unit and network above"
                                              ?disabled=${true}
                                              class="field-disabled"
                                            ></sl-input>
                                          `}
                                    </div>
                                  </div>
                                `
                            : ""}
                        `}
                  </div>
                `}

        <div slot="footer" class="modal-footer">
          ${this.transferSucceeded
            ? html`
                <sl-button variant="primary" @click=${this._handleDialogClose}> Close </sl-button>
              `
            : this.showBridgingConfirmation
              ? html`
                  <sl-button
                    class="footer-start"
                    variant="neutral"
                    @click=${() => {
                      this.showBridgingConfirmation = false;
                      this.bridgingLinkUrl = "";
                      this._copy.clear();
                    }}
                  >
                    Back
                  </sl-button>
                  <sl-button
                    variant="default"
                    @click=${() =>
                      void this._copy.copy(this.bridgingLinkUrl, { context: "bridging link" })}
                  >
                    ${this._copy.copied ? getCopy("copied") : getCopy("copy-url")}
                    <sl-icon
                      slot="suffix"
                      library="material"
                      name=${this._copy.copied ? "check" : "content_copy"}
                    ></sl-icon>
                  </sl-button>
                  <sl-button
                    variant="primary"
                    @click=${this.handleProceedToBridgingLink}
                    ?loading=${this.isOpeningBridgingLink}
                    ?disabled=${this.isOpeningBridgingLink}
                  >
                    Proceed
                    <sl-icon slot="suffix" library="material" name="box-arrow-up-right"></sl-icon>
                  </sl-button>
                `
              : html`
                  ${hasSourceBridgingLink
                    ? html`
                        <sl-button
                          variant="primary"
                          @click=${this.handleInitializeTransfer}
                          ?disabled=${this.selectedOptionIndex < 0 ||
                          this.selectedOptionIndex >= this.bridgeableOptions.length ||
                          this.isLoadingAgreement}
                        >
                          Initialize Transfer
                        </sl-button>
                      `
                    : html`
                        <sl-button
                          variant="primary"
                          @click=${this.handleTransfer}
                          ?loading=${this.isLoading}
                          ?disabled=${this.isLoading ||
                          !this.toAmount ||
                          parseFloat(this.toAmount) <= 0 ||
                          !this.withdrawerAddress ||
                          !this.withdrawerAddressSaved ||
                          this.selectedOptionIndex < 0 ||
                          this.selectedOptionIndex >= this.bridgeableOptions.length ||
                          this.isLoadingAgreement ||
                          this.withdrawerAddress ===
                            (this.client?.myPubKey ? encodeHashToBase64(this.client.myPubKey) : "")}
                        >
                          Request Transfer
                        </sl-button>
                      `}
                `}
        </div>
      </sl-dialog>
    `;
  }

  static override styles = [
    sharedStyles,
    customStyles,
    css`
      sl-dialog::part(panel) {
        min-width: 700px;
        min-height: 420px;
        background: var(--gray-0);
        border-radius: 16px !important;
        box-shadow:
          0 8px 32px rgba(0, 0, 0, 0.08),
          0 2px 8px rgba(0, 0, 0, 0.04);
      }

      sl-dialog::part(header) {
        background-color: var(--gray-0);
        border-radius: 16px 16px 0 0;
        border-bottom: none;
        text-align: left;
      }

      [slot="label"] {
        padding-left: var(--sl-spacing-small);
      }

      [slot="label"] > div:first-child {
        font-size: var(--sl-font-size-x-large);
        font-weight: var(--sl-font-weight-bold);
        letter-spacing: var(--sl-letter-spacing-dense);
        line-height: var(--sl-line-height-denser);
        color: var(--sl-color-neutral-900);
      }

      sl-dialog::part(body) {
        background-color: var(--gray-0);
        padding: 0.75em 1.5em;
      }

      sl-dialog::part(footer) {
        background-color: var(--gray-0);
        border-radius: 0 0 16px 16px;
        border-top: none;
      }

      .modal-description {
        color: var(--gray-5);
        font-size: var(--sl-font-size-small);
        font-weight: var(--sl-font-weight-light);
        letter-spacing: var(--sl-letter-spacing-normal);
      }

      /* Let the unit-select dropdown list use more vertical space instead of a small scroll area */
      #unit-select::part(listbox) {
        max-height: 60vh;
      }

      .loading-container {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        min-height: 460px;
        padding: 2rem;
        text-align: center;
      }

      .form-content {
        display: flex;
        flex-direction: column;
        gap: 1.5rem;
        padding: 1rem 0;
      }

      .wizard-layout {
        display: flex;
        flex-direction: column;
        gap: 2rem;
      }

      .wizard-section {
        transition: color 0.3s ease;
      }

      .section-active {
        color: var(--sl-color-neutral-900);
      }

      .section-inactive {
        color: var(--sl-color-neutral-500);
      }

      .form-group {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }

      .form-group label {
        font-weight: 600;
        color: inherit;
      }

      .form-group label.field-disabled {
        color: var(--sl-color-neutral-400);
      }

      .form-text {
        font-size: 0.875rem;
        color: var(--sl-color-neutral-600);
        margin-top: 0.25rem;
        margin-left: 2px;
      }

      .form-text.field-disabled {
        color: var(--sl-color-neutral-400);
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

      .field-disabled {
        cursor: not-allowed;
      }

      .field-disabled sl-input {
        background: var(--sl-color-neutral-100);
      }

      .modal-footer {
        display: flex;
        justify-content: flex-end;
        gap: 0.75rem;
      }

      .footer-start {
        margin-inline-end: auto;
      }

      sl-select::part(combobox) {
        width: 100%;
      }

      sl-input::part(base) {
        width: 100%;
      }

      @media (max-width: 768px) {
        sl-dialog::part(panel) {
          min-width: unset;
          width: 100vw;
          max-width: 100vw;
          min-height: min(420px, 70vh);
          border-radius: 16px 16px 0 0 !important;
        }

        sl-dialog::part(body) {
          padding: 0.75em 1em;
        }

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
