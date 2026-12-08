import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { encodeHashToBase64 } from "@holochain/client";
import { encode as msgpackEncode } from "@msgpack/msgpack";

vi.mock("../../../services/client/connection-service", () => ({
  connectionService: { client: null },
}));

import "../holo-hosting-host-view";

const AGENT_KEY = new Uint8Array([0x84, 0x20, 0x24, ...new Array(36).fill(7)]);
const SIGNATURE = new Uint8Array(64).map((_, i) => i);
const NOW = 1_790_000_000_000;

function fakeClient(sign: () => Promise<Uint8Array> = async () => SIGNATURE) {
  return {
    callZome: vi.fn(async ({ fn_name }: { fn_name: string }) =>
      fn_name === "whoami" ? AGENT_KEY : sign()
    ),
  };
}

const fetchMock = vi.fn();

async function mount(client: ReturnType<typeof fakeClient>): Promise<any> {
  const el: any = document.createElement("holo-hosting-host-view");
  el.client = client;
  document.body.appendChild(el);
  await vi.waitFor(() => expect(el.loading).toBe(false));
  await el.updateComplete;
  return el;
}

function postedBody(): { unytAgentKey: string; signature: string; timestamp: number } {
  return JSON.parse(fetchMock.mock.calls[0]![1].body);
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
  fetchMock.mockReset().mockImplementation(async () => ({
    ok: true,
    json: async () => ({
      success: true,
      data: { unytAgentKey: encodeHashToBase64(AGENT_KEY), drones: [] },
    }),
  }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("holo-hosting-host-view signs its log collector request", () => {
  it("asks sign for the agent key and the time in milliseconds, in that key order", async () => {
    const client = fakeClient();
    await mount(client);

    const calls = client.callZome.mock.calls.map(([params]) => params as any);
    expect(calls.map(params => params.fn_name)).toEqual(["whoami", "sign"]);
    const payload = calls[1].payload;
    expect(Object.keys(payload)).toEqual(["unytAgentKey", "timestamp"]);
    expect(payload).toEqual({ unytAgentKey: encodeHashToBase64(AGENT_KEY), timestamp: NOW });
  });

  it("posts the signature over the value the log collector rebuilds from the body", async () => {
    const client = fakeClient();
    await mount(client);

    const signed = (client.callZome.mock.calls[1]![0] as any).payload;
    const body = postedBody();
    expect(body.signature).toBe(btoa(String.fromCharCode(...SIGNATURE)));
    expect(msgpackEncode({ unytAgentKey: body.unytAgentKey, timestamp: body.timestamp })).toEqual(
      msgpackEncode(signed)
    );
  });

  it("shows what the log collector returns", async () => {
    const el = await mount(fakeClient());

    expect(el.shadowRoot.querySelector(".success-message")).not.toBeNull();
    expect(el.shadowRoot.querySelector(".no-data").textContent).toContain(
      "No DNA registrations found"
    );
  });

  it("shows the error and posts nothing when signing fails", async () => {
    const el = await mount(
      fakeClient(async () => {
        throw new Error("sign refused");
      })
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(el.shadowRoot.querySelector(".error-message").textContent).toContain("sign refused");
  });
});
