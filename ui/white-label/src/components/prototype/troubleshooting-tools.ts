import { css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { connectionService } from "../../services/client/connection-service";
import { sharedStyles } from "../../styles/global-css";
import { prototypeSubtabSectionStyles } from "../../styles/prototype-subtab-section-styles";
import { ViewBase } from "../view-base";

interface GetInput {
  hash: string;
  option: {
    strategy: "Network" | "Local";
    timeout?: number;
  };
}

interface SignResult {
  signature: string;
  success: boolean;
  error?: string;
}

interface GetResult {
  result: any;
  success: boolean;
  error?: string;
}

interface AgentStateResult {
  result: any;
  success: boolean;
  error?: string;
}

@customElement("troubleshooting-tools")
export class TroubleshootingTools extends ViewBase {
  @property({ type: Object }) override client!: any;

  @state() private signPayload: string = "";
  @state() private getHash: string = "";
  @state() private getStrategy: "Network" | "Local" = "Network";
  @state() private getDetailsHash: string = "";
  @state() private getDetailsStrategy: "Network" | "Local" = "Network";
  @state() private mustGetEntryHash: string = "";
  @state() private mustGetActionHash: string = "";
  @state() private mustGetValidRecordHash: string = "";
  @state() private agentHash: string = "";

  @state() private signResult: SignResult | null = null;
  @state() private getResult: GetResult | null = null;
  @state() private getDetailsResult: GetResult | null = null;
  @state() private mustGetEntryResult: GetResult | null = null;
  @state() private mustGetActionResult: GetResult | null = null;
  @state() private mustGetValidRecordResult: GetResult | null = null;
  @state() private agentStateResult: AgentStateResult | null = null;

  @state() private connectBridgeAgent: string = "";
  @state() private connectBridgeDna: string = "";
  @state() private contractAddress: string = "";
  @state() private scheduleUnytBridgingResult: GetResult | null = null;
  @state() private unytBridgingN2Result: GetResult | null = null;

  @state() private conversionSheetGlobalDef: string = "";
  @state() private conversionSheetRefSymbol: string = "USD";
  @state() private conversionSheetRefName: string = "US Dollar";
  @state() private conversionSheetData: string = "{}";
  @state() private conversionSheetForexRates: string = "[]";
  @state() private createConversionSheetResult: GetResult | null = null;

  @state() private loading: { [key: string]: boolean } = {};

  static override styles = [
    ViewBase.styles,
    sharedStyles,
    prototypeSubtabSectionStyles,
    css`
      :host {
        display: block;
      }

      sl-select::part(expand-icon) {
        color: var(--sl-color-neutral-900) !important;
        opacity: 1 !important;
        font-size: 24px;
      }

      sl-select::part(combobox) {
        background-color: var(--sl-color-neutral-0) !important;
      }

      .troubleshooting-container {
        width: 100%;
        max-width: none;
        margin: 0;
        padding: 0;
        box-sizing: border-box;
        text-align: left;
      }

      .tool-section {
        background-color: var(--sl-color-neutral-700);
        border: 2px solid var(--sl-color-neutral-500);
        border-radius: var(--sl-border-radius-medium);
        padding: var(--sl-spacing-large);
        margin-bottom: var(--sl-spacing-large);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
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

      .tool-section p {
        color: var(--sl-color-neutral-200);
        margin: 0 0 var(--sl-spacing-medium) 0;
        line-height: 1.6;
        font-size: 14px;
      }

      .input-group {
        margin-bottom: var(--sl-spacing-medium);
      }

      .input-group label {
        display: block;
        color: var(--sl-color-neutral-100);
        margin-bottom: var(--sl-spacing-small);
        font-weight: 500;
        font-size: 14px;
      }

      .input-group sl-input,
      .input-group sl-textarea,
      .input-group sl-select {
        width: 100%;
      }

      .input-group sl-textarea {
        min-height: 100px;
      }

      .button-group {
        display: flex;
        gap: var(--sl-spacing-small);
        margin-top: var(--sl-spacing-medium);
      }

      .result-section {
        margin-top: var(--sl-spacing-medium);
        padding: var(--sl-spacing-medium);
        border-radius: var(--sl-border-radius-small);
        background-color: var(--sl-color-neutral-800);
        border: 1px solid var(--sl-color-neutral-600);
      }

      .result-section h4 {
        color: var(--sl-color-neutral-100);
        margin: 0 0 var(--sl-spacing-small) 0;
        font-size: 14px;
        font-weight: 600;
      }

      .result-content {
        font-family: "Courier New", monospace;
        font-size: 12px;
        color: var(--sl-color-neutral-200);
        white-space: pre-wrap;
        word-break: break-all;
        max-height: 300px;
        overflow-y: auto;
        background-color: var(--sl-color-neutral-900);
        padding: var(--sl-spacing-small);
        border-radius: var(--sl-border-radius-small);
        border: 1px solid var(--sl-color-neutral-700);
      }

      .success {
        border-left: 4px solid var(--sl-color-success-500);
      }

      .error {
        border-left: 4px solid var(--sl-color-danger-500);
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

      .tool-section--grid-full-width {
        grid-column: 1 / -1;
      }

      .icon {
        font-size: 16px;
      }
    `,
  ];

  override getTitle() {
    return "Troubleshooting Tools";
  }

  /** Embedded in prototype shell; in-card heading uses .prototype-section-heading */
  override renderHeader() {
    return html``;
  }

  private async callZomeFunction<T>(fnName: string, payload: any, loadingKey: string): Promise<T> {
    this.loading = { ...this.loading, [loadingKey]: true };
    this.requestUpdate();

    try {
      const result = await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: fnName,
        payload: payload,
      });
      return result;
    } catch (error: any) {
      console.error(`Error calling ${fnName}:`, error);
      throw error;
    } finally {
      this.loading = { ...this.loading, [loadingKey]: false };
      this.requestUpdate();
    }
  }

  private async sign() {
    try {
      let payload;
      try {
        payload = JSON.parse(this.signPayload);
      } catch {
        payload = this.signPayload;
      }

      const result = await this.callZomeFunction("sign", payload, "sign");

      this.signResult = {
        signature: (result as any).signature || result,
        success: true,
      };
    } catch (error: any) {
      this.signResult = {
        signature: "",
        success: false,
        error: error.message || "Unknown error",
      };
    }
  }

  private async hdkGet() {
    try {
      const input: GetInput = {
        hash: this.getHash,
        option: {
          strategy: this.getStrategy,
        },
      };

      const result = await this.callZomeFunction("hdk_get", input, "get");

      this.getResult = {
        result: result,
        success: true,
      };
    } catch (error: any) {
      this.getResult = {
        result: null,
        success: false,
        error: error.message || "Unknown error",
      };
    }
  }

  private async hdkGetDetails() {
    try {
      const input: GetInput = {
        hash: this.getDetailsHash,
        option: {
          strategy: this.getDetailsStrategy,
        },
      };

      const result = await this.callZomeFunction("hdk_get_details", input, "getDetails");

      this.getDetailsResult = {
        result: result,
        success: true,
      };
    } catch (error: any) {
      this.getDetailsResult = {
        result: null,
        success: false,
        error: error.message || "Unknown error",
      };
    }
  }

  private async hdkMustGetEntry() {
    try {
      const result = await this.callZomeFunction(
        "hdk_must_get_entry",
        this.mustGetEntryHash,
        "mustGetEntry"
      );

      this.mustGetEntryResult = {
        result: result,
        success: true,
      };
    } catch (error: any) {
      this.mustGetEntryResult = {
        result: null,
        success: false,
        error: error.message || "Unknown error",
      };
    }
  }

  private async hdkMustGetAction() {
    try {
      const result = await this.callZomeFunction(
        "hdk_must_get_action",
        this.mustGetActionHash,
        "mustGetAction"
      );

      this.mustGetActionResult = {
        result: result,
        success: true,
      };
    } catch (error: any) {
      this.mustGetActionResult = {
        result: null,
        success: false,
        error: error.message || "Unknown error",
      };
    }
  }

  private async hdkMustGetValidRecord() {
    try {
      const result = await this.callZomeFunction(
        "hdk_must_get_valid_record",
        this.mustGetValidRecordHash,
        "mustGetValidRecord"
      );

      this.mustGetValidRecordResult = {
        result: result,
        success: true,
      };
    } catch (error: any) {
      this.mustGetValidRecordResult = {
        result: null,
        success: false,
        error: error.message || "Unknown error",
      };
    }
  }

  private async getAgentState() {
    try {
      if (!this.agentHash.trim()) {
        this.agentStateResult = {
          result: null,
          success: false,
          error: "Agent hash is required",
        };
        return;
      }

      const result = await this.callZomeFunction("get_agent_state", this.agentHash, "agentState");

      this.agentStateResult = {
        result: result,
        success: true,
      };
    } catch (error: any) {
      this.agentStateResult = {
        result: null,
        success: false,
        error: error.message || "Unknown error",
      };
    }
  }

  private async scheduleUnytBridgingN1CollectWithdrawals() {
    try {
      if (
        !this.connectBridgeAgent.trim() ||
        !this.connectBridgeDna.trim() ||
        !this.contractAddress.trim()
      ) {
        this.scheduleUnytBridgingResult = {
          result: null,
          success: false,
          error: "All fields are required",
        };
        return;
      }

      const payload = {
        connect_bridge_agent: this.connectBridgeAgent.trim(),
        connect_bridge_dna: this.connectBridgeDna.trim(),
        contract_address: this.contractAddress.trim(),
      };
      const result = await this.callZomeFunction(
        "schedule_unyt_bridging_n1_collect_withdrawals",
        payload,
        "scheduleUnytBridging"
      );
      this.scheduleUnytBridgingResult = {
        result: result,
        success: true,
      };
    } catch (error: any) {
      this.scheduleUnytBridgingResult = {
        result: null,
        success: false,
        error: error.message || "Unknown error",
      };
    }
  }

  private async unytBridgingN2InitiateDeposit() {
    try {
      const result = await this.callZomeFunction(
        "unyt_bridging_n2_initiate_deposit",
        null,
        "unytBridgingN2"
      );
      this.unytBridgingN2Result = {
        result: result,
        success: true,
      };
    } catch (error: any) {
      this.unytBridgingN2Result = {
        result: null,
        success: false,
        error: error.message || "Unknown error",
      };
    }
  }

  private async createConversionSheet() {
    try {
      if (!this.conversionSheetGlobalDef.trim()) {
        this.createConversionSheetResult = {
          result: null,
          success: false,
          error: "Global definition hash is required",
        };
        return;
      }

      let data: Record<string, unknown> = {};
      const dataStr = this.conversionSheetData.trim();
      if (dataStr) {
        try {
          data = JSON.parse(dataStr);
          if (typeof data !== "object" || data === null || Array.isArray(data)) {
            this.createConversionSheetResult = {
              result: null,
              success: false,
              error: "Data must be a JSON object (unit index -> ConversionData)",
            };
            return;
          }
        } catch {
          this.createConversionSheetResult = {
            result: null,
            success: false,
            error: "Invalid JSON in Data field",
          };
          return;
        }
      }

      let forex_rates: Array<{ symbol: string; name: string; rate: string }> = [];
      const forexRatesStr = this.conversionSheetForexRates.trim();
      if (forexRatesStr) {
        try {
          const parsedForexRates: unknown = JSON.parse(forexRatesStr);
          if (!Array.isArray(parsedForexRates)) {
            this.createConversionSheetResult = {
              result: null,
              success: false,
              error: "Forex rates must be a JSON array",
            };
            return;
          }

          forex_rates = parsedForexRates.map((rate: unknown, index) => {
            if (typeof rate !== "object" || rate === null || Array.isArray(rate)) {
              throw new Error(
                `Invalid forex_rates[${index}] format. Expected { symbol: string, name: string, rate: string | number }`
              );
            }

            const rateRecord = rate as Record<string, unknown>;
            const symbol = rateRecord["symbol"];
            const name = rateRecord["name"];
            const rateValue = rateRecord["rate"];
            if (
              typeof symbol !== "string" ||
              typeof name !== "string" ||
              !["string", "number"].includes(typeof rateValue)
            ) {
              throw new Error(
                `Invalid forex_rates[${index}] format. Expected { symbol: string, name: string, rate: string | number }`
              );
            }

            return {
              symbol,
              name,
              rate: String(rateValue),
            };
          });
        } catch (error: any) {
          this.createConversionSheetResult = {
            result: null,
            success: false,
            error: error?.message || "Invalid JSON in Forex rates field",
          };
          return;
        }
      }

      const payload = {
        reference_unit: {
          symbol: this.conversionSheetRefSymbol.trim() || "USD",
          name: this.conversionSheetRefName.trim() || "US Dollar",
        },
        data,
        forex_rates,
        global_definition: this.conversionSheetGlobalDef.trim(),
        additional_data: null,
      };

      const result = await this.callZomeFunction(
        "create_conversion_table",
        payload,
        "createConversionSheet"
      );

      this.createConversionSheetResult = {
        result: result,
        success: true,
      };
    } catch (error: any) {
      this.createConversionSheetResult = {
        result: null,
        success: false,
        error: error.message || "Unknown error",
      };
    }
  }

  private renderResult(result: SignResult | GetResult | AgentStateResult | null, type: string) {
    if (!result) return html``;

    const resultData = "signature" in result ? result.signature : result.result;

    return html`
      <div class="result-section ${result.success ? "success" : "error"}">
        <h4>${type} Result</h4>
        <div class="result-content">
          ${result.success ? JSON.stringify(resultData, null, 2) : `Error: ${result.error}`}
        </div>
      </div>
    `;
  }

  override renderContent() {
    return html`
      <div class="troubleshooting-container">
        <h2 class="prototype-section-heading">Troubleshooting Tools</h2>
        <div class="warning-section">
          <p>
            <strong>⚠️ Caution:</strong>
            These tools expose low-level Holochain functions for debugging and testing purposes. Use
            with caution and only for development/testing.
          </p>
        </div>

        <div class="grid">
          <div class="tool-section">
            <h3>
              <sl-icon library="material" name="search" class="icon"></sl-icon>
              HDK Get
            </h3>
            <p>Get a record by hash using HDK's get function.</p>

            <div class="input-group">
              <label for="getHash">Record Hash</label>
              <sl-input
                id="getHash"
                .value=${this.getHash}
                @input=${(e: any) => (this.getHash = e.target.value)}
                placeholder="Enter record hash..."
              ></sl-input>
            </div>

            <div class="input-group">
              <label for="getStrategy">Strategy</label>
              <sl-select
                id="getStrategy"
                .value=${this.getStrategy}
                @sl-change=${(e: any) => (this.getStrategy = e.target.value)}
                hoist
              >
                <sl-icon library="material" name="arrow_drop_down" slot="expand-icon"></sl-icon>
                <sl-option value="Network">Network</sl-option>
                <sl-option value="Local">Local</sl-option>
              </sl-select>
            </div>

            <div class="button-group">
              <sl-button variant="primary" ?loading=${this.loading["get"]} @click=${this.hdkGet}>
                Get Record
              </sl-button>
            </div>

            ${this.renderResult(this.getResult, "HDK Get")}
          </div>

          <div class="tool-section">
            <h3>
              <sl-icon library="material" name="search" class="icon"></sl-icon>
              HDK Get Details
            </h3>
            <p>Get detailed information about a record by hash.</p>

            <div class="input-group">
              <label for="getDetailsHash">Record Hash</label>
              <sl-input
                id="getDetailsHash"
                .value=${this.getDetailsHash}
                @input=${(e: any) => (this.getDetailsHash = e.target.value)}
                placeholder="Enter record hash..."
              ></sl-input>
            </div>

            <div class="input-group">
              <label for="getDetailsStrategy">Strategy</label>
              <sl-select
                id="getDetailsStrategy"
                .value=${this.getDetailsStrategy}
                @sl-change=${(e: any) => (this.getDetailsStrategy = e.target.value)}
                hoist
              >
                <sl-icon library="material" name="arrow_drop_down" slot="expand-icon"></sl-icon>
                <sl-option value="Network">Network</sl-option>
                <sl-option value="Local">Local</sl-option>
              </sl-select>
            </div>

            <div class="button-group">
              <sl-button
                variant="primary"
                ?loading=${this.loading["getDetails"]}
                @click=${this.hdkGetDetails}
              >
                Get Details
              </sl-button>
            </div>

            ${this.renderResult(this.getDetailsResult, "HDK Get Details")}
          </div>

          <div class="tool-section">
            <h3>
              <sl-icon library="material" name="search" class="icon"></sl-icon>
              Must Get Entry
            </h3>
            <p>Get an entry by hash (throws error if not found).</p>

            <div class="input-group">
              <label for="mustGetEntryHash">Entry Hash</label>
              <sl-input
                id="mustGetEntryHash"
                .value=${this.mustGetEntryHash}
                @input=${(e: any) => (this.mustGetEntryHash = e.target.value)}
                placeholder="Enter entry hash..."
              ></sl-input>
            </div>

            <div class="button-group">
              <sl-button
                variant="primary"
                ?loading=${this.loading["mustGetEntry"]}
                @click=${this.hdkMustGetEntry}
              >
                Must Get Entry
              </sl-button>
            </div>

            ${this.renderResult(this.mustGetEntryResult, "Must Get Entry")}
          </div>

          <div class="tool-section">
            <h3>
              <sl-icon library="material" name="search" class="icon"></sl-icon>
              Must Get Action
            </h3>
            <p>Get an action by hash (throws error if not found).</p>

            <div class="input-group">
              <label for="mustGetActionHash">Action Hash</label>
              <sl-input
                id="mustGetActionHash"
                .value=${this.mustGetActionHash}
                @input=${(e: any) => (this.mustGetActionHash = e.target.value)}
                placeholder="Enter action hash..."
              ></sl-input>
            </div>

            <div class="button-group">
              <sl-button
                variant="primary"
                ?loading=${this.loading["mustGetAction"]}
                @click=${this.hdkMustGetAction}
              >
                Must Get Action
              </sl-button>
            </div>

            ${this.renderResult(this.mustGetActionResult, "Must Get Action")}
          </div>

          <div class="tool-section">
            <h3>
              <sl-icon library="material" name="search" class="icon"></sl-icon>
              Must Get Valid Record
            </h3>
            <p>Get a valid record by action hash (throws error if not found or invalid).</p>

            <div class="input-group">
              <label for="mustGetValidRecordHash">Action Hash</label>
              <sl-input
                id="mustGetValidRecordHash"
                .value=${this.mustGetValidRecordHash}
                @input=${(e: any) => (this.mustGetValidRecordHash = e.target.value)}
                placeholder="Enter action hash..."
              ></sl-input>
            </div>

            <div class="button-group">
              <sl-button
                variant="primary"
                ?loading=${this.loading["mustGetValidRecord"]}
                @click=${this.hdkMustGetValidRecord}
              >
                Must Get Valid Record
              </sl-button>
            </div>

            ${this.renderResult(this.mustGetValidRecordResult, "Must Get Valid Record")}
          </div>

          <div class="tool-section">
            <h3>
              <sl-icon library="material" name="search" class="icon"></sl-icon>
              Sign JSON Payload
            </h3>
            <p>Sign a JSON payload using your agent's private key.</p>

            <div class="input-group">
              <label for="signPayload">JSON Payload</label>
              <sl-textarea
                id="signPayload"
                .value=${this.signPayload}
                @input=${(e: any) => (this.signPayload = e.target.value)}
                placeholder='{"key": "value"} or plain text'
                rows="3"
              ></sl-textarea>
            </div>

            <div class="button-group">
              <sl-button variant="primary" ?loading=${this.loading["sign"]} @click=${this.sign}>
                Sign JSON
              </sl-button>
            </div>

            ${this.renderResult(this.signResult, "Sign JSON")}
          </div>

          <div class="tool-section">
            <h3>
              <sl-icon library="material" name="person" class="icon"></sl-icon>
              Get Agent State
            </h3>
            <p>
              Get the complete state of any agent including ledger, transactions, warrants, and
              chain status.
            </p>

            <div class="input-group">
              <label for="agentHash">Agent Hash</label>
              <sl-input
                id="agentHash"
                .value=${this.agentHash}
                @input=${(e: any) => (this.agentHash = e.target.value)}
                placeholder="Enter agent public key hash..."
              ></sl-input>
            </div>

            <div class="button-group">
              <sl-button
                variant="primary"
                ?loading=${this.loading["agentState"]}
                @click=${this.getAgentState}
              >
                Get Agent State
              </sl-button>
            </div>

            ${this.renderResult(this.agentStateResult, "Agent State")}
          </div>

          <div class="tool-section">
            <h3>
              <sl-icon library="material" name="autorenew" class="icon"></sl-icon>
              Schedule UNYT Bridging N1 Collect Withdrawals
            </h3>
            <p>Schedule the collection of withdrawals for UNYT bridging (N1 phase).</p>

            <div class="input-group">
              <label for="connectBridgeAgent">Connect Bridge Agent (AgentPubKey)</label>
              <sl-input
                id="connectBridgeAgent"
                .value=${this.connectBridgeAgent}
                @input=${(e: any) => (this.connectBridgeAgent = e.target.value)}
                placeholder="Enter bridge agent public key..."
              ></sl-input>
            </div>

            <div class="input-group">
              <label for="connectBridgeDna">Connect Bridge DNA (DnaHash)</label>
              <sl-input
                id="connectBridgeDna"
                .value=${this.connectBridgeDna}
                @input=${(e: any) => (this.connectBridgeDna = e.target.value)}
                placeholder="Enter bridge DNA hash..."
              ></sl-input>
            </div>

            <div class="input-group">
              <label for="contractAddress">Contract Address</label>
              <sl-input
                id="contractAddress"
                .value=${this.contractAddress}
                @input=${(e: any) => (this.contractAddress = e.target.value)}
                placeholder="Enter contract address..."
              ></sl-input>
            </div>

            <div class="button-group">
              <sl-button
                variant="primary"
                ?loading=${this.loading["scheduleUnytBridging"]}
                @click=${this.scheduleUnytBridgingN1CollectWithdrawals}
              >
                Schedule Collect Withdrawals
              </sl-button>
            </div>

            ${this.renderResult(this.scheduleUnytBridgingResult, "Schedule UNYT Bridging N1")}
          </div>

          <div class="tool-section">
            <h3>
              <sl-icon library="material" name="send_money" class="icon"></sl-icon>
              UNYT Bridging N2 Initiate Deposit
            </h3>
            <p>Initiate deposit for UNYT bridging (N2 phase).</p>

            <div class="button-group">
              <sl-button
                variant="primary"
                ?loading=${this.loading["unytBridgingN2"]}
                @click=${this.unytBridgingN2InitiateDeposit}
              >
                Initiate Deposit
              </sl-button>
            </div>

            ${this.renderResult(this.unytBridgingN2Result, "UNYT Bridging N2")}
          </div>

          <div class="tool-section tool-section--grid-full-width">
            <h3>
              <sl-icon library="material" name="list_alt" class="icon"></sl-icon>
              Create conversion sheet
            </h3>
            <p>
              Create a conversion table linked to the conversion_sheets anchor. Only the pricing
              oracle for the given global definition can create successfully.
            </p>

            <div class="input-group">
              <label for="conversionSheetGlobalDef">Global definition (action hash, base64)</label>
              <sl-input
                id="conversionSheetGlobalDef"
                .value=${this.conversionSheetGlobalDef}
                @input=${(e: any) => (this.conversionSheetGlobalDef = e.target.value)}
                placeholder="Current global def action hash (base64)"
              ></sl-input>
            </div>

            <div class="input-group">
              <label for="conversionSheetRefSymbol">Reference unit symbol</label>
              <sl-input
                id="conversionSheetRefSymbol"
                .value=${this.conversionSheetRefSymbol}
                @input=${(e: any) => (this.conversionSheetRefSymbol = e.target.value)}
                placeholder="USD"
              ></sl-input>
            </div>

            <div class="input-group">
              <label for="conversionSheetRefName">Reference unit name</label>
              <sl-input
                id="conversionSheetRefName"
                .value=${this.conversionSheetRefName}
                @input=${(e: any) => (this.conversionSheetRefName = e.target.value)}
                placeholder="US Dollar"
              ></sl-input>
            </div>

            <div class="input-group">
              <label for="conversionSheetData"
                >Data (JSON object: unit index → ConversionData)</label
              >
              <sl-textarea
                id="conversionSheetData"
                .value=${this.conversionSheetData}
                @input=${(e: any) => (this.conversionSheetData = e.target.value)}
                placeholder='{"0":{"current_price":"100.5","volume":"1000","net_change":"0.1","sources":["source1"],"contract":null}}'
                rows="6"
              ></sl-textarea>
              <small style="color: var(--sl-color-neutral-400);">
                Keys: unit index (string). Values: current_price (number/string), volume,
                net_change, sources (string[]), contract (string or null). Leave {} for empty.
              </small>
            </div>

            <div class="input-group">
              <label for="conversionSheetForexRates">
                Forex rates (JSON array: ForexRate objects)
              </label>
              <sl-textarea
                id="conversionSheetForexRates"
                .value=${this.conversionSheetForexRates}
                @input=${(e: any) => (this.conversionSheetForexRates = e.target.value)}
                placeholder='[{"symbol":"EUR","name":"Euro","rate":"1.08"}]'
                rows="4"
              ></sl-textarea>
              <small style="color: var(--sl-color-neutral-400);">
                Format: array of {"symbol","name","rate"} objects. Leave [] for empty.
              </small>
            </div>

            <div class="button-group">
              <sl-button
                variant="primary"
                ?loading=${this.loading["createConversionSheet"]}
                @click=${this.createConversionSheet}
              >
                Create conversion sheet
              </sl-button>
            </div>

            ${this.renderResult(this.createConversionSheetResult, "Create conversion sheet")}
          </div>
        </div>
      </div>
    `;
  }
}
