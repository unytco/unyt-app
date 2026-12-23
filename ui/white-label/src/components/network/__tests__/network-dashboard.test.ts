import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { pressBack } from "../../../__test-utils__/back-press";

vi.mock("../../../utils/platform", async importOriginal => ({
  ...(await importOriginal<object>()),
  onBackPress: (await import("../../../__test-utils__/back-press")).onBackPress,
}));
import { getCopy } from "../../../copy/copy";
import { requestClose, inFlight } from "../../../__test-utils__/dialog-driving";
import { migrationModeService } from "../../../services/migration-mode-service";
import { iconExists } from "../../../__test-utils__/icon-assets";
import { encodeNetworkJoiningInfo } from "../../../utils/network-joining-info";
import { decodeHashFromBase64, encodeHashToBase64 } from "@holochain/client";

const {
  invokeMock,
  backupCheckMock,
  refreshNetworksMock,
  openExternalMock,
  ensureAgentKeyMock,
  setSetupDataMock,
  uninstallMock,
} = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  backupCheckMock: vi.fn(),
  refreshNetworksMock: vi.fn(),
  openExternalMock: vi.fn(),
  ensureAgentKeyMock: vi.fn(),
  setSetupDataMock: vi.fn(),
  uninstallMock: vi.fn(),
}));

// joinCodeOffer outlives a dashboard, so each test swaps in a fresh one.
const { offerHolder } = vi.hoisted(() => ({ offerHolder: { current: undefined as any } }));
vi.mock("../../../services/client/join-code-offer", async importOriginal => {
  const actual = await importOriginal<typeof import("../../../services/client/join-code-offer")>();
  return {
    ...actual,
    get joinCodeOffer() {
      return offerHolder.current;
    },
  };
});

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("../../../services/backup-prompt-service", () => ({
  backupPrompt: { check: backupCheckMock },
}));
vi.mock("../../../utils/open-external", () => ({ openExternal: openExternalMock }));

vi.mock("../../../services/client/network-manager", async () => {
  const { Signal } = await import("@tnesh-stack/signals");
  return {
    ROLE_NAME: "alliance",
    networkManager: {
      networks: new Signal.State<any[]>([]),
      activeAppId: "",
      refreshNetworks: refreshNetworksMock,
      ensureAgentKey: ensureAgentKeyMock,
      setSetupData: setSetupDataMock,
      uninstall: uninstallMock,
      networksKnown: false,
      startFoundNoNetwork: false,
      findByDnaHash: vi.fn(),
    },
  };
});

import "../network-dashboard";
import { networkManager } from "../../../services/client/network-manager";
import { JoinCodeOffer, joinCodeFromInfo } from "../../../services/client/join-code-offer";

const mockedManager = networkManager as any;

// happy-dom has no canvas 2D context; some child components paint onto a canvas
// during render, so give it an absorbing context stub (same pattern as
// select-contact.test.ts).
const canvasCtxStub: any = new Proxy(
  {},
  {
    get: (target: any, prop: string | symbol) => {
      if (prop === "then") return undefined;
      return (target[prop] ??= () => canvasCtxStub);
    },
    set: () => true,
  }
);
(globalThis.HTMLCanvasElement.prototype as any).getContext = () => canvasCtxStub;

/** A DNA hash: Holochain's DNA prefix, then 32 bytes of hash and 4 of location. */
function dnaHash(fill: number): Uint8Array {
  return new Uint8Array([0x84, 0x2d, 0x24, ...new Array(36).fill(fill)]);
}

function flush(): Promise<void> {
  return new Promise(r => setTimeout(r, 0));
}

