import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { enqueueZomeCall, createParkedSpend, getCodeTemplateSimple, getStatus } = vi.hoisted(() => ({
  enqueueZomeCall: vi.fn(),
  createParkedSpend: vi.fn(),
  getCodeTemplateSimple: vi.fn(),
  getStatus: vi.fn(),
}));

vi.mock("../../../../services", () => ({
  connectionService: {
    client: { myPubKey: new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]) },
    enqueueZomeCall,
  },
  statusService: { agentDataPresent: async () => true },
  toAgentPresence: (result: unknown) => (result === true ? "present" : "unknown"),
}));

vi.mock("../../../../services/components/transaction-service", () => ({
  transactionService: {
    createParkedSpend,
    executeRave: vi.fn(),
    acceptPayingParkedInvoice: vi.fn(),
    getStatus,
    invalidateTransactionCache: vi.fn(),
  },
}));

vi.mock("../../../../services/components/code-template-service", () => ({
  codeTemplateService: { getCodeTemplateSimple },
}));

// The amount input reads the global definition for its fee preview.
vi.mock("../../../../services/components/global-definition-service", () => ({
  globalDefinitionService: { getCurrentGlobalDefinition: vi.fn().mockResolvedValue(null) },
}));

vi.mock("../../../../services/db/contacts-db", () => ({
  contactsDB: {
    readContacts: vi.fn().mockResolvedValue({ valueNetwork: undefined, contacts: [] }),
    getContacts: vi.fn().mockResolvedValue([]),
    getContact: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../../../../services/db/agent-settings-db", () => ({
  agentSettingsDB: { getSettings: async () => ({}), getName: async () => "" },
}));

import "../act-on-agreement";
import { getCopy } from "../../../../copy/copy";
import { transactionService } from "../../../../services/components/transaction-service";
import type { AgreementPrefill } from "../../../../services/deep-link-agreement";
import type { EARole } from "../../../../types/agreement";
import type { UnitDetail } from "../../../../types/lane";
import { contactsDB } from "../../../../services/db/contacts-db";
import { stubCanvasContext } from "../../../../__test-utils__/app-shell";

stubCanvasContext();

const EXECUTOR = "uhCAk_executor";

const TEMPLATE = {
  agreement_definition_input: {
    type: "object",
    properties: {
      expected_roles: {
        type: "array",
        items: [
          { const: { id: "withdrawer", parked_link_type: "ParkedSpendBalance" } },
          { const: { id: "requestor", parked_link_type: { ParkedData: true } } },
          { const: { id: "spender", parked_link_type: { ParkedData: false } } },
        ],
      },
    },
    required: [],
  },
  runtime_input_signature: {
    type: "object",
    properties: {
      inputs: {
        type: "object",
        properties: {
          seats: { type: "number" },
          flag: { type: "boolean" },
          terms: { type: "object" },
        },
      },
    },
    required: [],
  },
};

const agreement = {
  id: "uhCkk_agreement",
  title: "Bridge",
  code_template_id: "uhCkk_template",
  executor_rules: { AuthorizedExecutor: EXECUTOR },
  input_rules: [
    { name: "withdrawer_allocations", instruction: { ProvidedBy: "withdrawer" } },
    { name: "withdraw_to_address", instruction: { ProvidedBy: "withdrawer" } },
    { name: "request", instruction: { ProvidedBy: "requestor" } },
    { name: "seats", instruction: { ProvidedBy: "requestor" } },
    { name: "spender_allocations", instruction: { ProvidedBy: "spender" } },
  ],
  roles: [],
};

async function open(role: string, inUse: object = agreement) {
  const el: any = document.createElement("act-on-agreement");
  document.body.appendChild(el);
  el.currentActOn = { agreement: inUse, role };
  el.isOpen = true;
  await settle(el);
  const submitted = vi.fn();
  el.addEventListener("agreement-act-submitted", submitted);
  return { el, submitted };
}

async function settle(el: any) {
  await el.updateComplete;
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
  else await new Promise(r => setTimeout(r, 0));
  await el.updateComplete;
}

async function fill(el: any, values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) {
    const field = el.shadowRoot.querySelector(`form [name="${name}"]`);
    field.value = value;
    field.dispatchEvent(new Event("sl-input"));
  }
  await settle(el);
}

async function actAs(role: string, values: Record<string, string> = {}) {
  const opened = await open(role);
  await fill(opened.el, values);
  await opened.el.handleSubmit();
  await opened.el.updateComplete;
  return opened;
}

const parkedLinkWrites = () =>
  enqueueZomeCall.mock.calls
    .map(([call]) => call)
    .filter(call => call.fn_name === "create_parked_link")
    .map(call => call.payload);

const consumedFlags = () => parkedLinkWrites().map(write => write.parked_link_type.ParkedData[1]);

const query = (el: any, selector: string) => el.shadowRoot.querySelector(selector);
const amountInputs = (el: any) => el.shadowRoot.querySelectorAll("multi-amount-unit-input");
const submitButton = (el: any) => query(el, '[slot="footer"] sl-button[variant="primary"]');
const unreadable = (el: any) => query(el, '[data-testid="code-template-unreadable"]');

function typeAmount(input: Element, amount: string) {
  const [row] = (input as any).amounts;
  input.dispatchEvent(
    new CustomEvent("amounts-change", {
      detail: { amounts: [{ ...row, amount, unit: { index: 1 } }] },
    })
  );
}

function pressEnter(target: Element): KeyboardEvent {
  const enter = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    composed: true,
    cancelable: true,
  });
  target.dispatchEvent(enter);
  return enter;
}

