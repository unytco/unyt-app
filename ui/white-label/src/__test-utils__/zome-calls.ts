import type { Mock } from "vitest";

/** Every call a mocked `enqueueZomeCall` received for `fnName`, in order. */
export function callsTo(enqueueZomeCall: Mock, fnName: string): any[] {
  return enqueueZomeCall.mock.calls
    .map(([params]) => params)
    .filter(params => params.fn_name === fnName);
}

/** A mocked `enqueueZomeCall` answering each extern from `answers`, throwing an `Error`
 * answer, calling a function answer with the payload, and answering any other extern
 * with `undefined`. */
export function answering(answers: Record<string, unknown>) {
  return async ({ fn_name, payload }: { fn_name: string; payload?: unknown }) => {
    const answer = answers[fn_name];
    if (answer instanceof Error) throw answer;
    return typeof answer === "function" ? answer(payload) : answer;
  };
}

/** A `get_smart_agreement` answer holding `agreements`, which throws for any other id. */
export function byId<T extends { id: string }>(...agreements: T[]) {
  return (id: string) => {
    const agreement = agreements.find(a => a.id === id);
    if (!agreement) throw new Error(`agreement ${id} not found`);
    return agreement;
  };
}

function qualification(agents: string[] | "Any") {
  return agents === "Any" ? "Any" : { Authorized: agents };
}

/**
 * A credit limit adjustment agreement as `get_smart_agreement` returns it: the unit `Any`
 * executor arrives as the bare string, and so does an `Any` qualification.
 */
export function creditLimitAdjustment(oracle: string[] | "Any", id = "uhCkk_cla") {
  return {
    id,
    author: "uhCAk_progenitor",
    fulfilled: false,
    title: "Lane: credit limit adjustment",
    version: "0.0.0",
    code_template_id: "uhCkk_ct_cla",
    input_rules: [{ name: "unyt_index", instruction: { Fixed: "1" } }],
    executor_rules: "Any",
    roles: [
      {
        ct_role_id: "oracle",
        display_name: "oracle",
        description: "The oracle role",
        qualification: qualification(oracle),
      },
    ],
    published_at: 1,
    tags: [{ Lane: "credit-adjustment" }],
    permissions: { Lane: null },
  };
}

/** A bridging agreement as `get_smart_agreement` returns it. */
export function bridgingAgreement(
  bridgingAgent: string[] | "Any",
  id = "uhCkk_bridge",
  executor_rules: unknown = { AuthorizedExecutor: "uhCAk_executor" }
) {
  return {
    id,
    author: "uhCAk_progenitor",
    fulfilled: false,
    title: "Lane: blockchain bridge (HOT Token)",
    version: "0.0.0",
    code_template_id: "uhCkk_ct_bridge",
    input_rules: [{ name: "cool_down_period", instruction: { Fixed: "2" } }],
    executor_rules,
    roles: [
      {
        ct_role_id: "bridging_agent",
        display_name: "Bridging Agent",
        description: "The bridging agent role",
        qualification: qualification(bridgingAgent),
      },
      {
        ct_role_id: "withdrawer",
        display_name: "Withdrawer",
        description: "The withdrawer role",
        qualification: "Any",
      },
    ],
    published_at: 1,
    tags: [{ Lane: "bridging" }],
    permissions: { Lane: null },
  };
}

export function qualificationOf(agreement: any, roleId: string): unknown {
  return agreement.roles.find((role: any) => role.ct_role_id === roleId)?.qualification;
}

/** The `oracle` qualification an agreement payload carries. */
export function oracleOf(agreement: any): unknown {
  return qualificationOf(agreement, "oracle");
}

export function bridgingAgentOf(agreement: any): unknown {
  return qualificationOf(agreement, "bridging_agent");
}
