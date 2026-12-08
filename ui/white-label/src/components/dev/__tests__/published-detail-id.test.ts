import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The Build screen opening a published template or agreement from its route. Each view
 * decides between showing the published record and offering a blank one from the
 * `publishedId` it is handed, so that has to be the record's ID: its title can be blank.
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

const TEMPLATE_ID = "uhCkkTEMPLATELATESTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const TEMPLATE_OLDER_ID = "uhCkkTEMPLATEOLDERBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const AGREEMENT_ID = "uhCkkAGREEMENTLATESTCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";
const AGREEMENT_OLDER_ID = "uhCkkAGREEMENTOLDERDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD";
const CODE = "let due = amount * rate;";

/** A blank title is what a template saved with only spaces in its name is published with. */
const store = vi.hoisted(() => ({ templateTitle: "", agreementTitle: "" }));

function templateVersion(id: string, title: string, publishedAt: number) {
  return {
    id,
    title,
    author: "uhCAkAUTHOR",
    // A msgpack fixstr, as the zome stores the code.
    execution_code: new Uint8Array([0xa0 | CODE.length, ...new TextEncoder().encode(CODE)]),
    agreement_definition_input: { type: "object", properties: {}, required: [] },
    runtime_input_signature: { type: "object", properties: {}, required: [] },
    output_signature: { type: "object", properties: {}, required: [] },
    one_time_run: false,
    aggregate_execution: false,
    tags: [{ Public: "payouts" }],
    published_at: publishedAt,
  };
}

function agreementVersion(id: string, title: string, publishedAt: number) {
  return {
    id,
    title,
    author: "uhCAkAUTHOR",
    fulfilled: false,
    version: "0.0.1",
    code_template_id: TEMPLATE_ID,
    input_rules: [],
    roles: [],
    executor_rules: "Any",
    published_at: publishedAt,
    tags: [{ Public: "dues" }],
  };
}

vi.mock("../../../services/components/code-template-service", () => ({
  codeTemplateService: {
    getCodeTemplate: vi.fn(async () => ({
      code_template: templateVersion(TEMPLATE_ID, store.templateTitle, 2),
      other_versions: [templateVersion(TEMPLATE_OLDER_ID, "Workshop payout", 1)],
    })),
    getAllCodeTemplates: vi.fn(async () => []),
  },
}));

vi.mock("../../../services/components/agreement/agreement-service", () => ({
  agreementService: {
    getAgreement: vi.fn(async () => ({
      smart_agreement: agreementVersion(AGREEMENT_ID, store.agreementTitle, 2),
      other_versions: [agreementVersion(AGREEMENT_OLDER_ID, "Monthly dues", 1)],
    })),
  },
}));

vi.mock("../../../services/db/agreement-db", () => ({
  agreementDB: {
    getDraftById: vi.fn(async () => undefined),
    getAllDrafts: vi.fn(async () => []),
    agreementDrafts: { count: vi.fn(async () => 0) },
    convertAgreementToDraft: vi.fn(async (a: { title: string; tags: unknown[] }) => ({
      title: a.title,
      tags: a.tags,
      roles: [],
      inputs: {},
      executorSelectType: "anyone",
      executor: "",
    })),
  },
}));

vi.mock("../../../services/db/code-template-db", () => ({
  exCodeDatabase: {
    getDraftById: vi.fn(async () => undefined),
    getDraftByTitle: vi.fn(async () => undefined),
    getDrafts: vi.fn(async () => []),
    exCodeDrafts: { count: vi.fn(async () => 0) },
  },
}));

/** Every editor the view has built, with what it was given to show. */
const editors: { value: string; readOnly: boolean }[] = [];

vi.mock("../../../lib/codemirror/lib", () => ({
  createCodeMirror: (_host: HTMLElement, options: { value?: string; readOnly?: boolean }) => {
    const editor = { value: options?.value ?? "", readOnly: !!options?.readOnly };
    editors.push(editor);
    return {
      destroy: () => {},
      setValue: (next: string) => {
        editor.value = next;
      },
      getValue: () => editor.value,
    };
  },
}));

import "../dev-view";
import { connect, settle } from "./connection-lifecycle";

async function open(routeParams: Record<string, string>, tag: string): Promise<[any, any]> {
  const dev: any = document.createElement("dev-view");
  dev.routeParams = routeParams;
  document.body.appendChild(dev);
  await connect(connState, dev);
  const view = dev.shadowRoot.querySelector(tag);
  await settle(view);
  await settle(dev);
  return [dev, view];
}

function headerActions(dev: any): string[] {
  return [...dev.shadowRoot.querySelectorAll(".header-actions sl-button")].map(b =>
    (b.textContent ?? "").trim()
  );
}

/** happy-dom ships no canvas raster, and the views' identicons paint on one. */
function stubCanvas(): void {
  const context = new Proxy({} as CanvasRenderingContext2D, {
    get: () => () => undefined,
    set: () => true,
  });
  (HTMLCanvasElement.prototype as any).getContext = () => context;
}

beforeEach(() => {
  stubCanvas();
  editors.length = 0;
  store.templateTitle = "";
  store.agreementTitle = "";
  connState.client = null;
  connState.myPubKeyB64 = null;
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the Build screen opening a published template", () => {
  const ROUTE = { activeTab: "templates", folder: "Public", templateId: TEMPLATE_ID };

  it("hands the template view the ID it opened, not the title", async () => {
    store.templateTitle = "Workshop payout";
    const [dev, view] = await open(ROUTE, "code-template");

    expect(dev.navPath).toEqual(["Home", "Public", "Templates", "Workshop payout"]);
    expect(view.publishedId).toBe(TEMPLATE_ID);
  });

  it("shows one saved with a blank title as published, not as a new template", async () => {
    const [dev, view] = await open(ROUTE, "code-template");

    expect(view.editMode).toBe(false);
    expect(view.shadowRoot.querySelector("#title-input")).toBeNull();
    expect(view.shadowRoot.querySelector("unyt-template-version-rail")).not.toBeNull();
    expect(view.shadowRoot.querySelector('[data-testid="copy-template-id"]')).not.toBeNull();
    expect(editors.some(e => e.value === CODE && e.readOnly)).toBe(true);
    expect(headerActions(dev)).toEqual(["Edit", "Copy", "Archive"]);
  });
});

describe("the Build screen opening a published agreement", () => {
  const ROUTE = { activeTab: "agreements", folder: "Public", agreementId: AGREEMENT_ID };

  it("hands the agreement view the ID it opened, not the title", async () => {
    store.agreementTitle = "Monthly dues";
    const [dev, view] = await open(ROUTE, "agreement-view");

    expect(dev.navPath).toEqual(["Home", "Public", "Agreements", "Monthly dues"]);
    expect(view.publishedId).toBe(AGREEMENT_ID);
  });

  it("shows one saved with a blank title with its versions and actions", async () => {
    const [dev, view] = await open(ROUTE, "agreement-view");

    const properties = view.shadowRoot.querySelector("unyt-agreement-config-properties");
    expect(properties.publishedItem?.id).toBe(AGREEMENT_ID);
    expect(view.shadowRoot.querySelector("unyt-agreement-version-rail")).not.toBeNull();
    expect(headerActions(dev)).toEqual(["Edit", "Copy", "Archive"]);
  });
});
