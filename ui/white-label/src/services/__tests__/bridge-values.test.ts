import { afterEach, describe, expect, it, vi } from "vitest";
import * as msgpack from "@msgpack/msgpack";

import { withBridgeValues } from "../bridge-values";
import {
  getAutomationTemplate,
  unfilledPlaceholders,
  type RAVETemplate,
} from "../../utils/smart_agreement_library_reader";

const shipped = (name: string): RAVETemplate => getAutomationTemplate(name)!;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("withBridgeValues", () => {
  it.each(["_lane_bridging_unyt", "_automation_bridging_hot_blockchain"])(
    "leaves no placeholder in the shipped %s, on either network",
    name => {
      expect(unfilledPlaceholders(shipped(name).template)).not.toEqual([]);
      for (const network of ["base-sepolia", "mainnet"]) {
        vi.stubEnv("VITE_ETH_NETWORK", network);
        const filled = withBridgeValues(shipped(name));
        expect(unfilledPlaceholders(filled.template, filled.agreements)).toEqual([]);
      }
    }
  );

  it("gives the vault in the shape the bridge's run takes it", () => {
    const signature: any = shipped("_lane_bridging_unyt").template.runtime_input_signature;
    const pattern = new RegExp(signature.properties.inputs.properties.lock_vault_address.pattern);
    const vault = withBridgeValues(shipped("_lane_bridging_unyt")).agreements[0]!.input_rules.find(
      rule => rule.name === "lock_vault_address"
    )!;

    expect((vault.instruction as { Fixed: string }).Fixed).toMatch(pattern);
  });

  it("leaves a string that names an Object.prototype member, such as constructor, as it is", () => {
    const template = shipped("_lane_bridging_unyt");
    const named = { ...template, template: { ...template.template, title: "constructor" } };
    expect(withBridgeValues(named).template.title).toBe("constructor");
  });

  it("keeps the template's code byte for byte", () => {
    const template = shipped("_lane_bridging_unyt");

    expect(withBridgeValues(template).template.execution_code).toEqual(
      template.template.execution_code
    );
  });
});

describe("unfilledPlaceholders", () => {
  it("finds a placeholder in the msgpack-encoded execution code", () => {
    const code = msgpack.encode('let vault = "SHOULD_BE_REPLACED_WITH_LOCK_VAULT_ADDRESS";');
    expect(unfilledPlaceholders({ execution_code: code })).toEqual([
      "SHOULD_BE_REPLACED_WITH_LOCK_VAULT_ADDRESS",
    ]);
  });
});
