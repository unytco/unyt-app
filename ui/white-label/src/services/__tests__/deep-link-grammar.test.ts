import { describe, it, expect } from "vitest";
import { MAX_LINK_LENGTH, parseLink, type ParsedLink } from "../deep-link-grammar";

const SCHEME = __DEEP_LINK_SCHEMES__[0]!;
const NETWORK = "uhC0kA2HVDi-ANZP1D1H6cNSZTmdKwVEXba0Aa6DtW2f0NtknqBNw";
const AGENT = "uhCAktHkOcfbVNJAPGlL5ATeoyYIUsfoGt9B4z9jN6Z2pYvesBxlC";
const TRANSACTION = "uhCkkp2noIic3fywIvGEEe9u5a1jT0l4MYZKckIlkwhySDsfXSpaY";
const FORWARD = "uhCkkRiIkoTiKc0Kg-trjRBeW0X7Kl3CgW-J2QzCmWbtcUeIYzJUq";
const COLLECT = "uhCkk_2grdkNtdWcuaSZIBDBmThXJOM7ve3-vMOP5xo5HgohHrOIq";
const BASE = `${SCHEME}://${NETWORK}`;

const DOC_EXAMPLES: string[] =
  Object.values(
    (import.meta as any).glob("../../../../../docs/app-links.md", {
      eager: true,
      query: "?raw",
      import: "default",
    }) as Record<string, string>
  )[0]?.match(/^(?:https:\/\/link\.unyt\.(?:co|dev)\/|unyt(?:-sandbox)?:\/\/)\S+$/gm) ?? [];

/** The Worker's mapping: the path and query of an `https` link, under this build's scheme. */
function inThisBuild(example: string): string {
  const url = new URL(example);
  if (url.protocol === "https:") return `${SCHEME}://${url.pathname.slice(1)}${url.search}`;
  return `${SCHEME}:${example.slice(url.protocol.length)}`;
}

function parsed(link: string): ParsedLink {
  const result = parseLink(link);
  if ("problem" in result) throw new Error(`refused: ${JSON.stringify(result.problem)}`);
  return result.link;
}

function refusedParameter(link: string): string | undefined {
  const result = parseLink(link);
  return "problem" in result ? result.problem.parameter : undefined;
}

describe("the examples in docs/app-links.md", () => {
  const receiver = new Map<string, unknown>([["receiver", AGENT]]);
  const expected: ParsedLink[] = [
    {
      network: NETWORK,
      action: "pay",
      to: AGENT,
      side: { kind: "amounts", amounts: [{ value: "25", unit: "HF" }] },
      memo: "Order 1042",
    },
    {
      network: NETWORK,
      action: "request",
      side: { kind: "amounts", amounts: [{ value: "12.50", unit: "HF" }] },
      memo: "Table 4",
    },
    {
      network: NETWORK,
      action: "trade",
      to: AGENT,
      give: { kind: "amounts", amounts: [{ value: "30625", unit: "HF" }] },
      get: { kind: "amounts", amounts: [{ value: "100", unit: "HOT" }] },
    },
    { network: NETWORK, action: "view", transaction: TRANSACTION },
    {
      network: NETWORK,
      action: "agreement-pay",
      agreement: FORWARD,
      role: "spender",
      side: { kind: "amounts", amounts: [{ value: "100", unit: "HF" }] },
      inputs: receiver,
    },
    {
      network: NETWORK,
      action: "agreement-request",
      agreement: COLLECT,
      role: "requestor",
      side: { kind: "amounts", amounts: [{ value: "25", unit: "HF" }] },
      inputs: receiver,
    },
    {
      network: NETWORK,
      action: "pay",
      to: AGENT,
      side: { kind: "price", value: "49", currency: "USD", unit: "HF" },
      memo: "Membership order 1042",
    },
  ];

  it("lists one example for each expected link", () => {
    expect(DOC_EXAMPLES).toHaveLength(expected.length);
  });

  it.each(DOC_EXAMPLES.map((link, i) => [link, expected[i]]))("%s", (link, want) => {
    expect(parsed(inThisBuild(link))).toEqual(want);
  });

  it("reads a price on each side of a trade", () => {
    const link = parsed(
      `${BASE}/trade?give_price=49%20usd&give_unit=HF&get_price=2.5%20EUR&get_unit=HOT`
    );
    expect(link).toMatchObject({
      give: { kind: "price", value: "49", currency: "usd", unit: "HF" },
      get: { kind: "price", value: "2.5", currency: "EUR", unit: "HOT" },
    });
  });

  it("opens an empty side when the link gives no amount and no price", () => {
    expect(parsed(`${BASE}/request`)).toEqual({
      network: NETWORK,
      action: "request",
      side: { kind: "empty" },
    });
    expect(parsed(`${BASE}/agreement-pay?agreement=${FORWARD}&role=spender`)).toEqual({
      network: NETWORK,
      action: "agreement-pay",
      agreement: FORWARD,
      role: "spender",
      side: { kind: "empty" },
      inputs: new Map(),
    });
  });
});

