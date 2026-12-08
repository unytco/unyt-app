import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BACKEND_COMMANDS } from "../../../types/runtime";

/**
 * Component coverage for <joining-view>'s install routing (happy-dom): a
 * fresh join always round-trips through the joining service to get its
 * proof, no locally cached proof ever substitutes for one, while a hard 409
 * on POST /v1/join (real joining-service, mocked fetch) routes through
 * networkManager.recoverAlreadyJoined instead: these are different
 * situations and must not collapse into the same code path (see
 * network-manager.ts's recoverAlreadyJoined). Also covers the missing-seed
 * guard: a provision without a network_seed must fail visibly, not install
 * onto an empty-seed network.
 *
 * network-manager is mocked; the real joiningService (and its real fetch
 * calls, via a mocked global fetch) is exercised, matching how the app itself
 * wires these two together.
 */

const { ensureAgentKeyMock, recoverAlreadyJoinedMock, invokeMock } = vi.hoisted(() => ({
  ensureAgentKeyMock: vi.fn(),
  recoverAlreadyJoinedMock: vi.fn(),
  invokeMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

const { recordJoinEmailMock, saveJoinEmailMock } = vi.hoisted(() => ({
  recordJoinEmailMock: vi.fn(),
  saveJoinEmailMock: vi.fn(),
}));
vi.mock("../../../services/voucher-service", async importActual => ({
  ...(await importActual<typeof import("../../../services/voucher-service")>()),
  recordJoinEmail: recordJoinEmailMock,
  saveJoinEmail: saveJoinEmailMock,
}));

vi.mock("../../../services/client/network-manager", async () => {
  const actual = await vi.importActual<typeof import("../../../services/client/network-manager")>(
    "../../../services/client/network-manager"
  );
  return {
    ...actual,
    networkManager: {
      ensureAgentKey: ensureAgentKeyMock,
      recoverAlreadyJoined: recoverAlreadyJoinedMock,
      setSetupData: vi.fn(),
    },
  };
});

import "../joining-view";
import { getCopy } from "../../../copy/copy";
import {
  joiningService,
  JoiningServiceError,
  POLLING_ABORTED,
} from "../../../services/client/joining-service";

const URL = "https://join.example";
const AGENT = "uhCAk_agent";

const INFO_BODY = {
  happ: { id: "unyt", name: "Unyt" },
  roles: { alliance: { dna_modifiers: { network_seed: "seed-x", properties: {} } } },
  auth_methods: ["open"],
};

async function mountJoiningView(opts: { authOnly?: boolean; happId?: string } = {}): Promise<any> {
  const el: any = document.createElement("joining-view");
  el.joiningServiceUrl = URL;
  el.agentKey = AGENT;
  if (opts.authOnly) el.authOnly = true;
  if (opts.happId) el.happId = opts.happId;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function phasesSeen(): string[] {
  const phases: string[] = [];
  const set = joiningService.state.set.bind(joiningService.state);
  vi.spyOn(joiningService.state, "set").mockImplementation(next => {
    phases.push(next.phase);
    set(next);
  });
  return phases;
}

function flush(times = 5): Promise<void> {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < times; i++) p = p.then(() => new Promise(r => setTimeout(r, 0)));
  return p;
}

describe("joining-view, install routing", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    joiningService.reset();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    ensureAgentKeyMock.mockReset().mockResolvedValue(AGENT);
    recoverAlreadyJoinedMock.mockReset();
    invokeMock.mockReset();
    recordJoinEmailMock.mockReset().mockResolvedValue(undefined);
    saveJoinEmailMock.mockReset().mockResolvedValue(undefined);
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "debug").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("a fresh join always round-trips through the joining service for its proof, never a local cache", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => INFO_BODY })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ session: "sess-1", status: "ready" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          roles: {
            alliance: { membrane_proof: "fresh-proof", dna_modifiers: { network_seed: "seed-x" } },
          },
        }),
      });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === BACKEND_COMMANDS.INSTALL_NETWORK_APP) {
        return { installed_app_id: "net-1", port: 1234, token: [1, 2, 3] };
      }
      throw new Error(`unexpected invoke: ${cmd}`);
    });

    const el = await mountJoiningView();
    await flush();

    el.shadowRoot.querySelector(".submit-btn")!.click();
    await flush();

    expect(recoverAlreadyJoinedMock).not.toHaveBeenCalled();
    // /v1/info, POST /v1/join, GET the provision: every call the service
    // needs to mint a fresh proof, with nothing served from storage.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[1]![0])).toContain("/v1/join");
    expect(invokeMock).toHaveBeenCalledWith(BACKEND_COMMANDS.INSTALL_NETWORK_APP, {
      input: expect.objectContaining({
        network_seed: "seed-x",
        membrane_proofs: { alliance: "fresh-proof" },
      }),
    });
    expect(joiningService.state.get().phase).toBe("ready");
  });

  it("a hard 409 on join recovers through networkManager.recoverAlreadyJoined", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => INFO_BODY })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({
          error: { code: "agent_already_joined", message: "Use POST /v1/reconnect instead" },
        }),
      });
    recoverAlreadyJoinedMock.mockResolvedValue({
      roles: {
        alliance: {
          membrane_proof: "reconnected-proof",
          dna_modifiers: { network_seed: "seed-x" },
        },
      },
    });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === BACKEND_COMMANDS.INSTALL_NETWORK_APP) {
        return { installed_app_id: "net-1", port: 1234, token: [1, 2, 3] };
      }
      throw new Error(`unexpected invoke: ${cmd}`);
    });

    const el = await mountJoiningView();
    await flush();
    el._claims = { email: "ada@example.com" };
    const phases = phasesSeen();

    el.shadowRoot.querySelector(".submit-btn")!.click();
    await flush();

    expect(phases[phases.indexOf("error") + 1]).toBe("provisioning");
    expect(recoverAlreadyJoinedMock).toHaveBeenCalledWith(URL, AGENT);
    expect(recordJoinEmailMock).not.toHaveBeenCalled();
    expect(saveJoinEmailMock).toHaveBeenCalledWith("net-1", URL);
    expect(invokeMock).toHaveBeenCalledWith(BACKEND_COMMANDS.INSTALL_NETWORK_APP, {
      input: expect.objectContaining({
        network_seed: "seed-x",
        membrane_proofs: { alliance: "reconnected-proof" },
      }),
    });
    expect(joiningService.state.get().phase).toBe("ready");
  });

  it("a recovered provision with no network seed fails visibly instead of installing onto an empty seed", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => INFO_BODY })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({
          error: { code: "agent_already_joined", message: "Use POST /v1/reconnect instead" },
        }),
      });
    // Malformed/incomplete provision: a proof but no dna_modifiers at all.
    recoverAlreadyJoinedMock.mockResolvedValue({
      roles: { alliance: { membrane_proof: "reconnected-proof" } },
    });

    const el = await mountJoiningView();
    await flush();

    el.shadowRoot.querySelector(".submit-btn")!.click();
    await flush();

    expect(invokeMock).not.toHaveBeenCalledWith(
      BACKEND_COMMANDS.INSTALL_NETWORK_APP,
      expect.anything()
    );
    expect(joiningService.state.get().phase).toBe("install_failed");
    expect(joiningService.state.get().error).toContain("network seed");
  });

  it("authOnly records its claim's email and restarts hc-auth directly, with no provision fetch", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => INFO_BODY })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ session: "sess-1", status: "ready" }),
      });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === BACKEND_COMMANDS.COMPLETE_HC_AUTH_AND_RESTART) {
        return { ok: true };
      }
      throw new Error(`unexpected invoke: ${cmd}`);
    });

    const el = await mountJoiningView({ authOnly: true });
    let completed = false;
    el.addEventListener("auth-verification-complete", () => {
      completed = true;
    });
    await flush();
    el._claims = { email: "ada@example.com" };

    el.shadowRoot.querySelector(".submit-btn")!.click();
    await flush();

    expect(recordJoinEmailMock).toHaveBeenCalledWith(URL, "", AGENT, "ada@example.com");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(invokeMock).toHaveBeenCalledWith(BACKEND_COMMANDS.COMPLETE_HC_AUTH_AND_RESTART);
    expect(completed).toBe(true);
    expect(joiningService.state.get().phase).toBe("ready");
  });

  async function verifyThenRestartFails(error: unknown): Promise<any> {
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => INFO_BODY })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ session: "sess-1", status: "ready" }),
      });
    invokeMock.mockRejectedValue(error);
    const el = await mountJoiningView({ authOnly: true });
    await flush();

    el.shadowRoot.querySelector(".submit-btn")!.click();
    await flush();
    await el.updateComplete;
    return el;
  }

  it("authOnly keeps the verification screen when the restore is not admitted yet, and Try again restarts hc-auth, not the join", async () => {
    const el = await verifyThenRestartFails({ kind: "not_admitted", message: "Pending" });

    expect(el.shadowRoot.querySelector("h2")!.textContent.trim()).toBe(
      getCopy("verify-your-identity")
    );
    expect(el.shadowRoot.querySelector(".spinner")).toBe(null);
    expect(el.shadowRoot.querySelector(".error-msg[role=alert]")!.textContent).toBe(
      getCopy("restore-not-admitted")
    );
    const again = el.shadowRoot.querySelector(".submit-btn")!;
    expect(again.textContent.trim()).toBe(getCopy("try-again"));

    invokeMock.mockResolvedValue({ status: "authorized" });
    again.click();
    again.click();
    await flush();

    expect(invokeMock.mock.calls).toEqual([
      [BACKEND_COMMANDS.COMPLETE_HC_AUTH_AND_RESTART],
      [BACKEND_COMMANDS.COMPLETE_HC_AUTH_AND_RESTART],
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(joiningService.state.get().phase).toBe("ready");
  });

  it.each([
    [{ kind: "unreachable", message: "RestoreFailed" }, null],
    [{ kind: "blocked", message: "HcAuthFailed" }, null],
    ["Conductor restart failed: lair", "account-action-failed"],
  ])(
    "authOnly shows the line for a failed hc-auth restart (%o), never the backend's text",
    async (error, line) => {
      const el = await verifyThenRestartFails(error);

      const shown = el.shadowRoot.querySelector(".error-msg[role=alert]");
      if (line === null) {
        expect(shown).toBe(null);
        expect(joiningService.state.get().phase).toBe("idle");
      } else {
        expect(shown!.textContent).toBe(getCopy(line));
        expect(el.shadowRoot.querySelector(".submit-btn")!.textContent.trim()).toBe(
          getCopy("try-again")
        );
      }
    }
  );

  it("a network-scoped allow-list rejection (403 join_rejected) shows the rejected terminal", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => INFO_BODY })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        json: async () => ({
          error: { code: "join_rejected", message: "Agent is not allowed to join this network" },
        }),
      });

    const el = await mountJoiningView();
    await flush();

    el.shadowRoot.querySelector(".submit-btn")!.click();
    await flush();

    expect(joiningService.state.get().phase).toBe("rejected");
    expect(el.shadowRoot.textContent).toContain("Agent is not allowed to join this network");
    expect(invokeMock).not.toHaveBeenCalledWith(
      BACKEND_COMMANDS.INSTALL_NETWORK_APP,
      expect.anything()
    );
  });

  describe("happId (multi-network) threading", () => {
    it("scopes discovery to GET /v1/info/:happ_id when a happId is set", async () => {
      fetchMock
        .mockResolvedValueOnce({ ok: true, status: 200, json: async () => INFO_BODY })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ session: "sess-1", status: "ready" }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            roles: { alliance: { membrane_proof: "p", dna_modifiers: { network_seed: "seed-x" } } },
          }),
        });
      invokeMock.mockResolvedValue({ installed_app_id: "net-1", port: 1234, token: [1] });

      const el = await mountJoiningView({ happId: "acme-net" });
      await flush();

      expect(String(fetchMock.mock.calls[0]![0])).toContain("/v1/info/acme-net");

      el.shadowRoot.querySelector(".submit-btn")!.click();
      await flush();

      const joinBody = JSON.parse((fetchMock.mock.calls[1]![1] as RequestInit).body as string);
      expect(joinBody.network).toBe("acme-net");
    });

    it("omits happId entirely (bare /v1/info, no network in the join body) when none is set", async () => {
      fetchMock
        .mockResolvedValueOnce({ ok: true, status: 200, json: async () => INFO_BODY })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ session: "sess-1", status: "ready" }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            roles: { alliance: { membrane_proof: "p", dna_modifiers: { network_seed: "seed-x" } } },
          }),
        });
      invokeMock.mockResolvedValue({ installed_app_id: "net-1", port: 1234, token: [1] });

      const el = await mountJoiningView();
      await flush();

      expect(String(fetchMock.mock.calls[0]![0])).toBe(`${URL}/v1/info`);

      el.shadowRoot.querySelector(".submit-btn")!.click();
      await flush();

      const joinBody = JSON.parse((fetchMock.mock.calls[1]![1] as RequestInit).body as string);
      expect("network" in joinBody).toBe(false);
    });

    it("passes happId through to networkManager.recoverAlreadyJoined on a hard 409", async () => {
      fetchMock
        .mockResolvedValueOnce({ ok: true, status: 200, json: async () => INFO_BODY })
        .mockResolvedValueOnce({
          ok: false,
          status: 409,
          json: async () => ({
            error: { code: "agent_already_joined", message: "Use POST /v1/reconnect instead" },
          }),
        });
      recoverAlreadyJoinedMock.mockResolvedValue({
        roles: {
          alliance: {
            membrane_proof: "reconnected-proof",
            dna_modifiers: { network_seed: "seed-x" },
          },
        },
      });
      invokeMock.mockImplementation(async (cmd: string) => {
        if (cmd === BACKEND_COMMANDS.INSTALL_NETWORK_APP) {
          return { installed_app_id: "net-1", port: 1234, token: [1, 2, 3] };
        }
        throw new Error(`unexpected invoke: ${cmd}`);
      });

      const el = await mountJoiningView({ happId: "acme-net" });
      await flush();

      el.shadowRoot.querySelector(".submit-btn")!.click();
      await flush();

      expect(recoverAlreadyJoinedMock).toHaveBeenCalledWith(URL, AGENT, "acme-net");
    });
  });

  describe("an approval wait that is stopped", () => {
    it("shows no error when the poll was stopped on purpose", async () => {
      fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => INFO_BODY });
      const el = await mountJoiningView();
      vi.spyOn(joiningService, "startPolling").mockRejectedValue(
        new JoiningServiceError(POLLING_ABORTED, "Polling aborted")
      );

      await el._waitForApproval("sess-1");

      expect(el._errorMessage).toBe("");
    });

    it("still shows a poll that failed for another reason", async () => {
      fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => INFO_BODY });
      const el = await mountJoiningView();
      vi.spyOn(joiningService, "startPolling").mockRejectedValue(
        new JoiningServiceError("session_expired", "The session expired.")
      );

      await el._waitForApproval("sess-1");

      expect(el._errorMessage).toBe("The session expired.");
    });
  });

  describe("a joining service that stops answering shows its error with Retry, not a spinner", () => {
    const offline = () => Promise.reject(new TypeError("Load failed"));
    const info = { ok: true, status: 200, json: async () => INFO_BODY };

    function resumeWaitingApproval() {
      sessionStorage.setItem(
        "unyt-joining-state",
        JSON.stringify({ phase: "waiting_approval", session: "sess-1", joiningServiceUrl: URL })
      );
    }

    async function screen(el: any) {
      await flush();
      await el.updateComplete;
      return {
        phase: joiningService.state.get().phase,
        spinner: el.shadowRoot.querySelector(".spinner"),
        error: el.shadowRoot.querySelector(".error-msg")?.textContent.trim(),
        button: el.shadowRoot.querySelector(".submit-btn")?.textContent.trim(),
      };
    }

    const errorWithRetry = {
      phase: "error",
      spinner: null,
      error: "Load failed",
      button: getCopy("retry"),
    };

    it("when a join is sent", async () => {
      fetchMock.mockResolvedValueOnce(info).mockImplementationOnce(offline);
      const el = await mountJoiningView();
      await flush();

      el.shadowRoot.querySelector(".submit-btn")!.click();

      expect(await screen(el)).toEqual(errorWithRetry);
    });

    it("when an approval wait's poll fails, and it keeps waiting", async () => {
      resumeWaitingApproval();
      fetchMock.mockResolvedValueOnce(info).mockImplementationOnce(offline);

      const el = await mountJoiningView();

      expect(await screen(el)).toEqual({ ...errorWithRetry, phase: "waiting_approval" });
    });

    it("and its Retry picks up the same join rather than joining again", async () => {
      resumeWaitingApproval();
      fetchMock.mockResolvedValueOnce(info).mockImplementationOnce(offline);
      const el = await mountJoiningView({ authOnly: true });
      await screen(el);
      const before = fetchMock.mock.calls.length;
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ session: "sess-1", status: "ready" }),
      });
      invokeMock.mockResolvedValue({ ok: true });

      el.shadowRoot.querySelector(".submit-btn")!.click();
      await flush();

      const sent = fetchMock.mock.calls.slice(before).map(([url]) => String(url));
      expect(sent).toEqual([`${URL}/v1/join/sess-1/status`]);
      expect(invokeMock).toHaveBeenCalledWith(BACKEND_COMMANDS.COMPLETE_HC_AUTH_AND_RESTART);
      expect(joiningService.state.get().phase).toBe("ready");
    });
  });

  it("a joining service that is not https shows the refusal, not an endless spinner", async () => {
    const el: any = document.createElement("joining-view");
    el.joiningServiceUrl = "http://join.example";
    el.agentKey = AGENT;
    el.authOnly = true;
    document.body.appendChild(el);
    await flush();
    await el.updateComplete;

    expect(fetchMock).not.toHaveBeenCalled();
    expect(joiningService.state.get().phase).toBe("error");
    expect(el.shadowRoot.querySelector(".spinner")).toBe(null);
    expect(el.shadowRoot.querySelector(".error-msg")!.textContent).toContain(
      "not at a secure (https) address"
    );
  });

  describe("a reloaded verify screen reads where its join stands", () => {
    const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
    const emailCode = { id: "ch-1", type: "email_code", description: "Enter the code we sent" };
    const approval = { id: "ch-2", type: "hc_auth_approval", description: "Operator approval" };

    async function reloadVerifying(status: unknown) {
      sessionStorage.setItem(
        "unyt-joining-state",
        JSON.stringify({
          phase: "verifying",
          session: "sess-1",
          joiningServiceUrl: URL,
          claimedEmail: "ada@example.com",
        })
      );
      fetchMock.mockResolvedValueOnce(reply(INFO_BODY)).mockResolvedValue(reply(status));
      const el = await mountJoiningView({ authOnly: true });
      await flush();
      await el.updateComplete;
      return el;
    }

    it("asks for the code a challenge still waits on", async () => {
      const el = await reloadVerifying({ status: "pending", challenges: [emailCode, approval] });

      expect(String(fetchMock.mock.calls[1]![0])).toBe(`${URL}/v1/join/sess-1/status`);
      expect(joiningService.state.get().phase).toBe("verifying");
      expect(el.shadowRoot.querySelector(".challenge-desc")!.textContent).toBe(
        "Enter the code we sent"
      );
      expect(el.shadowRoot.querySelector(".spinner")).toBe(null);
    });

    it("waits on approval, polling, when only approval is left", async () => {
      await reloadVerifying({ status: "pending", challenges: [approval] });

      expect(joiningService.state.get().phase).toBe("waiting_approval");
      expect(joiningService.polling.get()).toBe(true);
    });

    it("carries on when the join was approved meanwhile", async () => {
      invokeMock.mockResolvedValue({ ok: true });

      await reloadVerifying({ session: "sess-1", status: "ready" });

      expect(recordJoinEmailMock).toHaveBeenCalledWith(URL, "", AGENT, "ada@example.com");
      expect(invokeMock).toHaveBeenCalledWith(BACKEND_COMMANDS.COMPLETE_HC_AUTH_AND_RESTART);
      expect(joiningService.state.get().phase).toBe("ready");
    });
  });

  describe("a saved join whose joining service cannot be read shows the error with Retry", () => {
    const INSECURE = "http://join.example";
    const cases = [
      ["waiting_approval", "unreachable", URL, "Load failed"],
      ["waiting_approval", "not https", INSECURE, "not at a secure (https) address"],
      ["verifying", "unreachable", URL, "Load failed"],
      ["verifying", "not https", INSECURE, "not at a secure (https) address"],
    ] as const;

    async function resume(phase: string, url: string) {
      sessionStorage.setItem(
        "unyt-joining-state",
        JSON.stringify({ phase, session: "sess-1", joiningServiceUrl: url })
      );
      const el: any = document.createElement("joining-view");
      el.joiningServiceUrl = url;
      el.agentKey = AGENT;
      el.authOnly = true;
      document.body.appendChild(el);
      await flush();
      await el.updateComplete;
      return el;
    }

    it.each(cases)("a saved %s join whose service is %s", async (phase, _why, url, error) => {
      fetchMock.mockRejectedValue(new TypeError("Load failed"));

      const el = await resume(phase, url);

      expect(joiningService.state.get().phase).toBe("error");
      expect(el.shadowRoot.querySelector(".spinner")).toBe(null);
      expect(el.shadowRoot.querySelector(".error-msg")!.textContent).toContain(error);
      expect(el.shadowRoot.querySelector(".submit-btn")!.textContent.trim()).toBe(getCopy("retry"));
      expect(fetchMock.mock.calls.map(([sent]) => String(sent))).toEqual(
        url === URL ? [`${URL}/v1/info`] : []
      );
    });

    it.each(["waiting_approval", "verifying"])(
      "Retry on a saved %s join picks up the same join rather than joining again",
      async phase => {
        fetchMock.mockRejectedValue(new TypeError("Load failed"));
        const el = await resume(phase, URL);
        fetchMock
          .mockReset()
          .mockResolvedValueOnce({ ok: true, status: 200, json: async () => INFO_BODY })
          .mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ session: "sess-1", status: "ready" }),
          });
        invokeMock.mockResolvedValue({ ok: true });

        el.shadowRoot.querySelector(".submit-btn")!.click();
        await flush();

        expect(fetchMock.mock.calls.map(([sent]) => String(sent))).toEqual([
          `${URL}/v1/info`,
          `${URL}/v1/join/sess-1/status`,
        ]);
        expect(joiningService.state.get().phase).toBe("ready");
      }
    );
  });

  it.each(["waiting_approval", "verifying"])(
    "resuming a saved %s join logs no session id",
    async phase => {
      const session = "sess-must-stay-out-of-the-logs";
      sessionStorage.setItem(
        "unyt-joining-state",
        JSON.stringify({ phase, session, joiningServiceUrl: URL })
      );
      vi.spyOn(console, "log").mockImplementation(() => {});
      fetchMock
        .mockResolvedValueOnce({ ok: true, status: 200, json: async () => INFO_BODY })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ session, status: "ready" }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            roles: { alliance: { membrane_proof: "p", dna_modifiers: { network_seed: "seed-x" } } },
          }),
        });
      invokeMock.mockResolvedValue({ installed_app_id: "net-1", port: 1234, token: [1] });

      await mountJoiningView();
      await flush();

      const logged = (["log", "info", "debug", "warn", "error"] as const).flatMap(
        level => vi.mocked(console[level]).mock.calls
      );
      expect(logged.some(args => JSON.stringify(args).includes("Resuming"))).toBe(true);
      expect(logged.filter(args => JSON.stringify(args).includes(session))).toEqual([]);
    }
  );
});

