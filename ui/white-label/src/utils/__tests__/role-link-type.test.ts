import { describe, it, expect } from "vitest";
import { roleLinkType } from "../role-link-type";

const template = (items: unknown) => ({
  agreement_definition_input: {
    type: "object",
    properties: { expected_roles: { type: "array", items } },
    required: [],
  },
});

const role = (id: string, parked_link_type: unknown) => ({ const: { id, parked_link_type } });

describe("roleLinkType", () => {
  const bridging = template([
    role("bridging_agent", "ParkedSpendCredit"),
    role("withdrawer", "ParkedSpendBalance"),
  ]);

  it("reads each role's declared spend kind, whatever the role is called", () => {
    expect(roleLinkType(bridging, "withdrawer")).toBe("ParkedSpendBalance");
    expect(roleLinkType(bridging, "bridging_agent")).toBe("ParkedSpendCredit");
  });

  it("reads a data role's consumed flag", () => {
    const requests = template([
      role("spender", "ParkedSpendCredit"),
      role("requestor", { ParkedData: true }),
      role("observer", { ParkedData: false }),
    ]);

    expect(roleLinkType(requests, "requestor")).toEqual({ ParkedData: true });
    expect(roleLinkType(requests, "observer")).toEqual({ ParkedData: false });
  });

  it("declares nothing for a role the template does not list", () => {
    expect(roleLinkType(bridging, "spender")).toBeUndefined();
  });

  it("declares nothing when the template has no expected roles", () => {
    expect(roleLinkType(template(undefined), "withdrawer")).toBeUndefined();
    expect(roleLinkType({ agreement_definition_input: {} as any }, "withdrawer")).toBeUndefined();
  });

  it("reads the other shapes serde accepts for a kind and a role", () => {
    const alternate = template([
      role("withdrawer", { ParkedSpendBalance: null }),
      role("bridging_agent", { ParkedSpendCredit: null }),
      { const: ["requestor", { ParkedData: true }] },
    ]);

    expect(roleLinkType(alternate, "withdrawer")).toBe("ParkedSpendBalance");
    expect(roleLinkType(alternate, "bridging_agent")).toBe("ParkedSpendCredit");
    expect(roleLinkType(alternate, "requestor")).toEqual({ ParkedData: true });
  });

  it("skips an item without a const, as the DNA does", () => {
    const withLoose = template([{ type: "object" }, role("withdrawer", "ParkedSpendBalance")]);

    expect(roleLinkType(withLoose, "withdrawer")).toBe("ParkedSpendBalance");
  });

  it.each([
    ["an unknown kind", role("broken", "ParkedSpendEverything")],
    ["a consumed flag that is not a boolean", role("broken", { ParkedData: "yes" })],
    ["a data kind carrying a second key", role("broken", { ParkedData: true, extra: 1 })],
    ["a role without an id", { const: { parked_link_type: "ParkedSpendCredit" } }],
    ["a data kind written without its flag", role("broken", "ParkedData")],
    ["a spend kind carrying content", role("broken", { ParkedSpendCredit: true })],
    ["a role written as an array of three", { const: ["broken", "ParkedSpendCredit", 1] }],
    ["a const that is null", { const: null }],
  ])("declares no role at all when one role has %s, as the DNA does", (_label, malformed) => {
    const withMalformed = template([role("withdrawer", "ParkedSpendBalance"), malformed]);

    expect(roleLinkType(withMalformed, "withdrawer")).toBeUndefined();
  });
});