describe("D2: the length comes first", () => {
  it("refuses a link of 2001 characters that breaks other rules too", () => {
    const start = `${SCHEME}://user@open/frobnicate/x?amount=-1&amount=`;
    const link = start + "x".repeat(MAX_LINK_LENGTH + 1 - start.length);
    expect(link).toHaveLength(2001);
    expect(parseLink(link)).toEqual({ problem: { parameter: "link", reason: "too-long" } });
  });

  it("lets a link of 2000 characters through", () => {
    const start = `${BASE}/pay?memo=`;
    const link = start + "x".repeat(MAX_LINK_LENGTH - start.length);
    expect(link).toHaveLength(2000);
    expect(parsed(link)).toMatchObject({ action: "pay" });
  });
});

describe("a link that breaks a rule names the part it breaks", () => {
  const pay = (query: string): string => `${BASE}/pay?${query}`;
  const trade = (query: string): string => `${BASE}/trade?${query}`;
  const agreementPay = (query: string): string =>
    `${BASE}/agreement-pay?agreement=${FORWARD}&role=spender&${query}`;

  it.each<[string, string, string]>([
    ["another app's scheme", `unyt://${NETWORK}/pay`, "scheme"],
    ["a scheme that only starts like this build's", `${SCHEME}x://${NETWORK}/pay`, "scheme"],
    ["a user name", `${SCHEME}://me@${NETWORK}/pay`, "user"],
    ["a user name and password", `${SCHEME}://me:secret@${NETWORK}/pay`, "user"],
    ["a port", `${SCHEME}://${NETWORK}:443/pay`, "port"],
    ["a fragment", `${BASE}/pay?amount=1%20HF#top`, "fragment"],
    ["an empty fragment", `${BASE}/pay#`, "fragment"],
    ["an action not in the list", `${BASE}/swap`, "action"],
    ["an action not in lower case", `${BASE}/Pay`, "action"],
    ["no action", `${BASE}?amount=1%20HF`, "action"],
    ["a path segment after the action", `${BASE}/pay/more`, "action"],
    ["a slash after the action", `${BASE}/pay/`, "action"],
    ["a DNA hash one character short", `${SCHEME}://${NETWORK.slice(0, 52)}/pay`, "network"],
    ["a DNA hash one character long", `${SCHEME}://${NETWORK}A/pay`, "network"],
    ["an agent key for a DNA hash", `${SCHEME}://${AGENT}/pay`, "network"],
    [
      "a DNA hash with a character outside base64url",
      `${SCHEME}://${NETWORK.slice(0, 52)}+/pay`,
      "network",
    ],
    ["an old open link", `${SCHEME}://open/${NETWORK}`, "network"],
    [
      "an old transfer link",
      `${SCHEME}://transfer/${NETWORK}?mode=pay&amount=5&unit=HOT`,
      "network",
    ],
    ["a view with no transaction", `${BASE}/view`, "transaction"],
    ["an agreement link with no agreement", `${BASE}/agreement-pay?role=spender`, "agreement"],
    ["an agreement link with no role", `${BASE}/agreement-request?agreement=${COLLECT}`, "role"],
    ["an empty role", `${BASE}/agreement-request?agreement=${COLLECT}&role=`, "role"],
    ["a repeated to", pay(`to=${AGENT}&to=${AGENT}`), "to"],
    ["a repeated memo", pay("memo=a&memo=b"), "memo"],
    ["a repeated price", pay("price=1%20USD&price=2%20USD&unit=HF"), "price"],
    ["a repeated role", agreementPay("role=spender"), "role"],
    ["a repeated inputs", agreementPay("inputs=%7B%7D&inputs=%7B%7D"), "inputs"],
    [
      "a repeated transaction",
      `${BASE}/view?transaction=${TRANSACTION}&transaction=${TRANSACTION}`,
      "transaction",
    ],
    ["amount with price", pay("amount=1%20HF&price=1%20USD&unit=HOT"), "amount"],
    ["unit without price", pay("amount=1%20HF&unit=HF"), "unit"],
    ["price without unit", pay("price=49%20USD"), "unit"],
    ["give with give_price", trade("give=1%20HF&give_price=1%20USD&give_unit=HOT"), "give"],
    ["get_unit without get_price", trade("get=1%20HF&get_unit=HF"), "get_unit"],
    [
      "an agreement amount with price",
      agreementPay("amount=1%20HF&price=1%20USD&unit=HF"),
      "amount",
    ],
    ["a minus sign", pay("amount=-1%20HF"), "amount"],
    ["a plus sign", pay("amount=%2B1%20HF"), "amount"],
    ["an exponent", pay("amount=1e3%20HF"), "amount"],
    ["a thousands separator", pay("amount=1%2C000%20HF"), "amount"],
    ["a decimal comma", pay("amount=1%2C5%20HF"), "amount"],
    ["a second point", pay("amount=1.000.000%20HF"), "amount"],
    ["no digit before the point", pay("amount=.5%20HF"), "amount"],
    ["no digit after the point", pay("amount=5.%20HF"), "amount"],
    ["the value zero", pay("amount=0%20HF"), "amount"],
    ["the value zero with places", pay("amount=0.000%20HF"), "amount"],
    ["a price of zero", pay("price=0%20USD&unit=HF"), "price"],
    ["a price with a sign", trade("give_price=-5%20USD&give_unit=HF"), "give_price"],
    ["an amount with no space", pay("amount=10HF"), "amount"],
    ["an amount with two spaces", pay("amount=10%20%20HF"), "amount"],
    ["an amount with a leading space", pay("amount=%2010%20HF"), "amount"],
    ["an amount with a trailing space", pay("amount=10%20HF%20"), "amount"],
    ["an amount with no unit", pay("amount=10"), "amount"],
    ["a price with no space", pay("price=49USD&unit=HF"), "price"],
    ["a unit with a space", pay("price=49%20USD&unit=H%20F"), "unit"],
    ["an empty unit", pay("price=49%20USD&unit="), "unit"],
    ["a to that is a DNA hash", pay(`to=${NETWORK}`), "to"],
    ["a to that is a transaction ID", pay(`to=${TRANSACTION}`), "to"],
    ["an empty to", pay("to="), "to"],
    ["a transaction that is an agent key", `${BASE}/view?transaction=${AGENT}`, "transaction"],
    [
      "an agreement that is a DNA hash",
      `${BASE}/agreement-pay?agreement=${NETWORK}&role=spender`,
      "agreement",
    ],
    ["the executor role", `${BASE}/agreement-request?agreement=${COLLECT}&role=executor`, "role"],
    ["inputs that are not JSON", agreementPay("inputs=%7Breceiver%7D"), "inputs"],
    ["inputs that are an array", agreementPay("inputs=%5B1%5D"), "inputs"],
    ["inputs that are null", agreementPay("inputs=null"), "inputs"],
    ["inputs that are a string", agreementPay("inputs=%22x%22"), "inputs"],
    ["empty inputs", agreementPay("inputs="), "inputs"],
    ["one unit twice on a side", pay("amount=1%20HF&amount=2%20HF"), "amount"],
    ["one unit twice on a trade side", trade("give=1%20HF&give=2%20HF"), "give"],
    ["one unit on both sides", trade("give=1%20HF&get=2%20HF"), "get"],
    ["a priced unit given and got", trade("give_price=1%20USD&give_unit=HF&get=2%20HF"), "get"],
    [
      "a unit given and priced as got",
      trade("give=1%20HF&get_price=1%20USD&get_unit=HF"),
      "get_unit",
    ],
    ["a malformed escape", pay("memo=100%25%zz"), "memo"],
    ["an escape that is not UTF-8", pay("memo=%E0%A4"), "memo"],
  ])("%s", (_, link, parameter) => {
    expect(refusedParameter(link)).toBe(parameter);
  });
});

