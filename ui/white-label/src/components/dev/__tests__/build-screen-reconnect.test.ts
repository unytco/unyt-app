import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The whole reported symptom, end to end: an editor open on the Build screen with unsaved
 * content, and a connection that drops and comes back. `dev-view` and `code-template` each
 * used to reset on their own, so a check at either layer alone passes while a person still
 * loses what they typed. This drives the real pair.
 */

vi.mock("dexie", async importOriginal => ({
  ...(await importOriginal<typeof import("dexie")>()),
  liveQuery: () => ({ subscribe: () => ({ unsubscribe: () => {} }) }),
}));

const connState = vi.hoisted(() => ({
  client: null as unknown,
  myPubKeyB64: null as string | null,
}));

vi.mock("../../../services", () => ({
  connectionService: {
    get client() {
      return connState.client;
    },
    get myPubKeyB64() {
      return connState.myPubKeyB64;
    },
    unytStore: undefined,
  },
  laneService: { getAllLanes: vi.fn(async () => []) },
}));

const savedTemplateDraft = {
  title: "Rideshare payout",
  agreement_definition_input: "{}",
  runtime_input_signature: "{}",
  execution_code: "let saved = 1;",
  output_signature: "{}",
};

vi.mock("../../../services/components/agreement/agreement-service", () => ({
  agreementService: { getAgreement: vi.fn(async () => ({})) },
}));

vi.mock("../../../services/components/code-template-service", () => ({
  codeTemplateService: {
    getCodeTemplate: vi.fn(async () => ({ code_template: {}, other_versions: [] })),
    getAllCodeTemplates: vi.fn(async () => []),
  },
}));

vi.mock("../../../services/db/agreement-db", () => ({
  agreementDB: {
    getDraftById: vi.fn(async () => undefined),
    getAllDrafts: vi.fn(async () => []),
    agreementDrafts: { count: vi.fn(async () => 0) },
  },
}));

vi.mock("../../../services/db/code-template-db", () => ({
  exCodeDatabase: {
    getDraftById: vi.fn(async () => ({ ...savedTemplateDraft })),
    getDraftByTitle: vi.fn(async () => ({ ...savedTemplateDraft })),
    getDrafts: vi.fn(async () => []),
    exCodeDrafts: { count: vi.fn(async () => 0) },
  },
}));

interface StubEditor {
  destroy: ReturnType<typeof vi.fn>;
  value: string;
  setValue: (value: string) => void;
  getValue: () => string;
}

const editors: StubEditor[] = [];

vi.mock("../../../lib/codemirror/lib", () => ({
  createCodeMirror: (_host: HTMLElement, options: { value?: string }) => {
    const editor: StubEditor = {
      destroy: vi.fn(),
      value: options?.value ?? "",
      setValue: (value: string) => {
        editor.value = value;
      },
      getValue: () => editor.value,
    };
    editors.push(editor);
    return editor;
  },
}));

import "../dev-view";
import { LOCAL_DRAFTS_FOLDER } from "../local-drafts-folder";
import { connect, dropClient, replacementClient, settle } from "./connection-lifecycle";

const DRAFT_ROUTE = {
  activeTab: "templates",
  folder: LOCAL_DRAFTS_FOLDER,
  templateId: "d1",
};

const TYPED = "let unsaved = 2;";

function openEditor(el: any): any {
  return el.shadowRoot?.querySelector("code-template");
}

beforeEach(() => {
  editors.length = 0;
  connState.client = null;
  connState.myPubKeyB64 = null;
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("an open template editor through a reconnect", () => {
  it("stays mounted and keeps what has been typed into it", async () => {
    const el: any = document.createElement("dev-view");
    el.routeParams = DRAFT_ROUTE;
    document.body.appendChild(el);
    await connect(connState, el);

    const editor = openEditor(el);
    expect(editor).toBeTruthy();
    const built = [...editors];
    expect(built.length).toBeGreaterThan(0);
    built[0]!.setValue(TYPED);

    await dropClient(connState, el);

    expect(openEditor(el)).toBe(editor);
    expect(built[0]!.getValue()).toBe(TYPED);

    await connect(connState, el, replacementClient);

    expect(openEditor(el)).toBe(editor);
    expect(editors).toHaveLength(built.length);
    for (const stub of built) expect(stub.destroy).not.toHaveBeenCalled();
    expect(built[0]!.getValue()).toBe(TYPED);
    expect(el.navPath).toEqual(["Home", LOCAL_DRAFTS_FOLDER, "Templates", "Rideshare payout"]);
  });

  it("opens the editor once the first connection arrives", async () => {
    const el: any = document.createElement("dev-view");
    el.routeParams = DRAFT_ROUTE;
    document.body.appendChild(el);
    await settle(el);
    expect(openEditor(el)).toBeFalsy();

    await connect(connState, el);

    expect(openEditor(el)).toBeTruthy();
    expect(editors.length).toBeGreaterThan(0);
  });
});
