import { afterEach, describe, expect, it, vi, type MockInstance } from "vitest";

const db = vi.hoisted(() => ({
  laneDB: {
    deleteDraft: vi.fn(async () => {}),
    createEmptyDraft: vi.fn(() => ({})),
    saveDraft: vi.fn(async () => {}),
  },
  agreementDB: { deleteCurrentDraft: vi.fn(async () => {}), deleteDraft: vi.fn(async () => {}) },
  exCodeDatabase: { deleteDraft: vi.fn(async () => {}) },
}));

vi.mock("../../services/db/lane-db", () => ({ laneDB: db.laneDB }));
vi.mock("../../services/db/agreement-db", () => ({ agreementDB: db.agreementDB }));
vi.mock("../../services/db/code-template-db", () => ({ exCodeDatabase: db.exCodeDatabase }));
vi.mock("page", () => ({ default: vi.fn() }));

import "../admin/lane-wizard/lane-wizard";
import "../dev/agreement-wizard/agreement-wizard";
import "../dev/code-template-wizard";
import "../dev/agreement-view";
import "../dev/code-template";
import "../transactions/history-view";

interface Prompt {
  name: string;
  open: () => { trigger: () => unknown; action: MockInstance };
}

function element(tag: string, props: Record<string, unknown> = {}): any {
  return Object.assign(document.createElement(tag), props);
}

function headerAction(el: any, id: string): () => unknown {
  const action = el._buildHeaderActions().find((a: { id: string }) => a.id === id);
  return () => action.onClick(new Event("click"));
}

function viewWithPublished(tag: string, archive: string): ReturnType<Prompt["open"]> {
  const el = element(tag, {
    loading: false,
    editMode: false,
    myPubKey: "me",
    publishedId: "p1",
    publishedItem: { id: "p1", author: "me", tags: [] },
  });
  return {
    action: vi.spyOn(el, archive).mockResolvedValue(undefined),
    trigger: headerAction(el, "archive"),
  };
}

function historyDownload(method: string): ReturnType<Prompt["open"]> {
  const el = element("history-view");
  vi.spyOn(el, "ensureCSVExporterInitialized").mockResolvedValue(undefined);
  return {
    action: vi.spyOn(window.location, "reload").mockImplementation(() => {}),
    trigger: () => el[method](),
  };
}

const prompts: Prompt[] = [
  {
    name: "lane wizard discard",
    open: () => {
      const el = element("lane-wizard");
      return { action: db.laneDB.deleteDraft, trigger: () => el.discardDraft() };
    },
  },
  {
    name: "agreement wizard discard",
    open: () => {
      const el = element("agreement-wizard");
      return { action: db.agreementDB.deleteCurrentDraft, trigger: () => el.discardDraft() };
    },
  },
  {
    name: "code template wizard discard",
    open: () => {
      const el = element("code-template-wizard");
      const cancel = vi.fn();
      el.addEventListener("cancel", cancel);
      return { action: cancel, trigger: () => el.discardWizard() };
    },
  },
  {
    name: "agreement archive",
    open: () => viewWithPublished("agreement-view", "archiveAgreement"),
  },
  {
    name: "agreement draft delete",
    open: () => {
      const el = element("agreement-view", { loading: false, editMode: false });
      el.agreementDraft = { ...el.agreementDraft, id: "d1" };
      return { action: db.agreementDB.deleteDraft, trigger: headerAction(el, "delete") };
    },
  },
  {
    name: "code template archive",
    open: () => viewWithPublished("code-template", "archiveCodeTemplate"),
  },
  {
    name: "code template draft delete",
    open: () => {
      const el = element("code-template", { editMode: false, draft: { id: "d1" } });
      return { action: db.exCodeDatabase.deleteDraft, trigger: headerAction(el, "delete") };
    },
  },
  {
    name: "detailed history reload",
    open: () => historyDownload("downloadDetailedHistory"),
  },
  {
    name: "agreement interactions reload",
    open: () => historyDownload("downloadASmartAgreementInteraction"),
  },
];

/** Answered through a Promise, as the Tauri dialog plugin answers on desktop. */
function answer(yes: boolean): MockInstance {
  const confirm = vi.fn(async () => yes);
  vi.stubGlobal("confirm", confirm);
  return confirm;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe.each(prompts)("$name", ({ open }) => {
  it("does nothing when the answer is no", async () => {
    const confirm = answer(false);
    const { trigger, action } = open();
    await trigger();
    expect(confirm).toHaveBeenCalledOnce();
    expect(action).not.toHaveBeenCalled();
  });

  it("acts when the answer is yes", async () => {
    const confirm = answer(true);
    const { trigger, action } = open();
    await trigger();
    expect(confirm).toHaveBeenCalledOnce();
    expect(action).toHaveBeenCalled();
  });
});