const inputs = (json: string): string =>
  `${BASE}/agreement-pay?agreement=${FORWARD}&role=spender&inputs=${encodeURIComponent(json)}`;

describe("T1: text holds no control, direction or line separator character but a line feed", () => {
  const forbidden: [string, string][] = [
    ["NUL", "%00"],
    ["a tab", "%09"],
    ["a carriage return", "%0D"],
    ["a unit separator", "%1F"],
    ["DEL", "%7F"],
    ["a C1 control", "%C2%85"],
    ["U+061C", "%D8%9C"],
    ["U+200E", "%E2%80%8E"],
    ["U+200F", "%E2%80%8F"],
    ["U+2028", "%E2%80%A8"],
    ["U+2029", "%E2%80%A9"],
    ["U+202A", "%E2%80%AA"],
    ["U+202E", "%E2%80%AE"],
    ["U+2066", "%E2%81%A6"],
    ["U+2069", "%E2%81%A9"],
  ];

  it.each(forbidden)("a memo with %s is refused", (_, escaped) => {
    expect(refusedParameter(`${BASE}/pay?memo=a${escaped}b`)).toBe("memo");
  });

  it.each(forbidden)("a role with %s is refused", (_, escaped) => {
    expect(
      refusedParameter(`${BASE}/agreement-pay?agreement=${FORWARD}&role=spe${escaped}nder`)
    ).toBe("role");
  });

  it.each(forbidden)(
    "an inputs string at any depth, or a key, with %s is refused",
    (_, escaped) => {
      const character = decodeURIComponent(escaped);
      expect(refusedParameter(inputs(JSON.stringify({ a: `x${character}` })))).toBe("inputs");
      expect(refusedParameter(inputs(JSON.stringify({ a: { b: [1, [`x${character}`]] } })))).toBe(
        "inputs"
      );
      expect(refusedParameter(inputs(JSON.stringify({ a: { [`k${character}`]: 1 } })))).toBe(
        "inputs"
      );
      expect(refusedParameter(inputs(JSON.stringify({ [`k${character}`]: 1 })))).toBe("inputs");
    }
  );

  it("a memo and an inputs string keep a line feed", () => {
    expect(parsed(`${BASE}/pay?memo=line%0Anext`)).toMatchObject({ memo: "line\nnext" });
    const link = parsed(inputs(JSON.stringify({ note: "line\nnext" })));
    expect(link.action === "agreement-pay" && link.inputs.get("note")).toBe("line\nnext");
  });
});

