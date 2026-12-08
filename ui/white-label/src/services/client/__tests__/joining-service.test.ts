import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  joiningService,
  roleDnaModifiers,
  collectMembraneProofs,
  JoiningServiceError,
  POLLING_ABORTED,
  isSecureJoiningServiceUrl,
  isRetryableJoiningError,
} from "../joining-service";
import { getCopy } from "../../../copy/copy";

/**
 * Wire-shape coverage for the upstream joining-service contract move (top-level
 * `dna_modifiers`/`membrane_proofs` -> per-role `roles.<role>.{dna_modifiers,
 * membrane_proof}`), the two rejection shapes, the verify-time 500 that can hide
 * an already-ready session, and the /v1/reconnect recovery call. Every response
 * body below is shaped exactly like the live-server payloads and the upstream
 * joining-service/src/types.ts definitions, not the old flat shape, so this suite
 * would actually fail if a read site regressed to the old fields.
 */

const URL = "https://join.example";
const AGENT = "uhCAk_agent";

describe("joining-service wire contract", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    joiningService.reset();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("roleDnaModifiers / collectMembraneProofs", () => {
    it("reads a role's dna_modifiers out of a roles map", () => {
      const roles = { alliance: { dna_modifiers: { network_seed: "z", properties: {} } } };
      expect(roleDnaModifiers(roles, "alliance")).toEqual({ network_seed: "z", properties: {} });
      expect(roleDnaModifiers(roles, "other-role")).toBeUndefined();
      expect(roleDnaModifiers(undefined, "alliance")).toBeUndefined();
    });

    it("flattens per-role membrane proofs, dropping roles with none", () => {
      const roles = {
        alliance: { membrane_proof: "cHJvb2Y=", dna_modifiers: {} },
        unsigned: { dna_modifiers: {} },
      };
      expect(collectMembraneProofs(roles)).toEqual({ alliance: "cHJvb2Y=" });
      expect(collectMembraneProofs(undefined)).toEqual({});
    });
  });

  describe("fetchInfo / fetchProvision", () => {
    it("parses the roles-nested info shape verified from the live server", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          happ: { id: "unyt", name: "Unyt" },
          roles: { alliance: { dna_modifiers: { network_seed: "z", properties: {} } } },
          auth_methods: [{ any_of: ["agent_allow_list", "delegated_verification", "email_code"] }],
        }),
      });

      const info = await joiningService.fetchInfo(URL);

      expect(roleDnaModifiers(info.roles, "alliance")?.network_seed).toBe("z");
      expect((info as any).dna_modifiers).toBeUndefined();
    });

    it("parses the roles-nested provision shape, one membrane_proof per role", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          network_config: { auth_server_url: "https://hc-auth-iroh-unyt.holochain.org/" },
          roles: {
            alliance: {
              membrane_proof: "g6lz",
              dna_modifiers: { network_seed: "z", properties: {} },
            },
          },
        }),
      });

      const provision = await joiningService.fetchProvision(URL, "sess-1");

      expect(collectMembraneProofs(provision.roles)).toEqual({ alliance: "g6lz" });
      expect(roleDnaModifiers(provision.roles, "alliance")?.network_seed).toBe("z");
      expect((provision as any).membrane_proofs).toBeUndefined();
    });
  });

  describe("the two rejection shapes", () => {
    it("startJoin: a general rejection (status field on a 201) drives the rejected phase", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({
          session: "sess-1",
          status: "rejected",
          reason: "No method satisfied",
        }),
      });

      const result = await joiningService.startJoin(URL, AGENT, {});

      expect(result.status).toBe("rejected");
      expect(joiningService.state.get().phase).toBe("rejected");
      expect(joiningService.state.get().reason).toBe("No method satisfied");
    });

    it("startJoin: the network-scoped allow-list rejection (403 join_rejected) also drives the rejected phase", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 403,
        json: async () => ({
          error: { code: "join_rejected", message: "Agent is not allowed to join this network" },
        }),
      });

      await expect(joiningService.startJoin(URL, AGENT, {})).rejects.toMatchObject({
        code: "join_rejected",
      });
      expect(joiningService.state.get().phase).toBe("rejected");
      expect(joiningService.state.get().reason).toBe("Agent is not allowed to join this network");
    });

    it("startJoin: a non-rejection error (e.g. invalid_agent_key) stays on the error phase, not rejected", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ error: { code: "invalid_agent_key", message: "not a valid key" } }),
      });

      await expect(joiningService.startJoin(URL, AGENT, {})).rejects.toMatchObject({
        code: "invalid_agent_key",
      });
      expect(joiningService.state.get().phase).toBe("error");
    });

    it("verifyChallenge: the 403 join_rejected shape also drives the rejected phase", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 403,
        json: async () => ({
          error: { code: "join_rejected", message: "Agent is not allowed to join this network" },
        }),
      });

      await expect(
        joiningService.verifyChallenge(URL, "sess-1", "chal-1", "123456")
      ).rejects.toMatchObject({ code: "join_rejected" });
      expect(joiningService.state.get().phase).toBe("rejected");
    });

    it("pollStatus: a blocked hc_auth_approval agent surfaces as a general rejection (status field), not the 403 shape", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          session: "sess-1",
          status: "rejected",
          reason: "Agent blocked by administrator",
        }),
      });

      const result = await joiningService.pollStatus(URL, "sess-1");

      expect(result.status).toBe("rejected");
      expect(joiningService.state.get().phase).toBe("rejected");
      expect(joiningService.state.get().reason).toBe("Agent blocked by administrator");
    });

    it("pollStatus: the 403 join_rejected shape also drives the rejected phase", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 403,
        json: async () => ({
          error: { code: "join_rejected", message: "Agent is not allowed to join this network" },
        }),
      });

      await expect(joiningService.pollStatus(URL, "sess-1")).rejects.toMatchObject({
        code: "join_rejected",
      });
      expect(joiningService.state.get().phase).toBe("rejected");
      expect(joiningService.state.get().reason).toBe("Agent is not allowed to join this network");
    });
  });

  describe("verify-time 500 that can hide an already-ready session", () => {
    it("recovers via a status poll and returns the ready result instead of failing the join", async () => {
      fetchMock
        .mockResolvedValueOnce({
          ok: false,
          status: 500,
          json: async () => ({
            error: { code: "internal_error", message: "Internal server error" },
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ session: "sess-1", status: "ready" }),
        });

      const result = await joiningService.verifyChallenge(URL, "sess-1", "chal-1", "123456");

      expect(result.status).toBe("ready");
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(String(fetchMock.mock.calls[1]![0])).toContain("/v1/join/sess-1/status");
      expect(joiningService.state.get().phase).toBe("provisioning");
    });

    it("carries the rejection through when the recovery poll finds the session was rejected instead", async () => {
      fetchMock
        .mockResolvedValueOnce({
          ok: false,
          status: 500,
          json: async () => ({
            error: { code: "internal_error", message: "Internal server error" },
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            session: "sess-1",
            status: "rejected",
            reason: "No method satisfied",
          }),
        });

      const result = await joiningService.verifyChallenge(URL, "sess-1", "chal-1", "123456");

      expect(result.status).toBe("rejected");
      expect(result.reason).toBe("No method satisfied");
    });

    it("surfaces an honest, non-alarming failure when the recovery poll can't confirm anything either", async () => {
      fetchMock
        .mockResolvedValueOnce({
          ok: false,
          status: 500,
          json: async () => ({
            error: { code: "internal_error", message: "Internal server error" },
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ session: "sess-1", status: "pending", challenges: [] }),
        });

      await expect(
        joiningService.verifyChallenge(URL, "sess-1", "chal-1", "123456")
      ).rejects.toMatchObject({
        code: "verify_unconfirmed",
        message: expect.not.stringContaining("500"),
      });
    });
  });

  describe("reconnect", () => {
    it("signs the exact ISO timestamp via the injected signer and posts the base64 signature", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          session: "sess-recovered",
          linker_urls: [{ url: "wss://linker.example" }],
        }),
      });
      const signer = vi.fn().mockResolvedValue("c2ln");

      const result = await joiningService.reconnect(URL, AGENT, signer);

      expect(result.session).toBe("sess-recovered");
      expect(signer).toHaveBeenCalledTimes(1);
      const signedTimestamp = signer.mock.calls[0]![0] as string;
      expect(() => new Date(signedTimestamp).toISOString()).not.toThrow();

      const [calledUrl, init] = fetchMock.mock.calls[0]!;
      expect(String(calledUrl)).toContain("/v1/reconnect");
      const body = JSON.parse((init as RequestInit).body as string);
      expect(body).toEqual({ agent_key: AGENT, timestamp: signedTimestamp, signature: "c2ln" });
    });

    it("returns no session when the agent has no ready session in this network (not an error)", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ linker_urls: [{ url: "wss://linker.example" }] }),
      });

      const result = await joiningService.reconnect(URL, AGENT, async () => "c2ln");

      expect(result.session).toBeUndefined();
    });

    it("throws agent_not_joined on a 403 (the agent has never joined at all)", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 403,
        json: async () => ({
          error: { code: "agent_not_joined", message: "This agent key has not completed joining" },
        }),
      });

      await expect(joiningService.reconnect(URL, AGENT, async () => "c2ln")).rejects.toMatchObject({
        code: "agent_not_joined",
      });
    });
  });

  describe("multi-network (happId as network)", () => {
    it("fetchInfo scopes discovery to GET /v1/info/:happ_id when a happId is given", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          happ: { id: "acme-net", name: "Acme" },
          auth_methods: ["open"],
        }),
      });

      await joiningService.fetchInfo(URL, "acme-net");

      expect(String(fetchMock.mock.calls[0]![0])).toBe(`${URL}/v1/info/acme-net`);
    });

    it("fetchInfo hits the bare GET /v1/info when no happId is given", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ happ: { id: "unyt", name: "Unyt" }, auth_methods: ["open"] }),
      });

      await joiningService.fetchInfo(URL);

      expect(String(fetchMock.mock.calls[0]![0])).toBe(`${URL}/v1/info`);
    });

    it("startJoin includes network in the POST /v1/join body when a happId is given", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ session: "sess-1", status: "ready" }),
      });

      await joiningService.startJoin(URL, AGENT, {}, { network: "acme-net" });

      const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
      expect(body).toEqual({ agent_key: AGENT, claims: {}, network: "acme-net" });
    });

    it("startJoin omits network from the body entirely when no happId is given", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ session: "sess-1", status: "ready" }),
      });

      await joiningService.startJoin(URL, AGENT, {});

      const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
      expect(body).toEqual({ agent_key: AGENT, claims: {} });
      expect("network" in body).toBe(false);
    });
  });

  describe("agent-key-to-hApp association (JOINING_SERVICE_API.md, docs/client-integration branch, §4.2)", () => {
    it("records the association BEFORE POST /v1/join goes out, and the new email once the service accepts it", async () => {
      const record = { agentKey: AGENT, joiningServiceUrl: URL, happId: "acme-net" };
      localStorage.setItem(
        "unyt-pending-join",
        JSON.stringify({ ...record, email: "earlier@example.com" })
      );
      const order: unknown[] = [];
      fetchMock.mockImplementationOnce(async () => {
        order.push("fetch");
        return {
          ok: true,
          status: 201,
          json: async () => ({ session: "sess-1", status: "ready" }),
        };
      });
      const originalSetItem = localStorage.setItem.bind(localStorage);
      const setItemSpy = vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
        if (key === "unyt-pending-join") order.push(JSON.parse(value));
        originalSetItem(key, value);
      });

      await joiningService.startJoin(
        URL,
        AGENT,
        { email: "jo@example.com" },
        { network: "acme-net" }
      );

      expect(order).toEqual([
        { ...record, email: "earlier@example.com" },
        "fetch",
        { ...record, email: "jo@example.com" },
      ]);
      setItemSpy.mockRestore();
    });

    it("records the association with no happId when joining the static network", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ session: "sess-1", status: "ready" }),
      });

      await joiningService.startJoin(URL, AGENT, {});

      expect(JSON.parse(localStorage.getItem("unyt-pending-join")!)).toEqual({
        agentKey: AGENT,
        joiningServiceUrl: URL,
      });
    });

    it("survives a join failure: the association is still on disk to recover with, since it must be", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ error: { code: "internal_error", message: "boom" } }),
      });

      await expect(
        joiningService.startJoin(URL, AGENT, {}, { network: "acme-net" })
      ).rejects.toThrow();

      expect(JSON.parse(localStorage.getItem("unyt-pending-join")!)).toEqual({
        agentKey: AGENT,
        joiningServiceUrl: URL,
        happId: "acme-net",
      });
    });

    it("reset() leaves the recorded association: only an install or a cancel ends the join", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ session: "sess-1", status: "ready" }),
      });
      await joiningService.startJoin(URL, AGENT, {}, { network: "acme-net" });

      joiningService.reset();

      expect(localStorage.getItem("unyt-pending-join")).not.toBeNull();
    });
  });
});