async function mount(props: Record<string, unknown> = {}): Promise<any> {
  const el: any = document.createElement("network-dashboard");
  Object.assign(el, props);
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function buttons(el: any): HTMLButtonElement[] {
  return Array.from(el.shadowRoot.querySelectorAll("button"));
}

function findButton(el: any, re: RegExp): HTMLButtonElement | undefined {
  return buttons(el).find(b => re.test(b.textContent || ""));
}

function joinDialog(el: any): any {
  return el.shadowRoot.querySelector("network-join-dialog");
}

function pressKey(init: KeyboardEventInit): void {
  window.dispatchEvent(new KeyboardEvent("keydown", init));
}

beforeEach(() => {
  invokeMock.mockReset();
  backupCheckMock.mockReset();
  backupCheckMock.mockResolvedValue(undefined);
  refreshNetworksMock.mockReset();
  openExternalMock.mockReset();
  ensureAgentKeyMock.mockReset();
  setSetupDataMock.mockReset();
  uninstallMock.mockReset();
  uninstallMock.mockResolvedValue(undefined);
  mockedManager.networks.set([]);
  mockedManager.activeAppId = "";
  mockedManager.networksKnown = false;
  mockedManager.startFoundNoNetwork = false;
  mockedManager.findByDnaHash.mockReset();
  offerHolder.current = new JoinCodeOffer();
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("network-dashboard — first launch branches", () => {
  it("the boot view's first launch → create/join choice: Join button, no Create button", async () => {
    const el = await mount({ isFirstLaunch: true });

    expect(el.shadowRoot.querySelector("h2")!.textContent).toContain("Welcome");
    expect(findButton(el, /Join Network/)).toBeTruthy();
    // Create is gated behind the hidden shortcut — absent by default.
    expect(findButton(el, /Create Network/)).toBeUndefined();
  });
});

describe("network-dashboard — first launch has no boot-time recovery/self-defense gate", () => {
  it("renders the normal first-run screen even for the inputs that USED to trigger the gate", async () => {
    // The boot-time first-launch self-defense gate (a "Recover your account" / "Checking your account…"
    // screen keyed on a prior-lineage footprint) was removed: release-patterns is only major-vs-minor
    // detection, and a migration OPEN is handled by the join dialog's W8 check, never a boot-time
    // footprint branch. To actually guard against reintroduction, mount with the EXACT inputs that drove
    // the old gate to its recovery screen (a prior footprint + a prior-lineage DNA, which the old
    // willUpdate routed to "recovery" BEFORE the identity-found check): today those props are ignored and
    // the normal first-run screen renders; if the gate were re-added, these inputs would route to recovery
    // and this test would fail. (First-run *routing* — no networks → join page, never the dashboard — is
    // covered by the Rust `first_screen_status_*` tests.)
    const el = await mount({
      isFirstLaunch: true,
      priorFootprint: true,
      priorDnaHashes: ["uhC0kPRIOR"],
    });
    await flush();
    await el.updateComplete;
    // The normal first-run screen renders (create/join) — never a gate screen.
    expect(el.shadowRoot.querySelector("h2")!.textContent).toContain("Welcome");
    expect(el.shadowRoot.textContent).not.toContain("Recover your account");
    expect(el.shadowRoot.textContent).not.toContain("Checking your account");
  });
});

describe("network-dashboard — create-button gating (Ctrl+Shift+L)", () => {
  it("hidden by default; the window-level shortcut toggles it; near-miss combos are ignored", async () => {
    const el = await mount({ isFirstLaunch: true });
    await flush();
    expect(findButton(el, /Create Network/)).toBeUndefined();

    // Near misses first: ctrl+L, shift+L, and ctrl+shift+lowercase-l (the
    // handler matches e.key === "L" exactly) must not reveal the button.
    pressKey({ key: "L", ctrlKey: true });
    pressKey({ key: "L", shiftKey: true });
    pressKey({ key: "l", ctrlKey: true, shiftKey: true });
    await el.updateComplete;
    expect(findButton(el, /Create Network/)).toBeUndefined();

    pressKey({ key: "L", ctrlKey: true, shiftKey: true });
    await el.updateComplete;
    expect(findButton(el, /Create Network/)).toBeTruthy();

    pressKey({ key: "L", ctrlKey: true, shiftKey: true });
    await el.updateComplete;
    expect(findButton(el, /Create Network/)).toBeUndefined();
  });

  it("the shortcut does nothing without the developer features", async () => {
    vi.stubEnv("VITE_DEV_FEATURES_ENABLED", "false");
    const el = await mount({ isFirstLaunch: true });

    pressKey({ key: "L", ctrlKey: true, shiftKey: true });
    await el.updateComplete;
    expect(findButton(el, /Create Network/)).toBeUndefined();
  });
});

describe("network-dashboard: joining and creating by hand", () => {
  it.each<[string, string | null, boolean]>([
    ["a build with no joining service shows", null, true],
    ["a build with a joining service hides", "https://join.test", false],
  ])("%s the + button and the shortcut's Create button", async (_case, url, shown) => {
    invokeMock.mockResolvedValue(url);
    mockedManager.networks.set([
      {
        installedAppId: "app-a",
        displayName: "Alpha Net",
        networkSeed: "seed-a",
        enabled: true,
        originalDnaHash: dnaHash(1),
      },
    ]);
    const home = await mount({ isHomePage: true });
    const welcome = await mount({ isFirstLaunch: true });
    pressKey({ key: "L", ctrlKey: true, shiftKey: true });
    await flush();
    await home.updateComplete;
    await welcome.updateComplete;

    expect(home.shadowRoot.querySelector(".fab-btn") !== null).toBe(shown);
    expect(findButton(welcome, /Create Network/) !== undefined).toBe(shown);
  });

  it("with no joining service, Join opens the join dialog by hand", async () => {
    invokeMock.mockResolvedValue(null);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const el = await mount({ isFirstLaunch: true });
    await flush();

    findButton(el, /Join Network/)!.click();
    await el.updateComplete;

    expect(joinDialog(el).open).toBe(true);
    expect(joinDialog(el).offeredCode).toBe("");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("with no joining service, Android back closes the create or join menu", async () => {
    invokeMock.mockResolvedValue(null);
    const el = await mount({ isHomePage: true });
    await flush();
    el._showFabMenu = true;
    await el.updateComplete;

    expect(pressBack()).toBe(true);
    expect(el._showFabMenu).toBe(false);
  });
});

describe("network-dashboard — home-page mode", () => {
  const netA = {
    installedAppId: "app-a",
    displayName: "Alpha Net",
    networkSeed: "seed-alpha",
    enabled: true,
    originalDnaHash: dnaHash(1),
  };
  const netB = {
    installedAppId: "app-b",
    displayName: "Beta Net",
    networkSeed: "seed-beta",
    enabled: false,
    originalDnaHash: dnaHash(2),
  };

  it("networks=[] → onboarding flow (not the old inline box); a signal update re-renders into the grid", async () => {
    const el = await mount({ isHomePage: true });
    await flush();
    await el.updateComplete;

    // Option A: the empty state now hosts the onboarding key-flow, replacing the
    // old "No unyt networks joined yet" inline box.
    expect(el.shadowRoot.querySelector(".home-empty-inline")).toBeNull();
    expect(el.shadowRoot.textContent).not.toContain("No unyt networks joined yet");
    expect(el.shadowRoot.querySelector(".network-grid")).toBeNull();
    expect(el.shadowRoot.querySelector(".first-launch-page")).toBeTruthy();

    // SignalWatcher reactivity: pushing networks into the (real) signal re-renders into the grid.
    mockedManager.networks.set([netA]);
    await flush();
    await el.updateComplete;
    expect(el.shadowRoot.querySelector(".first-launch-page")).toBeNull();
    expect(el.shadowRoot.querySelectorAll(".network-card")).toHaveLength(1);
  });

  it("networks=[a] → the joined-list heading reads through copy.ts as 'Value Networks'", async () => {
    mockedManager.networks.set([netA]);
    const el = await mount({ isHomePage: true });

    const heading = el.shadowRoot.querySelector(".home-section-header h2");
    expect(heading).toBeTruthy();
    expect(heading!.textContent).toBe(getCopy("your-unyt-networks"));
    expect(heading!.textContent).not.toBe("Your Unyt Networks");
    expect(heading!.textContent).toContain("Value Networks");
  });

  it("networks=[a,b] → one card per network with name/seed, active + disabled flags", async () => {
    mockedManager.networks.set([netA, netB]);
    mockedManager.activeAppId = "app-a";
    const el = await mount({ isHomePage: true });

    const cards = Array.from(el.shadowRoot.querySelectorAll(".network-card")) as HTMLElement[];
    expect(cards).toHaveLength(2);
    expect(cards[0]!.textContent).toContain("Alpha Net");
    expect(cards[0]!.textContent).toContain("seed-alpha");
    expect(cards[1]!.textContent).toContain("Beta Net");

    // Card for the active app id carries the active class + badge.
    expect(cards[0]!.classList.contains("active")).toBe(true);
    expect(cards[0]!.querySelector(".card-badge-active")).toBeTruthy();
    expect(cards[1]!.classList.contains("active")).toBe(false);
    // Disabled network is greyed out.
    expect(cards[1]!.classList.contains("disabled")).toBe(true);
  });

  it("shows the HoloFuel network logo on a Holo network's card and the Unyt logo on any other", async () => {
    mockedManager.networks.set([
      { ...netA, installedAppId: "app-hf", displayName: "HoloFuel" },
      { ...netA, installedAppId: "app-hh", displayName: "Holo Hosting" },
      netA,
    ]);
    const el = await mount({ isHomePage: true });

    const logos = Array.from(
      el.shadowRoot.querySelectorAll(".network-card .card-icon sl-icon") as NodeListOf<Element>
    ).map(icon => icon.getAttribute("name"));
    expect(logos).toEqual(["holofuel-network-logo", "holofuel-network-logo", "unyt-logo"]);
    for (const logo of logos) expect(iconExists("unyt", logo), `${logo} ships`).toBe(true);
  });

  it("clicking an enabled card dispatches open-network; a disabled card does not", async () => {
    mockedManager.networks.set([netA, netB]);
    const el = await mount({ isHomePage: true });

    const opened: CustomEvent[] = [];
    el.addEventListener("open-network", (e: CustomEvent) => opened.push(e));

    const cards = Array.from(el.shadowRoot.querySelectorAll(".network-card")) as HTMLElement[];
    cards[0]!.click();
    cards[1]!.click();

    expect(opened).toHaveLength(1);
    expect(opened[0]!.detail).toEqual({ installedAppId: "app-a" });
    expect(opened[0]!.composed).toBe(true);
  });

  it("copies a card's network seed and flips the icon to a check (without opening the card)", async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    try {
      mockedManager.networks.set([netA]);
      const el = await mount({ isHomePage: true });

      const opened: CustomEvent[] = [];
      el.addEventListener("open-network", (e: CustomEvent) => opened.push(e));

      const copyBtn = el.shadowRoot.querySelector(".card-seed-copy") as HTMLButtonElement;
      expect(copyBtn).toBeTruthy();
      expect(copyBtn.querySelector("sl-icon")?.getAttribute("name")).toBe("content_copy");

      copyBtn.click();
      await flush();
      await el.updateComplete;

      expect(writeText).toHaveBeenCalledWith("seed-alpha");
      // stopPropagation: copying must not trigger the card's open-network handler.
      expect(opened).toHaveLength(0);
      expect(copyBtn.classList.contains("copied")).toBe(true);
      expect(copyBtn.querySelector("sl-icon")?.getAttribute("name")).toBe("check");
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else delete (navigator as any).clipboard;
    }
  });

  it("leaves the seed icon alone when the clipboard refused the write", async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = vi.fn().mockRejectedValue(new Error("clipboard denied"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    try {
      mockedManager.networks.set([netA]);
      const el = await mount({ isHomePage: true });

      const copyBtn = el.shadowRoot.querySelector(".card-seed-copy") as HTMLButtonElement;
      copyBtn.click();
      await flush();
      await el.updateComplete;

      expect(writeText).toHaveBeenCalledWith("seed-alpha");
      expect(copyBtn.classList.contains("copied")).toBe(false);
      expect(copyBtn.querySelector("sl-icon")?.getAttribute("name")).toBe("content_copy");
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else delete (navigator as any).clipboard;
    }
  });

  it("shows a card's DNA hash, and copies the hash a link names to find that network", async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    try {
      mockedManager.networks.set([netA, netB]);
      const el = await mount({ isHomePage: true });
      const opened: CustomEvent[] = [];
      el.addEventListener("open-network", (e: CustomEvent) => opened.push(e));

      const line = el.shadowRoot.querySelector(".card-dna") as HTMLElement;
      expect(line.textContent!.trim()).toBe(`DNA: ${encodeHashToBase64(netA.originalDnaHash)}`);

      line.click();
      await flush();
      await el.updateComplete;

      expect(opened).toHaveLength(0);
      expect(line.textContent!.trim()).toBe(getCopy("copied"));
      const copied = writeText.mock.calls[0]![0] as string;
      const { networkManager: manager } = await vi.importActual<
        typeof import("../../../services/client/network-manager")
      >("../../../services/client/network-manager");
      manager.networks.set(mockedManager.networks.get());
      expect(manager.findByDnaHash(decodeHashFromBase64(copied))).toBe(netA);
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else delete (navigator as any).clipboard;
    }
  });

  it("renders no disable/enable control on any card (the user-facing action was removed)", async () => {
    // One enabled + one disabled network: neither exposes a disable or enable
    // affordance. Migration is all-or-nothing — there is no strand-a-network path.
    mockedManager.networks.set([netA, netB]);
    const el = await mount({ isHomePage: true });

    const footers = Array.from(el.shadowRoot.querySelectorAll(".card-footer")) as HTMLElement[];
    expect(footers).toHaveLength(2);

    // Every footer holds exactly Share and Remove, and nothing else.
    for (const footer of footers) {
      const footerButtons = footer.querySelectorAll("button");
      expect(footerButtons).toHaveLength(2);
    }

    // No tooltip or button anywhere offers to disable/enable a network.
    const tooltipContents = (
      Array.from(el.shadowRoot.querySelectorAll("sl-tooltip")) as Element[]
    ).map(t => t.getAttribute("content"));
    expect(tooltipContents).not.toContain("Disable network");
    expect(tooltipContents).not.toContain("Enable network");

    const labels = (
      Array.from(el.shadowRoot.querySelectorAll("button")) as HTMLButtonElement[]
    ).map(b => `${b.textContent ?? ""} ${b.getAttribute("title") ?? ""}`);
    expect(labels.some(l => /disable/i.test(l) || /enable/i.test(l))).toBe(false);
  });
});

describe("network-dashboard — removing a network from its card", () => {
  const netA = {
    installedAppId: "app-a",
    displayName: "Alpha Net",
    networkSeed: "seed-alpha",
    enabled: true,
    originalDnaHash: dnaHash(1),
  };
  const netB = {
    installedAppId: "app-b",
    displayName: "Beta Net",
    networkSeed: "seed-beta",
    enabled: true,
    originalDnaHash: dnaHash(2),
  };

  const removeButtons = (el: any): HTMLButtonElement[] =>
    Array.from(el.shadowRoot.querySelectorAll(".card-footer .card-action-btn.danger"));

  const dialog = (el: any): HTMLElement =>
    el.shadowRoot.querySelector(".remove-network-dialog") as HTMLElement;

  const dialogButton = (el: any, variant: string): HTMLElement =>
    dialog(el).querySelector(`sl-button[variant="${variant}"]`) as HTMLElement;

  it("asks before it uninstalls, naming the network, and uninstalls only once confirmed", async () => {
    mockedManager.networks.set([netA]);
    const el = await mount({ isHomePage: true });

    expect(dialog(el).hasAttribute("open")).toBe(false);

    const opened: CustomEvent[] = [];
    el.addEventListener("open-network", (e: CustomEvent) => opened.push(e));

    const remove = removeButtons(el)[0]!;
    expect(remove).toBeTruthy();
    remove.click();
    await el.updateComplete;

    expect(uninstallMock).not.toHaveBeenCalled();
    expect(opened).toHaveLength(0);

    expect(dialog(el).hasAttribute("open")).toBe(true);
    expect(dialog(el).getAttribute("label")).toBe(getCopy("remove-value-network"));
    expect(dialog(el).textContent).toContain("Alpha Net");
    expect(dialog(el).textContent).toContain(getCopy("action-cannot-be-undone"));

    dialogButton(el, "danger").click();
    await flush();
    await el.updateComplete;

    expect(uninstallMock).toHaveBeenCalledWith("app-a");
    expect(dialog(el).hasAttribute("open")).toBe(false);
  });

  it("names the network whose card was clicked, and uninstalls that one", async () => {
    mockedManager.networks.set([netA, netB]);
    const el = await mount({ isHomePage: true });

    removeButtons(el)[1]!.click();
    await el.updateComplete;

    expect(dialog(el).textContent).toContain("Beta Net");
    expect(dialog(el).textContent).not.toContain("Alpha Net");

    dialogButton(el, "danger").click();
    await flush();
    await el.updateComplete;

    expect(uninstallMock).toHaveBeenCalledWith("app-b");
  });

  it("cancelling closes the confirmation and leaves the network installed", async () => {
    mockedManager.networks.set([netA]);
    const el = await mount({ isHomePage: true });

    removeButtons(el)[0]!.click();
    await el.updateComplete;
    dialogButton(el, "default").click();
    await flush();
    await el.updateComplete;

    expect(uninstallMock).not.toHaveBeenCalled();
    expect(dialog(el).hasAttribute("open")).toBe(false);
  });

  it("a refused uninstall holds the confirmation open and says why", async () => {
    uninstallMock.mockRejectedValue(new Error("conductor unreachable"));
    mockedManager.networks.set([netA]);
    const el = await mount({ isHomePage: true });

    removeButtons(el)[0]!.click();
    await el.updateComplete;
    dialogButton(el, "danger").click();
    await flush();
    await el.updateComplete;

    expect(dialog(el).hasAttribute("open")).toBe(true);
    expect(dialog(el).querySelector('[data-testid="remove-network-error"]')!.textContent).toContain(
      "conductor unreachable"
    );
    expect(dialogButton(el, "danger").hasAttribute("disabled")).toBe(false);
  });

  it("refuses to be dismissed while the uninstall is in flight, and allows it once settled", async () => {
    const held = inFlight<void>();
    uninstallMock.mockReturnValue(held.promise);
    mockedManager.networks.set([netA]);
    const el = await mount({ isHomePage: true });

    removeButtons(el)[0]!.click();
    await el.updateComplete;
    dialogButton(el, "danger").click();
    await el.updateComplete;

    expect(requestClose(el, "keyboard").defaultPrevented).toBe(true);

    held.settle(undefined);
    await flush();
    await el.updateComplete;

    expect(requestClose(el, "keyboard").defaultPrevented).toBe(false);
  });

  it("an uninstall that never answers times out rather than sealing the user in the dialog", async () => {
    vi.useFakeTimers();
    try {
      uninstallMock.mockReturnValue(new Promise(() => {}));
      mockedManager.networks.set([netA]);
      const el = await mount({ isHomePage: true });

      removeButtons(el)[0]!.click();
      await el.updateComplete;
      dialogButton(el, "danger").click();
      await el.updateComplete;

      expect(requestClose(el, "keyboard").defaultPrevented).toBe(true);

      await vi.advanceTimersByTimeAsync(30000);
      await el.updateComplete;

      expect(
        dialog(el).querySelector('[data-testid="remove-network-error"]')!.textContent
      ).toContain(getCopy("remove-value-network-timed-out"));
      expect(requestClose(el, "keyboard").defaultPrevented).toBe(false);
      expect(dialogButton(el, "danger").hasAttribute("disabled")).toBe(true);

      dialogButton(el, "danger").click();
      await el.updateComplete;
      expect(uninstallMock).toHaveBeenCalledTimes(1);

      dialogButton(el, "default").click();
      await el.updateComplete;
      removeButtons(el)[0]!.click();
      await el.updateComplete;
      expect(dialogButton(el, "danger").hasAttribute("disabled")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-derives migration mode from the networks the removal left behind", async () => {
    const restore = migrationModeService.state.get();
    const recompute = vi.spyOn(migrationModeService, "recompute");
    try {
      mockedManager.networks.set([netA]);
      const el = await mount({ isHomePage: true });

      removeButtons(el)[0]!.click();
      await el.updateComplete;
      dialogButton(el, "danger").click();
      await flush();
      await el.updateComplete;

      expect(recompute).toHaveBeenCalled();
    } finally {
      recompute.mockRestore();
      migrationModeService.state.set(restore);
    }
  });

  it("does not re-derive migration mode when the removal failed", async () => {
    const restore = migrationModeService.state.get();
    const recompute = vi.spyOn(migrationModeService, "recompute");
    try {
      uninstallMock.mockRejectedValue(new Error("conductor unreachable"));
      mockedManager.networks.set([netA]);
      const el = await mount({ isHomePage: true });

      removeButtons(el)[0]!.click();
      await el.updateComplete;
      dialogButton(el, "danger").click();
      await flush();
      await el.updateComplete;

      expect(recompute).not.toHaveBeenCalled();
    } finally {
      recompute.mockRestore();
      migrationModeService.state.set(restore);
    }
  });

  it("says what a removal costs while the network still has to migrate, and says nothing extra otherwise", async () => {
    const restore = migrationModeService.state.get();
    try {
      mockedManager.networks.set([netA, netB]);
      const el = await mount({ isHomePage: true });

      // Not migrating: only the generic warning.
      removeButtons(el)[0]!.click();
      await el.updateComplete;
      expect(dialog(el).querySelector('[data-testid="remove-network-unmigrated"]')).toBeNull();
      dialogButton(el, "default").click();
      await el.updateComplete;

      // Migrating, this network's chain already closed: removing it costs nothing extra.
      migrationModeService.state.set({ locked: true, allClosed: false, closedAppIds: ["app-a"] });
      removeButtons(el)[0]!.click();
      await el.updateComplete;
      expect(dialog(el).querySelector('[data-testid="remove-network-unmigrated"]')).toBeNull();
      dialogButton(el, "default").click();
      await el.updateComplete;

      // Migrating, this network's chain still open: removing it strands its state.
      removeButtons(el)[1]!.click();
      await el.updateComplete;
      expect(
        dialog(el).querySelector('[data-testid="remove-network-unmigrated"]')!.textContent
      ).toContain(getCopy("remove-value-network-unmigrated"));

      // Offered all the same: a failed join during a migration is the state this exists for.
      expect(dialogButton(el, "danger").hasAttribute("disabled")).toBe(false);
      dialogButton(el, "danger").click();
      await flush();
      await el.updateComplete;
      expect(uninstallMock).toHaveBeenCalledWith("app-b");
    } finally {
      migrationModeService.state.set(restore);
    }
  });
});

describe("network-dashboard: in-app 'Update now'", () => {
  const RELEASE_PAGE = "https://github.com/example/app/releases/tag/v0.93.2";
  const BUILD = { version: "0.93.2", release_url: RELEASE_PAGE };

  it("asks the app to install the named version and stays working while it relaunches", async () => {
    const el = await mount({});
    invokeMock.mockResolvedValue(undefined);
    await el._handleUpdateNow(BUILD);
    expect(invokeMock).toHaveBeenCalledWith("install_update", { version: "0.93.2" });
    expect(openExternalMock).not.toHaveBeenCalled();
    expect(el._updateAttempt).toEqual({ version: "0.93.2", outcome: "working" });
  });

  it("when the install fails, opens that version's release page and says so", async () => {
    const el = await mount({});
    invokeMock.mockRejectedValue({ kind: "failed", message: "no update manifest" });
    await el._handleUpdateNow(BUILD);
    expect(openExternalMock).toHaveBeenCalledWith(RELEASE_PAGE);
    expect(el._buildNoticeText(BUILD)).toBe("Opened the release page for v0.93.2.");
  });

  it("when the update fails its checks, opens nothing and says it was not installed", async () => {
    const el = await mount({});
    invokeMock.mockRejectedValue({ kind: "refused", message: "signed by another key" });
    await el._handleUpdateNow(BUILD);
    expect(openExternalMock).not.toHaveBeenCalled();
    expect(el._buildNoticeText(BUILD)).toBe("v0.93.2 failed its checks and was not installed.");
    // A later version was never tried, so it is simply on offer.
    expect(el._buildNoticeText({ version: "0.93.3" })).toBe("Update available: v0.93.3");
  });

  it("opens no page but that version's tag page, and never claims one opened", async () => {
    for (const release_url of [
      "https://evil.example/releases/tag/v0.93.2",
      "https://github.com/example/app/releases/tag/v0.90.0",
      "https://github.com/example/app/releases/download/v0.90.0/unyt.deb",
      undefined,
    ]) {
      const el = await mount({});
      invokeMock.mockRejectedValue("install_update not found");
      await el._handleUpdateNow({ version: "0.93.2", release_url });
      expect(openExternalMock).not.toHaveBeenCalled();
      expect(el._buildNoticeText(BUILD)).toBe("v0.93.2 could not be installed.");
    }
  });
});

describe("network-dashboard — home-dashboard onboarding key-flow (Option A)", () => {
  it.each([
    ["a key boot just minted", false],
    ["a key that was already on the device", true],
  ])(
    "with %s, the first step is 'Your Agent Key' with Continue, which asks for the backup prompt and advances to Welcome/Join",
    async (_name, hasExistingKey) => {
      (window as any).__TAURI_INTERNALS__ = {};
      // The boot status still reports has_existing_key, and it is true for every release
      // build after the KYC restart; the home dashboard greets everyone the same way.
      // Exercise the real getter path (in Tauri context) rather than the non-Tauri
      // shortcut. ensureAgentKey() is the idempotent reuse of the boot key.
      invokeMock.mockImplementation((cmd: string) =>
        cmd === "get_onboarding_identity"
          ? Promise.resolve({ agent_key: "uhCAk_device_key", has_existing_key: hasExistingKey })
          : Promise.resolve(undefined)
      );
      ensureAgentKeyMock.mockResolvedValue("uhCAk_device_key");
      try {
        const el = await mount({ isHomePage: true });
        await flush();
        await el.updateComplete;
        await flush();
        await el.updateComplete;

        // Unlike the non-Tauri path, the boot key IS surfaced here: both the key chip and
        // the top-right identicon render (a regression dropping them must fail this test).
        expect(el.shadowRoot.querySelector("h2")!.textContent).toContain("Your Agent Key");
        expect(el.shadowRoot.querySelector(".identity-key")).toBeTruthy();
        expect(el.shadowRoot.querySelector(".identity-key")!.getAttribute("title")).toBe(
          "uhCAk_device_key"
        );
        // network-manager primed so the create-key beat's ensureAgentKey() reuses the boot key.
        expect(setSetupDataMock).toHaveBeenCalledWith("uhCAk_device_key");
        expect(backupCheckMock).not.toHaveBeenCalled();

        findButton(el, /^\s*Continue\s*$/)!.click();
        await flush();
        await el.updateComplete;

        // ensureAgentKey() surfaced the (idempotent) boot key; the flow advanced to Welcome/Join.
        expect(ensureAgentKeyMock).toHaveBeenCalledTimes(1);
        expect(backupCheckMock).toHaveBeenCalledTimes(1);
        expect(el.shadowRoot.querySelector("h2")!.textContent).toContain("Welcome");
        expect(findButton(el, /Join Network/)).toBeTruthy();
      } finally {
        delete (window as any).__TAURI_INTERNALS__;
      }
    }
  );

  it("surfaces the current key via the identity chip and updates when it changes", async () => {
    const el = await mount({ isHomePage: true, agentKey: "uhCAk_before" });
    await flush();
    await el.updateComplete;
    expect(el.shadowRoot.querySelector(".identity-key")!.getAttribute("title")).toBe(
      "uhCAk_before"
    );

    el.agentKey = "uhCAk_after";
    await el.updateComplete;
    expect(el.shadowRoot.querySelector(".identity-key")!.getAttribute("title")).toBe("uhCAk_after");
  });

  it("emits onboarding-agent-key so the app shell renders the header identicon in its own slot", async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "get_onboarding_identity"
        ? Promise.resolve({ agent_key: "uhCAk_boot_key", has_existing_key: true })
        : Promise.resolve(undefined)
    );
    const keys: string[] = [];
    try {
      const el: any = document.createElement("network-dashboard");
      el.addEventListener("onboarding-agent-key", (e: any) => keys.push(e.detail.agentKey));
      el.isHomePage = true;
      document.body.appendChild(el);
      await el.updateComplete;
      await flush();
      await el.updateComplete;
      // The resolved boot key is published upward; the empty initial key never dispatches,
      // and the dedup guard (_lastEmittedAgentKey) re-dispatches only on a real change.
      expect(keys).toContain("uhCAk_boot_key");
      expect(keys).not.toContain("");
      expect(keys).toHaveLength(1);
    } finally {
      delete (window as any).__TAURI_INTERNALS__;
    }
  });

  it("scopes the unified neutral-700 overlay to the home dashboard; the transient boot view keeps the base translucent overlay", async () => {
    const home = await mount({ isHomePage: true, onboardingCard: true, agentKey: "uhCAk_x" });
    await flush();
    await home.updateComplete;
    const homeOverlay = home.shadowRoot.querySelector(".translucent-overlay");
    expect(homeOverlay).toBeTruthy();
    expect(homeOverlay!.classList.contains("home-onboarding")).toBe(true);

    const boot = await mount({ isFirstLaunch: true });
    await boot.updateComplete;
    const bootOverlay = boot.shadowRoot.querySelector(".translucent-overlay");
    expect(bootOverlay).toBeTruthy();
    expect(bootOverlay!.classList.contains("home-onboarding")).toBe(false);
  });

  it("hides the create/join FAB on the onboarding start page (onboardingCard), shows it otherwise", async () => {
    const onboarding = await mount({ isHomePage: true, onboardingCard: true });
    await flush();
    await onboarding.updateComplete;
    expect(onboarding.shadowRoot.querySelector(".fab-container")).toBeNull();

    const dashboard = await mount({ isHomePage: true, onboardingCard: false });
    await flush();
    await dashboard.updateComplete;
    expect(dashboard.shadowRoot.querySelector(".fab-container")).toBeTruthy();
  });

  it("fetches the boot key via get_onboarding_identity and shows it on 'Your Agent Key'", async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "get_onboarding_identity"
        ? Promise.resolve({ agent_key: "uhCAk_boot_key", has_existing_key: true })
        : Promise.resolve(undefined)
    );
    try {
      const el = await mount({ isHomePage: true });
      await flush();
      await el.updateComplete;
      await flush();
      await el.updateComplete;

      expect(invokeMock).toHaveBeenCalledWith("get_onboarding_identity");
      expect(el.shadowRoot.textContent).toContain("Your Agent Key");
      expect(el.shadowRoot.querySelector(".identity-key")!.getAttribute("title")).toBe(
        "uhCAk_boot_key"
      );
      // network-manager primed so the join install reuses the same boot identity.
      expect(setSetupDataMock).toHaveBeenCalledWith("uhCAk_boot_key");
    } finally {
      delete (window as any).__TAURI_INTERNALS__;
    }
  });

  it("a networks→empty transition re-fetches the identity and shows its key on 'Your Agent Key'", async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    // Mount WITH a network (grid), then lose the last one on the SAME instance: the
    // dashboard re-resolves the identity on empty-entry rather than keeping stale defaults.
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "get_onboarding_identity"
        ? Promise.resolve({ agent_key: "uhCAk_returning", has_existing_key: true })
        : Promise.resolve(undefined)
    );
    try {
      mockedManager.networks.set([
        {
          installedAppId: "app-a",
          displayName: "Alpha",
          networkSeed: "s",
          enabled: true,
          originalDnaHash: dnaHash(1),
        },
      ]);
      const el = await mount({ isHomePage: true });
      await flush();
      await el.updateComplete;
      expect(el.shadowRoot.querySelector(".network-grid")).toBeTruthy();

      // Last network drops (uninstall / migration pins home on empty) — no remount.
      mockedManager.networks.set([]);
      await flush();
      await el.updateComplete;
      await flush();
      await el.updateComplete;

      expect(invokeMock).toHaveBeenCalledWith("get_onboarding_identity");
      expect(el.shadowRoot.textContent).toContain("Your Agent Key");
      expect(el.shadowRoot.querySelector(".identity-key")!.getAttribute("title")).toBe(
        "uhCAk_returning"
      );
    } finally {
      delete (window as any).__TAURI_INTERNALS__;
    }
  });

  it("getter failure retries under the loading beat, then lands on a Retry affordance (never a permanent spinner); Retry recovers", async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    // The getter rejects: a transient failure must not show "Your Agent Key" without a key.
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "get_onboarding_identity"
        ? Promise.reject(new Error("ipc unavailable"))
        : Promise.resolve(undefined)
    );
    try {
      const el = await mount({ isHomePage: true });
      await el.updateComplete;

      // While the bounded retries run, the neutral loading beat holds.
      expect(el.shadowRoot.querySelector(".onboarding-loading")).toBeTruthy();
      expect(el.shadowRoot.textContent).not.toContain("Your Agent Key");

      // Drive the bounded retries to exhaustion (3 × 300ms).
      await vi.advanceTimersByTimeAsync(2000);
      await el.updateComplete;

      // Terminal state is actionable, not a permanent spinner (the zero-network case
      // has no networks signal to re-trigger the fetch).
      expect(el.shadowRoot.querySelector(".onboarding-loading")).toBeNull();
      expect(findButton(el, /Retry/)).toBeTruthy();
      expect(el.shadowRoot.textContent).not.toContain("Your Agent Key");

      // The getter recovers; Retry re-resolves the identity → "Your Agent Key".
      invokeMock.mockImplementation((cmd: string) =>
        cmd === "get_onboarding_identity"
          ? Promise.resolve({ agent_key: "uhCAk_returning", has_existing_key: true })
          : Promise.resolve(undefined)
      );
      findButton(el, /Retry/)!.click();
      await vi.advanceTimersByTimeAsync(1);
      await el.updateComplete;
      expect(el.shadowRoot.textContent).toContain("Your Agent Key");
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      vi.useRealTimers();
      delete (window as any).__TAURI_INTERNALS__;
    }
  });

  it("empty→grid bounce during a failing fetch clears the retry chain — no retries fire on the grid", async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "get_onboarding_identity"
        ? Promise.reject(new Error("ipc unavailable"))
        : Promise.resolve(undefined)
    );
    const getterCalls = () =>
      invokeMock.mock.calls.filter(c => c[0] === "get_onboarding_identity").length;
    try {
      // Enter empty → the fetch is issued and (on rejection) a retry timer is scheduled.
      const el = await mount({ isHomePage: true });
      await el.updateComplete;
      const before = getterCalls();
      expect(before).toBeGreaterThanOrEqual(1);
      await vi.advanceTimersByTimeAsync(1); // let the first rejection settle + schedule its retry

      // A network appears BEFORE the retry chain finishes → leave the empty state.
      mockedManager.networks.set([
        {
          installedAppId: "app-a",
          displayName: "Alpha",
          networkSeed: "s",
          enabled: true,
          originalDnaHash: dnaHash(1),
        },
      ]);
      await el.updateComplete;
      expect(el.shadowRoot.querySelector(".network-grid")).toBeTruthy();

      // Drain well past the retry window: leaving cleared the timer + bumped the epoch, so
      // NO further get_onboarding_identity invokes fire while the user is on the grid.
      await vi.advanceTimersByTimeAsync(5000);
      expect(getterCalls()).toBe(before);
      expect(el.shadowRoot.querySelector(".network-grid")).toBeTruthy();
      expect(el.shadowRoot.querySelector(".first-launch-page")).toBeNull();
    } finally {
      warnSpy.mockRestore();
      vi.useRealTimers();
      delete (window as any).__TAURI_INTERNALS__;
    }
  });

  it("a fetch still in flight when the empty state is left is dropped (epoch guard) — its result never lands on the grid", async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    let resolveGetter: (v: unknown) => void = () => {};
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "get_onboarding_identity"
        ? new Promise(res => {
            resolveGetter = res;
          })
        : Promise.resolve(undefined)
    );
    try {
      // Mount empty → the fetch is in flight (loading beat), not yet resolved.
      const el = await mount({ isHomePage: true });
      await flush();
      await el.updateComplete;
      expect(el.shadowRoot.querySelector(".onboarding-loading")).toBeTruthy();

      // A network appears → leave the empty state while the fetch is still in flight.
      mockedManager.networks.set([
        {
          installedAppId: "app-a",
          displayName: "Alpha",
          networkSeed: "s",
          enabled: true,
          originalDnaHash: dnaHash(1),
        },
      ]);
      await el.updateComplete;
      expect(el.shadowRoot.querySelector(".network-grid")).toBeTruthy();

      // The now-stale fetch resolves: the epoch guard drops it (no state write), so its
      // identity never routes an onboarding beat onto the grid.
      resolveGetter({ agent_key: "uhCAk_stale", has_existing_key: true });
      await flush();
      await el.updateComplete;

      expect(el.shadowRoot.querySelector(".network-grid")).toBeTruthy();
      expect(el.shadowRoot.querySelector(".first-launch-page")).toBeNull();
      expect(setSetupDataMock).not.toHaveBeenCalledWith("uhCAk_stale");
    } finally {
      delete (window as any).__TAURI_INTERNALS__;
    }
  });

  it("re-entering the empty state after advancing a beat resets to the fresh identity beat (not the stale one)", async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "get_onboarding_identity"
        ? Promise.resolve({ agent_key: "uhCAk_returning", has_existing_key: true })
        : Promise.resolve(undefined)
    );
    try {
      const el = await mount({ isHomePage: true });
      await flush();
      await el.updateComplete;
      expect(el.shadowRoot.textContent).toContain("Your Agent Key");

      // Advance the beat: Continue sets the sticky `_identityConfirmed` and moves on to
      // the generic Welcome/Join screen.
      findButton(el, /^\s*Continue\s*$/)!.click();
      await flush();
      await el.updateComplete;
      expect(el.shadowRoot.textContent).not.toContain("Your Agent Key");
      expect(findButton(el, /Join Network/)).toBeTruthy();

      // Join a network (leave empty) …
      mockedManager.networks.set([
        {
          installedAppId: "app-a",
          displayName: "Alpha",
          networkSeed: "s",
          enabled: true,
          originalDnaHash: dnaHash(1),
        },
      ]);
      await el.updateComplete;
      expect(el.shadowRoot.querySelector(".network-grid")).toBeTruthy();

      // … then uninstall the last one (re-enter empty) on the SAME persistent instance.
      mockedManager.networks.set([]);
      await flush();
      await el.updateComplete;
      await flush();
      await el.updateComplete;

      // The fresh episode reset the sticky beat flag → "Your Agent Key" renders again,
      // NOT the stale "Welcome / Join" screen left over from the earlier episode.
      expect(el.shadowRoot.textContent).toContain("Your Agent Key");
      expect(findButton(el, /^\s*Continue\s*$/)).toBeTruthy();
    } finally {
      delete (window as any).__TAURI_INTERNALS__;
    }
  });

  it("a hung getter (never settles) times out into the retry path → Retry affordance, not a permanent spinner", async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    // The getter HANGS: the promise never settles (backend killed mid-call).
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "get_onboarding_identity" ? new Promise(() => {}) : Promise.resolve(undefined)
    );
    try {
      const el = await mount({ isHomePage: true });
      await el.updateComplete;
      // The getter hasn't answered → still the neutral loading beat.
      expect(el.shadowRoot.querySelector(".onboarding-loading")).toBeTruthy();

      // Advance past the per-attempt timeout × the bounded retries.
      await vi.advanceTimersByTimeAsync(30000);
      await el.updateComplete;

      // A hang is treated as a failure → the actionable Retry affordance, never a
      // permanent spinner.
      expect(el.shadowRoot.querySelector(".onboarding-loading")).toBeNull();
      expect(findButton(el, /Retry/)).toBeTruthy();
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      vi.useRealTimers();
      delete (window as any).__TAURI_INTERNALS__;
    }
  });

  it("a hung create-key IPC times out → the button recovers with an error, not a permanently stuck 'Setting up…'", async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    vi.useFakeTimers();
    // Boot primes NO key (clean install: empty agent_key, has_existing_key=false) → the
    // create-key beat, and ensureAgentKey() makes the real GENERATE_AGENT_KEY IPC — which
    // HANGS here (never settles).
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "get_onboarding_identity"
        ? Promise.resolve({ agent_key: "", has_existing_key: false })
        : Promise.resolve(undefined)
    );
    ensureAgentKeyMock.mockImplementation(() => new Promise(() => {}));
    try {
      const el = await mount({ isHomePage: true });
      await vi.advanceTimersByTimeAsync(1); // flush the (resolved) getter
      await el.updateComplete;
      expect(el.shadowRoot.querySelector("h2")!.textContent).toContain("Your Agent Key");

      // Click → the button enters the disabled "Setting up…" state while the IPC is in flight.
      findButton(el, /^\s*Continue\s*$/)!.click();
      await el.updateComplete;
      expect(findButton(el, /Setting up…/)?.disabled).toBe(true);

      // The IPC hangs; advance past the timeout → it rejects into the catch/finally.
      await vi.advanceTimersByTimeAsync(6000);
      await el.updateComplete;

      // The button recovered (no longer a stuck "Setting up…") and an error is shown, so the
      // user can retry create-key.
      expect(findButton(el, /Setting up…/)).toBeUndefined();
      expect(findButton(el, /^\s*Continue\s*$/)?.disabled).toBe(false);
      // What it says is copy, not the Error the timeout builds from the IPC command's name.
      const shown = el.shadowRoot.querySelector(".error-msg")!.textContent!.trim();
      expect(shown).toBe(getCopy("identity-key-setup-timed-out"));
      expect(shown).not.toContain("ensureAgentKey");
    } finally {
      vi.useRealTimers();
      delete (window as any).__TAURI_INTERNALS__;
    }
  });
});

