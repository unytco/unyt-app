import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { invokeMock, known, refreshNetworksMock, voucherDBMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  known: { networks: [] as unknown[] },
  refreshNetworksMock: vi.fn(),
  voucherDBMock: { fillEmail: vi.fn(), recordJoinEmail: vi.fn(), takeJoinEmail: vi.fn() },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("../client/network-manager", () => ({
  networkManager: { networks: { get: () => known.networks }, refreshNetworks: refreshNetworksMock },
}));
vi.mock("../db/voucher-db", () => ({ voucherDB: voucherDBMock }));

import { encodeHashToBase64 } from "@holochain/client";
import { BACKEND_COMMANDS } from "../../types/runtime";
import {
  claimVoucher,
  isClaimableAmount,
  isClaimRequested,
  listVouchers,
  newRequestId,
  normalizeEmail,
  proposalsOnChain,
  recordJoinEmail,
  saveJoinEmail,
  VoucherServiceError,
} from "../voucher-service";

const SERVICE = "https://vouchers.example";
const DNA = new Uint8Array([0x84, 0x2d, 0x24, ...Array(36).fill(7)]);
const AGENT = new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(1)]);
const NETWORK: any = { installedAppId: "unyt-app-holofuel", cellId: [DNA, AGENT] };
const SIGNED = {
  agent_key: encodeHashToBase64(AGENT),
  dna_hash: encodeHashToBase64(DNA),
  signature: "c2lnbmF0dXJl",
};
const CLAIM = { claim_id: "clm-1", amount: "250", status: "open", payload: "p-1" };
const VOUCHER = {
  id: "cert-1",
  type: "Presale",
  unit_index: "0",
  amount: "1000",
  remaining: "750",
  payer_agent: encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(5)])),
  claims: [],
};

const reply = (status: number, body: unknown) => ({
  ok: status < 400,
  status,
  json: async () => body,
});

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubEnv("VITE_VOUCHER_SERVICE_URL", SERVICE);
  invokeMock.mockReset().mockResolvedValue(SIGNED);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const sentBody = (call = 0) => JSON.parse(fetchMock.mock.calls[call]![1].body);
const signedRequest = (call = 0) => invokeMock.mock.calls[call]![1].request;

describe("normalizeEmail", () => {
  it("trims, lower-cases ASCII A to Z and changes nothing else", () => {
    expect(normalizeEmail("  User.Name@Example.COM\n")).toBe("user.name@example.com");
    expect(normalizeEmail("ÉLodie@Exämple.DE")).toBe("Élodie@exämple.de");
    expect(normalizeEmail("İpek@example.com")).toBe("İpek@example.com");
  });

  it.each(["", "   ", "user.example.com"])("is null for %j, which is empty or has no @", email => {
    expect(normalizeEmail(email)).toBeNull();
  });
});

describe("isClaimableAmount", () => {
  it.each([
    ["750", "750"],
    ["0.5", "750"],
    ["749.999999", "750"],
    ["750.000", "750"],
    ["1", "1.0"],
  ])("lets %s be claimed from %s remaining", (amount, remaining) => {
    expect(isClaimableAmount(amount, remaining)).toBe(true);
  });

  it.each([
    ["0", "750"],
    ["0.000", "750"],
    ["750.0000001", "750"],
    ["751", "750"],
    ["-5", "750"],
    ["1e2", "750"],
    [" 5", "750"],
    ["5.", "750"],
    ["0250", "750"],
    [".5", "750"],
    ["", "750"],
  ])("refuses %j from %s remaining", (amount, remaining) => {
    expect(isClaimableAmount(amount, remaining)).toBe(false);
  });
});

describe("newRequestId", () => {
  it("is a fresh version 4 UUID each time", () => {
    const first = newRequestId();
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newRequestId()).not.toBe(first);
  });
});