describe("didit_with_email", () => {
  afterEach(() => {
    joiningService.reset();
    vi.unstubAllGlobals();
  });

  it("the record keeps the joining code and the migration before the join goes out, and the email once it is accepted", async () => {
    localStorage.clear();
    const migration = {
      package: { payload: {}, notary_signatures: [], close_action: "c" },
      fromDnaB64: "uhC0k_old",
      toDnaB64: "uhC0k_new",
    };
    const record = () => JSON.parse(localStorage.getItem("unyt-pending-join")!);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        expect(record()).toMatchObject({ joiningCode: "CODE", migration });
        expect(record().email).toBeUndefined();
        return { ok: true, status: 201, json: async () => ({ session: "s1", status: "ready" }) };
      })
    );

    await joiningService.startJoin(
      URL,
      AGENT,
      { email: "jo@example.com" },
      { network: "acme-net", record: { joiningCode: "CODE", migration } }
    );

    expect(record()).toEqual({
      agentKey: AGENT,
      joiningServiceUrl: URL,
      happId: "acme-net",
      email: "jo@example.com",
      joiningCode: "CODE",
      migration,
    });
  });

  it.each<[unknown, boolean]>([
    [new JoiningServiceError("request_timeout", "x"), true],
    [new JoiningServiceError("internal", "x", 500), true],
    [new JoiningServiceError("agent_revoked", "x", 403), false],
    [new JoiningServiceError("timestamp_out_of_range", "x", 400), false],
    [new JoiningServiceError("invalid_agent_key", "x", 400), false],
    [new JoiningServiceError("invalid_signature", "x", 400), false],
    [new JoiningServiceError("unknown_network", "x", 400), false],
    [new JoiningServiceError("insecure_url", "x"), false],
    [new Error("Signing failed"), false],
  ])("%s is worth asking again: %s", (error, retryable) => {
    expect(isRetryableJoiningError(error)).toBe(retryable);
  });
});

