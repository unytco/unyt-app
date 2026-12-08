import { AppClient } from "@holochain/client";
import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { getCopy } from "../../../copy/copy";
import { connectionService } from "../../../services";
import { UnytStore } from "../../../services/client/signal-store/store";
import { migrationModeService } from "../../../services/migration-mode-service";
import { codeTemplateService } from "../../../services/components/code-template-service";
import { transactionService } from "../../../services/components/transaction-service";
import { agreementHasRun, type AgreementPrefill } from "../../../services/deep-link-agreement";
import { customStyles } from "../../../styles/custom-css";
import { sharedStyles } from "../../../styles/global-css";
import type { EARole, InputRule, SmartAgreement } from "../../../types/agreement";
import { CodeTemplate } from "../../../types/templates";
import type { CreateParkedLinkInput } from "../../../types/transactions";
import { Transaction, TransactionType } from "../../../types/transactions";
import {
  AGENT_KEY_INPUTS,
  inputField,
  inputType,
  isInvoiceInput,
  providedBy,
  type InputField,
} from "../../../utils/agreement-inputs";
import {
  checkAvailableInteractions,
  shouldShowInteractionModal,
  type AvailableInteraction,
} from "../../../utils/agreement-interactions";
import { isDecimalText } from "../../../utils/decimal-text";
import { addDecimalStrings, describeThrown, extractErrorMessage } from "../../../utils/formatters";
import { isDetailsVariant } from "../../../utils/transaction-helpers";
import { KeyboardSubmitController } from "../../../utils/keyboard-submit-controller";
import { LinkSubmitGuard } from "../../../utils/link-submit-guard";
import { isSpend, roleLinkType } from "../../../utils/role-link-type";
import { isHolochainAgentKey } from "../../../utils/validation";
import "../../dropdowns/select-contact";
import type { SelectContact } from "../../dropdowns/select-contact";
import { fireAndForget } from "../../../utils/fire-and-forget";
import "../../dropdowns/select-unit";
import "../../inputs/amount-input";
import "../../inputs/multi-amount-unit-input";
import type { AmountRow } from "../../inputs/multi-amount-unit-input";
import "../grouped-parked-dropdown";
import "../shared/interaction-basic-info";
import "../shared/interaction-fixed-values";
import "../shared/link-agent-key";
import { renderLinkFormNotice } from "../shared/link-form-notice";
import "./runtime-error-interaction-modal";

export interface ActOnData {
  agreement: SmartAgreement;
  role?: EARole | string | null;
}

const ENABLED_SUBMIT = '[slot="footer"] sl-button[variant="primary"]:not([disabled])';

@customElement("act-on-agreement")
export class ActOnAgreement extends LitElement {
  @property({ type: Object }) client: AppClient | null = null;
  @property({ type: Boolean }) isOpen: boolean = false;
  @property() unytStore: UnytStore | null = null;
  /** Set in place of `currentActOn` to open the form on a link's agreement and role. The form
   * clears it when it closes. */
  @property({ attribute: false }) prefill: AgreementPrefill | null = null;
  @state() private currentActOn: ActOnData | null = null;
  @state() private currentInteraction: Transaction | null = null;
  /** The role's inputs as their fields hold them, by input rule name. */
  @state() private inputs: Map<string, string | boolean> = new Map();
  @state() private isSubmitting = false;
  @state() private toastMessage: [string, string] | null = null;
  @state() private receiverSaved: boolean = false;
  @state() private returnAddressSaved: boolean = false;
  @state() private receiverFound: boolean = true;
  @state() private returnAddressFound: boolean = true;
  @state() private spenderAmounts: AmountRow[] = [];
  @state() private invoiceAmounts: AmountRow[] = [];
  @state() private codeTemplate: CodeTemplate | null = null;
  @state() private codeTemplateUnreadable: string | null = null;
  @state() private readingCodeTemplate = false;
  @state() private selectedTransactions: Transaction[] = [];
  @state() private showRuntimeErrorModal: boolean = false;
  @state() private runtimeErrorMessage: string = "";
  @state() private availableInteractions: AvailableInteraction[] = [];
  private codeTemplateReads = 0;
  /** The link's inputs and amounts wait for the code template, which says which field each takes. */
  private linkToFill: AgreementPrefill | null = null;
  private lookUpReceiver = false;

