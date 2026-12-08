import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The transfer-in toast is the whole message the user gets when a bridge step
 * fails: the alert body is its only content. It was fed the DETAILS half of the
 * [message, details] tuple, which every error rendered as "{}".
 */

vi.mock("../../../../services/client/connection-service", () => ({
  ConnectionService: class {},
  connectionService: {
    client: { myPubKey: new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]) },
    get myPubKeyB64() {
      return "uhCAk_me";
    },
    unytStore: {
      lanes: { get: () => ({ status: "completed", value: [] }) },
      ledger: { get: () => ({ status: "pending" }) },
      globalUnits: { get: () => ({ status: "completed", value: [] }) },
      latestConversionSheet: { get: () => ({ status: "pending" }) },
      agentSettings: { get: () => ({ status: "completed", value: [{}] }) },
      contacts: { get: () => ({ status: "completed", value: [] }), refresh: async () => {} },
    },
  },
}));

vi.mock("../../../../services/components/global-definition-service", () => ({
  globalDefinitionService: { getCurrentGlobalDefinition: vi.fn(async () => null) },
}));

vi.mock("../../../../services/components/agreement/agreement-service", () => ({
  agreementService: {
    getAgreementSimple: vi.fn(async () => null),
    getAgreements: vi.fn(async () => []),
  },
}));

vi.mock("../../../../services/components/code-template-service", () => ({
  codeTemplateService: { getCodeTemplateSimple: vi.fn(async () => null) },
}));

vi.mock("../../../../services/components/transaction-service", () => ({
  transactionService: {
    createParkedSpend: vi.fn(),
    getHistorySafe: vi.fn(async () => ({ items: [] })),
  },
}));

vi.mock("../../../../services/db/watched-transactions-db", () => ({
  watchedTransactionsDB: { watchItem: vi.fn(), isWatched: vi.fn().mockResolvedValue(false) },
}));

vi.mock("../../../../services/db/contacts-db", () => ({
  contactsDB: {
    getContacts: vi.fn().mockResolvedValue([]),
    getContact: vi.fn().mockResolvedValue(undefined),
    addContact: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../../../../services/db/agent-settings-db", () => ({
  agentSettingsDB: {
    getSettings: vi.fn().mockResolvedValue({}),
    getName: vi.fn().mockResolvedValue(""),
    setName: vi.fn().mockResolvedValue(undefined),
  },
}));

import "../transfer-in";
import { extractErrorMessage } from "../../../../utils/formatters";

// happy-dom has no canvas 2D context; <select-contact>'s identicon children paint onto one.
const canvasCtxStub: any = new Proxy(
  {},
  {
    get: (target: any, prop: string | symbol) => {
      if (prop === "then") return undefined;
      return (target[prop] ??= () => canvasCtxStub);
    },
    set: () => true,
  }
);
(globalThis.HTMLCanvasElement.prototype as any).getContext = () => canvasCtxStub;

// transfer-in registers <sl-dialog>, whose open runs the Web Animations API happy-dom lacks.
(globalThis.Element.prototype as any).getAnimations = () => [];
(globalThis.Element.prototype as any).animate = () => ({
  addEventListener: (_type: string, listener: () => void) => listener(),
  cancel: () => {},
});

async function mount(): Promise<any> {
  const el: any = document.createElement("transfer-in");
  document.body.appendChild(el);
  await el.updateComplete;
  el.isOpen = true;
  await el.updateComplete;
  return el;
}

function toastText(el: any): string {
  return el.shadowRoot?.querySelector("sl-alert")?.textContent?.trim() ?? "";
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("transfer-in toast", () => {
  it("shows the human message, not the error detail", async () => {
    const el = await mount();
    const thrown = new Error('Guest(\\"insufficient funds for the bridge\\")');
    const [message, details] = extractErrorMessage(thrown) as [string, string];

    el.showToast("error", extractErrorMessage(thrown));
    await el.updateComplete;

    const shown = toastText(el);
    expect(shown).toContain(message);
    expect(shown).not.toBe(details);
    expect(shown).not.toContain("{}");
  });

  it("shows a plain string message unchanged", async () => {
    const el = await mount();

    el.showToast("error", "No bridging agreement selected");
    await el.updateComplete;

    expect(toastText(el)).toContain("No bridging agreement selected");
  });

  it("falls back when there is no message at all", async () => {
    const el = await mount();

    el.showToast("error", false);
    await el.updateComplete;

    expect(toastText(el)).toContain("An error occurred");
  });
});
