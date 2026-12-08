import { describe, it, expect } from "vitest";
import {
  encodeNetworkJoiningInfo,
  decodeNetworkJoiningInfo,
  type NetworkJoiningInfo,
} from "../network-joining-info";

/**
 * `happId` round trip through the join code (JOINING_SERVICE_API.md,
 * docs/client-integration branch, §3.2: a client passes a registered
 * network's `happ_id` through as `network`).
 * `happId` is optional throughout: a network that was never registered with
 * the joining service (created locally, or joined to its static scope) has
 * none, and that remains a fully valid, first-class scope, not an error.
 */

const BASE: NetworkJoiningInfo = {
  originalDnaHash: new Uint8Array(39).fill(9),
  name: "test-net",
  networkSeed: "seed-x",
  properties: {},
};

describe("network-joining-info", () => {
  it("round trips happId through encode and decode", () => {
    const code = encodeNetworkJoiningInfo({ ...BASE, happId: "acme-net" });
    const decoded = decodeNetworkJoiningInfo(code);

    expect(decoded.happId).toBe("acme-net");
    expect(decoded.name).toBe("test-net");
    expect(decoded.networkSeed).toBe("seed-x");
    expect(decoded.originalDnaHash).toEqual(BASE.originalDnaHash);
  });

  it("round trips happId alongside joiningServiceUrl, both present", () => {
    const code = encodeNetworkJoiningInfo({
      ...BASE,
      joiningServiceUrl: "https://join.example",
      happId: "acme-net",
    });
    const decoded = decodeNetworkJoiningInfo(code);

    expect(decoded.joiningServiceUrl).toBe("https://join.example");
    expect(decoded.happId).toBe("acme-net");
  });

  it("decodes a code with no happId fine: the service's own static network, not a rejected code", () => {
    const code = encodeNetworkJoiningInfo({ ...BASE, joiningServiceUrl: "https://join.example" });
    const decoded = decodeNetworkJoiningInfo(code);

    expect(decoded.happId).toBeUndefined();
    expect(decoded.joiningServiceUrl).toBe("https://join.example");
  });

  it("does not encode a happId key at all when absent, so an old decoder sees nothing new", () => {
    const code = encodeNetworkJoiningInfo(BASE);
    const bytes = Uint8Array.from(atob(code), c => c.charCodeAt(0));
    const decoder = new TextDecoder("utf-8", { fatal: false });
    // msgpack map keys are embedded as UTF-8 strings; a present "happId" key
    // would show up as a literal substring even before msgpack-decoding.
    expect(decoder.decode(bytes)).not.toContain("happId");
  });
});
