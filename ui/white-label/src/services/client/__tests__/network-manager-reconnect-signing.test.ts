import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

/**
 * Wiring coverage for `NetworkManagerService.signTimestamp` through the real joiningService
 * (network-manager.test.ts mocks it away): the backend command, its argument, the signature
 * forwarded verbatim into the `/v1/reconnect` body, and a mismatched `agent_key` caught before
 * any request. Mirrors `SignReconnectTimestampResult` in
 * `src-tauri/src/joining/mod.rs`, not the crypto.
 */

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

vi.mock("../session-manager", () => ({
  sessionManager: { currentAppId: { get: vi.fn(() => "") } },
}));

import { networkManager } from "../network-manager";
import { BACKEND_COMMANDS } from "../../../types/runtime";
import { JoiningServiceError } from "../joining-service";

const JOIN_URL = "https://join.example";
const AGENT_KEY = "uhCAk_agent";

describe("NetworkManagerService reconnect signing", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    networkManager.setSetupData(AGENT_KEY);
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    invokeMock.mockReset();
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    networkManager.setSetupData("");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("signs via the backend command and posts the returned signature and exact timestamp to /v1/reconnect", async () => {
    invokeMock.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === BACKEND_COMMANDS.SIGN_RECONNECT_TIMESTAMP) {
        return { agent_key: AGENT_KEY, signature: "c2lnbmF0dXJl" };
      }
      throw new Error(`unexpected invoke: ${cmd} ${JSON.stringify(args)}`);
    });
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ session: "sess-recovered" }),
    });
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ roles: { alliance: { membrane_proof: "proof" } } }),
    });

    const result = await networkManager.recoverAlreadyJoined(JOIN_URL, AGENT_KEY);

    expect(result.roles?.["alliance"]?.membrane_proof).toBe("proof");
    expect(invokeMock).toHaveBeenCalledTimes(1);
    const [signCmd, signArgs] = invokeMock.mock.calls[0]!;
    expect(signCmd).toBe(BACKEND_COMMANDS.SIGN_RECONNECT_TIMESTAMP);
    const signedTimestamp = (signArgs as { timestamp: string }).timestamp;
    expect(() => new Date(signedTimestamp).toISOString()).not.toThrow();
    expect(signArgs).toEqual({ timestamp: signedTimestamp, purpose: { kind: "reconnect" } });

    const [reconnectUrl, reconnectInit] = fetchMock.mock.calls[0]!;
    expect(String(reconnectUrl)).toContain("/v1/reconnect");
    const body = JSON.parse((reconnectInit as RequestInit).body as string);
    expect(body).toEqual({
      agent_key: AGENT_KEY,
      timestamp: signedTimestamp,
      signature: "c2lnbmF0dXJl",
    });
  });

  it("rejects a signature signed with a different agent key than this session's own, before it ever reaches the network", async () => {
    invokeMock.mockResolvedValue({ agent_key: "uhCAk_someone_else", signature: "c2ln" });

    await expect(networkManager.recoverAlreadyJoined(JOIN_URL, AGENT_KEY)).rejects.toThrow(
      /signing key mismatch/i
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("surfaces a backend signing failure as the recovery failure, with nothing local to fall back to", async () => {
    const boom = new Error("keystore locked");
    invokeMock.mockRejectedValue(boom);
    const warnSpy = vi.spyOn(console, "warn");

    await expect(networkManager.recoverAlreadyJoined(JOIN_URL, AGENT_KEY)).rejects.toThrow(
      /Signing failed: keystore locked/
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    // The raw failure is still logged at the point it happened, with no local
    // cache left to quietly swallow it into a fallback that "just worked".
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("reconnect failed"),
      expect.objectContaining({ message: "Signing failed: keystore locked" })
    );
  });

  it("logs a joining-service signature rejection distinctly, at error level, as a client defect rather than a network condition", async () => {
    invokeMock.mockResolvedValue({ agent_key: AGENT_KEY, signature: "c2ln" });
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({
        error: {
          code: "invalid_signature",
          message: "Signature does not verify against agent key",
        },
      }),
    });

    const errorSpy = vi.spyOn(console, "error");
    await expect(networkManager.recoverAlreadyJoined(JOIN_URL, AGENT_KEY)).rejects.toThrow(
      /Could not reconnect: Signature does not verify against agent key/
    );

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("client signing defect"),
      expect.any(JoiningServiceError)
    );
  });
});
