import { AppClient } from "@holochain/client";
import { Task } from "@lit/task";
import { isWeaveContext, WAL } from "@theweave/api";
import { css, html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import page from "page";
import { getCopy } from "../../copy/copy";
import { connectionService, laneService } from "../../services";
import { agreementService } from "../../services/components/agreement/agreement-service";
import { agreementDB, type AgreementDraft } from "../../services/db/agreement-db";
import { customStyles } from "../../styles/custom-css";
import { sharedStyles } from "../../styles/global-css";
import { SmartAgreement, TagFilter } from "../../types/agreement";
import { SlInputElement } from "../../types/global";
import { LaneResponse } from "../../types/lane";
import { extractErrorMessage } from "../../utils/formatters";
import { generateWAL } from "../../utils/general";
import "../contacts/contact-label";
import "../dropdowns/select-contact";
import "../error-message";
import { ActOnData } from "../transactions/modals/act-on-agreement";
import { LOCAL_DRAFTS_FOLDER } from "./local-drafts-folder";
import { buildPanelStyles } from "./build-ui/build-panel-styles";
import "./build-ui/index";
import {
  BUILD_PANEL_ACTIONS_EVENT,
  type BuildPanelActionsDetail,
  type BuildPanelHeaderAction,
} from "./build-ui/header-actions";

@customElement("agreement-view")
export class Agreement extends LitElement {
  /** Bound by the parent and read nowhere here: the binding is what updates this element when
   *  a connection arrives, which is when the load task re-samples its args. */
  @property({ type: Object }) client!: AppClient;
  @property({ type: String }) activeTab = "overview";
  @property({ type: Array }) navPath: string[] = ["Home"];
  @property({ type: Boolean }) editMode = true;
  @property({ type: Object }) draftId?: string;
  @property({ type: Object }) publishedItem?: SmartAgreement | undefined;
  @property({ type: Object }) publishedId?: string;
  @property({ type: Array, attribute: false }) allVersions: SmartAgreement[] = [];
  @state() private versionIndex: number = 0;
  @state() private lanes: LaneResponse[] = [];
  @state() private toastMessage: [string, string] | null = null;
  @state() private publishToastMessage: [string, string] | null = null;
  @state() private publishDialogOpen = false;
  @state() private publishFolder: string = "Public";
  /**
   * Verbatim text the user has typed into the publish-dialog Tags input. We
   * mirror the raw string here so that re-renders during typing don't clobber
   * keystrokes. The persisted, parsed tag list still lives on
   * `agreementDraft.tags`; this value is only the in-progress UI string and is
   * cleared whenever the dialog opens or closes.
   */
  @state() private _tagsRawInput: string | null = null;
  @state() private resetSelectValue: string | null = null; // Used to reset the select-contact component
  @state() private currentActOn: ActOnData | null = null;
  @state() private standalone: boolean = false;
  @state() myPubKey: string = "";
  @state() private loading: boolean = true;
  @state() private agreementDraft: AgreementDraft = {
    editing: "true",
    title: "",
    executorSelectType: "anyone",
    executor: "",
    roles: [],
    inputs: {},
    currentStep: 0,
    lastUpdated: Date.now(),
    tags: [],
  };

  get isAuthor(): boolean {
    return this.publishedItem?.author === this.myPubKey;
  }

  /** Display title for the name-card header (no separate folder / executor row). */
  private agreementHeadingText(): string {
    return this.publishedItem?.title || this.agreementDraft?.title || getCopy("new-agreement");
  }

  private allVersionsKey(versions: SmartAgreement[] | undefined): string {
    if (!versions?.length) return "";
    return versions.map(a => a.id).join("\u200d");
  }

  private searchNav(term: string): string {
    const navGuide = {
      public: "Public",
      system: "System",
      private: "Private",
      lane: "Lane",
    };
    const lowerTerm = term.toLowerCase();
    const foundNav = navGuide[lowerTerm as keyof typeof navGuide];
    if (foundNav) {
      return foundNav;
    } else {
      return "Public";
    }
  }

  navigateTo(path: string[]) {
    this.navPath = path;
  }

  editorEl(id: string) {
    return this.shadowRoot?.getElementById(id)! as any;
  }

  renderExecuteButton(agreement: SmartAgreement | undefined) {
    if (!agreement) return html``;
    const isAuthorized =
      agreement.executor_rules === "Any" ||
      (agreement.executor_rules as any)["AuthorizedExecutor"] == this.myPubKey;
    if (!isAuthorized) {
      return html``; // Skip rendering button if not authorized
    }
    return html`
      <sl-button
        size="small"
        variant="primary"
        ?disabled=${agreement.fulfilled}
        @click=${() => {
          if (agreement.fulfilled) return; // Prevent action if fulfilled
          this.currentActOn = {
            agreement,
            role: "executor",
          };
        }}
      >
        <sl-icon slot="prefix" library="material" name="bolt"></sl-icon>
        ${getCopy("execute")}
      </sl-button>
    `;
  }
  renderAgreementActions(agreement: SmartAgreement | undefined) {
    if (!agreement) return html``;
    return html`
      ${agreement.roles?.map((role: any) => {
        const isAuthorized =
          role.qualification === "Any" || role.qualification["Authorized"].includes(this.myPubKey);
        if (!isAuthorized) {
          return html``; // Skip rendering button if not authorized
        }
        return html`
          <sl-button
            size="small"
            variant="primary"
            ?disabled=${agreement.fulfilled}
            @click=${() => {
              if (agreement.fulfilled) return; // Prevent action if fulfilled
              // dispatch an event to open the agreement execution dialog
              this.currentActOn = {
                agreement,
                role,
              };
            }}
          >
            ${getCopy("interact-as")}
            ${agreement.fulfilled
              ? `${role.display_name} (${getCopy("fulfilled")})`
              : role.display_name}
          </sl-button>
        `;
      })}
    `;
  }

  async updateAgreement() {
    console.log("Updating published agreement...");
    // const agreementService = new AgreementService(this.client);

    this.agreementDraft!.title = this.agreementDraft?.title
      .trim()
      .replace(/^(__system_|_network_|_lane_[^_]+_)/, "");
    if (this.searchNav(this.publishFolder) === "System") {
      this.agreementDraft!.title = `__system_${this.agreementDraft?.title}`;
    } else if (this.searchNav(this.publishFolder) === "Private") {
    } else if (this.searchNav(this.publishFolder) === "Lane") {
      this.agreementDraft!.title = `_lane_${this.agreementDraft?.title}`;
    } else if (this.searchNav(this.publishFolder) === "Public") {
      // do nothing, keep it public
    } else {
      this.agreementDraft!.title = `_${this.publishFolder}_${this.agreementDraft?.title}`;
      console.log("Updated title for custom folder:", this.agreementDraft!.title);
    }
    console.log("Updated agreement data:", this.agreementDraft);
    const agreementUpdateParams = agreementService.convertDraftToAgreement(this.agreementDraft);
    console.log("Agreement update params:", agreementUpdateParams);
    try {
      const res = await agreementService.updateAgreement(
        String(this.publishedItem?.id!),
        agreementUpdateParams
      );
      console.log("Update result:", res);
      console.log(this.publishFolder, this.publishFolder.replace(/^(lane_)/, ""), res);

      // Refresh relevant agreement signals
      const folder = this.searchNav(this.publishFolder);
      if (folder === "Public") connectionService.unytStore?.publicAgreements.refresh();
      else if (folder === "System") connectionService.unytStore?.systemAgreements.refresh();
      else if (folder === "Private") connectionService.unytStore?.privateAgreements.refresh();
      else connectionService.unytStore?.laneAgreements.refresh();

      const navUrl = `/dev/${this.searchNav(this.publishFolder) || this.publishFolder.replace(/^(lane_)/, "")}/agreements/${res}`;
      page(navUrl);
      return false;
    } catch (e: any) {
      console.error("Error updating agreement:", e);
      this.publishToastMessage = extractErrorMessage(e) || null;
      return;
    }
  }

  async archiveAgreement(reverse: boolean = false) {
    console.log("Archiving agreement with ID:", this.agreementDraft);
    // add --archived tag to the agreement
    if (!this.publishedItem?.id) {
      this.toastMessage = ["No agreement draft to archive.", "No agreement draft to archive."];
      return;
    }
    let tags = this.publishedItem?.tags || [];
    if (reverse) {
      tags = tags.filter(tag => !Object.values(tag).includes("--archived"));
      console.log("Removing archived tag from agreement:", tags);
    } else {
      console.log("Adding archived tag to agreement:", tags);
      const folderName = this.searchNav(this.publishFolder);
      tags = [...tags, { [folderName]: "--archived" } as TagFilter];
    }
    const updatedDraft = {
      ...this.publishedItem,
      tags: tags,
    };
    console.log("Updated draft for archiving:", updatedDraft);
    try {
      const res = await agreementService.updateAgreement(
        String(this.publishedItem?.id),
        updatedDraft
      );
      console.log("Archive result:", res);
      console.log("Agreement archived successfully:", res);

      // Refresh relevant agreement signals
      const folder = this.searchNav(this.publishFolder);
      if (folder === "Public") connectionService.unytStore?.publicAgreements.refresh();
      else if (folder === "System") connectionService.unytStore?.systemAgreements.refresh();
      else if (folder === "Private") connectionService.unytStore?.privateAgreements.refresh();
      else connectionService.unytStore?.laneAgreements.refresh();

      page(
        `/dev/${this.searchNav(this.publishFolder) || this.publishFolder.replace(/^(lane_)/, "")}/agreements/${res}`
      );
    } catch (e: any) {
      console.error("Error archiving agreement:", e);
      this.toastMessage = extractErrorMessage(e) || null;
    }
  }

  private async addRoleAgent(index: number, agent: string): Promise<void> {
    console.log("Adding agent to role:", agent, index);
    // Guard: select-contact can fire `contact-selected` with a null/empty pubkey
    // (e.g. when `resetSelectValue` flips through null, or when the user clears
    // the selection). Such events must not be persisted as agent entries.
    if (!agent || typeof agent !== "string") return;
    const updatedRoles = [...this.agreementDraft.roles];
    const currentRaw = updatedRoles[index]?.qualificationValue;
    // Sanitize any stale null/empty entries that previous sessions may have stored.
    const cleaned = Array.isArray(currentRaw)
      ? currentRaw.filter((a: any) => typeof a === "string" && a)
      : typeof currentRaw === "string" && currentRaw
        ? [currentRaw]
        : [];
    if (!cleaned.includes(agent)) {
      cleaned.push(agent);
    }
    updatedRoles[index]!.qualificationValue = cleaned;
    console.log("Updated Role:", updatedRoles[index]);
    const updatedDraft = {
      ...this.agreementDraft,
      roles: updatedRoles,
    };
    this.agreementDraft = updatedDraft;
    this.resetSelectValue = "null"; // Reset the select-contact component
    await new Promise(resolve => setTimeout(resolve, 1)); // Wait for the DOM to update
    this.resetSelectValue = null; // Reset the select-contact component
  }

  private removeRoleAgent(index: number, agent: string): void {
    console.log("Removing agent from role:", agent, index);
    const updatedRoles = [...this.agreementDraft.roles];
    if (Array.isArray(updatedRoles[index]?.qualificationValue)) {
      updatedRoles[index].qualificationValue = updatedRoles[index].qualificationValue.filter(
        (a: string) => a !== agent
      );
    } else {
      updatedRoles[index]!.qualificationValue = [];
    }
    console.log("Updated Role:", updatedRoles[index]);
    const updatedDraft = {
      ...this.agreementDraft,
      roles: updatedRoles,
    };
    this.agreementDraft = updatedDraft;
  }

  private handleRoleChange(e: CustomEvent | string, index: number, property: string): void {
    console.log(typeof e, e);
    const value =
      typeof e === "string"
        ? e
        : ((): string => {
            const target = e.target as EventTarget & { value?: unknown };
            return typeof target.value === "string" ? target.value : String(target.value ?? "");
          })();
    const updatedRoles = [...this.agreementDraft.roles];
    if (updatedRoles[index]) {
      updatedRoles[index] = {
        ...updatedRoles[index],
        [property]: value,
      };
    }
    console.log("Updated Role:", updatedRoles[index]);
    const updatedDraft = {
      ...this.agreementDraft,
      roles: updatedRoles,
    };
    this.agreementDraft = updatedDraft;
  }

  private setInput(key: string, value: { method: string; value: string }): void {
    const updatedDraft = {
      ...this.agreementDraft,
      inputs: {
        ...this.agreementDraft.inputs,
        [key]: value,
      },
    };
    this.agreementDraft = updatedDraft;
  }

  async createAgreement() {
    console.log("Publishing draft:", this.agreementDraft, this.client);
    // change name based on folder
    this.agreementDraft.title = this.agreementDraft.title
      .trim()
      .replace(/^(__system_|_network_|_lane_[^_])/, "");
    if (this.agreementDraft.title.startsWith("__system_")) {
      this.agreementDraft.title = this.agreementDraft.title.replace("__system_", "");
    } else if (this.publishFolder === "Private") {
    } else if (this.publishFolder === "Lane") {
      this.agreementDraft.title = `_lane_${this.agreementDraft.title}`;
    } else if (this.publishFolder === "Public") {
      // do nothing, keep it public
    } else {
      this.agreementDraft.title = `_${this.publishFolder}_${this.agreementDraft.title}`;
      console.log("Updated title for custom folder:", this.agreementDraft.title);
    }

    const createInputParams = await agreementService.convertDraftToAgreement(this.agreementDraft);
    try {
      const res = await agreementService.createAgreement(createInputParams);
      console.log("Draft published:", res);
      console.log(
        "Draft published successfully:",
        this.searchNav(this.publishFolder) || this.publishFolder.replace(/^(lane_)/, ""),
        res
      );

      // Refresh relevant agreement signals
      const folder = this.searchNav(this.publishFolder);
      if (folder === "Public") connectionService.unytStore?.publicAgreements.refresh();
      else if (folder === "System") connectionService.unytStore?.systemAgreements.refresh();
      else if (folder === "Private") connectionService.unytStore?.privateAgreements.refresh();
      else connectionService.unytStore?.laneAgreements.refresh();

      // delete the draft from the database
      await agreementDB.deleteDraft(this.agreementDraft.id!);
      const navUrl = `/dev/${this.searchNav(this.publishFolder) || this.publishFolder.replace(/^(lane_)/, "")}/agreements/${res}`;
      page(navUrl);
      return res;
    } catch (e: any) {
      console.error("Error creating agreement:", e);
      this.publishToastMessage = extractErrorMessage(e) || null;
    }
  }

  async assignValues() {
    this.loading = true;
    // Load by draftId prop (preferred) or by agreementDraft.id (in-memory).
    // The draftId prop comes from dev-view's nav path; agreementDraft.id is
    // already-loaded state. Either one identifies the draft to refresh from
    // IndexedDB.
    const idToLoad = this.draftId != null ? Number(this.draftId) : this.agreementDraft?.id;
    if (idToLoad != null && !Number.isNaN(idToLoad)) {
      const draft = await agreementDB.getDraftById(idToLoad);
      if (draft) {
        this.agreementDraft = draft;
      } else {
        console.warn(`Draft with ID ${idToLoad} not found.`);
      }
    } else if (this.publishedId) {
      if (this.allVersions?.length) {
        const next = this.allVersions[this.versionIndex];
        if (this.publishedItem !== next) {
          this.publishedItem = next;
        }
        this.agreementDraft = await agreementDB.convertAgreementToDraft(this.publishedItem!);
        this.agreementDraft.version = this.publishedItem?.version || "0.0.0";
        //@ts-ignore
        let titleInput = this.renderRoot.querySelector("#title-input") as HTMLInputElement;
        if (titleInput) {
          titleInput.value = this.publishedItem?.title || "";
        }
      } else {
        console.warn(`Published template with ID ${this.publishedId} not found.`);
      }
    }
    this.loading = false;
  }

  private _loadDataTask = new Task(this, {
    // Keyed on the agent, not the client object: a reconnect replaces that object, and
    // reloading overwrites `agreementDraft` with the last saved version.
    args: () =>
      [
        connectionService.myPubKeyB64,
        this.publishedId,
        this.draftId,
        this.allVersionsKey(this.allVersions),
      ] as const,
    task: async ([agentKey]) => {
      if (!agentKey) return;
      await this.assignValues();
      this.myPubKey = agentKey;
      this.lanes = await laneService.getAllLanes();
    },
    autoRun: true,
  });

  static override styles = [
    sharedStyles,
    buildPanelStyles,
    css`
      :host {
        display: block;
      }
      .dev-content {
        margin-left: 6px;
      }
      form {
        margin: 0.5rem 2rem 2rem 0;
        display: flex;
        flex-direction: column;
        gap: 24px;
        /* width: 50%;
                min-width: min(100%, 630px); */
      }
      form#tags-form {
        margin: 0;
      }
      .role-name-input {
        width: 220px;
      }
      .editable-section {
        display: flex;
        flex-direction: column;
        gap: 1em;
      }
      .form-background {
        background-color: var(--sl-color-neutral-600);
        padding: 1em;
        border-radius: var(--sl-border-radius-large);
        display: flex;
        gap: 1em;
      }
      .cm-editor-host {
        background-color: var(--sl-color-neutral-900);
        border: 1px solid var(--sl-color-neutral-700);
        min-height: 200px;
      }
      sl-input::part(input),
      sl-textarea::part(textarea) {
        color: var(--sl-color-neutral-700);
      }

      sl-select::part(combobox),
      sl-select::part(listbox) {
        background-color: var(--sl-color-neutral-800);
        border-color: var(--sl-color-neutral-400);
      }

      sl-select::part(display-input) {
        color: var(--sl-color-neutral-700);
      }

      sl-option::part(base) {
        color: var(--sl-color-neutral-0);
      }

      sl-option:hover::part(base),
      sl-option[data-highlighted]::part(base) {
        background-color: var(--sl-color-neutral-600);
      }

      .header-section {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .row-right {
        display: flex;
        gap: 16px;
        margin-bottom: 1.5rem;
      }
      .no-edit-title {
        display: flex;
        gap: 4px;
        font-size: 16px;
        font-weight: 400;
        margin: 0;
        color: var(--sl-color-neutral-200);
      }
      .inline-field {
        display: flex;
        align-items: baseline;
        gap: 8px;
      }
      .inline-field sl-label {
        margin: 0;
        margin-right: 2rem;
        white-space: nowrap;
        font-size: 16px;
        font-weight: 600;
      }
      .editable-section sl-label {
        margin-top: 1rem;
        display: block;
        font-size: 16px;
        font-weight: 600;
      }
      .dev-content.with-history form {
        margin-right: 2rem;
      }
      .buttons {
        display: flex;
        gap: 10px;
        margin-top: 1rem;
      }

      .empty-row {
        text-align: center;
        padding: 24px;
        color: var(--sl-color-neutral-400);
        font-style: italic;
        cursor: default;
      }

      sl-button::part(label) {
        margin: 0.2rem 0;
      }

      .code-explanation {
        font-size: 14px;
        font-weight: 400;
        color: var(--sl-color-neutral-500);
      }
      sl-dialog {
        --sl-focus-ring: var(--unyt-dark-panel-focus-ring);
      }
      sl-dialog::part(panel) {
        background: var(--sl-color-neutral-800);
        color: var(--sl-color-neutral-0);
        border: 1px solid var(--sl-color-neutral-600);
      }
      sl-dialog::part(header),
      sl-dialog::part(footer),
      sl-dialog::part(body) {
        background: var(--sl-color-neutral-800);
      }
      sl-dialog::part(title) {
        color: var(--sl-color-neutral-0);
      }
      sl-dialog sl-label {
        color: var(--sl-color-neutral-0);
      }
      sl-dialog sl-input::part(input) {
        color: var(--sl-color-neutral-0);
      }
      sl-dialog sl-input::part(base) {
        background-color: var(--sl-color-neutral-900);
        border-color: var(--sl-color-neutral-700);
      }
      sl-dialog sl-select::part(display-label),
      sl-dialog sl-select::part(display-input) {
        color: var(--sl-color-neutral-0) !important;
        -webkit-text-fill-color: var(--sl-color-neutral-0) !important;
        opacity: 1 !important;
      }
      sl-dialog sl-select::part(combobox) {
        background-color: var(--sl-color-neutral-900);
        border-color: var(--sl-color-neutral-700);
      }
      .publish-options {
        display: flex;
        flex-direction: column;
        gap: 35px;
      }
      /* The folder picker is left in normal flow so it doesn't float over the
         Tags input below. Previously the rule was position:absolute with a
         100px height, which removed the select from flow and pulled the input
         up under the select trigger; the absolute trigger then stole all
         click / focus / keystroke events, making the tags field untypeable. */
      #publish-folder-select {
        width: 100%;
      }
      .select-outer {
        margin-bottom: 20px;
      }
      .tags-readonly {
        display: flex;
        flex-wrap: wrap;
        gap: 0.35rem;
        margin-top: 0.35rem;
      }
      .tags-none {
        color: var(--sl-color-neutral-400);
        font-style: italic;
      }
      /* .dev-content {
        width: 50%;
        min-width: min(100%, 630px);
      }
      .dev-content.edit-mode {
        width: 100%;
      } */
      .dev-content.with-history {
        min-width: min(calc(100% - 300px), 630px);
      }
      .dev-content-outer {
        display: flex;
        flex-direction: column;
        width: 100%;
      }
      .history-nav {
        position: relative;
        z-index: 1;
        display: flex;
        flex-direction: column;
        gap: 2em;
        top: 9rem;
        border-radius: var(--sl-border-radius-large);
        margin: 1rem 0 1rem 1rem;
        padding: 1.5rem 1rem;
        height: fit-content;
        background-color: var(--sl-color-neutral-900);
      }
      .history-nav h3 {
        color: var(--sl-color-neutral-200);
        font-size: 18px;
        font-weight: 400;
        margin: 0;
        margin-bottom: 12px;
      }
      .history-nav ul {
        list-style: none;
        padding: 0;
        margin: 0;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .history-nav li {
        display: flex;
        justify-content: space-between;
        padding: 0;
        cursor: pointer;
        font-size: 12px;
        font-style: italic;
        font-weight: 400;
      }
      .history-nav li.selected {
        font-weight: 590;
      }

      form {
        max-width: 100%;
        overflow-x: hidden;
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

      table tr:not(:last-child) td,
      table tr:not(:last-child) th {
        border-bottom: 1px solid var(--sl-color-neutral-400);
      }

      th {
        padding: 12px 16.5px;
        text-align: left;
        font-weight: 600;
        font-size: 16px;
        background-color: var(--sl-color-neutral-700) !important;
        color: var(--sl-color-neutral-0);
      }

      .unit-section-label {
        font-weight: 600;
        padding: 16.5px;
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

      .input-value-source {
        min-width: 200px;
      }

      .source-config {
        max-width: 200px;
      }

      sl-split-panel::part(divider) {
        width: 0;
      }

      sl-button[variant="transparent"]::part(prefix) {
        color: var(--sl-color-neutral-200);
      }

      sl-button[variant="transparent"]:hover::part(base) {
        background-color: var(--sl-color-neutral-700);
      }
    `,
    customStyles,
  ];

  renderPublishDialog() {
    return html`
      <sl-dialog
        label="${getCopy("publish-agreement-template")}"
        open="${this.publishDialogOpen}"
        @sl-hide=${() => {
          this.publishDialogOpen = false;
          this._tagsRawInput = null;
        }}
      >
        <div class="publish-options">
          ${this.publishToastMessage
            ? html`<error-message
                .toastMessage=${this.publishToastMessage}
                @error-dismissed=${() => (this.publishToastMessage = null)}
              ></error-message>`
            : ""}

          <div class="select-outer">
            <sl-label for="publish-folder-select">${getCopy("publish-to-folder")}</sl-label>
            <sl-select
              id="publish-folder-select"
              @sl-change=${(e: Event) => {
                e.stopPropagation();
                this.publishFolder = (e.target as HTMLSelectElement).value;
                let newTags: TagFilter[] = this.agreementDraft?.tags ?? [];
                if ((e.target as HTMLSelectElement).value.startsWith("lane_")) {
                  const sn = (e.target as HTMLSelectElement).value.split("lane_")[1];
                  newTags = newTags.concat([{ Lane: sn } as unknown as TagFilter]);
                }
                // update all tags to match the selected folder
                const folder = this.publishFolder.startsWith("lane_") ? "Lane" : this.publishFolder;
                newTags = newTags.map((tag: TagFilter) => {
                  return { [folder]: Object.values(tag)[0] } as TagFilter;
                });
                // delete tags if private
                if (this.publishFolder === "Private") {
                  newTags = [];
                }
                this.agreementDraft = { ...this.agreementDraft, tags: newTags };
              }}
              @sl-hide=${(e: CustomEvent) => {
                e.stopPropagation();
              }}
              value=${this.searchNav(this.publishFolder)}
            >
              <sl-option value="Public">${getCopy("public")}</sl-option>
              <sl-option value="Private">${getCopy("private")}</sl-option>
              ${this.lanes.length > 0
                ? html`
                    <sl-optgroup label="${getCopy("lanes")}">
                      ${this.lanes.map(
                        s => html`
                          <sl-option value="lane_${s.basic_properties.abbreviation}"
                            >${s.basic_properties.name}</sl-option
                          >
                        `
                      )}
                    </sl-optgroup>
                  `
                : ""}
            </sl-select>
          </div>

          <div class="select-outer">
            ${this.publishFolder != "Private"
              ? html`
                  <sl-label>${getCopy("tags")}:</sl-label>
                  <div class="tags-readonly">
                    ${(this.agreementDraft?.tags || []).length
                      ? (this.agreementDraft?.tags || []).map(
                          t =>
                            html`<span class="tag-pill"
                              >#${String(Object.values(t)[0] ?? "")}</span
                            >`
                        )
                      : html`<span class="tags-none">${getCopy("none")}</span>`}
                  </div>
                `
              : ""}
          </div>
        </div>

        <sl-button
          slot="footer"
          variant="neutral"
          @click=${() => {
            this.publishDialogOpen = false;
            this._tagsRawInput = null;
          }}
          >${getCopy("close")}</sl-button
        >
        <sl-button
          slot="footer"
          variant="primary"
          ?disabled=${!this.publishFolder ||
          (this.publishFolder !== "Private" && (this.agreementDraft?.tags?.length || 0) === 0)}
          @click=${() => {
            console.log("Publishing draft:", this.agreementDraft);
            if (!this.publishFolder) {
              this.toastMessage = [
                "Please select a publish folder",
                "Please select a publish folder",
              ];
              return;
            }
            // Tags must be set in the edit form before opening publish dialog
            // (no longer editable inside the dialog itself).
            if (
              this.publishFolder !== "Private" &&
              (this.agreementDraft?.tags?.length || 0) === 0
            ) {
              this.publishToastMessage = [
                getCopy("add-tags-in-edit-mode"),
                getCopy("add-tags-in-edit-mode"),
              ];
              return;
            }
            if (this.editMode && this.publishedId) {
              this.updateAgreement();
            } else {
              this.createAgreement();
            }
          }}
          >${getCopy("publish")}</sl-button
        >
      </sl-dialog>
    `;
  }

  renderRoles() {
    return html`
      <table>
        <thead>
          <tr>
            <th>${getCopy("role-id")}</th>
            <th>${getCopy("role-name")}</th>
            <th>${getCopy("description")}</th>
            <th>${getCopy("role-available-to")}</th>
          </tr>
        </thead>
        <tbody>
          ${!this.agreementDraft?.roles || this.agreementDraft.roles.length === 0
            ? html`
                <tr>
                  <td colspan="4" class="empty-row">${getCopy("no-items-currently-available")}</td>
                </tr>
              `
            : this.agreementDraft.roles.map((role, index) => {
                return html`
                  <tr>
                    ${this.editMode
                      ? html`
                          <td>${role.ct_role_id}</td>
                          <td>
                            <sl-input
                              class="role-name-input"
                              placeholder="${getCopy("role-name-placeholder")}"
                              value="${role.display_name}"
                              .value=${role.display_name}
                              @sl-input=${(e: CustomEvent) => {
                                this.handleRoleChange(e, index, "display_name");
                              }}
                            ></sl-input>
                          </td>
                          <td>
                            <sl-textarea
                              placeholder="${getCopy("role-description-placeholder")}"
                              value="${role.description}"
                              @sl-input=${(e: CustomEvent) => {
                                this.handleRoleChange(e, index, "description");
                              }}
                            ></sl-textarea>
                          </td>
                          <td>
                            <sl-select
                              .value=${role.qualificationType}
                              @sl-input=${(e: CustomEvent) => {
                                this.handleRoleChange(e, index, "qualificationType");
                              }}
                            >
                              <sl-option value="anyone">${getCopy("anyone")}</sl-option>
                              <sl-option value="authorized">${getCopy("authorized")}</sl-option>
                            </sl-select>
                            ${role.qualificationType?.toLowerCase() === "authorized"
                              ? html`
                                  ${(role.qualificationValue || [])
                                    .filter((a: any) => typeof a === "string" && a)
                                    .map(
                                      agent => html`
                                        <div class="row agent">
                                          <contact-label
                                            theme="dark"
                                            pubkey=${agent}
                                            hideRole
                                            noTooltip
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
                                    )}
                                  <select-contact
                                    id="role-qualification-value-${index}"
                                    placeholder="${getCopy("select-agent")}"
                                    theme="dark"
                                    .selectedPubkey=${this.resetSelectValue}
                                    @contact-selected=${(e: CustomEvent) => {
                                      console.log("Selected PubKey:", e);
                                      this.addRoleAgent(index, e.detail?.pubkey);
                                    }}
                                  ></select-contact>
                                  <!-- <select-contact
                                    id="role-qualification-value-${index}"
                                    placeholder="${getCopy("select-agent")}"
                                    theme="dark"
                                    .selectedPubkey=${role.qualificationValue || ""}
                                    @contact-selected=${(e: CustomEvent) => {
                                    console.log("Selected PubKey:", e);
                                    this.handleRoleChange(
                                      e.detail?.pubkey,
                                      index,
                                      "qualificationValue"
                                    );
                                  }}></select-contact> -->
                                `
                              : ""}
                          </td>
                        `
                      : html`
                          <td>${role.ct_role_id || "--"}</td>
                          <td>${role.display_name || "--"}</td>
                          <td>${role.description || "--"}</td>
                          <td>
                            ${(() => {
                              const qt = role.qualificationType;
                              if (qt === "anyone") return getCopy("anyone");
                              if (qt === "authorized") {
                                // qualificationValue may be string | string[] | undefined
                                // and (per H19 logs) sometimes contains stale null entries.
                                const raw = (role as any).qualificationValue;
                                const agents = Array.isArray(raw)
                                  ? raw.filter((a: any) => typeof a === "string" && a)
                                  : typeof raw === "string" && raw
                                    ? [raw]
                                    : [];
                                if (agents.length === 0) return getCopy("authorized-agent");
                                return html`
                                  <div style="display:flex;flex-direction:column;gap:0.25rem;">
                                    ${agents.map(
                                      (agent: string) => html`
                                        <contact-label
                                          .pubkey=${agent}
                                          theme="dark"
                                          .size=${20}
                                          noTooltip
                                          hideRole
                                        ></contact-label>
                                      `
                                    )}
                                  </div>
                                `;
                              }
                              return qt || "--";
                            })()}
                          </td>
                        `}
                  </tr>
                `;
              })}
        </tbody>
      </table>
    `;
  }

  renderInputs() {
    const inputs = this.agreementDraft?.inputs || {};
    const inputKeys = Object.keys(inputs || {});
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
          ${inputKeys.length === 0
            ? html`
                <tr>
                  <td colspan="3" class="empty-row">${getCopy("no-items-currently-available")}</td>
                </tr>
              `
            : inputKeys.map(key => {
                return html`
                  <tr>
                    ${this.editMode
                      ? html`
                          <td>${key}</td>
                          <td class="input-value-source">
                            <sl-select
                              .value=${this.agreementDraft.inputs?.[key]?.method || ""}
                              @sl-change=${(e: CustomEvent) => {
                                this.setInput(key, {
                                  method: (e.target as SlInputElement).value,
                                  value: "",
                                });
                                // if ProvidedBy, set value to first role
                                if (
                                  (e.target as SlInputElement).value === "ProvidedBy" &&
                                  this.agreementDraft.roles.length > 0
                                ) {
                                  this.setInput(key, {
                                    method: "ProvidedBy",
                                    value: this.agreementDraft.roles[0]?.ct_role_id as string,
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
                            </sl-select>
                          </td>
                          <td class="source-config">
                            ${this.agreementDraft.inputs?.[key]?.method === "ProvidedBy"
                              ? html`
                                  <sl-select
                                    .value=${this.agreementDraft.inputs?.[key]?.value || ""}
                                    @sl-change=${(e: CustomEvent) => {
                                      this.setInput(key, {
                                        method: "ProvidedBy",
                                        value: (e.target as SlInputElement).value,
                                      });
                                    }}
                                  >
                                    <sl-option value="">${getCopy("select-a-role")}</sl-option>
                                    ${this.agreementDraft.roles.map(
                                      role => html`
                                        <sl-option value="${role.ct_role_id}"
                                          >${role.ct_role_id}</sl-option
                                        >
                                      `
                                    )}
                                  </sl-select>
                                `
                              : this.agreementDraft.inputs?.[key]?.method === "Fixed" ||
                                  this.agreementDraft.inputs?.[key]?.method === "Query"
                                ? html`
                                    <sl-input
                                      type="text"
                                      placeholder="${getCopy("enter-fixed-value")}"
                                      .value=${this.agreementDraft.inputs?.[key]?.value || ""}
                                      @sl-input=${(e: CustomEvent) => {
                                        this.setInput(key, {
                                          method: "Fixed",
                                          value: (e.target as SlInputElement).value,
                                        });
                                      }}
                                    >
                                    </sl-input>
                                  `
                                : this.agreementDraft.inputs?.[key]?.method === "Query"
                                  ? html`
                                      <sl-input
                                        type="text"
                                        placeholder="${getCopy("enter-query-value")}"
                                        .value=${this.agreementDraft.inputs?.[key]?.value || ""}
                                        @sl-input=${(e: CustomEvent) => {
                                          this.setInput(key, {
                                            method: "Query",
                                            value: (e.target as SlInputElement).value,
                                          });
                                        }}
                                      >
                                      </sl-input>
                                    `
                                  : ""}
                          </td>
                        `
                      : html`
                          <td>${key || "--"}</td>
                          <td>
                            ${
                              // If a string, display it directly; if an object, display the first key
                              typeof inputs[key]?.method === "string" ? inputs[key]?.method : "--"
                            }
                          </td>
                          <td>
                            ${
                              // If a string, display it directly; if an object, display the first key
                              typeof inputs[key]?.value === "string"
                                ? inputs[key]?.value
                                : inputs[key]?.value
                                  ? JSON.stringify(inputs[key]?.value)
                                  : "--"
                            }
                          </td>
                        `}
                  </tr>
                `;
              })}
        </tbody>
      </table>
    `;
  }

  /** Builds the Build Panel header action set for the current mode (published view, draft view,
   *  edit-published, or edit-draft), or `null` when the view shouldn't contribute (loading or
   *  rendered standalone outside the Build Panel). The shape of the action set varies but the
   *  **location** is always the top-right of the Build Panel header. */
  private _buildHeaderActions(): BuildPanelHeaderAction[] | null {
    if (this.loading) return null;
    if (this.standalone) return null;

    if (this.editMode) {
      // Edit published: cancel + update-agreement.
      if (this.publishedId) {
        return [
          {
            id: "cancel",
            label: getCopy("cancel"),
            icon: "close",
            variant: "neutral",
            onClick: (e: Event) => {
              e.preventDefault();
              this.editMode = false;
              this._tagsRawInput = null;
              this.assignValues();
            },
          },
          {
            id: "update-agreement",
            label: getCopy("update-agreement"),
            icon: "draft",
            variant: "primary",
            onClick: (e: Event) => {
              e.preventDefault();
              this.publishDialogOpen = true;
            },
          },
        ];
      }

      // Edit draft (no publishedId): cancel + update-draft.
      if (this.draftId) {
        return [
          {
            id: "cancel",
            label: getCopy("cancel"),
            icon: "close",
            variant: "neutral",
            onClick: (e: Event) => {
              e.preventDefault();
              this.editMode = false;
              this._tagsRawInput = null;
              this.assignValues();
            },
          },
          {
            id: "update-draft",
            label: getCopy("update-draft"),
            icon: "draft",
            variant: "primary",
            onClick: async (e: Event) => {
              e.preventDefault();
              try {
                const newDraftId = await agreementDB.saveDraft(this.agreementDraft);
                // If the saved draft kept the same id, exit edit mode in place
                // and refresh from DB. Only navigate when the id changed (e.g. a
                // brand-new draft was created), since page() to the same URL
                // produces no visible feedback.
                if (String(newDraftId) === this.draftId || newDraftId === this.agreementDraft?.id) {
                  this.editMode = false;
                  this._tagsRawInput = null;
                  await this.assignValues();
                } else {
                  this._tagsRawInput = null;
                  page(`/dev/${LOCAL_DRAFTS_FOLDER}/agreements/${newDraftId}`);
                }
              } catch (err) {
                console.error("Failed to save draft:", err);
              }
            },
          },
        ];
      }

      // editMode with neither draftId nor publishedId — no actionable buttons.
      return null;
    }

    // Published view: edit + copy + (add-to-pocket if Weave) + archive/unarchive.
    if (this.publishedId && this.publishedItem) {
      const isArchived = !!this.publishedItem.tags?.some(
        tag => Object.values(tag)[0] === "--archived"
      );

      const actions: BuildPanelHeaderAction[] = [
        {
          id: "edit",
          label: getCopy("edit"),
          icon: "edit",
          variant: "primary",
          disabled: !this.isAuthor,
          onClick: () => {
            this.editMode = true;
            this.assignValues();
          },
        },
        {
          id: "copy",
          label: getCopy("copy"),
          icon: "content_copy",
          variant: "primary",
          onClick: async (e: Event) => {
            e.preventDefault();
            try {
              const converted = agreementDB.convertAgreementToDraft(this.publishedItem!);
              const agentSuffix = this.myPubKey.slice(-5);
              converted.title = `[${agentSuffix}] ${converted.title}`;
              const newDraftId = await agreementDB.saveDraft(converted);
              page(`/dev/${LOCAL_DRAFTS_FOLDER}/agreements/${newDraftId}`);
            } catch (error) {
              console.error("Error creating draft:", error);
            }
          },
        },
      ];

      if (isWeaveContext()) {
        actions.push({
          id: "add-to-pocket",
          label: getCopy("add-to-pocket"),
          icon: "add-to-pocket-white",
          iconLibrary: "unyt",
          variant: "primary",
          onClick: async () => {
            try {
              const attachment: WAL = await generateWAL(this.publishedItem?.id!, {
                assetType: "agreement",
                title: this.publishedItem?.title || "Agreement",
              });
              connectionService.weaveClient?.assets.assetToPocket(attachment);
            } catch (err) {
              console.error("Failed to add agreement to pocket:", err);
            }
          },
        });
      }

      actions.push(
        isArchived
          ? {
              id: "unarchive",
              label: getCopy("unarchive"),
              icon: "visibility",
              variant: "primary",
              disabled: !this.isAuthor,
              onClick: (e: Event) => {
                e.preventDefault();
                this.archiveAgreement(true);
              },
            }
          : {
              id: "archive",
              label: getCopy("archive"),
              icon: "archive",
              variant: "primary",
              disabled: !this.isAuthor,
              onClick: async (e: Event) => {
                e.preventDefault();
                const confirmation = await window.confirm(getCopy("archive-agreement-confirm"));
                if (!confirmation) return;
                this.archiveAgreement();
              },
            }
      );

      return actions;
    }

    // Draft view (has a draft, no published, not editing): delete + edit + publish.
    if (this.agreementDraft?.id) {
      return [
        {
          id: "delete",
          label: getCopy("delete"),
          icon: "trash",
          variant: "neutral",
          onClick: async (e: Event) => {
            e.preventDefault();
            const confirmation = await window.confirm(getCopy("delete-draft-confirm"));
            if (!confirmation) return;
            try {
              await agreementDB.deleteDraft(this.agreementDraft.id!);
              page(`/dev/${LOCAL_DRAFTS_FOLDER}`);
            } catch (err) {
              console.error("Failed to delete draft:", err);
            }
          },
        },
        {
          id: "edit",
          label: getCopy("edit"),
          icon: "edit",
          variant: "primary",
          onClick: () => {
            this.editMode = true;
            this.assignValues();
          },
        },
        {
          id: "publish",
          label: getCopy("publish"),
          icon: "publish",
          variant: "primary",
          onClick: (e: Event) => {
            e.preventDefault();
            this.publishDialogOpen = true;
          },
        },
      ];
    }

    return null;
  }

  private _emitHeaderActions(actions: BuildPanelHeaderAction[]) {
    this.dispatchEvent(
      new CustomEvent<BuildPanelActionsDetail>(BUILD_PANEL_ACTIONS_EVENT, {
        detail: { actions },
        bubbles: true,
        composed: true,
      })
    );
  }

  override updated(_changed: Map<string, unknown>) {
    const actions = this._buildHeaderActions();
    this._emitHeaderActions(actions ?? []);
  }

  override connectedCallback() {
    super.connectedCallback();
  }

  override disconnectedCallback() {
    this._emitHeaderActions([]);
    super.disconnectedCallback();
  }

  override render() {
    if (this.loading) {
      return html`
        <div class="loading-container">
          <div class="loading-dots">
            <span class="dot">.</span>
            <span class="dot">.</span>
            <span class="dot">.</span>
          </div>
        </div>
      `;
    }

    return html`
      ${this.publishDialogOpen ? this.renderPublishDialog() : ""}
      <div class="dev-content-outer">
        ${this.standalone
          ? html`
              <act-on-agreement
                .isOpen=${this.currentActOn !== null}
                .currentActOn=${this.currentActOn}
                @agreement-act-submitted=${(_e: CustomEvent) => {
                  this.currentActOn = null;
                }}
                @close-dialog=${(_e: CustomEvent) => {
                  this.currentActOn = null;
                }}
              ></act-on-agreement>
              <div class="row-right">
                <div class="buttons">
                  ${this.renderExecuteButton(this.publishedItem!)}
                  ${this.renderAgreementActions(this.publishedItem!)}
                </div>
              </div>
            `
          : ""}
        <div
          class="dev-content ${this.editMode ? "edit-mode" : ""} ${this.publishedId &&
          !this.editMode
            ? "with-history"
            : ""}"
        >
          ${this.toastMessage
            ? html`<error-message
                .toastMessage=${this.toastMessage}
                @error-dismissed=${() => {
                  this.toastMessage = null;
                }}
              ></error-message>`
            : ""}
          <form>
            <div
              class="config-section ${this.publishedId && !this.editMode
                ? "with-version-panel"
                : ""}"
            >
              <div class="config-main-content">
                <unyt-template-name-card>
                  ${this.editMode
                    ? html`
                        <sl-input
                          slot="title"
                          id="title-input"
                          label=""
                          placeholder="${getCopy("enter-agreement-name")}"
                          value=${this.agreementDraft ? this.agreementDraft.title : ""}
                          @sl-input=${(e: CustomEvent) => {
                            //@ts-ignore
                            this.agreementDraft.title = (e.target as EventTarget).value;
                          }}
                          required
                        ></sl-input>
                      `
                    : html`
                        <h1 class="template-name-read" slot="title">
                          ${this.agreementHeadingText()}
                        </h1>
                      `}
                </unyt-template-name-card>

                ${this.editMode
                  ? html`
                      <div class="inline-field">
                        <sl-label>${getCopy("who-can-execute")}:</sl-label>
                        <div class="form-background">
                          <sl-select
                            id="executor-select"
                            placeholder="${getCopy("executor-agent")}"
                            .value=${this.agreementDraft.executorSelectType}
                            @sl-change=${(e: CustomEvent) => {
                              this.agreementDraft.executorSelectType = (
                                e.target as HTMLSelectElement
                              ).value as "anyone" | "authorized";
                              if (this.agreementDraft.executorSelectType === "anyone") {
                                this.agreementDraft.executor = "";
                              }
                              this.requestUpdate();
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
                          ${this.agreementDraft.executorSelectType === "authorized"
                            ? html`
                                <select-contact
                                  id="executor-select-contact"
                                  placeholder="${getCopy("select-executor-agent")}"
                                  theme="dark"
                                  .selectedPubkey=${this.agreementDraft.executor || ""}
                                  @contact-selected=${(e: CustomEvent) => {
                                    this.agreementDraft.executor = e.detail?.pubkey;
                                    this.requestUpdate();
                                  }}
                                ></select-contact>
                              `
                            : ""}
                        </div>
                      </div>
                      <div class="inline-field">
                        <sl-label>${getCopy("tags")}:</sl-label>
                        <div class="form-background">
                          <sl-input
                            id="edit-tags-input"
                            placeholder="${getCopy("enter-tags-comma")}"
                            .value=${this._tagsRawInput ??
                            (this.agreementDraft?.tags || [])
                              .map(t => Object.values(t)[0])
                              .filter(Boolean)
                              .join(", ")}
                            @sl-input=${(e: CustomEvent) => {
                              const raw = (e.target as SlInputElement).value;
                              this._tagsRawInput = raw;
                              const split = raw
                                .split(",")
                                .map(t => t.trim())
                                .filter(t => t.length > 0);
                              if (split.length > 3) {
                                this.toastMessage = [
                                  "You can only add up to 3 tags",
                                  "You can only add up to 3 tags",
                                ];
                                return;
                              }
                              if (this.toastMessage?.[0] === "You can only add up to 3 tags") {
                                this.toastMessage = null;
                              }
                              // Keep existing folder key (or default to "Public") so the
                              // publish dialog can re-key on folder selection.
                              const existingKey =
                                (this.agreementDraft?.tags || [])
                                  .map(t => Object.keys(t)[0])
                                  .find(Boolean) || "Public";
                              const newTags = split.map(
                                tag => ({ [existingKey]: tag }) as TagFilter
                              );
                              this.agreementDraft = {
                                ...this.agreementDraft,
                                tags: newTags,
                              };
                            }}
                          ></sl-input>
                        </div>
                      </div>
                    `
                  : ""}

                <unyt-agreement-config-properties
                  .publishedItem=${this.publishedItem}
                  .agreementDraft=${this.agreementDraft}
                  ?edit-mode=${this.editMode}
                ></unyt-agreement-config-properties>

                <unyt-agreement-bindings-panel>
                  <div slot="roles">${this.renderRoles()}</div>
                  <div slot="inputs">${this.renderInputs()}</div>
                </unyt-agreement-bindings-panel>

                ${this.editMode && !this.draftId && !this.publishedId
                  ? html`<div class="row-right">${getCopy("no-agreement-found")}</div>`
                  : ""}
              </div>
              ${this.publishedId && !this.editMode
                ? html`
                    <unyt-agreement-version-rail
                      .versions=${this.allVersions}
                      .versionIndex=${this.versionIndex}
                      @version-select=${(e: CustomEvent<{ index: number }>) => {
                        this.versionIndex = e.detail.index;
                        this.editMode = false;
                        this.assignValues();
                      }}
                    ></unyt-agreement-version-rail>
                  `
                : ""}
            </div>
          </form>
        </div>
      </div>
    `;
  }
}
