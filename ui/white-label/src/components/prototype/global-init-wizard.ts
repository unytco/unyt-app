import { encodeHashToBase64 } from "@holochain/client";
import { html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { Task } from "@lit/task";
import { getUnitTypeCopy } from "../../copy/unit-types";
import { connectionService } from "../../services";
import { agreementService } from "../../services/components/agreement/agreement-service";
import { globalDefinitionService } from "../../services/components/global-definition-service";
import { sharedStyles } from "../../styles/global-css";
import { wizardShellFrameStyles } from "../common/wizard-shell.styles";
import { renderWizardShell } from "../common/wizard-shell-inner";
import type { WizardNavStep } from "../common/wizard-step-nav";
import "../common/wizard-step-nav";
import { globalInitWizardContentStyles } from "./global-init-wizard-content.styles";
import type { SmartAgreement } from "../../types/agreement";
import type {
  GlobalDefinition,
  GlobalDefinitionInput,
  InitializeGlobalDefinition,
  MigrationConfigInput,
} from "../../types/global";
import type { GlobalUnit, UnitConfigModalData, UnitDetail } from "../../types/lane";
import { getUnytTypeName } from "../../types/lane";
import { BackPressController } from "../../utils/back-press";
import { IS_CIRCULO_RELEASE, IS_RIDESHARE_RELEASE } from "../../utils/conts";
import { MICROSECONDS_PER_DAY, NEW_NETWORK_WINDOW_DAYS } from "../../utils/definition-window";
import { agreementsForBridgingAgent, loadAllAgreements } from "../../utils/init_script";
import { normalizeOptionalHash } from "../../utils/normalizeOptionalHash";
import { FEE_COLLECTION_TEMPLATE } from "../../utils/smart_agreement_library_reader";
import "../dropdowns/select-contact";
import "../identicon/identicon-component";
import "../inputs/select-unit-type";
import "../inputs/unit-type-properties";
import "../modals/unit-config-modal";
import "./service-unit-card";

type WizardStep =
  | "library"
  | "units"
  | "dates"
  | "system-agreements"
  | "special-agents"
  | "lane-raves"
  | "additional"
  | "migration"
  | "confirmation";

@customElement("global-init-wizard")
export class GlobalInitWizard extends LitElement {
  @property({ type: Object }) globalDefinition: GlobalDefinition | null = null;
  @property({ type: Boolean }) isOpen = false;
  @property({ type: Boolean }) isProgenitorContext = false;

  private _back = new BackPressController(
    this,
    () => this.isOpen,
    () => this.closeWizard()
  );

  @state() private currentStep: WizardStep = "library";
  @state() private completedSteps: Set<WizardStep> = new Set();
  @state() private formData: GlobalDefinitionInput | null = null;
  @state() private newUnitDefinitions: GlobalUnit[] = [];
  @state() private existingUnits: UnitDetail[] = [];
  @state() private loadingDefaults = false;
  @state() private allAgreements: SmartAgreement[] = [];
  @state() private systemAgreements: SmartAgreement[] = [];
  @state() private laneAgreements: SmartAgreement[] = [];
  @state() private loadingAgreements = false;
  @state() private isSubmitting = false;
  @state() private libraryLoaded = false;
  @state() private libraryLoading = false;
  @state() private checkingLibrary = false;
  @state() private originalFormData: GlobalDefinitionInput | null = null;
  @state() private validationErrors: Map<string, string> = new Map();
  @state() private _delayingClose = false;
  @state() private unitModalOpen: boolean = false;
  @state() private editingUnitIndex: number | null = null;
  @state() private unitModalData: UnitConfigModalData | null = null;

  private agreementIds: Map<string, string> | null = null;
  private _cachedLibrary: any[] | null = null;

  private async withMinDelay<T>(task: Promise<T>, delay: number = 500): Promise<T> {
    const [result] = await Promise.all([task, new Promise(resolve => setTimeout(resolve, delay))]);
    return result;
  }

  // The migration-config step is progenitor-only (it is the GD-write surface for the
  // migration config) — included ONLY in a progenitor context, gated here so it never
  // renders, labels, dispatches, or validates for a non-progenitor (AC 5).
  private get steps(): WizardStep[] {
    return [
      "library",
      "units",
      "dates",
      "system-agreements",
      "special-agents",
      "lane-raves",
      "additional",
      ...(this.isProgenitorContext ? (["migration"] as WizardStep[]) : []),
      "confirmation",
    ];
  }

  override async connectedCallback() {
    super.connectedCallback();
    if (this.isOpen) {
      await this.initializeWizard();
    }
  }

  private _initWizardTask = new Task(this, {
    args: () => [this.isOpen] as const,
    task: async ([isOpen]) => {
      if (!isOpen) return;
      await this.initializeWizard();
    },
    autoRun: true,
  });

  override updated(changedProperties: Map<string | number | symbol, unknown>) {
    if (changedProperties.has("currentStep")) {
      this.scrollToActiveStep();
    }
  }

  private scrollToActiveStep() {
    const nav = this.shadowRoot?.querySelector("wizard-step-nav");
    const activeItem = nav?.shadowRoot?.querySelector(".step-item.active");
    if (activeItem) {
      activeItem.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
        inline: "end",
      });
    }
  }

  private handleSelectHide(e: CustomEvent) {
    if (this._delayingClose) {
      e.preventDefault();
    }
  }

  private onSelectChange(e: any, callback: (val: string) => void) {
    callback(e.target.value);
    this._delayingClose = true;
    setTimeout(() => {
      this._delayingClose = false;
      const select = e.target;
      if (select && typeof select.hide === "function") {
        select.hide();
      }
    }, 500);
  }

  private async initializeWizard() {
    this.checkingLibrary = true;

    try {
      console.log("Initializing wizard, checking library status...");
      // Check library status first - don't load anything yet
      const library = await this.withMinDelay(this.checkLibraryStatus());
      // Cache library for future use
      this._cachedLibrary = library;

      // If library is already loaded, proceed with loading everything else
      if (this.libraryLoaded && library) {
        console.log("Library already loaded, fetching agreement IDs...");
        this.agreementIds = await loadAllAgreements(library);
        await this.loadWizardData();
      }
    } catch (e: any) {
      console.error("Error initializing wizard:", e);
      this.libraryLoaded = false;
      alert(`Failed to load library: ${e.message}`);
    } finally {
      this.checkingLibrary = false;
    }
  }

  private async loadWizardData() {
    this.loadingDefaults = true;

    try {
      console.log("Loading wizard data...");
      await this.withMinDelay(
        (async () => {
          // Load existing units if editing
          if (this.globalDefinition) {
            await this.loadExistingUnits();
            // An edit builds on the newest definition, not the one in force: if a
            // change is already waiting for its boundary, editing the one in
            // force would write that change back out.
            const newest = await globalDefinitionService
              .getLatestGlobalDefinition()
              .catch(() => this.globalDefinition);
            this.formData = this.convertGlobalToInput(newest ?? this.globalDefinition);
            // Store original for comparison
            this.originalFormData = JSON.parse(JSON.stringify(this.formData));
            this.newUnitDefinitions = [];
          } else {
            // Get defaults for new initialization
            this.formData = await this.getDefaultGlobal();
            // Store original for comparison
            this.originalFormData = JSON.parse(JSON.stringify(this.formData));
            // Add default unit
            let unit_definitions: GlobalUnit = {
              unit_type: { MonetaryUnit: { precision: 6, is_external: false } },
              unit_symbol: "ZF",
              unit_name: "Fuel",
              unit_description: "Base Unit",
              unit_color: "#02b4b3",
            };
            if (IS_CIRCULO_RELEASE()) {
              unit_definitions = {
                unit_type: { MonetaryUnit: { precision: 6, is_external: false } },
                unit_symbol: "CIRC",
                unit_name: "Circulo Unit",
                unit_description: "Base Unit",
                unit_color: "#02b4b3",
              };
            } else if (IS_RIDESHARE_RELEASE()) {
              unit_definitions = {
                unit_type: { MonetaryUnit: { precision: 6, is_external: false } },
                unit_symbol: "RE",
                unit_name: "Ride Euros",
                unit_description: "Base Unit for Rideshare co-op",
                unit_color: "#02b4b3",
              };
            }
            this.newUnitDefinitions = [unit_definitions];
          }

          // Load agreements for dropdowns
          await this.loadAgreements();
        })()
      );
    } catch (e) {
      console.error("Error loading wizard data:", e);
    } finally {
      this.loadingDefaults = false;
    }
  }

  private async checkLibraryStatus(): Promise<any[] | null> {
    try {
      const library = await connectionService.enqueueZomeCall({
        cap_secret: null,
        role_name: "alliance",
        zome_name: "transactor",
        fn_name: "get_code_templates_lib",
        payload: null,
      });

      const systemTemplate = (library as any[]).find(
        (template: any) => template.title === "__system_credit_limit_computation"
      );

      this.libraryLoaded = !!systemTemplate;
      return library as any[];
    } catch (e) {
      console.error("Error checking library status:", e);
      this.libraryLoaded = false;
      return null;
    }
  }

  private async loadLibrary() {
    this.libraryLoading = true;
    try {
      await this.withMinDelay(
        (async () => {
          this.agreementIds = await loadAllAgreements(this._cachedLibrary ?? undefined);
          this._cachedLibrary = null;
          this.libraryLoaded = true;
          this.completedSteps.add("library");
          // Now that library is loaded, load all the wizard data
          await this.loadWizardData();
        })()
      );
      // Automate progression to next step if library was just (manually) loaded
      this.nextStep();
    } catch (e: any) {
      console.error("Failed to load library:", e);
      alert(`Failed to load library: ${e.message}`);
    } finally {
      this.libraryLoading = false;
    }
  }

  private async loadExistingUnits() {
    try {
      this.existingUnits = await globalDefinitionService.getGlobalUnitsDetails();
    } catch (e) {
      console.error("Error loading existing units:", e);
      this.existingUnits = [];
    }
  }

  private async loadAgreements() {
    this.loadingAgreements = true;
    try {
      const [systemAgreements, laneAgreements, publicAgreements] = await Promise.all([
        agreementService.getAgreements("System", false),
        agreementService.getAgreements("Lane", false),
        agreementService.getAgreements("Public", false),
      ]);
      console.log("All agreements:", this.allAgreements);

      this.systemAgreements = (systemAgreements as any[]).flat() || [];
      this.laneAgreements = (laneAgreements as any[]).flat() || [];
      let publicAgreementsList = (publicAgreements as any[]).flat() || [];
      this.allAgreements = [
        ...this.systemAgreements,
        ...this.laneAgreements,
        ...publicAgreementsList,
      ];
      // add to lane agreements
      this.laneAgreements = [...this.laneAgreements, ...publicAgreementsList];
    } catch (e) {
      console.error("Error loading agreements:", e);
      this.allAgreements = [];
      this.systemAgreements = [];
      this.laneAgreements = [];
    } finally {
      this.loadingAgreements = false;
    }
  }

  private convertGlobalToInput(global: GlobalDefinition): GlobalDefinitionInput {
    const oracles = (global as any).oracles;
    return {
      lane_def: {
        effective_start_date: global.lane_def.effective_start_date,
        expiration_date: global.lane_def.expiration_date,
        special_agents: global.lane_def.special_agents,
        rave_agreements: global.lane_def.rave_agreements,
        additional_special_agents: global.lane_def.additional_special_agents || [],
        additional_rave_agreements: global.lane_def.additional_rave_agreements || [],
      },
      oracles: {
        pricing_oracle: oracles?.pricing_oracle ? encodeHashToBase64(oracles.pricing_oracle) : null,
      },
      system_rave_agreements: global.system_rave_agreements,
      unit_recovery: global.unit_recovery ?? null,
      // Round-trip the committed migration config so editing an existing GD preserves it
      // (conditional spread: never set the optional field to an explicit undefined).
      ...(global.migration
        ? {
            migration: {
              closing_notaries: global.migration.closing_notaries.map(encodeHashToBase64),
              closing_threshold: global.migration.closing_threshold,
              upgrade_targets: global.migration.upgrade_targets.map(encodeHashToBase64),
              opening_predecessors: global.migration.opening_predecessors.map(predecessor => ({
                dna_hash: encodeHashToBase64(predecessor.dna_hash),
                notaries: predecessor.notaries.map(encodeHashToBase64),
                threshold: predecessor.threshold,
              })),
            },
          }
        : {}),
    };
  }

  private async getDefaultGlobal(): Promise<GlobalDefinitionInput> {
    // Backdate by 10 minutes to account for clock skew between agents/machines
    const now = (Date.now() - 10 * 60 * 1000) * 1000;
    const daysFromNow = now + NEW_NETWORK_WINDOW_DAYS * MICROSECONDS_PER_DAY;

    const meRaw = await connectionService.enqueueZomeCall({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "whoami",
      payload: null,
    });
    const me = encodeHashToBase64(meRaw);

    const agreementIds = this.agreementIds || (await loadAllAgreements());
    this.agreementIds = agreementIds;
    console.log("Agreement IDs found in library:", Array.from(agreementIds.keys()));

    const creditLimitAgreementId = agreementIds.get("__system_credit_limit_computation") || "";
    const proofOfServiceAgreementId = agreementIds.get(FEE_COLLECTION_TEMPLATE) || "";
    // The adjustment and the bridge are optional (backend expects Option<ActionHashB64>)
    const credit_limit_adjustment = agreementIds.get("__system_credit_limit_adjustment") || null;
    const bridging_agreement = agreementIds.get("_lane_bridging_yf") || null;
    const lane_proof_of_service = agreementIds.get("_lane_proof_of_service") || "";

    if (!creditLimitAgreementId)
      console.warn("MANDATORY agreement not found: __system_credit_limit_computation");
    if (!proofOfServiceAgreementId)
      console.warn(`MANDATORY agreement not found: ${FEE_COLLECTION_TEMPLATE}`);
    if (!lane_proof_of_service)
      console.warn("MANDATORY agreement not found: _lane_proof_of_service");

    return {
      lane_def: {
        effective_start_date: now,
        expiration_date: daysFromNow,
        special_agents: {
          bridging_agent: {
            pub_key: me,
            address_book_data: {},
          },
          ops_accounts: [],
          service_infrastructure_account: {
            pub_key: me,
            address_book_data: {},
          },
        },
        rave_agreements: {
          credit_limit_adjustment,
          bridging_agreement,
          proof_of_service: lane_proof_of_service,
        },
        additional_special_agents: [],
        additional_rave_agreements: [],
      },
      oracles: {
        pricing_oracle: null,
      },
      system_rave_agreements: {
        compute_credit_limit: creditLimitAgreementId || "",
        compute_transaction_fee: {
          agreement: proofOfServiceAgreementId || "",
          unit_fees: [],
        },
      },
      unit_recovery: null,
    };
  }

  private getStepIndex(step: WizardStep): number {
    return this.steps.indexOf(step);
  }

  private getStepLabel(step: WizardStep): string {
    const labels: Record<WizardStep, string> = {
      library: "Load Library",
      units: "Unit Definitions",
      dates: "Date Configuration",
      "system-agreements": "System Agreements",
      "special-agents": "Special Agents",
      "lane-raves": "Lane RAVEs",
      additional: "Additional Info",
      migration: "Migration Config",
      confirmation: "Confirmation",
    };
    return labels[step];
  }

  private validateCurrentStep(): boolean {
    if (!this.formData) return false;

    this.validationErrors.clear();

    switch (this.currentStep) {
      case "units":
        // Validate that all new units have required fields
        this.newUnitDefinitions.forEach((unit, index) => {
          if (!unit.unit_symbol || unit.unit_symbol.trim() === "") {
            this.validationErrors.set(`unit-symbol-${index}`, "Unit symbol is required");
          }
          if (!unit.unit_name || unit.unit_name.trim() === "") {
            this.validationErrors.set(`unit-name-${index}`, "Unit name is required");
          }
        });
        return this.validationErrors.size === 0;
      case "special-agents":
        // Validate that all agents in arrays are selected (not empty)
        this.formData.lane_def.special_agents.ops_accounts.forEach((agent, index) => {
          if (!agent.pub_key || agent.pub_key.trim() === "") {
            this.validationErrors.set(`ops-account-${index}`, "Please select an agent");
          }
        });
        return this.validationErrors.size === 0;
      case "additional":
        // Validate that all additional agents and agreements are selected
        this.formData.lane_def.additional_special_agents.forEach((agent, index) => {
          if (!agent.pub_key || agent.pub_key.trim() === "") {
            this.validationErrors.set(
              `additional-special-agent-${index}`,
              "Please select an agent"
            );
          }
        });
        this.formData.lane_def.additional_rave_agreements.forEach((agreementId, index) => {
          if (!agreementId || agreementId.trim() === "") {
            this.validationErrors.set(`additional-rave-${index}`, "Please select an agreement");
          }
        });
        return this.validationErrors.size === 0;
      case "migration": {
        const mig = this.formData.migration;
        // No migration config set → leave the existing on-chain config untouched (valid).
        if (!mig) return true;
        // M-of-N invariant (mirrors rave_engine MigrationConfig / the DNA validator): a
        // threshold never exceeds its list size, and a non-empty list needs M >= 1 (empty
        // list ⇒ M = 0). Self-referential upgrade targets are additionally rejected on-chain.
        const inRange = (m: number, n: number) => m <= n && (n === 0 ? m === 0 : m >= 1);
        if (!inRange(mig.closing_threshold, mig.closing_notaries.length)) {
          this.validationErrors.set(
            "migration-closing",
            "Closing threshold must be between 1 and the number of closing notaries (0 only when empty)."
          );
        }
        if (mig.closing_notaries.some(k => !k.trim())) {
          this.validationErrors.set(
            "migration-closing-keys",
            "Closing notary keys cannot be blank."
          );
        }
        if (new Set(mig.closing_notaries).size !== mig.closing_notaries.length) {
          this.validationErrors.set(
            "migration-closing-dup",
            "Closing notary keys must be distinct."
          );
        }
        if (mig.upgrade_targets.some(t => !t.trim())) {
          this.validationErrors.set(
            "migration-targets-blank",
            "Upgrade target DNA hashes cannot be blank."
          );
        }
        if (new Set(mig.upgrade_targets).size !== mig.upgrade_targets.length) {
          this.validationErrors.set("migration-targets-dup", "Upgrade targets must be distinct.");
        }
        const predDnas = mig.opening_predecessors.map(p => p.dna_hash);
        if (predDnas.some(d => !d.trim())) {
          this.validationErrors.set(
            "migration-pred-blank",
            "Predecessor DNA hashes cannot be blank."
          );
        }
        if (new Set(predDnas).size !== predDnas.length) {
          this.validationErrors.set(
            "migration-pred-dup",
            "Each predecessor DNA can appear only once."
          );
        }
        mig.opening_predecessors.forEach((p, i) => {
          if (p.notaries.length === 0 || !inRange(p.threshold, p.notaries.length)) {
            this.validationErrors.set(
              `migration-pred-threshold-${i}`,
              "Each predecessor needs at least one notary and a threshold between 1 and its notary count."
            );
          }
          if (p.notaries.some(k => !k.trim())) {
            this.validationErrors.set(
              `migration-pred-keys-${i}`,
              "Predecessor notary keys cannot be blank."
            );
          }
          if (new Set(p.notaries).size !== p.notaries.length) {
            this.validationErrors.set(
              `migration-pred-keys-dup-${i}`,
              "A predecessor's notary keys must be distinct."
            );
          }
        });
        return this.validationErrors.size === 0;
      }
      default:
        return true; // No validation needed for other steps
    }
  }

  private nextStep() {
    if (!this.validateCurrentStep()) {
      this.requestUpdate(); // Trigger re-render to show validation errors
      return;
    }

    const currentIndex = this.getStepIndex(this.currentStep);
    if (currentIndex < this.steps.length - 1) {
      this.completedSteps.add(this.currentStep);
      this.currentStep = this.steps[currentIndex + 1] as WizardStep;
      this.validationErrors.clear(); // Clear errors when moving to next step
    }
  }

  private prevStep() {
    const currentIndex = this.getStepIndex(this.currentStep);
    if (currentIndex > 0) {
      this.currentStep = this.steps[currentIndex - 1] as WizardStep;
    }
  }

  private closeWizard() {
    this.isOpen = false;
    this.currentStep = "library";
    this.completedSteps.clear();
    this._cachedLibrary = null;
    this.dispatchEvent(
      new CustomEvent("close", {
        bubbles: true,
        composed: true,
      })
    );
  }

  private async handleSubmit() {
    if (!this.formData || this.isSubmitting) {
      return;
    }

    console.log("GlobalInitWizard: Submitting system configuration...", this.formData);
    // Add alert for expected/default agreements
    if (
      !this.formData.system_rave_agreements.compute_credit_limit ||
      this.formData.system_rave_agreements.compute_credit_limit === "" ||
      !this.formData.system_rave_agreements.compute_transaction_fee.agreement ||
      this.formData.system_rave_agreements.compute_transaction_fee.agreement === ""
    ) {
      alert("Missing mandatory system agreements. Please ensure the library is loaded correctly.");
      this.isSubmitting = false;
      return;
    }

    this.isSubmitting = true;

    try {
      const { lane_def } = this.formData;
      lane_def.rave_agreements = await agreementsForBridgingAgent(
        lane_def.rave_agreements,
        lane_def.special_agents.bridging_agent.pub_key
      );
      const payload: InitializeGlobalDefinition = {
        global_definition: {
          lane_def: this.formData.lane_def,
          oracles: this.formData.oracles ?? { pricing_oracle: null },
          system_rave_agreements: this.formData.system_rave_agreements,
          unit_recovery: this.formData.unit_recovery,
        },
        new_unit_definitions: this.newUnitDefinitions.map(definition => ({
          definition,
          fee: null,
        })),
        // The migration config rides at the TOP LEVEL — the extern reads it there (not
        // nested in global_definition) and preserves the existing config when it is absent.
        // Emit it ONLY from a progenitor context (where the migration step was shown +
        // validated); a non-progenitor edit, or any non-wizard write, omits it so the extern
        // preserves the on-chain config rather than re-writing a round-tripped value.
        ...(this.isProgenitorContext && this.formData.migration
          ? { migration: this.formData.migration }
          : {}),
      };

      this.dispatchEvent(
        new CustomEvent("submit", {
          detail: payload,
          bubbles: true,
          composed: true,
        })
      );
    } catch (e: any) {
      console.error("Failed to submit:", e);
      alert(`Failed to submit: ${e.message}`);
    } finally {
      this.isSubmitting = false;
    }
  }

  setSubmittingComplete() {
    this.isSubmitting = false;
  }

  private _globalNavSteps(): WizardNavStep[] {
    return this.steps.map((step, index) => ({
      key: step,
      label: this.getStepLabel(step),
      number: index + 1,
    }));
  }

  private _globalCompletedKeys(): string[] {
    return this.steps.filter(s => this.completedSteps.has(s));
  }

  private _globalWizardContentClass(): string {
    const parts = [`step-${this.currentStep}`];
    if (this.currentStep === "confirmation") {
      parts.push("step-confirmation");
    }
    return parts.join(" ");
  }

  private renderLibraryStep() {
    const isLoading = this.checkingLibrary || this.libraryLoading || this.loadingDefaults;

    return html`
      <div class="step-content">
        <div class="step-inner-content">
          ${isLoading
            ? html`
                <div class="loading-container">
                  <div class="loading-dots">
                    <span class="dot">.</span>
                    <span class="dot">.</span>
                    <span class="dot">.</span>
                  </div>
                </div>
              `
            : this.libraryLoaded
              ? html`
                  <div class="fade-in-content">
                    <h3>Library Status</h3>
                    <p>The RAVE library is already loaded. You can proceed to the next step.</p>
                  </div>
                `
              : html`
                  <div class="fade-in-content">
                    <h3>Load RAVE Library</h3>
                    <p>
                      The RAVE library contains code templates and smart agreements needed for
                      system initialization. Would you like to load it now, or skip if you plan to
                      create agreements manually?
                    </p>
                  </div>
                `}
        </div>
      </div>
    `;
  }

  private renderUnitsStep() {
    const isLoading = !this.formData || this.loadingDefaults;

    return html`
      <div class="step-content">
        <div class="step-inner-content">
          ${isLoading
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
                  <h3>Unit Definitions</h3>
                  ${this.existingUnits.length > 0
                    ? html`
                        <div class="existing-units">
                          <h4>Existing Units</h4>
                          <div class="units-grid">
                            ${this.existingUnits.map(
                              unit => html`
                                <service-unit-card
                                  .unit=${unit}
                                  .showUnitType=${true}
                                ></service-unit-card>
                              `
                            )}
                          </div>
                        </div>
                      `
                    : ""}
                  <div class="new-units">
                    <div class="units-header">
                      <h4>New Units</h4>
                      <sl-button
                        class="mobilize"
                        variant="primary"
                        size="medium"
                        @click=${this.openAddUnitModal}
                      >
                        <sl-icon slot="prefix" library="material" name="add_circle"></sl-icon>
                        Add Unit
                      </sl-button>
                    </div>

                    ${this.newUnitDefinitions.length > 0
                      ? html`
                          <div class="units-table">
                            <table>
                              <thead>
                                <tr>
                                  <th>Symbol</th>
                                  <th>Name</th>
                                  <th>Type</th>
                                  <th>Color</th>
                                  <th>Actions</th>
                                </tr>
                              </thead>
                              <tbody>
                                ${this.newUnitDefinitions.map(
                                  (unit, index) => html`
                                    <tr
                                      class="unit-row"
                                      @click=${() => this.openEditUnitModal(index)}
                                    >
                                      <td data-label="Symbol">
                                        <strong>${unit.unit_symbol}</strong>
                                      </td>
                                      <td data-label="Name">${unit.unit_name}</td>
                                      <td data-label="Type">
                                        <span class="type-badge"
                                          >${getUnitTypeCopy(getUnytTypeName(unit.unit_type))}</span
                                        >
                                      </td>
                                      <td data-label="Color">
                                        <div
                                          class="color-indicator"
                                          style="background-color: ${unit.unit_color || "#02b4b3"};"
                                        ></div>
                                      </td>
                                      <td data-label="Actions">
                                        <sl-button
                                          variant="danger"
                                          size="small"
                                          @click=${(e: Event) => {
                                            e.stopPropagation();
                                            this.removeUnit(index);
                                          }}
                                        >
                                          <sl-icon library="material" name="trash"></sl-icon>
                                        </sl-button>
                                      </td>
                                    </tr>
                                  `
                                )}
                              </tbody>
                            </table>
                          </div>
                        `
                      : html`
                          <div class="empty-state">
                            <sl-icon
                              name="box"
                              style="font-size: 3rem; color: var(--sl-color-neutral-400);"
                            ></sl-icon>
                            <p>No units added yet. Click "Add Unit" to create your first unit.</p>
                          </div>
                        `}
                  </div>

                  <unit-config-modal
                    .open=${this.unitModalOpen}
                    .unitData=${this.unitModalData}
                    .mode=${this.editingUnitIndex !== null ? "edit" : "add"}
                    .typeEditable=${true}
                    @close=${this.handleUnitModalClose}
                    @save-unit=${this.handleSaveUnit}
                  ></unit-config-modal>
                </div>
              `}
        </div>
      </div>
    `;
  }

  private renderDatesStep() {
    const isLoading = !this.formData || this.loadingDefaults;

    return html`
      <div class="step-content">
        <div class="step-inner-content">
          ${isLoading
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
                  <h3>Date Configuration</h3>
                  <div class="form-row">
                    <div class="form-group">
                      <label>Effective Start Date</label>
                      <sl-input
                        type="datetime-local"
                        .value=${new Date(this.formData!.lane_def.effective_start_date / 1000)
                          .toISOString()
                          .slice(0, 16)}
                        @input=${(e: any) => {
                          const date = new Date(e.target.value).getTime() * 1000;
                          if (this.formData) {
                            this.formData.lane_def.effective_start_date = date;
                          }
                        }}
                      ></sl-input>
                    </div>
                    <div class="form-group">
                      <label>Expiration Date</label>
                      <sl-input
                        type="datetime-local"
                        .value=${new Date(this.formData!.lane_def.expiration_date / 1000)
                          .toISOString()
                          .slice(0, 16)}
                        @input=${(e: any) => {
                          const date = new Date(e.target.value).getTime() * 1000;
                          if (this.formData) {
                            this.formData.lane_def.expiration_date = date;
                          }
                        }}
                      ></sl-input>
                    </div>
                  </div>
                </div>
              `}
        </div>
      </div>
    `;
  }

  private renderSystemAgreementsStep() {
    const isLoading = !this.formData || this.loadingAgreements || this.loadingDefaults;

    return html`
      <div class="step-content">
        <div class="step-inner-content">
          ${isLoading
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
                  <h3>System Agreements</h3>
                  <div class="form-group">
                    <label>Credit Limit Agreement</label>
                    <sl-select
                      placeholder="None selected"
                      .value=${this.formData!.system_rave_agreements.compute_credit_limit}
                      @sl-hide=${this.handleSelectHide}
                      @sl-change=${(e: any) =>
                        this.onSelectChange(e, val => {
                          if (this.formData) {
                            this.formData.system_rave_agreements.compute_credit_limit = val;
                          }
                        })}
                    >
                      <sl-icon
                        library="material"
                        name="arrow_drop_down"
                        slot="expand-icon"
                      ></sl-icon>
                      ${this.allAgreements.map(
                        agreement => html`
                          <sl-option value=${agreement.id}>
                            <div style="display: flex; align-items: center; gap: 8px;">
                              <identicon-component
                                pubkey=${agreement.id}
                                size="20"
                                shape="square"
                              ></identicon-component>
                              <span>${agreement.title}</span>
                            </div>
                          </sl-option>
                        `
                      )}
                    </sl-select>
                  </div>
                  <div class="form-group">
                    <label>Transaction Fee Agreement</label>
                    <sl-select
                      placeholder="None selected"
                      .value=${this.formData!.system_rave_agreements.compute_transaction_fee
                        .agreement}
                      @sl-hide=${this.handleSelectHide}
                      @sl-change=${(e: any) =>
                        this.onSelectChange(e, val => {
                          if (this.formData) {
                            this.formData.system_rave_agreements.compute_transaction_fee.agreement =
                              val;
                          }
                        })}
                    >
                      <sl-icon
                        library="material"
                        name="arrow_drop_down"
                        slot="expand-icon"
                      ></sl-icon>
                      ${this.allAgreements.map(
                        agreement => html`
                          <sl-option value=${agreement.id}>
                            <div style="display: flex; align-items: center; gap: 8px;">
                              <identicon-component
                                pubkey=${agreement.id}
                                size="20"
                                shape="square"
                              ></identicon-component>
                              <span>${agreement.title}</span>
                            </div>
                          </sl-option>
                        `
                      )}
                    </sl-select>
                  </div>
                </div>
              `}
        </div>
      </div>
    `;
  }

  private renderSpecialAgentsStep() {
    const isLoading = !this.formData || this.loadingDefaults;

    return html`
      <div class="step-content">
        <div class="step-inner-content">
          ${isLoading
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
                  <h3>Special Agents</h3>
                  <div class="form-group">
                    <label>Bridging Agent</label>
                    <select-contact
                      .value=${this.formData!.lane_def.special_agents.bridging_agent.pub_key}
                      @contact-selected=${(e: CustomEvent) => {
                        if (this.formData) {
                          this.formData.lane_def.special_agents.bridging_agent = {
                            pub_key: e.detail.pubkey,
                            address_book_data: { name: e.detail.name || "" },
                          };
                        }
                      }}
                    ></select-contact>
                  </div>
                  <div class="form-group">
                    <label>Service Infrastructure Account</label>
                    <select-contact
                      .value=${this.formData!.lane_def.special_agents.service_infrastructure_account
                        ?.pub_key}
                      @contact-selected=${(e: CustomEvent) => {
                        if (this.formData) {
                          this.formData.lane_def.special_agents.service_infrastructure_account = {
                            pub_key: e.detail.pubkey,
                            address_book_data: { name: e.detail.name || "" },
                          };
                        }
                      }}
                    ></select-contact>
                  </div>
                  <div class="form-group">
                    <label>Ops Accounts</label>
                    ${this.formData!.lane_def.special_agents.ops_accounts.map(
                      (agent, index) => html`
                        <div class="array-item">
                          <div
                            class="input-wrapper ${this.validationErrors.has(`ops-account-${index}`)
                              ? "error-wrapper"
                              : ""}"
                          >
                            <select-contact
                              .value=${agent.pub_key}
                              class=${this.validationErrors.has(`ops-account-${index}`)
                                ? "error"
                                : ""}
                              @contact-selected=${(e: CustomEvent) => {
                                if (this.formData) {
                                  const newOpsAccounts = [
                                    ...this.formData.lane_def.special_agents.ops_accounts,
                                  ];
                                  newOpsAccounts[index] = {
                                    pub_key: e.detail.pubkey,
                                    address_book_data: { name: e.detail.name || "" },
                                  };
                                  this.formData = {
                                    ...this.formData,
                                    lane_def: {
                                      ...this.formData.lane_def,
                                      special_agents: {
                                        ...this.formData.lane_def.special_agents,
                                        ops_accounts: newOpsAccounts,
                                      },
                                    },
                                  };
                                  this.validationErrors.delete(`ops-account-${index}`);
                                  this.requestUpdate();
                                }
                              }}
                            ></select-contact>
                            ${this.validationErrors.has(`ops-account-${index}`)
                              ? html`<div class="error-message">
                                  ${this.validationErrors.get(`ops-account-${index}`)}
                                </div>`
                              : ""}
                          </div>
                          <sl-button
                            class="mobilize"
                            variant="danger"
                            size="small"
                            @click=${() => {
                              if (this.formData) {
                                const newOpsAccounts = [
                                  ...this.formData.lane_def.special_agents.ops_accounts,
                                ];
                                newOpsAccounts.splice(index, 1);
                                this.formData = {
                                  ...this.formData,
                                  lane_def: {
                                    ...this.formData.lane_def,
                                    special_agents: {
                                      ...this.formData.lane_def.special_agents,
                                      ops_accounts: newOpsAccounts,
                                    },
                                  },
                                };
                              }
                            }}
                          >
                            <sl-icon slot="prefix" library="material" name="trash"></sl-icon>
                            Remove
                          </sl-button>
                        </div>
                      `
                    )}
                    <sl-button
                      class="mobilize"
                      variant="primary"
                      size="small"
                      @click=${() => {
                        if (this.formData) {
                          const newOpsAccounts = [
                            ...this.formData.lane_def.special_agents.ops_accounts,
                          ];
                          newOpsAccounts.push({
                            pub_key: "",
                            address_book_data: {},
                          });
                          this.formData = {
                            ...this.formData,
                            lane_def: {
                              ...this.formData.lane_def,
                              special_agents: {
                                ...this.formData.lane_def.special_agents,
                                ops_accounts: newOpsAccounts,
                              },
                            },
                          };
                        }
                      }}
                    >
                      <sl-icon slot="prefix" library="material" name="add_circle"></sl-icon>
                      Add Ops Account
                    </sl-button>
                  </div>
                </div>
              `}
        </div>
      </div>
    `;
  }

  private renderLaneRavesStep() {
    const isLoading = !this.formData || this.loadingAgreements || this.loadingDefaults;

    return html`
      <div class="step-content">
        <div class="step-inner-content">
          ${isLoading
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
                  <h3>Lane RAVE Agreements</h3>
                  <div class="form-group">
                    <label>Credit Limit Adjustment</label>
                    <sl-select
                      placeholder="None selected"
                      .value=${this.formData!.lane_def.rave_agreements.credit_limit_adjustment ??
                      ""}
                      @sl-hide=${this.handleSelectHide}
                      @sl-change=${(e: any) =>
                        this.onSelectChange(e, val => {
                          if (this.formData) {
                            this.formData.lane_def.rave_agreements.credit_limit_adjustment =
                              normalizeOptionalHash(val);
                          }
                        })}
                    >
                      <sl-icon
                        library="material"
                        name="arrow_drop_down"
                        slot="expand-icon"
                      ></sl-icon>
                      <sl-option value="">(None)</sl-option>
                      ${this.allAgreements.map(
                        agreement => html`
                          <sl-option value=${agreement.id}>
                            <div style="display: flex; align-items: center; gap: 8px;">
                              <identicon-component
                                pubkey=${agreement.id}
                                size="20"
                                shape="square"
                              ></identicon-component>
                              <span>${agreement.title}</span>
                            </div>
                          </sl-option>
                        `
                      )}
                    </sl-select>
                  </div>
                  <div class="form-group">
                    <label>Bridging Agreement</label>
                    <sl-select
                      placeholder="None selected"
                      .value=${this.formData!.lane_def.rave_agreements.bridging_agreement ?? ""}
                      @sl-hide=${this.handleSelectHide}
                      @sl-change=${(e: any) =>
                        this.onSelectChange(e, val => {
                          if (this.formData) {
                            this.formData.lane_def.rave_agreements.bridging_agreement =
                              normalizeOptionalHash(val);
                          }
                        })}
                    >
                      <sl-icon
                        library="material"
                        name="arrow_drop_down"
                        slot="expand-icon"
                      ></sl-icon>
                      <sl-option value="">(None)</sl-option>
                      ${this.allAgreements.map(
                        agreement => html`
                          <sl-option value=${agreement.id}>
                            <div style="display: flex; align-items: center; gap: 8px;">
                              <identicon-component
                                pubkey=${agreement.id}
                                size="20"
                                shape="square"
                              ></identicon-component>
                              <span>${agreement.title}</span>
                            </div>
                          </sl-option>
                        `
                      )}
                    </sl-select>
                  </div>
                  <div class="form-group">
                    <label>Proof of Service</label>
                    <sl-select
                      placeholder="None selected"
                      .value=${this.formData!.lane_def.rave_agreements.proof_of_service}
                      @sl-hide=${this.handleSelectHide}
                      @sl-change=${(e: any) =>
                        this.onSelectChange(e, val => {
                          if (this.formData) {
                            this.formData.lane_def.rave_agreements.proof_of_service = val;
                          }
                        })}
                    >
                      <sl-icon
                        library="material"
                        name="arrow_drop_down"
                        slot="expand-icon"
                      ></sl-icon>
                      ${this.allAgreements.map(
                        agreement => html`
                          <sl-option value=${agreement.id}>
                            <div style="display: flex; align-items: center; gap: 8px;">
                              <identicon-component
                                pubkey=${agreement.id}
                                size="20"
                                shape="square"
                              ></identicon-component>
                              <span>${agreement.title}</span>
                            </div>
                          </sl-option>
                        `
                      )}
                    </sl-select>
                  </div>
                </div>
              `}
        </div>
      </div>
    `;
  }

  private renderAdditionalStep() {
    const isLoading = !this.formData || this.loadingDefaults;

    return html`
      <div class="step-content">
        <div class="step-inner-content">
          ${isLoading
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
                  <h3>Additional Information</h3>
                  <div class="form-group">
                    <label>Pricing Oracle agent (optional)</label>
                    <div class="input-wrapper">
                      <select-contact
                        .value=${(this.formData!.oracles ?? { pricing_oracle: null })
                          .pricing_oracle ?? ""}
                        placeholder="None"
                        @contact-selected=${(e: CustomEvent) => {
                          if (this.formData) {
                            this.formData = {
                              ...this.formData,
                              oracles: {
                                ...(this.formData.oracles ?? { pricing_oracle: null }),
                                pricing_oracle: e.detail.pubkey,
                              },
                            };
                            this.requestUpdate();
                          }
                        }}
                      ></select-contact>
                    </div>
                  </div>
                  <div class="form-group">
                    <label>Additional Special Agents</label>
                    ${this.formData!.lane_def.additional_special_agents.map(
                      (agent, index) => html`
                        <div class="array-item">
                          <div
                            class="input-wrapper ${this.validationErrors.has(
                              `additional-special-agent-${index}`
                            )
                              ? "error-wrapper"
                              : ""}"
                          >
                            <select-contact
                              .value=${agent.pub_key}
                              class=${this.validationErrors.has(`additional-special-agent-${index}`)
                                ? "error"
                                : ""}
                              @contact-selected=${(e: CustomEvent) => {
                                if (this.formData) {
                                  const newAgents = [
                                    ...this.formData.lane_def.additional_special_agents,
                                  ];
                                  newAgents[index] = {
                                    pub_key: e.detail.pubkey,
                                    address_book_data: { name: e.detail.name || "" },
                                  };
                                  this.formData = {
                                    ...this.formData,
                                    lane_def: {
                                      ...this.formData.lane_def,
                                      additional_special_agents: newAgents,
                                    },
                                  };
                                  this.validationErrors.delete(`additional-special-agent-${index}`);
                                  this.requestUpdate();
                                }
                              }}
                            ></select-contact>
                            ${this.validationErrors.has(`additional-special-agent-${index}`)
                              ? html`<div class="error-message">
                                  ${this.validationErrors.get(`additional-special-agent-${index}`)}
                                </div>`
                              : ""}
                          </div>
                          <sl-button
                            class="mobilize"
                            variant="danger"
                            size="small"
                            @click=${() => {
                              if (this.formData) {
                                const newAgents = [
                                  ...this.formData.lane_def.additional_special_agents,
                                ];
                                newAgents.splice(index, 1);
                                this.formData = {
                                  ...this.formData,
                                  lane_def: {
                                    ...this.formData.lane_def,
                                    additional_special_agents: newAgents,
                                  },
                                };
                              }
                            }}
                          >
                            <sl-icon slot="prefix" library="material" name="trash"></sl-icon>
                            Remove
                          </sl-button>
                        </div>
                      `
                    )}
                    <sl-button
                      class="mobilize"
                      variant="primary"
                      size="small"
                      @click=${() => {
                        if (this.formData) {
                          this.formData = {
                            ...this.formData,
                            lane_def: {
                              ...this.formData.lane_def,
                              additional_special_agents: [
                                ...this.formData.lane_def.additional_special_agents,
                                {
                                  pub_key: "",
                                  address_book_data: {},
                                },
                              ],
                            },
                          };
                        }
                      }}
                    >
                      <sl-icon slot="prefix" library="material" name="add_circle"></sl-icon>
                      Add Special Agent
                    </sl-button>
                  </div>
                  <div class="form-group">
                    <label>Additional RAVE Agreements</label>
                    ${this.formData!.lane_def.additional_rave_agreements.map(
                      (agreementId, index) => html`
                        <div class="array-item">
                          <div
                            class="input-wrapper ${this.validationErrors.has(
                              `additional-rave-${index}`
                            )
                              ? "error-wrapper"
                              : ""}"
                          >
                            <sl-select
                              placeholder="None selected"
                              .value=${agreementId}
                              @sl-hide=${this.handleSelectHide}
                              class=${this.validationErrors.has(`additional-rave-${index}`)
                                ? "error"
                                : ""}
                              @sl-change=${(e: any) =>
                                this.onSelectChange(e, val => {
                                  if (this.formData) {
                                    const newAgreements = [
                                      ...this.formData.lane_def.additional_rave_agreements,
                                    ];
                                    newAgreements[index] = val;
                                    this.formData = {
                                      ...this.formData,
                                      lane_def: {
                                        ...this.formData.lane_def,
                                        additional_rave_agreements: newAgreements,
                                      },
                                    };
                                    this.validationErrors.delete(`additional-rave-${index}`);
                                    this.requestUpdate();
                                  }
                                })}
                            >
                              <sl-icon
                                library="material"
                                name="arrow_drop_down"
                                slot="expand-icon"
                              ></sl-icon>
                              ${this.allAgreements.map(
                                agreement => html`
                                  <sl-option value=${agreement.id}>
                                    <div style="display: flex; align-items: center; gap: 8px;">
                                      <identicon-component
                                        pubkey=${agreement.id}
                                        size="20"
                                        shape="square"
                                      ></identicon-component>
                                      <span>${agreement.title}</span>
                                    </div>
                                  </sl-option>
                                `
                              )}
                            </sl-select>
                            ${this.validationErrors.has(`additional-rave-${index}`)
                              ? html`<div class="error-message">
                                  ${this.validationErrors.get(`additional-rave-${index}`)}
                                </div>`
                              : ""}
                          </div>
                          <sl-button
                            class="mobilize"
                            variant="danger"
                            size="small"
                            @click=${() => {
                              if (this.formData) {
                                const newAgreements = [
                                  ...this.formData.lane_def.additional_rave_agreements,
                                ];
                                newAgreements.splice(index, 1);
                                this.formData = {
                                  ...this.formData,
                                  lane_def: {
                                    ...this.formData.lane_def,
                                    additional_rave_agreements: newAgreements,
                                  },
                                };
                                this.validationErrors.delete(`additional-rave-${index}`);
                                this.requestUpdate();
                              }
                            }}
                          >
                            <sl-icon slot="prefix" library="material" name="trash"></sl-icon>
                            Remove
                          </sl-button>
                        </div>
                      `
                    )}
                    <sl-button
                      class="mobilize"
                      variant="primary"
                      size="small"
                      @click=${() => {
                        if (this.formData) {
                          this.formData = {
                            ...this.formData,
                            lane_def: {
                              ...this.formData.lane_def,
                              additional_rave_agreements: [
                                ...this.formData.lane_def.additional_rave_agreements,
                                "",
                              ],
                            },
                          };
                        }
                      }}
                    >
                      <sl-icon slot="prefix" library="material" name="add_circle"></sl-icon>
                      Add RAVE Agreement
                    </sl-button>
                  </div>
                </div>
              `}
        </div>
      </div>
    `;
  }

  private findAgreementTitle(id: string | null | undefined): string {
    if (!id) return "(None)";
    const agreement = this.allAgreements.find(a => a.id === id);
    return agreement?.title || id || "(None)";
  }

  private get isStepLoading(): boolean {
    switch (this.currentStep) {
      case "library":
        return this.checkingLibrary || this.libraryLoading || this.loadingDefaults;
      case "system-agreements":
      case "lane-raves":
        return !this.formData || this.loadingAgreements || this.loadingDefaults;
      default:
        return !this.formData || this.loadingDefaults;
    }
  }

  private renderFooter() {
    const isLoading = this.isStepLoading;
    const currentIndex = this.getStepIndex(this.currentStep);
    const isLastStep = currentIndex === this.steps.length - 1;

    let buttons;

    if (this.currentStep === "library") {
      buttons = html`
        ${this.libraryLoaded
          ? html` <sl-button variant="primary" @click=${this.nextStep}>Continue</sl-button> `
          : html`
              <sl-button
                variant="primary"
                ?loading=${this.libraryLoading}
                ?disabled=${this.checkingLibrary}
                @click=${this.loadLibrary}
              >
                Load Library
              </sl-button>
              ${!this.isProgenitorContext
                ? html`
                    <sl-button variant="neutral" ?disabled=${isLoading} @click=${this.nextStep}>
                      Skip
                    </sl-button>
                  `
                : ""}
            `}
      `;
    } else if (isLastStep) {
      buttons = html`
        <sl-button variant="neutral" @click=${this.prevStep} ?disabled=${currentIndex === 0}
          >Back</sl-button
        >
        <sl-button
          variant="primary"
          ?loading=${this.isSubmitting}
          ?disabled=${isLoading ||
          this.isSubmitting ||
          (this.globalDefinition && !this.hasAnyChanges())}
          @click=${this.handleSubmit}
        >
          ${this.globalDefinition ? "Update" : "Initialize"}
        </sl-button>
      `;
    } else {
      buttons = html`
        <sl-button variant="neutral" @click=${this.prevStep} ?disabled=${currentIndex === 0}
          >Back</sl-button
        >
        <sl-button variant="primary" @click=${this.nextStep} ?disabled=${isLoading}>
          Next
        </sl-button>
      `;
    }

    return html`<div class="button-group">${buttons}</div>`;
  }

  private hasAnyChanges(): boolean {
    if (!this.formData || !this.originalFormData) return false;
    return (
      this.hasSectionChanged("units") ||
      this.hasSectionChanged("dates") ||
      this.hasSectionChanged("system-agreements") ||
      this.hasSectionChanged("special-agents") ||
      this.hasSectionChanged("lane-raves") ||
      this.hasSectionChanged("additional")
    );
  }

  private hasSectionChanged(section: string): boolean {
    if (!this.formData || !this.originalFormData) return false;

    switch (section) {
      case "units":
        return this.newUnitDefinitions.length > 0;
      case "dates":
        return (
          this.formData.lane_def.effective_start_date !==
            this.originalFormData.lane_def.effective_start_date ||
          this.formData.lane_def.expiration_date !== this.originalFormData.lane_def.expiration_date
        );
      case "system-agreements":
        return (
          this.formData.system_rave_agreements.compute_credit_limit !==
            this.originalFormData.system_rave_agreements.compute_credit_limit ||
          this.formData.system_rave_agreements.compute_transaction_fee.agreement !==
            this.originalFormData.system_rave_agreements.compute_transaction_fee.agreement
        );
      case "special-agents":
        return (
          this.formData.lane_def.special_agents.bridging_agent.pub_key !==
            this.originalFormData.lane_def.special_agents.bridging_agent.pub_key ||
          this.formData.lane_def.special_agents.service_infrastructure_account?.pub_key !==
            this.originalFormData.lane_def.special_agents.service_infrastructure_account?.pub_key ||
          JSON.stringify(this.formData.lane_def.special_agents.ops_accounts) !==
            JSON.stringify(this.originalFormData.lane_def.special_agents.ops_accounts)
        );
      case "lane-raves":
        return (
          this.formData.lane_def.rave_agreements.credit_limit_adjustment !==
            this.originalFormData.lane_def.rave_agreements.credit_limit_adjustment ||
          this.formData.lane_def.rave_agreements.bridging_agreement !==
            this.originalFormData.lane_def.rave_agreements.bridging_agreement ||
          this.formData.lane_def.rave_agreements.proof_of_service !==
            this.originalFormData.lane_def.rave_agreements.proof_of_service
        );
      case "additional":
        return (
          (this.formData.oracles?.pricing_oracle ?? null) !==
            (this.originalFormData.oracles?.pricing_oracle ?? null) ||
          JSON.stringify(this.formData.lane_def.additional_special_agents) !==
            JSON.stringify(this.originalFormData.lane_def.additional_special_agents) ||
          JSON.stringify(this.formData.lane_def.additional_rave_agreements) !==
            JSON.stringify(this.originalFormData.lane_def.additional_rave_agreements)
        );
      default:
        return false;
    }
  }

  private renderConfirmationStep() {
    const isLoading = !this.formData || this.loadingDefaults;

    return html`
      <div class="step-content">
        <div class="step-inner-content">
          ${isLoading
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
                  <h3>Confirmation</h3>
                  <p
                    style="color: var(--sl-color-neutral-300); margin-bottom: var(--sl-spacing-large);"
                  >
                    Please review all the information below before submitting.
                  </p>
                  ${this.globalDefinition
                    ? html`
                        <div class="changed-sections">
                          <h4
                            style="color: var(--sl-color-success-400); margin-bottom: var(--sl-spacing-small);"
                          >
                            Changed Sections:
                          </h4>
                          <div class="changed-badges">
                            ${this.hasSectionChanged("units")
                              ? html`<sl-badge variant="success">Unit Definitions</sl-badge>`
                              : ""}
                            ${this.hasSectionChanged("dates")
                              ? html`<sl-badge variant="success">Date Configuration</sl-badge>`
                              : ""}
                            ${this.hasSectionChanged("system-agreements")
                              ? html`<sl-badge variant="success">System Agreements</sl-badge>`
                              : ""}
                            ${this.hasSectionChanged("special-agents")
                              ? html`<sl-badge variant="success">Special Agents</sl-badge>`
                              : ""}
                            ${this.hasSectionChanged("lane-raves")
                              ? html`<sl-badge variant="success">Lane RAVEs</sl-badge>`
                              : ""}
                            ${this.hasSectionChanged("additional")
                              ? html`<sl-badge variant="success">Additional Info</sl-badge>`
                              : ""}
                            ${!this.hasSectionChanged("units") &&
                            !this.hasSectionChanged("dates") &&
                            !this.hasSectionChanged("system-agreements") &&
                            !this.hasSectionChanged("special-agents") &&
                            !this.hasSectionChanged("lane-raves") &&
                            !this.hasSectionChanged("additional")
                              ? html`<sl-badge variant="neutral">No changes</sl-badge>`
                              : ""}
                          </div>
                        </div>
                      `
                    : ""}
                  <div
                    class="confirmation-section ${this.hasSectionChanged("units") ? "changed" : ""}"
                  >
                    <h4>Unit Definitions</h4>
                    ${this.existingUnits.length > 0
                      ? html`<p><strong>Existing Units:</strong> ${this.existingUnits.length}</p>`
                      : ""}
                    ${this.newUnitDefinitions.length > 0
                      ? html`
                          <p><strong>New Units:</strong> ${this.newUnitDefinitions.length}</p>
                          ${this.newUnitDefinitions.map(
                            unit => html`
                              <p style="margin-left: var(--sl-spacing-medium);">
                                ${unit.unit_symbol}: ${unit.unit_name}
                                (${unit.unit_description || "No description"})
                              </p>
                            `
                          )}
                        `
                      : html`<p>No new units to add</p>`}
                  </div>

                  <div
                    class="confirmation-section ${this.hasSectionChanged("dates") ? "changed" : ""}"
                  >
                    <h4>Date Configuration</h4>
                    <p>
                      <strong>Start:</strong>
                      <date-display
                        .timestamp=${this.formData!.lane_def.effective_start_date}
                      ></date-display>
                    </p>
                    <p>
                      <strong>Expiration:</strong>
                      <date-display
                        .timestamp=${this.formData!.lane_def.expiration_date}
                      ></date-display>
                    </p>
                  </div>

                  <div
                    class="confirmation-section ${this.hasSectionChanged("system-agreements")
                      ? "changed"
                      : ""}"
                  >
                    <h4>System Agreements</h4>
                    <p>
                      <strong>Credit Limit:</strong>
                      ${this.findAgreementTitle(
                        this.formData!.system_rave_agreements.compute_credit_limit
                      )}
                    </p>
                    <p>
                      <strong>Transaction Fee:</strong>
                      ${this.findAgreementTitle(
                        this.formData!.system_rave_agreements.compute_transaction_fee.agreement
                      )}
                    </p>
                  </div>

                  <div
                    class="confirmation-section ${this.hasSectionChanged("special-agents")
                      ? "changed"
                      : ""}"
                  >
                    <h4>Special Agents</h4>
                    <p>
                      <strong>Bridging Agent:</strong>
                      ${this.formData!.lane_def.special_agents.bridging_agent.pub_key
                        ? this.formData!.lane_def.special_agents.bridging_agent.pub_key.substring(
                            0,
                            20
                          ) + "..."
                        : "(Not set)"}
                    </p>
                    <p>
                      <strong>Service Infrastructure:</strong>
                      ${this.formData!.lane_def.special_agents.service_infrastructure_account
                        ?.pub_key
                        ? this.formData!.lane_def.special_agents.service_infrastructure_account?.pub_key.substring(
                            0,
                            20
                          ) + "..."
                        : "(Not set)"}
                    </p>
                    <p>
                      <strong>Ops Accounts:</strong>
                      ${this.formData!.lane_def.special_agents.ops_accounts.length}
                    </p>
                  </div>

                  <div
                    class="confirmation-section ${this.hasSectionChanged("lane-raves")
                      ? "changed"
                      : ""}"
                  >
                    <h4>Lane RAVEs</h4>
                    <p>
                      <strong>Credit Limit Adjustment:</strong>
                      ${this.findAgreementTitle(
                        this.formData!.lane_def.rave_agreements.credit_limit_adjustment
                      )}
                    </p>
                    <p>
                      <strong>Bridging:</strong>
                      ${this.findAgreementTitle(
                        this.formData!.lane_def.rave_agreements.bridging_agreement
                      )}
                    </p>
                    <p>
                      <strong>Proof of Service:</strong>
                      ${this.findAgreementTitle(
                        this.formData!.lane_def.rave_agreements.proof_of_service
                      )}
                    </p>
                  </div>

                  ${this.formData!.lane_def.additional_special_agents.length > 0 ||
                  this.formData!.lane_def.additional_rave_agreements.length > 0 ||
                  this.hasSectionChanged("additional")
                    ? html`
                        <div
                          class="confirmation-section ${this.hasSectionChanged("additional")
                            ? "changed"
                            : ""}"
                        >
                          <h4>Additional Information</h4>
                          ${(this.formData!.oracles?.pricing_oracle ?? null)
                            ? html`<p>
                                <strong>Pricing Oracle:</strong>
                                ${(this.formData!.oracles!.pricing_oracle as string).substring(
                                  0,
                                  12
                                )}…
                              </p>`
                            : ""}
                          ${this.formData!.lane_def.additional_special_agents.length > 0
                            ? html`<p>
                                <strong>Additional Special Agents:</strong>
                                ${this.formData!.lane_def.additional_special_agents.length}
                              </p>`
                            : ""}
                          ${this.formData!.lane_def.additional_rave_agreements.length > 0
                            ? html`<p>
                                <strong>Additional RAVE Agreements:</strong>
                                ${this.formData!.lane_def.additional_rave_agreements.length}
                              </p>`
                            : ""}
                        </div>
                      `
                    : ""}
                </div>
              `}
        </div>
      </div>
    `;
  }

  /** The current migration config (a fresh, empty one when unset — the wizard starts a
   * brand-new config here; an existing GD round-trips its config via convertGlobalToInput). */
  private _migration(): MigrationConfigInput {
    return (
      this.formData?.migration ?? {
        closing_notaries: [],
        closing_threshold: 0,
        upgrade_targets: [],
        opening_predecessors: [],
      }
    );
  }

  private _setMigration(next: MigrationConfigInput): void {
    if (!this.formData) return;
    this.formData = { ...this.formData, migration: next };
    this.requestUpdate();
  }

  /** Editable b64-hash string list (notary keys / DNA hashes): one sl-input per entry with
   * a Remove button, plus an Add button. `onChange` receives the whole new array. */
  private _renderHashList(
    items: string[],
    placeholder: string,
    addLabel: string,
    onChange: (next: string[]) => void
  ) {
    return html`
      ${items.map(
        (value, index) => html`
          <div class="array-item">
            <sl-input
              placeholder=${placeholder}
              .value=${value}
              @input=${(e: any) => {
                const next = [...items];
                next[index] = e.target.value;
                onChange(next);
              }}
            ></sl-input>
            <sl-button
              class="mobilize"
              variant="danger"
              size="small"
              @click=${() => {
                const next = [...items];
                next.splice(index, 1);
                onChange(next);
              }}
            >
              <sl-icon slot="prefix" library="material" name="trash"></sl-icon>
              Remove
            </sl-button>
          </div>
        `
      )}
      <sl-button
        class="mobilize"
        variant="primary"
        size="small"
        @click=${() => onChange([...items, ""])}
      >
        <sl-icon slot="prefix" library="material" name="add_circle"></sl-icon>
        ${addLabel}
      </sl-button>
    `;
  }

  private renderMigrationStep() {
    const mig = this._migration();
    return html`
      <div class="step-content">
        <div class="step-inner-content">
          <div class="fade-in-content">
            <h3>Migration Config</h3>
            <p>
              How this network migrates. <strong>Closing notaries</strong> sign a close
              <em>leaving</em> this network (M-of-N). <strong>Upgrade targets</strong> are the
              DNA(s) a close may bind to. <strong>Opening predecessors</strong> are the networks
              whose closes this network <em>accepts</em> (each with its own notary keys +
              threshold). Leave everything empty to keep the existing config unchanged.
            </p>

            <div class="form-group">
              <label>Closing notaries (this network's own signers)</label>
              ${this._renderHashList(
                mig.closing_notaries,
                "Notary AgentPubKey (b64)",
                "Add closing notary",
                next => this._setMigration({ ...mig, closing_notaries: next })
              )}
              ${this.validationErrors.has("migration-closing-keys")
                ? html`<div class="error-message">
                    ${this.validationErrors.get("migration-closing-keys")}
                  </div>`
                : ""}
            </div>

            <div class="form-group">
              <label>Closing threshold (M)</label>
              <sl-input
                type="number"
                min="0"
                .value=${String(mig.closing_threshold)}
                @input=${(e: any) =>
                  this._setMigration({ ...mig, closing_threshold: Number(e.target.value) || 0 })}
              ></sl-input>
              ${this.validationErrors.has("migration-closing")
                ? html`<div class="error-message">
                    ${this.validationErrors.get("migration-closing")}
                  </div>`
                : ""}
            </div>

            <div class="form-group">
              <label>Upgrade targets (DNAs this network may upgrade to)</label>
              ${this._renderHashList(
                mig.upgrade_targets,
                "Target DNA hash (b64)",
                "Add upgrade target",
                next => this._setMigration({ ...mig, upgrade_targets: next })
              )}
              ${["migration-targets-blank", "migration-targets-dup"]
                .filter(k => this.validationErrors.has(k))
                .map(k => html`<div class="error-message">${this.validationErrors.get(k)}</div>`)}
            </div>

            <div class="form-group">
              <label>Opening predecessors (networks this network accepts closes from)</label>
              ${["migration-pred-blank", "migration-pred-dup"]
                .filter(k => this.validationErrors.has(k))
                .map(k => html`<div class="error-message">${this.validationErrors.get(k)}</div>`)}
              ${mig.opening_predecessors.map(
                (pred, index) => html`
                  <div
                    style="border: 1px solid var(--sl-color-neutral-200); padding: 0.75rem; margin-bottom: 0.75rem; border-radius: 4px;"
                  >
                    <div class="form-group">
                      <label>Predecessor DNA hash</label>
                      <sl-input
                        placeholder="Source DNA hash (b64)"
                        .value=${pred.dna_hash}
                        @input=${(e: any) => {
                          const next = [...mig.opening_predecessors];
                          next[index] = { ...pred, dna_hash: e.target.value };
                          this._setMigration({ ...mig, opening_predecessors: next });
                        }}
                      ></sl-input>
                    </div>
                    <div class="form-group">
                      <label>Its notary keys</label>
                      ${this._renderHashList(
                        pred.notaries,
                        "Notary AgentPubKey (b64)",
                        "Add predecessor notary",
                        keys => {
                          const next = [...mig.opening_predecessors];
                          next[index] = { ...pred, notaries: keys };
                          this._setMigration({ ...mig, opening_predecessors: next });
                        }
                      )}
                      ${this.validationErrors.has(`migration-pred-keys-${index}`)
                        ? html`<div class="error-message">
                            ${this.validationErrors.get(`migration-pred-keys-${index}`)}
                          </div>`
                        : ""}
                    </div>
                    <div class="form-group">
                      <label>Its threshold (M)</label>
                      <sl-input
                        type="number"
                        min="0"
                        .value=${String(pred.threshold)}
                        @input=${(e: any) => {
                          const next = [...mig.opening_predecessors];
                          next[index] = { ...pred, threshold: Number(e.target.value) || 0 };
                          this._setMigration({ ...mig, opening_predecessors: next });
                        }}
                      ></sl-input>
                      ${this.validationErrors.has(`migration-pred-threshold-${index}`)
                        ? html`<div class="error-message">
                            ${this.validationErrors.get(`migration-pred-threshold-${index}`)}
                          </div>`
                        : ""}
                    </div>
                    <sl-button
                      class="mobilize"
                      variant="danger"
                      size="small"
                      @click=${() => {
                        const next = [...mig.opening_predecessors];
                        next.splice(index, 1);
                        this._setMigration({ ...mig, opening_predecessors: next });
                      }}
                    >
                      <sl-icon slot="prefix" library="material" name="trash"></sl-icon>
                      Remove predecessor
                    </sl-button>
                  </div>
                `
              )}
              <sl-button
                class="mobilize"
                variant="primary"
                size="small"
                @click=${() =>
                  this._setMigration({
                    ...mig,
                    opening_predecessors: [
                      ...mig.opening_predecessors,
                      { dna_hash: "", notaries: [], threshold: 0 },
                    ],
                  })}
              >
                <sl-icon slot="prefix" library="material" name="add_circle"></sl-icon>
                Add predecessor
              </sl-button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  private renderStepContent() {
    switch (this.currentStep) {
      case "library":
        return this.renderLibraryStep();
      case "units":
        return this.renderUnitsStep();
      case "dates":
        return this.renderDatesStep();
      case "system-agreements":
        return this.renderSystemAgreementsStep();
      case "special-agents":
        return this.renderSpecialAgentsStep();
      case "lane-raves":
        return this.renderLaneRavesStep();
      case "additional":
        return this.renderAdditionalStep();
      case "migration":
        return this.renderMigrationStep();
      case "confirmation":
        return this.renderConfirmationStep();
      default:
        return html`<div>Unknown step</div>`;
    }
  }

  private openAddUnitModal() {
    this.editingUnitIndex = null;
    // Set default values for new units
    this.unitModalData = {
      unit_symbol: "USD",
      unit_name: "US Dollar",
      unit_description: "United States Dollar",
      unit_color: "#b2d680",
      unit_type: { MonetaryUnit: { precision: 6, is_external: false } }, // Default: MonetaryUnit unit with 6 decimals
    };
    this.unitModalOpen = true;
  }

  private openEditUnitModal(index: number) {
    this.editingUnitIndex = index;
    const unit = this.newUnitDefinitions[index];
    if (!unit) return;
    this.unitModalData = {
      unit_symbol: unit.unit_symbol,
      unit_name: unit.unit_name,
      unit_description: unit.unit_description || "",
      unit_color: unit.unit_color || "#02b4b3",
      unit_type: unit.unit_type,
    };
    this.unitModalOpen = true;
  }

  private handleUnitModalClose() {
    this.unitModalOpen = false;
    this.editingUnitIndex = null;
    this.unitModalData = null;
  }

  private handleSaveUnit(e: CustomEvent) {
    const unit = e.detail.unit as UnitConfigModalData;

    if (this.editingUnitIndex !== null) {
      // Edit existing unit
      this.newUnitDefinitions = this.newUnitDefinitions.map((u, i) =>
        i === this.editingUnitIndex ? { ...unit } : u
      );
    } else {
      // Add new unit
      this.newUnitDefinitions = [...this.newUnitDefinitions, { ...unit }];
    }

    this.handleUnitModalClose();
  }

  private removeUnit(index: number) {
    this.newUnitDefinitions = this.newUnitDefinitions.filter((_, i) => i !== index);
  }

  override render() {
    if (!this.isOpen) return html``;

    return renderWizardShell({
      overlay: "fixed",
      contentClass: this._globalWizardContentClass(),
      scrollPadded: false,
      header: html`
        <h2>${this.globalDefinition ? "Edit" : "Initialize"} System Configuration</h2>
        <sl-button variant="text" data-testid="unyt-global-wizard-close" @click=${this.closeWizard}>
          <sl-icon slot="prefix" library="material" name="close"></sl-icon>
        </sl-button>
      `,
      stepNav: html`
        <wizard-step-nav
          .steps=${this._globalNavSteps()}
          .activeKey=${this.currentStep}
          .completedKeys=${this._globalCompletedKeys()}
          .interactive=${false}
        ></wizard-step-nav>
      `,
      main: this.renderStepContent(),
      footer: this.renderFooter(),
      onOverlayClick: (e: MouseEvent) => {
        if (e.target === e.currentTarget) this.closeWizard();
      },
    });
  }

  static override styles = [sharedStyles, wizardShellFrameStyles, globalInitWizardContentStyles];
}
