import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { encodeHashToBase64 } from "@holochain/client";

/**
 * Whether the device has answered which value networks it has, which is the one thing `networks`
 * cannot say: it starts empty and a device with none is empty too.
 *
 * The answer latches, so each case imports a fresh module rather than sharing the singleton.
 */

const { invokeMock, isTauriMock, liveClient } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  isTauriMock: vi.fn(),
  liveClient: { value: null as unknown },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("../session-manager", () => ({
  sessionManager: { currentAppId: { get: () => "" } },
}));
vi.mock("../connection-service", () => ({
  connectionService: {
    get client() {
      return liveClient.value;
    },
  },
}));
vi.mock("../../../utils/conts", async () => {
  const actual =
    await vi.importActual<typeof import("../../../utils/conts")>("../../../utils/conts");
  return { ...actual, isTauriContext: isTauriMock };
});

const DNA = encodeHashToBase64(new Uint8Array([0x84, 0x2d, 0x24, ...Array(36).fill(1)]));
const AGENT = encodeHashToBase64(new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(2)]));

async function freshManager() {
  vi.resetModules();
  const { networkManager } = await import("../network-manager");
  return networkManager;
}

/** Whether a promise has settled, without waiting on it. */
const settled = async (p: Promise<unknown>): Promise<boolean> => {
  const pending = Symbol("pending");
  return (await Promise.race([p, Promise.resolve(pending)])) !== pending;
};

const installedApp = {
  installed_app_id: "unyt-alpha-0.1.0",
  status: "enabled",
  display_name: "Alpha",
  network_seed: "seed-a",
  properties: null,
  dna_hash: DNA,
  agent_pub_key: AGENT,
  joining_service_url: null,
};

/** Long enough for the whole bounded retry, so no loop outlives the test that started it. */
const drainEveryBackoff = () => vi.advanceTimersByTimeAsync(60_000);

beforeEach(() => {
  vi.useFakeTimers();
  liveClient.value = null;
  invokeMock.mockReset();
  isTauriMock.mockReset().mockReturnValue(true);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  // Drained before the mocks are reset: a retry still sleeping would otherwise wake inside the next
  // test and ask through its `invokeMock`, which is exactly what made this file flaky.
  await drainEveryBackoff();
  vi.useRealTimers();
});

