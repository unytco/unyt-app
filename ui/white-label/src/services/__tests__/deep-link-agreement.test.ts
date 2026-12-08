import { describe, it, expect } from "vitest";
import type { EARole, SmartAgreement } from "../../types/agreement";
import type { WatchStatus } from "../../types/transactions";
import {
  checkAgreementLink,
  type AgreementFill,
  type AgreementLink,
  type AgreementVersions,
} from "../deep-link-agreement";
import { parseLink } from "../deep-link-grammar";
import { getAutomationTemplate } from "../../utils/smart_agreement_library_reader";

const SCHEME = __DEEP_LINK_SCHEMES__[0]!;
const NETWORK = "uhC0kA2HVDi-ANZP1D1H6cNSZTmdKwVEXba0Aa6DtW2f0NtknqBNw";
const ME = "uhCAk" + "m".repeat(48);
const SOMEONE = "uhCAk" + "s".repeat(48);
const RECEIVER = "uhCAk" + "r".repeat(48);
const NAMED = "uhCkk" + "1".repeat(48);
const MIDDLE = "uhCkk" + "2".repeat(48);
const NEWEST = "uhCkk" + "3".repeat(48);

const role = (ct_role_id: string, qualification: unknown = "Any"): EARole =>
  ({ ct_role_id, display_name: ct_role_id, description: "", qualification }) as EARole;

const provided = (role: string, ...names: string[]) =>
  names.map(name => ({ name, instruction: { ProvidedBy: role } }));

const TEMPLATE = {
  agreement_definition_input: {
    type: "object",
    properties: {
      expected_roles: {
        type: "array",
        items: [
          { const: { id: "spender", parked_link_type: "ParkedSpendBalance" } },
          { const: { id: "requestor", parked_link_type: { ParkedData: true } } },
          { const: { id: "invoicer", parked_link_type: { ParkedData: true } } },
          { const: { id: "guest", parked_link_type: "ParkedSpendCredit" } },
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
          receiver: { type: "string" },
          return_address: { type: "string" },
          note: { type: "string" },
          seats: { type: "number" },
          count: { type: "integer" },
          flag: { type: "boolean" },
          meta: { type: "object" },
          list: { type: "array" },
          anything: { type: "any" },
        },
      },
    },
    required: [],
  },
  aggregate_execution: false,
};

const NO_KINDS = {
  ...TEMPLATE,
  agreement_definition_input: { type: "object", properties: {}, required: [] },
};

function version(id: string, published_at: number, changes: Partial<SmartAgreement> = {}) {
  return {
    id,
    author: SOMEONE,
    fulfilled: false,
    title: "Forward",
    version: String(published_at),
    code_template_id: "uhCkk_template",
    executor_rules: { AuthorizedExecutor: SOMEONE },
    published_at,
    tags: [{ Public: "conditional" }],
    permissions: "Default",
    roles: [
      role("spender"),
      role("requestor"),
      role("invoicer"),
      role("guest", { Authorized: [SOMEONE] }),
    ],
    input_rules: [
      ...provided(
        "spender",
        "spender_allocations",
        "receiver",
        "return_address",
        "note",
        "seats",
        "count",
        "flag",
        "meta",
        "list",
        "anything"
      ),
      ...provided("requestor", "note"),
      ...provided("invoicer", "invoicer_allocations_invoice", "note"),
    ],
    ...changes,
  } as SmartAgreement;
}

/** The agreement as the library ships it, with its code template. */
function fromLibrary(template: string, changes: Partial<SmartAgreement> = {}) {
  const { template: codeTemplate, agreements } = getAutomationTemplate(template)!;
  const smart_agreement = { ...version(NAMED, 1), ...agreements[0], ...changes } as SmartAgreement;
  return { versions: { smart_agreement, other_versions: [] }, codeTemplate };
}

function agreementLink(action: string, query: string): AgreementLink {
  const parsed = parseLink(`${SCHEME}://${NETWORK}/${action}?agreement=${NAMED}&${query}`);
  if ("problem" in parsed) throw new Error(`refused: ${JSON.stringify(parsed.problem)}`);
  return parsed.link as AgreementLink;
}

const withInputs = (inputs: Record<string, unknown>) =>
  `inputs=${encodeURIComponent(JSON.stringify(inputs))}`;

