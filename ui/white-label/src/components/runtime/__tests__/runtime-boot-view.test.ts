import { describe, it, expect, vi, afterEach } from "vitest";

/**
 * Component tests for <runtime-boot-view> (happy-dom). There is no boot-time recovery gate:
 * the join dialog's W8 check handles a migration OPEN. network-manager is stubbed and
 * `invoke` is mocked.
 */

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

vi.mock("../../../services/client/network-manager", async () => {
  const { Signal } = await import("@tnesh-stack/signals");
  return {
    networkManager: {
      networks: new Signal.State<any[]>([]),
      activeAppId: "",
      refreshNetworks: vi.fn(),
      setSetupData: vi.fn(),
    },
  };
});

import "../runtime-boot-view";
import { RUNTIME_STATUS } from "../../../types/runtime";

function flush(): Promise<void> {
  return new Promise(r => setTimeout(r, 0));
}

async function mountBootView(data: Record<string, unknown>): Promise<any> {
  const el: any = document.createElement("runtime-boot-view");
  el.status = { status: RUNTIME_STATUS.NETWORK_SETUP_REQUIRED, data };
  document.body.appendChild(el);
  await el.updateComplete;
  const dash: any = el.shadowRoot.querySelector("network-dashboard");
  return { el, dash };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("runtime-boot-view — NetworkSetupRequired renders the first-run network-dashboard", () => {
  it.each([false, true])(
    "lands on the normal join page whether or not a key existed (has_existing_key %s)",
    async hasExistingKey => {
      const { dash } = await mountBootView({
        agent_key: "uhCAk_agent",
        has_existing_key: hasExistingKey,
      });
      expect(dash).toBeTruthy();
      await flush();
      await dash.updateComplete;
      expect(dash.shadowRoot.querySelector("h2")!.textContent).toContain("Welcome");
      // Never a boot-time recovery/self-defense gate.
      expect(dash.shadowRoot.textContent).not.toContain("Recover your account");
      expect(dash.shadowRoot.textContent).not.toContain("Checking your account");
    }
  );
});

describe("runtime-boot-view — NetworkUnreachable surfaces a graceful, retryable failure", () => {
  it("renders the couldn't-reach message and a Retry that re-resolves the boot", async () => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(undefined);

    const el: any = document.createElement("runtime-boot-view");
    el.status = { status: RUNTIME_STATUS.NETWORK_UNREACHABLE };
    document.body.appendChild(el);
    await el.updateComplete;

    // A visible, plain-language state — never a silent hang on "Checking…/Starting".
    expect(el.shadowRoot.textContent).toContain("Couldn't reach the network");

    const retry = el.shadowRoot.querySelector('[data-testid="unyt-network-unreachable-retry"]');
    expect(retry).toBeTruthy();

    // Retry re-triggers the boot: it asks the backend to re-resolve the first screen.
    retry.click();
    await flush();
    expect(invokeMock).toHaveBeenCalledWith("retry_network_setup");
  });
});

describe("runtime-boot-view in the splash window shows only the boot screens", () => {
  async function mountInSplash(status: Record<string, unknown>): Promise<any> {
    const el: any = document.createElement("runtime-boot-view");
    el.inSplashWindow = true;
    el.status = status;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
  }

  it.each([
    [RUNTIME_STATUS.NETWORK_SETUP_REQUIRED, { agent_key: "uhCAk_agent", has_existing_key: false }],
    [RUNTIME_STATUS.JOINING_REQUIRED, { agent_key: "uhCAk_agent" }],
  ])("shows the boot status for %s, which the main window owns", async (status, data) => {
    const el = await mountInSplash({ status, data });
    expect(el.shadowRoot.querySelector("network-dashboard")).toBeNull();
    expect(el.shadowRoot.querySelector("joining-view")).toBeNull();
    expect(el.shadowRoot.querySelector("boot-status-display")).toBeTruthy();
  });

  it("still runs the hc-auth verification", async () => {
    const el = await mountInSplash({
      status: RUNTIME_STATUS.HC_AUTH_REQUIRED,
      data: { agent_key: "uhCAk_agent", joining_service_url: "" },
    });
    expect(el.shadowRoot.querySelector("joining-view")).toBeTruthy();
  });

  it("keeps its connection footer clear of the navigation bar", async () => {
    document.documentElement.style.setProperty("--app-safe-area-bottom", "48px");
    const el = await mountInSplash({ status: RUNTIME_STATUS.LAIR_READY, data: {} });

    const footer = el.shadowRoot.querySelector("network-stats-bar");
    expect(getComputedStyle(footer).bottom).toBe("calc(20px + 48px)");
    document.documentElement.style.removeProperty("--app-safe-area-bottom");
  });
});

