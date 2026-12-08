import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The two Build Panel editors reload themselves from a `@lit/task`. Keyed on the client
 * object, a reconnect ran that reload again: `code-template` destroyed every CodeMirror and
 * rebuilt it from the last saved version, and `agreement-view` overwrote the draft holding
 * the bindings being edited. Both discarded work that was never saved. A session change must
 * still reload, since the screen would otherwise show the previous network's records.
 */

const savedDraft = {
  id: 5,
  editing: "true",
  title: "Saved title",
  executorSelectType: "anyone",
  executor: "",
  roles: [],
  inputs: {},
  currentStep: 0,
  lastUpdated: 1,
  tags: [],
};

const savedTemplateDraft = {
  title: "Saved template",
  agreement_definition_input: "{}",
  runtime_input_signature: "{}",
  execution_code: "let saved = 1;",
  output_signature: "{}",
};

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

vi.mock("../../../services/components/agreement/agreement-service", () => ({
  agreementService: { getAgreement: vi.fn(async () => ({})) },
}));

vi.mock("../../../services/components/code-template-service", () => ({
  codeTemplateService: {
    getCodeTemplate: vi.fn(async () => ({ code_template: {}, other_versions: [] })),
    getAllCodeTemplates: vi.fn(async () => []),
  },
}));

const getDraftById = vi.fn(async () => ({ ...savedDraft }));

vi.mock("../../../services/db/agreement-db", () => ({
  agreementDB: {
    getDraftById: () => getDraftById(),
    getAllDrafts: vi.fn(async () => []),
    convertAgreementToDraft: vi.fn(async () => ({ ...savedDraft })),
  },
}));

vi.mock("../../../services/db/code-template-db", () => ({
  exCodeDatabase: {
    getDraftByTitle: vi.fn(async () => ({ ...savedTemplateDraft })),
    getDraftById: vi.fn(async () => ({ ...savedTemplateDraft })),
    getDrafts: vi.fn(async () => []),
  },
}));

interface StubEditor {
  destroy: ReturnType<typeof vi.fn>;
  value: string;
  setValue: (value: string) => void;
  getValue: () => string;
}

/** Every editor the component has built, in creation order, each with its own destroy spy. */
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

import "../code-template";
import "../agreement-view";
import { connect, dropClient, endSession, replacementClient, settle } from "./connection-lifecycle";

async function mount(tag: string, props: Record<string, unknown>): Promise<any> {
  const el: any = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) el[key] = value;
  document.body.appendChild(el);
  await settle(el);
  return el;
}

async function mountConnected(tag: string, props: Record<string, unknown>): Promise<any> {
  const el = await mount(tag, props);
  await connect(connState, el);
  return el;
}

beforeEach(() => {
  editors.length = 0;
  getDraftById.mockClear();
  connState.client = null;
  connState.myPubKeyB64 = null;
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("code-template through a reconnect", () => {
  it("keeps its editors and what is typed in them", async () => {
    const el = await mountConnected("code-template", { draftId: "d1", editMode: true });
    const built = [...editors];
    expect(built.length).toBeGreaterThan(0);

    // What the person has typed lives in the editor, not in any saved record.
    built[0]!.setValue("half typed rhai");

    await dropClient(connState, el);
    await connect(connState, el, replacementClient);

    expect(editors).toHaveLength(built.length);
    built.forEach((editor, i) => expect(editors[i]).toBe(editor));
    for (const editor of built) expect(editor.destroy).not.toHaveBeenCalled();
    expect(built[0]!.getValue()).toBe("half typed rhai");
  });

  it("builds its editors when the first connection arrives", async () => {
    const el = await mount("code-template", { draftId: "d1", editMode: true });
    expect(editors).toEqual([]);

    await connect(connState, el);

    expect(editors.length).toBeGreaterThan(0);
  });

  it("rebuilds them when the session changes under the same agent key", async () => {
    const el = await mountConnected("code-template", { draftId: "d1", editMode: true });
    const built = [...editors];

    await endSession(connState, el);
    await connect(connState, el, replacementClient);

    expect(editors.length).toBe(built.length * 2);
    for (const editor of built) expect(editor.destroy).toHaveBeenCalledTimes(1);
  });
});

describe("agreement-view through a reconnect", () => {
  it("keeps the draft being edited", async () => {
    const el = await mountConnected("agreement-view", { draftId: "5", editMode: true });
    expect(el.agreementDraft.title).toBe("Saved title");
    expect(getDraftById).toHaveBeenCalledTimes(1);

    el.agreementDraft = { ...el.agreementDraft, title: "half typed title" };

    await dropClient(connState, el);
    await connect(connState, el, replacementClient);

    expect(el.agreementDraft.title).toBe("half typed title");
    expect(getDraftById).toHaveBeenCalledTimes(1);
  });

  it("loads the draft when the first connection arrives", async () => {
    const el = await mount("agreement-view", { draftId: "5", editMode: true });
    expect(getDraftById).not.toHaveBeenCalled();

    await connect(connState, el);

    expect(getDraftById).toHaveBeenCalledTimes(1);
    expect(el.agreementDraft.title).toBe("Saved title");
  });

  it("reloads it when the session changes under the same agent key", async () => {
    const el = await mountConnected("agreement-view", { draftId: "5", editMode: true });
    el.agreementDraft = { ...el.agreementDraft, title: "half typed title" };

    await endSession(connState, el);
    await connect(connState, el, replacementClient);

    expect(getDraftById).toHaveBeenCalledTimes(2);
    expect(el.agreementDraft.title).toBe("Saved title");
  });
});