function check(
  link: AgreementLink,
  {
    versions = { smart_agreement: version(NAMED, 3), other_versions: [] },
    codeTemplate = TEMPLATE,
    newestStatus = "ActiveAgreement" as WatchStatus,
  }: {
    versions?: AgreementVersions;
    codeTemplate?: Parameters<typeof checkAgreementLink>[0]["codeTemplate"];
    newestStatus?: WatchStatus;
  } = {}
): AgreementFill {
  return checkAgreementLink({ link, versions, codeTemplate, myKey: ME, newestStatus });
}

const problemOf = (fill: AgreementFill) => ("problem" in fill ? fill.problem : undefined);

function filled(fill: AgreementFill) {
  if ("problem" in fill) throw new Error(`refused: ${JSON.stringify(fill.problem)}`);
  return fill;
}

describe("the version an agreement link opens", () => {
  it("is the version the link names when that one is the newest, though an older one is last", () => {
    const fill = filled(
      check(agreementLink("agreement-pay", "role=spender"), {
        versions: {
          smart_agreement: version(NAMED, 3),
          other_versions: [version(MIDDLE, 2), version(NEWEST, 1)],
        },
      })
    );

    expect(fill.agreement.id).toBe(NAMED);
    expect(fill.olderVersion).toBeUndefined();
  });

  it("is the newest version when the link names an older one, which names no change when none", () => {
    const fill = filled(
      check(agreementLink("agreement-pay", "role=spender"), {
        versions: {
          smart_agreement: version(NAMED, 1),
          other_versions: [version(NEWEST, 3), version(MIDDLE, 2)],
        },
      })
    );

    expect(fill.agreement.id).toBe(NEWEST);
    expect(fill.olderVersion).toEqual({ codeTemplateChanged: false, executorRulesChanged: false });
  });

  it.each([
    [
      "another code template",
      { code_template_id: "uhCkk_other_template" },
      { codeTemplateChanged: true, executorRulesChanged: false },
    ],
    [
      "other executor rules",
      { executor_rules: "Any" as const },
      { codeTemplateChanged: false, executorRulesChanged: true },
    ],
    [
      "both",
      { code_template_id: "uhCkk_other_template", executor_rules: { AuthorizedExecutor: ME } },
      { codeTemplateChanged: true, executorRulesChanged: true },
    ],
  ])("names %s on the newest version", (_change, changes, olderVersion) => {
    const fill = filled(
      check(agreementLink("agreement-pay", "role=spender"), {
        versions: {
          smart_agreement: version(NAMED, 1),
          other_versions: [version(NEWEST, 2, changes)],
        },
      })
    );

    expect(fill.olderVersion).toEqual(olderVersion);
  });

  it("refuses a one-time agreement that already ran, by the newest version's status", () => {
    const link = agreementLink("agreement-pay", "role=spender");

    expect(problemOf(check(link, { newestStatus: "Completed" }))).toEqual({
      value: NAMED,
      reason: "already-ran",
    });
    expect(problemOf(check(link, { newestStatus: "ActiveAgreement" }))).toBeUndefined();
  });
});

