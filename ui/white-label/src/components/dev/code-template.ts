import { AppClient } from "@holochain/client";
import { Task } from "@lit/task";
import * as msgpack from "@msgpack/msgpack";
import { css, html, LitElement, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { createCodeMirror, type CodeMirrorHandle } from "../../lib/codemirror/lib";
import {
  calculateDiff,
  diffResultToText,
  type DiffResult,
} from "../../lib/codemirror/calculate-diff";
import page from "page";
import { getCopy } from "../../copy/copy";
import { connectionService, laneService } from "../../services";
import {
  codeTemplateService,
  type CodeTemplateInput,
} from "../../services/components/code-template-service";
import { exCodeDatabase, type ExCodeDraft } from "../../services/db/code-template-db";
import { customStyles } from "../../styles/custom-css";
import { sharedStyles } from "../../styles/global-css";
import { LaneResponse } from "../../types/lane";
import { CodeTemplate as CodeTemplateType, TagFilter } from "../../types/templates";
import { CopyController } from "../../utils/copy-controller";
import { extractErrorMessage } from "../../utils/formatters";
import "@shoelace-style/shoelace/dist/components/tooltip/tooltip.js";
import { LOCAL_DRAFTS_FOLDER } from "./local-drafts-folder";
import { buildPanelStyles } from "./build-ui/build-panel-styles";
import "./build-ui/index";
import {
  BUILD_PANEL_ACTIONS_EVENT,
  type BuildPanelActionsDetail,
  type BuildPanelHeaderAction,
} from "./build-ui/header-actions";

type VersionDiffSection =
  | "agreementDefinition"
  | "inputSignature"
  | "executionCode"
  | "outputSignature";

const TOAST_CONTROL = "toast";
const TEMPLATE_ID_CONTROL = "template-id";

const CM_SLOTS: {
  id: "editor0" | "editor1" | "editor2" | "editor3";
  language: "json" | "rhai";
  section: VersionDiffSection;
}[] = [
  { id: "editor0", language: "json", section: "agreementDefinition" },
  { id: "editor1", language: "json", section: "inputSignature" },
  { id: "editor2", language: "rhai", section: "executionCode" },
  { id: "editor3", language: "json", section: "outputSignature" },
];

@customElement("code-template")
export class CodeTemplate extends LitElement {
  /** Bound by the parent and read nowhere here: the binding is what updates this element when
   *  a connection arrives, which is when the load task re-samples its args. */
  @property({ type: Object }) client!: AppClient;
  @property({ type: String }) activeTab = "overview";
  @property({ type: Array }) navPath: string[] = ["Home"];
  @property({ type: Boolean }) editMode = true;
  @property({ type: Object }) draft?: ExCodeDraft | undefined;
  @property({ type: Object }) draftId?: string;
  @property({ type: Object }) publishedItem?: CodeTemplateType | undefined;
  @property({ type: Object }) publishedId?: string;
  @state() private loadingCodeEditors = false;
  @property({ type: Array }) allVersions: CodeTemplateType[] = [];
  /** Filled by assignCodeMirrorValues when the parent has not passed allVersions yet (empty []). */
  @state() private allVersionsLocal: CodeTemplateType[] = [];
  @state() private versionIndex: number = 0;
  @state() private lanes: LaneResponse[] = [];
  @state() private toastMessage: [string, string] | null = null;
  private _copy = new CopyController(this);
  @state() private showPublishToast: boolean = false;
  @state() private publishToastMessage: [string, string] | null = null;
  @state() private publishDialogOpen = false;
  @state() private publishFolder: string = "Public";
  @state() private tags: TagFilter[] = [];
  @state() myPubKey: string = "";
  @state() navGuide = {
    public: "Public",
    Public: "Public",
    system: "System",
    System: "System",
    private: "Private",
    Private: "Private",
    Lane: "Lane",
  };

  get isAuthor(): boolean {
    return this.publishedItem?.author === this.myPubKey;
  }

  private get effectiveAllVersions(): CodeTemplateType[] {
    if (this.allVersions?.length) return this.allVersions;
    return this.allVersionsLocal;
  }

  /** True when the template is published and we can show the name-card + version rail. */
  private get hasPublishedContext(): boolean {
    return !!(this.publishedId || this.publishedItem?.id);
  }

  /** Stable fingerprint for @lit/task args — do not use raw array references (new [] each render re-triggers the task). */
  private allVersionsKey(versions: CodeTemplateType[] | undefined): string {
    if (!versions?.length) return "";
    return versions.map(t => t.id).join("\u200d");
  }

  @state() private lineCounts = { e0: 0, e1: 0, e2: 0, e3: 0 };

  @state() private comparisonIndex: number | null = null;
  @state() private diffStats: { additions: number; deletions: number } | null = null;

  private cmBySlot: Partial<
    Record<"editor0" | "editor1" | "editor2" | "editor3", CodeMirrorHandle>
  > = {};
  private diffResultCache = new Map<string, DiffResult>();

  navigateTo(path: string[]) {
    this.navPath = path;
  }

  private countLines(text: string): number {
    if (!text?.trim()) return 0;
    return text.trim().split("\n").length;
  }

  private getCmValue(id: "editor0" | "editor1" | "editor2" | "editor3"): string {
    return this.cmBySlot[id]?.getValue() ?? "";
  }

  private destroyAllCodeMirrors() {
    for (const k of Object.keys(this.cmBySlot) as (keyof typeof this.cmBySlot)[]) {
      this.cmBySlot[k]?.destroy();
      delete this.cmBySlot[k];
    }
  }

  /**
   * Zome / JSON round-trips often yield `number[]` instead of `Uint8Array`; msgpack.decode needs bytes.
   */
  private toUint8Execution(raw: CodeTemplateType["execution_code"] | undefined): Uint8Array {
    // `raw` is typed Uint8Array but at runtime the network record may hand back
    // ArrayBuffer / number[]; widen to `unknown` so the defensive instanceof checks
    // are legal without the static type narrowing them to `never`.
    const r: unknown = raw;
    if (r == null) return new Uint8Array(0);
    if (r instanceof Uint8Array) return r;
    if (r instanceof ArrayBuffer) return new Uint8Array(r);
    if (Array.isArray(r)) return new Uint8Array(r as number[]);
    return new Uint8Array(0);
  }

  private getSlotStringForTemplate(section: VersionDiffSection, t: CodeTemplateType): string {
    switch (section) {
      case "agreementDefinition":
        return JSON.stringify(t.agreement_definition_input, null, 2) || "";
      case "inputSignature":
        return JSON.stringify(t.runtime_input_signature, null, 2) || "";
      case "executionCode": {
        const u8 = this.toUint8Execution(t.execution_code);
        if (u8.byteLength === 0) return "";
        try {
          const decoded = msgpack.decode(u8);
          if (typeof decoded === "string") return decoded;
          // Some published items round-trip as msgpack BIN wrapping the UTF-8 bytes
          // (e.g. when a draft's Uint8Array was sent to the service unchanged); decode
          // the inner bytes as UTF-8 instead of stringifying the byte array.
          if (decoded instanceof Uint8Array) return new TextDecoder().decode(decoded);
          if (Array.isArray(decoded) && decoded.every((n: unknown) => typeof n === "number")) {
            return new TextDecoder().decode(new Uint8Array(decoded as number[]));
          }
          return String(decoded ?? "");
        } catch {
          return new TextDecoder().decode(u8);
        }
      }
      case "outputSignature":
        return JSON.stringify(t.output_signature, null, 2) || "";
    }
  }

  /** Convert a local-draft `execution_code` value (stored as UTF-8 bytes by `makeCodeDraft`)
   *  into the `string` shape expected by `CodeTemplateService` zome calls. Without this, the
   *  service msgpack-encodes a `Uint8Array` as BIN and round-trips back as raw bytes, which
   *  display as a comma-separated list of numbers instead of the original Rhai source. */
  private execCodeToString(ec: ExCodeDraft["execution_code"] | undefined): string {
    if (ec == null) return "";
    if (typeof ec === "string") return ec;
    if (ec instanceof Uint8Array) return new TextDecoder().decode(ec);
    if (ec instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(ec));
    return new TextDecoder().decode(new Uint8Array(ec as ArrayLike<number>));
  }

  private getDraftSlotString(section: VersionDiffSection, draft: ExCodeDraft): string {
    switch (section) {
      case "agreementDefinition":
        return draft.agreement_definition_input || "";
      case "inputSignature":
        return draft.runtime_input_signature || "";
      case "executionCode":
        return this.execCodeToString(draft.execution_code);
      case "outputSignature":
        return draft.output_signature || "";
    }
  }

  private diffCacheKey(a: number, b: number, section: VersionDiffSection): string {
    return `${a}-${b}-${section}`;
  }

  private getOrCreateDiff(
    section: VersionDiffSection,
    selected: CodeTemplateType,
    compared: CodeTemplateType
  ): DiffResult {
    const key = this.diffCacheKey(this.versionIndex, this.comparisonIndex!, section);
    let d = this.diffResultCache.get(key);
    if (!d) {
      const oldT = this.getSlotStringForTemplate(section, compared);
      const newT = this.getSlotStringForTemplate(section, selected);
      d = calculateDiff(oldT, newT);
      this.diffResultCache.set(key, d);
    }
    return d;
  }

  private async updateDiffStatsForCompare() {
    if (this.comparisonIndex == null) {
      this.diffStats = null;
      return;
    }
    const v = this.effectiveAllVersions;
    const selected = v[this.versionIndex];
    const compared = v[this.comparisonIndex];
    if (!selected || !compared) {
      this.diffStats = null;
      return;
    }
    let add = 0;
    let del = 0;
    for (const s of [
      "agreementDefinition",
      "inputSignature",
      "executionCode",
      "outputSignature",
    ] as const) {
      const d = this.getOrCreateDiff(s, selected, compared);
      add += d.additions;
      del += d.deletions;
    }
    this.diffStats = { additions: add, deletions: del };
  }

  private async buildEditorSlot(
    id: "editor0" | "editor1" | "editor2" | "editor3",
    language: "json" | "rhai",
    section: VersionDiffSection
  ) {
    const host = this.shadowRoot?.getElementById(id) as HTMLDivElement | null;
    if (!host) return;
    host.innerHTML = "";
    const readOnly = !this.editMode;
    if (this.draftId && this.draft) {
      const v = this.getDraftSlotString(section, this.draft);
      this.cmBySlot[id] = createCodeMirror(host, {
        value: v || " ",
        readOnly,
        language,
        lineWrapping: true,
      });
      return;
    }
    if (this.publishedId && this.publishedItem) {
      if (!this.editMode && this.comparisonIndex !== null && this.effectiveAllVersions.length > 0) {
        const selected = this.effectiveAllVersions[this.versionIndex];
        const compared = this.effectiveAllVersions[this.comparisonIndex!];
        if (selected && compared) {
          const d = this.getOrCreateDiff(section, selected, compared);
          if (d.lines.length > 0) {
            this.cmBySlot[id] = createCodeMirror(host, {
              value: diffResultToText(d),
              readOnly: true,
              language,
              enableDiffHighlight: true,
              lineWrapping: true,
            });
            return;
          }
        }
      }
      const text = this.getSlotStringForTemplate(section, this.publishedItem);
      this.cmBySlot[id] = createCodeMirror(host, {
        value: text || " ",
        readOnly,
        language,
        lineWrapping: true,
      });
      return;
    }
    this.cmBySlot[id] = createCodeMirror(host, {
      value: " ",
      readOnly: false,
      language,
      lineWrapping: true,
    });
  }

  private async refreshCodeMirrorEditors() {
    if (this.loadingCodeEditors) {
      return;
    }
    this.destroyAllCodeMirrors();
    await this.updateComplete;
    for (const { id, language, section } of CM_SLOTS) {
      await this.buildEditorSlot(id, language, section);
    }
    await this.refreshLineCounts();
  }

  private async refreshLineCounts() {
    this.lineCounts = {
      e0: this.countLines(this.getCmValue("editor0")),
      e1: this.countLines(this.getCmValue("editor1")),
      e2: this.countLines(this.getCmValue("editor2")),
      e3: this.countLines(this.getCmValue("editor3")),
    };
  }

  /** Display title for the header card (no separate folder row). */
  private templateHeadingText(): string {
    return this.draft?.title || this.publishedItem?.title || getCopy("new-template");
  }

  /** Shown under the name when the record or draft has a description. */
  private templateDescriptionText(): string {
    const fromPublished = (
      this.publishedItem as (CodeTemplateType & { description?: string }) | undefined
    )?.description;
    return (fromPublished || this.draft?.description || "").trim();
  }

  /** The ID of the version on screen, as the properties panel shows it. Not `publishedId`,
   *  which stays the version the Build panel opened when the rail puts another on screen. */
  private get copyableTemplateId(): string {
    return this.editMode ? "" : (this.publishedItem?.id ?? "");
  }

  private copyPublishedTemplateId() {
    void this._copy.copy(this.copyableTemplateId, {
      key: TEMPLATE_ID_CONTROL,
      context: "template id",
    });
  }

  private async createDraftFromPublished() {
    try {
      const agentSuffix = this.myPubKey.slice(-5);
      const originalTitle = this.publishedItem?.title || "";
      const prefixedTitle = `[${agentSuffix}] ${originalTitle}`;

      const draftPayload = {
        title: prefixedTitle,
        description:
          (this.publishedItem as CodeTemplateType & { description?: string })?.description ?? "",
        agreement_definition_input: JSON.stringify(
          this.publishedItem?.agreement_definition_input,
          null,
          2
        ),
        runtime_input_signature: JSON.stringify(
          this.publishedItem?.runtime_input_signature,
          null,
          2
        ),
        one_time_run: this.publishedItem?.one_time_run || false,
        aggregate_execution: this.publishedItem?.aggregate_execution || false,
        execution_code: msgpack.decode(
          this.publishedItem?.execution_code ?? new Uint8Array()
        ) as ExCodeDraft["execution_code"],
        output_signature: JSON.stringify(this.publishedItem?.output_signature, null, 2),
        tags: this.publishedItem?.tags || [],
      };
      const newDraftId = await exCodeDatabase.createDraft(draftPayload);
      page(`/dev/${LOCAL_DRAFTS_FOLDER}/templates/${newDraftId}`);
    } catch (error) {
      const extracted = extractErrorMessage(error);
      this.toastMessage = extracted ? extracted : [getCopy("error-creating-draft"), String(error)];
      console.error("Error creating draft:", error);
    }
  }

  makeCodeDraft() {
    //@ts-ignore
    const title = this.renderRoot.querySelector("#title-input")?.value;
    console.log("Title:", title);
    if (!title) {
      this.toastMessage = [getCopy("title-required"), "Title is required."];
      return false;
    }
    //@ts-ignore
    const runOnce = (this.renderRoot.querySelector("#run-once-toggle") as any)?.checked;
    //@ts-ignore
    const aggregate = (this.renderRoot.querySelector("#aggregate-toggle") as any)?.checked;
    const editor0Val = this.getCmValue("editor0")?.trim();
    if (!editor0Val) {
      this.toastMessage = [getCopy("input-rules-required"), "Input rules is required."];
      return false;
    }
    const editor1Val = this.getCmValue("editor1")?.trim();
    if (!editor1Val) {
      this.toastMessage = [getCopy("input-signature-required"), "Input Signature is required."];
      return false;
    }
    const editor2Val = this.getCmValue("editor2")?.trim();
    if (!editor2Val) {
      this.toastMessage = [getCopy("execution-code-required"), "Execution Code is required."];
      return false;
    }
    const editor3Val = this.getCmValue("editor3")?.trim();
    if (!editor3Val) {
      this.toastMessage = [getCopy("output-signature-required"), "Output Signature is required."];
      return false;
    }
    const descEl = this.renderRoot.querySelector(
      "#template-description"
    ) as HTMLTextAreaElement | null;
    const descriptionRaw = (descEl?.value ?? this.draft?.description ?? "").trim();
    const exCodeDraft: ExCodeDraft = {
      title: title,
      agreement_definition_input: editor0Val || "",
      one_time_run: runOnce || this.draft?.one_time_run || false,
      aggregate_execution: aggregate || this.draft?.aggregate_execution || false,
      runtime_input_signature: editor1Val || "",
      execution_code: new TextEncoder().encode(editor2Val || ""),
      output_signature: editor3Val || "",
      tags: this.tags || this.draft?.tags || [],
    };
    if (descriptionRaw) {
      exCodeDraft.description = descriptionRaw;
    }
    return exCodeDraft;
  }

  async updateDraft() {
    try {
      const exCodeDraft = this.makeCodeDraft();
      if (!exCodeDraft) {
        console.error("Draft creation failed, cannot update.");
        this.toastMessage = [
          getCopy("draft-creation-failed"),
          "Draft creation failed, cannot update.",
        ];
        return;
      }
      console.log("ExCodeDraft:", exCodeDraft, this.draft?.id);
      const newDraftId = await exCodeDatabase.updateDraft(String(this.draft?.id), exCodeDraft);
      console.log("Draft updated with ID:", newDraftId);
      // Refresh the view in place: exit edit mode and reload draft from DB so
      // the user gets immediate visual feedback (page() to the same hashbang URL
      // is a no-op and produced no UI update).
      this.draft = await exCodeDatabase.getDraftById(String(newDraftId));
      this.editMode = false;
      await this.assignCodeMirrorValues(false);
    } catch (error) {
      console.error("Error updating draft:", error);
      this.toastMessage = [
        getCopy("error-updating-draft") + " " + (error as Error).message,
        (error as Error).message,
      ];
    }
  }

  async updateCodeTemplate() {
    console.log("Updating published template...");
    // const codeTemplateService = new CodeTemplateService(this.client);
    const exCodeDraft = this.makeCodeDraft();
    if (!exCodeDraft) return;
    const folder =
      (this.navGuide as Record<string, string>)[this.publishFolder] || this.publishFolder;
    console.log("ExCodeDraft:", exCodeDraft);
    exCodeDraft!.title = exCodeDraft?.title
      .trim()
      .replace(/^(__system_|_network_|_lane_[^_]+_)/, "");
    if (folder === "System") {
      exCodeDraft!.title = `__system_${exCodeDraft?.title}`;
    } else if (folder === "Private") {
      // exCodeDraft!.title = `_private_${exCodeDraft?.title}`;
    } else if (folder === "Lane") {
      exCodeDraft!.title = `_lane_${exCodeDraft?.title}`;
    } else if (folder === "Public") {
      // do nothing, keep it public
    } else {
      exCodeDraft!.title = `_${folder}_${exCodeDraft?.title}`;
      console.log("Updated title for custom folder:", exCodeDraft!.title);
    }
    console.log("Updated template data:", exCodeDraft);
    try {
      const res = await codeTemplateService?.updateCodeTemplate(this.publishedItem?.id!, {
        title: exCodeDraft?.title,
        version:
          (this.publishedItem as CodeTemplateType & { version?: string })?.version || "0.0.0",
        tags: this.tags || [],
        one_time_run: exCodeDraft?.one_time_run || false,
        aggregate_execution: exCodeDraft?.aggregate_execution || false,
        agreement_definition_input: exCodeDraft?.agreement_definition_input,
        runtime_input_signature: exCodeDraft?.runtime_input_signature,
        execution_code: this.execCodeToString(exCodeDraft?.execution_code),
        output_signature: exCodeDraft?.output_signature,
      });
      console.log(this.publishFolder, this.publishFolder.replace(/^(lane_)/, ""));
      console.log(
        "Draft updated successfully:",
        (this.navGuide as Record<string, string>)[this.publishFolder] ||
          this.publishFolder.replace(/^(lane_)/, ""),
        res
      );

      // Refresh relevant code template signals
      const folder =
        (this.navGuide as Record<string, string>)[this.publishFolder] || this.publishFolder;
      if (folder === "Public") connectionService.unytStore?.publicCodeTemplates.refresh();
      else if (folder === "System") connectionService.unytStore?.systemCodeTemplates.refresh();
      else if (folder === "Private") connectionService.unytStore?.privateCodeTemplates.refresh();
      else connectionService.unytStore?.laneCodeTemplates.refresh();

      const navUrl = `/dev/${
        (this.navGuide as Record<string, string>)[this.publishFolder]
      }/templates/${res}`;
      page(navUrl);
      // this.dispatchEvent(
      //   new CustomEvent("reload", {
      //     bubbles: true,
      //     composed: true,
      //     detail: {
      //       folder: this.navGuide[this.publishFolder] || this.publishFolder.replace(/^(lane_)/, ""),
      //       draftId: exCodeDraft?.title,
      //     },
      //   }),
      // );
      return false;
    } catch (e: any) {
      console.error("Error updating code template:", e);
      this.publishToastMessage = extractErrorMessage(e) || null;
      this.showPublishToast = true;
      return;
    }
  }

  async createCodeTemplate() {
    console.log("Publishing draft:", this.tags, this.draft, this.client);
    // const codeTemplateService = new CodeTemplateService(this.client);
    // change name based on folder
    this.draft!.title = this.draft!.title.trim().replace(/^(__system_|_network_|_lane_[^_])/, "");
    if (this.draft!.title.startsWith("__system_")) {
      this.draft!.title = this.draft!.title.replace("__system_", "");
    } else if (this.publishFolder === "Private") {
      // this.draft!.title = `_private_${this.draft!?.title}`;
    } else if (this.publishFolder === "Lane") {
      this.draft!.title = `_lane_${this.draft!.title}`;
    } else if (this.publishFolder === "Public") {
      // do nothing, keep it public
    } else {
      this.draft!.title = `_${this.publishFolder}_${this.draft!.title}`;
      console.log("Updated title for custom folder:", this.draft!.title);
    }
    this.draft!.tags = this.tags || [];
    console.log("TAGS:", this.draft!.tags, this.tags);
    try {
      const res = await codeTemplateService?.createCodeTemplate({
        ...(this.draft as any),
        execution_code: this.execCodeToString(this.draft?.execution_code),
      });
      console.log(
        "Template published successfully:",
        (this.navGuide as Record<string, string>)[this.publishFolder] ||
          this.publishFolder.replace(/^(lane_)/, ""),
        res
      );
      // Refresh relevant code template signals
      const folder =
        (this.navGuide as Record<string, string>)[this.publishFolder] || this.publishFolder;
      if (folder === "Public") connectionService.unytStore?.publicCodeTemplates.refresh();
      else if (folder === "System") connectionService.unytStore?.systemCodeTemplates.refresh();
      else if (folder === "Private") connectionService.unytStore?.privateCodeTemplates.refresh();
      else connectionService.unytStore?.laneCodeTemplates.refresh();

      // The local IndexedDB draft is now redundant: the template has been
      // moved to a network folder. Remove it so the Local Drafts liveQuery
      // count decrements and the draft no longer shows up in the
      // "Your Local Drafts" folder list. Mirrors the agreement publish flow
      // in agreement-view.ts which already cleans up its draft.
      if (this.draft?.id != null) {
        try {
          await exCodeDatabase.deleteDraft(String(this.draft.id));
        } catch (delErr) {
          console.error("Failed to delete local code-template draft after publish:", delErr);
        }
      }

      const navUrl = `/dev/${(this.navGuide as Record<string, string>)[this.publishFolder] || this.publishFolder.replace(/^(lane_)/, "")}/templates/${res}`;
      page(navUrl);
      return res;
    } catch (e: any) {
      console.error("Error creating code template:", e);
      this.publishToastMessage = extractErrorMessage(e) || null;
      this.showPublishToast = true;
    }
  }

  async archiveCodeTemplate(reverse: boolean = false) {
    // add --archived tag to the code template
    if (!this.publishedItem) {
      this.toastMessage = ["No published item to archive.", "No published item to archive."];
      return;
    }
    let tags = this.publishedItem.tags || [];
    if (reverse) {
      tags = tags.filter(tag => !Object.values(tag).includes("--archived"));
      console.log("Removing --archived tag from template:", tags);
    } else {
      tags = [
        ...(this.publishedItem.tags || []),
        { [(this.navGuide as Record<string, any>)[this.publishFolder]]: "--archived" } as TagFilter,
      ];
    }
    const updatedTemplate = {
      ...this.publishedItem,
      execution_code: msgpack.decode(this.publishedItem.execution_code as Uint8Array) as string,
      tags: tags,
    };
    console.log("Updated template for archiving:", updatedTemplate, codeTemplateService);
    try {
      const res = await codeTemplateService!.updateCodeTemplate(
        this.publishedItem.id,
        // archiving reuses the network record shape; structured fields are
        // normalized by `parseOrRaw` and `version` is present at runtime.
        updatedTemplate as unknown as CodeTemplateInput
      );
      console.log("Code template archived successfully:", res);

      // Refresh relevant code template signals
      const folder =
        (this.navGuide as Record<string, string>)[this.publishFolder] || this.publishFolder;
      if (folder === "Public") connectionService.unytStore?.publicCodeTemplates.refresh();
      else if (folder === "System") connectionService.unytStore?.systemCodeTemplates.refresh();
      else if (folder === "Private") connectionService.unytStore?.privateCodeTemplates.refresh();
      else connectionService.unytStore?.laneCodeTemplates.refresh();

      page(
        `/dev/${(this.navGuide as Record<string, string>)[this.publishFolder] || this.publishFolder.replace(/^(lane_)/, "")}/templates/${res}`
      );
    } catch (e: any) {
      console.error("Error archiving code template:", e);
      this.toastMessage = extractErrorMessage(e) || null;
    }
  }

  async assignCodeMirrorValues(loadingScreen = true) {
    if (loadingScreen) this.loadingCodeEditors = true;
    try {
      if (this.draftId) {
        const draft = this.draft || (await exCodeDatabase.getDraftByTitle(this.draftId));
        if (draft) {
          console.log("Loading draft:", draft);
          this.draft = draft;
        } else {
          console.warn(`Draft with ID ${this.draftId} not found.`);
        }
      } else if (this.publishedId || this.publishedItem?.id) {
        const pubId = String(this.publishedId || this.publishedItem?.id || "");
        if (this.allVersions?.length) {
          this.allVersionsLocal = [];
        } else if (!this.allVersionsLocal.length) {
          try {
            const res = (await codeTemplateService.getCodeTemplate(pubId)) as {
              code_template: CodeTemplateType;
              other_versions?: CodeTemplateType[];
            };
            this.allVersionsLocal = [
              res.code_template,
              ...((res.other_versions as CodeTemplateType[] | undefined) || []),
            ];
          } catch (e) {
            console.warn(`Published template with ID ${pubId} not found.`, e);
            this.allVersionsLocal = [];
          }
        }
        const versions: CodeTemplateType[] = this.allVersions?.length
          ? this.allVersions
          : this.allVersionsLocal;
        if (versions.length) {
          if (this.versionIndex < 0 || this.versionIndex >= versions.length) {
            this.versionIndex = 0;
          }
          const next = versions[this.versionIndex];
          if (this.publishedItem !== next) {
            this.publishedItem = next;
          }
          const titleInput = this.renderRoot.querySelector("#title-input") as HTMLInputElement;
          if (titleInput) {
            titleInput.value = this.publishedItem?.title || "";
          }
        } else {
          console.warn(`No versions loaded for published template ${pubId}.`);
        }
      } else {
        this.editMode = true;
      }
    } finally {
      if (loadingScreen) this.loadingCodeEditors = false;
    }
    await this.updateComplete;
    await this.refreshCodeMirrorEditors();
    if (this.comparisonIndex !== null) {
      await this.updateDiffStatsForCompare();
    } else {
      this.diffStats = null;
    }
  }

  private _loadTask = new Task(this, {
    // Keyed on the agent, not the client object: a reconnect replaces that object, and
    // reloading destroys every editor and rebuilds it from the last saved version.
    args: () =>
      [
        connectionService.myPubKeyB64,
        this.draftId,
        this.publishedId,
        this.editMode,
        this.versionIndex,
        this.allVersionsKey(this.allVersions),
        this.allVersionsKey(this.allVersionsLocal),
      ] as const,
    task: async ([agentKey]) => {
      if (!agentKey) return;

      this.myPubKey = agentKey;
      this.lanes = await laneService.getAllLanes();

      // Wait for DOM to update (especially when switching editMode)
      await this.updateComplete;
      await this.assignCodeMirrorValues(false);
    },
    autoRun: true,
  });

  override willUpdate(changed: PropertyValues) {
    super.willUpdate(changed);
    if (changed.has("allVersions") && this.allVersions?.length) {
      this.allVersionsLocal = [];
    }
    if (changed.has("publishedId")) {
      this.allVersionsLocal = [];
    }
  }

  override disconnectedCallback(): void {
    this._emitHeaderActions([]);
    super.disconnectedCallback();
    this.destroyAllCodeMirrors();
  }

  /** Builds the Build Panel header action set for the current mode (published view, draft view,
   *  edit-published, edit-draft, or new-draft), or `null` when the view shouldn't contribute
   *  (e.g. while loading editors). The shape of the action set varies but the **location** is
   *  always the top-right of the Build Panel header. */
  private _buildHeaderActions(): BuildPanelHeaderAction[] | null {
    if (this.loadingCodeEditors) return null;

    if (this.editMode) {
      // New draft (no draftId, no publishedId): discard + save.
      if (!this.draftId && !this.publishedId) {
        return [
          {
            id: "discard",
            label: getCopy("discard-start-over"),
            icon: "trash",
            variant: "neutral",
            onClick: (e: Event) => {
              e.preventDefault();
            },
          },
          {
            id: "save-draft",
            label: getCopy("save-draft"),
            icon: "draft",
            variant: "primary",
            onClick: (e: Event) => {
              e.preventDefault();
              const exCodeDraft = this.makeCodeDraft();
              this.dispatchEvent(
                new CustomEvent("save", {
                  bubbles: true,
                  composed: true,
                  detail: exCodeDraft,
                })
              );
            },
          },
        ];
      }

      // Edit published: cancel + update-code-template.
      if (this.publishedId) {
        return [
          {
            id: "cancel",
            label: getCopy("cancel"),
            icon: "close",
            variant: "neutral",
            onClick: async (e: Event) => {
              e.preventDefault();
              this.editMode = false;
              await this.assignCodeMirrorValues(false);
            },
          },
          {
            id: "update-code-template",
            label: getCopy("update-code-template"),
            icon: "draft",
            variant: "primary",
            onClick: (e: Event) => {
              e.preventDefault();
              // Tags were already edited in the edit-form; don't reset them here.
              this.publishDialogOpen = true;
            },
          },
        ];
      }

      // Edit draft: cancel + update-draft.
      return [
        {
          id: "cancel",
          label: getCopy("cancel"),
          icon: "close",
          variant: "neutral",
          onClick: async (e: Event) => {
            e.preventDefault();
            this.editMode = false;
            await this.assignCodeMirrorValues(false);
          },
        },
        {
          id: "update-draft",
          label: getCopy("update-draft"),
          icon: "draft",
          variant: "primary",
          onClick: () => this.updateDraft(),
        },
      ];
    }

    // View modes (non-edit).
    if (this.hasPublishedContext && this.publishedItem) {
      const isArchived = !!this.publishedItem.tags?.some(tag =>
        String(Object.values(tag)[0] ?? "").includes("--archived")
      );

      return [
        {
          id: "edit",
          label: getCopy("edit"),
          icon: "edit",
          variant: "primary",
          disabled: !this.isAuthor,
          onClick: async () => {
            this.comparisonIndex = null;
            this.diffResultCache.clear();
            this.diffStats = null;
            this.editMode = true;
            this.tags = this.draft?.tags || this.publishedItem?.tags || [];
            await this.assignCodeMirrorValues(false);
          },
        },
        {
          id: "copy",
          label: getCopy("copy"),
          icon: "content_copy",
          variant: "primary",
          onClick: () => this.createDraftFromPublished(),
        },
        isArchived
          ? {
              id: "unarchive",
              label: getCopy("unarchive"),
              icon: "visibility",
              variant: "primary",
              disabled: !this.isAuthor,
              onClick: (e: Event) => {
                e.preventDefault();
                this.archiveCodeTemplate(true);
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
                const confirmation = await window.confirm(getCopy("archive-code-template-confirm"));
                if (!confirmation) return;
                this.archiveCodeTemplate();
              },
            },
      ];
    }

    // Draft view (has a draft, no published context, not editing): delete + edit + publish.
    if (this.draft || this.publishedItem) {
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
            await exCodeDatabase.deleteDraft(String(this.draft?.id!));
            page(`/dev/${LOCAL_DRAFTS_FOLDER}`);
          },
        },
        {
          id: "edit",
          label: getCopy("edit"),
          icon: "edit",
          variant: "primary",
          onClick: async () => {
            this.comparisonIndex = null;
            this.diffResultCache.clear();
            this.editMode = true;
            // Seed editable tags from the current draft / published item so the
            // tags input shows existing values rather than an empty field.
            this.tags = this.draft?.tags || this.publishedItem?.tags || [];
            await this.assignCodeMirrorValues(false);
          },
        },
        {
          id: "publish",
          label: getCopy("publish"),
          icon: "publish",
          variant: "primary",
          onClick: (e: Event) => {
            e.preventDefault();
            this.tags = this.draft?.tags || [];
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

  override updated(_changed: PropertyValues) {
    const actions = this._buildHeaderActions();
    this._emitHeaderActions(actions ?? []);
  }

  private async onVersionCompareToggle(e: CustomEvent<{ index: number }>) {
    e.stopPropagation();
    const i = e.detail.index;
    if (i === this.versionIndex) return;
    this.diffResultCache.clear();
    this.comparisonIndex = this.comparisonIndex === i ? null : i;
    await this.assignCodeMirrorValues(false);
  }

  static override styles = [
    sharedStyles,
    buildPanelStyles,
    css`
      .template-meta-switches {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        align-items: flex-start;
        margin-bottom: 1.25rem;
      }

      .template-meta-switches .detail-item {
        gap: 0.4rem;
      }

      /* Title input: keep default Shoelace look (matches agreement edit view), but
         override the component-wide white-text rule so the value is readable on the
         default white input background. */
      unyt-template-name-card sl-input#title-input {
        width: 100%;
      }
      unyt-template-name-card sl-input#title-input::part(input) {
        color: var(--sl-color-neutral-700);
      }

      unyt-template-name-card sl-textarea#template-description {
        width: 100%;
        margin-top: 0.5rem;
      }
      unyt-template-name-card sl-textarea#template-description::part(base) {
        min-height: 2.5rem;
      }
      unyt-template-name-card sl-textarea#template-description::part(textarea) {
        color: var(--sl-color-neutral-700);
      }

      /* Styled here, not in the card: ::slotted() reaches only the slotted tooltip, never
         the button inside it. */
      unyt-template-name-card sl-button.name-card-icon-btn::part(base) {
        padding: 0.2rem 0.4rem;
        min-width: 2rem;
        border: 1px solid transparent;
        background: transparent;
        box-shadow: none;
        color: var(--sl-color-neutral-400);
      }
      unyt-template-name-card sl-button.name-card-icon-btn::part(base):hover,
      unyt-template-name-card sl-button.name-card-icon-btn::part(base):focus-visible {
        background: color-mix(in srgb, var(--sl-color-neutral-0), transparent 92%);
        border-color: var(--sl-color-neutral-600);
        color: var(--sl-color-neutral-200);
      }
      unyt-template-name-card sl-button.name-card-icon-btn sl-icon {
        font-size: 14px;
      }
    `,
    css`
      :host {
        display: block;
      }

      #loading-overlay {
        display: none;
      }

      form {
        margin: 0.5rem 2rem 2rem 0;
        display: flex;
        flex-direction: column;
        gap: 24px;
        /* width: 50%;
                min-width: min(100%, 630px); */
      }
      .code-section {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .code-content {
        display: block;
        min-height: 0;
        width: 100%;
      }
      sl-input::part(base),
      sl-textarea::part(base),
      :host {
        --color-diff-added-bg: rgba(45, 164, 78, 0.35);
        --color-diff-removed-bg: rgba(209, 36, 47, 0.35);
        --color-diff-added-border: #34d399;
        --color-diff-removed-border: #f87171;
      }
      .cm-editor-host {
        min-height: 0;
        width: 100%;
        display: block;
      }
      /* wc-codemirror {
        min-height: 200px;
      } */
      sl-input::part(input),
      sl-textarea::part(textarea) {
        color: var(--sl-color-neutral-0);
      }
      sl-input::part(base),
      sl-textarea::part(base) {
        width: 80%;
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
      .header-section {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .buttons {
        display: flex;
        gap: 10px;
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
      .dev-content-outer {
        display: flex;
        flex-direction: column;
        width: 100%;
      }
      .publish-options {
        display: flex;
        flex-direction: column;
        gap: 35px;
      }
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
      .edit-tags-row sl-input {
        width: 100%;
        max-width: 320px;
      }
      .edit-tags-row sl-input::part(input) {
        color: var(--sl-color-neutral-700);
      }
      .dev-content {
        margin-left: 6px;
        /* width: 50%; */
        min-width: min(100%, 630px);
      }
      .dev-content.with-history {
        /* min-width: min(calc(100% - 300px), 630px); */
      }
      .dev-content.with-history form {
        margin-right: 2rem;
      }
      .history-nav {
        position: relative;
        z-index: 1;
        display: flex;
        flex-direction: column;
        gap: 2em;
        margin-bottom: -100px;
        min-height: calc(100vh - 336px);
        padding: 2rem;
        border-left: 1px solid var(--sl-color-neutral-400);
        background-color: var(--sl-color-neutral-900);
      }
      .history-nav h3 {
        color: var(--sl-color-neutral-200);
        font-size: 18px;
        font-weight: 400;
        margin: 0;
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
        font-size: 16px;
        font-weight: 400;
      }
      .history-nav li.selected {
        font-weight: 590;
      }
      sl-split-panel::part(divider) {
        width: 0;
      }
      sl-tooltip::part(body) {
        background-color: var(--sl-color-neutral-700);
      }
    `,
    customStyles,
  ];

  renderPublishDialog() {
    return html`
      <sl-dialog
        label="${getCopy("publish-code-template")}"
        open="${this.publishDialogOpen}"
        @sl-hide=${() => (this.publishDialogOpen = false)}
      >
        <div class="publish-options">
          ${this.showPublishToast
            ? html`
                <sl-alert
                  variant="danger"
                  open
                  closable
                  duration="10000"
                  @sl-hide="${(e: Event) => e.stopPropagation()}"
                  @sl-after-hide="${() => {
                    this.showPublishToast = false;
                  }}"
                >
                  <sl-icon slot="icon" name="exclamation-triangle"></sl-icon>
                  ${this.publishToastMessage}
                </sl-alert>
              `
            : ""}
          <div class="select-outer">
            <sl-label for="publish-folder-select">${getCopy("publish-to-folder")}:</sl-label>
            <sl-select
              id="publish-folder-select"
              @sl-change=${(e: Event) => {
                e.stopPropagation();
                const value = (e.target as HTMLSelectElement).value;
                this.publishFolder = value;
                // Re-key any existing tags to the newly selected folder so the
                // publish payload always carries the correct discriminator.
                const folderKey = value.startsWith("lane_") ? "Lane" : value;
                this.tags = (this.tags || []).map(
                  (t: TagFilter) => ({ [folderKey]: Object.values(t)[0] }) as TagFilter
                );
                // delete tags if private
                if (this.publishFolder === "Private") {
                  this.tags = [];
                }
                console.log("Selected publish folder:", this.publishFolder);
              }}
              @sl-hide=${(e: CustomEvent) => {
                e.stopPropagation();
              }}
              value=${(this.navGuide as Record<string, string>)[this.publishFolder]}
            >
              <sl-option value="Public">${getCopy("public")}</sl-option>
              <sl-option value="Private">${getCopy("private")}</sl-option>
              <!-- <sl-option value="Lane">Lane</sl-option> -->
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
                  <div>
                    <sl-label>${getCopy("tags")}:</sl-label>
                    <div class="tags-readonly">
                      ${(this.tags || []).length
                        ? (this.tags || []).map(
                            t =>
                              html`<span class="tag-pill"
                                >#${String(Object.values(t)[0] ?? "")}</span
                              >`
                          )
                        : html`<span class="tags-none">${getCopy("none")}</span>`}
                    </div>
                  </div>
                `
              : ""}
          </div>
        </div>

        <sl-button slot="footer" variant="neutral" @click=${() => (this.publishDialogOpen = false)}
          >${getCopy("close")}</sl-button
        >
        <sl-button
          slot="footer"
          variant="primary"
          ?disabled=${!this.publishFolder ||
          (this.publishFolder !== "Private" && this.tags.length === 0)}
          @click=${() => {
            console.log("Publishing draft:", this.draft);
            if (!this.publishFolder) {
              this.toastMessage = [
                getCopy("select-publish-folder"),
                "Please select a publish folder",
              ];
              return;
            }
            if (this.tags.length === 0 && this.publishFolder !== "Private") {
              this.publishToastMessage = [
                getCopy("add-at-least-one-tag"),
                "Please add at least one tag.",
              ];
              this.showPublishToast = true;
              return;
            }
            if (this.editMode && this.publishedId) {
              this.updateCodeTemplate();
            } else {
              console.log("Creating code template with tags:", this.tags);
              this.createCodeTemplate();
            }
          }}
          >${getCopy("publish")}</sl-button
        >
      </sl-dialog>
    `;
  }

  private syncGetEditorText(id: "editor0" | "editor1" | "editor2" | "editor3"): string {
    return this.getCmValue(id);
  }

  private renderEditorInner(id: "editor0" | "editor1" | "editor2" | "editor3") {
    return html`
      <div class="code-content">
        <div class="cm-editor-host" id="${id}"></div>
      </div>
    `;
  }

  private renderCodeBlock(
    id: "editor0" | "editor1" | "editor2" | "editor3",
    titleCopyKey: string,
    langCopyKey: "json-schema" | "rhai"
  ) {
    const lcKey =
      id === "editor0" ? "e0" : id === "editor1" ? "e1" : id === "editor2" ? "e2" : "e3";
    const lineCount = this.lineCounts[lcKey];
    return html`
      <unyt-code-block
        .headerTitle=${getCopy(titleCopyKey)}
        .langLabel=${getCopy(langCopyKey)}
        .lineCount=${lineCount}
        .getCopyValue=${() => this.syncGetEditorText(id)}
      >
        ${this.renderEditorInner(id)}
      </unyt-code-block>
    `;
  }

  /** Copy-ID icon — the only template-specific action without an agreement equivalent.
   *  Edit / Copy / Archive are hoisted to the Build Panel header by `_buildHeaderActions()`. */
  private renderPublishedNameCardActionIcons() {
    if (!this.copyableTemplateId) return html``;
    return html`
      <sl-tooltip
        content=${this._copy.copiedIs(TEMPLATE_ID_CONTROL) ? getCopy("copied") : getCopy("copy-id")}
        placement="top"
        hoist
        slot="actions"
      >
        <sl-button
          variant="neutral"
          size="small"
          class="name-card-icon-btn"
          data-testid="copy-template-id"
          @click=${() => this.copyPublishedTemplateId()}
        >
          <sl-icon
            library="material"
            name=${this._copy.copiedIs(TEMPLATE_ID_CONTROL) ? "check" : "content_copy"}
          ></sl-icon>
        </sl-button>
      </sl-tooltip>
    `;
  }

  override render() {
    if (this.loadingCodeEditors) {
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
      <div class="dev-content-outer fade-in-content">
        <div
          class="dev-content ${this.editMode ? "edit-mode" : ""} ${this.hasPublishedContext &&
          !this.editMode
            ? "with-history"
            : ""}"
        >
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
                    ${this._copy.copiedIs(TOAST_CONTROL)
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
                              { key: TOAST_CONTROL, context: "template error" }
                            )}"
                        >
                        </sl-icon-button>`}
                  </div>
                </sl-alert>
              `
            : ""}
          <form>
            <div
              class="config-section ${this.hasPublishedContext && !this.editMode
                ? "with-version-panel"
                : ""}"
            >
              <div class="config-main-content">
                <unyt-template-name-card .withActions=${!!this.copyableTemplateId}>
                  ${this.editMode
                    ? html`
                        <sl-input
                          slot="title"
                          id="title-input"
                          label=""
                          placeholder=${getCopy("enter-template-name")}
                          value=${this.draft?.title ?? this.publishedItem?.title ?? ""}
                          required
                        ></sl-input>
                        ${this.draftId
                          ? html`
                              <sl-textarea
                                slot="description"
                                id="template-description"
                                placeholder=${getCopy("template-description-placeholder")}
                                value=${this.draft?.description || ""}
                                @sl-input=${(e: CustomEvent) => {
                                  e.stopPropagation();
                                  const v = (e.target as HTMLTextAreaElement & { value: string })
                                    .value;
                                  if (this.draft) this.draft = { ...this.draft, description: v };
                                }}
                              ></sl-textarea>
                            `
                          : this.publishedId && this.templateDescriptionText()
                            ? html`
                                <p class="template-name-card-desc" slot="description">
                                  ${this.templateDescriptionText()}
                                </p>
                              `
                            : ""}
                      `
                    : html`
                        <h1 class="template-name-read" slot="title">
                          ${this.templateHeadingText()}
                        </h1>
                        ${this.renderPublishedNameCardActionIcons()}
                        ${this.templateDescriptionText()
                          ? html`
                              <p class="template-name-card-desc" slot="description">
                                ${this.templateDescriptionText()}
                              </p>
                            `
                          : ""}
                      `}
                </unyt-template-name-card>

                <unyt-template-properties
                  variant=${this.hasPublishedContext ? "published" : "draft"}
                  .publishedItem=${this.publishedItem}
                  .draft=${this.draft}
                  .myPubKey=${this.myPubKey}
                  ?hide-run-flags=${this.editMode}
                ></unyt-template-properties>

                ${this.editMode
                  ? html`
                      <div class="template-meta-switches">
                        <div class="detail-item">
                          <span class="detail-label">${getCopy("one-time-run")}</span>
                          <sl-switch
                            id="run-once-toggle"
                            ?checked=${this.publishedItem?.one_time_run ||
                            this.draft?.one_time_run ||
                            false}
                            @sl-change=${(e: Event) => {
                              e.stopPropagation();
                              const checked = (e.target as HTMLInputElement & { checked: boolean })
                                .checked;
                              if (this.draft) this.draft.one_time_run = checked;
                            }}
                          ></sl-switch>
                        </div>
                        <div class="detail-item">
                          <span class="detail-label">${getCopy("aggregate-execution")}</span>
                          <sl-switch
                            id="aggregate-toggle"
                            ?checked=${this.publishedItem?.aggregate_execution ||
                            this.draft?.aggregate_execution ||
                            false}
                            @sl-change=${(e: Event) => {
                              e.stopPropagation();
                              const checked = (e.target as HTMLInputElement & { checked: boolean })
                                .checked;
                              if (this.draft) this.draft.aggregate_execution = checked;
                            }}
                          ></sl-switch>
                        </div>
                        <div class="detail-item edit-tags-row">
                          <span class="detail-label">${getCopy("tags")}</span>
                          <sl-input
                            id="edit-tags-input"
                            placeholder=${getCopy("enter-tags-comma")}
                            .value=${(this.tags || [])
                              .map(t => Object.values(t)[0])
                              .filter(Boolean)
                              .join(", ")}
                            @sl-input=${(e: CustomEvent) => {
                              e.stopPropagation();
                              const raw = (e.target as HTMLInputElement).value;
                              const split = raw
                                .split(",")
                                .map(t => t.trim())
                                .filter(t => t.length > 0);
                              if (split.length > 3) {
                                this.publishToastMessage = [
                                  getCopy("max-three-tags"),
                                  "You can only add up to 3 tags.",
                                ];
                                this.showPublishToast = true;
                                return;
                              }
                              if (this.publishToastMessage?.[0] === getCopy("max-three-tags")) {
                                this.showPublishToast = false;
                              }
                              // Preserve existing folder key (e.g. Public, Lane) so the
                              // publish dialog folder picker can re-key on change.
                              const existingKey =
                                (this.tags || []).map(t => Object.keys(t)[0]).find(Boolean) ||
                                "Public";
                              this.tags = split.map(tag => ({ [existingKey]: tag }) as TagFilter);
                            }}
                          ></sl-input>
                        </div>
                      </div>
                    `
                  : ""}

                <div class="combined-code-card">
                  ${this.renderCodeBlock("editor0", "definitions-and-roles", "json-schema")}
                  ${this.renderCodeBlock("editor1", "input-signature", "json-schema")}
                  ${this.renderCodeBlock("editor2", "code-to-execute", "rhai")}
                  ${this.renderCodeBlock("editor3", "output-signature", "json-schema")}
                </div>
              </div>
              ${this.hasPublishedContext && !this.editMode
                ? html`
                    <unyt-template-version-rail
                      .versions=${this.effectiveAllVersions as any}
                      .versionIndex=${this.versionIndex}
                      .comparisonIndex=${this.comparisonIndex}
                      .showDiffComparison=${this.comparisonIndex != null}
                      .diffStats=${this.diffStats}
                      context-id=${this.publishedId || ""}
                      @version-select=${async (e: CustomEvent<{ index: number }>) => {
                        this.versionIndex = e.detail.index;
                        this.editMode = false;
                        if (this.comparisonIndex === this.versionIndex) {
                          this.comparisonIndex = null;
                        }
                        this.diffResultCache.clear();
                        await this.assignCodeMirrorValues(false);
                      }}
                      @version-compare-toggle=${(e: CustomEvent<{ index: number }>) => {
                        void this.onVersionCompareToggle(e);
                      }}
                    ></unyt-template-version-rail>
                  `
                : ""}
            </div>
          </form>
        </div>
      </div>
    `;
  }
}