describe("whether the device knows its value networks", () => {
  it("does not know before it has been asked", async () => {
    const networkManager = await freshManager();

    expect(networkManager.networksKnown).toBe(false);
    expect(await settled(networkManager.whenNetworksKnown())).toBe(false);
  });

  it("knows once a refresh answers, and the wait ends then", async () => {
    const networkManager = await freshManager();
    const waiting = networkManager.whenNetworksKnown();
    invokeMock.mockResolvedValue([installedApp]);

    await networkManager.refreshNetworks();

    expect(networkManager.networksKnown).toBe(true);
    expect(networkManager.startFoundNoNetwork).toBe(false);
    expect(await settled(waiting)).toBe(true);
  });

  it("counts an answer of none, which is what makes empty meaningful", async () => {
    const networkManager = await freshManager();
    invokeMock.mockResolvedValue([]);

    await networkManager.refreshNetworks();

    expect(networkManager.networks.get()).toEqual([]);
    expect(networkManager.networksKnown).toBe(true);
    expect(networkManager.startFoundNoNetwork).toBe(true);

    invokeMock.mockResolvedValue([installedApp]);
    await networkManager.refreshNetworks();
    expect(networkManager.startFoundNoNetwork).toBe(true);
  });

  it("does not count a refresh that could not ask", async () => {
    const networkManager = await freshManager();
    isTauriMock.mockReturnValue(false);
    const waiting = networkManager.whenNetworksKnown();

    // Sets the signal to empty, which without this rule is indistinguishable from an answer of
    // none, and every contacts read would then report home mode with authority.
    expect(await networkManager.refreshNetworks()).toEqual([]);

    expect(networkManager.networks.get()).toEqual([]);
    expect(networkManager.networksKnown).toBe(false);
    expect(await settled(waiting)).toBe(false);
  });

  it("does not count a refresh that threw, and knows once a later one answers", async () => {
    const networkManager = await freshManager();
    const waiting = networkManager.whenNetworksKnown();
    invokeMock.mockRejectedValueOnce(new Error("ipc down"));

    await networkManager.refreshNetworks();
    expect(networkManager.networksKnown).toBe(false);
    expect(await settled(waiting)).toBe(false);

    invokeMock.mockResolvedValue([installedApp]);
    await networkManager.refreshNetworks();

    expect(networkManager.networksKnown).toBe(true);
    expect(await settled(waiting)).toBe(true);
  });

  it("does not count a socket that could not say what is installed", async () => {
    const networkManager = await freshManager();
    isTauriMock.mockReturnValue(false);
    const waiting = networkManager.whenNetworksKnown();
    // An unattached socket: not the same as a socket reporting no networks.
    const client = { appInfo: async () => null } as never;

    await networkManager.refreshNetworks(client);

    expect(networkManager.networksKnown).toBe(false);
    expect(await settled(waiting)).toBe(false);
  });

  it("does not count a cell that is still being provisioned", async () => {
    const networkManager = await freshManager();
    isTauriMock.mockReturnValue(false);
    const waiting = networkManager.whenNetworksKnown();
    // A stem cell mid-install is a "not yet", not an answer of none.
    const client = {
      appInfo: async () => ({ installed_app_id: "app", cell_info: { alliance: [{ stem: {} }] } }),
    } as never;

    await networkManager.refreshNetworks(client);

    expect(networkManager.networksKnown).toBe(false);
    expect(await settled(waiting)).toBe(false);
  });

  it("counts a socket that answers the app has no alliance role", async () => {
    const networkManager = await freshManager();
    isTauriMock.mockReturnValue(false);
    const client = {
      appInfo: async () => ({ installed_app_id: "app", cell_info: {} }),
    } as never;

    await networkManager.refreshNetworks(client);

    expect(networkManager.networksKnown).toBe(true);
  });

  it("leaves the last known list alone when it could not ask", async () => {
    const networkManager = await freshManager();
    invokeMock.mockResolvedValue([installedApp]);
    await networkManager.refreshNetworks();
    const known = networkManager.networks.get();

    isTauriMock.mockReturnValue(false);
    expect(await networkManager.refreshNetworks()).toBe(known);

    // Wiping it here would answer "no value network is open" with authority on every contacts read.
    expect(networkManager.networks.get()).toBe(known);
  });

  it("answers with the list already in place, never before it", async () => {
    const networkManager = await freshManager();
    invokeMock.mockResolvedValue([installedApp]);
    let seen: unknown[] | null = null;
    const waiting = networkManager.whenNetworksKnown().then(() => {
      seen = networkManager.networks.get();
    });

    await networkManager.refreshNetworks();
    await waiting;

    // A waiter reads the signal the instant it resumes, so marking known before the set would hand
    // it the empty list it was waiting to stop seeing.
    expect(seen).toHaveLength(1);
  });

  it("skips an app entry it cannot read rather than losing the whole list", async () => {
    const networkManager = await freshManager();
    invokeMock.mockResolvedValue([
      { ...installedApp, installed_app_id: "unreadable", dna_hash: null },
      installedApp,
    ]);

    const networks = await networkManager.refreshNetworks();

    // One unreadable entry used to throw the refresh, leaving the list unknown for the launch, and
    // a placeholder hash would have given every such app the same contacts partition.
    expect(networks.map(n => n.installedAppId)).toEqual(["unyt-alpha-0.1.0"]);
    expect(networkManager.networksKnown).toBe(true);
  });

  it("does not count a listing whose every entry was unreadable", async () => {
    const networkManager = await freshManager();
    const waiting = networkManager.whenNetworksKnown();
    invokeMock.mockResolvedValue([
      { ...installedApp, installed_app_id: "one", dna_hash: null },
      { ...installedApp, installed_app_id: "two", agent_pub_key: null },
    ]);

    await networkManager.refreshNetworks();

    // Skipping each entry is right, but an empty result is then a decode that failed outright, not
    // the conductor saying nothing is installed. Latching it lets a screen tell the user they have
    // no contacts on the strength of that failure.
    expect(networkManager.networksKnown).toBe(false);
    expect(await settled(waiting)).toBe(false);
  });

  it("counts a listing with nothing in it at all", async () => {
    const networkManager = await freshManager();
    invokeMock.mockResolvedValue([]);

    await networkManager.refreshNetworks();

    // No apps is a real answer; it is only the all-unreadable case that is not.
    expect(networkManager.networksKnown).toBe(true);
  });

  it("stays known once it is, so a later failure cannot unsay it", async () => {
    const networkManager = await freshManager();
    invokeMock.mockResolvedValue([installedApp]);
    await networkManager.refreshNetworks();

    invokeMock.mockRejectedValue(new Error("ipc down"));
    await networkManager.refreshNetworks();

    expect(networkManager.networksKnown).toBe(true);
    expect(await settled(networkManager.whenNetworksKnown())).toBe(true);
  });
});

