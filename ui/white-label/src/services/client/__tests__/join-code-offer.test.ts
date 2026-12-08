import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { decodeHashFromBase64 } from "@holochain/client";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { JoinCodeOffer, joinCodeFromInfo } from "../join-code-offer";
import { joiningService } from "../joining-service";
import { decodeNetworkJoiningInfo } from "../../../utils/network-joining-info";

const URL = "https://joining.unyt.dev";
const DNA_HASH = "uhC0kq7zsiIKH-FlGJzEZYnlWaqMoXW5Tj1mCeTWviBzIUK9ce0lo";
const SEED = "s7_j_k2tlB_mgF4wSLJhG";
const SIGNER = "uhCAk_Jbtn_3RR-VCLPtJdhcQvVrpM7Vw5vHGog8_CwW5tO0_Cf37";
const PROGENITOR = "uhCAkrsHAwstHDCrmSdaXL9DKitzfjeylAzdmzr0gTPRQy_9-le34";

/** `knownGoodJoinCode` in fleet-command's projects/fleet/joincode_test.go. */
const KNOWN_GOOD_JOIN_CODE =
  "ha9vcmlnaW5hbERuYUhhc2jEJ4QtJKu87IiCh/hZRicxGWJ5VmqjKF1uU49Zgnk1r4gcyFCvXHtJaKRuYW1lrGhvbG8gaG9zdGluZ6tuZXR3b3JrU2VlZLVzN19qX2sydGxCX21nRjR3U0xKaEeqcHJvcGVydGllc4K1am9pbmluZ19zZXJ2ZXJfc2lnbmVy2TV1aENBa19KYnRuXzNSUi1WQ0xQdEpkaGNRdlZycE03Vnc1dkhHb2c4X0N3VzV0TzBfQ2YzN7Fwcm9nZW5pdG9yX3B1Ymtledk1dWhDQWtyc0hBd3N0SERDcm1TZGFYTDlES2l0emZqZXlsQXpkbXpyMGdUUFJReV85LWxlMzSxam9pbmluZ1NlcnZpY2VVcmy4aHR0cHM6Ly9qb2luaW5nLnVueXQuZGV2";

/** The `/v1/info` body behind the known-good code. */
function info(): any {
  return {
    happ: { id: "unyt", name: "Unyt" },
    network_name: "holo hosting",
    auth_methods: ["email_code"],
    roles: {
      alliance: {
        dna_hash: DNA_HASH,
        dna_modifiers: {
          network_seed: SEED,
          properties: { joining_server_signer: SIGNER, progenitor_pubkey: PROGENITOR },
        },
      },
    },
  };
}

function reply(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "Content-Type": "application/json" } });
}

let fetchMock: ReturnType<typeof vi.fn>;
let logged: unknown[][];

beforeEach(() => {
  invokeMock.mockReset().mockResolvedValue(URL);
  fetchMock = vi.fn(async () => reply(JSON.stringify(info())));
  vi.stubGlobal("fetch", fetchMock);
  logged = [];
  for (const level of ["error", "warn", "info", "log", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args));
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  joiningService.reset();
  localStorage.clear();
});

describe("the join code built from /v1/info", () => {
  it("names the service's static network through alliance alone, with the URL the app runs with", () => {
    const body = info();
    body.roles.alliance.dna_modifiers.properties.notary_agents = ["uhCAk_notary"];
    body.roles.alliance.dna_modifiers.properties.unrelated = "dropped";
    body.roles.other = { dna_hash: "uhC0k_other", dna_modifiers: { network_seed: "other" } };

    expect(decodeNetworkJoiningInfo(joinCodeFromInfo(body, URL))).toStrictEqual({
      originalDnaHash: decodeHashFromBase64(DNA_HASH),
      name: "holo hosting",
      networkSeed: SEED,
      properties: {
        progenitor_pubkey: PROGENITOR,
        joining_server_signer: SIGNER,
        notary_agents: ["uhCAk_notary"],
      },
      joiningServiceUrl: URL,
    });
  });

  it("decodes to the same values as fleet-command's known-good code", () => {
    expect(decodeNetworkJoiningInfo(joinCodeFromInfo(info(), URL))).toEqual(
      decodeNetworkJoiningInfo(KNOWN_GOOD_JOIN_CODE)
    );
  });

  it("gives a role with no properties an empty properties map", () => {
    const body = info();
    delete body.roles.alliance.dna_modifiers.properties;

    expect(decodeNetworkJoiningInfo(joinCodeFromInfo(body, URL)).properties).toEqual({});
  });
});

