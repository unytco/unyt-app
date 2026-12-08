import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { encodeHashToBase64 } from "@holochain/client";

const MY_KEY = new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]);
const OTHER = "uhCAk" + "o".repeat(48);

const { connection, getCodeTemplateSimple, executeRave, copyToClipboard, agreements } = vi.hoisted(
  () => {
    const agreements: { value: unknown[] } = { value: [] };
    const completed = (value: unknown) => ({ get: () => ({ status: "completed", value }) });
    return {
      agreements,
      connection: {
        enqueueZomeCall: vi.fn(),
        client: { myPubKey: new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]) },
        unytStore: {
          laneAgreements: completed([]),
          publicAgreements: { get: () => ({ status: "completed", value: agreements.value }) },
          privateAgreements: completed([]),
          globalUnits: completed([]),
          lanes: completed([]),
          agentSettings: completed([]),
        },
      },
      getCodeTemplateSimple: vi.fn(),
      executeRave: vi.fn(),
      copyToClipboard: vi.fn(async (_text: string, _context?: string) => true),
    };
  }
);

vi.mock("../../../../services", () => ({ connectionService: connection }));

vi.mock("../../../../services/components/transaction-service", () => ({
  transactionService: {
    executeRave,
    createParkedSpend: vi.fn(),
    acceptPayingParkedInvoice: vi.fn(),
    getStatus: vi.fn(async () => ({ status: "ActiveAgreement" })),
    invalidateTransactionCache: vi.fn(),
  },
}));

vi.mock("../../../../services/components/code-template-service", () => ({
  codeTemplateService: { getCodeTemplateSimple },
}));

vi.mock("../../../../services/db/agent-settings-db", () => ({
  agentSettingsDB: { getSettings: async () => ({}), getName: async () => "" },
}));

vi.mock("../../../../utils/clipboard", () => ({ copyToClipboard }));
vi.mock("../../../../utils/toast", () => ({ showToast: vi.fn(), escapeHtml: (s: string) => s }));

import "../agreement-actions";
import "../act-on-agreement";
import "../../../identicon/identicon-component";
import { getCopy } from "../../../../copy/copy";
import { stubCanvasContext } from "../../../../__test-utils__/app-shell";
import { settle } from "../../../../__test-utils__/settle";

stubCanvasContext();

const role = (ct_role_id: string, qualification: unknown) => ({
  ct_role_id,
  display_name: ct_role_id,
  description: "",
  qualification,
});

const agreement = {
  id: "uhCkk_agreement",
  title: "Rides",
  version: 1,
  published_at: 1_760_000_000_000_000,
  tags: [],
  code_template_id: "uhCkk_template",
  executor_rules: { AuthorizedExecutor: OTHER },
  roles: [
    role("requestor", "Any"),
    role("guest", { Any: null }),
    role("member", { Authorized: [encodeHashToBase64(MY_KEY)] }),
    role("stranger", { Authorized: [OTHER] }),
    role("vetted", "KYC"),
  ],
  input_rules: [
    { name: "role", instruction: { ProvidedBy: "requestor" } },
    { name: "request", instruction: { ProvidedBy: "requestor" } },
  ],
};

const TEMPLATE = {
  agreement_definition_input: {
    type: "object",
    properties: {
      expected_roles: {
        type: "array",
        items: [{ const: { id: "requestor", parked_link_type: { ParkedData: true } } }],
      },
    },
    required: [],
  },
  runtime_input_signature: { type: "object", properties: {}, required: [] },
};

async function openMenu(): Promise<any> {
  const menu: any = document.createElement("agreement-actions");
  menu.client = connection.client;
  menu.isOpen = true;
  document.body.appendChild(menu);
  await settle(menu);
  return menu;
}

const roleButtons = (menu: any): HTMLElement[] =>
  [...menu.shadowRoot.querySelectorAll(".interact-buttons-column sl-button")] as HTMLElement[];

describe("the Agreements menu", () => {
  beforeEach(() => {
    agreements.value = [[agreement]];
    getCodeTemplateSimple.mockResolvedValue(TEMPLATE);
    connection.enqueueZomeCall.mockResolvedValue(undefined);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("copies an agreement's ID from its row", async () => {
    const menu = await openMenu();
    const icon: any = menu.shadowRoot.querySelector("tbody identicon-component");
    await settle(icon);

    expect(icon.shadowRoot.querySelector(".identicon-wrapper").getAttribute("title")).toBe(
      getCopy("copy-id")
    );
    icon.shadowRoot.querySelector("canvas").click();
    await settle(icon);

    expect(copyToClipboard).toHaveBeenCalledWith(agreement.id, expect.any(String));
  });

  it("offers only the roles the person can act in", async () => {
    const menu = await openMenu();

    expect(roleButtons(menu).map(button => button.textContent?.trim())).toEqual([
      "requestor",
      "guest",
      "member",
    ]);
  });

  it("sends an input named role under that name, as the role the person picked", async () => {
    agreements.value = [[{ ...agreement, roles: [role("requestor", "Any")] }]];
    const menu = await openMenu();
    const form: any = document.createElement("act-on-agreement");
    document.body.appendChild(form);
    menu.addEventListener("act-on-agreement", (e: CustomEvent) => {
      form.currentActOn = e.detail;
      form.isOpen = true;
    });

    roleButtons(menu)[0]!.click();
    await settle(form);
    await settle(form);
    for (const [name, value] of [
      ["role", "executor"],
      ["request", "ride"],
    ]) {
      const field = form.shadowRoot.querySelector(`form [name="${name}"]`);
      field.value = value;
      field.dispatchEvent(new Event("sl-input"));
    }
    await settle(form);
    form.shadowRoot.querySelector('[slot="footer"] sl-button[variant="primary"]').click();
    await vi.waitFor(() => expect(connection.enqueueZomeCall).toHaveBeenCalled());

    expect(executeRave).not.toHaveBeenCalled();
    const [{ fn_name, payload }] = connection.enqueueZomeCall.mock.calls[0]!;
    expect(fn_name).toBe("create_parked_link");
    expect(payload.ea_id).toBe(agreement.id);
    expect(payload.parked_link_type.ParkedData[0]).toEqual({
      ct_role_id: "requestor",
      amount: null,
      payload: { role: "executor", request: "ride" },
    });
  });
});