describe("joining-service requests settle", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  /** A fetch that never answers and, like the real one, rejects once its signal aborts. */
  function hungFetch(_url: string, init?: RequestInit): Promise<Response> {
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(new DOMException("The operation was aborted.", "AbortError"))
      );
    });
  }

  function reply(body: unknown) {
    return { ok: true, status: 200, statusText: "OK", json: async () => body };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    sessionStorage.clear();
    joiningService.reset();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    joiningService.reset();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("a request the service never answers rejects at 30 s with a JoiningServiceError", async () => {
    fetchMock.mockImplementation(hungFetch);
    const result = joiningService.fetchInfo(URL).then(
      () => "resolved",
      (e: unknown) => e
    );

    await vi.advanceTimersByTimeAsync(29_999);
    expect(await Promise.race([result, Promise.resolve("pending")])).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);

    const error = await result;
    expect(error).toBeInstanceOf(JoiningServiceError);
    expect((error as JoiningServiceError).code).toBe("request_timeout");
  });

  it("a reply whose body never finishes also rejects at 30 s", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => ({
      ok: true,
      status: 200,
      statusText: "OK",
      json: () =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("The operation was aborted.", "AbortError"))
          )
        ),
    }));
    const result = joiningService.fetchInfo(URL).catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(30_000);

    expect(((await result) as JoiningServiceError).code).toBe("request_timeout");
  });

  it("an answered request leaves no timer behind", async () => {
    fetchMock.mockResolvedValue(reply({ happ: { id: "unyt", name: "Unyt" }, auth_methods: [] }));

    await joiningService.fetchInfo(URL);

    expect(vi.getTimerCount()).toBe(0);
  });

  it("stopPolling settles the pending poll with POLLING_ABORTED", async () => {
    fetchMock.mockImplementation(hungFetch);
    const polling = joiningService.startPolling(URL, "sess-1").catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(0);

    joiningService.stopPolling();

    const error = await polling;
    expect(error).toBeInstanceOf(JoiningServiceError);
    expect((error as JoiningServiceError).code).toBe(POLLING_ABORTED);
  });

  it("polling reads true only while a poll loop runs", async () => {
    fetchMock.mockImplementation(hungFetch);
    expect(joiningService.polling.get()).toBe(false);

    const polling = joiningService.startPolling(URL, "sess-1").catch(() => {});
    expect(joiningService.polling.get()).toBe(true);

    joiningService.stopPolling();
    await polling;
    expect(joiningService.polling.get()).toBe(false);
  });

  it("while polling is refused, startPolling rejects at once and never polls", async () => {
    joiningService.refusePolling(true);
    try {
      const error = await joiningService.startPolling(URL, "sess-1").catch((e: unknown) => e);
      expect((error as JoiningServiceError).code).toBe(POLLING_ABORTED);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(joiningService.polling.get()).toBe(false);
    } finally {
      joiningService.refusePolling(false);
    }
  });

  it("a poll that comes back ready after reset() cannot resolve the loop that would install", async () => {
    let answer!: (value: unknown) => void;
    fetchMock.mockImplementation(() => new Promise(resolve => (answer = resolve)));
    let resolved = false;
    const polling = joiningService.startPolling(URL, "sess-1").then(
      () => (resolved = true),
      (e: unknown) => e
    );
    await vi.advanceTimersByTimeAsync(0);

    joiningService.reset();
    answer(reply({ session: "sess-1", status: "ready" }));
    await vi.advanceTimersByTimeAsync(0);

    expect(resolved).toBe(false);
    expect(((await polling) as JoiningServiceError).code).toBe(POLLING_ABORTED);
    expect(joiningService.state.get().phase).toBe("idle");
  });

  it("a join the service never answers ends on the error phase at 30 s", async () => {
    fetchMock.mockImplementation(hungFetch);
    const joining = joiningService.startJoin(URL, AGENT, {}).catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(30_000);

    expect(((await joining) as JoiningServiceError).code).toBe("request_timeout");
    expect(joiningService.state.get().phase).toBe("error");
  });

  it("a join that cannot reach the service ends on the error phase", async () => {
    fetchMock.mockRejectedValue(new TypeError("Load failed"));

    await expect(joiningService.startJoin(URL, AGENT, {})).rejects.toThrow("Load failed");

    expect(joiningService.state.get()).toMatchObject({ phase: "error", error: "Load failed" });
  });

  it.each<[string, () => Promise<unknown>]>([
    ["an info read", () => joiningService.fetchInfo(URL)],
    ["a join", () => joiningService.startJoin(URL, AGENT, {})],
  ])("%s answered with a body that is not JSON ends on the error phase", async (_name, call) => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => {
        throw new SyntaxError("Unexpected token '<'");
      },
    });

    const error = await call().catch((e: unknown) => e);

    expect((error as JoiningServiceError).code).toBe("unreadable_reply");
    expect(joiningService.state.get()).toMatchObject({
      phase: "error",
      error: getCopy("joining-service-unreadable-reply"),
    });
  });
});