describe("no offer", () => {
  const without = (edit: (body: any) => void) => () => {
    const body = info();
    edit(body);
    fetchMock.mockResolvedValue(reply(JSON.stringify(body)));
  };

  it.each<[string, () => void, string | null]>([
    ["open mode", () => invokeMock.mockResolvedValue(null), null],
    [
      "a failed URL read",
      () => invokeMock.mockRejectedValue("ipc down"),
      "get_joining_service_url failed: ipc down",
    ],
    [
      "an insecure URL",
      () => invokeMock.mockResolvedValue("http://join.example"),
      "GET http://join.example/v1/info failed: insecure_url (",
    ],
    [
      "no answer",
      () => fetchMock.mockRejectedValue(new TypeError("Load failed")),
      `GET ${URL}/v1/info failed: network_unreachable (Load failed)`,
    ],
    [
      "a status other than 2xx",
      () => fetchMock.mockResolvedValue(reply("{}", 503)),
      `GET ${URL}/v1/info answered 503 (unknown)`,
    ],
    [
      "a body that is not JSON",
      () => fetchMock.mockResolvedValue(reply("<html></html>")),
      `GET ${URL}/v1/info failed: unreadable_reply`,
    ],
    ["no network_name", without(body => delete body.network_name), "/v1/info has no network_name"],
    [
      "no roles.alliance",
      without(body => (body.roles = { other: body.roles.alliance })),
      "/v1/info has no roles.alliance.dna_hash",
    ],
    [
      "no dna_hash in roles.alliance",
      without(body => delete body.roles.alliance.dna_hash),
      "/v1/info has no roles.alliance.dna_hash",
    ],
    [
      "no network_seed",
      without(body => delete body.roles.alliance.dna_modifiers),
      "/v1/info has no roles.alliance.dna_modifiers.network_seed",
    ],
    [
      "an empty network_seed",
      without(body => (body.roles.alliance.dna_modifiers.network_seed = "")),
      "/v1/info has no roles.alliance.dna_modifiers.network_seed",
    ],
    [
      "a body the build throws on",
      () => fetchMock.mockResolvedValue(reply("null")),
      "No join code to offer: ",
    ],
  ])("%s", async (_case, arrange, line) => {
    arrange();
    const offer = new JoinCodeOffer();

    await offer.build();

    expect(offer.code.get()).toBeNull();
    if (line === null) {
      expect(fetchMock).not.toHaveBeenCalled();
      expect(logged).toEqual([]);
    } else {
      expect(logged).toHaveLength(1);
      expect(logged[0]!.join(" ")).toContain(line);
    }
    expect(JSON.stringify(logged)).not.toContain(SEED);
  });

  it("gives up on a URL read that never answers, so a later build reads again", async () => {
    vi.useFakeTimers();
    invokeMock.mockReturnValue(new Promise(() => {}));
    const offer = new JoinCodeOffer();

    const built = offer.build();
    await vi.advanceTimersByTimeAsync(60_000);
    await built;
    expect(logged).toHaveLength(1);
    expect(logged[0]!.join(" ")).toContain("get_joining_service_url timed out");

    vi.useRealTimers();
    invokeMock.mockResolvedValue(URL);
    await offer.build();
    expect(offer.code.get()).not.toBeNull();
  });
});

describe("building", () => {
  it("leaves the joining phase, its saved state and the pending-join record as they were", async () => {
    joiningService.updatePhase({ phase: "verifying", session: "session-1" });
    localStorage.setItem(
      "unyt-pending-join",
      JSON.stringify({ agentKey: "a", joiningServiceUrl: "u" })
    );
    const phase = joiningService.state.get();
    const saved = sessionStorage.getItem("unyt-joining-state");
    const pending = localStorage.getItem("unyt-pending-join");
    const offer = new JoinCodeOffer();

    await offer.build();

    expect(offer.code.get()).not.toBeNull();
    expect(joiningService.state.get()).toBe(phase);
    expect(sessionStorage.getItem("unyt-joining-state")).toBe(saved);
    expect(localStorage.getItem("unyt-pending-join")).toBe(pending);
    joiningService.updatePhase({});
    expect(JSON.parse(sessionStorage.getItem("unyt-joining-state")!).joiningServiceUrl).toBe(
      undefined
    );
    expect(JSON.stringify(logged)).not.toContain(SEED);
    expect(JSON.stringify(logged)).not.toContain(offer.code.get()!);
  });
});
