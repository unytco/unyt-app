import { LitElement, css, html, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { AgreementDraft } from "../../../../services/db/agreement-db";

// Import Shoelace components
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/input/input.js";
import "../../../dropdowns/select-contact";
import "../../../contacts/contact-label";
import { customStyles } from "../../../../styles/custom-css";
import { sharedStyles } from "../../../../styles/global-css";
import { getCopy } from "../../../../copy/copy";

// Interface for Shoelace input event target
interface SlInputElement extends HTMLElement {
  value: string;
}

/**
 * Section to render. The wizard now uses three separate steps backed by this same
 * component, each driving one section so all draft mutations / handlers stay colocated.
 */
export type AgreementWizardSection = "details" | "roles" | "inputs";

@customElement("agreement-wizard-two")
export class AgentKeys extends LitElement {
  @property({ type: Object }) draft!: AgreementDraft;
  /**
   * Which section of the build form to show. The wizard sets this per step; defaults
   * to "details" so this component is still usable on its own.
   */
  @property({ type: String }) section: AgreementWizardSection = "details";
  @state() private resetSelectValue: string | null = null; // Used to reset the select-contact component

  private changeExecutorSelectType(e: CustomEvent): void {
    const target = e.target as HTMLSelectElement;
    const updatedDraft = {
      ...this.draft,
      executorSelectType: target.value as "anyone" | "authorized",
      // Reset executors when changing type
      executors: target.value === "authorized" ? [] : undefined,
      executor: target.value === "anyone" ? "" : this.draft.executor,
    };
    this.dispatchEvent(
      new CustomEvent("save-draft", {
        detail: updatedDraft,
      })
    );
  }

  private changeTitle(e: CustomEvent): void {
    const target = e.target as SlInputElement;
    const updatedDraft = {
      ...this.draft,
      title: target.value,
    };
    this.dispatchEvent(
      new CustomEvent("save-draft", {
        detail: updatedDraft,
      })
    );
  }

  private changeExecutor(pubKey: string): void {
    if (this.draft.executorSelectType === "authorized") {
      // Add to executors array if not already present
      const currentExecutors = this.draft.executors || [];
      if (!currentExecutors.includes(pubKey)) {
        const updatedDraft = {
          ...this.draft,
          executor: pubKey,
          // executors: [...currentExecutors, pubKey],
        };
        console.log("Updated Executors:", updatedDraft.executors);
        this.dispatchEvent(
          new CustomEvent("save-draft", {
            detail: updatedDraft,
          })
        );
      }
    } else {
      // Single executor for backward compatibility
      const updatedDraft = {
        ...this.draft,
        executor: pubKey,
      };
      console.log("Updated Executor:", updatedDraft.executor);
      this.dispatchEvent(
        new CustomEvent("save-draft", {
          detail: updatedDraft,
        })
      );
    }
  }

  private removeExecutor(pubKey: string): void {
    const currentExecutors = this.draft.executors || [];
    const updatedDraft = {
      ...this.draft,
      executors: currentExecutors.filter((executor: string) => executor !== pubKey),
    };
    console.log("Removed Executor:", pubKey, "Updated Executors:", updatedDraft.executors);
    this.dispatchEvent(
      new CustomEvent("save-draft", {
        detail: updatedDraft,
      })
    );
  }

  private async addRoleAgent(roleIndex: number, pubKey: string) {
    const updatedRoles = [...this.draft.roles];
    const role = updatedRoles[roleIndex];
    if (!role) return;

    // Initialize qualificationValue as array if it's not already
    if (!Array.isArray(role.qualificationValue)) {
      role.qualificationValue = role.qualificationValue ? [role.qualificationValue] : [];
    }

    // Add agent if not already present
    if (!role.qualificationValue.includes(pubKey)) {
      role.qualificationValue.push(pubKey);

      const updatedDraft = {
        ...this.draft,
        roles: updatedRoles,
      };

      console.log("Added Role Agent:", pubKey, "to role:", role.ct_role_id);
      this.dispatchEvent(
        new CustomEvent("save-draft", {
          detail: updatedDraft,
        })
      );
    }

    this.resetSelectValue = "null"; // Reset the select-contact component
    await new Promise(resolve => setTimeout(resolve, 1)); // Allow DOM to update
    this.resetSelectValue = null; // Set to the newly added agent
  }

  private removeRoleAgent(roleIndex: number, pubKey: string): void {
    const updatedRoles = [...this.draft.roles];
    const role = updatedRoles[roleIndex];
    if (!role) return;

    if (Array.isArray(role.qualificationValue)) {
      role.qualificationValue = role.qualificationValue.filter((agent: string) => agent !== pubKey);

      const updatedDraft = {
        ...this.draft,
        roles: updatedRoles,
      };

      console.log("Removed Role Agent:", pubKey, "from role:", role.ct_role_id);
      this.dispatchEvent(
        new CustomEvent("save-draft", {
          detail: updatedDraft,
        })
      );
    }
  }

  private handleRoleChange(e: CustomEvent | string, index: number, property: string): void {
    console.log(typeof e, e);
    const value = typeof e === "string" ? e : (e.target as SlInputElement).value;
    const updatedRoles = [...this.draft.roles];

    if (property === "qualificationType") {
      // Initialize qualificationValue properly based on the new type
      updatedRoles[index] = {
        ...updatedRoles[index]!,
        qualificationType: value as "anyone" | "authorized",
        qualificationValue: value === "authorized" ? [] : undefined,
      } as AgreementDraft["roles"][number];
    } else {
      // For other properties, update them directly
      (updatedRoles[index] as any)[property] = value;
    }

    console.log("Updated Role:", updatedRoles[index]);
    const updatedDraft = {
      ...this.draft,
      roles: updatedRoles,
    };
    this.dispatchEvent(
      new CustomEvent("save-draft", {
        detail: updatedDraft,
      })
    );
  }

  private setInput(key: string, value: Object): void {
    const updatedDraft = {
      ...this.draft,
      inputs: {
        ...this.draft.inputs,
        [key]: value,
      },
    };
    this.dispatchEvent(
      new CustomEvent("save-draft", {
        detail: updatedDraft,
      })
    );
  }

  renderInputs() {
    const inputSignature = this.draft.codeTemplate?.runtime_input_signature;
    // Parse the input signature if it's a string
    const parsedSignature =
      typeof inputSignature === "string"
        ? JSON.parse(inputSignature || "{}")
        : inputSignature || {};
    console.log("Parsed Input Signature:", parsedSignature);
    const consumedInputs = parsedSignature?.properties?.consumed_inputs?.properties || {};
    const unconsumedInputs = parsedSignature?.properties?.inputs?.properties || {};
    const combinedInputs = { ...consumedInputs, ...unconsumedInputs };
    const inputVars = Object.keys(combinedInputs || {});
    console.log("Input Signature Properties:", inputVars);

    return html`
      <table>
        <colgroup>
          <col class="input-property-col" />
          <col class="input-source-col" />
          <col class="source-config-col" />
        </colgroup>
        <thead>
          <tr>
            <th>${getCopy("input-property")}</th>
            <th>${getCopy("input-value-source")}</th>
            <th>${getCopy("source-config")}</th>
          </tr>
        </thead>
        <tbody>
          ${inputVars.length === 0
            ? html`
                <tr>
                  <td colspan="3" class="empty-row">${getCopy("no-items-currently-available")}</td>
                </tr>
              `
            : inputVars.map(
                (key: string) => html`
                  <tr>
                    <td>${key || "--"}</td>
                    <td>
                      <sl-select
                        .value=${this.draft.inputs?.[key]?.method || ""}
                        @sl-change=${(e: CustomEvent) => {
                          this.setInput(key, {
                            method: (e.target as SlInputElement).value,
                            value: null,
                          });
                          // if ProvidedBy, set value to first role
                          if (
                            (e.target as SlInputElement).value === "ProvidedBy" &&
                            this.draft.roles.length > 0
                          ) {
                            this.setInput(key, {
                              method: "ProvidedBy",
                              value: this.draft.roles[0]?.ct_role_id,
                            });
                          }
                        }}
                      >
                        <sl-option value="ProvidedBy">${getCopy("provided-by")}</sl-option>
                        <sl-option value="ExecutorProvided"
                          >${getCopy("executor-provided")}</sl-option
                        >
                        <sl-option value="ExecutorProvidedPerLink"
                          >${getCopy("executor-provided-per-link")}</sl-option
                        >
                        <sl-option value="Fixed">${getCopy("fixed")}</sl-option>
                        <sl-option value="Query">${getCopy("query")}</sl-option>
                        <sl-option value="Custom">${getCopy("custom")}</sl-option>
                      </sl-select>
                    </td>
                    <td>
                      ${this.draft.inputs?.[key]?.method === "ProvidedBy"
                        ? html`
                            <sl-select
                              .value=${this.draft.inputs?.[key]?.value || ""}
                              @sl-change=${(e: CustomEvent) =>
                                this.setInput(key, {
                                  method: "ProvidedBy",
                                  value: (e.target as SlInputElement).value,
                                })}
                            >
                              ${this.draft.roles.map(
                                role => html`
                                  <sl-option value="${role.ct_role_id || "--"}"
                                    >${role.ct_role_id || "--"}</sl-option
                                  >
                                `
                              )}
                            </sl-select>
                          `
                        : this.draft.inputs?.[key]?.method === "Fixed"
                          ? html`
                              <sl-input
                                type="text"
                                placeholder=${getCopy("enter-fixed-value")}
                                .value=${this.draft.inputs?.[key]?.value || ""}
                                @sl-input=${(e: CustomEvent) =>
                                  this.setInput(key, {
                                    method: "Fixed",
                                    value: (e.target as SlInputElement).value,
                                  })}
                              >
                              </sl-input>
                            `
                          : this.draft.inputs?.[key]?.method === "Query"
                            ? html`
                                <sl-input
                                  type="text"
                                  placeholder=${getCopy("enter-query-value")}
                                  .value=${this.draft.inputs?.[key]?.value || ""}
                                  @sl-input=${(e: CustomEvent) =>
                                    this.setInput(key, {
                                      method: "Query",
                                      value: (e.target as SlInputElement).value,
                                    })}
                                >
                                </sl-input>
                              `
                            : this.draft.inputs?.[key]?.method === "Custom"
                              ? html`
                                  <sl-input
                                    type="text"
                                    placeholder=${getCopy("enter-custom-value")}
                                    .value=${this.draft.inputs?.[key]?.value || ""}
                                    @sl-input=${(e: CustomEvent) =>
                                      this.setInput(key, {
                                        method: "Custom",
                                        value: (e.target as SlInputElement).value,
                                      })}
                                  >
                                  </sl-input>
                                `
                              : "--"}
                    </td>
                  </tr>
                `
              )}
        </tbody>
      </table>
    `;
  }

  /** Step 2 (Basic Info): agreement title + who-can-execute. */
  private renderDetailsSection(): TemplateResult {
    return html`
      <div class="form-group full-width stacked-field">
        <h4>${getCopy("agreement-title")}:</h4>
        <sl-input
          id="agreement-title"
          type="text"
          placeholder=${getCopy("enter-agreement-title")}
          .value=${this.draft.title && this.draft.title != "Untitled" ? this.draft.title : ""}
          required
          @sl-input=${(e: CustomEvent) => {
            this.changeTitle(e);
          }}
        ></sl-input>
      </div>
      <div class="section">
        <div class="form-section">
          <div class="form-group full-width stacked-field">
            <h4>${getCopy("who-can-execute")}:</h4>
            <div class="executor-row">
              <sl-select
                id="executor-select"
                class="executor-select"
                placeholder=${getCopy("authorized-agent")}
                .value=${this.draft.executorSelectType}
                @sl-change=${(e: CustomEvent) => {
                  this.changeExecutorSelectType(e);
                }}
              >
                <sl-option value="anyone">
                  <sl-icon library="material" name="globe" slot="prefix"></sl-icon>
                  ${getCopy("anyone")}
                </sl-option>
                <sl-option value="authorized">
                  <sl-icon library="material" name="lock" slot="prefix"></sl-icon>
                  ${getCopy("authorized-agent")}
                </sl-option>
              </sl-select>

              ${this.draft.executorSelectType === "authorized"
                ? html`
                    <select-contact
                      id="executor-input"
                      class="executor-contact"
                      theme="dark"
                      .selectedPubkey=${this.draft.executor}
                      @contact-selected=${(e: CustomEvent) => {
                        this.changeExecutor(e.detail?.pubkey);
                      }}
                    ></select-contact>
                  `
                : ""}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  /** Step 3 (Roles): role table reused from the original combined form. */
  private renderRolesSection(): TemplateResult {
    return html`
      <div class="section">
        <div class="form-section">
          <div class="form-group full-width">
            <h4>${getCopy("roles")}</h4>
            <table id="roles-outer">
              <thead>
                <tr>
                  <th>${getCopy("role-id")}</th>
                  <th>${getCopy("role-name-placeholder")}</th>
                  <th>${getCopy("role-description-placeholder")}</th>
                  <th>${getCopy("role-available-to")}</th>
                </tr>
              </thead>
              <tbody>
                ${this.draft.roles.length === 0
                  ? html`
                      <tr>
                        <td colspan="4" class="empty-row">
                          ${getCopy("no-items-currently-available")}
                        </td>
                      </tr>
                    `
                  : this.draft.roles.map(
                      (role, index) => html`
                        <tr>
                          <td>${role.ct_role_id || "--"}</td>
                          <td>
                            <sl-input
                              class="role-name"
                              type="text"
                              placeholder=${getCopy("add-a-name")}
                              .value=${role.display_name}
                              @sl-input=${(e: CustomEvent) => {
                                this.handleRoleChange(e, index, "display_name");
                              }}
                            ></sl-input>
                          </td>
                          <td>
                            <sl-textarea
                              class="role-description"
                              type="text"
                              .value=${role.description}
                              @sl-input=${(e: CustomEvent) => {
                                this.handleRoleChange(e, index, "description");
                              }}
                            ></sl-textarea>
                          </td>
                          <td>
                            <sl-select
                              .value=${role.qualificationType}
                              @sl-change=${(e: CustomEvent) => {
                                this.handleRoleChange(e, index, "qualificationType");
                              }}
                            >
                              <sl-option value="anyone">Anyone</sl-option>
                              <sl-option value="authorized">Authorized</sl-option>
                            </sl-select>
                            ${role.qualificationType?.toLowerCase() === "authorized"
                              ? html`
                                  ${Array.isArray(role.qualificationValue)
                                    ? role.qualificationValue.map(
                                        agent => html`
                                          <div class="row agent">
                                            <contact-label
                                              theme="dark"
                                              pubkey=${agent}
                                            ></contact-label>
                                            <sl-button
                                              variant="transparent"
                                              size="small"
                                              @click=${() => this.removeRoleAgent(index, agent)}
                                            >
                                              <sl-icon
                                                library="material"
                                                slot="prefix"
                                                name="close"
                                              ></sl-icon>
                                            </sl-button>
                                          </div>
                                        `
                                      )
                                    : role.qualificationValue
                                      ? html`
                                          <div class="row agent">
                                            <contact-label
                                              theme="dark"
                                              pubkey=${null}
                                            ></contact-label>
                                            <sl-button
                                              variant="transparent"
                                              size="small"
                                              @click=${() =>
                                                this.removeRoleAgent(
                                                  index,
                                                  role.qualificationValue as unknown as string
                                                )}
                                            >
                                              <sl-icon
                                                library="material"
                                                slot="prefix"
                                                name="close"
                                              ></sl-icon>
                                            </sl-button>
                                          </div>
                                        `
                                      : "--"}
                                  <br />
                                  <select-contact
                                    id="role-qualification-value-${index}"
                                    placeholder="Select agent"
                                    theme="dark"
                                    .selectedPubkey=${this.resetSelectValue}
                                    @contact-selected=${(e: CustomEvent) => {
                                      console.log("Selected PubKey:", e);
                                      this.addRoleAgent(index, e.detail?.pubkey);
                                    }}
                                  ></select-contact>
                                `
                              : ""}
                          </td>
                        </tr>
                      `
                    )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  /** Step 4 (Input Rules): input mapping table. */
  private renderInputsSection(): TemplateResult {
    return html`
      <div class="section">
        <div class="form-section">
          <div class="form-group full-width">
            <h4>${getCopy("input-rules")}</h4>
            ${this.renderInputs()}
          </div>
        </div>
      </div>
    `;
  }

  override render() {
    let body: TemplateResult;
    switch (this.section) {
      case "roles":
        body = this.renderRolesSection();
        break;
      case "inputs":
        body = this.renderInputsSection();
        break;
      case "details":
      default:
        body = this.renderDetailsSection();
        break;
    }

    return html`
      <div class="agent-keys">
        <form id="form">${body}</form>
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    css`
      .agents {
        margin: 1em 0;
        display: flex;
        flex-direction: column;
        gap: 1em;
      }

      .agent {
        display: flex;
        gap: 8px;
      }

      .inline-field {
        display: flex;
        align-items: baseline;
        gap: 12px;
      }

      .inline-field h4 {
        margin: 0;
        margin-right: 2rem;
        white-space: nowrap;
      }

      /* Step 2 (Basic Info) field layout: label on top, input full-width below.
         Replaces the old .inline-field row layout that squeezed the executor
         dropdown so tightly that its selected value was truncated. */
      .stacked-field {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 8px;
      }

      .stacked-field h4 {
        margin: 0;
        white-space: nowrap;
      }

      .stacked-field sl-input,
      .stacked-field .executor-row {
        width: 100%;
      }

      /* Side-by-side layout for the "who can execute" dropdown + contact picker.
         Give the dropdown a generous min-width so options like "Authorized Agent"
         render without the value being truncated to "Authorized Ag…". */
      .executor-row {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
        align-items: stretch;
      }

      .executor-row .executor-select {
        flex: 0 0 auto;
        width: 240px;
        min-width: 200px;
      }

      .executor-row .executor-contact {
        flex: 1 1 320px;
        min-width: 240px;
      }

      .empty-row {
        text-align: center;
        padding: 24px;
        color: var(--sl-color-neutral-400);
        font-style: italic;
        cursor: default;
      }

      #units-outer > table {
        background: var(--sl-color-neutral-400);
        border-radius: var(--sl-border-radius-large);
        border: 1px solid var(--sl-color-neutral-400);
        outline: 1px solid var(--sl-color-neutral-400);
        border-collapse: collapse;
        overflow: hidden;
      }

      table tr:not(:last-child) td,
      table tr:not(:last-child) th {
        border-bottom: 1px solid var(--sl-color-neutral-400);
      }

      table {
        width: 100%;
        border-collapse: separate;
        border-spacing: 0;
        table-layout: fixed;
        border: 1px solid var(--sl-color-neutral-400);
        border-radius: 8px;
        overflow: hidden;
      }

      th {
        padding: 12px 16.5px;
        text-align: left;
        font-weight: 600;
        font-size: 16px;
        background-color: var(--sl-color-neutral-700) !important;
        color: var(--sl-color-neutral-0);
      }

      tr {
        vertical-align: top;
        background: var(--sl-color-neutral-800) !important;
      }

      td {
        padding: 8px;
        word-break: break-word;
        overflow-wrap: break-word;
      }

      .input-property-col {
        width: 30%;
      }
      .input-source-col {
        width: 30%;
      }
      .source-config-col {
        width: 40%;
      }

      td > sl-select {
        margin-bottom: 8px;
      }

      sl-input.role-name {
        max-width: 245px;
      }

      sl-input.role-description {
        max-width: 410px;
      }

      sl-input::part(input),
      sl-textarea::part(textarea) {
        user-select: text !important;
        -webkit-user-select: text !important;
        cursor: text !important;
        background-color: var(--sl-color-neutral-800) !important;
        border-color: var(--sl-color-neutral-400) !important;
        font-size: 16px !important;
        padding: 10px !important;
        color: var(--sl-color-neutral-0) !important;
      }

      sl-textarea::part(textarea) {
        /* min-height: 100px; */
      }

      sl-input::part(base) {
        background-color: var(--sl-color-neutral-800) !important;
      }

      sl-button[variant="secondary"]::part(base):hover {
        background-color: var(--sl-color-neutral-700);
      }

      sl-button[variant="secondary"]::part(prefix) {
        color: var(--sl-color-neutral-0);
      }

      sl-label {
        color: var(--sl-color-neutral-0);
      }

      .add-agent {
        display: flex;
        gap: 1em;
      }

      .add-unit {
        padding: 8.25px 16.5px;
      }

      .color-picker-container {
        display: flex;
        align-items: center;
        gap: 20px;
      }

      h3 {
        font-size: 24px;
      }

      h3 span {
        font-weight: 400;
      }

      h4 {
        font-size: 18px;
        margin: 1rem 0 12px;
        color: var(--sl-color-neutral-0);
        font-weight: 600;
      }

      h5 {
        font-size: 16px;
        margin: 20px 0 12px;
        color: var(--sl-color-neutral-700);
      }

      .section {
        border-radius: 8px;
        margin-top: 24px;
        display: flex;
      }

      .form-section {
        display: flex;
        flex-direction: column;
        gap: 24px;
      }

      #short-code {
        width: 50%;
      }

      .form-group {
        margin-bottom: 16px;
      }

      .form-group.full-width {
        grid-column: span 2;
      }

      .form-group.required-field label::after {
        content: " *";
        color: var(--sl-color-danger-600);
      }

      .form-group label {
        display: block;
        margin-bottom: 8px;
        color: var(--sl-color-neutral-0);
      }

      .helper-text {
        margin-top: 6px;
        font-size: 12px;
        color: var(--sl-color-neutral-600);
      }

      .currency-item {
        display: grid;
        grid-template-columns: 1fr 1fr 2fr;
        gap: 16px;
        margin-bottom: 20px;
      }

      .service-units {
        display: flex;
        flex-direction: column;
        gap: 16px;
      }

      .service-unit-item {
        display: grid;
        grid-template-columns: 1fr 1fr 2fr auto;
        gap: 16px;
        padding: 16px;
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border-radius: 8px;
        align-items: flex-end;
        border: 1px solid var(--sl-color-neutral-200);
        margin-bottom: 8px;
      }

      .empty-state {
        padding: 24px;
        text-align: center;
        background: var(--unyt-main-bg);
        background-size: var(--unyt-main-bg-size);
        border-radius: 8px;
        color: var(--sl-color-neutral-500);
        font-style: italic;
        border: 1px solid var(--sl-color-neutral-200);
        margin-bottom: 16px;
      }

      .row.agent {
        margin: 8px 0;
      }

      .row.agent sl-icon {
        color: var(--sl-color-neutral-50);
      }

      sl-button[variant="pill"]::part(base) {
        border-radius: 100px;
        padding: 8px 16px;
        font-size: 14px;
        font-weight: 500;
        background-color: var(--sl-color-neutral-500);
        color: var(--sl-color-neutral-0);
      }

      sl-button[variant="pill"]::part(base):hover {
        background-color: var(--sl-color-neutral-400);
      }

      sl-button[variant="secondary"]::part(base) {
        background-color: var(--sl-color-neutral-800);
        border-color: var(--sl-color-neutral-600);
      }

      /* The wizard's sl-input/sl-textarea elements render with the global
         customStyles palette (near-white --unyt-input-bg + dark --sl-input-color
         text). The sl-select triggers should match so that selected values such
         as "Authorized Agent", "Anyone", "Fixed Value" remain readable instead
         of rendering as white-on-white. Both the closed trigger (combobox) and
         the open panel (listbox) use the same light surface; option text uses
         the same dark color as a sibling sl-input. */
      sl-select::part(combobox) {
        background-color: var(--unyt-input-bg);
        border-color: var(--sl-color-neutral-300);
        color: var(--sl-color-neutral-700);
      }

      sl-select::part(listbox) {
        background-color: var(--unyt-input-bg);
        border-color: var(--sl-color-neutral-300);
      }

      /* Closed-trigger value text + placeholder. Dark on light so the selection
         is just as legible as the typed text in a sibling sl-input. */
      sl-select::part(display-input) {
        color: var(--sl-color-neutral-700);
        font-weight: var(--sl-font-weight-normal);
      }

      sl-select::part(display-input)::placeholder {
        color: var(--sl-color-neutral-500);
      }

      sl-select::part(expand-icon) {
        color: var(--sl-color-neutral-700);
      }

      sl-option::part(base) {
        color: var(--sl-color-neutral-700);
        background-color: var(--unyt-input-bg);
      }

      sl-option:hover::part(base),
      sl-option[data-highlighted]::part(base) {
        background-color: var(--sl-color-neutral-200);
      }

      /* Currently-selected option in the open dropdown gets the primary
         highlight whether the dropdown is showing or the option is hovered. */
      sl-option[aria-selected="true"]::part(base) {
        background-color: var(--sl-color-primary-600);
        color: var(--sl-color-neutral-0);
      }

      sl-option::part(prefix) {
        color: var(--sl-color-neutral-700);
        margin-inline-end: 0.5rem;
      }

      .action-buttons {
        display: flex;
        gap: 1em;
      }
    `,
    customStyles,
  ];
}
