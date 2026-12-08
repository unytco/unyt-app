import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { enqueueZomeCall, createParkedSpend, getCodeTemplateSimple } = vi.hoisted(() => ({
  enqueueZomeCall: vi.fn(),
  createParkedSpend: vi.fn(),
  getCodeTemplateSimple: vi.fn(),
}));

vi.mock("../../../../services", () => ({
  connectionService: {
    client: { myPubKey: new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(7)]) },
    enqueueZomeCall,
  },
}));

vi.mock("../../../../services/components/transaction-service", () => ({
  transactionService: {
    createParkedSpend,
    executeRave: vi.fn(),
    acceptPayingParkedInvoice: vi.fn(),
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
import { RIDESHARE_NETWORK_NAMES } from "../../../../utils/conts";
import { transactionService } from "../../../../services/components/transaction-service";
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
    properties: { inputs: { type: "object", properties: { seats: { type: "number" } } } },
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

async function open(role: string, form: Record<string, unknown> = {}) {
  const el: any = document.createElement("act-on-agreement");
  document.body.appendChild(el);
  el.currentActOn = { agreement, role, ...form };
  el.isOpen = true;
  await settle(el);
  const submitted = vi.fn();
  el.addEventListener("agreement-act-submitted", submitted);
  return { el, submitted };
}

async function settle(el: any) {
  await el.updateComplete;
  await new Promise(r => setTimeout(r, 0));
  await el.updateComplete;
}

async function actAs(role: string, form: Record<string, string> = {}) {
  const opened = await open(role, form);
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
const submitButton = (el: any) => query(el, 'sl-button[variant="primary"]');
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
    const { submitted } = await actAs("withdrawer", {
      allocation: "5",
      withdraw_to_address: "0xabc",
      withdrawer_allocations: "typed",
    });

    expect(createParkedSpend).toHaveBeenCalledWith(
      agreement.id,
      EXECUTOR,
      "withdrawer",
      { "0": "5" },
      { withdraw_to_address: "0xabc" }
    );
    expect(parkedLinkWrites()).toEqual([]);
    expect(submitted).toHaveBeenCalledOnce();
  });

  it("asks a withdrawer declared as a spend for the amount, and spends it", async () => {
    const { el } = await open("withdrawer", { withdraw_to_address: "0xabc" });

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
    const { el, submitted } = await open("withdrawer", { withdraw_to_address: "0xabc" });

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
    const { submitted } = await actAs("requestor", {
      allocation: "5",
      request: "ride",
      seats: "3",
    });

    expect(createParkedSpend).not.toHaveBeenCalled();
    expect(parkedLinkWrites()).toEqual([
      {
        ea_id: agreement.id,
        executor: EXECUTOR,
        parked_link_type: {
          ParkedData: [
            {
              ct_role_id: "requestor",
              amount: { "0": "5" },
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
    const { el } = await open("withdrawer", { allocation: "5", withdraw_to_address: "0xabc" });

    await Promise.all([el.handleSubmit(), el.handleSubmit()]);

    expect(createParkedSpend).toHaveBeenCalledOnce();
  });

  it("reads the template when the agreement changes, and not as the form is filled in", async () => {
    const { el } = await open("requestor");
    const reads = getCodeTemplateSimple.mock.calls.length;

    const field = query(el, 'sl-input[name="request"]');
    field.value = "ride";
    field.dispatchEvent(new Event("sl-input"));
    await settle(el);

    expect(el.currentActOn.request).toBe("ride");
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
    const { el } = await open("withdrawer", { allocation: "5", withdraw_to_address: "0xabc" });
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

    const { el, submitted } = await open("requestor", { request: "ride", seats: "3" });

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

    const { el } = await open("withdrawer", { allocation: "5", withdraw_to_address: "0xabc" });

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

    const { el } = await open("requestor", { request: "ride" });

    expect(unreadable(el)?.textContent).toContain(getCopy("code-template-unreadable"));
    expect(submitButton(el).hasAttribute("disabled")).toBe(true);
  });
});

describe("act-on-agreement sends what the DNA reads", () => {
  beforeEach(() => {
    vi.mocked(contactsDB.readContacts).mockResolvedValue({ valueNetwork: undefined, contacts: [] });
    getCodeTemplateSimple.mockResolvedValue(TEMPLATE);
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
    const { el } = await open("withdrawer", { withdraw_to_address: "0xabc" });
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

  it("holds a spend typed as a negative amount", async () => {
    const { el } = await open("withdrawer", { withdraw_to_address: "0xabc" });

    typeAmount(amountInputs(el)[0], "-7");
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
    const { el } = await open("requestor", { agreement: invoicing });
    const [input] = amountInputs(el);

    typeAmount(input, "7");
    await el.handleSubmit();

    expect(parkedLinkWrites()[0].parked_link_type.ParkedData[0].amount).toEqual({ "1": "7" });
    expect(input.visibleSections).toBe("credit");
    expect(input.amounts[0].type).toBe("credit");
  });

  it("writes the agreement and amount on screen at Submit, though the dialog closes during it", async () => {
    const { el } = await open("executor", {
      agreement: { ...agreement, title: `${RIDESHARE_NETWORK_NAMES[0]} rides` },
      allocation: "5",
    });

    const submitting = el.handleSubmit();
    el._handleDialogClose();
    await submitting;

    expect(transactionService.executeRave).toHaveBeenCalledWith(agreement.id, {}, [], { "0": "5" });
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
      const { el } = await open("executor", { agreement: executorInput });
      const field = query(el, 'form sl-input[name="coupons"]');
      field.value = '{"uhCkk_link": "coupon"}';
      field.dispatchEvent(new Event("sl-input"));
      await settle(el);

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
    const { el, submitted } = await open("requestor", { agreement: receiving, request: "ride" });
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
    const { el } = await open("requestor", { agreement: both, request: "ride" });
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
    const { el } = await open("requestor", { agreement: receiving, request: "ride" });
    query(el, "select-contact#contact-address").dispatchEvent(
      new CustomEvent("contact-selected", {
        detail: { pubkey: "uhCAk_receiver", isFound: false, isSaved: true },
      })
    );
    await settle(el);
    expect(submitButton(el).hasAttribute("disabled")).toBe(true);

    el._handleDialogClose();
    await settle(el);
    el.currentActOn = { agreement, role: "requestor", request: "ride" };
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
    const { el } = await open("requestor", { agreement: receiving, request: "ride" });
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

    expect(el.receiver).toBeNull();
  });

  it("takes a second Enter during a submit without writing twice", async () => {
    const { el } = await open("requestor", { request: "ride" });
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
    const { el } = await open("requestor", { request: "ride" });
    const submit = new Event("submit", { cancelable: true });

    query(el, "form").dispatchEvent(submit);

    expect(submit.defaultPrevented).toBe(true);
  });
});