describe("inputs", () => {
  it("is a Map of the object's own entries, and a __proto__ key changes no prototype", () => {
    const json = `{"__proto__":{"polluted":true},"receiver":"${AGENT}","nested":{"__proto__":{"deep":true}}}`;
    const link = parsed(
      `${BASE}/agreement-request?agreement=${COLLECT}&role=requestor&inputs=${encodeURIComponent(json)}`
    );
    if (link.action !== "agreement-request") throw new Error(`parsed as ${link.action}`);

    expect([...link.inputs.keys()]).toEqual(["__proto__", "receiver", "nested"]);
    expect(link.inputs.get("__proto__")).toEqual({ polluted: true });
    const nested = link.inputs.get("nested") as object;
    expect(Object.getPrototypeOf(nested)).toBe(Object.prototype);
    expect(Object.keys(nested)).toEqual(["__proto__"]);
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    expect(({} as Record<string, unknown>)["deep"]).toBeUndefined();
  });

  it.each([
    [
      "a decimal with more digits than a double holds",
      '{"seats":0.1000000000000000055511151231257827}',
    ],
    ["an integer past 2^53 that a double rounds", '{"count":9007199254740993}'],
    ["2^60 in full, which reads back as 1152921504606847000", '{"count":1152921504606846976}'],
    ["a number too large for a double", '{"seats":1e999}'],
    ["a number too small for a double", '{"seats":1e-400}'],
    ["a number a double rounds, deep inside", '{"meta":{"list":[1,2.00000000000000000001]}}'],
  ])("refuses %s", (_, json) => {
    expect(parseLink(inputs(json))).toEqual({
      problem: { parameter: "inputs", reason: "inexact-number" },
    });
  });

  it("keeps a number that reads back as the link writes it, in any of its forms", () => {
    const link = parsed(
      inputs('{"a":0.1,"b":1.50,"c":1E+2,"d":-0,"e":9007199254740992,"f":5e-324,"g":-12.5e-1}')
    );

    expect(link.action === "agreement-pay" && Object.fromEntries(link.inputs)).toEqual({
      a: 0.1,
      b: 1.5,
      c: 100,
      d: -0,
      e: 2 ** 53,
      f: 5e-324,
      g: -1.25,
    });
  });

  it.each([
    ["at the top", '{"receiver":"a","receiver":"b"}'],
    ["written with an escape", '{"note":"a","\\u006eote":"b"}'],
    ["deep inside", '{"meta":{"list":[{"a":1,"b":{},"a":2}]}}'],
  ])("refuses a key repeated in one object, %s", (_, json) => {
    expect(parseLink(inputs(json))).toEqual({
      problem: { parameter: "inputs", reason: "repeated-key" },
    });
  });

  it("keeps a key that each of two objects holds once", () => {
    const link = parsed(inputs('{"a":{"k":1},"b":{"k":2},"c":[{"k":3},{"k":"k"}],"k":["k","k"]}'));

    expect(link.action === "agreement-pay" && [...link.inputs.keys()]).toEqual([
      "a",
      "b",
      "c",
      "k",
    ]);
  });
});

