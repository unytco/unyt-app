import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * A published template's Copy ID, driven through the Build screen that opens it, so the
 * view holds the IDs and versions `dev-view` really hands it.
 */

vi.mock("dexie", async importOriginal => ({
  ...(await importOriginal<typeof import("dexie")>()),
  liveQuery: () => ({ subscribe: () => ({ unsubscribe: () => {} }) }),
}));

const connState = vi.hoisted(() => ({
  client: null as unknown,
  myPubKeyB64: null as string | null,
}));

const { copyToClipboardMock, showToastMock } = vi.hoisted(() => ({
  copyToClipboardMock: vi.fn(async (_text: string, _context?: string) => true),
  showToastMock: vi.fn(),
}));

vi.mock("../../../utils/clipboard", () => ({ copyToClipboard: copyToClipboardMock }));
vi.mock("../../../utils/toast", () => ({ showToast: showToastMock, escapeHtml: (s: string) => s }));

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

const LATEST_ID = "uhCkkLATESTVERSIONAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OLDER_ID = "uhCkkOLDERVERSIONBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const TITLE = "Workshop payout";

function version(id: string, publishedAt: number) {
  return {
    id,
    title: TITLE,
    author: "uhCAkAUTHOR",
    execution_code: new Uint8Array(),
    agreement_definition_input: { type: "object", properties: {}, required: [] },
    runtime_input_signature: { type: "object", properties: {}, required: [] },
    output_signature: { type: "object", properties: {}, required: [] },
    one_time_run: false,
    aggregate_execution: false,
    tags: [{ Public: "" }],
    published_at: publishedAt,
  };
}

vi.mock("../../../services/components/agreement/agreement-service", () => ({
  agreementService: { getAgreement: vi.fn(async () => ({})) },
}));

vi.mock("../../../services/components/code-template-service", () => ({
  codeTemplateService: {
    getCodeTemplate: vi.fn(async () => ({
      code_template: version(LATEST_ID, 2),
      other_versions: [version(OLDER_ID, 1)],
    })),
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
    getDraftById: vi.fn(async () => undefined),
    getDraftByTitle: vi.fn(async () => undefined),
    getDrafts: vi.fn(async () => []),
    exCodeDrafts: { count: vi.fn(async () => 0) },
  },
}));

vi.mock("../../../lib/codemirror/lib", () => ({
  createCodeMirror: (_host: HTMLElement, options: { value?: string }) => {
    let value = options?.value ?? "";
    return {
      destroy: () => {},
      setValue: (next: string) => {
        value = next;
      },
      getValue: () => value,
    };
  },
}));

import "../dev-view";
import { getCopy } from "../../../copy/copy";
import { connect, settle } from "./connection-lifecycle";

const PUBLISHED_ROUTE = { activeTab: "templates", folder: "Public", templateId: LATEST_ID };

async function openPublishedTemplate(): Promise<any> {
  const el: any = document.createElement("dev-view");
  el.routeParams = PUBLISHED_ROUTE;
  document.body.appendChild(el);
  await connect(connState, el);
  const view = el.shadowRoot.querySelector("code-template");
  await settle(view);
  return view;
}

function copyIdButton(view: any): HTMLElement | null {
  return view.shadowRoot.querySelector('[data-testid="copy-template-id"]');
}

/** What the control shows: the tooltip's text and the icon inside the button. */
function feedback(view: any): { tooltip: string | null; icon: string | null } {
  const button = copyIdButton(view);
  return {
    tooltip: button?.closest("sl-tooltip")?.getAttribute("content") ?? null,
    icon: button?.querySelector("sl-icon")?.getAttribute("name") ?? null,
  };
}

async function clickCopyId(view: any): Promise<void> {
  copyIdButton(view)!.click();
  await settle(view);
}

/** happy-dom ships no canvas raster, and the view's identicons paint on one. */
function stubCanvas(): void {
  const context = new Proxy({} as CanvasRenderingContext2D, {
    get: () => () => undefined,
    set: () => true,
  });
  (HTMLCanvasElement.prototype as any).getContext = () => context;
}

beforeEach(() => {
  stubCanvas();
  connState.client = null;
  connState.myPubKeyB64 = null;
  copyToClipboardMock.mockReset().mockResolvedValue(true);
  showToastMock.mockReset();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("a published template's Copy ID", () => {
  it("is drawn in the name card's actions column", async () => {
    const view = await openPublishedTemplate();

    const card = view.shadowRoot.querySelector("unyt-template-name-card");
    const slot = card.shadowRoot.querySelector('slot[name="actions"]') as HTMLSlotElement | null;
    expect(slot).not.toBeNull();
    expect(slot!.assignedElements()).toContain(copyIdButton(view)!.closest("sl-tooltip"));
  });

  it("copies the template's ID, not its title, and confirms it", async () => {
    const view = await openPublishedTemplate();
    expect(feedback(view)).toEqual({ tooltip: getCopy("copy-id"), icon: "content_copy" });

    await clickCopyId(view);

    expect(copyToClipboardMock).toHaveBeenCalledTimes(1);
    expect(copyToClipboardMock).toHaveBeenCalledWith(LATEST_ID, expect.any(String));
    expect(feedback(view)).toEqual({ tooltip: getCopy("copied"), icon: "check" });
    expect(showToastMock).not.toHaveBeenCalled();
  });

  it("copies the ID of the version on screen once another is chosen", async () => {
    const view = await openPublishedTemplate();
    const rail = view.shadowRoot.querySelector("unyt-template-version-rail");
    (rail.shadowRoot.querySelectorAll(".version-item")[1] as HTMLElement).click();
    await settle(view);

    await clickCopyId(view);

    expect(copyToClipboardMock).toHaveBeenCalledWith(OLDER_ID, expect.any(String));
  });

  it("says the copy failed when the clipboard refused it, and confirms nothing", async () => {
    copyToClipboardMock.mockResolvedValue(false);
    const view = await openPublishedTemplate();

    await clickCopyId(view);

    expect(showToastMock).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "danger", message: getCopy("copy-failed") })
    );
    expect(feedback(view)).toEqual({ tooltip: getCopy("copy-id"), icon: "content_copy" });
  });

  it("is not offered while the template is being edited", async () => {
    const view = await openPublishedTemplate();

    view.editMode = true;
    await settle(view);

    const card = view.shadowRoot.querySelector("unyt-template-name-card");
    expect(card.shadowRoot.querySelector('slot[name="actions"]')).toBeNull();
    expect(copyIdButton(view)).toBeNull();
  });
});
