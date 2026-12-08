// A claim installs nothing here. Each network installs later, through a reconnect that sends no
// claim.

import "fake-indexeddb/auto";
import { describe, it, expect, vi } from "vitest";

const { invokeMock, networkManagerMock } = await vi.hoisted(async () => {
  const { Signal } = await import("@tnesh-stack/signals");
  return {
    invokeMock: vi.fn(),
    networkManagerMock: {
      agentKey: "",
      ensureAgentKey: vi.fn(),
      networks: new Signal.State<unknown[]>([]),
      refreshNetworks: vi.fn(async () => []),
      tryReconnect: vi.fn(async () => ({ roles: {} })),
      installApp: vi.fn(),
    },
  };
});

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("../../../services/client/network-manager", () => ({ networkManager: networkManagerMock }));
vi.mock("../../../services/migration-open-service", () => ({
  migrationOptions: vi.fn(async () => ({ kind: "none" })),
}));

import "../network-join-dialog";
import "../../runtime/joining-view";
import { encodeHashToBase64 } from "@holochain/client";
import { voucherDB } from "../../../services/db/voucher-db";
import { encodeNetworkJoiningInfo } from "../../../utils/network-joining-info";

const SERVICE = "https://joining.example";
const dnaHash = (fill: number) => new Uint8Array([0x84, 0x2d, 0x24, ...Array(36).fill(fill)]);
const AGENT = new Uint8Array([0x84, 0x20, 0x24, ...Array(36).fill(1)]);
const AGENT_KEY = encodeHashToBase64(AGENT);

const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

async function claim(happId: string, email: string) {
  const view: any = document.createElement("joining-view");
  view.joiningServiceUrl = SERVICE;
  view.agentKey = AGENT_KEY;
  view.happId = happId;
  view.authOnly = true;
  document.body.appendChild(view);
  const submit = () => view.shadowRoot.querySelector(".submit-btn");
  await vi.waitFor(() => expect(submit()).not.toBeNull());
  view._claims = { email };
  const restarted = new Promise(done => view.addEventListener("auth-verification-complete", done));
  submit().click();
  await restarted;
  view.remove();
}

async function install(happId: string, originalDnaHash: Uint8Array) {
  networkManagerMock.installApp.mockImplementation(async (name: string) => {
    networkManagerMock.networks.set([
      {
        installedAppId: name,
        originalDnaHash,
        cellId: [originalDnaHash, AGENT],
        ...(happId ? { happId } : {}),
      },
    ]);
    return { installed_app_id: name, port: 0, token: [] };
  });
  const dialog: any = document.createElement("network-join-dialog");
  dialog.open = true;
  document.body.appendChild(dialog);
  await dialog.updateComplete;
  const code = dialog.shadowRoot.querySelector("textarea") as HTMLTextAreaElement;
  code.value = encodeNetworkJoiningInfo({
    originalDnaHash,
    name: happId || "TestNet",
    networkSeed: "seed",
    properties: {},
    joiningServiceUrl: `${SERVICE}/`,
    ...(happId ? { happId } : {}),
  });
  code.dispatchEvent(new Event("input"));
  await dialog.updateComplete;
  const joined = new Promise(done => dialog.addEventListener("network-joined", done));
  dialog.shadowRoot.querySelector('[data-testid="unyt-join-submit"]')!.click();
  await joined;
  dialog.remove();
}

describe("the email a join claims", () => {
  it.each([
    {
      title: "is saved for the network the join code installs after the hc-auth restart",
      claims: [{ happId: "", email: " Ada@Example.com" }],
      installs: [{ happId: "", dna: dnaHash(7), saved: "ada@example.com" }],
    },
    {
      title: "is saved per network when one agent joins two networks on one service",
      claims: [
        { happId: "net-a", email: "bea@example.com" },
        { happId: "net-b", email: "cy@example.com" },
      ],
      installs: [
        { happId: "net-a", dna: dnaHash(8), saved: "bea@example.com" },
        { happId: "net-b", dna: dnaHash(9), saved: "cy@example.com" },
      ],
    },
    {
      title:
        "with no happId is saved for the first named network with none of its own, and no other",
      claims: [
        { happId: "", email: "dee@example.com" },
        { happId: "net-c", email: "eve@example.com" },
      ],
      installs: [
        { happId: "net-c", dna: dnaHash(10), saved: "eve@example.com" },
        { happId: "net-d", dna: dnaHash(11), saved: "dee@example.com" },
        { happId: "net-e", dna: dnaHash(12), saved: undefined },
        { happId: "", dna: dnaHash(13), saved: "dee@example.com" },
      ],
    },
  ])("$title", async ({ claims, installs }) => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "debug").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        reply(
          url.endsWith("/v1/join")
            ? { session: "sess-1", status: "ready" }
            : { happ: { id: "unyt", name: "Unyt" }, auth_methods: [] }
        )
      )
    );
    invokeMock.mockResolvedValue({});
    networkManagerMock.agentKey = AGENT_KEY;
    networkManagerMock.ensureAgentKey.mockResolvedValue(AGENT_KEY);

    for (const { happId, email } of claims) await claim(happId, email);
    for (const { happId, dna } of installs) await install(happId, dna);

    for (const { dna, saved } of installs) {
      expect(await voucherDB.getEmail(encodeHashToBase64(dna))).toBe(saved);
    }
    expect(networkManagerMock.tryReconnect).toHaveBeenCalled();
  });
});
