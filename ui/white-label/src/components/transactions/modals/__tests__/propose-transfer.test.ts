import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { createProposalMock, agentDataPresentMock } = vi.hoisted(() => ({
  createProposalMock: vi.fn(),
  agentDataPresentMock: vi.fn(),
}));

vi.mock("../../../../services/components/transaction-service", () => {
  class TransactionService {
    createProposal = createProposalMock;
    counterProposal = vi.fn();
  }
  return { TransactionService, transactionService: new TransactionService() };
});

vi.mock("../../../../services/client/connection-service", () => ({
  ConnectionService: class {},
  connectionService: {
    client: null,
    unytStore: {
      globalUnits: {
        get: () => ({
          status: "completed",
          value: [
            { index: 0, unit_symbol: "HF", unit_type: { MonetaryUnit: { precision: 2 } } },
            { index: 1, unit_symbol: "HOT", unit_type: { MonetaryUnit: { precision: 2 } } },
          ],
        }),
      },
      latestConversionSheet: { get: () => ({ status: "pending" }) },
      agentSettings: { get: () => ({ status: "completed", value: [{}] }) },
      contacts: { get: () => ({ status: "completed", value: [] }), refresh: async () => {} },
      ledger: { get: () => ({ status: "pending" }) },
      lanes: { get: () => ({ status: "pending" }) },
    },
  },
}));

vi.mock("../../../../services/components/global-definition-service", () => ({
  globalDefinitionService: { getCurrentGlobalDefinition: vi.fn().mockResolvedValue(null) },
}));

vi.mock("../../../../services/client/agent-status-service", async importActual => ({
  ...(await importActual<typeof import("../../../../services/client/agent-status-service")>()),
  statusService: { agentDataPresent: agentDataPresentMock },
}));

vi.mock("../../../../services/db/watched-transactions-db", () => ({
  watchedTransactionsDB: {
    watchItem: vi.fn().mockResolvedValue(undefined),
    isWatched: vi.fn().mockResolvedValue(false),
    getAllWatchedIds: vi.fn().mockResolvedValue([]),
    getEntry: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../../../../services/db/contacts-db", () => ({
  contactsDB: {
    readContacts: vi.fn().mockResolvedValue({ valueNetwork: undefined, contacts: [] }),
    getContacts: vi.fn().mockResolvedValue([]),
    getContact: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../../../../services/db/agent-settings-db", () => ({
  agentSettingsDB: {
    getSettings: vi.fn().mockResolvedValue({}),
    getName: vi.fn().mockResolvedValue(""),
  },
}));

import "../propose-transfer";
import { encodeHashToBase64 } from "@holochain/client";
import { contactsDB } from "../../../../services/db/contacts-db";
import { stubCanvasContext } from "../../../../__test-utils__/app-shell";

stubCanvasContext();

const CP_PUBKEY_B64 = encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(9)]));

async function settle(el: any) {
  await el.updateComplete;
  await new Promise(r => setTimeout(r, 0));
  await el.updateComplete;
}

async function openWithRecipient(pubkey: string): Promise<any> {
  const el: any = document.createElement("propose-transfer");
  document.body.appendChild(el);
  el.isOpen = true;
  await settle(el);
  el.transfers = [
    { amount: "5", unit: { index: 0, unit_symbol: "HF" }, type: "debit" },
    { amount: "5", unit: { index: 1, unit_symbol: "HOT" }, type: "credit" },
  ];
  const input = el.shadowRoot
    .querySelector("select-contact")
    .shadowRoot.querySelector('sl-input[slot="trigger"]');
  input.value = pubkey;
  input.dispatchEvent(new CustomEvent("sl-input"));
  await settle(el);
  return el;
}

beforeEach(() => {
  vi.mocked(contactsDB.readContacts).mockResolvedValue({ valueNetwork: undefined, contacts: [] });
  createProposalMock.mockReset().mockResolvedValue({ id: "prop-1" });
  agentDataPresentMock.mockReset();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("propose-transfer sends nothing to a recipient the network has not found", () => {
  it.each([
    ["the network does not hold", () => agentDataPresentMock.mockResolvedValue(false)],
    ["is still being looked up", () => agentDataPresentMock.mockReturnValue(new Promise(() => {}))],
  ])("Enter sends no proposal to a recipient that %s", async (_why, answer) => {
    answer();
    const el = await openWithRecipient(CP_PUBKEY_B64);

    await el.handleSubmit(new Event("submit"));

    expect(el.counterparty).toBe(CP_PUBKEY_B64);
    expect(createProposalMock).not.toHaveBeenCalled();
  });

  it("a contact saved just before the dialog closes does not come back when it reopens", async () => {
    agentDataPresentMock.mockResolvedValue(true);
    const el: any = document.createElement("propose-transfer");
    document.body.appendChild(el);
    el.isOpen = true;
    await settle(el);
    const reloads: Array<() => void> = [];
    vi.mocked(contactsDB.readContacts).mockImplementation(
      () =>
        new Promise(resolve =>
          reloads.push(() => resolve({ valueNetwork: undefined, contacts: [] }))
        )
    );

    document.dispatchEvent(
      new CustomEvent("contact-saved", { detail: { pubkey: CP_PUBKEY_B64, name: "Carol" } })
    );
    el.isOpen = false;
    await settle(el);
    el.isOpen = true;
    await settle(el);
    reloads.forEach(release => release());
    await settle(el);

    expect(el.counterparty).toBe("");
    expect(agentDataPresentMock).not.toHaveBeenCalled();
  });

  it("proposes to a recipient the network holds", async () => {
    agentDataPresentMock.mockResolvedValue(true);
    const el = await openWithRecipient(CP_PUBKEY_B64);

    await el.handleSubmit(new Event("submit"));

    expect(createProposalMock).toHaveBeenCalledWith(expect.anything(), CP_PUBKEY_B64, undefined);
  });
});
