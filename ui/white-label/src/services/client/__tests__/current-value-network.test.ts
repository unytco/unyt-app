import { describe, it, expect, beforeEach, vi } from "vitest";
import { encodeHashToBase64 } from "@holochain/client";
import { Signal } from "@tnesh-stack/signals";
import type { NetworkInfo } from "../network-manager";

/**
 * The pairing that says which value network is open. Real `Signal.State`s stand in for the session
 * and the network list, so a switch is driven the way the app drives one.
 */

vi.mock("../session-manager", async () => {
  const { Signal } = await import("@tnesh-stack/signals");
  return { sessionManager: { currentAppId: new Signal.State("") } };
});

vi.mock("../network-manager", async () => {
  const { Signal } = await import("@tnesh-stack/signals");
  let known = false;
  let announce: (() => void) | null = null;
  let awaiting: Promise<void> | null = null;
  return {
    networkManager: {
      networks: new Signal.State<unknown[]>([]),
      whenNetworksKnown: () => {
        if (known) return Promise.resolve();
        awaiting ??= new Promise<void>(resolve => {
          announce = resolve;
        });
        return awaiting;
      },
      // The test's stand-in for `refreshNetworks` answering.
      _answer: () => {
        known = true;
        announce?.();
        announce = null;
      },
      _forget: () => {
        known = false;
        awaiting = null;
        announce = null;
      },
    },
  };
});

import {
  currentNetwork,
  currentValueNetwork,
  valueNetworkNow,
  installedValueNetworks,
} from "../current-value-network";
import { sessionManager } from "../session-manager";
import { networkManager } from "../network-manager";

const dnaHash = (fill: number) => new Uint8Array([0x84, 0x2d, 0x24, ...Array(36).fill(fill)]);
const ALPHA_HASH = dnaHash(1);
const BETA_HASH = dnaHash(2);

const network = (installedAppId: string, originalDnaHash: Uint8Array): NetworkInfo =>
  ({
    installedAppId,
    originalDnaHash,
    cellId: [originalDnaHash, new Uint8Array(39)],
    name: installedAppId,
    networkSeed: "seed",
    displayName: installedAppId,
    enabled: true,
  }) as NetworkInfo;

const answer = () => (networkManager as unknown as { _answer: () => void })._answer();
const forget = () => (networkManager as unknown as { _forget: () => void })._forget();

/** Whether a promise has settled, without waiting on it. */
const settled = async (p: Promise<unknown>): Promise<boolean> => {
  const pending = Symbol("pending");
  return (await Promise.race([p, Promise.resolve(pending)])) !== pending;
};

beforeEach(() => {
  forget();
  sessionManager.currentAppId.set("");
  (networkManager.networks as Signal.State<NetworkInfo[]>).set([
    network("unyt-alpha-0.1.0", ALPHA_HASH),
    network("unyt-beta-0.1.0", BETA_HASH),
  ]);
});

describe("current value network", () => {
  beforeEach(() => answer());

  it("is the base64 alliance DNA hash of the network the session is in", async () => {
    sessionManager.currentAppId.set("unyt-alpha-0.1.0");

    expect(currentNetwork()?.installedAppId).toBe("unyt-alpha-0.1.0");
    expect(await currentValueNetwork()).toBe(encodeHashToBase64(ALPHA_HASH));
  });

  it("changes the moment the session switches network", async () => {
    sessionManager.currentAppId.set("unyt-alpha-0.1.0");
    expect(await currentValueNetwork()).toBe(encodeHashToBase64(ALPHA_HASH));

    sessionManager.currentAppId.set("unyt-beta-0.1.0");

    expect(await currentValueNetwork()).toBe(encodeHashToBase64(BETA_HASH));
    expect(await currentValueNetwork()).not.toBe(encodeHashToBase64(ALPHA_HASH));
  });

  it("is nothing in home mode, where no network is selected", async () => {
    expect(sessionManager.currentAppId.get()).toBe("");

    expect(currentNetwork()).toBeUndefined();
    expect(await currentValueNetwork()).toBeUndefined();
  });

  it("is nothing for an app id the network list does not carry", async () => {
    sessionManager.currentAppId.set("unyt-gamma-0.1.0");

    expect(currentNetwork()).toBeUndefined();
    expect(await currentValueNetwork()).toBeUndefined();
  });

  it("is nothing while the network list has not caught up with a switch", async () => {
    sessionManager.currentAppId.set("unyt-alpha-0.1.0");
    (networkManager.networks as Signal.State<NetworkInfo[]>).set([]);

    expect(await currentValueNetwork()).toBeUndefined();
  });
});

describe("not yet known is not empty", () => {
  it("does not answer until the device has said which networks it has", async () => {
    sessionManager.currentAppId.set("unyt-alpha-0.1.0");
    const asked = currentValueNetwork();

    // The list is empty and unanswered, which is byte identical to a device with no networks. An
    // accessor that read the signal here would report home mode with authority.
    expect(await settled(asked)).toBe(false);

    answer();

    expect(await asked).toBe(encodeHashToBase64(ALPHA_HASH));
  });

  it("answers nothing once the device says it has none", async () => {
    sessionManager.currentAppId.set("unyt-alpha-0.1.0");
    (networkManager.networks as Signal.State<NetworkInfo[]>).set([]);
    const asked = currentValueNetwork();
    expect(await settled(asked)).toBe(false);

    // Loaded and empty is an answer, and it is the same answer as home mode.
    answer();

    expect(await asked).toBeUndefined();
  });

  it("never times out into an answer", async () => {
    sessionManager.currentAppId.set("unyt-alpha-0.1.0");
    const asked = currentValueNetwork();
    vi.useFakeTimers();

    try {
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
      // A deadline that resolved would be this bug with a timer on it.
      expect(await settled(asked)).toBe(false);
    } finally {
      vi.useRealTimers();
    }

    answer();
    expect(await asked).toBe(encodeHashToBase64(ALPHA_HASH));
  });

  it("lists the installed networks only once the device knows them", async () => {
    const asked = installedValueNetworks();
    expect(await settled(asked)).toBe(false);

    answer();

    expect(await asked).toEqual(
      new Set([encodeHashToBase64(ALPHA_HASH), encodeHashToBase64(BETA_HASH)])
    );
  });

  it("reads without waiting only where a wait has already happened", async () => {
    sessionManager.currentAppId.set("unyt-alpha-0.1.0");
    answer();
    await currentValueNetwork();

    expect(valueNetworkNow()).toBe(encodeHashToBase64(ALPHA_HASH));
  });
});
