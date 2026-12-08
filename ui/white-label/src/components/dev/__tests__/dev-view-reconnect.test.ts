import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * A reconnect nulls the connection client for seconds at a time and then hands the Build
 * Panel a new one. Both halves of that used to reset the screen: the route task re-ran on
 * the new object, and the render gate read the missing one as "still loading" and returned
 * the loading dots, which takes the open detail view out of the DOM. Either one drops a
 * person out of an edit they are part-way through.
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

/**
 * Fetching an agreement is a zome call, so it is deliberately left pending until the test
 * resolves it: that is the window in which the route task has already reset `navPath` and
 * the detail view is out of the DOM.
 */
const pendingFetches: ((value: unknown) => void)[] = [];
const getAgreement = vi.fn(
  () => new Promise(resolve => pendingFetches.push(resolve as (value: unknown) => void))
);

function completeFetch(): void {
  const resolve = pendingFetches.shift();
  expect(resolve).toBeTruthy();
  resolve!({
    smart_agreement: { id: "a1", title: "Rideshare terms", published_at: 2 },
    other_versions: [],
  });
}

vi.mock("../../../services/components/agreement/agreement-service", () => ({
  agreementService: { getAgreement: () => getAgreement() },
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
    getDrafts: vi.fn(async () => []),
    getDraftById: vi.fn(async () => undefined),
    exCodeDrafts: { count: vi.fn(async () => 0) },
  },
}));

// The detail views are proven in their own suites; here they only need to be findable in
// the DOM, so their modules stay unregistered and they render as inert elements.
vi.mock("../agreement-view", () => ({}));
vi.mock("../code-template", () => ({}));

import "../dev-view";
import { BUILD_PANEL_ACTIONS_EVENT } from "../build-ui/header-actions";
import { connect, dropClient, endSession, replacementClient, settle } from "./connection-lifecycle";

const AGREEMENT_ROUTE = { activeTab: "agreements", folder: "Public", agreementId: "a1" };
const LOADED_PATH = ["Home", "Public", "Agreements", "Rideshare terms"];

async function mountOnAgreement(): Promise<any> {
  const el: any = document.createElement("dev-view");
  el.routeParams = AGREEMENT_ROUTE;
  document.body.appendChild(el);
  await settle(el);
  return el;
}

async function mountLoaded(): Promise<any> {
  const el = await mountOnAgreement();
  await connect(connState, el);
  completeFetch();
  await settle(el);
  return el;
}

function detailElement(el: any): Element | null {
  return el.shadowRoot?.querySelector("agreement-view") ?? null;
}

beforeEach(() => {
  getAgreement.mockClear();
  pendingFetches.length = 0;
  connState.client = null;
  connState.myPubKeyB64 = null;
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("dev-view through a reconnect", () => {
  it("keeps the open detail view while the client is gone", async () => {
    const el = await mountLoaded();
    const openDetail = detailElement(el);
    expect(openDetail).toBeTruthy();

    await dropClient(connState, el);

    expect(detailElement(el)).toBe(openDetail);
    expect(el.navPath).toEqual(LOADED_PATH);
  });

  it("keeps it when the replacement client arrives", async () => {
    const el = await mountLoaded();
    const openDetail = detailElement(el);

    const actions = [{ id: "save", label: "Save", onClick: () => {} }];
    el.dispatchEvent(new CustomEvent(BUILD_PANEL_ACTIONS_EVENT, { detail: { actions } }));
    await settle(el);

    await dropClient(connState, el);
    await connect(connState, el, replacementClient);

    expect(detailElement(el)).toBe(openDetail);
    expect((openDetail as any).client).toBe(replacementClient);
    expect(el.navPath).toEqual(LOADED_PATH);
    expect(el._detailHeaderActions).toBe(actions);
    expect(getAgreement).toHaveBeenCalledTimes(1);
  });

  it("loads the route when the first connection arrives", async () => {
    const el = await mountOnAgreement();
    expect(getAgreement).not.toHaveBeenCalled();
    expect(el.navPath).toEqual(["Home", "System"]);

    await connect(connState, el);
    completeFetch();
    await settle(el);

    expect(getAgreement).toHaveBeenCalledTimes(1);
    expect(el.navPath).toEqual(LOADED_PATH);
    expect(detailElement(el)).toBeTruthy();
  });

  it("reloads the route when the session changes under the same agent key", async () => {
    const el = await mountLoaded();
    expect(getAgreement).toHaveBeenCalledTimes(1);

    await endSession(connState, el);
    await connect(connState, el, replacementClient);
    completeFetch();
    await settle(el);

    expect(getAgreement).toHaveBeenCalledTimes(2);
    expect(el.navPath).toEqual(LOADED_PATH);
  });
});
