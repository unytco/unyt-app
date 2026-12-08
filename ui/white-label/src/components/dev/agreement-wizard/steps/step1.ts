import { css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { AgreementDraft } from "../../../../services/db/agreement-db";
import { sharedStyles } from "../../../../styles/global-css";
import { customStyles } from "../../../../styles/custom-css";
import { connectionService } from "../../../../services";
import { AppClient } from "@holochain/client";

// Import Shoelace components
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/color-picker/color-picker.js";
import "@shoelace-style/shoelace/dist/components/divider/divider.js";
import "@shoelace-style/shoelace/dist/components/icon/icon.js";
import "@shoelace-style/shoelace/dist/components/input/input.js";
import "@shoelace-style/shoelace/dist/components/option/option.js";
import "@shoelace-style/shoelace/dist/components/select/select.js";
import "@shoelace-style/shoelace/dist/components/textarea/textarea.js";
import "../../../date-display";
import { LaneResponse } from "../../../../services";
import { CodeTemplate } from "../../../../types/templates";
import { LiveLitElement } from "../../../../services/client/signal-store/store";
import { AsyncResult } from "@tnesh-stack/signals";
import { getCopy } from "../../../../copy/copy";

interface TemplateSection {
  /** Stable key used as a prefix for option values to disambiguate cross-folder collisions. */
  key: string;
  /** Visible header label, e.g. "Private Templates". */
  label: string;
  /** Latest version of every template in this section (already deduped to one row per template). */
  latestVersions: CodeTemplate[];
}

@customElement("agreement-wizard-one")
export class BasicDetails extends LiveLitElement {
  @property({ type: Object }) draft!: AgreementDraft;
  @property({ type: Object }) client!: AppClient;

  @state() private _isConnected: boolean = false;
  @state() private lanesResponse: AsyncResult<LaneResponse[] | unknown> | undefined = undefined;
  @state() private publicCodeTemplatesRes: AsyncResult<CodeTemplate[] | unknown> | undefined =
    undefined;
  @state() private systemCodeTemplatesRes: AsyncResult<CodeTemplate[] | unknown> | undefined =
    undefined;
  @state() private laneCodeTemplatesRes: AsyncResult<CodeTemplate[] | unknown> | undefined =
    undefined;
  @state() private privateCodeTemplatesRes: AsyncResult<CodeTemplate[] | unknown> | undefined =
    undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    this._isConnected = true;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this._isConnected = false;
  }

  private async _selectTemplate(template: CodeTemplate): Promise<void> {
    console.log("Selected template:", template);
    const updatedDraft = {
      ...this.draft,
      roles:
        template.agreement_definition_input?.properties?.["expected_roles"]?.items?.map(
          (role: any) => ({
            ct_role_id: role.const.id,
            display_name: role.const.display_name || role.const.id.replace(/_/g, " "),
            description: role.const.description || "",
          })
        ) || [],
      codeTemplate: template,
    };

    this.dispatchEvent(
      new CustomEvent("save-draft", {
        detail: updatedDraft,
      })
    );
  }

  override async updated(changedProps: Map<string, any>) {
    if (
      changedProps.has("client") ||
      changedProps.has("source") ||
      changedProps.has("agreementId")
    ) {
    }
  }

  /**
   * Reduce the latest version of each template in a section to a single row.
   * The store returns each template as its full version array (`CodeTemplate[]`), so we
   * pluck the last entry — matching what `_selectTemplate` expects to receive.
   */
  private _latestVersions(versionLists: CodeTemplate[][]): CodeTemplate[] {
    return versionLists
      .map(v => (Array.isArray(v) ? v[v.length - 1] : (v as CodeTemplate)))
      .filter((t): t is CodeTemplate => !!t);
  }

  private _buildSections(
    publicTemplates: CodeTemplate[],
    privateTemplates: CodeTemplate[],
    systemTemplates: CodeTemplate[],
    laneTemplates: CodeTemplate[],
    lanes: LaneResponse[]
  ): TemplateSection[] {
    const sections: TemplateSection[] = [
      {
        key: "public",
        label: `${getCopy("public")} ${getCopy("templates")}`,
        latestVersions: this._latestVersions(publicTemplates as unknown as CodeTemplate[][]),
      },
      {
        key: "private",
        label: `${getCopy("private")} ${getCopy("templates")}`,
        latestVersions: this._latestVersions(privateTemplates as unknown as CodeTemplate[][]),
      },
      {
        key: "system",
        label: `${getCopy("system")} ${getCopy("templates")}`,
        latestVersions: this._latestVersions(systemTemplates as unknown as CodeTemplate[][]),
      },
    ];

    for (const lane of lanes) {
      const abbr = lane.basic_properties.abbreviation;
      const matching = (laneTemplates as unknown as CodeTemplate[][]).filter(versions => {
        const latest = Array.isArray(versions) ? versions[versions.length - 1] : versions;
        return latest?.title?.startsWith(`_lane_${abbr}_`);
      });
      sections.push({
        key: `lane:${abbr}`,
        label: `${lane.basic_properties.name} ${getCopy("templates")}`,
        latestVersions: this._latestVersions(matching),
      });
    }

    return sections;
  }

  /** Display title with the `_lane_<abbr>_` namespacing prefix stripped for lane templates. */
  private _displayTitle(latest: CodeTemplate): string {
    const title = latest.title || "";
    return title.replace(/^_lane_[^_]+_/, "");
  }

  private _onSelectChange(e: CustomEvent, byValue: Map<string, CodeTemplate>) {
    const value = (e.target as HTMLInputElement | null)?.value;
    if (typeof value !== "string" || !value) return;
    const template = byValue.get(value);
    if (template) this._selectTemplate(template);
  }

  /**
   * Resolve the currently saved `draft.codeTemplate` to the composite "<sectionKey>::<id>"
   * value used by the dropdown options. This keeps the picked template highlighted in the
   * `<sl-select>` after the parent re-renders the step (now that we no longer auto-advance
   * to step 2 immediately on selection).
   */
  private _selectedValue(byValue: Map<string, CodeTemplate>): string {
    const id = (this.draft as { codeTemplate?: { id?: string } } | undefined)?.codeTemplate?.id;
    if (!id) return "";
    for (const [value, template] of byValue) {
      if (template.id === id) return value;
    }
    return "";
  }

  override render() {
    if (this._isConnected) {
      this.lanesResponse = connectionService.unytStore?.lanes.get();
      this.publicCodeTemplatesRes = connectionService.unytStore?.publicCodeTemplates.get();
      this.systemCodeTemplatesRes = connectionService.unytStore?.systemCodeTemplates.get();
      this.laneCodeTemplatesRes = connectionService.unytStore?.laneCodeTemplates.get();
      this.privateCodeTemplatesRes = connectionService.unytStore?.privateCodeTemplates.get();
    }

    const lanes =
      this.lanesResponse?.status === "completed"
        ? (this.lanesResponse.value as LaneResponse[])
        : [];
    const publicTemplates =
      this.publicCodeTemplatesRes?.status === "completed"
        ? (this.publicCodeTemplatesRes.value as CodeTemplate[])
        : [];
    const privateTemplates =
      this.privateCodeTemplatesRes?.status === "completed"
        ? (this.privateCodeTemplatesRes.value as CodeTemplate[])
        : [];
    const systemTemplates =
      this.systemCodeTemplatesRes?.status === "completed"
        ? (this.systemCodeTemplatesRes.value as CodeTemplate[])
        : [];
    const laneTemplates =
      this.laneCodeTemplatesRes?.status === "completed"
        ? (this.laneCodeTemplatesRes.value as CodeTemplate[])
        : [];

    const sections = this._buildSections(
      publicTemplates,
      privateTemplates,
      systemTemplates,
      laneTemplates,
      lanes
    );

    // Map composite "<sectionKey>::<templateId>" → template, used to resolve the selected
    // option back to a CodeTemplate. The section prefix keeps values unique even if the
    // same template id surfaces in more than one source.
    const byValue = new Map<string, CodeTemplate>();
    for (const section of sections) {
      for (const t of section.latestVersions) {
        byValue.set(`${section.key}::${t.id}`, t);
      }
    }

    const totalTemplates = sections.reduce((sum, s) => sum + s.latestVersions.length, 0);

    return html`
      <div class="basic-details">
        <label class="select-label" for="template-select">
          ${getCopy("select-code-template")}
        </label>
        <sl-select
          id="template-select"
          class="template-select"
          placeholder=${getCopy("select-code-template")}
          .value=${this._selectedValue(byValue)}
          hoist
          @sl-change=${(e: CustomEvent) => this._onSelectChange(e, byValue)}
        >
          ${totalTemplates === 0
            ? html`<sl-option value="" disabled>—</sl-option>`
            : sections.map(
                (section, idx) => html`
                  ${idx > 0 ? html`<sl-divider></sl-divider>` : ""}
                  <small class="section-header">${section.label}</small>
                  ${section.latestVersions.length > 0
                    ? section.latestVersions.map(
                        latest => html`
                          <sl-option value="${section.key}::${latest.id}">
                            <span class="option-title">${this._displayTitle(latest)}</span>
                            <span class="option-date" slot="suffix">
                              <date-display
                                .timestamp=${(latest as CodeTemplate & { published_at?: number })
                                  .published_at}
                              ></date-display>
                            </span>
                          </sl-option>
                        `
                      )
                    : html`
                        <sl-option value="" disabled class="empty-option">
                          ${getCopy("none")}
                        </sl-option>
                      `}
                `
              )}
        </sl-select>
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    css`
      .basic-details {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .select-label {
        display: block;
        font-size: 14px;
        color: var(--sl-color-neutral-0);
        font-weight: 600;
      }

      /* Light trigger that matches the sibling sl-input fields so the picked
         template name reads clearly (dark text on near-white --unyt-input-bg). */
      .template-select::part(combobox) {
        background-color: var(--unyt-input-bg);
        border-color: var(--sl-color-neutral-300);
        color: var(--sl-color-neutral-700);
      }

      .template-select::part(display-input) {
        color: var(--sl-color-neutral-700);
      }

      .template-select::part(display-input)::placeholder {
        color: var(--sl-color-neutral-500);
      }

      .template-select::part(expand-icon) {
        color: var(--sl-color-neutral-700);
      }

      .template-select::part(listbox) {
        background-color: var(--unyt-input-bg);
        border-color: var(--sl-color-neutral-300);
      }

      .template-select small.section-header {
        display: block;
        padding: 8px 12px 4px;
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--sl-color-neutral-600);
      }

      sl-option::part(base) {
        color: var(--sl-color-neutral-700);
        background-color: var(--unyt-input-bg);
      }

      sl-option:hover::part(base),
      sl-option[data-highlighted]::part(base) {
        background-color: var(--sl-color-neutral-200);
      }

      sl-option[aria-selected="true"]::part(base) {
        background-color: var(--sl-color-primary-600);
        color: var(--sl-color-neutral-0);
      }

      sl-option .option-title {
        display: inline-block;
      }

      sl-option .option-date {
        font-size: 12px;
        color: var(--sl-color-neutral-500);
        margin-left: 8px;
      }

      sl-option.empty-option::part(base) {
        font-style: italic;
        color: var(--sl-color-neutral-500);
      }
    `,
    customStyles,
  ];
}