describe("act-on-agreement parks each role as its code template declares", () => {
  beforeEach(() => {
    getCodeTemplateSimple.mockResolvedValue(TEMPLATE);
    getStatus.mockResolvedValue({ status: "ActiveAgreement" });
    enqueueZomeCall.mockResolvedValue(undefined);
    createParkedSpend.mockResolvedValue("uhCkk_parked");
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("parks a spend for a withdrawer its template declares a spend", async () => {
    const { el, submitted } = await open("withdrawer");
    await fill(el, { withdraw_to_address: "0xabc" });
    typeAmount(amountInputs(el)[0], "5");
    await el.handleSubmit();

    expect(createParkedSpend).toHaveBeenCalledWith(
      agreement.id,
      EXECUTOR,
      "withdrawer",
      { "1": "5" },
      { withdraw_to_address: "0xabc" }
    );
    expect(parkedLinkWrites()).toEqual([]);
    expect(submitted).toHaveBeenCalledOnce();
  });

  it("asks a withdrawer declared as a spend for the amount, and spends it", async () => {
    const { el } = await open("withdrawer");
    await fill(el, { withdraw_to_address: "0xabc" });

    expect(amountInputs(el)).toHaveLength(1);
    expect(query(el, 'sl-input[name="withdrawer_allocations"]')).toBeNull();

    amountInputs(el)[0].dispatchEvent(
      new CustomEvent("amounts-change", {
        detail: { amounts: [{ amount: "7", unit: { index: 1 }, type: "credit" }] },
      })
    );
    await el.handleSubmit();

    expect(createParkedSpend).toHaveBeenCalledWith(
      agreement.id,
      EXECUTOR,
      "withdrawer",
      { "1": "7" },
      { withdraw_to_address: "0xabc" }
    );
  });

  it("holds a spend until it has an amount", async () => {
    const { el, submitted } = await open("withdrawer");
    await fill(el, { withdraw_to_address: "0xabc" });

    expect(submitButton(el).hasAttribute("disabled")).toBe(true);
    await el.handleSubmit();

    expect(createParkedSpend).not.toHaveBeenCalled();
    expect(submitted).not.toHaveBeenCalled();
    expect(el.toastMessage?.[0]).toBe(getCopy("spend-amount-required"));
  });

  it("asks a spender role declared as data for no spend amount", async () => {
    const { el } = await open("spender");

    expect(amountInputs(el)).toHaveLength(0);
    expect(query(el, 'sl-input[name="spender_allocations"]')).not.toBeNull();
  });

  it("parks typed data flagged consumed for a role its template declares consumed data", async () => {
    const { submitted } = await actAs("requestor", { request: "ride", seats: "3" });

    expect(createParkedSpend).not.toHaveBeenCalled();
    expect(parkedLinkWrites()).toEqual([
      {
        ea_id: agreement.id,
        executor: EXECUTOR,
        parked_link_type: {
          ParkedData: [
            {
              ct_role_id: "requestor",
              amount: null,
              payload: { request: "ride", seats: 3 },
            },
            true,
          ],
        },
      },
    ]);
    expect(submitted).toHaveBeenCalledOnce();
  });

  it("parks data for a spender role its template declares data", async () => {
    await actAs("spender", { spender_allocations: "note" });

    expect(createParkedSpend).not.toHaveBeenCalled();
    expect(consumedFlags()).toEqual([false]);
  });

  it("parks reusable data for a role its template does not declare, as the executor files it", async () => {
    await actAs("observer");

    expect(createParkedSpend).not.toHaveBeenCalled();
    expect(consumedFlags()).toEqual([false]);
  });

  it("writes once when submitted again while the first submit runs", async () => {
    const { el } = await open("withdrawer");
    await fill(el, { withdraw_to_address: "0xabc" });
    typeAmount(amountInputs(el)[0], "5");

    await Promise.all([el.handleSubmit(), el.handleSubmit()]);

    expect(createParkedSpend).toHaveBeenCalledOnce();
  });

  it("reads the template when the agreement changes, and not as the form is filled in", async () => {
    const { el } = await open("requestor");
    const reads = getCodeTemplateSimple.mock.calls.length;

    await fill(el, { request: "ride" });

    expect(el.inputs.get("request")).toBe("ride");
    expect(getCodeTemplateSimple.mock.calls.length).toBe(reads);

    el.currentActOn = {
      agreement: { ...agreement, code_template_id: "uhCkk_other" },
      role: "requestor",
    };
    await settle(el);

    expect(getCodeTemplateSimple.mock.calls.length).toBe(reads + 1);
    expect(getCodeTemplateSimple).toHaveBeenLastCalledWith("uhCkk_other");
  });

  it("drops a read that lands after the agreement changed", async () => {
    let landFirstRead: (template: unknown) => void = () => {};
    let landSecondRead: (template: unknown) => void = () => {};
    getCodeTemplateSimple.mockImplementation((id: string) =>
      id === agreement.code_template_id
        ? new Promise(resolve => (landFirstRead = resolve))
        : new Promise(resolve => (landSecondRead = resolve))
    );
    const { el } = await open("withdrawer");

    el.currentActOn = {
      agreement: { ...agreement, code_template_id: "uhCkk_other" },
      role: "withdrawer",
    };
    await settle(el);
    landFirstRead(TEMPLATE);
    await settle(el);

    expect(el.codeTemplate).toBeNull();
    expect(query(el, ".loading-container")).not.toBeNull();

    landSecondRead({ ...TEMPLATE, title: "other" });
    await settle(el);

    expect(el.codeTemplate.title).toBe("other");
  });

  it("clears the previous agreement's error when the agreement changes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    getCodeTemplateSimple.mockRejectedValue(new Error("Request timed out"));
    const { el } = await open("withdrawer");
    expect(unreadable(el)).not.toBeNull();
    getCodeTemplateSimple.mockReturnValue(new Promise(() => {}));

    el.currentActOn = {
      agreement: { ...agreement, code_template_id: "uhCkk_other" },
      role: "withdrawer",
    };
    await settle(el);

    expect(unreadable(el)).toBeNull();
    expect(query(el, ".loading-container")).not.toBeNull();
  });

  it("holds Submit while a changed agreement's template is read", async () => {
    const { el } = await open("withdrawer");
    await fill(el, { withdraw_to_address: "0xabc" });
    typeAmount(amountInputs(el)[0], "5");
    getCodeTemplateSimple.mockReturnValue(new Promise(() => {}));

    el.currentActOn = {
      ...el.currentActOn,
      agreement: { ...agreement, code_template_id: "uhCkk_other" },
    };
    await settle(el);

    expect(submitButton(el).hasAttribute("disabled")).toBe(true);
    await el.handleSubmit();
    expect(createParkedSpend).not.toHaveBeenCalled();
  });

  it("drops a failed read that lands after the agreement changed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let failFirstRead: (error: Error) => void = () => {};
    getCodeTemplateSimple.mockImplementation((id: string) =>
      id === agreement.code_template_id
        ? new Promise((_, reject) => (failFirstRead = reject))
        : Promise.resolve(TEMPLATE)
    );
    const { el } = await open("withdrawer");

    el.currentActOn = {
      agreement: { ...agreement, code_template_id: "uhCkk_other" },
      role: "withdrawer",
    };
    await settle(el);
    failFirstRead(new Error("Request timed out"));
    await settle(el);

    expect(unreadable(el)).toBeNull();
    expect(el.codeTemplate).not.toBeNull();
  });

  it("says so at open when the template cannot be read, and holds Submit until a retry reads it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    getCodeTemplateSimple.mockRejectedValue(new Error("Request timed out"));

    const { el, submitted } = await open("requestor");

    expect(unreadable(el)?.textContent).toContain(getCopy("code-template-unreadable"));
    expect(unreadable(el)?.textContent).toContain("Request timed out");
    expect(unreadable(el)?.textContent).not.toContain("Error: Request timed out");
    expect(query(el, "form")).toBeNull();
    expect(submitButton(el).hasAttribute("disabled")).toBe(true);
    await el.handleSubmit();
    expect(parkedLinkWrites()).toEqual([]);
    expect(submitted).not.toHaveBeenCalled();

    const retry = unreadable(el).querySelector("sl-button");
    expect(pressEnter(retry).defaultPrevented).toBe(false);

    let landRetry: (template: unknown) => void = () => {};
    getCodeTemplateSimple.mockReturnValue(new Promise(resolve => (landRetry = resolve)));
    retry.dispatchEvent(new Event("click"));
    await settle(el);

    expect(unreadable(el)?.querySelector("sl-button")).toBe(retry);
    expect(retry.hasAttribute("loading")).toBe(true);

    const focused = vi.spyOn(HTMLElement.prototype, "focus");
    landRetry(TEMPLATE);
    await settle(el);

    expect(unreadable(el)).toBeNull();
    expect(focused.mock.contexts).toContain(query(el, 'sl-input[name="request"]'));
    expect(submitButton(el).hasAttribute("disabled")).toBe(false);
    expect(pressEnter(document.body).defaultPrevented).toBe(true);
    await settle(el);
    expect(consumedFlags()).toEqual([true]);
    expect(submitted).toHaveBeenCalledOnce();
  });

  it("shows no fields and holds Submit while the template is read", async () => {
    let landRead: (template: unknown) => void = () => {};
    getCodeTemplateSimple.mockReturnValue(new Promise(resolve => (landRead = resolve)));

    const { el } = await open("withdrawer");

    expect(query(el, ".loading-container")).not.toBeNull();
    expect(query(el, '[role="status"]').textContent).toContain(getCopy("loading"));
    expect(query(el, '[role="status"] sl-spinner').getAttribute("aria-hidden")).toBe("true");
    expect(query(el, "form")).toBeNull();
    expect(submitButton(el).hasAttribute("disabled")).toBe(true);
    expect(submitButton(el).hasAttribute("loading")).toBe(true);
    expect(unreadable(el)).toBeNull();
    await el.handleSubmit();
    expect(createParkedSpend).not.toHaveBeenCalled();

    landRead(TEMPLATE);
    await settle(el);

    expect(query(el, ".loading-container")).toBeNull();
    expect(query(el, '[role="status"]').textContent.trim()).toBe("");
    expect(amountInputs(el)).toHaveLength(1);
    expect(query(el, 'sl-input[name="withdrawer_allocations"]')).toBeNull();
  });

  it("keeps focus in the form when a retry reveals only a spend amount", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    getCodeTemplateSimple.mockRejectedValue(new Error("Request timed out"));
    const { el } = await open("withdrawer");
    el.currentActOn = {
      ...el.currentActOn,
      agreement: { ...agreement, input_rules: agreement.input_rules.slice(0, 1) },
    };
    await settle(el);
    getCodeTemplateSimple.mockResolvedValue(TEMPLATE);
    const focused = vi.spyOn(HTMLElement.prototype, "focus");

    unreadable(el).querySelector("sl-button").dispatchEvent(new Event("click"));
    await settle(el);

    // happy-dom hands out a form through a Proxy, so the form is matched by tag, not identity.
    expect(focused.mock.contexts.map((target: any) => target.tagName)).toEqual(["FORM"]);
  });

  it("says so at open when the read finds no template", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    getCodeTemplateSimple.mockResolvedValue(null);

    const { el } = await open("requestor");

    expect(unreadable(el)?.textContent).toContain(getCopy("code-template-unreadable"));
    expect(submitButton(el).hasAttribute("disabled")).toBe(true);
  });
});