describe("how values are read", () => {
  it("ignores a name the action does not list, names being exact and in lower case", () => {
    expect(parsed(`${BASE}/pay?colour=red&Amount=5%20HF&note=hi&note=again`)).toEqual({
      network: NETWORK,
      action: "pay",
      side: { kind: "empty" },
    });
    expect(parsed(`${BASE}/view?transaction=${TRANSACTION}&memo=a&memo=b`)).toEqual({
      network: NETWORK,
      action: "view",
      transaction: TRANSACTION,
    });
  });

  it("reads + as a space and %2B as a plus sign", () => {
    expect(parsed(`${BASE}/pay?amount=10+HF&memo=a+b%2Bc`)).toMatchObject({
      side: { kind: "amounts", amounts: [{ value: "10", unit: "HF" }] },
      memo: "a b+c",
    });
  });

  it("keeps the letter case of a mixed-case DNA hash", () => {
    expect(parsed(`${BASE}/request`).network).toBe(NETWORK);
  });

  it("keeps the letter case of a unit and an amount as written", () => {
    expect(parsed(`${BASE}/pay?amount=007.50%20hF&amount=1%20HF`)).toMatchObject({
      side: {
        kind: "amounts",
        amounts: [
          { value: "007.50", unit: "hF" },
          { value: "1", unit: "HF" },
        ],
      },
    });
  });

  it("takes this build's scheme in any letter case", () => {
    expect(parsed(`${SCHEME.toUpperCase()}://${NETWORK}/request`).action).toBe("request");
  });
});
