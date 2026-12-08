import { describe, it, expect, vi } from "vitest";

vi.mock("../../utils/open-external", () => ({ openExternal: vi.fn() }));

import { runInAppUpdate } from "../build-update-service";

describe("runInAppUpdate", () => {
  it("shares one attempt between every surface that offers the update", async () => {
    let settle!: () => void;
    const invokeImpl = vi.fn(() => new Promise<void>(resolve => (settle = resolve)));
    const build = { version: "0.93.2" };

    const first = runInAppUpdate(build, invokeImpl as never);
    const second = runInAppUpdate(build, invokeImpl as never);
    settle();

    expect(await first).toEqual({ version: "0.93.2", outcome: "working" });
    expect(await second).toBe(await first);
    expect(invokeImpl).toHaveBeenCalledOnce();
  });
});
