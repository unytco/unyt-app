import { AppClient } from "@holochain/client";
import { Task, TaskStatus } from "@lit/task";
import { AsyncResult } from "@tnesh-stack/signals";
import { liveQuery, type Subscription } from "dexie";
import { css, html, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import page from "page";
import { getCopy } from "../../copy/copy";
import { connectionService, LaneResponse } from "../../services";
import { agreementService } from "../../services/components/agreement/agreement-service";
import { codeTemplateService } from "../../services/components/code-template-service";
import { agreementDB, type AgreementDraft } from "../../services/db/agreement-db";
import { exCodeDatabase, type ExCodeDraft } from "../../services/db/code-template-db";
import { customStyles } from "../../styles/custom-css";
import { sharedStyles } from "../../styles/global-css";
import { SmartAgreement } from "../../types/agreement";
import { CodeTemplate } from "../../types/templates";
import "../runtime/loading-spinner";
import { ViewBase } from "../view-base";
import "./agreement-view";
import "./agreement-wizard/agreement-wizard";
import "./code-template";
import "./code-template-wizard";
import "./folder-view";
import "./folder-tree";
import "./item-card";
import type { FolderTreeFolder } from "./folder-tree";
import { LOCAL_DRAFTS_FOLDER } from "./local-drafts-folder";
import {
  BUILD_PANEL_ACTIONS_EVENT,
  type BuildPanelActionsDetail,
  type BuildPanelHeaderAction,
} from "./build-ui/header-actions";

/**
 * Sort agreement / template versions newest-first by `published_at`. The order is **stable**
 * (same input → same output regardless of which version is selected) and tolerates missing
 * `published_at` values by treating them as the oldest possible. Items with equal timestamps
 * keep their input order so a deterministic tie-break is preserved.
 */
function sortVersionsByPublishedAtDesc<T extends { published_at?: number }>(versions: T[]): T[] {
  return versions
    .map((v, i) => ({ v, i }))
    .sort((a, b) => {
      const ta = a.v.published_at ?? 0;
      const tb = b.v.published_at ?? 0;
      if (tb !== ta) return tb - ta;
      return a.i - b.i;
    })
    .map(({ v }) => v);
}

@customElement("dev-view")
export class DevView extends ViewBase {
  @property({ type: Object }) override client!: AppClient;
  @property({ type: Object }) override routeParams: any = {};
  @property({ type: String }) activeTab = "overview";
  @property({ type: Array }) navPath: string[] = ["Home", "System"];
  @state() currentAgreement: SmartAgreement[] = [];
  @state() currentAgreementDraft: AgreementDraft | undefined = undefined;
  @state() currentTemplate: CodeTemplate[] = [];
  @state() currentTemplateDraft: ExCodeDraft | undefined = undefined;
  @state() private _hasConnected = false;
  @state() private lanesResult: AsyncResult<LaneResponse[] | unknown> | undefined;
  @state() private _selectedFolder = "system";
  @state() private _selectedTag: string | null = null;
  @state() private _treeFolders: FolderTreeFolder[] = [];
  @state() private _visibleSection: "all" | "agreements" | "templates" = "all";
  @state() private _openWizard: "none" | "template" | "agreement" = "none";
  /** Action buttons hoisted from the active detail view (`agreement-view` / `code-template`)
   *  into the Build Panel top-right header. Cleared on route changes that leave detail mode. */
  @state() private _detailHeaderActions: BuildPanelHeaderAction[] = [];
  /**
   * Total number of local drafts (agreements + templates) backing the
   * "Local Drafts" folder in the tree. Local drafts live in IndexedDB rather
   * than the Holochain `unytStore`, so the count is sourced via Dexie's
   * `liveQuery` and auto-refreshes whenever any draft is created, saved, or
   * deleted from anywhere in the app.
   */
  @state() private _draftCount = 0;
  private _draftCountSub: Subscription | null = null;
  /** Latches once a client has reached this view. "Never had one" is the loading state;
   *  "momentarily without one" is a reconnect, and returning to the loading dots for that
   *  unmounts the open editor and discards what is being typed. The shell latches
   *  `_everReady` against the same drop. */
  private _everHadClient = false;

  private _onDetailHeaderActions = (e: Event) => {
    const detail = (e as CustomEvent<BuildPanelActionsDetail>).detail;
    this._detailHeaderActions = detail?.actions ?? [];
  };

  /**
   * Stable key for @lit/task — avoids re-running when `routeParams` is a new object with the same data.
   */
  private devRouteKey(): string {
    const p = this.routeParams;
    if (!p || typeof p !== "object") return "";
    return [
      p.activeTab ?? "",
      p.folder ?? "",
      String(p.agreementId ?? ""),
      String(p.templateId ?? ""),
    ].join("\u200d");
  }

  private _routeTask = new Task(this, {
    // Keyed on the agent, not the client object: a reconnect replaces that object, and
    // reloading takes the detail view out of the DOM with the open editor in it.
    args: () => [connectionService.myPubKeyB64, this.devRouteKey()] as const,
    task: async ([agentKey]) => {
      if (!agentKey) return;
      const routeParams = this.routeParams;

      // Drop any header actions left over from the previous detail view; the new view will
      // re-dispatch its own action set from its `updated()` cycle if it has one.
      this._detailHeaderActions = [];

      this.navPath = ["Home", getCopy("system")];
      if (routeParams?.activeTab == "agreements" && routeParams.folder && routeParams.agreementId) {
        if (routeParams.folder === LOCAL_DRAFTS_FOLDER) {
          this.currentAgreementDraft = await agreementDB.getDraftById(
            parseInt(routeParams.agreementId)
          );
          this.navPath = [
            "Home",
            LOCAL_DRAFTS_FOLDER,
            "Agreements",
            this.currentAgreementDraft?.title || getCopy("new-agreement"),
          ];
        } else {
          const agreement = await agreementService.getAgreement(routeParams.agreementId);
          // Stable reverse-chronological order (newest first); the order does not change
          // as the user selects different versions in the rail.
          this.currentAgreement = sortVersionsByPublishedAtDesc([
            agreement.smart_agreement,
            ...agreement.other_versions,
          ]);
          this.navPath = [
            "Home",
            routeParams.folder,
            "Agreements",
            this.currentAgreement?.[0]?.title,
          ];
        }
      } else if (
        routeParams?.activeTab == "templates" &&
        routeParams.folder &&
        routeParams.templateId
      ) {
        if (routeParams.folder === LOCAL_DRAFTS_FOLDER) {
          this.currentTemplateDraft = await exCodeDatabase.getDraftById(routeParams.templateId);
          this.navPath = [
            "Home",
            LOCAL_DRAFTS_FOLDER,
            "Templates",
            this.currentTemplateDraft?.title || getCopy("new-template"),
          ];
        } else {
          const template = await codeTemplateService.getCodeTemplate(routeParams.templateId);
          // Stable reverse-chronological order (newest first); the order does not change
          // as the user selects different versions in the rail.
          this.currentTemplate = sortVersionsByPublishedAtDesc([
            template.code_template,
            ...template.other_versions,
          ]);
          console.debug("Template:", this.currentTemplate);
          this.navPath = [
            "Home",
            routeParams.folder,
            "Templates",
            this.currentTemplate?.[0]?.title,
          ];
        }
      } else if (routeParams?.folder) {
        this.navPath = ["Home", routeParams.folder];
        this._selectedFolder = routeParams.folder.toLowerCase();
      }
    },
    autoRun: true,
  });

  override willUpdate(changed: PropertyValues) {
    super.willUpdate(changed);
    if (this.client) this._everHadClient = true;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this._hasConnected = true;
    this.addEventListener(BUILD_PANEL_ACTIONS_EVENT, this._onDetailHeaderActions);
    this._draftCountSub = liveQuery(async () => {
      const [agreements, templates] = await Promise.all([
        agreementDB.agreementDrafts.count(),
        exCodeDatabase.exCodeDrafts.count(),
      ]);
      return agreements + templates;
    }).subscribe({
      next: count => {
        this._draftCount = count;
      },
      error: err => console.error("Failed to subscribe to draft count:", err),
    });
  }

  override disconnectedCallback(): void {
    this.removeEventListener(BUILD_PANEL_ACTIONS_EVENT, this._onDetailHeaderActions);
    this._draftCountSub?.unsubscribe();
    this._draftCountSub = null;
    super.disconnectedCallback();
    this._hasConnected = false;
  }

  private _folderKeyFromLabel(label: string): string | null {
    if (label.toLowerCase() === getCopy("system").toLowerCase()) return "system";
    if (label.toLowerCase() === getCopy("public").toLowerCase()) return "public";
    if (label.toLowerCase() === getCopy("private").toLowerCase()) return "private";
    if (label.toLowerCase() === getCopy("your-local-drafts").toLowerCase()) return "drafts";
    const lanes: LaneResponse[] =
      this.lanesResult?.status === "completed" ? (this.lanesResult.value as LaneResponse[]) : [];
    const lane = lanes.find(l => l.basic_properties.name === label);
    if (lane) return lane.basic_properties.abbreviation;
    return null;
  }

  async navigateTo(path: string[]) {
    this.navPath = path;

    if (path.length >= 2) {
      const folderLabel = path[1]!;
      const folderKey = this._folderKeyFromLabel(folderLabel);
      if (folderKey) {
        this._selectedFolder = folderKey;
        const segment2 = path[2];
        if (segment2 === "Agreements") {
          this._visibleSection = "agreements";
          this._selectedTag = null;
        } else if (segment2 === "Templates") {
          this._visibleSection = "templates";
          this._selectedTag = null;
        } else if (segment2) {
          this._selectedTag = segment2;
        } else {
          this._selectedTag = null;
          this._visibleSection = "all";
        }
      }
    } else {
      this._selectedFolder = "system";
      this._selectedTag = null;
      this._visibleSection = "all";
      this.navPath = ["Home", getCopy("system")];
    }

    this._syncUrlForTopLevelNav(path);
  }

  /**
   * Update the URL to match a top-level Build Panel navigation (Home, or a folder root)
   * triggered from breadcrumbs / folder tree / tag chips. Without this, internal navigation
   * leaves the URL stuck on whatever detail page the user came from, so a refresh kicks them
   * back to that detail (and through the brief Build-home flash on the way there). Only the
   * Home / folder URLs are synced here; deeper structures (sections, tags, drafts, detail
   * pages) are entered via dedicated `page()` calls at the call site or are folder-local UI
   * state that the route layer doesn't model.
   */
  private _syncUrlForTopLevelNav(path: string[]) {
    if (path.length > 2) return;

    if (path.length <= 1) {
      if (window.location.hash !== "#!/dev") page("/dev");
      return;
    }

    const folderLabel = path[1];
    if (!folderLabel) return;
    const folderKey = this._folderKeyFromLabel(folderLabel);
    if (!folderKey) return;

    const target = `/dev/${folderKey}`;
    if (window.location.hash !== `#!${target}`) page(target);
  }

  private _updateBreadcrumbsForSection() {
    const lanes: LaneResponse[] =
      this.lanesResult?.status === "completed" ? (this.lanesResult.value as LaneResponse[]) : [];
    const folderLabel = this._labelForFolder(this._selectedFolder, lanes);
    const base = this._selectedTag
      ? ["Home", folderLabel, this._selectedTag]
      : ["Home", folderLabel];

    if (this._visibleSection === "agreements") {
      this.navPath = [...base, "Agreements"];
    } else if (this._visibleSection === "templates") {
      this.navPath = [...base, "Templates"];
    } else {
      this.navPath = base;
    }
  }

  async addNewDraft(draft: ExCodeDraft) {
    try {
      await exCodeDatabase.createDraft(draft);
      console.log("Draft rave:", draft);
      // navigate to drafts folder
      this.navigateTo(["Home", LOCAL_DRAFTS_FOLDER, "Templates", draft.title]);
    } catch (error) {
      console.error("Error creating draft:", error);
    }
  }

  async updateAgreementDraft(prevTitle: string, draft: AgreementDraft) {
    try {
      await agreementDB.saveDraft(draft);
      console.log("Agreement draft rave:", prevTitle, draft);
      // navigate to drafts folder
      await this.navigateTo(["Home", LOCAL_DRAFTS_FOLDER]);
      this.navigateTo(["Home", LOCAL_DRAFTS_FOLDER, "Agreements", draft.title]);
    } catch (error) {
      console.error("Error updating agreement draft:", error);
    }
  }

  static override styles = [
    ...ViewBase.styles,
    sharedStyles,
    css`
      :host {
        display: block;
        width: 100%;
      }

      .dev-container {
        background-color: transparent;
        border: none;
        border-radius: 0;
        width: 100%;
        display: flex;
        flex-direction: column;
        height: 100%;
        box-sizing: border-box;
      }

      /* Title row: same as Prototype tab (view-header + view-title in global-css / view-base) */
      .dev-container .view-header {
        flex-shrink: 0;
      }

      .dev-container .view-title {
        color: #d4d4d4;
      }

      .header-actions {
        display: flex;
        gap: var(--sl-spacing-small);
      }

      .header-actions sl-button::part(label) {
        margin: 0;
      }

      .header-actions sl-button {
        --sl-color-neutral-0: #e1e1e1;
        --sl-color-neutral-700: var(--sl-color-success-500, #6366f1);
        /* On this dark panel the light fill is the edge, and the shared default border
           would fall under 3:1 against the panel. */
        --sl-input-border-color: var(--sl-color-neutral-400);
      }

      .header-actions sl-button::part(base) {
        background-color: #d4d4d4 !important;
        color: #1e293b !important;
      }

      .header-actions sl-button::part(base):hover {
        background-color: #d4d4d4 !important;
      }

      .breadcrumbs {
        padding: 0.4rem 10px;
        margin: 0 1rem;
        background-color: var(--sl-color-neutral-900);
        border: 1px solid var(--sl-color-neutral-600);
        border-radius: 8px;
        display: flex;
        align-items: center;
        gap: 10px;
        text-transform: capitalize;
      }

      .breadcrumb {
        cursor: pointer;
        text-transform: capitalize;
      }

      .breadcrumb:hover {
        text-decoration: underline;
      }

      .breadcrumb:last-child {
        text-decoration: none;
        cursor: default;
      }

      .breadcrumb,
      .breadcrumb-separator {
        display: inline-flex;
        align-items: center;
        animation: slide-right 0.4s ease-out forwards;
      }

      .bc-short {
        display: none;
      }

      @media (max-width: 425px) {
        .bc-full {
          display: none;
        }
        .bc-short {
          display: inline;
        }
      }

      @keyframes slide-right {
        from {
          opacity: 0;
          transform: translateX(-10px);
        }
        to {
          opacity: 1;
          transform: translateX(0);
        }
      }

      .two-column {
        display: grid;
        grid-template-columns: minmax(200px, auto) 1fr;
        flex: 1;
        overflow: hidden;
        min-height: 0;
        /* Match prototype-tab area: space below the card before main panel / footer reserve */
        margin: 0.75rem 1rem 1rem;
        border: 1px solid var(--sl-color-neutral-600);
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.05);
      }

      @media (max-width: 768px) {
        .two-column {
          grid-template-columns: 1fr;
          grid-template-rows: auto 1fr;
          overflow-y: auto;
        }
      }

      /* Full-width detail view: bottom gap matches .two-column / prototype */
      .dev-container > .content-area {
        margin: 0.2rem 1rem 0.75rem;
        min-height: 0;
        flex: 1;
      }

      .content-area {
        flex: 1;
        overflow-y: auto;
        padding: 0.5rem 2rem 1rem 1rem;
        scrollbar-width: thin;
        scrollbar-color: var(--sl-color-neutral-500) var(--sl-color-neutral-900);
        -ms-overflow-style: auto;
      }

      .content-area::-webkit-scrollbar {
        display: block;
        width: 10px;
      }

      .content-area::-webkit-scrollbar-track {
        background: var(--sl-color-neutral-900);
        border-radius: 5px;
      }

      .content-area::-webkit-scrollbar-thumb {
        background: var(--sl-color-neutral-500);
        border-radius: 5px;
      }

      .content-area::-webkit-scrollbar-thumb:hover {
        background: var(--sl-color-neutral-400);
      }

      .button-group {
        display: flex;
        gap: var(--sl-spacing-small);
      }

      .button-group sl-button::part(base) {
        background-color: rgb(65 66 69 / 30%);
        border-color: var(--sl-color-neutral-700);
      }

      .button-group sl-button::part(base):hover,
      .button-group sl-button::part(base):active {
        border-color: var(--sl-color-success-500);
      }

      sl-button::part(label) {
        margin: 0.5rem 0;
      }
    `,
    customStyles,
  ];

  override getTitle() {
    return getCopy("build-panel");
  }

  renderBreadcrumbs() {
    const lastIdx = this.navPath.length - 1;
    return html`
      <nav class="breadcrumbs">
        <sl-icon library="material" name="home"></sl-icon>
        ${repeat(
          this.navPath,
          (_segment, idx) => this.navPath.slice(0, idx + 1).join("/"),
          (segment, idx) => {
            const label = getCopy(segment.toLowerCase(), undefined, true) as string;
            const isLast = idx === lastIdx;
            return html`
              <span
                class="breadcrumb"
                @click=${() => this.navigateTo(this.navPath.slice(0, idx + 1))}
              >
                ${isLast
                  ? label
                  : html`<span class="bc-full">${label}</span
                      ><span class="bc-short">${label.charAt(0).toUpperCase()}</span>`}
              </span>
              ${idx < lastIdx
                ? html`
                    <sl-icon
                      class="breadcrumb-separator"
                      library="material"
                      name="arrow_forward_ios"
                    ></sl-icon>
                  `
                : ""}
            `;
          }
        )}
      </nav>
    `;
  }

  private _sourceForFolder(folderKey: string): string {
    switch (folderKey) {
      case "system":
        return "system";
      case "public":
        return "public";
      case "private":
        return "private";
      case "drafts":
        return "drafts";
      default:
        return "network";
    }
  }

  private _labelForFolder(folderKey: string, lanes: LaneResponse[]): string {
    switch (folderKey) {
      case "system":
        return getCopy("system");
      case "public":
        return getCopy("public");
      case "private":
        return getCopy("private");
      case "drafts":
        return getCopy("your-local-drafts");
      default: {
        const lane = lanes.find(l => l.basic_properties.abbreviation === folderKey);
        return lane?.basic_properties.name || folderKey;
      }
    }
  }

  private _laneIdForFolder(folderKey: string): string | null {
    if (["system", "public", "private", "drafts"].includes(folderKey)) return null;
    return folderKey;
  }

  private _handleFolderSelect(e: CustomEvent<string>) {
    const key = e.detail;
    this._selectedFolder = key;
    this._selectedTag = null;
    this._visibleSection = "all";

    const lanes: LaneResponse[] =
      this.lanesResult?.status === "completed" ? (this.lanesResult.value as LaneResponse[]) : [];
    const label = this._labelForFolder(key, lanes);
    this.navPath = ["Home", label];
    this._syncUrlForTopLevelNav(this.navPath);
  }

  private _handleTagSelect(e: CustomEvent<{ folder: string; tag: string | null }>) {
    this._selectedFolder = e.detail.folder;
    this._selectedTag = e.detail.tag;
    this._visibleSection = "all";

    const lanes: LaneResponse[] =
      this.lanesResult?.status === "completed" ? (this.lanesResult.value as LaneResponse[]) : [];
    const label = this._labelForFolder(e.detail.folder, lanes);
    if (e.detail.tag) {
      this.navPath = ["Home", label, e.detail.tag];
    } else {
      this.navPath = ["Home", label];
    }
    this._syncUrlForTopLevelNav(this.navPath);
  }

  private _buildTreeFolders(lanes: LaneResponse[]): FolderTreeFolder[] {
    const unytStore = connectionService.unytStore;
    if (!unytStore) return [];

    const folders: FolderTreeFolder[] = [];

    const extractTags = (
      items: any[][],
      fetchFolder: string
    ): { name: string; count: number }[] => {
      const tagMap = new Map<string, number>();
      for (const versions of items) {
        const latest = versions[versions.length - 1];
        const tags = latest?.tags?.map((t: any) => t[fetchFolder]) || [];
        for (const tag of tags) {
          if (tag && tag !== "" && tag !== "--archived") {
            tagMap.set(tag, (tagMap.get(tag) || 0) + 1);
          }
        }
      }
      return Array.from(tagMap.entries()).map(([name, count]) => ({ name, count }));
    };

    const getCount = (res: AsyncResult<any[][]>): number => {
      return res.status === "completed" ? res.value.length : 0;
    };

    const getItems = (res: AsyncResult<any[][]>): any[][] => {
      return res.status === "completed" ? res.value : [];
    };

    const sysAgr = unytStore.systemAgreements.get();
    const sysTpl = unytStore.systemCodeTemplates.get();
    const sysCount = getCount(sysAgr) + getCount(sysTpl);
    folders.push({
      key: "system",
      label: getCopy("system"),
      count: sysCount,
      tags: extractTags([...getItems(sysAgr), ...getItems(sysTpl)], "System"),
    });

    const pubAgr = unytStore.publicAgreements.get();
    const pubTpl = unytStore.publicCodeTemplates.get();
    const pubCount = getCount(pubAgr) + getCount(pubTpl);
    folders.push({
      key: "public",
      label: getCopy("public"),
      count: pubCount,
      tags: extractTags([...getItems(pubAgr), ...getItems(pubTpl)], "Public"),
    });

    const privAgr = unytStore.privateAgreements.get();
    const privTpl = unytStore.privateCodeTemplates.get();
    const privAgrItems = getItems(privAgr).filter(
      (a: any[]) => !a[a.length - 1]?.tags || a[a.length - 1]?.tags.length === 0
    );
    const privTplItems = getItems(privTpl).filter(
      (t: any[]) => !t[t.length - 1]?.tags || t[t.length - 1]?.tags.length === 0
    );
    const privCount = privAgrItems.length + privTplItems.length;
    folders.push({ key: "private", label: getCopy("private"), count: privCount, tags: [] });

    folders.push({
      key: "drafts",
      label: getCopy("your-local-drafts"),
      count: this._draftCount,
      tags: [],
    });

    for (const lane of lanes) {
      const abbrev = lane.basic_properties.abbreviation;
      const laneAgr = unytStore.laneAgreements.get();
      const laneTpl = unytStore.laneCodeTemplates.get();
      const laneAgrItems = getItems(laneAgr).filter((a: any[]) =>
        a[a.length - 1]?.title?.startsWith(`_lane_${abbrev}`)
      );
      const laneTplItems = getItems(laneTpl).filter((t: any[]) =>
        t[t.length - 1]?.title?.startsWith(`_lane_${abbrev}`)
      );
      folders.push({
        key: abbrev,
        label: lane.basic_properties.name,
        count: laneAgrItems.length + laneTplItems.length,
        tags: extractTags([...laneAgrItems, ...laneTplItems], "Lane"),
      });
    }

    return folders;
  }

  /** Renders action buttons hoisted from the active detail view into the Build Panel header. */
  private _renderDetailHeaderActions() {
    if (!this._detailHeaderActions.length) return html`<div class="header-actions"></div>`;
    return html`
      <div class="header-actions">
        ${this._detailHeaderActions.map(a => {
          const btn = html`
            <sl-button
              variant=${a.variant ?? "primary"}
              ?disabled=${!!a.disabled}
              @click=${(e: Event) => a.onClick(e)}
            >
              ${a.icon
                ? html`<sl-icon
                    slot="prefix"
                    library=${a.iconLibrary ?? "material"}
                    name=${a.icon}
                  ></sl-icon>`
                : ""}
              ${a.label}
            </sl-button>
            ${a.extra ?? ""}
          `;
          return a.tooltip
            ? html`<sl-tooltip content=${a.tooltip} placement="bottom" hoist>${btn}</sl-tooltip>`
            : btn;
        })}
      </div>
    `;
  }

  renderDetailView() {
    const navPathString = this.navPath.join("/").split("/Agreements")[0]!.split("/Templates")[0]!;

    if (navPathString.includes(`Home/${LOCAL_DRAFTS_FOLDER}`) && this.navPath.length === 4) {
      if (this.navPath[2] === "Templates") {
        return html`
          <code-template
            .client=${this.client}
            .draftId=${this.navPath[3]}
            .editMode=${false}
            @update=${(e: CustomEvent<any>) => e.preventDefault()}
            @publish=${async (e: CustomEvent<any>) => e.preventDefault()}
          ></code-template>
        `;
      } else if (this.navPath[2] === "Agreements") {
        return html`
          <agreement-view
            .client=${this.client}
            .draftId=${this.currentAgreementDraft?.id}
            .editMode=${false}
            @update=${(e: CustomEvent<any>) => e.preventDefault()}
            @publish=${async (e: CustomEvent<any>) => e.preventDefault()}
          ></agreement-view>
        `;
      }
    } else if (this.navPath.length === 4) {
      if (this.navPath[2] === "Templates") {
        return html`
          <code-template
            .client=${this.client}
            .publishedId=${this.routeParams?.templateId}
            .publishFolder=${navPathString.includes("/Public")
              ? "public"
              : navPathString.includes("/System")
                ? "system"
                : "network"}
            .editMode=${false}
            .allVersions=${this.currentTemplate}
            @update=${(e: CustomEvent<any>) => e.preventDefault()}
            @reload=${async (e: CustomEvent<any>) => {
              e.preventDefault();
              await this.navigateTo(["Home", LOCAL_DRAFTS_FOLDER]);
              this.navPath = ["Home", e.detail.folder, "Templates", e.detail.draftId];
            }}
            @publish=${async (e: CustomEvent<ExCodeDraft>) => {
              e.preventDefault();
              this.navigateTo(["Home", LOCAL_DRAFTS_FOLDER]);
            }}
            @navigate=${(e: CustomEvent<{ path: string[] }>) => {
              e.preventDefault();
              this.navigateTo(e.detail.path);
            }}
          ></code-template>
        `;
      } else if (this.navPath[2] === "Agreements") {
        return html`
          <agreement-view
            .client=${this.client}
            .publishedId=${this.routeParams?.agreementId}
            .publishFolder=${navPathString.includes("/Public")
              ? "public"
              : navPathString.includes("/System")
                ? "system"
                : "network"}
            .editMode=${false}
            .allVersions=${this.currentAgreement}
            @update=${(e: CustomEvent<any>) => {
              e.preventDefault();
              const draft: AgreementDraft = e.detail.draft;
              const prevTitle = e.detail.prevTitle;
              this.updateAgreementDraft(prevTitle, draft);
            }}
            @reload=${async (e: CustomEvent<any>) => {
              e.preventDefault();
              await this.navigateTo(["Home", LOCAL_DRAFTS_FOLDER]);
              this.navPath = ["Home", e.detail.folder, "Agreements", e.detail.draftId];
            }}
            @publish=${async (e: CustomEvent<any>) => {
              e.preventDefault();
              this.navigateTo(["Home", LOCAL_DRAFTS_FOLDER]);
            }}
            @navigate=${(e: CustomEvent<{ path: string[] }>) => {
              e.preventDefault();
              this.navigateTo(e.detail.path);
            }}
          ></agreement-view>
        `;
      }
    }

    return null;
  }

  override renderHeader() {
    return html``;
  }

  override renderContent() {
    if (this._hasConnected) {
      this.lanesResult = connectionService.unytStore?.lanes.get();
    }
    const lanes: LaneResponse[] =
      this.lanesResult?.status === "completed" ? (this.lanesResult.value as LaneResponse[]) : [];

    // The URL indicates we should be on a specific agreement / template detail page
    // (e.g. /dev/<folder>/templates/<id>). `_routeTask` is what turns those URL params
    // into the populated `navPath` + entity data the detail components render from.
    const wantsDetail = !!(
      this.routeParams &&
      ((this.routeParams.activeTab === "agreements" && this.routeParams.agreementId) ||
        (this.routeParams.activeTab === "templates" && this.routeParams.templateId))
    );

    // `_routeTask` is INITIAL/PENDING until it has actually populated `navPath` to the
    // detail shape. While we're waiting (no client yet, lanes still loading, or task in
    // flight) suppress the folder-home fallback so a refresh on a detail URL doesn't
    // briefly flash the Build Panel home view.
    const routeTaskSettled =
      this._routeTask.status === TaskStatus.COMPLETE || this._routeTask.status === TaskStatus.ERROR;

    if (
      this.lanesResult?.status === "pending" ||
      !this._everHadClient ||
      (wantsDetail && !routeTaskSettled)
    ) {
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

    this._treeFolders = this._buildTreeFolders(lanes);

    const detailView = this.renderDetailView();
    const isDetailView = detailView !== null;

    const source = this._sourceForFolder(this._selectedFolder);
    const laneId = this._laneIdForFolder(this._selectedFolder);
    const folderLabel = this._labelForFolder(this._selectedFolder, lanes);

    return html`
      <div class="dev-container fade-in-content">
        <div class="view-header">
          <div class="view-title-container">
            <h1 class="view-title">${this.getTitle()}</h1>
          </div>
          ${isDetailView
            ? this._renderDetailHeaderActions()
            : html`
                <div class="header-actions">
                  <sl-button
                    @click=${() => {
                      this._openWizard = "template";
                    }}
                  >
                    <sl-icon slot="prefix" library="material" name="code"></sl-icon>
                    ${getCopy("create-new-template")}
                  </sl-button>
                  <sl-button
                    @click=${() => {
                      this._openWizard = "agreement";
                    }}
                  >
                    <sl-icon slot="prefix" library="material" name="edit"></sl-icon>
                    ${getCopy("create-agreement")}
                  </sl-button>
                </div>
              `}
        </div>
        ${this.renderBreadcrumbs()}
        ${isDetailView
          ? html`<div class="content-area">${detailView}</div>`
          : html`
              <div class="two-column">
                <folder-tree
                  .folders=${this._treeFolders}
                  .selectedFolder=${this._selectedFolder}
                  .selectedTag=${this._selectedTag}
                  @folder-select=${this._handleFolderSelect}
                  @tag-select=${this._handleTagSelect}
                ></folder-tree>
                <div class="content-area">
                  <folder-view
                    .client=${this.client}
                    source=${source}
                    .laneId=${laneId}
                    .selectedTag=${this._selectedTag}
                    .folderLabel=${this._selectedTag || folderLabel}
                    .visibleSection=${this._visibleSection}
                    @navigate=${(e: CustomEvent<{ path: string[] }>) => {
                      this.navigateTo(e.detail.path);
                    }}
                    @section-change=${(e: CustomEvent<"all" | "agreements" | "templates">) => {
                      this._visibleSection = e.detail;
                      this._updateBreadcrumbsForSection();
                    }}
                  ></folder-view>
                </div>
              </div>
            `}
        ${this._openWizard === "template"
          ? html`
              <code-template-wizard
                .client=${this.client}
                @save=${(e: CustomEvent<ExCodeDraft>) => {
                  e.preventDefault();
                  this.addNewDraft(e.detail);
                  this._openWizard = "none";
                }}
                @cancel=${() => {
                  this._openWizard = "none";
                }}
              ></code-template-wizard>
            `
          : ""}
        ${this._openWizard === "agreement"
          ? html`
              <agreement-wizard
                .client=${this.client}
                @save=${(e: CustomEvent<any>) => {
                  e.preventDefault();
                  this._openWizard = "none";
                  this.navigateTo([
                    "Home",
                    LOCAL_DRAFTS_FOLDER,
                    "Agreements",
                    e.detail?.draft?.title || "",
                  ]);
                }}
                @cancel=${() => {
                  this._openWizard = "none";
                }}
                @navigate=${(e: CustomEvent<{ path: string[] }>) => this.navigateTo(e.detail.path)}
              ></agreement-wizard>
            `
          : ""}
      </div>
    `;
  }
}
