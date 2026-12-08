import { Task } from "@lit/task";
import { AsyncResult } from "@tnesh-stack/signals";
import { css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import page from "page";
import { getCopy } from "../../copy/copy";
import { connectionService } from "../../services";
import { agreementDB, AgreementDraft } from "../../services/db/agreement-db";
import { exCodeDatabase, type ExCodeDraft } from "../../services/db/code-template-db";
import { customStyles } from "../../styles/custom-css";
import { sharedStyles } from "../../styles/global-css";
import { SmartAgreement } from "../../types/agreement";
import { CodeTemplate, TagFilter } from "../../types/templates";
import { ViewBase } from "../view-base";
import { LOCAL_DRAFTS_FOLDER } from "./local-drafts-folder";
import "./item-card";

@customElement("folder-view")
export class FolderView extends ViewBase {
  @property({ type: Array }) drafts: ExCodeDraft[] = [];
  @property({ type: Array }) templates: ExCodeDraft[] = [];
  @property({ type: Array }) agreementDrafts: AgreementDraft[] = [];
  @property() source: "drafts" | "public" | "system" | "network" | "private" = "drafts";
  @property() laneId: string | null = null;
  @property() selectedTag: string | null = null;
  @property() folderLabel: string = "";
  @property() visibleSection: "all" | "agreements" | "templates" = "all";

  @state() private showAgreements = true;
  @state() private showCodeTemplates = true;
  @state() private fetchFolder: "Public" | "System" | "Lane" = "Public";
  @state() private showArchivedTemplates = false;
  @state() private showArchivedAgreements = false;

  override willUpdate(changedProps: Map<string, unknown>) {
    if (changedProps.has("visibleSection")) {
      if (this.visibleSection === "agreements") {
        this.showAgreements = true;
        this.showCodeTemplates = false;
      } else if (this.visibleSection === "templates") {
        this.showAgreements = false;
        this.showCodeTemplates = true;
      } else {
        this.showAgreements = true;
        this.showCodeTemplates = true;
      }
    }
  }

  private _dispatchSectionChange() {
    let section: "all" | "agreements" | "templates" = "all";
    if (this.showAgreements && !this.showCodeTemplates) section = "agreements";
    else if (!this.showAgreements && this.showCodeTemplates) section = "templates";
    this.dispatchEvent(
      new CustomEvent("section-change", { detail: section, bubbles: true, composed: true })
    );
  }
  @state() private _isConnected = false;
  @state() private agreementsRefresh: boolean = false;
  @state() private templatesRefresh: boolean = false;
  @state() private searchQuery: string = "";

  static override styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        margin: 0;
      }

      .section-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 0.5rem 0;
        cursor: pointer;
        user-select: none;
      }

      .section-header h3 {
        font-size: 16px;
        font-weight: 590;
        margin: 0;
        flex: 1;
      }

      .section-header-left {
        display: flex;
        align-items: center;
        gap: 8px;
      }

      .section-controls {
        display: flex;
        align-items: center;
        gap: 8px;
      }

      .section-count {
        font-size: 0.75rem;
        color: var(--sl-color-neutral-400);
        min-width: 14px;
        text-align: center;
      }

      .seg-toggle {
        display: inline-flex;
        border-radius: 4px;
        overflow: hidden;
        border: 1px solid var(--sl-color-neutral-600);
        user-select: none;
        cursor: pointer;
        box-shadow:
          0 2px 8px rgba(0, 0, 0, 0.16),
          0 1px 3px rgba(0, 0, 0, 0.2);
      }

      .seg-toggle span {
        padding: 5px 14px;
        font-size: 0.8rem;
        line-height: 1.4;
        color: var(--sl-color-neutral-400);
        background: var(--sl-color-neutral-700);
        transition:
          background 0.2s,
          color 0.2s;
      }

      .seg-toggle span.selected {
        background: var(--sl-color-success-600);
        color: #fff;
        font-weight: 600;
      }

      sl-button::part(label) {
        margin: 0.5rem 0;
      }

      .card-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(100px, 1fr));
        gap: 16px;
        padding: 16px 0;
        align-items: start;
      }

      .empty-state {
        text-align: left;
        padding: 0;
        padding-bottom: 1rem;
        color: var(--sl-color-neutral-400);
        font-style: italic;
        font-size: 0.85rem;
      }

      .search-section {
        display: flex;
        align-items: center;
        padding: 0.75rem 0;
        margin-bottom: 0.5rem;
      }

      .search-wrap {
        display: flex;
        position: relative;
        flex: 1;
      }

      .search-wrap .search-input {
        width: 100%;
        padding-right: 2.5rem;
        box-sizing: border-box;
      }

      .search-btn-inline {
        position: absolute;
        right: 4px;
        top: 50%;
        transform: translateY(-50%);
        background: var(--sl-color-success-500, #6366f1);
        border: none;
        border-radius: 6px;
        color: #fff;
        width: 28px;
        height: 28px;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        font-size: 1rem;
      }

      .search-btn-inline:hover {
        filter: brightness(1.2);
      }

      .search-input {
        flex: 1;
        height: 36px;
        padding: 0 0.75rem;
        border: 1px solid var(--sl-color-neutral-600);
        border-radius: 8px;
        font-size: 0.85rem;
        background: rgba(255, 255, 255, 0.05);
        color: var(--sl-color-neutral-0, #fff);
        transition: all 0.2s ease;
        font-family: inherit;
      }

      .search-input:focus {
        outline: none;
        border-color: var(--sl-color-success-500);
        background: rgba(255, 255, 255, 0.08);
      }

      .search-input::placeholder {
        color: var(--sl-color-neutral-400);
      }

      .search-btn {
        display: none;
      }

      .chevron-icon {
        transition: transform 0.2s ease;
        display: flex;
        align-items: center;
      }

      .chevron-icon.collapsed {
        transform: rotate(-90deg);
      }

      .refresh-icon {
        display: flex;
        cursor: pointer;
        align-items: center;
        color: var(--sl-color-neutral-400);
      }

      .refresh-icon.spinning > sl-icon {
        animation: spin 2s linear infinite;
      }

      @keyframes spin {
        0% {
          transform: rotate(0deg);
        }
        100% {
          transform: rotate(360deg);
        }
      }

      sl-skeleton {
        width: 100px;
        height: 100px;
        border-radius: 12px;
      }
    `,
    customStyles,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    this._isConnected = true;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this._isConnected = false;
  }

  private _loadFolderTask = new Task(this, {
    // No connection in here: the listing is read from IndexedDB, and `dev-view` renders this
    // only once a client has arrived.
    args: () => [this.source, this.laneId] as const,
    task: async ([source]) => {
      if (source === "drafts") {
        this.drafts = await exCodeDatabase.getDrafts();
        this.agreementDrafts = await agreementDB.getAllDrafts();
      } else if (["public", "system", "network", "private"].includes(source)) {
        const sourceCapitalized = source.charAt(0).toUpperCase() + source.slice(1);
        const fetchFolder =
          sourceCapitalized === "Network"
            ? "Lane"
            : (sourceCapitalized as "Public" | "System" | "Lane");
        this.fetchFolder = fetchFolder;
      }
    },
    autoRun: true,
  });

  private _matchesSearch(title: string): boolean {
    if (!this.searchQuery.trim()) return true;
    return title.toLowerCase().includes(this.searchQuery.toLowerCase());
  }

  private _getFolderNav(): string {
    if (this.source === "public") return "Public";
    if (this.source === "system") return "System";
    if (this.source === "private") return "Private";
    if (this.source === "drafts") return LOCAL_DRAFTS_FOLDER;
    return this.laneId || this.source;
  }

  renderAgreements(agreements: SmartAgreement[][]) {
    const filteredAgreements =
      this.source === "drafts"
        ? (this.agreementDrafts as AgreementDraft[]).filter(d => this._matchesSearch(d.title))
        : agreements.filter(agreement => {
            const latest = agreement[agreement.length - 1];
            if (!this._matchesSearch(latest?.title || "")) return false;
            const tags = latest?.tags.map((t: any) => t[this.fetchFolder]) || [];
            const isArchived = tags.includes("--archived");

            if (this.showArchivedAgreements) return isArchived;
            if (isArchived) return false;

            if (this.selectedTag) return tags.includes(this.selectedTag);
            return true;
          });

    const count = filteredAgreements.length;
    const folderNav = this._getFolderNav();

    return html`
      <div
        class="section-header"
        @click=${() => {
          this.showAgreements = !this.showAgreements;
          this._dispatchSectionChange();
        }}
      >
        <div class="section-header-left">
          <h3>${getCopy("smart-agreements")}</h3>
          <span class="section-count">${count}</span>
          <div
            class="refresh-icon ${this.agreementsRefresh ? "spinning" : ""}"
            @click=${async (e: Event) => {
              e.stopPropagation();
              this.agreementsRefresh = true;
              try {
                const refreshPromise = (async () => {
                  switch (this.source) {
                    case "public":
                      await connectionService.unytStore?.publicAgreements.refresh();
                      break;
                    case "system":
                      await connectionService.unytStore?.systemAgreements.refresh();
                      break;
                    case "network":
                      await connectionService.unytStore?.lanes.refresh();
                      break;
                    case "private":
                      await connectionService.unytStore?.privateAgreements.refresh();
                      break;
                  }
                })();
                await Promise.all([refreshPromise, new Promise(r => setTimeout(r, 500))]);
              } catch (err) {
                console.error("Failed to refresh agreements:", err);
              } finally {
                this.agreementsRefresh = false;
              }
            }}
          >
            <sl-icon library="material" name="refresh"></sl-icon>
          </div>
        </div>
        <div class="section-controls">
          ${this.source === "drafts"
            ? nothing
            : html`
                <div
                  class="seg-toggle"
                  @click=${(e: Event) => {
                    e.stopPropagation();
                    this.showArchivedAgreements = !this.showArchivedAgreements;
                  }}
                >
                  <span class=${this.showArchivedAgreements ? "" : "selected"}
                    >${getCopy("active")}</span
                  >
                  <span class=${this.showArchivedAgreements ? "selected" : ""}
                    >${getCopy("archived")}</span
                  >
                </div>
              `}
          <span class="chevron-icon ${this.showAgreements ? "" : "collapsed"}">
            <sl-icon library="material" name="arrow_drop_down"></sl-icon>
          </span>
        </div>
      </div>
      ${this.showAgreements
        ? count === 0
          ? html`<div class="empty-state">${getCopy("no-items-currently-available")}</div>`
          : html`
              <div class="card-grid">
                ${this.source === "drafts"
                  ? (filteredAgreements as AgreementDraft[]).map(
                      draft => html`
                        <item-card
                          .title=${draft.title}
                          .hash=${draft.id?.toString() || draft.title}
                          .timestamp=${draft.lastUpdated * 1000}
                          type="agreement"
                          @card-click=${() =>
                            page(`/dev/${LOCAL_DRAFTS_FOLDER}/agreements/${draft.id}`)}
                        ></item-card>
                      `
                    )
                  : (filteredAgreements as SmartAgreement[][]).map(agreement => {
                      const latest = agreement[agreement.length - 1];
                      return html`
                        <item-card
                          .title=${latest?.title || ""}
                          .hash=${latest?.id || ""}
                          type="agreement"
                          @card-click=${() => {
                            if (this.source === "network") {
                              const match = latest?.title.match(/^_lane_([^_]+)/);
                              const laneName = match ? match[1] : "";
                              page(`/dev/${laneName}/agreements/${latest?.id}`);
                            } else {
                              page(`/dev/${folderNav}/agreements/${latest?.id}`);
                            }
                          }}
                        ></item-card>
                      `;
                    })}
              </div>
            `
        : nothing}
    `;
  }

  renderCodeTemplates(templates: CodeTemplate[][]) {
    const filteredTemplates =
      this.source === "drafts"
        ? (this.drafts as ExCodeDraft[]).filter(d => this._matchesSearch(d.title))
        : templates.filter(template => {
            const latest = template[template.length - 1];
            if (!this._matchesSearch(latest?.title || "")) return false;
            const tags = latest?.tags.map((t: any) => t[this.fetchFolder]) || [];
            const isArchived = tags.includes("--archived");

            if (this.showArchivedTemplates) return isArchived;
            if (isArchived) return false;

            if (this.selectedTag) return tags.includes(this.selectedTag);
            return true;
          });

    const count = filteredTemplates.length;
    const folderNav = this._getFolderNav();

    return html`
      <div
        class="section-header"
        @click=${() => {
          this.showCodeTemplates = !this.showCodeTemplates;
          this._dispatchSectionChange();
        }}
      >
        <div class="section-header-left">
          <h3>${getCopy("code-templates")}</h3>
          <span class="section-count">${count}</span>
          <div
            class="refresh-icon ${this.templatesRefresh ? "spinning" : ""}"
            @click=${async (e: Event) => {
              e.stopPropagation();
              this.templatesRefresh = true;
              try {
                const refreshPromise = (async () => {
                  switch (this.source) {
                    case "public":
                      await connectionService.unytStore?.publicCodeTemplates.refresh();
                      break;
                    case "system":
                      await connectionService.unytStore?.systemCodeTemplates.refresh();
                      break;
                    case "network":
                      await connectionService.unytStore?.laneCodeTemplates.refresh();
                      break;
                    case "private":
                      await connectionService.unytStore?.privateCodeTemplates.refresh();
                      break;
                  }
                })();
                await Promise.all([refreshPromise, new Promise(r => setTimeout(r, 500))]);
              } catch (err) {
                console.error("Failed to refresh templates:", err);
              } finally {
                this.templatesRefresh = false;
              }
            }}
          >
            <sl-icon library="material" name="refresh"></sl-icon>
          </div>
        </div>
        <div class="section-controls">
          ${this.source === "drafts"
            ? nothing
            : html`
                <div
                  class="seg-toggle"
                  @click=${(e: Event) => {
                    e.stopPropagation();
                    this.showArchivedTemplates = !this.showArchivedTemplates;
                  }}
                >
                  <span class=${this.showArchivedTemplates ? "" : "selected"}
                    >${getCopy("active")}</span
                  >
                  <span class=${this.showArchivedTemplates ? "selected" : ""}
                    >${getCopy("archived")}</span
                  >
                </div>
              `}
          <span class="chevron-icon ${this.showCodeTemplates ? "" : "collapsed"}">
            <sl-icon library="material" name="arrow_drop_down"></sl-icon>
          </span>
        </div>
      </div>
      ${this.showCodeTemplates
        ? count === 0
          ? html`<div class="empty-state">${getCopy("no-items-currently-available")}</div>`
          : html`
              <div class="card-grid">
                ${this.source === "drafts"
                  ? (filteredTemplates as ExCodeDraft[]).map(
                      draft => html`
                        <item-card
                          .title=${draft.title}
                          .hash=${draft.id?.toString() || draft.title}
                          .timestamp=${draft.lastUpdated! * 1000}
                          type="template"
                          @card-click=${() =>
                            page(`/dev/${LOCAL_DRAFTS_FOLDER}/templates/${draft.id}`)}
                        ></item-card>
                      `
                    )
                  : (filteredTemplates as CodeTemplate[][]).map(template => {
                      const latest = template[template.length - 1];
                      return html`
                        <item-card
                          .title=${latest?.title || ""}
                          .hash=${latest?.id || ""}
                          type="template"
                          @card-click=${() => {
                            if (this.source === "network") {
                              const match = latest?.title.match(/^_lane_([^_]+)/);
                              const laneName = match ? match[1] : "";
                              page(`/dev/${laneName}/templates/${latest?.id}`);
                            } else {
                              page(`/dev/${folderNav}/templates/${latest?.id}`);
                            }
                          }}
                        ></item-card>
                      `;
                    })}
              </div>
            `
        : nothing}
    `;
  }

  override render() {
    const source = this.source.toLowerCase();
    const fetchFolder = source === "network" ? "lane" : source;

    if (!this._isConnected) {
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

    const unytStore = connectionService.unytStore;
    if (!unytStore) return html``;

    let agreementsRes: AsyncResult<SmartAgreement[][]>;
    let templatesRes: AsyncResult<CodeTemplate[][]>;

    // The signal-store exposes its own structurally-identical `SmartAgreement`;
    // cast at this boundary to the canonical `types/agreement` shape the view uses.
    if (fetchFolder === "public") {
      agreementsRes = unytStore.publicAgreements.get() as AsyncResult<SmartAgreement[][]>;
      templatesRes = unytStore.publicCodeTemplates.get();
    } else if (fetchFolder === "system") {
      agreementsRes = unytStore.systemAgreements.get() as AsyncResult<SmartAgreement[][]>;
      templatesRes = unytStore.systemCodeTemplates.get();
    } else if (fetchFolder === "lane") {
      agreementsRes = unytStore.laneAgreements.get() as AsyncResult<SmartAgreement[][]>;
      templatesRes = unytStore.laneCodeTemplates.get();
    } else {
      agreementsRes = unytStore.privateAgreements.get() as AsyncResult<SmartAgreement[][]>;
      templatesRes = unytStore.privateCodeTemplates.get();
    }

    // Assign code templates from store results
    const rawCodeTemplates = templatesRes.status === "completed" ? templatesRes.value : [];
    const codeTemplates = rawCodeTemplates.filter((template: CodeTemplate[]) => {
      if (source === "private") {
        return (
          !template[template.length - 1]?.tags || template[template.length - 1]?.tags.length === 0
        );
      }
      if (this.source === "network") {
        return template[template.length - 1]?.title.startsWith(`_lane_${this.laneId}`);
      }
      return true;
    });

    const rawAgreements = agreementsRes.status === "completed" ? agreementsRes.value : [];
    const agreements = rawAgreements.filter((agreement: SmartAgreement[]) => {
      if (source === "private") {
        return (
          !agreement[agreement.length - 1]?.tags ||
          agreement[agreement.length - 1]?.tags.length === 0
        );
      }
      if (this.source === "network") {
        return agreement[agreement.length - 1]?.title.startsWith(`_lane_${this.laneId}`);
      }
      return true;
    });

    const isLoading =
      this.source !== "drafts" &&
      (agreementsRes.status === "pending" || templatesRes.status === "pending");

    if (isLoading) {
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
      <div class="search-section">
        <div class="search-wrap">
          <input
            type="text"
            class="search-input"
            placeholder=${`Search ${this.folderLabel || ""}...`}
            .value=${this.searchQuery}
            @input=${(e: InputEvent) => {
              this.searchQuery = (e.target as HTMLInputElement).value;
            }}
            @keydown=${(e: KeyboardEvent) => {
              if (e.key === "Enter") this.requestUpdate();
            }}
          />
          <button class="search-btn-inline" @click=${() => this.requestUpdate()}>
            <sl-icon library="material" name="arrow_forward"></sl-icon>
          </button>
        </div>
        <button class="search-btn" @click=${() => this.requestUpdate()}>
          <span class="search-btn-text">${getCopy("search")}</span>
          <sl-icon class="search-btn-icon" library="material" name="arrow_forward"></sl-icon>
        </button>
        </button>
      </div>
      ${this.renderAgreements(agreements)} ${this.renderCodeTemplates(codeTemplates)}
    `;
  }
}
