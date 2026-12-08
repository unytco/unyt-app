import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * <joining-view> against a fake joining service that answers the `didit_with_email` contract.
 * The real joiningService and networkManager run; fetch, the Tauri IPC, the session manager,
 * recordJoinEmail and saveJoinEmail are faked.
 */

const { invokeMock, recordJoinEmailMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  recordJoinEmailMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, isTauri: () => false }));

vi.mock("../../../services/client/session-manager", () => ({
  sessionManager: { currentAppId: { get: vi.fn(() => "") } },
}));

vi.mock("../../../services/voucher-service", async importActual => ({
  ...(await importActual<typeof import("../../../services/voucher-service")>()),
  recordJoinEmail: recordJoinEmailMock,
  saveJoinEmail: vi.fn(),
}));

import "../joining-view";
import { joiningService } from "../../../services/client/joining-service";
import { networkManager } from "../../../services/client/network-manager";
import { BACKEND_COMMANDS } from "../../../types/runtime";
import { getCopy } from "../../../copy/copy";
import { logLine } from "../../../utils/console-to-log";
import { stubCanvasContext } from "../../../__test-utils__/app-shell";

stubCanvasContext();

const URL_BASE = "https://join.example";
const AGENT = "uhCAk3fQWv1u8Jr5pT2yZbN0cL4mXhE7gD9sKoRaVtYiPq9xQ2ab";
const EMAIL = "joel@example.com";
const INFO = {
  happ: { id: "unyt", name: "Unyt Testnet" },
  auth_methods: [{ any_of: ["agent_allow_list", "delegated_verification", "didit_with_email"] }],
};
const PROVISION = {
  roles: { alliance: { membrane_proof: "cHJvb2Y=", dna_modifiers: { network_seed: "seed" } } },
};

type Reply =
  | { status: number; body?: unknown; headers?: Record<string, string> }
  | "offline"
  | "hang";
type Handler = (body: any) => Reply | Promise<Reply>;

let routes: Record<string, Handler>;
let calls: string[];
let fetchMock: ReturnType<typeof vi.fn>;

function didit(state: string, extra: Record<string, unknown> = {}) {
  return {
    id: "ch-didit",
    type: "didit_with_email",
    metadata: { state, resend_available_at: new Date(Date.now() - 1000).toISOString() },
    ...extra,
  };
}

const pending = (challenge: unknown, poll = 5000): Reply => ({
  status: 200,
  body: { session: "s1", status: "pending", challenges: [challenge], poll_interval_ms: poll },
});
const error = (status: number, code: string, message = code): Reply => ({
  status,
  body: { error: { code, message } },
});
const notJoined = error(403, "agent_not_joined");
const REFUSAL = "The joining service refused this agent.";
const rateLimited: Reply = {
  status: 429,
  body: { error: { code: "rate_limited", message: "Too many requests" } },
  headers: { "Retry-After": "120" },
};

function routeKey(url: string, init?: RequestInit): string {
  const path = new URL(url).pathname.replace(/^\/v1\/join\/(?!resume$)[^/]+\//, "/v1/join/:s/");
  return `${init?.method ?? "GET"} ${path}`;
}

function sequence(...replies: Reply[]): Handler {
  let i = 0;
  return () => replies[Math.min(i++, replies.length - 1)]!;
}

function bodiesOf(key: string): any[] {
  return fetchMock.mock.calls
    .filter(([url, init]) => routeKey(String(url), init as RequestInit) === key)
    .map(([, init]) => JSON.parse(((init as RequestInit).body as string) ?? "null"));
}

async function flush(el?: { updateComplete: Promise<unknown> }, turns = 8): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
    else await new Promise(r => setTimeout(r, 0));
  }
  await el?.updateComplete;
}

async function mount(props: Record<string, unknown> = {}): Promise<any> {
  const el: any = document.createElement("joining-view");
  Object.assign(el, { embedded: true, joiningServiceUrl: URL_BASE, agentKey: AGENT, ...props });
  document.body.appendChild(el);
  await flush(el);
  return el;
}

async function submitJoin(el: any, email: string): Promise<void> {
  const input = el.shadowRoot.querySelector("input[type=email]") as HTMLInputElement;
  input.value = email;
  input.dispatchEvent(new Event("input"));
  await el.updateComplete;
  (el.shadowRoot.querySelector(".submit-btn") as HTMLButtonElement).click();
  await flush(el);
}