describe("the agreement a link opens", () => {
  it("is never the bridge lane agreement, though anyone can act as its withdrawer", () => {
    const bridge = fromLibrary("_lane_bridging_unyt");
    const withdraw = withInputs({
      withdraw_to_address: "0x00000000000000000000000000000000000000aa",
      withdraw_contract_address: "0x00000000000000000000000000000000000000bb",
    });

    expect(
      problemOf(check(agreementLink("agreement-pay", `role=withdrawer&${withdraw}`), bridge))
    ).toEqual({ value: NAMED, reason: "agreement-not-public" });
  });

  it.each<[string, string, Partial<SmartAgreement>]>([
    ["a lane agreement that also carries a public tag", "_lane_proof_of_service", {}],
    ["a system agreement", "__system_transaction_fee_collection", {}],
    ["an example", "conditional_forward", {}],
  ])("is never %s", (_case, template, changes) => {
    const link = agreementLink("agreement-pay", "role=spender");

    expect(problemOf(check(link, fromLibrary(template, changes)))).toEqual({
      value: NAMED,
      reason: "agreement-not-public",
    });
  });

  it("is never a lane agreement whose newer version an edit saved without its permissions", () => {
    const { versions, codeTemplate } = fromLibrary("_lane_proof_of_service");
    const edited = { ...versions.smart_agreement, id: NEWEST, published_at: 2 };
    edited.permissions = "Default";

    expect(
      problemOf(
        check(agreementLink("agreement-pay", "role=spender"), {
          versions: { ...versions, other_versions: [edited] },
          codeTemplate,
        })
      )
    ).toEqual({ value: NAMED, reason: "agreement-not-public" });
  });

  it.each<[string, SmartAgreement["tags"]]>([
    ["a Lane tag", [{ Lane: "bridging" }]],
    ["a System tag beside a Public one", [{ Public: "credit" }, { System: "credit" }]],
  ])("is judged by its newest version's tags, refused with %s", (_tag, tags) => {
    const versions = {
      smart_agreement: version(NAMED, 1),
      other_versions: [version(NEWEST, 2, { tags })],
    };

    expect(problemOf(check(agreementLink("agreement-pay", "role=spender"), { versions }))).toEqual({
      value: NAMED,
      reason: "agreement-not-public",
    });
  });

  it("is an agreement with no tag, as the one-time agreements the app creates have", () => {
    const untagged = fromLibrary("conditional_forward", { tags: [] });
    const link = agreementLink(
      "agreement-pay",
      `role=spender&${withInputs({ receiver: RECEIVER })}`
    );

    expect(Object.fromEntries(filled(check(link, untagged)).inputs)).toEqual({
      receiver: RECEIVER,
    });
  });

  it("is a public agreement that is no example, as a person publishes one from an example", () => {
    const forward = fromLibrary("conditional_forward", { tags: [{ Public: "conditional" }] });
    const link = agreementLink(
      "agreement-pay",
      `role=spender&${withInputs({ receiver: RECEIVER })}`
    );

    expect(Object.fromEntries(filled(check(link, forward)).inputs)).toEqual({ receiver: RECEIVER });
  });
});

describe("the role an agreement link names", () => {
  it("is on the newest version, with the exact role ID", () => {
    const onlyOnOlder = {
      smart_agreement: version(NAMED, 1, { roles: [role("spender"), role("retired")] }),
      other_versions: [version(NEWEST, 2)],
    };

    expect(problemOf(check(agreementLink("agreement-pay", "role=Spender")))).toEqual({
      value: "Spender",
      reason: "unknown-role",
    });
    expect(
      problemOf(
        check(agreementLink("agreement-request", "role=retired"), { versions: onlyOnOlder })
      )
    ).toEqual({ value: "retired", reason: "unknown-role" });
  });

  it("pays in a spend role, and files a request in a data role", () => {
    expect(problemOf(check(agreementLink("agreement-pay", "role=requestor")))).toEqual({
      value: "requestor",
      reason: "wrong-role-kind",
    });
    expect(problemOf(check(agreementLink("agreement-request", "role=spender")))).toEqual({
      value: "spender",
      reason: "wrong-role-kind",
    });
    expect(problemOf(check(agreementLink("agreement-request", "role=requestor")))).toBeUndefined();
  });

  it("files a request in any role of a template that gives no kinds, and pays in none", () => {
    const anyRole = { codeTemplate: NO_KINDS };

    expect(problemOf(check(agreementLink("agreement-request", "role=spender"), anyRole))).toBe(
      undefined
    );
    expect(problemOf(check(agreementLink("agreement-pay", "role=spender"), anyRole))).toEqual({
      value: "spender",
      reason: "wrong-role-kind",
    });
  });

  it.each([
    ["Any, as the zome sends it", "Any", true],
    ["Any, as the type declares it", { Any: null }, true],
    ["Authorized with the person's key", { Authorized: [SOMEONE, ME] }, true],
    ["Authorized without the person's key", { Authorized: [SOMEONE] }, false],
    ["KYC", "KYC", false],
  ])("is a role the person can act in, as the menu says: %s", (_rule, qualification, opens) => {
    const versions = {
      smart_agreement: version(NAMED, 1, { roles: [role("spender", qualification)] }),
      other_versions: [],
    };

    expect(problemOf(check(agreementLink("agreement-pay", "role=spender"), { versions }))).toEqual(
      opens ? undefined : { value: "spender", reason: "not-your-role" }
    );
  });
});

describe("an agreement request's amount", () => {
  it.each([
    ["amount", "amount=25%20HF"],
    ["price", "price=49%20USD&unit=HF"],
  ])("needs an invoice input on the role, so %s is refused without one", (parameter, query) => {
    expect(problemOf(check(agreementLink("agreement-request", `role=requestor&${query}`)))).toEqual(
      { value: parameter, reason: "no-invoice-input" }
    );
    expect(
      problemOf(check(agreementLink("agreement-request", `role=invoicer&${query}`)))
    ).toBeUndefined();
  });
});