describe("joining-view, the join's email", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    joiningService.reset();
    fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => INFO_BODY })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ session: "sess-1", status: "ready" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          roles: {
            alliance: { membrane_proof: "proof", dna_modifiers: { network_seed: "seed-x" } },
          },
        }),
      });
    vi.stubGlobal("fetch", fetchMock);
    ensureAgentKeyMock.mockReset().mockResolvedValue(AGENT);
    recordJoinEmailMock.mockReset().mockResolvedValue(undefined);
    saveJoinEmailMock.mockReset().mockResolvedValue(undefined);
    invokeMock.mockReset().mockResolvedValue({ installed_app_id: "net-1", port: 1, token: [1] });
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is recorded for the service and agent its claim went to, then saved for the network installed", async () => {
    const el = await mountJoiningView();
    await flush();
    el._claims = { email: "  Ada@Example.COM " };

    el.shadowRoot.querySelector(".submit-btn")!.click();
    await flush();

    expect(JSON.parse(fetchMock.mock.calls[1]![1].body).claims).toEqual({
      email: "  Ada@Example.COM ",
    });
    expect(recordJoinEmailMock).toHaveBeenCalledWith(URL, "", AGENT, "  Ada@Example.COM ");
    expect(saveJoinEmailMock).toHaveBeenCalledOnce();
    expect(saveJoinEmailMock).toHaveBeenCalledWith("net-1", URL);
  });

  it.each([
    {
      title: "is not recorded for a pending claim the service then rejects",
      verified: { status: "rejected", reason: "Wrong code" },
      phase: "rejected",
      recorded: [],
    },
    {
      title: "is recorded once, when a pending claim turns ready",
      verified: { status: "ready" },
      phase: "ready",
      recorded: [[URL, "", AGENT, "ada@example.com"]],
    },
  ])("$title", async ({ verified, phase, recorded }) => {
    const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
    fetchMock
      .mockReset()
      .mockResolvedValueOnce(reply(INFO_BODY))
      .mockResolvedValueOnce(
        reply({
          session: "sess-1",
          status: "pending",
          challenges: [{ id: "c1", type: "email_code", completed: false, description: "Code" }],
        })
      )
      .mockResolvedValueOnce(reply(verified))
      .mockResolvedValueOnce(
        reply({
          roles: {
            alliance: { membrane_proof: "proof", dna_modifiers: { network_seed: "seed-x" } },
          },
        })
      );
    const el = await mountJoiningView();
    await flush();
    el._claims = { email: "ada@example.com" };
    el.shadowRoot.querySelector(".submit-btn")!.click();
    await flush();
    expect(JSON.parse(sessionStorage.getItem("unyt-joining-state")!).claimedEmail).toBe(
      "ada@example.com"
    );

    el._verifyCode = "123456";
    await el.updateComplete;
    el.shadowRoot.querySelector(".submit-btn")!.click();
    await flush();

    expect(joiningService.state.get().phase).toBe(phase);
    expect(recordJoinEmailMock.mock.calls).toEqual(recorded);
  });

  it("is recorded by an embedded join, which leaves the save to its host", async () => {
    const el: any = document.createElement("joining-view");
    el.joiningServiceUrl = URL;
    el.agentKey = AGENT;
    el.embedded = true;
    document.body.appendChild(el);
    await el.updateComplete;
    await flush();
    const recordedBeforeHandOver: number[] = [];
    el.addEventListener("joining-provision-ready", () =>
      recordedBeforeHandOver.push(recordJoinEmailMock.mock.calls.length)
    );
    el._claims = { email: "Ada@Example.com" };

    el.shadowRoot.querySelector(".submit-btn")!.click();
    await flush();

    expect(recordedBeforeHandOver).toEqual([1]);
    expect(recordJoinEmailMock).toHaveBeenCalledWith(URL, "", AGENT, "Ada@Example.com");
    expect(saveJoinEmailMock).not.toHaveBeenCalled();
  });
});