describe("a joining service is reached only at a secure address", () => {
  const INSECURE = "http://join.example";
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    joiningService.reset();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    joiningService.reset();
    vi.unstubAllGlobals();
  });

  it.each([
    "https://join.example",
    "https://join.example:8443/base",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "HTTP://LOCALHOST:3000",
  ])("accepts %s", url => {
    expect(isSecureJoiningServiceUrl(url)).toBe(true);
  });

  it.each([
    "http://join.example",
    "http://localhost.join.example",
    "http://127.0.0.1.join.example",
    "http://localhost@join.example",
    "http://10.0.0.1:3000",
    "http://[::1]:3000",
    "ws://localhost:3000",
    "ftp://join.example",
    "join.example",
    "",
  ])("refuses %s", url => {
    expect(isSecureJoiningServiceUrl(url)).toBe(false);
  });

  it.each<[string, () => Promise<unknown>]>([
    ["fetchInfo", () => joiningService.fetchInfo(INSECURE)],
    ["startJoin", () => joiningService.startJoin(INSECURE, AGENT, {})],
    ["verifyChallenge", () => joiningService.verifyChallenge(INSECURE, "sess-1", "ch-1", "123")],
    ["pollStatus", () => joiningService.pollStatus(INSECURE, "sess-1")],
    ["startPolling", () => joiningService.startPolling(INSECURE, "sess-1")],
    ["fetchProvision", () => joiningService.fetchProvision(INSECURE, "sess-1")],
    ["reconnect", () => joiningService.reconnect(INSECURE, AGENT, async () => "sig")],
  ])("%s refuses an http address before anything is sent", async (_name, call) => {
    const error = await call().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(JoiningServiceError);
    expect((error as JoiningServiceError).code).toBe("insecure_url");
    expect((error as JoiningServiceError).message).toContain("https");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a join restored from sessionStorage with an http address is refused", async () => {
    sessionStorage.setItem(
      "unyt-joining-state",
      JSON.stringify({ phase: "waiting_approval", session: "sess-1", joiningServiceUrl: INSECURE })
    );
    const saved = joiningService.restore()!;

    const error = await joiningService
      .startPolling(saved.joiningServiceUrl!, saved.session!)
      .catch((e: unknown) => e);

    expect((error as JoiningServiceError).code).toBe("insecure_url");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("no log line names the joining session", () => {
  const SESSION = "sess-must-stay-out-of-the-logs";
  const CONSOLE = ["log", "info", "debug", "warn", "error"] as const;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    joiningService.reset();
    for (const level of CONSOLE) vi.spyOn(console, level).mockImplementation(() => {});
  });

  afterEach(() => {
    joiningService.reset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("through a join, a verify, a poll, a provision and a restore", async () => {
    const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
    const challenge = { id: "ch-1", type: "email_code", description: "code" };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          reply({ session: SESSION, status: "pending", challenges: [challenge] })
        )
        .mockResolvedValueOnce(reply({ status: "pending", challenges_remaining: [challenge] }))
        .mockResolvedValueOnce(reply({ session: SESSION, status: "ready" }))
        .mockResolvedValueOnce(reply({ roles: { alliance: { membrane_proof: "p" } } }))
    );

    await joiningService.startJoin(URL, AGENT, { email: "a@b.example" });
    await joiningService.verifyChallenge(URL, SESSION, "ch-1", "123");
    await joiningService.pollStatus(URL, SESSION);
    await joiningService.fetchProvision(URL, SESSION);
    expect(joiningService.restore()?.session).toBe(SESSION);

    const logged = CONSOLE.flatMap(level => vi.mocked(console[level]).mock.calls);
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.filter(args => JSON.stringify(args).includes(SESSION))).toEqual([]);
  });
});