describe("network-dashboard: a join the app was closed during", () => {
  const record = {
    agentKey: "uhCAk_recorded_agent",
    joiningServiceUrl: "https://join.test",
    joiningCode: encodeNetworkJoiningInfo({
      originalDnaHash: new Uint8Array(39).fill(7),
      name: "alpha-net",
      networkSeed: "seed-1",
      properties: {},
      joiningServiceUrl: "https://join.test",
    }),
  };

  beforeEach(() => {
    localStorage.setItem("unyt-pending-join", JSON.stringify(record));
    // Holds every request, so the reopened dialog's resume never settles.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {}))
    );
  });

  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("reopens the join dialog on the home dashboard once the installed list is known", async () => {
    const el = await mount({ isHomePage: true });
    expect(joinDialog(el).open).toBe(false);

    mockedManager.networksKnown = true;
    mockedManager.networks.set([]);
    await flush();
    await el.updateComplete;

    expect(joinDialog(el).open).toBe(true);
  });

  it("stays shut once the person closes it", async () => {
    mockedManager.networksKnown = true;
    const el = await mount({ isHomePage: true });
    joinDialog(el).dispatchEvent(new CustomEvent("close"));
    await el.updateComplete;
    mockedManager.networks.set([]);
    await flush();
    await el.updateComplete;

    expect(joinDialog(el).open).toBe(false);
  });

  it("leaves a join the person started here for the next start once they close it", async () => {
    localStorage.removeItem("unyt-pending-join");
    mockedManager.networksKnown = true;
    mockedManager.networks.set([
      {
        installedAppId: "app-a",
        displayName: "Alpha Net",
        networkSeed: "seed-a",
        enabled: true,
        originalDnaHash: dnaHash(1),
      },
    ]);
    const el = await mount({ isHomePage: true });
    await flush();
    await el.updateComplete;
    findButton(el, /Join Network/)!.click();
    await el.updateComplete;
    localStorage.setItem("unyt-pending-join", JSON.stringify(record));

    joinDialog(el).dispatchEvent(new CustomEvent("close"));
    await flush();
    await el.updateComplete;

    expect(joinDialog(el).open).toBe(false);
  });
});