const resumeFromRecord = (props: Record<string, unknown> = {}) =>
  mount({ resume: true, prefillEmail: EMAIL, ...props });

const q = (el: any, testid: string): HTMLElement | null =>
  el.shadowRoot.querySelector(`[data-testid="${testid}"]`);
const text = (el: any): string => el.shadowRoot.textContent.replace(/\s+/g, " ");
const identicon = (el: any): any =>
  q(el, "unyt-didit-identicon")!.querySelector("identicon-component");

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  joiningService.reset();
  networkManager.setSetupData(AGENT);
  calls = [];
  routes = {
    "GET /v1/info": () => ({ status: 200, body: INFO }),
    "POST /v1/reconnect": () => notJoined,
    "GET /v1/join/:s/provision": () => ({ status: 200, body: PROVISION }),
  };
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const key = routeKey(url, init);
    calls.push(key);
    const handler = routes[key];
    if (!handler) throw new Error(`the fake joining-service has no route for ${key}`);
    const reply = await handler(init?.body ? JSON.parse(init.body as string) : undefined);
    if (reply === "offline") throw new TypeError("Load failed");
    if (reply === "hang") {
      return new Promise((_, reject) =>
        init?.signal?.addEventListener("abort", () => reject(new DOMException("", "AbortError")))
      );
    }
    return {
      ok: reply.status < 400,
      status: reply.status,
      statusText: "",
      headers: new Headers(reply.headers),
      json: async () => reply.body,
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  recordJoinEmailMock.mockReset();
  invokeMock.mockReset().mockImplementation(async (cmd: string) => {
    if (cmd === BACKEND_COMMANDS.GENERATE_AGENT_KEY) return { agent_key: AGENT };
    if (cmd === BACKEND_COMMANDS.SIGN_RECONNECT_TIMESTAMP) {
      return { agent_key: AGENT, signature: "c2lnbmF0dXJl" };
    }
    if (cmd === BACKEND_COMMANDS.COMPLETE_HC_AUTH_AND_RESTART) {
      return { status: "authorized", raw_ed25519_b64url: "cmF3LWtleQ" };
    }
    throw new Error(`unexpected invoke ${cmd}`);
  });
  for (const level of ["log", "info", "debug", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});

afterEach(() => {
  document.body.innerHTML = "";
  joiningService.reset();
  networkManager.setSetupData("");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("joining with didit_with_email", () => {
  it.each([
    ["on the dashboard", AGENT, {}, [BACKEND_COMMANDS.SIGN_RECONNECT_TIMESTAMP]],
    [
      "on the dashboard before the device has a key",
      "",
      { agentKey: "" },
      [BACKEND_COMMANDS.GENERATE_AGENT_KEY, BACKEND_COMMANDS.SIGN_RECONNECT_TIMESTAMP],
    ],
    [
      "on the boot screen, which has the key only from the hc-auth status",
      "",
      { embedded: false, authOnly: true },
      [BACKEND_COMMANDS.GENERATE_AGENT_KEY, BACKEND_COMMANDS.SIGN_RECONNECT_TIMESTAMP],
    ],
  ])(
    "the form %s asks for the email above its field, and the join it sends is signed",
    async (_, knownKey, props, commands) => {
      networkManager.setSetupData(knownKey);
      routes["POST /v1/join"] = () =>
        ({ ...(pending(didit("link_sent")) as object), status: 201 }) as Reply;
      routes["GET /v1/join/:s/status"] = () => pending(didit("link_sent"));
      const el = await mount(props);

      const note = el.shadowRoot.querySelector(".method-note") as HTMLElement;
      const input = el.shadowRoot.querySelector("input[type=email]") as HTMLInputElement;
      expect(note.textContent!.trim()).toBe(getCopy("didit-before-join", "en-US"));
      expect(note.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(input.getAttribute("aria-label")).toBe(getCopy("email-address", "en-US"));
      expect(el.shadowRoot.querySelector("label")).toBeNull();
      expect(el.shadowRoot.querySelector(".submit-btn")!.textContent!.trim()).toBe(
        getCopy("continue", "en-US")
      );
      await submitJoin(el, EMAIL);

      const [join] = bodiesOf("POST /v1/join");
      expect(join).toMatchObject({
        agent_key: AGENT,
        claims: { email: EMAIL },
        signature: "c2lnbmF0dXJl",
      });
      expect(invokeMock).toHaveBeenCalledWith(BACKEND_COMMANDS.SIGN_RECONNECT_TIMESTAMP, {
        timestamp: join.timestamp,
        purpose: { kind: "join", email: EMAIL },
      });
      expect(invokeMock.mock.calls.map(([cmd]) => cmd)).toEqual(commands);
      expect(q(el, "unyt-didit-wait")).not.toBeNull();
    }
  );

  it("refuses a join whose key is not the one the app resolves, before signing it", async () => {
    networkManager.setSetupData("");
    invokeMock.mockResolvedValueOnce({
      agent_key: "uhCAkSomeOtherAgentKeyThatTheAppResolvesNow0000",
    });
    const el = await mount({ embedded: false, authOnly: true });

    await submitJoin(el, EMAIL);

    expect(text(el)).toContain(getCopy("join-key-changed", "en-US"));
    expect(bodiesOf("POST /v1/join")).toEqual([]);
    expect(invokeMock).not.toHaveBeenCalledWith(
      BACKEND_COMMANDS.SIGN_RECONNECT_TIMESTAMP,
      expect.anything()
    );
  });

  it.each([
    ["link_sent", "didit-state-link-sent"],
    ["in_progress", "didit-state-in-progress"],
    ["in_review", "didit-state-in-review"],
    ["declined", "didit-state-declined"],
    ["expired", "didit-state-expired"],
    ["approved", "didit-state-approved"],
  ])(
    "the waiting view for %s names the address and shows the key's identicon, with no key text, code box, link or QR code",
    async (state, copyKey) => {
      routes["POST /v1/join/resume"] = () =>
        pending(didit(state, { completed: state === "approved" }));
      routes["GET /v1/join/:s/status"] = () =>
        pending(didit(state, { completed: state === "approved" }));
      const el = await resumeFromRecord();

      expect(q(el, "unyt-didit-state")!.textContent).toContain(getCopy(copyKey, "en-US"));
      expect(text(el)).toContain("jo***@example.com");
      expect(identicon(el).pubkey).toBe(AGENT);
      expect(text(el)).not.toContain(AGENT);
      expect(el.shadowRoot.querySelector("input, a, img, canvas, svg")).toBeNull();
      expect(q(el, "unyt-didit-resend") !== null).toBe(state !== "approved");
      expect(q(el, "unyt-didit-change-email")).toBeNull();
    }
  );

  it("a click on the identicon copies the full agent key", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    routes["POST /v1/join/resume"] = () => pending(didit("link_sent"));
    routes["GET /v1/join/:s/status"] = () => pending(didit("link_sent"));
    const el = await resumeFromRecord();
    const tooltip = () => el.shadowRoot.querySelector(".key-identicon sl-tooltip")!;
    expect(tooltip().getAttribute("content")).toBe(getCopy("click-to-copy", "en-US"));

    q(el, "unyt-didit-identicon")!.click();
    await flush(el);

    expect(writeText).toHaveBeenCalledWith(AGENT);
    expect(tooltip().getAttribute("content")).toBe(getCopy("copied", "en-US"));
    expect(identicon(el).copied).toBe(true);
  });

  it("Send the email again counts down to resend_available_at, then resends the link", async () => {
    vi.useFakeTimers({ now: new Date("2026-10-21T14:02:00Z") });
    const challenge = didit("link_sent");
    challenge.metadata.resend_available_at = "2026-10-21T14:02:45Z";
    routes["POST /v1/join/resume"] = () => pending(challenge);
    routes["GET /v1/join/:s/status"] = () => pending(challenge);
    routes["POST /v1/join/:s/resend"] = () => ({
      status: 200,
      body: { status: "pending", challenges: [didit("link_sent")], poll_interval_ms: 5000 },
    });
    const el = await resumeFromRecord();
    const resend = () => q(el, "unyt-didit-resend") as HTMLButtonElement;

    expect(resend().disabled).toBe(true);
    expect(resend().textContent!.trim()).toBe("Send the email again in 0:45");
    await vi.advanceTimersByTimeAsync(45_000);
    await el.updateComplete;
    expect(resend().disabled).toBe(false);

    resend().click();
    await flush(el);
    expect(bodiesOf("POST /v1/join/:s/resend")).toEqual([{ challenge_id: "ch-didit" }]);
    expect(text(el)).toContain(getCopy("email-sent-again", "en-US"));
  });

  it("on the boot screen, Cancel goes back to the filled form, focused, and its join is a new signed one", async () => {
    routes["POST /v1/join/resume"] = () => pending(didit("in_progress"));
    routes["GET /v1/join/:s/status"] = () => pending(didit("in_progress"));
    routes["POST /v1/join"] = () => ({
      status: 201,
      body: { session: "s9", status: "pending", challenges: [didit("link_sent")] },
    });
    const el = await resumeFromRecord({ embedded: false });

    (q(el, "unyt-didit-change-email") as HTMLButtonElement).click();
    await flush(el);
    const input = el.shadowRoot.querySelector("input[type=email]") as HTMLInputElement;
    expect(input.value).toBe(EMAIL);
    expect(el.shadowRoot.activeElement).toBe(input);

    await submitJoin(el, "other@example.com");

    const [join] = bodiesOf("POST /v1/join");
    expect(join).toMatchObject({
      claims: { email: "other@example.com" },
      signature: "c2lnbmF0dXJl",
    });
    expect(invokeMock).toHaveBeenCalledWith(BACKEND_COMMANDS.SIGN_RECONNECT_TIMESTAMP, {
      timestamp: join.timestamp,
      purpose: { kind: "join", email: "other@example.com" },
    });
    expect(text(el)).toContain("ot***@example.com");
  });

  it("a challenge type this build does not know says the app needs updating, with no code box", async () => {
    routes["POST /v1/join/resume"] = () =>
      pending({ id: "ch-x", type: "x-palm-scan", description: "Scan your palm" });
    routes["GET /v1/join/:s/status"] = () =>
      pending({ id: "ch-x", type: "x-palm-scan", description: "" });
    const el = await resumeFromRecord();

    expect(text(el)).toContain(getCopy("challenge-needs-newer-app", "en-US"));
    expect(el.shadowRoot.querySelector("input")).toBeNull();
  });
});

describe("a start with a pending-join record", () => {
  it.each<[string, () => void]>([
    [
      "reconnect finds it ready",
      () => {
        routes["POST /v1/reconnect"] = () => ({ status: 200, body: { session: "s-ready" } });
      },
    ],
    [
      "resume finds it already joined",
      () => {
        routes["POST /v1/reconnect"] = sequence(notJoined, {
          status: 200,
          body: { session: "s-ready" },
        });
        routes["POST /v1/join/resume"] = () => error(409, "agent_already_joined");
      },
    ],
    [
      "its verification is approved",
      () => {
        routes["POST /v1/join/resume"] = () => pending(didit("in_review"));
        routes["GET /v1/join/:s/status"] = () => ({ status: 200, body: { status: "ready" } });
      },
    ],
  ])("installs a join that is ready when %s, with no input and no new join", async (_n, setUp) => {
    setUp();
    const ready: CustomEvent[] = [];
    document.addEventListener("joining-provision-ready", e => ready.push(e as CustomEvent));

    await resumeFromRecord();

    expect(ready).toHaveLength(1);
    expect(ready[0]!.detail).toMatchObject({ provision: PROVISION });
    expect(recordJoinEmailMock.mock.calls).toEqual([[URL_BASE, "", AGENT, EMAIL]]);
    expect(calls).not.toContain("POST /v1/join");
  });

  it.each<[string, boolean]>([
    ["clears the record once the restart succeeds", true],
    ["keeps the record when the restart fails", false],
  ])(
    "on the boot screen, restarts hc-auth for a join found ready, with no input, and %s",
    async (_n, restarts) => {
      localStorage.setItem(
        "unyt-pending-join",
        JSON.stringify({ agentKey: AGENT, joiningServiceUrl: URL_BASE, email: EMAIL })
      );
      routes["POST /v1/reconnect"] = () => ({ status: 200, body: { session: "s-ready" } });
      const backend = invokeMock.getMockImplementation()!;
      invokeMock.mockImplementation(async (cmd: string, args?: unknown) => {
        if (cmd === BACKEND_COMMANDS.COMPLETE_HC_AUTH_AND_RESTART && !restarts) {
          throw new Error("restart failed");
        }
        return backend(cmd, args);
      });

      await resumeFromRecord({ embedded: false, authOnly: true });

      expect(invokeMock).toHaveBeenCalledWith(BACKEND_COMMANDS.COMPLETE_HC_AUTH_AND_RESTART);
      expect(localStorage.getItem("unyt-pending-join") === null).toBe(restarts);
      expect(calls).not.toContain("POST /v1/join");
      expect(
        vi.mocked(console.info).mock.calls.filter(([line]) => String(line).includes("hc-auth"))
      ).toEqual(
        restarts ? [["[joining-view] Auth-only: hc-auth restart status:", "authorized"]] : []
      );
    }
  );

  it.each<[string, string, string, Reply]>([
    ["filled from the record", EMAIL, "jo***@example.com", { status: 200, body: INFO }],
    ["empty for a record with no email", "", getCopy("resuming-join", "en-US"), "offline"],
  ])(
    "Cancel leaves a resume that is still asking for the form, %s, and its late info answer stays off screen",
    async (_n, email, resuming, late) => {
      vi.useFakeTimers();
      let answerInfo: (reply: Reply) => void = () => {};
      routes["GET /v1/info"] = () => new Promise<Reply>(r => (answerInfo = r));
      const el = await resumeFromRecord({ embedded: false, prefillEmail: email });
      expect(q(el, "unyt-join-resuming")!.textContent).toContain(resuming);

      routes["GET /v1/info"] = () => ({ status: 200, body: INFO });
      (q(el, "unyt-join-change-email") as HTMLButtonElement).click();
      await flush(el);
      const asked = calls.length;
      answerInfo(late);
      await vi.advanceTimersByTimeAsync(60_000);
      await flush(el);

      expect((el.shadowRoot.querySelector("input[type=email]") as HTMLInputElement).value).toBe(
        email
      );
      expect(calls).toHaveLength(asked);
    }
  );

  it.each<[string, unknown, string]>([
    ["the verification", didit("in_progress"), "didit-state-in-progress"],
    [
      "an approval by the service",
      { id: "ch-dv", type: "delegated_verification", description: "", completed: false },
      "awaiting-approval",
    ],
  ])(
    "puts a join waiting on %s back on screen and polls it, sending no new email",
    async (_n, challenge, copyKey) => {
      routes["POST /v1/join/resume"] = () => pending(challenge);
      routes["GET /v1/join/:s/status"] = () => pending(challenge);
      const el = await resumeFromRecord();

      expect(text(el)).toContain(getCopy(copyKey, "en-US"));
      expect(calls).not.toContain("POST /v1/join");
      expect(calls).toContain("GET /v1/join/:s/status");
      const [resume] = bodiesOf("POST /v1/join/resume");
      expect(resume).toMatchObject({ agent_key: AGENT, signature: "c2lnbmF0dXJl" });
      expect(invokeMock).toHaveBeenCalledWith(BACKEND_COMMANDS.SIGN_RECONNECT_TIMESTAMP, {
        timestamp: resume.timestamp,
        purpose: { kind: "resume" },
      });
    }
  );

  it.each<[string, () => void]>([
    [
      "the service has no join for the key",
      () => {
        routes["POST /v1/join/resume"] = () => error(404, "join_not_found");
      },
    ],
    [
      "the service has neither reconnect nor resume",
      () => {
        routes["POST /v1/reconnect"] = () => ({ status: 404 });
        routes["POST /v1/join/resume"] = () => ({ status: 404 });
      },
    ],
  ])("falls back to the form, filled from the record, when %s", async (_n, setUp) => {
    setUp();
    const el = await resumeFromRecord();

    expect((el.shadowRoot.querySelector("input[type=email]") as HTMLInputElement).value).toBe(
      EMAIL
    );
    expect(calls).not.toContain("POST /v1/join");
  });

  const NO_ATTEMPTS = "No verification attempts left.";
  it.each<[string, () => void]>([
    [
      "on start",
      () => {
        routes["POST /v1/join/resume"] = () => ({
          status: 200,
          body: { session: "s1", status: "rejected", reason: NO_ATTEMPTS },
        });
      },
    ],
    [
      "in the wait",
      () => {
        routes["POST /v1/join/resume"] = () => pending(didit("in_progress"));
        routes["GET /v1/join/:s/status"] = () => error(403, "join_rejected", NO_ATTEMPTS);
      },
    ],
  ])(
    "shows the reason of a join rejected %s, and Try again goes to the form",
    async (_n, setUp) => {
      vi.useFakeTimers();
      setUp();
      const el = await resumeFromRecord();
      const asked = calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      await flush(el);

      expect(calls).toHaveLength(asked);
      expect(text(el)).toContain(NO_ATTEMPTS);
      const tryAgain = q(el, "unyt-join-start-again") as HTMLButtonElement;
      expect(tryAgain.textContent!.trim()).toBe(getCopy("try-again", "en-US"));
      tryAgain.click();
      await flush(el);
      expect(el.shadowRoot.querySelector("input[type=email]")).not.toBeNull();
    }
  );

  it("asks an unreachable service again with backoff, saying so, until it answers", async () => {
    vi.useFakeTimers();
    routes["POST /v1/reconnect"] = sequence("offline", "offline", notJoined);
    routes["POST /v1/join/resume"] = sequence(
      error(503, "service_unavailable"),
      pending(didit("link_sent"))
    );
    routes["GET /v1/join/:s/status"] = () => pending(didit("link_sent"));
    const el = await resumeFromRecord();

    expect(q(el, "unyt-join-resuming")!.textContent).toContain(
      getCopy("joining-service-retrying", "en-US")
    );
    await vi.advanceTimersByTimeAsync(8_000);
    await flush(el);

    expect(q(el, "unyt-didit-wait")).not.toBeNull();
  });

  const keyChanged = getCopy("join-key-changed", "en-US");
  it.each<[string, () => void, Record<string, unknown>, string]>([
    [
      "agent_revoked on start",
      () => {
        routes["POST /v1/join/resume"] = () => error(403, "agent_revoked", REFUSAL);
      },
      {},
      REFUSAL,
    ],
    [
      "timestamp_out_of_range on start",
      () => {
        routes["POST /v1/reconnect"] = () =>
          error(400, "timestamp_out_of_range", "Timestamp out of range");
      },
      {},
      getCopy("device-clock-off", "en-US"),
    ],
    [
      "invalid_agent_key on start",
      () => {
        routes["POST /v1/join/resume"] = () => error(400, "invalid_agent_key", REFUSAL);
      },
      {},
      REFUSAL,
    ],
    [
      "invalid_signature in the wait",
      () => {
        routes["POST /v1/join/resume"] = () => pending(didit("in_progress"));
        routes["GET /v1/join/:s/status"] = () => error(401, "invalid_signature", REFUSAL);
      },
      {},
      REFUSAL,
    ],
    [
      "a changed agent key",
      () => {
        const other = "uhCAk_some_other_key";
        networkManager.setSetupData(other);
        invokeMock.mockResolvedValue({ agent_key: other, signature: "c2lnbmF0dXJl" });
        routes["POST /v1/join/resume"] = () => pending(didit("in_progress"));
      },
      {},
      keyChanged,
    ],
    [
      "a view with no agent key",
      () => {
        routes["POST /v1/join/resume"] = () => pending(didit("in_progress"));
      },
      { agentKey: "" },
      keyChanged,
    ],
    [
      "a refusal with no dialog around the view",
      () => {
        routes["POST /v1/join/resume"] = () => error(400, "unknown_network", REFUSAL);
      },
      { embedded: false },
      REFUSAL,
    ],
  ])("stops on %s, with its message and no Retry", async (_n, setUp, props, message) => {
    vi.useFakeTimers();
    setUp();
    const el = await resumeFromRecord(props);
    const asked = calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    await flush(el);

    expect(calls).toHaveLength(asked);
    expect(text(el)).toContain(message);
    expect(text(el)).not.toContain(getCopy("retry", "en-US"));
    const buttons = [...el.shadowRoot.querySelectorAll("button")].map(b => b.dataset.testid);
    expect(buttons).toEqual(el.embedded ? [] : ["unyt-join-start-again"]);
  });

  it("keeps saying the join is approved while the host installs it", async () => {
    routes["POST /v1/reconnect"] = () => ({ status: 200, body: { session: "s-ready" } });
    document.addEventListener("joining-provision-ready", () => joiningService.reset());
    const el = await resumeFromRecord();
    await flush(el);

    expect(text(el)).toContain(getCopy("approved-starting", "en-US"));
    expect(text(el)).not.toContain(getCopy("connecting-to-joining-service", "en-US"));
  });
});

describe("waiting on the verification", () => {
  it("polls at the service's interval, for as long as the join stays pending, then installs", async () => {
    vi.useFakeTimers();
    let polls = 0;
    routes["POST /v1/join/resume"] = () => pending(didit("in_review"), 60_000);
    routes["GET /v1/join/:s/status"] = () =>
      ++polls < 30
        ? pending(didit("in_review"), 60_000)
        : { status: 200, body: { status: "ready" } };
    const ready: CustomEvent[] = [];
    document.addEventListener("joining-provision-ready", e => ready.push(e as CustomEvent));
    await resumeFromRecord();

    await vi.advanceTimersByTimeAsync(59_000);
    expect(polls).toBe(1);
    await vi.advanceTimersByTimeAsync(29 * 60_000);
    await flush();

    expect(polls).toBe(30);
    expect(ready).toHaveLength(1);
  });

  it.each<[string, Reply, number[]]>([
    ["a 500", error(500, "internal_error"), [0, 1, 3, 8, 18, 48, 78, 108]],
    ["a timeout", "hang", [0, 30 + 1, 61 + 2, 93 + 5]],
  ])(
    "a poll failing with %s keeps the waiting view usable and backs off 1, 2, 5, 10, then 30 seconds",
    async (_n, failure, pollTimes) => {
      vi.useFakeTimers();
      routes["POST /v1/join/resume"] = () => pending(didit("in_progress"));
      routes["GET /v1/join/:s/status"] = () => failure;
      const el = await resumeFromRecord({ embedded: false });

      await vi.advanceTimersByTimeAsync(120_000);
      await flush(el);

      expect(calls.filter(c => c === "GET /v1/join/:s/status")).toHaveLength(pollTimes.length);
      expect(text(el)).toContain(getCopy("joining-service-retrying", "en-US"));
      expect(identicon(el).pubkey).toBe(AGENT);
      for (const button of ["unyt-didit-resend", "unyt-didit-change-email"]) {
        expect((q(el, button) as HTMLButtonElement).disabled).toBe(false);
      }
    }
  );

  it.each<[string, string, Reply]>([
    ["the wait", "GET /v1/join/:s/status", pending(didit("in_progress"), 600_000)],
    ["the resume", "POST /v1/join/resume", pending(didit("in_progress"), 600_000)],
    ["the reconnect", "POST /v1/reconnect", notJoined],
  ])(
    "after a 429 in %s, asks again only once its Retry-After passes",
    async (_n, route, answer) => {
      vi.useFakeTimers();
      routes["POST /v1/join/resume"] = () => pending(didit("in_progress"));
      routes["GET /v1/join/:s/status"] = () => new Promise<Reply>(() => {});
      routes[route] = sequence(rateLimited, answer);
      const el = await resumeFromRecord();
      const asked = () => calls.filter(c => c === route).length;

      await vi.advanceTimersByTimeAsync(119_000);
      expect(asked()).toBe(1);
      await vi.advanceTimersByTimeAsync(1_000);
      await flush(el);
      expect(asked()).toBe(2);
      expect(q(el, "unyt-didit-wait")).not.toBeNull();
      expect(text(el)).not.toContain(getCopy("joining-service-retrying", "en-US"));
    }
  );

  it.each<[string, number]>([
    ["0", 1_000],
    ["-5", 1_000],
    ["soon", 1_000],
    ["Wed, 21 Oct 2015 07:28:00 GMT", 1_000],
    ["1e20", 3_600_000],
  ])("after a Retry-After of %s, asks again in %d ms", async (retryAfter, waitMs) => {
    vi.useFakeTimers();
    routes["POST /v1/join/resume"] = () => pending(didit("in_progress"));
    routes["GET /v1/join/:s/status"] = sequence(
      { ...rateLimited, headers: { "Retry-After": retryAfter } },
      pending(didit("in_progress"), 600_000)
    );
    await resumeFromRecord();
    const polls = () => calls.filter(c => c === "GET /v1/join/:s/status").length;

    await vi.advanceTimersByTimeAsync(waitMs - 100);
    expect(polls()).toBe(1);
    await vi.advanceTimersByTimeAsync(100);
    await flush();
    expect(polls()).toBe(2);
  });

  const expiringIn10s = () =>
    didit("in_progress", { expires_at: new Date(Date.now() + 10_000).toISOString() });
  it.each<[string, () => void]>([
    [
      "resume finds no join",
      () => {
        routes["POST /v1/join/resume"] = sequence(
          pending(didit("in_progress")),
          error(404, "join_not_found")
        );
        routes["GET /v1/join/:s/status"] = () => error(401, "invalid_session");
      },
    ],
    [
      "the challenge's expires_at passes while the poll fails",
      () => {
        const challenge = expiringIn10s();
        routes["POST /v1/join/resume"] = () => pending(challenge);
        routes["GET /v1/join/:s/status"] = sequence(
          pending(challenge),
          error(500, "internal_error")
        );
      },
    ],
    [
      "the challenge's expires_at passes while the resume fails too",
      () => {
        routes["POST /v1/join/resume"] = sequence(
          pending(expiringIn10s()),
          error(500, "internal_error")
        );
        routes["GET /v1/join/:s/status"] = () => error(500, "internal_error");
      },
    ],
  ])("ends when %s, on the form filled with the email", async (_n, setUp) => {
    vi.useFakeTimers();
    setUp();
    const el = await resumeFromRecord();
    await vi.advanceTimersByTimeAsync(60_000);
    await flush(el);
    const asked = calls.length;
    await vi.advanceTimersByTimeAsync(60_000);

    expect(text(el)).toContain(getCopy("join-ended", "en-US"));
    expect((el.shadowRoot.querySelector("input[type=email]") as HTMLInputElement).value).toBe(
      EMAIL
    );
    expect(calls).toHaveLength(asked);
  });

  it.each<[string, string, Reply]>([
    ["resume", "POST /v1/join/resume", pending(didit("in_progress"))],
    ["reconnect", "POST /v1/reconnect", { status: 200, body: { session: "s-ready" } }],
  ])(
    "Cancel stops the retries, and a late %s answer for the old join stays off screen",
    async (_n, route, late) => {
      vi.useFakeTimers();
      let answerLate: (reply: Reply) => void = () => {};
      routes["POST /v1/join/resume"] = () => pending(didit("in_progress"));
      routes["GET /v1/join/:s/status"] = () => error(500, "internal_error");
      const el = await resumeFromRecord({ embedded: false });
      routes[route] = () => new Promise<Reply>(r => (answerLate = r));
      await vi.advanceTimersByTimeAsync(1_000);
      await flush(el);

      (q(el, "unyt-didit-change-email") as HTMLButtonElement).click();
      await flush(el);
      answerLate(late);
      await flush(el);
      const asked = calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      await flush(el);

      expect(q(el, "unyt-didit-wait")).toBeNull();
      expect((el.shadowRoot.querySelector("input[type=email]") as HTMLInputElement).value).toBe(
        EMAIL
      );
      expect(calls).toHaveLength(asked);
    }
  );
});

describe("the log after a join", () => {
  it("holds no network seed, session token, email or membrane proof", async () => {
    const seed = "SEED-7d1c";
    const proof = "UFJPT0YtN2QxYw==";
    const session = "SESSION-7d1c";
    const token = [7, 13, 21];
    routes["POST /v1/join/resume"] = () => ({
      status: 200,
      body: { session, status: "pending", challenges: [didit("in_review")] },
    });
    routes["GET /v1/join/:s/status"] = () => ({ status: 200, body: { status: "ready" } });
    routes["GET /v1/join/:s/provision"] = () => ({
      status: 200,
      body: {
        roles: { alliance: { membrane_proof: proof, dna_modifiers: { network_seed: seed } } },
      },
    });
    const backend = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation(async (cmd: string, args?: unknown) =>
      cmd === BACKEND_COMMANDS.INSTALL_NETWORK_APP
        ? { installed_app_id: "unyt-net", port: 0, token }
        : backend(cmd, args)
    );

    await resumeFromRecord({ embedded: false });

    const lines = (["error", "warn", "info", "log", "debug"] as const).flatMap(level =>
      vi.mocked(console[level]).mock.calls.map(args => logLine(args))
    );
    expect(lines.some(line => line.includes("install_network_app succeeded"))).toBe(true);
    for (const secret of [seed, proof, session, JSON.stringify(token), EMAIL]) {
      expect(lines.filter(line => line.includes(secret))).toEqual([]);
    }
  });
});