describe("asking again when something is waiting", () => {
  it("asks again when a waiter finds no answer, and stops the moment one arrives", async () => {
    const networkManager = await freshManager();
    try {
      invokeMock.mockRejectedValueOnce(new Error("ipc down"));
      invokeMock.mockResolvedValue([installedApp]);

      const waiting = networkManager.whenNetworksKnown();
      await drainEveryBackoff();

      expect(await settled(waiting)).toBe(true);
      expect(networkManager.networksKnown).toBe(true);
      // The first ask failed and a later one answered, so it asked more than once and then stopped.
      const asks = invokeMock.mock.calls.length;
      expect(asks).toBeGreaterThanOrEqual(2);
      await drainEveryBackoff();
      expect(invokeMock.mock.calls.length).toBe(asks);
    } finally {
      await drainEveryBackoff();
    }
  });

  it("is bounded, and gives up asking rather than answering", async () => {
    const networkManager = await freshManager();
    try {
      invokeMock.mockRejectedValue(new Error("ipc down"));

      const waiting = networkManager.whenNetworksKnown();
      await drainEveryBackoff();

      // Bounded: it stops asking.
      const asks = invokeMock.mock.calls.length;
      expect(asks).toBeGreaterThan(1);
      await drainEveryBackoff();
      expect(invokeMock.mock.calls.length).toBe(asks);

      // And giving up leaves the waiter exactly where it was. A retry that resolved here would be
      // the deadline the wait exists to avoid, answering "no networks" on a device never asked.
      expect(networkManager.networksKnown).toBe(false);
      expect(await settled(waiting)).toBe(false);
    } finally {
      await drainEveryBackoff();
    }
  });

  it("asks through the socket that is live now, not the one the wait began with", async () => {
    const networkManager = await freshManager();
    isTauriMock.mockReturnValue(false);
    const stale = { appInfo: vi.fn().mockResolvedValue(null) };
    const fresh = {
      appInfo: vi.fn().mockResolvedValue({ installed_app_id: "app", cell_info: {} }),
    };

    // The boot asks through the socket of the moment and gets no answer.
    liveClient.value = stale;
    await networkManager.refreshNetworks(stale as never);
    expect(networkManager.networksKnown).toBe(false);

    try {
      const waiting = networkManager.whenNetworksKnown();
      // A switch replaces the socket while the retry is between attempts.
      liveClient.value = fresh;
      await drainEveryBackoff();

      expect(await settled(waiting)).toBe(true);
      // Asking through the remembered socket would have asked the network the app has left.
      expect(fresh.appInfo).toHaveBeenCalled();
    } finally {
      await drainEveryBackoff();
    }
  });

  it("does not ask again once the answer is in", async () => {
    const networkManager = await freshManager();
    invokeMock.mockResolvedValue([installedApp]);
    await networkManager.refreshNetworks();
    invokeMock.mockClear();

    try {
      await networkManager.whenNetworksKnown();
      await drainEveryBackoff();

      expect(invokeMock).not.toHaveBeenCalled();
    } finally {
      await drainEveryBackoff();
    }
  });
});
