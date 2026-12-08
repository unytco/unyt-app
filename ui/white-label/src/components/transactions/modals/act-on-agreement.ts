import { AppClient } from "@holochain/client";
import { LitElement, css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { getCopy } from "../../../copy/copy";
import { connectionService } from "../../../services";
import { UnytStore } from "../../../services/client/signal-store/store";
import { migrationModeService } from "../../../services/migration-mode-service";
import { codeTemplateService } from "../../../services/components/code-template-service";
import { transactionService } from "../../../services/components/transaction-service";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import { SmartAgreement } from "../../../types/agreement";
import { CodeTemplate } from "../../../types/templates";
import type { AmountUnitData, CreateParkedLinkInput } from "../../../types/transactions";
import { Transaction, TransactionType } from "../../../types/transactions";
import {
  checkAvailableInteractions,
  shouldShowInteractionModal,
  type AvailableInteraction,
} from "../../../utils/agreement-interactions";
import { describeThrown, extractErrorMessage } from "../../../utils/formatters";
import { isDetailsVariant } from "../../../utils/transaction-helpers";
import { KeyboardSubmitController } from "../../../utils/keyboard-submit-controller";
import { isSpend, roleLinkType } from "../../../utils/role-link-type";
import "../../dropdowns/select-contact";
import type { SelectContact } from "../../dropdowns/select-contact";
import { fireAndForget } from "../../../utils/fire-and-forget";
import "../../dropdowns/select-unit";
import "../../inputs/amount-input";
import "../../inputs/multi-amount-unit-input";
import "../grouped-parked-dropdown";
import "../shared/interaction-basic-info";
import "../shared/interaction-fixed-values";
import "./runtime-error-interaction-modal";

export interface ActOnData {
  agreement: SmartAgreement;
  role?:
    | {
        ct_role_id: string;
        description: string;
        display_name: string;
        qualification: Record<string, any>;
      }
    | string
    | null;
  allocation?: string;
  [key: string]: any;
}

const ENABLED_SUBMIT = '[slot="footer"] sl-button[variant="primary"]:not([disabled])';

@customElement("act-on-agreement")
export class ActOnAgreement extends LitElement {
  @property({ type: Object }) client: AppClient | null = null;
  @property({ type: Boolean }) isOpen: boolean = false;
  @property() unytStore: UnytStore | null = null;
  @state() private currentActOn: ActOnData | null = null;
  @state() private currentInteraction: Transaction | null = null;
  @state() private isSubmitting = false;
  @state() private toastMessage: [string, string] | null = null;
  @state() private receiver: string | null = null;
  @state() private return_address: string | null = null;
  @state() private receiverSaved: boolean = false;
  @state() private returnAddressSaved: boolean = false;
  @state() private receiverFound: boolean = true;
  @state() private returnAddressFound: boolean = true;
  @state() private spenderAmounts: AmountUnitData[] = [];
  @state() private invoiceAmounts: AmountUnitData[] = [];
  @state() private codeTemplate: CodeTemplate | null = null;
  @state() private codeTemplateUnreadable: string | null = null;
  @state() private readingCodeTemplate = false;
  @state() private selectedTransactions: Transaction[] = [];
  @state() private showRuntimeErrorModal: boolean = false;
  @state() private runtimeErrorMessage: string = "";
  @state() private availableInteractions: AvailableInteraction[] = [];
  private codeTemplateReads = 0;

  private _keyboard = new KeyboardSubmitController(this, {
    isActive: () => this.isOpen && this.codeTemplate !== null,
    // Enter presses Submit, so it does nothing while Submit is disabled.
    onSubmit: () => {
      if (this.shadowRoot?.querySelector(ENABLED_SUBMIT)) void this.handleSubmit();
    },
  });

  private _contactSavedHandler = (e: Event) => {
    const pubkey = (e as CustomEvent<{ pubkey?: string }>).detail?.pubkey?.trim();
    if (!pubkey || !this.isOpen) return;
    if (this.return_address?.trim() === pubkey) this.returnAddressSaved = true;
    if (pubkey !== this.receiver) {
      const picker = this.renderRoot.querySelector<SelectContact>("select-contact#contact-address");
      if (!picker) return;
      this.receiver = pubkey;
      this.receiverFound = false;
      fireAndForget(
        picker.selectSaved(pubkey, () => this.isOpen && this.receiver === pubkey),
        "look up saved receiver"
      );
    }
    this.receiverSaved = true;
  };

  override connectedCallback() {
    super.connectedCallback();
    document.addEventListener("contact-saved", this._contactSavedHandler);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("contact-saved", this._contactSavedHandler);
  }

  override willUpdate(changedProperties: Map<string, any>) {
    const previous: ActOnData | null | undefined = changedProperties.get("currentActOn");
    const templateChanged =
      changedProperties.has("currentActOn") &&
      previous?.agreement?.code_template_id !== this.currentActOn?.agreement?.code_template_id;
    if (templateChanged || (changedProperties.has("isOpen") && this.isOpen)) {
      this.toastMessage = null;
      this.codeTemplate = null;
      this.codeTemplateUnreadable = null;
      void this.readCodeTemplate();
    }

    if (changedProperties.has("currentInteraction")) {
      const transactions =
        this.currentInteraction?.details?.GroupedParked?.attached_transactions || [];
      this.selectedTransactions = [...transactions];
    }
  }

  private async readCodeTemplate() {
    const read = ++this.codeTemplateReads;
    this.readingCodeTemplate = this.currentActOn !== null;
    if (!this.currentActOn) return;
    const codeTemplateId = this.currentActOn.agreement?.code_template_id;
    try {
      if (!codeTemplateId) throw new Error("The agreement names no code template");
      const codeTemplate = await codeTemplateService.getCodeTemplateSimple(codeTemplateId);
      if (!codeTemplate) throw new Error(`Code template ${codeTemplateId} was not found`);
      if (read !== this.codeTemplateReads) return;
      this.codeTemplate = codeTemplate;
      this.codeTemplateUnreadable = null;
    } catch (error) {
      console.error(`Error fetching code template ${codeTemplateId}:`, error);
      if (read !== this.codeTemplateReads) return;
      const cause = error instanceof Error ? error.message : describeThrown(error);
      this.codeTemplateUnreadable = cause.split("\n")[0] ?? "";
    } finally {
      if (read === this.codeTemplateReads) this.readingCodeTemplate = false;
    }
  }

  // Retry unmounts itself on success, which would leave focus on the page.
  private retryCodeTemplate = async () => {
    await this.readCodeTemplate();
    if (!this.codeTemplate) return;
    await this.updateComplete;
    const next = ["form sl-input", ENABLED_SUBMIT, "form"]
      .map(selector => this.shadowRoot?.querySelector<HTMLElement>(selector))
      .find(Boolean);
    next?.focus();
  };

  private roleId(): string | undefined {
    const role = this.currentActOn?.role;
    return typeof role === "string" ? role : role?.ct_role_id;
  }

  private formInputs(codeTemplate: CodeTemplate, roleId: string | undefined): any[] {
    const inputs = (this.currentActOn?.agreement?.input_rules || []).filter(
      (input: any) =>
        input.instruction?.ProvidedBy === roleId ||
        ((input.instruction === "ExecutorProvided" ||
          input.instruction === "ExecutorProvidedPerLink") &&
          roleId === "executor")
    );
    if (roleId === undefined || !isSpend(roleLinkType(codeTemplate, roleId))) return inputs;
    // The DNA derives a spend role's `<role>_allocations` input from the spend's amount.
    return inputs.filter((input: any) => input.name !== `${roleId}_allocations`);
  }

  private handleSelectionChanged(e: CustomEvent) {
    this.selectedTransactions = e.detail.selectedTransactions;
    console.log("Selected transactions updated:", this.selectedTransactions.length);
  }

  /** An empty list runs every link to the executor, and a payment of nothing is refused. */
  private nothingSelected(): boolean {
    const group = this.currentInteraction?.details?.GroupedParked;
    if (!group) return false;
    const sendsSelection =
      group.required_action === "AcceptPayingParkedInvoice" || this.roleId() === "executor";
    return sendsSelection && this.selectedTransactions.length === 0;
  }

  private inputType(codeTemplate: CodeTemplate | null, inputName: string): string {
    const rule: any = this.currentActOn?.agreement?.input_rules?.find(
      input => input.name === inputName
    );
    // The DNA takes a per link input as an object from link action hash to value, whatever
    // the signature says each value is.
    if (rule?.instruction === "ExecutorProvidedPerLink") return "object";
    const signature = codeTemplate?.runtime_input_signature?.properties;
    const inputDef =
      signature?.["consumed_inputs"]?.properties?.[inputName] ??
      signature?.["inputs"]?.properties?.[inputName];
    // An aggregate execution collects an array of each input, one item per link.
    if (codeTemplate?.aggregate_execution && inputDef?.type === "array") {
      return inputDef.items?.type || "string";
    }
    return inputDef?.type || "string";
  }

  async handleSubmit() {
    // Without the template the form keeps Submit disabled and says why.
    const codeTemplate = this.codeTemplate;
    const actOn = this.currentActOn;
    if (this.isSubmitting || !codeTemplate || !actOn?.agreement || this.nothingSelected()) return;
    if (migrationModeService.guardAction()) return;
    console.log("handleSubmit", this.currentActOn);
    this.isSubmitting = true;
    try {
      const roleId = this.roleId();
      if (!roleId) {
        throw new Error(getCopy("role-id-required"));
      }

      const inputPayload: Record<string, any> = {};
      this.formInputs(codeTemplate, roleId).forEach((input: any) => {
        if (this.currentActOn?.[input.name] !== undefined) {
          inputPayload[input.name] = this.currentActOn[input.name];
        }
      });

      for (const [inputName, value] of Object.entries(inputPayload)) {
        const inputType = this.inputType(codeTemplate, inputName);

        if (inputType === "object" || inputType === "array" || inputType === "any") {
          inputPayload[inputName] = this.parseJsonInput(value, inputName);
        } else if (inputType === "number") {
          const numValue = parseFloat(value);
          if (isNaN(numValue)) {
            throw new Error(
              `${getCopy("invalid-number-format")} ${inputName}: "${value}" ${getCopy("not-valid-number")}`
            );
          }
          inputPayload[inputName] = numValue;
        }
      }

      console.log("Processed input payload with parsed JSON:", inputPayload);

      if (this.receiver) {
        inputPayload["receiver"] = this.receiver;
      }
      if (this.return_address) {
        inputPayload["return_address"] = this.return_address;
      }

      console.log("roleId", roleId);
      const executor =
        (this.currentActOn?.agreement?.executor_rules as { AuthorizedExecutor?: any })
          ?.AuthorizedExecutor || connectionService.client?.myPubKey;

      console.log("executor", executor);

      // CUSTOM: to support rideshare lanes
      if (
        this.currentInteraction?.tx_type === "GroupedParked" &&
        isDetailsVariant(this.currentInteraction.details, "GroupedParked") &&
        this.currentInteraction.details.GroupedParked.required_action ===
          "AcceptPayingParkedInvoice"
      ) {
        await transactionService.acceptPayingParkedInvoice(this.selectedTransactions, inputPayload);
      } else if (roleId == "executor") {
        const amountObject = this.buildAmountObject();
        console.log("inputPayload", inputPayload);
        await transactionService.executeRave(
          actOn.agreement.id,
          inputPayload,
          this.selectedTransactions,
          amountObject || undefined
        );
      } else {
        const declared = roleLinkType(codeTemplate, roleId);

        if (isSpend(declared)) {
          const amount = this.buildAmountObject();
          if (!amount) {
            throw new Error(getCopy("spend-amount-required"));
          }
          await transactionService.createParkedSpend(
            actOn.agreement.id,
            executor || null,
            roleId,
            amount,
            inputPayload
          );
        } else {
          const payload: CreateParkedLinkInput = {
            ea_id: actOn.agreement.id,
            executor: executor,
            parked_link_type: {
              ParkedData: [
                {
                  ct_role_id: roleId,
                  amount: this.buildAmountObject(),
                  payload: inputPayload,
                },
                // A template with no role list takes any role, and the executor files it
                // as reusable, so its link must not be consumed.
                declared?.ParkedData ?? false,
              ],
            },
          };

          await connectionService.enqueueZomeCall({
            cap_secret: null,
            role_name: "alliance",
            zome_name: "transactor",
            fn_name: "create_parked_link",
            payload,
          });
        }
      }

      this.dispatchEvent(
        new CustomEvent("agreement-act-submitted", {
          bubbles: true,
          composed: true,
          detail: {
            iAmExecutor: roleId === "executor",
          },
        })
      );
    } catch (error: any) {
      const extracted = extractErrorMessage(error);
      console.log("Extracted error message:", extracted);

      if (shouldShowInteractionModal(error) && this.currentActOn?.agreement && this.client) {
        const currentRoleId =
          typeof this.currentActOn.role === "string"
            ? this.currentActOn.role
            : this.currentActOn.role?.ct_role_id;

        const interactions = checkAvailableInteractions(
          this.currentActOn.agreement,
          this.client,
          currentRoleId
        );

        if (interactions.length > 0) {
          this.runtimeErrorMessage = (extracted && extracted[0]) || error.message;
          this.availableInteractions = interactions;
          this.showRuntimeErrorModal = true;
          return;
        }
      }

      if (extracted) {
        this.toastMessage = extracted;
        return;
      } else {
        this.toastMessage = [
          getCopy("error-submitting-act-on-agreement") +
            ": " +
            (error?.message || getCopy("unknown-error")),
          String(error?.message || getCopy("unknown-error")),
        ];
      }
    } finally {
      this.isSubmitting = false;
    }
  }

  static override styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        position: relative;
      }

      sl-dialog::part(panel) {
        min-width: 700px;
      }

      @media (max-width: 768px) {
        sl-dialog::part(panel) {
          min-width: unset;
          width: 100vw;
          max-width: 100vw;
        }
      }

      .buttons {
        gap: 16px;
      }

      .loading-container {
        gap: var(--sl-spacing-small);
      }

      form {
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }

      sl-dialog::part(header) {
        border-radius: var(--sl-border-radius-large) var(--sl-border-radius-large) 0 0;
        border-bottom: none;
        color: var(--sl-color-neutral-900);
      }
      sl-dialog::part(footer) {
        border-radius: 0 0 var(--sl-border-radius-large) var(--sl-border-radius-large);
      }

      .transaction-details-section {
        margin: 1rem 0;
        padding: 1rem;
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border: 1px solid var(--sl-color-neutral-200);
        border-radius: 8px;
      }

      .transaction-details-section sl-label {
        display: block;
        margin-bottom: 0.75rem;
        font-weight: 500;
        color: var(--sl-color-neutral-700);
      }

      .boolean-input-group {
        margin-bottom: 1rem;
      }

      .boolean-input-group sl-label {
        display: block;
        margin-bottom: 0.5rem;
      }

      .button-group {
        display: flex;
        gap: 0.5rem;
      }

      .button-group sl-button {
        flex: 1;
      }

      /* Selected button - bold and blue */
      .button-group sl-button[variant="primary"]:not([outline])::part(base) {
        background-color: var(--unyt-primary-badge-bg);
        border-color: var(--sl-color-primary-600);
        color: white;
        font-weight: 600;
        box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
      }

      /* Unselected button - light and subtle */
      .button-group sl-button[outline]::part(base) {
        background-color: var(--sl-color-neutral-50);
        border-color: var(--sl-color-neutral-300);
        color: var(--sl-color-neutral-500);
        font-weight: 300;
      }

      .button-group sl-button[outline]:hover::part(base) {
        background-color: var(--sl-color-neutral-100);
        border-color: var(--sl-color-neutral-400);
        color: var(--sl-color-neutral-600);
      }
    `,
    customStyles,
  ];

  constructor() {
    super();
  }

  private _handleDialogClose() {
    this.dispatchEvent(new CustomEvent("close-dialog", { bubbles: true, composed: true }));
    this.isOpen = false;
    this.currentActOn = null;
    this.receiver = null;
    this.return_address = null;
    this.receiverSaved = false;
    this.returnAddressSaved = false;
    this.receiverFound = true;
    this.returnAddressFound = true;
    this.toastMessage = null;
    this.spenderAmounts = [];
    this.invoiceAmounts = [];
    this.selectedTransactions = [];
    const form = this.shadowRoot?.querySelector("form") as HTMLFormElement;
    if (form) {
      form.reset();
    }
  }

  // The DNA reads a parked spend or invoice as a positive amount, so a row's debit or credit
  // type is not applied.
  private buildAmountObject(): Record<string, string> | null {
    const totals: Record<string, number> = {};
    for (const { amount, unit } of [...this.spenderAmounts, ...this.invoiceAmounts]) {
      const value = parseFloat(amount);
      if (!unit || !(value > 0)) continue;
      const unitIndex = unit.index?.toString() || "0";
      totals[unitIndex] = (totals[unitIndex] ?? 0) + value;
    }
    const entries = Object.entries(totals);
    if (entries.length > 0) {
      return Object.fromEntries(entries.map(([unitIndex, total]) => [unitIndex, total.toString()]));
    }
    return this.currentActOn?.allocation ? { "0": this.currentActOn.allocation } : null;
  }

  private parseJsonInput(value: string, inputName: string): any {
    if (!value || value.trim() === "") {
      return value;
    }

    try {
      return JSON.parse(value);
    } catch (error) {
      throw new Error(
        `${getCopy("invalid-json-format")} ${inputName}: ${error instanceof Error ? error.message : getCopy("unknown-error")}`
      );
    }
  }

  private _handleDialogOpen() {
    this.isOpen = true;
  }

  renderCustomInput(input: any) {
    const inputType = this.inputType(this.codeTemplate, input?.name);

    if (inputType === "string") {
      return html`
        <sl-label>${input?.name.replace(/_/g, " ")}</sl-label>
        <sl-input
          type=${inputType}
          name=${input?.name}
          placeholder="${getCopy("enter")} ${input?.name.replace(/_/g, " ")}"
          required
          @sl-input=${(e: any) => {
            const value = e.target.value;
            if (this.currentActOn) {
              this.currentActOn = {
                ...this.currentActOn,
                [input?.name]: value,
              };
            }
          }}
        ></sl-input>
      `;
    } else if (inputType === "number") {
      return html`
        <sl-form-group label="other">
          <sl-label>${input?.name.replace(/_/g, " ")}</sl-label>
          <sl-input
            type="number"
            name=${input?.name}
            placeholder="${getCopy("enter")} ${input?.name.replace(/_/g, " ")}"
            required
            @sl-input=${(e: any) => {
              const value = e.target.value;
              if (this.currentActOn) {
                this.currentActOn = {
                  ...this.currentActOn,
                  [input?.name]: value,
                };
              }
            }}
          ></sl-input>
        </sl-form-group>
      `;
    } else if (inputType === "boolean") {
      const currentValue = this.currentActOn?.[input?.name];
      return html`
        <div class="boolean-input-group">
          <sl-label>${input?.name.replace(/_/g, " ")}</sl-label>
          <div class="button-group">
            <sl-button
              variant=${currentValue === true ? "primary" : "default"}
              ?outline=${currentValue !== true}
              @click=${() => {
                if (this.currentActOn) {
                  this.currentActOn = {
                    ...this.currentActOn,
                    [input?.name]: true,
                  };
                }
              }}
            >
              True
            </sl-button>
            <sl-button
              variant=${currentValue === false ? "primary" : "default"}
              ?outline=${currentValue !== false}
              @click=${() => {
                if (this.currentActOn) {
                  this.currentActOn = {
                    ...this.currentActOn,
                    [input?.name]: false,
                  };
                }
              }}
            >
              False
            </sl-button>
          </div>
        </div>
      `;
    } else if (inputType === "object") {
      return html`
        <sl-form-group label="other">
          <sl-label>${input?.name.replace(/_/g, " ")} (${getCopy("json-object")})</sl-label>
          <sl-input
            type="text"
            name=${input?.name}
            placeholder=${getCopy("enter-json-object-placeholder")}
            required
            @sl-input=${(e: any) => {
              const value = e.target.value;
              if (this.currentActOn) {
                this.currentActOn = {
                  ...this.currentActOn,
                  [input?.name]: value,
                };
              }
            }}
          ></sl-input>
        </sl-form-group>
      `;
    } else if (inputType === "array") {
      return html`
        <sl-form-group label="other">
          <sl-label>${input?.name.replace(/_/g, " ")} (${getCopy("json-array")})</sl-label>
          <sl-input
            type="text"
            name=${input?.name}
            placeholder=${getCopy("enter-json-array-placeholder")}
            required
            @sl-input=${(e: any) => {
              const value = e.target.value;
              if (this.currentActOn) {
                this.currentActOn = {
                  ...this.currentActOn,
                  [input?.name]: value,
                };
              }
            }}
          ></sl-input>
        </sl-form-group>
      `;
    }
    // else if (inputType === "any")
    else {
      return html`
        <sl-form-group label="other">
          <sl-label>${input?.name.replace(/_/g, " ")} (${getCopy("json-any")})</sl-label>
          <sl-input
            type="text"
            name=${input?.name}
            placeholder=${getCopy("enter-json-any-placeholder")}
            required
            @sl-input=${(e: any) => {
              const value = e.target.value;
              if (this.currentActOn) {
                this.currentActOn = {
                  ...this.currentActOn,
                  [input?.name]: value,
                };
              }
            }}
          ></sl-input>
        </sl-form-group>
      `;
    }
  }

  renderSpendAmount() {
    return html`
      <multi-amount-unit-input
        .unytStore=${this.unytStore}
        .amounts=${this.spenderAmounts}
        visibleSections="debit"
        ?filterOutMeasurementUnits=${true}
        label=${getCopy("allocation-amount")}
        addButtonText=${getCopy("add-another-allocation")}
        amountPlaceholder=${getCopy("enter-allocation-amount")}
        ?allowMultiple=${true}
        @amounts-change=${(e: CustomEvent) => {
          this.spenderAmounts = e.detail.amounts;
        }}
      ></multi-amount-unit-input>
    `;
  }

  renderInput(input: any, isAcceptPayingParkedInvoice: boolean) {
    return html`
      ${!isAcceptPayingParkedInvoice
        ? html`
            ${input?.name.includes("_allocations_invoice")
              ? html`
                  <multi-amount-unit-input
                    .unytStore=${this.unytStore}
                    .amounts=${this.invoiceAmounts}
                    visibleSections="credit"
                    ?filterOutMeasurementUnits=${true}
                    label=${getCopy("invoice-amount")}
                    addButtonText=${getCopy("add-another-invoice-amount")}
                    amountPlaceholder=${getCopy("enter-optional-invoice-amount")}
                    ?allowMultiple=${true}
                    @amounts-change=${(e: CustomEvent) => {
                      this.invoiceAmounts = e.detail.amounts;
                    }}
                  ></multi-amount-unit-input>
                `
              : ""}
          `
        : ""}
      ${input?.name == "receiver"
        ? html`
            <sl-form-group>
              <sl-label for="contact-address">${getCopy("contact-address")}</sl-label>
              <select-contact
                id="contact-address"
                .selectedPubkey=${this.receiver}
                .inlineAdd=${true}
                ?internalOnly=${true}
                @contact-selected=${(e: CustomEvent) => {
                  this.receiver = e.detail.pubkey;
                  this.receiverFound = e.detail.isFound !== false;
                  this.receiverSaved = e.detail.isSaved || false;
                }}
              ></select-contact>
            </sl-form-group>
          `
        : ""}
      ${input?.name == "return_address"
        ? html`
            <sl-form-group label="return_address">
              <sl-label>Return Address</sl-label>
              <select-contact
                .selectedPubkey=${this.return_address}
                .inlineAdd=${true}
                ?internalOnly=${true}
                @contact-selected=${(e: CustomEvent) => {
                  this.return_address = e.detail.pubkey;
                  this.returnAddressFound = e.detail.isFound !== false;
                  this.returnAddressSaved = e.detail.isSaved || false;
                }}
              ></select-contact>
            </sl-form-group>
          `
        : ""}
      ${!input?.name.includes("receiver") &&
      !input?.name.includes("return_address") &&
      !input?.name.includes("_allocations_invoice")
        ? this.renderCustomInput(input)
        : ""}
    `;
  }

  override render() {
    const roleId = this.roleId();
    const codeTemplate = this.codeTemplate;
    const formInputs = codeTemplate ? this.formInputs(codeTemplate, roleId) : [];

    const hasReceiverInput = formInputs.some((i: any) => i.name === "receiver");
    const hasReturnAddressInput = formInputs.some((i: any) => i.name === "return_address");
    const receiverSavedRequired = hasReceiverInput && this.receiver != null && !this.receiverSaved;
    const returnAddressSavedRequired =
      hasReturnAddressInput && this.return_address != null && !this.returnAddressSaved;

    // give default value to boolean inputs to avoid uncontrolled component warning
    formInputs.forEach((input: any) => {
      if (
        this.inputType(codeTemplate, input?.name) === "boolean" &&
        this.currentActOn &&
        this.currentActOn[input?.name] === undefined
      ) {
        this.currentActOn[input?.name] = false;
      }
    });

    let isAcceptPayingParkedInvoice =
      this.currentInteraction?.tx_type === "GroupedParked" &&
      "GroupedParked" in this.currentInteraction.details &&
      this.currentInteraction.details.GroupedParked.required_action === "AcceptPayingParkedInvoice";

    // Accepting pays each selected invoice in full, so it takes no amount.
    const asksAmount =
      !isAcceptPayingParkedInvoice &&
      codeTemplate !== null &&
      roleId !== undefined &&
      isSpend(roleLinkType(codeTemplate, roleId));
    const readingTemplate = this.readingCodeTemplate && this.codeTemplateUnreadable === null;

    const displayName =
      typeof this.currentActOn?.role === "string"
        ? this.currentActOn.role
        : this.currentActOn?.role?.display_name || this.currentActOn?.role;
    return html`
      <sl-dialog
        ?open=${this.isOpen}
        @sl-show=${this._handleDialogOpen}
        @sl-hide=${this._handleDialogClose}
        label="${getCopy("interact-with")} ${this.currentActOn?.agreement?.title || ""} ${getCopy(
          "as"
        )} ${displayName}"
        size="large"
      >
        ${this.toastMessage
          ? html`
              <error-message
                .toastMessage=${this.toastMessage}
                @error-dismissed=${() => {
                  this.toastMessage = null;
                }}
              ></error-message>
            `
          : ""}

        <!-- Interaction details -->
        ${this.currentInteraction
          ? html`
              <interaction-basic-info
                .interaction=${this.currentInteraction}
              ></interaction-basic-info>
            `
          : ""}
        <!-- Display fixed values -->
        ${this.currentActOn?.agreement
          ? html`
              <interaction-fixed-values
                .agreement=${this.currentActOn.agreement}
              ></interaction-fixed-values>
            `
          : ""}
        ${this.codeTemplateUnreadable !== null
          ? html`
              <sl-alert variant="danger" open data-testid="code-template-unreadable">
                <sl-icon slot="icon" name="exclamation-octagon"></sl-icon>
                <strong>${getCopy("code-template-unreadable")}</strong><br />
                ${this.codeTemplateUnreadable}
                <div class="row-right">
                  <sl-button
                    size="small"
                    ?loading=${this.readingCodeTemplate}
                    @click=${this.retryCodeTemplate}
                  >
                    ${getCopy("retry")}
                  </sl-button>
                </div>
              </sl-alert>
            `
          : ""}
        <div role="status" class=${readingTemplate ? "loading-container" : ""}>
          ${readingTemplate
            ? html`<sl-spinner aria-hidden="true"></sl-spinner> ${getCopy("loading")}`
            : ""}
        </div>

        <!-- Form -->
        ${codeTemplate
          ? html`
              <form tabindex="-1" @submit=${(e: Event) => e.preventDefault()}>
                ${asksAmount ? this.renderSpendAmount() : ""}
                ${formInputs.map(
                  (input: any) => html` ${this.renderInput(input, isAcceptPayingParkedInvoice)} `
                )}
                ${formInputs.length === 0 && !asksAmount
                  ? html`<sl-alert variant="info" open>
                      <sl-icon slot="icon" name="info-circle"></sl-icon>
                      ${getCopy("no-inputs-required-for-this-action")}
                    </sl-alert>`
                  : ""}
              </form>
            `
          : ""}

        <!-- Transaction Details Dropdown -->
        ${this.currentInteraction &&
        this.currentInteraction.tx_type === TransactionType.GroupedParked
          ? html`
              <div class="transaction-details-section">
                <sl-label>Transaction Details</sl-label>
                <grouped-parked-dropdown
                  .transaction=${this.currentInteraction}
                  @selection-changed=${this.handleSelectionChanged}
                >
                </grouped-parked-dropdown>
              </div>
            `
          : ""}

        <div slot="footer" class="row-right buttons">
          <sl-button
            class=${roleId === "executor" ? "unyt-accept-action" : ""}
            variant="primary"
            submit
            ?loading=${this.isSubmitting || readingTemplate}
            ?disabled=${this.isSubmitting ||
            !codeTemplate ||
            (asksAmount && this.buildAmountObject() === null) ||
            this.nothingSelected() ||
            !this.receiverFound ||
            !this.returnAddressFound ||
            receiverSavedRequired ||
            returnAddressSavedRequired}
            @click=${this.handleSubmit}
          >
            <sl-icon slot="prefix" library="material" name="check"></sl-icon>
            ${roleId === "executor" ? getCopy("execute") : getCopy("submit")}
          </sl-button>
        </div>
      </sl-dialog>

      <!-- Runtime Error Interaction Modal -->
      <runtime-error-interaction-modal
        ?isOpen=${this.showRuntimeErrorModal}
        .client=${this.client}
        .agreement=${this.currentActOn?.agreement}
        .errorMessage=${this.runtimeErrorMessage}
        .availableInteractions=${this.availableInteractions}
        @close-dialog=${(e: Event) => {
          // Stop propagation to prevent closing parent modal
          e.stopPropagation();
          this.showRuntimeErrorModal = false;
        }}
        @switch-role=${async (e: CustomEvent) => {
          // Stop propagation to prevent any parent handlers
          e.stopPropagation();
          // Close the runtime error modal
          this.showRuntimeErrorModal = false;
          // Update the current role without closing the modal
          if (this.currentActOn) {
            this.currentActOn = {
              ...this.currentActOn,
              role: e.detail.role,
            };
            // Clear any existing form data
            this.receiver = null;
            this.return_address = null;
            this.spenderAmounts = [];
            this.invoiceAmounts = [];
            this.selectedTransactions = [];
            // Clear toast message
            this.toastMessage = null;
          }
        }}
      ></runtime-error-interaction-modal>
    `;
  }
}