describe("a voucher service request", () => {
  it("lists with exactly the fields the network's agent signed, the email normalized", async () => {
    fetchMock.mockResolvedValue(reply(200, { vouchers: [VOUCHER] }));

    const vouchers = await listVouchers(NETWORK, "  User@Example.com ");

    expect(vouchers).toEqual([VOUCHER]);
    expect(invokeMock).toHaveBeenCalledWith(BACKEND_COMMANDS.SIGN_VOUCHER_REQUEST, {
      installedAppId: "unyt-app-holofuel",
      request: { kind: "list", email: "user@example.com", timestamp: expect.any(String) },
    });
    expect(fetchMock.mock.calls[0]![0]).toBe(`${SERVICE}/v1/vouchers/list`);
    const { kind: _kind, ...signedFields } = signedRequest();
    expect(sentBody()).toEqual({ ...signedFields, ...SIGNED });
  });

  it("claims with exactly the voucher, amount and request id the agent signed", async () => {
    const after = { ...VOUCHER, remaining: "500", claims: [CLAIM] };
    fetchMock.mockResolvedValue(reply(200, { claim: CLAIM, voucher: after }));

    const result = await claimVoucher(NETWORK, "user@example.com", VOUCHER, "250", "req-1");

    expect(result).toEqual({ claim: CLAIM, voucher: after });
    expect(signedRequest()).toMatchObject({
      kind: "claim",
      voucher_id: "cert-1",
      amount: "250",
      request_id: "req-1",
    });
    expect(fetchMock.mock.calls[0]![0]).toBe(`${SERVICE}/v1/vouchers/claim`);
    const { kind: _kind, ...signedFields } = signedRequest();
    expect(sentBody()).toEqual({ ...signedFields, ...SIGNED });
  });

  it("sends nothing the backend signed as another agent", async () => {
    invokeMock.mockResolvedValue({ ...SIGNED, agent_key: "uhCAk_someone_else" });

    await expect(listVouchers(NETWORK, "user@example.com")).rejects.toMatchObject({
      code: "signing_failed",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("signs and sends nothing for an email with no @", async () => {
    await expect(listVouchers(NETWORK, "user.example.com")).rejects.toMatchObject({
      code: "invalid_email",
    });
    expect(invokeMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails with the service's own error code and message", async () => {
    fetchMock.mockResolvedValue(
      reply(409, { error: { code: "exceeds_remaining", message: "Only 500 remains" } })
    );

    const failure = claimVoucher(NETWORK, "user@example.com", VOUCHER, "750", "req-1");

    await expect(failure).rejects.toBeInstanceOf(VoucherServiceError);
    await expect(failure).rejects.toMatchObject({
      code: "exceeds_remaining",
      message: "Only 500 remains",
    });
  });

  it("says this computer's clock is off when the service refuses the request's time", async () => {
    fetchMock.mockResolvedValue(
      reply(400, { error: { code: "timestamp_out_of_range", message: "Timestamp out of range" } })
    );

    await expect(listVouchers(NETWORK, "user@example.com")).rejects.toMatchObject({
      code: "timestamp_out_of_range",
      message: "This computer's clock is more than 5 minutes off. Set the clock and try again.",
    });
  });

  it("fails with claim_mismatch when the answer is not the claim it asked for", async () => {
    fetchMock.mockResolvedValue(
      reply(200, {
        claim: { ...CLAIM, amount: "750" },
        voucher: { ...VOUCHER, claims: [{ ...CLAIM, amount: "750" }] },
      })
    );

    await expect(
      claimVoucher(NETWORK, "user@example.com", VOUCHER, "250", "req-1")
    ).rejects.toMatchObject({
      code: "claim_mismatch",
      message: expect.stringContaining("did not match the claim"),
    });
  });

  it("fails with claim_mismatch when the voucher does not list the claim it answered", async () => {
    fetchMock.mockResolvedValue(
      reply(200, {
        claim: CLAIM,
        voucher: { ...VOUCHER, remaining: "500", claims: [{ ...CLAIM, payload: "p-2" }] },
      })
    );

    await expect(
      claimVoucher(NETWORK, "user@example.com", VOUCHER, "250", "req-1")
    ).rejects.toMatchObject({
      code: "claim_mismatch",
      message: expect.stringContaining("does not list claim clm-1 as it answered it"),
    });
  });

  it.each(["0", "751", "1e2"])("signs and sends no claim for %j of 750 remaining", async amount => {
    await expect(
      claimVoucher(NETWORK, "user@example.com", VOUCHER, amount, "req-1")
    ).rejects.toMatchObject({ code: "invalid_amount" });
    expect(invokeMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a unit that is not an index", { unit_index: "HF" }],
    ["an amount that is not a decimal", { remaining: 750 }],
    ["a payer agent that is not an agent key", { payer_agent: "uhCAk_redeemer" }],
  ])("treats a voucher with %s as an unreadable reply", async (_, field) => {
    fetchMock.mockResolvedValue(reply(200, { vouchers: [{ ...VOUCHER, ...field }] }));

    await expect(listVouchers(NETWORK, "user@example.com")).rejects.toMatchObject({
      code: "unreadable_reply",
    });
  });

  it("treats a voucher missing a field as an unreadable reply", async () => {
    const { payer_agent: _agent, ...incomplete } = VOUCHER;
    fetchMock.mockResolvedValue(reply(200, { vouchers: [incomplete] }));

    await expect(listVouchers(NETWORK, "user@example.com")).rejects.toMatchObject({
      code: "unreadable_reply",
    });
  });

  it("says the service is unreachable when the request itself fails", async () => {
    fetchMock.mockRejectedValue(new TypeError("Load failed"));

    await expect(listVouchers(NETWORK, "user@example.com")).rejects.toMatchObject({
      code: "unreachable",
    });
  });
});

describe("the join's email", () => {
  const JOINING = "https://joining.example";
  const installed = {
    installedAppId: "unyt-app-holofuel",
    originalDnaHash: DNA,
    cellId: [DNA, AGENT],
  };

  beforeEach(() => {
    known.networks = [];
    refreshNetworksMock.mockReset().mockResolvedValue([]);
    const joins = new Map<string, string>();
    voucherDBMock.recordJoinEmail
      .mockReset()
      .mockImplementation(async (service: string, happId: string, agent: string, email: string) => {
        joins.set(`${service} ${happId} ${agent}`, email);
      });
    voucherDBMock.takeJoinEmail
      .mockReset()
      .mockImplementation(async (service: string, happId: string, agent: string) =>
        joins.get(`${service} ${happId} ${agent}`)
      );
    voucherDBMock.fillEmail.mockReset().mockResolvedValue(undefined);
  });

  it("saves, normalized, the email the network's agent joined the service with", async () => {
    known.networks = [installed];
    await recordJoinEmail(`${JOINING}/`, "", SIGNED.agent_key, " Ada@Example.com ");

    await saveJoinEmail("unyt-app-holofuel", JOINING, "uhC0k-predecessor");

    expect(voucherDBMock.fillEmail).toHaveBeenCalledWith(
      encodeHashToBase64(DNA),
      "ada@example.com",
      "uhC0k-predecessor"
    );
  });

  it("asks the device again for a network it has not listed yet", async () => {
    refreshNetworksMock.mockResolvedValue([installed]);
    await recordJoinEmail(JOINING, "", SIGNED.agent_key, "ada@example.com");

    await saveJoinEmail("unyt-app-holofuel", JOINING);

    expect(voucherDBMock.fillEmail).toHaveBeenCalledWith(
      encodeHashToBase64(DNA),
      "ada@example.com",
      undefined
    );
  });

  it("saves nothing another service or agent joined with, or with no @, nor for a network the device does not have", async () => {
    known.networks = [installed];
    await recordJoinEmail("https://elsewhere.example", "", SIGNED.agent_key, "ada@example.com");
    await recordJoinEmail(JOINING, "", "uhCAk-another-agent", "bea@example.com");
    await recordJoinEmail(JOINING, "", SIGNED.agent_key, "ada.example.com");

    await saveJoinEmail("unyt-app-holofuel", JOINING);

    await recordJoinEmail(JOINING, "", SIGNED.agent_key, "ada@example.com");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await saveJoinEmail("unyt-app-elsewhere", JOINING);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("no network unyt-app-elsewhere"));
    warn.mockRestore();

    expect(voucherDBMock.fillEmail).not.toHaveBeenCalled();
  });

  it("never fails a join or install when the voucher store does", async () => {
    known.networks = [installed];
    voucherDBMock.recordJoinEmail.mockRejectedValue(new Error("QuotaExceededError"));
    voucherDBMock.takeJoinEmail.mockRejectedValue(new Error("QuotaExceededError"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(recordJoinEmail(JOINING, "", SIGNED.agent_key, "ada@example.com")).resolves.toBe(
      undefined
    );
    await expect(saveJoinEmail("unyt-app-holofuel", JOINING)).resolves.toBe(undefined);
    expect(voucherDBMock.fillEmail).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});

describe("proposalsOnChain", () => {
  const OTHER_AGENT = encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(6)]));
  const tx = (tx_type: string, agent: string, payload: unknown) =>
    ({ tx_type, counterparty: [agent], details: { [tx_type]: { payload } } }) as any;
  const proposal = (agent: string, note: string) => tx("Proposal", agent, { SimpleNote: note });
  const page = (items: unknown[], lastChunkId: number | null, endOfDataReached: boolean) => ({
    items: items as any[],
    lastChunkId,
    endOfDataReached,
  });
  const requested = (sent: Set<string>) => isClaimRequested(sent, VOUCHER as any, CLAIM as any);

  it("finds the payment request for a claim on any page of the agent's history", async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(page([proposal(VOUCHER.payer_agent, "p-other")], 50, false))
      .mockResolvedValueOnce(page([proposal(VOUCHER.payer_agent, CLAIM.payload)], 0, true));

    expect(requested(await proposalsOnChain(read))).toBe(true);
    expect(read.mock.calls).toEqual([[{ per_page: 100 }], [{ per_page: 100, high_boundary: 50 }]]);
  });

  it.each([
    ["to another agent", proposal(OTHER_AGENT, CLAIM.payload)],
    ["with another note", proposal(VOUCHER.payer_agent, "p-2")],
    ["with a JSON payload", tx("Proposal", VOUCHER.payer_agent, { JSON: CLAIM.payload })],
    ["that is a commitment", tx("Commitment", VOUCHER.payer_agent, { SimpleNote: CLAIM.payload })],
  ])("does not count a transaction %s", async (_, item) => {
    const read = vi.fn().mockResolvedValue(page([item], 0, true));

    expect(requested(await proposalsOnChain(read))).toBe(false);
  });

  it.each([
    ["names no next page", page([], null, false)],
    ["names a page it already read", page([], 100, false)],
  ])("fails, rather than answer from part of it, when the history %s", async (_, stuck) => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(page([], 100, false))
      .mockResolvedValue(stuck);

    await expect(proposalsOnChain(read)).rejects.toThrow("stopped before its end");
  });
});