describe("runtime-boot-view resumes only the hc-auth join it recorded", () => {
  const JOIN_URL = "https://join.example";
  const own = { agentKey: "uhCAk_agent", joiningServiceUrl: JOIN_URL, email: "joel@example.com" };

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it.each([
    ["picks up its own join, showing the masked email meanwhile", own, true],
    ["leaves another key's join", { ...own, agentKey: "uhCAk_other" }, false],
    [
      "leaves another service's join",
      { ...own, joiningServiceUrl: "https://other.example" },
      false,
    ],
    ["leaves a join by joining code", { ...own, joiningCode: "CODE" }, false],
  ])("%s", async (_name, record, resumed) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {}))
    );
    localStorage.setItem("unyt-pending-join", JSON.stringify(record));
    const el: any = document.createElement("runtime-boot-view");
    el.status = {
      status: RUNTIME_STATUS.HC_AUTH_REQUIRED,
      data: { agent_key: own.agentKey, joining_service_url: JOIN_URL },
    };
    document.body.appendChild(el);
    await el.updateComplete;
    const view: any = el.shadowRoot.querySelector("joining-view");
    await view.updateComplete;

    expect(view.shadowRoot.querySelector('[data-testid="unyt-join-resuming"]') !== null).toBe(
      resumed
    );
    expect(view.shadowRoot.textContent.includes("jo***@example.com")).toBe(resumed);
  });
});

describe("runtime-boot-view: restore from a backup at the first start", () => {
  async function mountFirstStart(): Promise<any> {
    const el: any = document.createElement("runtime-boot-view");
    el.inSplashWindow = true;
    el.status = { status: RUNTIME_STATUS.LAIR_AWAITING_PASSWORD, data: { is_initial_setup: true } };
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
  }
  const prompt = (el: any) => el.shadowRoot.querySelector("lair-password-prompt");
  const flow = (el: any) => el.shadowRoot.querySelector("keystore-restore-flow");

  async function openRestore(el: any) {
    await prompt(el).updateComplete;
    const link = prompt(el).shadowRoot.querySelector(".restore-link") as HTMLButtonElement;
    expect(link.textContent!.trim()).toBe("Restore from a backup");
    link.click();
    await el.updateComplete;
  }

  it("start-01's link opens the restore, and its way back shows start-01 again", async () => {
    const el = await mountFirstStart();
    await openRestore(el);
    expect(prompt(el)).toBeNull();

    flow(el).dispatchEvent(new CustomEvent("restore-closed", { bubbles: true, composed: true }));
    await el.updateComplete;
    expect(flow(el)).toBeNull();
    expect(prompt(el)).toBeTruthy();
  });

  it("keeps the restore through the boot it starts, and gives the window back on any other status", async () => {
    const el = await mountFirstStart();
    await openRestore(el);

    for (const status of [RUNTIME_STATUS.LAIR_READY, RUNTIME_STATUS.CONDUCTOR_STARTING]) {
      el.status = { status };
      await el.updateComplete;
      expect(flow(el)).toBeTruthy();
    }

    el.status = { status: RUNTIME_STATUS.CONDUCTOR_ERROR, data: "lair did not open" };
    await el.updateComplete;
    expect(flow(el)).toBeNull();

    el.status = { status: RUNTIME_STATUS.LAIR_AWAITING_PASSWORD, data: { is_initial_setup: true } };
    await el.updateComplete;
    expect(prompt(el)).toBeTruthy();
  });
  it("hands the window to the account restore once the boot reports it", async () => {
    const el = await mountFirstStart();
    await openRestore(el);

    el.status = {
      status: RUNTIME_STATUS.RESTORING,
      data: { step: "joining", waiting_secs: 0, chain_returned: false, network_name: null },
    };
    await el.updateComplete;
    expect(flow(el)).toBeNull();
    const view = el.shadowRoot.querySelector("account-status-view");
    expect(view.status).toBe(el.status);
  });
});