describe("network-dashboard: the join code offer", () => {
  const JOIN_URL = "https://join.test";
  const INFO = {
    happ: { id: "unyt", name: "Unyt" },
    network_name: "HoloFuel",
    auth_methods: ["email_code"],
    roles: {
      alliance: {
        dna_hash: encodeHashToBase64(new Uint8Array([0x84, 0x2d, 0x24, ...Array(36).fill(5)])),
        dna_modifiers: { network_seed: "seed-holofuel", properties: {} },
      },
    },
  };
  const OFFER = joinCodeFromInfo(INFO as any, JOIN_URL);
  const field = (el: any) =>
    joinDialog(el).shadowRoot.querySelector("textarea") as HTMLTextAreaElement | null;
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  let joiningUrl: string | null;
  let identity: Promise<unknown>;
  let fetchMock: ReturnType<typeof vi.fn>;

  async function settleRequests(el: any) {
    for (let i = 0; i < 4; i++) {
      await flush();
      await el.updateComplete;
    }
  }

  function answerNoNetwork() {
    mockedManager.networksKnown = true;
    mockedManager.startFoundNoNetwork = true;
    mockedManager.networks.set([]);
  }

  async function startFindingNoNetwork(): Promise<any> {
    answerNoNetwork();
    const el = await mount({ isHomePage: true, onboardingCard: true });
    await settleRequests(el);
    return el;
  }

  beforeEach(() => {
    (window as any).__TAURI_INTERNALS__ = {};
    joiningUrl = JOIN_URL;
    identity = Promise.resolve({ agent_key: "uhCAk_boot_key", has_existing_key: true });
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "get_onboarding_identity") return identity;
      if (cmd === "get_joining_service_url") return Promise.resolve(joiningUrl);
      return Promise.resolve(undefined);
    });
    fetchMock = vi.fn(async () => reply(INFO));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    delete (window as any).__TAURI_INTERNALS__;
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.mocked(console.warn).mockRestore();
  });

  it("opens the join dialog by itself on the offered code once the start found no network and the identity loads, and installs nothing", async () => {
    let loadIdentity!: (id: unknown) => void;
    identity = new Promise(resolve => (loadIdentity = resolve));
    const el = await mount({ isHomePage: true, onboardingCard: true });
    await settleRequests(el);
    answerNoNetwork();
    await settleRequests(el);
    expect(joinDialog(el).open).toBe(false);

    loadIdentity({ agent_key: "uhCAk_boot_key", has_existing_key: true });
    await settleRequests(el);

    expect(joinDialog(el).open).toBe(true);
    expect(field(el)!.value).toBe(OFFER);
    expect(joinDialog(el).shadowRoot.querySelector(".preview-card")).not.toBeNull();
    expect(el.shadowRoot.textContent).toContain("Your Agent Key");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`${JOIN_URL}/v1/info`]);
    expect(invokeMock.mock.calls.map(([cmd]) => cmd)).not.toContain("install_network_app");
  });

  it.each<[string, () => void]>([
    ["open mode", () => (joiningUrl = null)],
    ["a failed read", () => fetchMock.mockResolvedValue(reply({}, 503))],
    ["a start that found a network", () => (mockedManager.startFoundNoNetwork = false)],
  ])("stays shut in %s", async (_case, arrange) => {
    mockedManager.networksKnown = true;
    mockedManager.startFoundNoNetwork = true;
    arrange();
    const el = await mount({ isHomePage: true, onboardingCard: true });
    await settleRequests(el);

    expect(joinDialog(el).open).toBe(false);
  });

  it("leaves a join waiting to resume on its own record", async () => {
    localStorage.setItem(
      "unyt-pending-join",
      JSON.stringify({
        agentKey: "uhCAk_boot_key",
        joiningServiceUrl: "https://resume.test",
        joiningCode: encodeNetworkJoiningInfo({
          originalDnaHash: new Uint8Array(39).fill(7),
          name: "alpha-net",
          networkSeed: "seed-1",
          properties: {},
          joiningServiceUrl: "https://resume.test",
        }),
      })
    );
    fetchMock.mockImplementation(async (url: string) =>
      url.startsWith(JOIN_URL) ? reply(INFO) : new Promise(() => {})
    );
    const el = await startFindingNoNetwork();

    expect(joinDialog(el).shadowRoot.querySelector("joining-view")?.resume).toBe(true);
    joinDialog(el).dispatchEvent(new CustomEvent("close"));
    await settleRequests(el);
    expect(joinDialog(el).open).toBe(false);
  });

  it("once closed, stays shut for the rest of the start", async () => {
    const first = await startFindingNoNetwork();
    expect(joinDialog(first).open).toBe(true);
    joinDialog(first).dispatchEvent(new CustomEvent("close"));
    first.remove();

    const second = await mount({ isHomePage: true, onboardingCard: true });
    await settleRequests(second);

    expect(joinDialog(second).open).toBe(false);
  });

  it("offers nothing before the device answers", async () => {
    const el = await mount({ isHomePage: true, onboardingCard: true });
    await settleRequests(el);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("on the boot view's Welcome screen, Join opens the dialog on the offered code", async () => {
    const el = await mount({ isFirstLaunch: true });
    findButton(el, /Join Network/)!.click();
    await settleRequests(el);

    expect(field(el)!.value).toBe(OFFER);
  });

  it("with no code to offer, Join says the join failed and reads again on the next try", async () => {
    fetchMock.mockResolvedValue(reply({}, 503));
    const el = await startFindingNoNetwork();
    findButton(el, /^\s*Continue\s*$/)!.click();
    await settleRequests(el);
    findButton(el, /Join Network/)!.click();
    await settleRequests(el);

    expect(joinDialog(el).open).toBe(false);
    expect(el.shadowRoot.querySelector(".error-msg")!.textContent).toBe(
      getCopy("join-network-failed", "en-US")
    );
    expect(findButton(el, /Join Network/)!.disabled).toBe(false);

    fetchMock.mockResolvedValue(reply(INFO));
    findButton(el, /Join Network/)!.click();
    await settleRequests(el);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(field(el)!.value).toBe(OFFER);
  });
});
