import { describe, expect, it, vi } from "vitest";
import { fetchUpdateCheck } from "../migration-update-service";

const BASE = "https://router.example.dev";
const HASH = "uhC0k_current";

function jsonResp(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("fetchUpdateCheck", () => {
  it("calls /v1/update-check with the encoded current hash and returns the result", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResp(200, {
        current_dna_hash: HASH,
        has_upgrade: true,
        target: {
          to_dna_hash: "uhC0k_next",
          to_version: "alliance-v0.2.0",
          release_url: "https://gh",
        },
      })
    );
    const result = await fetchUpdateCheck(BASE, HASH, null, fetchImpl as unknown as typeof fetch);

    expect(fetchImpl).toHaveBeenCalledWith(
      `${BASE}/v1/update-check?current_dna_hash=${encodeURIComponent(HASH)}`,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(result?.has_upgrade).toBe(true);
    expect(result?.target?.to_version).toBe("alliance-v0.2.0");
  });

  it("sends app_version when provided, and surfaces latest_build", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResp(200, {
        current_dna_hash: HASH,
        has_upgrade: false,
        latest_build: {
          version: "0.93.2",
          release_url: "https://github.com/example/app/releases/tag/v0.93.2",
        },
      })
    );
    const result = await fetchUpdateCheck(
      BASE,
      HASH,
      "0.93.0",
      fetchImpl as unknown as typeof fetch
    );

    expect(fetchImpl).toHaveBeenCalledWith(
      `${BASE}/v1/update-check?current_dna_hash=${encodeURIComponent(HASH)}&app_version=${encodeURIComponent("0.93.0")}`,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(result?.latest_build?.version).toBe("0.93.2");
  });

  it("strips a trailing slash from the base URL", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResp(200, { current_dna_hash: HASH, has_upgrade: false })
    );
    await fetchUpdateCheck(`${BASE}/`, HASH, null, fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).toHaveBeenCalledWith(
      `${BASE}/v1/update-check?current_dna_hash=${encodeURIComponent(HASH)}`,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("returns the no-upgrade result verbatim", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResp(200, { current_dna_hash: HASH, has_upgrade: false })
    );
    const result = await fetchUpdateCheck(BASE, HASH, null, fetchImpl as unknown as typeof fetch);
    expect(result).toEqual({ current_dna_hash: HASH, has_upgrade: false });
  });

  it("returns null on a non-ok response", async () => {
    const fetchImpl = vi.fn(async () => jsonResp(500, { error: "boom" }));
    expect(
      await fetchUpdateCheck(BASE, HASH, null, fetchImpl as unknown as typeof fetch)
    ).toBeNull();
  });

  it("returns null when fetch throws (router unreachable)", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("network down");
    });
    expect(
      await fetchUpdateCheck(BASE, HASH, null, fetchImpl as unknown as typeof fetch)
    ).toBeNull();
  });

  it("times out a black-holing router and returns null (unreachable fail-safe)", async () => {
    // A server that ACCEPTS the request but never answers — the fetch settles ONLY when the wired
    // abort signal fires. Without the timeout the awaiting caller would hang forever; with it, the
    // abort surfaces as null, which every caller treats as "unreachable".
    const fetchImpl = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
        })
    );
    const result = await fetchUpdateCheck(
      BASE,
      HASH,
      null,
      fetchImpl as unknown as typeof fetch,
      10 // tiny injected timeout so the real AbortSignal.timeout fires fast
    );
    expect(result).toBeNull();
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining("/v1/update-check"),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });
});
