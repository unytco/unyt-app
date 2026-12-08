import { AppClient, encodeHashToBase64 } from "@holochain/client";
import { AsyncResult } from "@tnesh-stack/signals";
import { css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { getCopy } from "../../../copy/copy";
import { registerForLocaleRefresh } from "../../../copy/locale-refresh";
import { migrationModeService } from "../../../services/migration-mode-service";
import { LiveLitElement, UnytStore } from "../../../services/client/signal-store/store";
import { agreementService } from "../../../services/components/agreement/agreement-service";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import type { CreateAgreementParams } from "../../../types/agreement";
import type { UnitDetail } from "../../../types/lane";
import { getUnytTypeName } from "../../../types/lane";
import type { CodeTemplate } from "../../../types/templates";
import { CopyController } from "../../../utils/copy-controller";
import { extractErrorMessage } from "../../../utils/formatters";
import { isCompatibleRunOnceSchema, validatePubkey } from "../../../utils/validation";
import "../../dropdowns/select-contact";
import type { SelectContact } from "../../dropdowns/select-contact";
import { fireAndForget } from "../../../utils/fire-and-forget";
import "../../dropdowns/select-unit";

@customElement("structured-transaction")
export class SendCredits extends LiveLitElement {
  @property({ type: Object }) client!: AppClient;
  @property({ type: Boolean }) isOpen: boolean = false;
  @property() unytStore: UnytStore | null = null;
  // private agreementService: AgreementService;

  @state() private counterparty: string = "";
  @state() private counterpartyFound: boolean = true;
  @state() private counterpartySaved: boolean = false;
  @state() private formFieldsSaved: Record<string, boolean> = {};
  @state() private note: string = "";
  @state() private isSubmitting: boolean = false;
  @state() private transactionRole: "spender" | "receiver" = "spender";
  @state() private toastMessage: [string, string] | null = null;
  private _copy = new CopyController(this);
  @state() private transfers: Array<{ amount: string; unit: UnitDetail | null }> = [
    { amount: "", unit: null },
  ];
  @state() private codeTemplate: CodeTemplate | null = null;
  @state() private formFields: { [key: string]: any } = {};
  @state() private _isConnected: boolean = false;
  private get globalUnitsResult(): AsyncResult<UnitDetail[] | unknown> | undefined {
    return this._isConnected ? this.unytStore?.globalUnits.get() : undefined;
  }
  /**
   * Returns a list of available unit details for the current transaction,
   * filtered to exclude any units that are measurement units.
   * This getter uses the globalUnitsResult to retrieve the units once
   * the asynchronous loading has completed.
   */
  private get transactionUnits(): UnitDetail[] {
    const units =
      this.globalUnitsResult?.status === "completed"
        ? (this.globalUnitsResult.value as UnitDetail[])
        : [];
    // Only include units that are not of type "MeasurementUnit"
    return units.filter(unit => getUnytTypeName(unit.unit_type) !== "MeasurementUnit");
  }
  @state() private _unsubLocale: (() => void) | null = null;

  constructor() {
    super();
    // this.agreementService = new AgreementService(this.client);
  }

  private _contactSavedHandler = (e: Event) => {
    const pubkey = (e as CustomEvent<{ pubkey?: string }>).detail?.pubkey?.trim();
    if (!pubkey || !this.isOpen) return;
    if (pubkey !== this.counterparty) {
      const picker = this.renderRoot.querySelector<SelectContact>("select-contact#contact-address");
      if (!picker) return;
      this.counterparty = pubkey;
      this.counterpartyFound = false;
      fireAndForget(
        picker.selectSaved(pubkey, () => this.isOpen && this.counterparty === pubkey),
        "look up saved recipient"
      );
    }
    this.counterpartySaved = true;
    let nextSaved = { ...this.formFieldsSaved };
    let changed = false;
    for (const fieldName of Object.keys(this.formFields)) {
      const val = this.formFields[fieldName];
      if (typeof val === "string" && val.trim() === pubkey) {
        nextSaved = { ...nextSaved, [fieldName]: true };
        changed = true;
      }
    }
    if (changed) this.formFieldsSaved = nextSaved;
  };

  override connectedCallback() {
    super.connectedCallback();
    this._isConnected = true;
    this._unsubLocale = registerForLocaleRefresh(this);
    document.addEventListener("contact-saved", this._contactSavedHandler);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this._isConnected = false;
    this._unsubLocale?.();
    document.removeEventListener("contact-saved", this._contactSavedHandler);
  }

  override willUpdate(changedProperties: Map<string, any>) {
    if (changedProperties.has("isOpen") && this.isOpen) {
      this.resetForm();
    }

    if (changedProperties.has("codeTemplate") && this.codeTemplate) {
      const valid = isCompatibleRunOnceSchema(this.codeTemplate.runtime_input_signature);
      console.log("Is compatible run-once schema:", valid.valid);
      if (!valid.valid) {
        console.error("Code template input signature is not compatible with run-once schema.");
        this.toastMessage = [
          "Code template input signature is not compatible with run-once schema: " +
            valid.errors![0]!.message,
          String(valid.errors![0]!.message),
        ];
      }
    }
  }

  private _handleDialogOpen() {
    // Dialog opened
  }

  private _handleDialogClose() {
    console.log("Dialog closed from transfer-credits");
    this.toastMessage = null;
    // Dialog closed
    this.dispatchEvent(new CustomEvent("close-dialog", { bubbles: true, composed: true }));
  }

  static override styles = [
    sharedStyles,
    css`
      :host::part(title) {
        font-weight: 800;
      }

      :host::part(panel) {
        min-width: 700px;
      }

      @media (max-width: 768px) {
        :host::part(panel) {
          min-width: unset;
          width: 100vw;
          max-width: 100vw;
        }
      }

      sl-form {
        display: flex;
        flex-direction: column;
        gap: 1em;
      }

      #amountAndCurrency {
        display: flex;
        flex-direction: row;
        align-items: flex-end;
        gap: 1em;
      }

      #amount {
        width: 60%;
      }

      .buttons {
        gap: 16px;
      }

      sl-button[variant="text"] {
        width: fit-content;
      }

      sl-divider {
        --color: var(--sl-panel-border-color);
      }

      h1 {
        font-size: 20px;
        font-weight: 400;
        color: var(--sl-color-neutral-900);
      }

      sl-dialog::part(header) {
        background-color: var(--sl-color-neutral-50);
        border-radius: var(--sl-border-radius-large) var(--sl-border-radius-large) 0 0;
        border-bottom: none;
      }
      sl-dialog::part(footer) {
        background-color: var(--sl-color-neutral-50);
        border-radius: 0 0 var(--sl-border-radius-large) var(--sl-border-radius-large);
      }
      .footer-flex {
        display: flex;
        flex-direction: row;
        justify-content: space-between;
        align-items: center;
        gap: 24px;
        width: 100%;
      }

      .footer-flex sl-form-group {
        width: fit-content;
      }
    `,
    customStyles,
  ];

  private handleAmountChange(index: number, value: string) {
    this.transfers = this.transfers.map((t, i) => (i === index ? { ...t, amount: value } : t));
  }

  private handleUnitChange(index: number, unit: UnitDetail | null) {
    this.transfers = this.transfers.map((t, i) => (i === index ? { ...t, unit } : t));
  }

  private addTransfer() {
    this.transfers = [...this.transfers, { amount: "", unit: this.transactionUnits[0] || null }];
  }

  private removeTransfer(index: number) {
    if (this.transfers.length === 1) return;
    this.transfers = this.transfers.filter((_, i) => i !== index);
  }

  private validateForm(): boolean {
    for (const t of this.transfers) {
      if (!t.amount || isNaN(Number(t.amount))) {
        this.toastMessage = [
          "Please enter valid numbers for all amounts.",
          "Please enter valid numbers for all amounts.",
        ];
        return false;
      }
      if (!t.unit) {
        this.toastMessage = [
          "Please select a currency for each amount.",
          "Please select a currency for each amount.",
        ];
        return false;
      }
    }
    if (!this.counterparty) {
      this.toastMessage = ["Please select a receiver.", "Please select a receiver."];
      return false;
    }
    if (!validatePubkey(this.counterparty)) {
      this.toastMessage = ["Receiver public key is invalid.", "Receiver public key is invalid."];
      return false;
    }
    this.toastMessage = null;
    return true;
  }

  private resetForm() {
    this.transfers = [{ amount: "", unit: null }];
    this.counterparty = "";
    this.counterpartyFound = true;
    this.counterpartySaved = false;
    this.formFieldsSaved = {};
    this.note = "";
  }

  private _allAgentFieldsSaved(): boolean {
    const props = this.codeTemplate?.runtime_input_signature?.properties;
    if (!props) return true;
    for (const [fieldName, spec] of Object.entries(props)) {
      const format = (spec as { format?: string })?.format;
      if (format === "agent_key" && this.formFields[fieldName]) {
        if (!this.formFieldsSaved[fieldName]) return false;
      }
    }
    return true;
  }

  private async handleSubmit(e: Event) {
    e.preventDefault();
    if (migrationModeService.guardAction()) return;
    if (this.isSubmitting) return;
    if (!this.validateForm()) {
      return;
    }
    try {
      this.isSubmitting = true;
      console.log("Submitting transfers:", this.transfers);

      const amountObject: Record<string, string> = {};
      for (const t of this.transfers) {
        amountObject[t.unit?.index.toString() || "0"] = parseFloat(t.amount).toString();
      }
      //       input_rules: this.convertInputRules(draft.inputs),
      // roles: this.convertRoles(draft.roles),
      // create agreement
      // const convertedRules = this.agreementService.convertInputRules(this.codeTemplate?.runtime_input_signature || {})
      // const agreementRules = []
      const agreementRules = agreementService.convertInputRules(
        (this.codeTemplate?.runtime_input_signature || {}) as Record<
          string,
          { method: string; value: string }
        >
      );
      console.log("Converted input rules:", agreementRules);
      // const agreementRoles = []
      const agreementRoles = (agreementService.convertRoles as any)(
        this.codeTemplate?.agreement_definition_input?.properties?.["expected_roles"]?.items || [],
        this.transactionRole,
        this.counterparty
      );
      console.log("Converted roles:", agreementRoles);
      // console.log("Converted input rules:", this.codeTemplate?.runtime_input_signature, convertedRules);

      const payload: CreateAgreementParams = {
        title: `Structured Transaction for ${this.codeTemplate?.title || "Unknown Template"}`,
        code_template_id: this.codeTemplate?.id || "",
        input_rules: agreementRules,
        roles: agreementRoles,
        // this.agreementService.convertRoles([
        //   {
        //     name: "sender",
        //     description: "The sender of the transaction",
        //     qualification: { type: "Authorized", agents: [
        //       this.transactionRole === "sender" ? encodeHashToBase64(this.client.myPubKey) : this.counterparty
        //     ] },
        //   },
        //   {
        //     name: "receiver",
        //     description: "The receiver of the transaction",
        //     qualification: { type: "Authorized", agents: [
        //       this.transactionRole === "receiver" ? encodeHashToBase64(this.client.myPubKey) : this.counterparty
        //     ] },
        //   },
        // ]),
        executor_rules: { Any: null },
        one_time_run: true,
        aggregate_execution: false,
        tags: [],
      };
      console.log("Creating agreement with payload:", payload);
      const res = await agreementService.createAgreement(payload);
      // NOT added to the watch list: this creates an AGREEMENT, and the watch table resolves
      // ids through `get_transaction`, which decodes only transaction entries (Proposal,
      // Commitment, Accept, Reject, Reclaim, Receipt, ParkedLink, RAVE). An agreement id could
      // therefore never resolve — it minted an unclearable row that blocked migration, since the
      // migration gate counts every watch entry. The transactions this agreement goes on to
      // produce are watchable in their own right.
      console.log("Agreement created successfully:", res);

      this.resetForm();
      this.dispatchEvent(new CustomEvent("transaction-created", { bubbles: true, composed: true }));
    } catch (e: any) {
      const extracted = extractErrorMessage(e);
      this.toastMessage = extracted
        ? extracted
        : [e.message || "Failed to create transaction: " + String(e), String(e)];
      console.error("Error creating transaction:", e);
      this.dispatchEvent(
        new CustomEvent("notification", {
          detail: { message: e.message || "Failed to create transaction", type: "error" },
          bubbles: true,
          composed: true,
        })
      );
    } finally {
      this.isSubmitting = false;
    }
  }

  override render() {
    const extraFields =
      this.codeTemplate?.agreement_definition_input?.properties?.["expected_roles"]?.items?.find(
        (role: any) => role.const.id === this.transactionRole
      )?.const?.provided_fields || [];

    return html`
      <sl-dialog
        ?open=${this.isOpen}
        @sl-show=${this._handleDialogOpen}
        @sl-hide=${this._handleDialogClose}
        label="Structured Transaction: ${this.codeTemplate?.title}"
      >
        <sl-form>
          ${this.toastMessage
            ? html`
                <sl-alert
                  variant="danger"
                  open
                  closable
                  duration="10000"
                  @sl-hide="${(e: Event) => e.stopPropagation()}"
                  @sl-after-hide="${() => {
                    this.toastMessage = null;
                  }}"
                >
                  <sl-icon slot="icon" name="exclamation-triangle"></sl-icon>
                  <div
                    style="display: flex; justify-content: space-between; align-items: center; width: 100%;"
                  >
                    <span>${this.toastMessage}</span>
                    ${this._copy.copied
                      ? getCopy("copied")
                      : html`<sl-icon-button
                          name="copy"
                          label="Copy error message"
                          style="margin-left: 8px;"
                          @click="${() =>
                            void this._copy.copy(
                              Array.isArray(this.toastMessage)
                                ? this.toastMessage[1]
                                : this.toastMessage || "",
                              { context: "transaction error" }
                            )}"
                        >
                        </sl-icon-button>`}
                  </div>
                </sl-alert>
              `
            : ""}
          <sl-form-group>
            <sl-label for="contact-address">${getCopy("contact-address")}</sl-label>
            <select-contact
              id="contact-address"
              .selectedPubkey=${this.counterparty}
              .inlineAdd=${true}
              ?internalOnly=${true}
              @contact-selected=${(e: CustomEvent) => {
                this.counterparty = e.detail.pubkey;
                this.counterpartyFound = e.detail.isFound !== false;
                this.counterpartySaved = e.detail.isSaved || false;
              }}
            ></select-contact>
          </sl-form-group>

          ${this.transfers.map(
            (t, i) => html`
              <sl-form-group id="amountAndCurrency" label="Amount (${t.unit || "Select currency"})">
                <div id="amount">
                  <sl-label for="amount">Amount</sl-label>
                  <sl-input
                    type="number"
                    min="0"
                    step="1"
                    .value=${t.amount}
                    @sl-input=${(e: CustomEvent) =>
                      this.handleAmountChange(i, (e.target as HTMLInputElement).value)}
                    required
                  ></sl-input>
                </div>
                <div>
                  <sl-label for="unit">Unit</sl-label>
                  <select-unit
                    .unytStore=${this.unytStore}
                    ?filterOutMeasurementUnits=${true}
                    .selectedUnit=${t.unit}
                    @unit-selected=${(e: CustomEvent) => this.handleUnitChange(i, e.detail.unit)}
                  ></select-unit>
                </div>
                ${this.transfers.length > 1
                  ? html`
                      <sl-button variant="secondary" @click=${() => this.removeTransfer(i)}>
                        <sl-icon slot="prefix" library="material" name="close"></sl-icon>
                      </sl-button>
                    `
                  : ""}
              </sl-form-group>
            `
          )}
          ${this.transfers.length < this.transactionUnits.length
            ? html`
                <sl-button variant="text" @click=${this.addTransfer} size="small">
                  <sl-icon slot="prefix" library="material" name="add_circle"></sl-icon>
                  Add unit
                </sl-button>
              `
            : ""}
          <sl-form-group label="Note (optional)">
            <sl-label for="note">Notes</sl-label>
            <sl-textarea
              id="note"
              .value=${this.note}
              resize="auto"
              @sl-input=${(e: CustomEvent) => (this.note = (e.target as HTMLInputElement).value)}
            ></sl-textarea>
          </sl-form-group>

          <sl-divider></sl-divider>
          <h1>Conditional Forward Parameters</h1>

          ${
            extraFields.map(
              (fieldName: string) => html`
                <sl-form-group label="${fieldName.replace(/_/g, " ")}">
                  ${this.codeTemplate?.runtime_input_signature?.properties?.[fieldName]?.format ===
                  "agent_key"
                    ? html`
                        <sl-label for="${fieldName}">${fieldName.replace(/_/g, " ")}</sl-label>
                        <select-contact
                          .unytStore=${this.unytStore}
                          .inlineAdd=${true}
                          @contact-selected=${(e: CustomEvent) => {
                            this.formFields![fieldName] = e.detail.pubkey;
                            this.formFieldsSaved = {
                              ...this.formFieldsSaved,
                              [fieldName]: e.detail.isSaved || false,
                            };
                          }}
                        ></select-contact>
                      `
                    : this.codeTemplate?.runtime_input_signature?.properties?.[fieldName]?.type ===
                        "boolean"
                      ? html`
                          <br />
                          <sl-switch
                            id="${fieldName}"
                            ?checked=${this.formFields?.[fieldName] || false}
                            @sl-change=${(e: CustomEvent) => {
                              this.formFields![fieldName] = (e.target as HTMLInputElement).checked;
                            }}
                            ><sl-label for="${fieldName}"
                              >${fieldName.replace(/_/g, " ")}</sl-label
                            ></sl-switch
                          >
                        `
                      : this.codeTemplate?.runtime_input_signature?.properties?.[fieldName]
                            ?.type === "string"
                        ? html`
                            <sl-label for="${fieldName}">${fieldName.replace(/_/g, " ")}</sl-label>
                            <sl-textarea
                              id="${fieldName}"
                              type="text"
                              resize="auto"
                              required
                              maxlength="${this.codeTemplate?.runtime_input_signature?.properties?.[
                                fieldName
                              ]?.maxLength || ""}"
                              .value=${this.formFields?.[fieldName] || ""}
                              @sl-input=${(e: CustomEvent) => {
                                this.formFields![fieldName] = (e.target as HTMLInputElement).value;
                              }}
                            ></sl-textarea>
                          `
                        : this.codeTemplate?.runtime_input_signature?.properties?.[fieldName]
                              ?.type === "number"
                          ? html`
                              <sl-label for="${fieldName}"
                                >${fieldName.replace(/_/g, " ")}</sl-label
                              >
                              <sl-input
                                id="${fieldName}"
                                type="number"
                                required
                                .value=${this.formFields?.[fieldName] || ""}
                                @sl-input=${(e: CustomEvent) => {
                                  this.formFields![fieldName] = (
                                    e.target as HTMLInputElement
                                  ).value;
                                }}
                              ></sl-input>
                            `
                          : ""}
                </sl-form-group>
              `
            ) // End of extra fields mapping
          }
        </sl-form>

        <div slot="footer">
          <div class="footer-flex">
            <div class="row-right buttons">
              <sl-button
                variant="primary"
                submit
                ?loading=${this.isSubmitting}
                ?disabled=${this.isSubmitting ||
                !this.counterpartyFound ||
                (this.client?.myPubKey &&
                  this.counterparty ===
                    (this.client?.myPubKey ? encodeHashToBase64(this.client.myPubKey) : ""))}
                @click=${this.handleSubmit}
              >
                ${this.isSubmitting ? "Initiating..." : `Initiate Transaction`}
                <sl-icon slot="prefix" library="material" name="check"></sl-icon>
              </sl-button>
            </div>
          </div>
        </div>
      </sl-dialog>
    `;
  }
}
