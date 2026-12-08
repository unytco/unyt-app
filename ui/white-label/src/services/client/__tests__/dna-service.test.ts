import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

/**
 * The migration chokepoint hangs off this lookup: `app-element`'s `loadDnaInfo`
 * starts the update check, installs the zome-call chokepoint gate and runs the
 * on-boot derive only when `fullDnaHash` is truthy, behind a catch that only logs.
 * So answering a slow conductor with a `fullDnaHash: null` fallback left the
 * chokepoint uninstalled and said nothing anywhere.
 *
 * These pin what that fix rests on: exhausting the retry ladder is a failure rather
 * than a value, the failure it reports is the one that caused it, and a session runs
 * one ladder rather than one per caller.
 */
const h = vi.hoisted(() => ({ connect: vi.fn() }));

vi.mock("../connection-service", () => ({ connectionService: { connect: h.connect } }));

import { DNA_LOOKUP_WORST_CASE_MS, DnaService } from "../dna-service";

/** 39 bytes: a DnaHash's real width, so `encodeHashToBase64` gets a plausible one. */
const DNA_HASH = new Uint8Array(39).fill(7);

/** The `appInfo` response for `hash`'s provisioned alliance cell. */
const allianceCell = (hash: Uint8Array) => ({
  cell_info: { alliance: [{ type: "provisioned", value: { cell_id: [hash, hash] } }] },
});

/** A client whose `appInfo` resolves with `hash`'s provisioned alliance cell. */
function healthyClient(hash: Uint8Array = DNA_HASH) {
  return { appInfo: vi.fn().mockResolvedValue(allianceCell(hash)) };
}