  private _keyboard = new KeyboardSubmitController(this, {
    isActive: () => this.isOpen && this.codeTemplate !== null && !this.fromLink,
    onSubmit: () => this.submitIfEnabled(),
  });

  private guard = new LinkSubmitGuard(this, () => this.submitIfEnabled());

  private get fromLink(): boolean {
    return this.prefill !== null;
  }

  private _contactSavedHandler = (e: Event) => {
    const pubkey = (e as CustomEvent<{ pubkey?: string }>).detail?.pubkey?.trim();
    if (!pubkey || !this.isOpen) return;
    if (this.keyInput("return_address")?.trim() === pubkey) {
      this.returnAddressSaved = true;
      return;
    }
    if (pubkey !== this.keyInput("receiver")) {
      const picker = this.renderRoot.querySelector<SelectContact>("select-contact#contact-address");
      if (!picker) return;
      this.setInput("receiver", pubkey);
      this.receiverFound = false;
      fireAndForget(
        picker.selectSaved(pubkey, () => this.isOpen && this.keyInput("receiver") === pubkey),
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
    if (changedProperties.has("prefill") && this.prefill) {
      this.openLink(this.prefill);
    } else if (changedProperties.has("currentActOn")) {
      this.clearInputs();
    }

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

    if (this.codeTemplate && this.linkToFill) {
      this.fillFromLink(this.codeTemplate, this.linkToFill);
      this.linkToFill = null;
    }
    // The guard's second counts from when the person can see the filled form.
    if (changedProperties.has("isOpen") && this.isOpen && this.fromLink && !this.linkToFill) {
      this.guard.start();
    }

    if (changedProperties.has("currentInteraction")) {
      const transactions =
        this.currentInteraction?.details?.GroupedParked?.attached_transactions || [];
      this.selectedTransactions = [...transactions];
    }
  }

  override updated() {
    if (!this.lookUpReceiver) return;
    const picker = this.renderRoot.querySelector<SelectContact>("select-contact#contact-address");
    const key = this.keyInput("receiver");
    if (!picker || !key) return;
    this.lookUpReceiver = false;
    // The picker's first update clears a selection made before it.
    const lookUp = picker.updateComplete.then(() =>
      this.keyInput("receiver") === key ? picker.select(key) : undefined
    );
    fireAndForget(lookUp, "look up the receiver a link gave");
  }

  private openLink(prefill: AgreementPrefill) {
    this.currentActOn = { agreement: prefill.agreement, role: prefill.role };
    this.currentInteraction = null;
    this.showRuntimeErrorModal = false;
    this.clearInputs();
    this.spenderAmounts = [];
    this.invoiceAmounts = [];
    this.linkToFill = prefill;
    this.guard.stop();
  }

  private fillFromLink(codeTemplate: CodeTemplate, { rows, inputs }: AgreementPrefill) {
    this.inputs = new Map(
      [...inputs].map(([name, value]) => [name, fieldText(value, this.fieldOf(name))])
    );
    if (this.inputs.has("receiver")) {
      this.lookUpReceiver = true;
      this.receiverFound = false;
    }
    const roleId = this.roleId();
    const spends = roleId !== undefined && isSpend(roleLinkType(codeTemplate, roleId));
    const amountRows = rows.map(
      ({ amount, unit, price }): AmountRow => ({
        amount,
        unit,
        type: spends ? "debit" : "credit",
        ...(price ? { price } : {}),
      })
    );
    if (spends) this.spenderAmounts = amountRows;
    else this.invoiceAmounts = amountRows;
    if (this.isOpen) this.guard.start();
  }

  private clearInputs() {
    this.inputs = new Map();
    this.lookUpReceiver = false;
    this.receiverSaved = false;
    this.returnAddressSaved = false;
    this.receiverFound = true;
    this.returnAddressFound = true;
  }

  private setInput(name: string, value: string | boolean | null) {
    const inputs = new Map(this.inputs);
    if (value === null) inputs.delete(name);
    else inputs.set(name, value);
    this.inputs = inputs;
  }

  private keyInput(name: string): string | null {
    const value = this.inputs.get(name);
    return typeof value === "string" ? value : null;
  }

  private linkKey(name: string): string | undefined {
    const value = this.prefill?.inputs.get(name);
    return typeof value === "string" &&
      isHolochainAgentKey(value) &&
      this.inputs.get(name) === value
      ? value
      : undefined;
  }

  private fieldOf(name: string): InputField {
    if (AGENT_KEY_INPUTS.has(name)) return "string";
    return inputField(inputType(this.currentActOn?.agreement, this.codeTemplate, name));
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
    // A link's form opens with the focus off Submit.
    const order = this.fromLink
      ? ["form sl-input", "form"]
      : ["form sl-input", ENABLED_SUBMIT, "form"];
    const next = order
      .map(selector => this.shadowRoot?.querySelector<HTMLElement>(selector))
      .find(Boolean);
    next?.focus();
  };

  private roleId(): string | undefined {
    const role = this.currentActOn?.role;
    return typeof role === "string" ? role : role?.ct_role_id;
  }

  private formInputs(codeTemplate: CodeTemplate, roleId: string | undefined): InputRule[] {
    const inputs = (this.currentActOn?.agreement?.input_rules || []).filter(input => {
      // The zome sends the unit variants `ExecutorProvided` and `ExecutorProvidedPerLink` as bare
      // strings, which the declared type leaves out.
      const instruction: unknown = input.instruction;
      return (
        providedBy(input) === roleId ||
        ((instruction === "ExecutorProvided" || instruction === "ExecutorProvidedPerLink") &&
          roleId === "executor")
      );
    });
    if (roleId === undefined || !isSpend(roleLinkType(codeTemplate, roleId))) return inputs;
    // The DNA derives a spend role's `<role>_allocations` input from the spend's amount.
    return inputs.filter(input => input.name !== `${roleId}_allocations`);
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

  /** Enter and the link guard stand in for a press on Submit, so neither acts while Submit is
   * disabled. */
  private submitIfEnabled() {
    if (this.shadowRoot?.querySelector(ENABLED_SUBMIT)) void this.handleSubmit();
  }

  private onSubmitClick = () => {
    if (this.fromLink) this.guard.onClick();
    else void this.handleSubmit();
  };

  private onSubmitKeydown = (e: KeyboardEvent) => {
    if (this.fromLink) this.guard.onKeydown(e);
  };

  /** Built from entries, so an input named `__proto__` stays an own key of the payload. */
  private inputPayload(codeTemplate: CodeTemplate, roleId: string): Record<string, unknown> {
    const entries: [string, unknown][] = [];
    for (const { name } of this.formInputs(codeTemplate, roleId)) {
      if (isInvoiceInput(name)) continue;
      const value = this.inputs.get(name);
      if (this.fieldOf(name) === "boolean") entries.push([name, value === true]);
      else if (typeof value === "string") entries.push([name, this.typedValue(value, name)]);
    }
    return Object.fromEntries(entries);
  }

  private typedValue(text: string, name: string): unknown {
    const field = this.fieldOf(name);
    if (field === "json") return this.parseJsonInput(text, name);
    if (field !== "number") return text;
    const value = parseFloat(text);
    if (!Number.isFinite(value)) {
      throw new Error(
        `${getCopy("invalid-number-format")} ${name}: "${text}" ${getCopy("not-valid-number")}`
      );
    }
    return value;
  }

  /** Reads the status afresh, since an earlier answer is cached. Only a one-time agreement can
   * say it ran. */
  private async hasRun(codeTemplate: CodeTemplate, agreementId: string): Promise<boolean> {
    if (!codeTemplate.one_time_run) return false;
    transactionService.invalidateTransactionCache(agreementId);
    const { status } = await transactionService.getStatus(agreementId);
    return agreementHasRun(status);
  }

  async handleSubmit() {
    // Without the template the form keeps Submit disabled and says why.
    const codeTemplate = this.codeTemplate;
    const actOn = this.currentActOn;
    if (this.isSubmitting || !codeTemplate || !actOn?.agreement || this.nothingSelected()) return;
    if (migrationModeService.guardAction()) return;
    this.isSubmitting = true;
    // The dialog can close while a submit waits, which clears what it shows.
    const fromLink = this.fromLink;
    const interaction = this.currentInteraction;
    const selected = this.selectedTransactions;
    const roleId = this.roleId();
    try {
      if (!roleId) {
        throw new Error(getCopy("role-id-required"));
      }
      const inputPayload = this.inputPayload(codeTemplate, roleId);
      const amount = this.buildAmountObject();
      const executor =
        (actOn.agreement.executor_rules as { AuthorizedExecutor?: any })?.AuthorizedExecutor ||
        connectionService.client?.myPubKey;

      // A link only parks. It never runs the agreement.
      const runsAgreement = roleId === "executor" && !fromLink;

      // CUSTOM: to support rideshare lanes
      if (
        !fromLink &&
        interaction?.tx_type === "GroupedParked" &&
        isDetailsVariant(interaction.details, "GroupedParked") &&
        interaction.details.GroupedParked.required_action === "AcceptPayingParkedInvoice"
      ) {
        await transactionService.acceptPayingParkedInvoice(selected, inputPayload);
      } else if (runsAgreement) {
        await transactionService.executeRave(
          actOn.agreement.id,
          inputPayload,
          selected,
          amount || undefined
        );
      } else {
        const declared = roleLinkType(codeTemplate, roleId);
        if (isSpend(declared) && !amount) {
          throw new Error(getCopy("spend-amount-required"));
        }
        let ran: boolean;
        try {
          ran = await this.hasRun(codeTemplate, actOn.agreement.id);
        } catch (error) {
          this.toastMessage = [getCopy("agreement-run-check-failed"), describeThrown(error)];
          return;
        }
        if (ran) {
          const message = getCopy("agreement-already-ran");
          this.toastMessage = [message, message];
          return;
        }

        if (isSpend(declared)) {
          await transactionService.createParkedSpend(
            actOn.agreement.id,
            executor || null,
            roleId,
            amount!,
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
                  amount,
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

      // A link's check covers only the role it names, so its form never offers another role.
      if (!fromLink && shouldShowInteractionModal(error) && actOn.agreement && this.client) {
        const interactions = checkAvailableInteractions(actOn.agreement, this.client, roleId);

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

      .link-form-notice,
      .older-version-notice {
        display: block;
        margin-bottom: 1rem;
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
    this.prefill = null;
    this.linkToFill = null;
    this.guard.stop();
    this.clearInputs();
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
    const byUnit = new Map<string, string[]>();
    for (const { amount, unit } of [...this.spenderAmounts, ...this.invoiceAmounts]) {
      if (!unit || !isPositive(amount)) continue;
      const unitIndex = String(unit.index ?? 0);
      byUnit.set(unitIndex, [...(byUnit.get(unitIndex) ?? []), amount]);
    }
    if (byUnit.size === 0) return null;
    return Object.fromEntries(
      [...byUnit].map(([unitIndex, amounts]) => [unitIndex, addDecimalStrings(...amounts)])
    );
  }

  /** A row whose amount `buildAmountObject` would leave out though the person typed one. */
  private holdsUnsendableAmount(): boolean {
    return [...this.spenderAmounts, ...this.invoiceAmounts].some(
      ({ amount, unit }) => /[1-9]/.test(amount) && (!unit || !isDecimalText(amount))
    );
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

  private onFieldInput(name: string) {
    return (e: Event) => this.setInput(name, (e.target as HTMLInputElement).value);
  }

  private renderLinkKey(name: string) {
    const key = this.linkKey(name);
    return key ? html`<link-agent-key .agentKey=${key}></link-agent-key>` : nothing;
  }

  renderCustomInput(input: InputRule) {
    const name = input.name;
    const label = name.replace(/_/g, " ");
    const value = this.inputs.get(name);
    const text = typeof value === "string" ? value : "";

    switch (this.fieldOf(name)) {
      case "string":
        return html`
          <sl-label>${label}</sl-label>
          <sl-input
            type="text"
            name=${name}
            .value=${text}
            placeholder="${getCopy("enter")} ${label}"
            required
            @sl-input=${this.onFieldInput(name)}
          ></sl-input>
          ${this.renderLinkKey(name)}
        `;
      case "number":
        return html`
          <sl-form-group label="other">
            <sl-label>${label}</sl-label>
            <sl-input
              type="number"
              name=${name}
              .value=${text}
              placeholder="${getCopy("enter")} ${label}"
              required
              @sl-input=${this.onFieldInput(name)}
            ></sl-input>
          </sl-form-group>
        `;
      case "boolean":
        return html`
          <div class="boolean-input-group">
            <sl-label>${label}</sl-label>
            <div class="button-group">
              <sl-button
                variant=${value === true ? "primary" : "default"}
                ?outline=${value !== true}
                @click=${() => this.setInput(name, true)}
              >
                True
              </sl-button>
              <sl-button
                variant=${value !== true ? "primary" : "default"}
                ?outline=${value === true}
                @click=${() => this.setInput(name, false)}
              >
                False
              </sl-button>
            </div>
          </div>
        `;
      case "json": {
        const type = inputType(this.currentActOn?.agreement, this.codeTemplate, name);
        const [kind, placeholder] =
          type === "object"
            ? [getCopy("json-object"), getCopy("enter-json-object-placeholder")]
            : type === "array"
              ? [getCopy("json-array"), getCopy("enter-json-array-placeholder")]
              : [getCopy("json-any"), getCopy("enter-json-any-placeholder")];
        return html`
          <sl-form-group label="other">
            <sl-label>${label} (${kind})</sl-label>
            <sl-textarea
              name=${name}
              rows="1"
              resize="auto"
              .value=${text}
              placeholder=${placeholder}
              required
              @sl-input=${this.onFieldInput(name)}
            ></sl-textarea>
          </sl-form-group>
        `;
      }
    }
  }

  renderSpendAmount() {
    return html`
      <multi-amount-unit-input
        .unytStore=${this.unytStore}
        .amounts=${this.spenderAmounts}
        visibleSections="debit"
        ?filterOutMeasurementUnits=${true}
        .fromLink=${this.fromLink}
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

  private renderKeyPicker(name: "receiver" | "return_address") {
    const isReceiver = name === "receiver";
    return html`
      <sl-form-group label=${isReceiver ? nothing : "return_address"}>
        <sl-label for=${isReceiver ? "contact-address" : nothing}>
          ${isReceiver ? getCopy("contact-address") : "Return Address"}
        </sl-label>
        ${isReceiver ? this.renderLinkKey(name) : nothing}
        <select-contact
          id=${isReceiver ? "contact-address" : nothing}
          .selectedPubkey=${this.keyInput(name)}
          .inlineAdd=${true}
          ?internalOnly=${true}
          @contact-selected=${(e: CustomEvent) => {
            this.setInput(name, e.detail.pubkey);
            const found = e.detail.isFound !== false;
            const saved = e.detail.isSaved || false;
            if (isReceiver) {
              this.receiverFound = found;
              this.receiverSaved = saved;
            } else {
              this.returnAddressFound = found;
              this.returnAddressSaved = saved;
            }
          }}
        ></select-contact>
      </sl-form-group>
    `;
  }

  renderInput(input: InputRule, isAcceptPayingParkedInvoice: boolean) {
    if (isInvoiceInput(input.name)) {
      return isAcceptPayingParkedInvoice
        ? nothing
        : html`
            <multi-amount-unit-input
              .unytStore=${this.unytStore}
              .amounts=${this.invoiceAmounts}
              visibleSections="credit"
              ?filterOutMeasurementUnits=${true}
              .fromLink=${this.fromLink}
              label=${getCopy("invoice-amount")}
              addButtonText=${getCopy("add-another-invoice-amount")}
              amountPlaceholder=${getCopy("enter-optional-invoice-amount")}
              ?allowMultiple=${true}
              @amounts-change=${(e: CustomEvent) => {
                this.invoiceAmounts = e.detail.amounts;
              }}
            ></multi-amount-unit-input>
          `;
    }
    if (input.name === "receiver" || input.name === "return_address") {
      return this.renderKeyPicker(input.name);
    }
    return this.renderCustomInput(input);
  }

  private renderOlderVersionNotice() {
    const older = this.prefill?.olderVersion;
    if (!older) return nothing;
    return html`
      <sl-alert variant="warning" open class="older-version-notice">
        <sl-icon slot="icon" library="material" name="history"></sl-icon>
        <div>${getCopy("agreement-link-older-version")}</div>
        ${older.codeTemplateChanged
          ? html`<div>${getCopy("agreement-link-template-changed")}</div>`
          : nothing}
        ${older.executorRulesChanged
          ? html`<div>${getCopy("agreement-link-executor-changed")}</div>`
          : nothing}
      </sl-alert>
    `;
  }

  override render() {
    const roleId = this.roleId();
    const codeTemplate = this.codeTemplate;
    const formInputs = codeTemplate ? this.formInputs(codeTemplate, roleId) : [];

    const unsavedKey = (name: string, saved: boolean) =>
      formInputs.some(input => input.name === name) && this.keyInput(name) !== null && !saved;
    // A receiver a link gave shows in full beside its field, which stands in for a saved contact.
    const needsSavedKey =
      (unsavedKey("receiver", this.receiverSaved) && this.linkKey("receiver") === undefined) ||
      unsavedKey("return_address", this.returnAddressSaved);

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

    const role = this.currentActOn?.role;
    const displayName = typeof role === "string" ? role : role?.display_name || role;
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
        ${this.fromLink ? renderLinkFormNotice() : nothing} ${this.renderOlderVersionNotice()}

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
                ${formInputs.map(input => this.renderInput(input, isAcceptPayingParkedInvoice))}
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
            this.holdsUnsendableAmount() ||
            this.nothingSelected() ||
            !this.receiverFound ||
            !this.returnAddressFound ||
            needsSavedKey}
            @click=${this.onSubmitClick}
            @keydown=${this.onSubmitKeydown}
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
          this.showRuntimeErrorModal = false;
          // A new `currentActOn` clears the inputs.
          if (this.currentActOn && !this.fromLink) {
            this.currentActOn = {
              ...this.currentActOn,
              role: e.detail.role,
            };
            this.spenderAmounts = [];
            this.invoiceAmounts = [];
            this.selectedTransactions = [];
            this.toastMessage = null;
          }
        }}
      ></runtime-error-interaction-modal>
    `;
  }
}

function isPositive(amount: string): boolean {
  return isDecimalText(amount) && /[1-9]/.test(amount);
}

/** The link's check has already matched each value to its field's type. */
function fieldText(value: unknown, field: InputField): string | boolean {
  switch (field) {
    case "boolean":
      return value === true;
    case "json":
      return JSON.stringify(value, null, 2);
    default:
      return String(value);
  }
}