describe("act-on-agreement sends what the DNA reads", () => {
  beforeEach(() => {
    vi.mocked(contactsDB.readContacts).mockResolvedValue({ valueNetwork: undefined, contacts: [] });
    getCodeTemplateSimple.mockResolvedValue(TEMPLATE);
    getStatus.mockResolvedValue({ status: "ActiveAgreement" });
    enqueueZomeCall.mockResolvedValue(undefined);
    createParkedSpend.mockResolvedValue("uhCkk_parked");
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("parks a spend typed into its amount field as a positive amount the spender pays", async () => {
    const { el } = await open("withdrawer");
    await fill(el, { withdraw_to_address: "0xabc" });
    const [input] = amountInputs(el);

    typeAmount(input, "7");
    await el.handleSubmit();

    expect(createParkedSpend).toHaveBeenCalledWith(
      agreement.id,
      EXECUTOR,
      "withdrawer",
      { "1": "7" },
      { withdraw_to_address: "0xabc" }
    );
    expect(input.visibleSections).toBe("debit");
  });

  it.each(["-7", "1e3"])("holds a spend typed as %s, which it cannot send", async amount => {
    const { el } = await open("withdrawer");
    await fill(el, { withdraw_to_address: "0xabc" });

    typeAmount(amountInputs(el)[0], amount);
    await settle(el);

    expect(submitButton(el).hasAttribute("disabled")).toBe(true);
  });

  it("holds Submit while a row has an amount but no unit, rather than send the other rows", async () => {
    const { el } = await open("withdrawer");
    await fill(el, { withdraw_to_address: "0xabc" });
    amountInputs(el)[0].dispatchEvent(
      new CustomEvent("amounts-change", {
        detail: {
          amounts: [
            { amount: "5", unit: null, type: "debit" },
            { amount: "3", unit: { index: 1 }, type: "debit" },
          ],
        },
      })
    );
    await settle(el);

    expect(submitButton(el).hasAttribute("disabled")).toBe(true);
  });

  it("parks an invoice typed into its amount field as a positive amount the requestor is paid", async () => {
    const invoicing = {
      ...agreement,
      input_rules: [
        ...agreement.input_rules,
        { name: "requestor_allocations_invoice", instruction: { ProvidedBy: "requestor" } },
      ],
    };
    const { el } = await open("requestor", invoicing);
    const [input] = amountInputs(el);

    typeAmount(input, "7");
    await el.handleSubmit();

    expect(parkedLinkWrites()[0].parked_link_type.ParkedData[0].amount).toEqual({ "1": "7" });
    expect(input.visibleSections).toBe("credit");
    expect(input.amounts[0].type).toBe("credit");
  });

  it("writes the agreement, amount and inputs on screen at Submit, though the dialog closes during it", async () => {
    const { el } = await open("withdrawer");
    await fill(el, { withdraw_to_address: "0xabc" });
    typeAmount(amountInputs(el)[0], "5");
    await settle(el);

    const submitting = el.handleSubmit();
    el._handleDialogClose();
    await submitting;

    expect(createParkedSpend).toHaveBeenCalledWith(
      agreement.id,
      EXECUTOR,
      "withdrawer",
      { "1": "5" },
      { withdraw_to_address: "0xabc" }
    );
  });

  const linksToExecute = (ids: string[]) => ({
    id: "uhCkk_links",
    tx_type: "GroupedParked",
    amount: {},
    details: {
      GroupedParked: {
        attached_transactions: ids.map(id => ({
          id,
          tx_type: "Parked",
          amount: { "0": "1" },
          timestamp: 1_760_000_000_000_000,
          creator: EXECUTOR,
          details: { Parked: { ea_id: agreement.id, executor: EXECUTOR, attached_payload: null } },
        })),
        required_action: "Execute",
      },
    },
  });

  it("holds Execute while no link is ticked, since an empty list runs every link", async () => {
    const el: any = document.createElement("act-on-agreement");
    document.body.appendChild(el);
    el.currentInteraction = linksToExecute(["uhCkk_link"]);
    el.currentActOn = { agreement, role: "executor" };
    el.isOpen = true;
    await settle(el);
    const list = query(el, "grouped-parked-dropdown").shadowRoot;
    list.querySelector(".dropdown-trigger").click();
    await settle(el);

    list.querySelector(".transaction-item sl-checkbox").dispatchEvent(new CustomEvent("sl-change"));
    await settle(el);

    expect(submitButton(el).hasAttribute("disabled")).toBe(true);
    await el.handleSubmit();
    expect(transactionService.executeRave).not.toHaveBeenCalled();
  });

  it("runs every link to it when opened from its actions, whatever links were shown before", async () => {
    const el: any = document.createElement("act-on-agreement");
    document.body.appendChild(el);
    el.currentInteraction = linksToExecute(["uhCkk_other_agreements_link"]);
    await settle(el);
    el.currentInteraction = null;
    el.currentActOn = { agreement, role: "executor" };
    el.isOpen = true;
    await settle(el);

    await el.handleSubmit();

    expect(transactionService.executeRave).toHaveBeenCalledWith(agreement.id, {}, [], undefined);
  });

  it.each([
    ["ExecutorProvided", { type: "object" }, false],
    // The signature the HOT bridge template ships for its coupons.
    ["ExecutorProvidedPerLink", { type: "array", items: { type: "string" } }, true],
  ])(
    "asks the executor for an input its agreement leaves %s, and runs it with the object typed",
    async (instruction, coupons, aggregate_execution) => {
      getCodeTemplateSimple.mockResolvedValue({
        ...TEMPLATE,
        aggregate_execution,
        runtime_input_signature: {
          type: "object",
          properties: { inputs: { type: "object", properties: { coupons } } },
          required: [],
        },
      });
      const executorInput = {
        ...agreement,
        input_rules: [...agreement.input_rules, { name: "coupons", instruction }],
      };
      const { el } = await open("executor", executorInput);
      await fill(el, { coupons: '{"uhCkk_link": "coupon"}' });

      await el.handleSubmit();

      expect(transactionService.executeRave).toHaveBeenCalledWith(
        agreement.id,
        { coupons: { uhCkk_link: "coupon" } },
        [],
        undefined
      );
    }
  );

  it.each([
    ["the agent is not on the network", { isFound: false, isSaved: true }],
    ["the receiver is not saved as a contact", { isFound: true, isSaved: false }],
  ])("takes no Enter while Submit is held because %s", async (_why, contact) => {
    const receiving = {
      ...agreement,
      input_rules: [
        ...agreement.input_rules,
        { name: "receiver", instruction: { ProvidedBy: "requestor" } },
      ],
    };
    const { el, submitted } = await open("requestor", receiving);
    await fill(el, { request: "ride" });
    query(el, "select-contact").dispatchEvent(
      new CustomEvent("contact-selected", { detail: { pubkey: "uhCAk_receiver", ...contact } })
    );
    await settle(el);

    expect(submitButton(el).hasAttribute("disabled")).toBe(true);
    // A browser's sl-input submits its form on an Enter nothing prevented, reloading the app.
    expect(pressEnter(query(el, 'form sl-input[name="request"]')).defaultPrevented).toBe(true);
    await settle(el);
    expect(parkedLinkWrites()).toEqual([]);
    expect(submitted).not.toHaveBeenCalled();
  });

  it("holds Submit for a receiver not on the network, whatever the return address's check says", async () => {
    const both = {
      ...agreement,
      input_rules: [
        ...agreement.input_rules,
        { name: "receiver", instruction: { ProvidedBy: "requestor" } },
        { name: "return_address", instruction: { ProvidedBy: "requestor" } },
      ],
    };
    const { el } = await open("requestor", both);
    await fill(el, { request: "ride" });
    const select = (picker: Element, pubkey: string, isFound: boolean) =>
      picker.dispatchEvent(
        new CustomEvent("contact-selected", { detail: { pubkey, isFound, isSaved: true } })
      );

    select(query(el, "select-contact#contact-address"), "uhCAk_receiver", false);
    select(query(el, "select-contact:not(#contact-address)"), "uhCAk_return", true);
    await settle(el);

    expect(submitButton(el).hasAttribute("disabled")).toBe(true);
  });

  it("opens with Submit free of the receiver an earlier session did not find", async () => {
    const receiving = {
      ...agreement,
      input_rules: [
        ...agreement.input_rules,
        { name: "receiver", instruction: { ProvidedBy: "requestor" } },
      ],
    };
    const { el } = await open("requestor", receiving);
    query(el, "select-contact#contact-address").dispatchEvent(
      new CustomEvent("contact-selected", {
        detail: { pubkey: "uhCAk_receiver", isFound: false, isSaved: true },
      })
    );
    await settle(el);
    expect(submitButton(el).hasAttribute("disabled")).toBe(true);

    el._handleDialogClose();
    await settle(el);
    el.currentActOn = { agreement, role: "requestor" };
    el.isOpen = true;
    await settle(el);

    expect(submitButton(el).hasAttribute("disabled")).toBe(false);
  });

  it("a receiver saved just before the dialog closes does not come back into it", async () => {
    const receiving = {
      ...agreement,
      input_rules: [
        ...agreement.input_rules,
        { name: "receiver", instruction: { ProvidedBy: "requestor" } },
      ],
    };
    const { el } = await open("requestor", receiving);
    const reloads: Array<() => void> = [];
    vi.mocked(contactsDB.readContacts).mockImplementation(
      () =>
        new Promise(resolve =>
          reloads.push(() => resolve({ valueNetwork: undefined, contacts: [] }))
        )
    );
    const saved = "uhCAk" + "s".repeat(48);

    document.dispatchEvent(new CustomEvent("contact-saved", { detail: { pubkey: saved } }));
    el._handleDialogClose();
    await settle(el);
    reloads.forEach(release => release());
    await settle(el);

    expect(el.inputs.has("receiver")).toBe(false);
  });

  it("keeps the receiver when the person saves the return address as a contact", async () => {
    const both = {
      ...agreement,
      input_rules: [
        ...agreement.input_rules,
        { name: "receiver", instruction: { ProvidedBy: "requestor" } },
        { name: "return_address", instruction: { ProvidedBy: "requestor" } },
      ],
    };
    const { el } = await open("requestor", both);
    const [receiver, returnAddress] = el.shadowRoot.querySelectorAll("select-contact");
    const back = "uhCAk" + "b".repeat(48);
    receiver.dispatchEvent(
      new CustomEvent("contact-selected", {
        detail: { pubkey: "uhCAk_receiver", isFound: true, isSaved: true },
      })
    );
    returnAddress.dispatchEvent(
      new CustomEvent("contact-selected", {
        detail: { pubkey: back, isFound: true, isSaved: false },
      })
    );
    await settle(el);

    document.dispatchEvent(new CustomEvent("contact-saved", { detail: { pubkey: back } }));
    await settle(el);

    expect(el.inputs.get("receiver")).toBe("uhCAk_receiver");
    expect(el.returnAddressSaved).toBe(true);
  });

  it("takes a second Enter during a submit without writing twice", async () => {
    const { el } = await open("requestor");
    let finish: (value?: unknown) => void = () => {};
    enqueueZomeCall.mockReturnValue(new Promise(resolve => (finish = resolve)));
    const field = query(el, 'form sl-input[name="request"]');

    pressEnter(field);
    await settle(el);
    expect(pressEnter(field).defaultPrevented).toBe(true);
    finish();
    await settle(el);

    expect(parkedLinkWrites()).toHaveLength(1);
  });

  it("never submits its form natively, which would reload the app", async () => {
    const { el } = await open("requestor");
    const submit = new Event("submit", { cancelable: true });

    query(el, "form").dispatchEvent(submit);

    expect(submit.defaultPrevented).toBe(true);
  });
});

const LINKED_KEY = "uhCAk" + "r".repeat(48);
const PICKED_KEY = "uhCAk" + "p".repeat(48);

const HF = {
  index: 1,
  unit_symbol: "HF",
  unit_name: "HoloFuel",
  unit_type: { MonetaryUnit: { precision: 6 } },
} as unknown as UnitDetail;

const ONE_TIME = { ...TEMPLATE, one_time_run: true };

/** A signature whose own `__proto__` input takes an object, as only parsed JSON can write it. */
const PROTO_OBJECT = {
  ...TEMPLATE,
  runtime_input_signature: JSON.parse(
    '{"type":"object","properties":{"inputs":{"type":"object","properties":{"__proto__":{"type":"object"}}}},"required":[]}'
  ),
};

const roleOf = (ct_role_id: string) =>
  ({
    ct_role_id,
    display_name: ct_role_id,
    description: "",
    qualification: "Any",
  }) as unknown as EARole;

const providedBy = (role: string, ...names: string[]) =>
  names.map(name => ({ name, instruction: { ProvidedBy: role } }));

const linked = {
  ...agreement,
  input_rules: [
    ...agreement.input_rules,
    ...providedBy("withdrawer", "receiver", "note", "flag", "terms"),
    { name: "requestor_allocations_invoice", instruction: { ProvidedBy: "requestor" } },
  ],
};

/** Opens the form as a link does, on the role and values the link's check returned. */
async function openLink(
  role: string,
  values: Partial<Omit<AgreementPrefill, "role">> = {}
): Promise<any> {
  const el: any = document.createElement("act-on-agreement");
  document.body.appendChild(el);
  el.prefill = { agreement: linked, rows: [], inputs: new Map(), ...values, role: roleOf(role) };
  el.isOpen = true;
  await settle(el);
  return el;
}

const spendCall = () => createParkedSpend.mock.calls[0]!;

describe("a form a link fills", () => {
  beforeEach(() => {
    vi.mocked(contactsDB.readContacts).mockResolvedValue({ valueNetwork: undefined, contacts: [] });
    getCodeTemplateSimple.mockResolvedValue(TEMPLATE);
    getStatus.mockResolvedValue({ status: "ActiveAgreement" });
    enqueueZomeCall.mockResolvedValue(undefined);
    createParkedSpend.mockResolvedValue("uhCkk_parked");
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("opens with the notice, each input in its bound field, and the amount rows the link filled", async () => {
    const price = {
      value: "49",
      currency: "USD",
      rate: "0.0016",
      sheetTime: 1_760_000_000_000_000,
    };
    const terms = { tier: "gold", stops: [1, 2] };
    const el = await openLink("withdrawer", {
      rows: [{ amount: "30625", unit: HF, price }],
      inputs: new Map<string, unknown>([
        ["withdraw_to_address", "0xabc"],
        ["note", "Order 1042"],
        ["flag", true],
        ["terms", terms],
      ]),
    });

    expect(query(el, ".link-form-notice")?.textContent).toContain(getCopy("link-form-notice"));
    expect(query(el, 'form [name="withdraw_to_address"]').value).toBe("0xabc");
    expect(query(el, 'form [name="note"]').value).toBe("Order 1042");
    const termsField = query(el, 'form [name="terms"]');
    expect(termsField.tagName).toBe("SL-TEXTAREA");
    expect(termsField.getAttribute("resize")).toBe("auto");
    expect(termsField.value).toBe(JSON.stringify(terms, null, 2));
    const [trueButton] = query(el, ".boolean-input-group").querySelectorAll("sl-button");
    expect(trueButton.getAttribute("variant")).toBe("primary");
    const [rows] = amountInputs(el);
    expect(rows.fromLink).toBe(true);
    expect(rows.amounts).toEqual([{ amount: "30625", unit: HF, type: "debit", price }]);
  });

  it("shows a number input from the link as text, and sends it as a number", async () => {
    const el = await openLink("requestor", { inputs: new Map([["seats", 2.5]]) });

    expect(query(el, 'form [name="seats"]').value).toBe("2.5");
    await el.handleSubmit();
    expect(parkedLinkWrites()[0].parked_link_type.ParkedData[0].payload).toEqual({ seats: 2.5 });
  });

  it("fills a request's invoice rows", async () => {
    const el = await openLink("requestor", { rows: [{ amount: "25", unit: HF }] });

    expect(amountInputs(el)[0].visibleSections).toBe("credit");
    await el.handleSubmit();
    expect(parkedLinkWrites()[0].parked_link_type.ParkedData[0].amount).toEqual({ "1": "25" });
  });

  it.each([
    ["withdrawer", "a spend"],
    ["requestor", "a parked link"],
  ])(
    "holds inputs named role, agreement, allocation and __proto__ apart from what %s submits, as %s",
    async role => {
      getCodeTemplateSimple.mockResolvedValue(PROTO_OBJECT);
      const named = {
        ...linked,
        input_rules: providedBy(role, "role", "agreement", "allocation", "__proto__"),
      };
      const el = await openLink(role, {
        agreement: named as never,
        rows: role === "withdrawer" ? [{ amount: "5", unit: HF }] : [],
        inputs: new Map<string, unknown>([
          ["role", "executor"],
          ["agreement", "uhCkk_other_agreement"],
          ["allocation", "99"],
          ["__proto__", { polluted: true }],
        ]),
      });

      await el.handleSubmit();

      expect(transactionService.executeRave).not.toHaveBeenCalled();
      const write =
        role === "withdrawer"
          ? {
              ea_id: spendCall()[0],
              ct_role_id: spendCall()[2],
              amount: spendCall()[3],
              payload: spendCall()[4],
            }
          : {
              ea_id: parkedLinkWrites()[0].ea_id,
              ...parkedLinkWrites()[0].parked_link_type.ParkedData[0],
            };
      expect(write.ea_id).toBe(agreement.id);
      expect(write.ct_role_id).toBe(role);
      expect(write.amount).toEqual(role === "withdrawer" ? { "1": "5" } : null);
      expect(Object.entries(write.payload)).toEqual([
        ["role", "executor"],
        ["agreement", "uhCkk_other_agreement"],
        ["allocation", "99"],
        ["__proto__", { polluted: true }],
      ]);
      expect(Object.getPrototypeOf(write.payload)).toBe(Object.prototype);
      expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    }
  );

  it("sends 12345678901.123456 HF from a link exactly", async () => {
    const el = await openLink("withdrawer", {
      rows: [{ amount: "12345678901.123456", unit: HF }],
    });

    await el.handleSubmit();

    expect(spendCall()[3]).toEqual({ "1": "12345678901.123456" });
    expect(String(parseFloat("12345678901.123456"))).toBe("12345678901.123455");
  });

  it.each([
    [["12345678901.123456"], "12345678901.123456"],
    [["0.1", "0.2"], "0.3"],
  ])("totals the rows %j the menu takes for one unit as %s", async (amounts, total) => {
    const { el } = await open("withdrawer");
    await fill(el, { withdraw_to_address: "0xabc" });
    amountInputs(el)[0].dispatchEvent(
      new CustomEvent("amounts-change", {
        detail: { amounts: amounts.map(amount => ({ amount, unit: HF, type: "debit" })) },
      })
    );
    await settle(el);

    await el.handleSubmit();

    expect(spendCall()[3]).toEqual({ "1": total });
  });

  it.each([
    ["withdrawer", [{ amount: "5", unit: HF }]],
    ["requestor", []],
  ])(
    "reads the newest version's status again at submit, and as %s submits nothing once it ran",
    async (role, rows) => {
      getCodeTemplateSimple.mockResolvedValue(ONE_TIME);
      const el = await openLink(role, { rows });
      getStatus.mockResolvedValue({ status: "Completed" });

      await el.handleSubmit();

      expect(transactionService.invalidateTransactionCache).toHaveBeenCalledWith(agreement.id);
      expect(getStatus).toHaveBeenCalledWith(agreement.id);
      expect(createParkedSpend).not.toHaveBeenCalled();
      expect(parkedLinkWrites()).toEqual([]);
      expect(el.toastMessage?.[0]).toBe(getCopy("agreement-already-ran"));
    }
  );

  it("submits nothing from the Agreements menu either, once a one-time agreement ran", async () => {
    getCodeTemplateSimple.mockResolvedValue(ONE_TIME);
    getStatus.mockResolvedValue({ status: "Completed" });

    await actAs("requestor", { request: "ride" });

    expect(parkedLinkWrites()).toEqual([]);
  });

  it("reads no status for an agreement that can run again", async () => {
    getStatus.mockResolvedValue({ status: "Completed" });
    const el = await openLink("withdrawer", { rows: [{ amount: "5", unit: HF }] });

    await el.handleSubmit();

    expect(getStatus).not.toHaveBeenCalled();
    expect(createParkedSpend).toHaveBeenCalledOnce();
  });

  it("sends nothing, and says why, when it cannot read whether a one-time agreement ran", async () => {
    getCodeTemplateSimple.mockResolvedValue(ONE_TIME);
    getStatus.mockRejectedValue(new Error("request timed out"));
    const el = await openLink("withdrawer", { rows: [{ amount: "5", unit: HF }] });

    await el.handleSubmit();

    expect(createParkedSpend).not.toHaveBeenCalled();
    expect(el.toastMessage?.[0]).toBe(getCopy("agreement-run-check-failed"));
  });

  it("acts on the link's agreement, not on an invoice the form showed before", async () => {
    const el: any = document.createElement("act-on-agreement");
    document.body.appendChild(el);
    el.currentInteraction = {
      tx_type: "GroupedParked",
      details: {
        GroupedParked: { required_action: "AcceptPayingParkedInvoice", attached_transactions: [] },
      },
    };
    await settle(el);
    el.prefill = {
      agreement: linked,
      role: roleOf("withdrawer"),
      rows: [{ amount: "5", unit: HF }],
      inputs: new Map(),
    };
    el.isOpen = true;
    await settle(el);

    await el.handleSubmit();

    expect(transactionService.acceptPayingParkedInvoice).not.toHaveBeenCalled();
    expect(createParkedSpend).toHaveBeenCalledOnce();
  });

  it.each([
    [{ codeTemplateChanged: false, executorRulesChanged: false }, []],
    [
      { codeTemplateChanged: true, executorRulesChanged: false },
      ["agreement-link-template-changed"],
    ],
    [
      { codeTemplateChanged: false, executorRulesChanged: true },
      ["agreement-link-executor-changed"],
    ],
    [
      { codeTemplateChanged: true, executorRulesChanged: true },
      ["agreement-link-template-changed", "agreement-link-executor-changed"],
    ],
  ])("says a link names an older version, with %j", async (olderVersion, lines) => {
    const el = await openLink("requestor", { olderVersion });

    const notice = query(el, ".older-version-notice");
    expect([...notice.querySelectorAll("div")].map((line: Element) => line.textContent)).toEqual(
      ["agreement-link-older-version", ...lines].map(key => getCopy(key))
    );
  });

  it("says nothing of versions for a link to the newest version", async () => {
    const el = await openLink("requestor");

    expect(query(el, ".older-version-notice")).toBeNull();
  });

  it("lets the person change every input and amount, each edit touching only its own", async () => {
    const el = await openLink("withdrawer", {
      rows: [{ amount: "5", unit: HF }],
      inputs: new Map([
        ["withdraw_to_address", "0xabc"],
        ["note", "first"],
      ]),
    });

    await fill(el, { note: "second" });
    expect([...el.inputs]).toEqual([
      ["withdraw_to_address", "0xabc"],
      ["note", "second"],
    ]);
    expect(amountInputs(el)[0].allowMultiple).toBe(true);
    typeAmount(amountInputs(el)[0], "7");
    await settle(el);

    await el.handleSubmit();
    expect(spendCall()[3]).toEqual({ "1": "7" });
    expect(spendCall()[4]).toMatchObject({
      withdraw_to_address: "0xabc",
      note: "second",
      flag: false,
    });
  });

  it("shows each key the link gave in full, and needs none of them saved as a contact", async () => {
    const el = await openLink("withdrawer", {
      rows: [{ amount: "5", unit: HF }],
      inputs: new Map([
        ["receiver", LINKED_KEY],
        ["note", PICKED_KEY],
      ]),
    });
    await vi.waitFor(() => expect(submitButton(el).hasAttribute("disabled")).toBe(false));

    const keyLines = [...el.shadowRoot.querySelectorAll("link-agent-key")];
    expect(keyLines.map((line: any) => line.agentKey)).toEqual([LINKED_KEY, PICKED_KEY]);
    expect(el.receiverSaved).toBe(false);

    query(el, "select-contact#contact-address").dispatchEvent(
      new CustomEvent("contact-selected", {
        detail: { pubkey: PICKED_KEY, isFound: true, isSaved: false },
      })
    );
    await settle(el);

    const shown = [...el.shadowRoot.querySelectorAll("link-agent-key")];
    expect(shown.map((line: any) => line.agentKey)).toEqual([PICKED_KEY]);
    expect(submitButton(el).hasAttribute("disabled")).toBe(true);
  });

  it("sends what the Agreements menu sends for the same values", async () => {
    const el = await openLink("withdrawer", {
      agreement: agreement as never,
      rows: [{ amount: "7", unit: HF }],
      inputs: new Map([["withdraw_to_address", "0xabc"]]),
    });
    await el.handleSubmit();
    el._handleDialogClose();
    const { el: menu } = await open("withdrawer");
    await fill(menu, { withdraw_to_address: "0xabc" });
    typeAmount(amountInputs(menu)[0], "7");
    await menu.handleSubmit();

    expect(createParkedSpend).toHaveBeenCalledTimes(2);
    expect(createParkedSpend.mock.calls[1]).toEqual(createParkedSpend.mock.calls[0]);
  });

  it("takes no Enter or Ctrl+Enter, in a field or elsewhere, and opens with focus off Submit", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const el = await openLink("withdrawer", {
      rows: [{ amount: "5", unit: HF }],
      inputs: new Map([["note", "Order 1042"]]),
    });
    await vi.advanceTimersByTimeAsync(1000);
    await settle(el);

    expect(submitButton(el).hasAttribute("autofocus")).toBe(false);
    expect(el.shadowRoot.activeElement).not.toBe(submitButton(el));
    expect(pressEnter(query(el, 'form [name="note"]')).defaultPrevented).toBe(false);
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true })
    );
    await settle(el);
    expect(createParkedSpend).not.toHaveBeenCalled();

    pressEnter(submitButton(el));
    await settle(el);
    expect(createParkedSpend).toHaveBeenCalledOnce();
  });

  it("counts the second from when the link's values show, not from when the form opened", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    let readTemplate: (template: unknown) => void = () => {};
    getCodeTemplateSimple.mockReturnValue(new Promise(resolve => (readTemplate = resolve)));
    const el = await openLink("withdrawer", { rows: [{ amount: "5", unit: HF }] });
    await vi.advanceTimersByTimeAsync(5000);

    readTemplate(TEMPLATE);
    await settle(el);
    submitButton(el).click();
    await settle(el);
    expect(createParkedSpend).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    submitButton(el).click();
    await settle(el);
    expect(createParkedSpend).toHaveBeenCalledOnce();
  });

  it("submits on a click only once it has stayed in front for a second", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const el = await openLink("withdrawer", { rows: [{ amount: "5", unit: HF }] });

    await vi.advanceTimersByTimeAsync(999);
    submitButton(el).click();
    await settle(el);
    expect(createParkedSpend).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    submitButton(el).click();
    await settle(el);
    expect(createParkedSpend).toHaveBeenCalledOnce();
  });
});