describe("DnaService.getDnaInfo", () => {
  let service: DnaService;

  beforeEach(() => {
    vi.useFakeTimers();
    h.connect.mockReset();
    service = new DnaService();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the connected cell's DNA hash", async () => {
    h.connect.mockResolvedValue(healthyClient());

    const info = await service.getDnaInfo();

    expect(info.fullDnaHash).toEqual(DNA_HASH);
    expect(info.dnaHash).toContain("...");
  });

  it("throws once the retry ladder is exhausted, rather than answering with a null hash", async () => {
    h.connect.mockRejectedValue(new Error("conductor not up"));

    const attempt = service.getDnaInfo();
    const assertion = expect(attempt).rejects.toThrow("Could not read DNA info after 10 attempts");
    await vi.runAllTimersAsync();
    await assertion;

    expect(h.connect).toHaveBeenCalledTimes(10);
  });

  // What the whole change is for: a boot that fails has to say why, and every one of
  // these used to arrive as the same "No app info available" because `getAppInfo`
  // caught its own cause and answered null.
  const causes: Array<[string, () => void]> = [
    ["conductor not up", () => h.connect.mockRejectedValue(new Error("conductor not up"))],
    [
      "appInfo timeout",
      () => h.connect.mockResolvedValue({ appInfo: () => new Promise(() => {}) }),
    ],
    [
      "Alliance role has no cells",
      () => h.connect.mockResolvedValue({ appInfo: vi.fn().mockResolvedValue({ cell_info: {} }) }),
    ],
    [
      "No app info available",
      () => h.connect.mockResolvedValue({ appInfo: vi.fn().mockResolvedValue(null) }),
    ],
  ];

  for (const [cause, arrange] of causes) {
    it(`names "${cause}" as what exhausted the ladder`, async () => {
      arrange();

      const attempt = service.getDnaInfo();
      const assertion = expect(attempt).rejects.toThrow(cause);
      await vi.runAllTimersAsync();
      await assertion;
    });
  }

  it("a connect that never answers still lands inside the advertised worst case", async () => {
    // `connect()` falls through to a retry loop that runs for tens of minutes, so an
    // attempt that waits it out spends time the ladder does not know about and, since
    // one lookup serves every caller, they all wait it out too. The bound is on the
    // whole attempt, not just the read.
    h.connect.mockReturnValue(new Promise(() => {}));

    const started = Date.now();
    const attempt = service.getDnaInfo();
    const assertion = expect(attempt).rejects.toThrow("appInfo timeout");
    await vi.runAllTimersAsync();
    await assertion;

    expect(Date.now() - started).toBe(DNA_LOOKUP_WORST_CASE_MS);
  });

  it("takes exactly the worst case it advertises to report its own failure", async () => {
    // The slowest ladder there is: every attempt pays its whole appInfo timeout. Read
    // off the fake clock, because the boot step sizes its budget from this constant
    // (boot-service-phases.test.ts), and a ladder that outgrows it silently goes back
    // to reporting a bare "Step timeout" in place of the cause.
    h.connect.mockResolvedValue({ appInfo: () => new Promise(() => {}) });

    const started = Date.now();
    const attempt = service.getDnaInfo();
    const assertion = expect(attempt).rejects.toThrow("appInfo timeout");
    await vi.runAllTimersAsync();
    await assertion;

    expect(Date.now() - started).toBe(DNA_LOOKUP_WORST_CASE_MS);
  });

  it("runs one ladder for every caller in the session", async () => {
    const client = healthyClient();
    h.connect.mockResolvedValue(client);

    const [first, second] = await Promise.all([service.getDnaInfo(), service.getDnaInfo()]);
    const third = await service.getDnaInfo();

    expect(client.appInfo).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect(third).toBe(first);
  });

  it("does not cache a failure: the next caller runs a fresh ladder", async () => {
    h.connect.mockRejectedValue(new Error("conductor not up"));

    const failing = service.getDnaInfo();
    const assertion = expect(failing).rejects.toThrow("Could not read DNA info");
    await vi.runAllTimersAsync();
    await assertion;

    h.connect.mockReset();
    h.connect.mockResolvedValue(healthyClient());
    await expect(service.getDnaInfo()).resolves.toMatchObject({ fullDnaHash: DNA_HASH });
  });

  it("a clearCache during an in-flight lookup is not undone when it lands", async () => {
    // Both real callers clear mid-flight: `teardown()` before every boot, and the
    // refetch after a reconnect. Re-arming the cache on resolution would serve the
    // next app the hash of the one it just left.
    let release!: (response: unknown) => void;
    const held = new Promise(resolve => (release = resolve));
    h.connect.mockResolvedValue({ appInfo: vi.fn(() => held) });
    const inFlight = service.getDnaInfo();

    service.clearCache();

    release(allianceCell(DNA_HASH));
    await inFlight;

    const other = new Uint8Array(39).fill(9);
    const second = healthyClient(other);
    h.connect.mockResolvedValue(second);

    await expect(service.getDnaInfo()).resolves.toMatchObject({ fullDnaHash: other });
    expect(second.appInfo).toHaveBeenCalledTimes(1);
  });

  it("a failing lookup clears only its own cache entry, never a newer one", async () => {
    // The guard on the failure path. Without it a stale rejection evicts the promise a
    // clearCache and a fresh caller have already put there, and the dedup is silently
    // off from then on.
    let call = 0;
    const appInfo = vi.fn(async () => {
      call++;
      // The second call is the replacement lookup's only attempt; every other is the
      // failing ladder's.
      if (call === 2) return allianceCell(DNA_HASH);
      throw new Error("conductor not up");
    });
    h.connect.mockResolvedValue({ appInfo });

    const failing = service.getDnaInfo();
    const assertion = expect(failing).rejects.toThrow("Could not read DNA info");
    await vi.advanceTimersByTimeAsync(0);

    service.clearCache();
    const replacement = service.getDnaInfo();
    await vi.advanceTimersByTimeAsync(0);
    await replacement;

    await vi.runAllTimersAsync();
    await assertion;

    const laddersSoFar = appInfo.mock.calls.length;
    await service.getDnaInfo();
    expect(appInfo).toHaveBeenCalledTimes(laddersSoFar);
  });

  it("clearCache drops the cached answer, so a switched app is never served the last one", async () => {
    // `connectionService.resetVolatileState()` calls this on every teardown and
    // reconnect, which is what makes one shared lookup safe across an app switch.
    h.connect.mockResolvedValue(healthyClient());
    await service.getDnaInfo();

    const other = new Uint8Array(39).fill(9);
    h.connect.mockResolvedValue(healthyClient(other));

    service.clearCache();

    await expect(service.getDnaInfo()).resolves.toMatchObject({ fullDnaHash: other });
  });
});