describe("an agreement link's inputs", () => {
  it("fill the form when each names an input of the role and has its type", () => {
    const inputs = {
      receiver: RECEIVER,
      note: "Order 1042",
      seats: 2.5,
      count: 3,
      flag: false,
      meta: { tier: "gold", nested: [1] },
      list: ["a", 1],
      anything: null,
    };

    const fill = filled(
      check(agreementLink("agreement-pay", `role=spender&${withInputs(inputs)}`))
    );

    expect(fill.role.ct_role_id).toBe("spender");
    expect(Object.fromEntries(fill.inputs)).toEqual(inputs);
  });

  it.each([
    "requestor_only",
    "spender_allocations",
    "invoicer_allocations_invoice",
    "role",
    "agreement",
    "allocation",
    "__proto__",
    "constructor",
    "toString",
  ])("refuse %s as not an input of the role, and leave every prototype as it was", name => {
    const text = `{${JSON.stringify(name)}:{"polluted":true}}`;
    const link = agreementLink("agreement-pay", `role=spender&inputs=${encodeURIComponent(text)}`);

    expect(problemOf(check(link))).toEqual({ value: name, reason: "not-an-input" });
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    expect(Object.getPrototypeOf(link.inputs)).toBe(Map.prototype);
  });

  it("take inputs named role, agreement and allocation when the role has rules of those names", () => {
    const versions = {
      smart_agreement: version(NAMED, 1, {
        input_rules: provided("spender", "role", "agreement", "allocation", "__proto__"),
      }),
      other_versions: [],
    };
    const text =
      '{"role":"executor","agreement":"other","allocation":"5","__proto__":{"polluted":true}}';
    const link = agreementLink("agreement-pay", `role=spender&inputs=${encodeURIComponent(text)}`);
    const codeTemplate = {
      ...TEMPLATE,
      runtime_input_signature: JSON.parse(
        '{"type":"object","properties":{"inputs":{"type":"object","properties":{"__proto__":{"type":"object"}}}},"required":[]}'
      ),
    };

    const fill = filled(check(link, { versions, codeTemplate }));

    expect(fill.role.ct_role_id).toBe("spender");
    expect(fill.agreement.id).toBe(NAMED);
    expect([...fill.inputs]).toEqual([
      ["role", "executor"],
      ["agreement", "other"],
      ["allocation", "5"],
      ["__proto__", { polluted: true }],
    ]);
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("refuses an input the form takes as invoice amount rows, though the role has a rule of that name", () => {
    const versions = {
      smart_agreement: version(NAMED, 1, {
        input_rules: provided("spender", "extra_allocations_invoice"),
      }),
      other_versions: [],
    };
    const link = agreementLink(
      "agreement-pay",
      `role=spender&${withInputs({ extra_allocations_invoice: "5" })}`
    );

    expect(problemOf(check(link, { versions }))).toEqual({
      value: "extra_allocations_invoice",
      reason: "not-an-input",
    });
  });

  it("refuse a return address, which only the person fills in, on the real conditional forward", () => {
    const forward = fromLibrary("conditional_forward", { tags: [{ Public: "conditional" }] });
    const link = agreementLink(
      "agreement-pay",
      `role=spender&${withInputs({ receiver: RECEIVER, return_address: SOMEONE })}`
    );

    expect(problemOf(check(link, forward))).toEqual({
      value: "return_address",
      reason: "input-not-linkable",
    });
  });

  it("refuse a count past 2^53 that a number holds exactly, which is no safe integer", () => {
    const link = agreementLink(
      "agreement-pay",
      `role=spender&inputs=%7B%22count%22%3A${2 ** 53 + 2}%7D`
    );

    expect(problemOf(check(link))).toEqual({ value: "count", reason: "wrong-type" });
  });

  it.each([
    ["note", 5],
    ["seats", "3"],
    ["count", 1.5],
    ["flag", "true"],
    ["meta", ["a"]],
    ["meta", null],
    ["list", { a: 1 }],
    ["receiver", "Alice"],
    ["receiver", "uhCkk" + "r".repeat(48)],
    ["receiver", 42],
  ])("refuse %s with the value %j, of another type than the role's input", (name, value) => {
    const link = agreementLink("agreement-pay", `role=spender&${withInputs({ [name]: value })}`);

    expect(problemOf(check(link))).toEqual({ value: name, reason: "wrong-type" });
  });
});
