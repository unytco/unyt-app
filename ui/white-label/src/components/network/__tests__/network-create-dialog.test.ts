import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { pressBack } from "../../../__test-utils__/back-press";

vi.mock("../../../utils/platform", async importOriginal => ({
  ...(await importOriginal<object>()),
  onBackPress: (await import("../../../__test-utils__/back-press")).onBackPress,
}));

/**
 * Component tests for <network-create-dialog> (happy-dom).
 * The element self-registers via `@customElement` on import; the real
 * <joining-view> is pulled in transitively (its services are mocked below).
 * network-manager / joining-service are mocked so the dialog exercises its
 * form validation, seed generation, lock overlay, joining hand-off and error
 * surfacing without a Tauri backend.
 */

const { installAppMock, checkJoiningAuthMock, joiningServiceMock, nanoidMock } = vi.hoisted(() => {
  let seedCounter = 0;
  return {
    installAppMock: vi.fn(),
    checkJoiningAuthMock: vi.fn(),
    // Minimal stand-in for the JoiningService singleton: enough for the real
    // <joining-view> to mount in its embedded "loading" state.
    joiningServiceMock: {
      state: { get: () => ({ phase: "idle" as const }), set: vi.fn() },
      reset: vi.fn(),
      restore: vi.fn(() => null),
      fetchInfo: vi.fn(),
      stopPolling: vi.fn(),
      startPolling: vi.fn(),
      updatePhase: vi.fn(),
      startJoin: vi.fn(),
      verifyChallenge: vi.fn(),
      fetchProvision: vi.fn(),
    },
    // Deterministic seeds: test-seed-1, test-seed-2, ... (real nanoid is random).
    nanoidMock: vi.fn((_size?: number) => `test-seed-${++seedCounter}`),
  };
});

vi.mock("nanoid", () => ({ nanoid: nanoidMock }));

const { saveJoinEmailMock } = vi.hoisted(() => ({ saveJoinEmailMock: vi.fn() }));
vi.mock("../../../services/voucher-service", async importActual => ({
  ...(await importActual<typeof import("../../../services/voucher-service")>()),
  saveJoinEmail: saveJoinEmailMock,
}));

vi.mock("../../../services/client/network-manager", () => ({
  networkManager: {
    installApp: installAppMock,
    checkJoiningAuth: checkJoiningAuthMock,
    agentKey: "uhCAk_test_agent",
  },
}));

vi.mock("../../../services/client/joining-service", () => ({
  joiningService: joiningServiceMock,
  JoiningServiceError: class JoiningServiceError extends Error {
    constructor(
      message: string,
      public status = 0,
      public body: unknown = undefined
    ) {
      super(message);
    }
  },
}));

import "../network-create-dialog";

const INSTALL_RESULT = { installed_app_id: "unyt-net-1", port: 1234, token: [1, 2, 3] };

function flush(): Promise<void> {
  return new Promise(r => setTimeout(r, 0));
}

const mounted: any[] = [];

async function mountDialog(opts: { disabled?: boolean } = {}): Promise<any> {
  const el: any = document.createElement("network-create-dialog");
  if (opts.disabled) el.disabled = true;
  el.open = true;
  document.body.appendChild(el);
  await el.updateComplete;
  mounted.push(el);
  return el;
}

function fieldInput(el: any, label: string): HTMLInputElement {
  const fields = Array.from(el.shadowRoot.querySelectorAll(".form-field")) as HTMLElement[];
  const field = fields.find(f => (f.querySelector("label")?.textContent ?? "").includes(label));
  if (!field) throw new Error(`No form field labeled "${label}"`);
  return field.querySelector("input") as HTMLInputElement;
}

function setInput(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
}

function createButton(el: any): HTMLButtonElement {
  return el.shadowRoot.querySelector(".btn.primary") as HTMLButtonElement;
}

async function clickCreate(el: any): Promise<void> {
  createButton(el).click();
  await flush();
  await el.updateComplete;
}

describe("network-create-dialog (component)", () => {
  beforeEach(() => {
    installAppMock.mockReset().mockResolvedValue(INSTALL_RESULT);
    saveJoinEmailMock.mockReset().mockResolvedValue(undefined);
    checkJoiningAuthMock.mockReset().mockResolvedValue({ needsInteractiveAuth: false });
    joiningServiceMock.reset.mockReset();
    joiningServiceMock.fetchInfo.mockReset().mockResolvedValue({ auth_methods: ["open"] });
    nanoidMock.mockClear();
  });

  afterEach(async () => {
    // disconnectedCallback now detaches the window keydown listener, but closing
    // first keeps the teardown explicit.
    for (const el of mounted.splice(0)) {
      el.open = false;
      await el.updateComplete;
    }
    document.body.innerHTML = "";
    vi.unstubAllEnvs();
  });

  // -- validation -----------------------------------------------------------

  it("closes on Android back", async () => {
    const el = await mountDialog();
    const closed = vi.fn();
    el.addEventListener("close", closed);

    expect(pressBack()).toBe(true);
    expect(closed).toHaveBeenCalledOnce();
  });

  it("empty name: shows the validation error and never calls the backend", async () => {
    const el = await mountDialog();
    await clickCreate(el);

    expect(el.shadowRoot.textContent).toContain("Network name is required");
    expect(checkJoiningAuthMock).not.toHaveBeenCalled();
    expect(installAppMock).not.toHaveBeenCalled();
  });

  it("whitespace-only name: rejected the same as empty", async () => {
    const el = await mountDialog();
    setInput(fieldInput(el, "Network Name"), "   ");
    await clickCreate(el);

    expect(el.shadowRoot.textContent).toContain("Network name is required");
    expect(installAppMock).not.toHaveBeenCalled();
  });

  // -- happy path -----------------------------------------------------------

  it("valid name: installs with (trimmed name, seed, {}, undefined, undefined), emits network-created and resets the form", async () => {
    const el = await mountDialog();
    const seedBefore = fieldInput(el, "Network Seed").value;

    const created: CustomEvent[] = [];
    el.addEventListener("network-created", (e: CustomEvent) => created.push(e));

    setInput(fieldInput(el, "Network Name"), "  My Network  ");
    await clickCreate(el);

    expect(checkJoiningAuthMock).toHaveBeenCalledWith(undefined);
    expect(installAppMock).toHaveBeenCalledTimes(1);
    expect(installAppMock).toHaveBeenCalledWith("My Network", seedBefore, {}, undefined, undefined);

    expect(created).toHaveLength(1);
    expect(created[0]!.detail).toBe(INSTALL_RESULT);
    expect(created[0]!.composed).toBe(true);

    // _resetForm: name cleared, a fresh seed generated.
    expect(fieldInput(el, "Network Name").value).toBe("");
    expect(fieldInput(el, "Network Seed").value).not.toBe(seedBefore);
  });

  it("optional fields are trimmed into properties and the joining URL reaches every call", async () => {
    const el = await mountDialog();
    const seed = fieldInput(el, "Network Seed").value;

    setInput(fieldInput(el, "Network Name"), "Alliance");
    setInput(fieldInput(el, "Progenitor Public Key"), "  uhCAk_prog  ");
    setInput(fieldInput(el, "Joining Server Signer"), "  uhCAk_signer  ");
    setInput(fieldInput(el, "Joining Service URL"), "  https://join.example.com  ");
    await clickCreate(el);

    expect(checkJoiningAuthMock).toHaveBeenCalledWith("https://join.example.com");
    expect(installAppMock).toHaveBeenCalledWith(
      "Alliance",
      seed,
      { joining_server_signer: "uhCAk_signer", progenitor_pubkey: "uhCAk_prog" },
      undefined,
      "https://join.example.com"
    );
    expect(saveJoinEmailMock).toHaveBeenCalledWith("unyt-net-1", "https://join.example.com");
  });

  // -- network seed ---------------------------------------------------------

  it("seed is auto-populated from nanoid(21) when the dialog opens", async () => {
    const el = await mountDialog();
    const seedInput = fieldInput(el, "Network Seed");

    expect(seedInput.value).toMatch(/^test-seed-\d+$/);
    expect(nanoidMock).toHaveBeenCalledWith(21);
  });

  it("Regenerate produces a different seed and updates the input", async () => {
    const el = await mountDialog();
    const before = fieldInput(el, "Network Seed").value;

    (el.shadowRoot.querySelector(".regenerate-link") as HTMLElement).click();
    await el.updateComplete;

    const after = fieldInput(el, "Network Seed").value;
    expect(after).not.toBe(before);
    expect(after).toMatch(/^test-seed-\d+$/);
    expect(nanoidMock).toHaveBeenLastCalledWith(21);
  });

  // -- locked "coming soon" state ------------------------------------------

  it("disabled && not unlocked: renders the Feature Coming Soon overlay", async () => {
    const el = await mountDialog({ disabled: true });

    const overlay = el.shadowRoot.querySelector(".locked-overlay");
    expect(overlay).toBeTruthy();
    expect(overlay!.textContent).toContain("Feature Coming Soon");
  });

  it("Ctrl+Shift+L on window unlocks; Ctrl+L alone does not", async () => {
    const el = await mountDialog({ disabled: true });

    // Wrong combo (no shift) — stays locked.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "L", ctrlKey: true }));
    await el.updateComplete;
    expect(el.shadowRoot.querySelector(".locked-overlay")).toBeTruthy();

    // The listener is attached to window when `open` flips true.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "L", ctrlKey: true, shiftKey: true }));
    await el.updateComplete;
    expect(el.shadowRoot.querySelector(".locked-overlay")).toBeNull();
  });

  it("Ctrl+Shift+L leaves it locked without the developer features", async () => {
    vi.stubEnv("VITE_DEV_FEATURES_ENABLED", "false");
    const el = await mountDialog({ disabled: true });

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "L", ctrlKey: true, shiftKey: true }));
    await el.updateComplete;
    expect(el.shadowRoot.querySelector(".locked-overlay")).toBeTruthy();
  });

  it("re-opening resets the unlock and re-arms the window listener", async () => {
    const el = await mountDialog({ disabled: true });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "L", ctrlKey: true, shiftKey: true }));
    await el.updateComplete;
    expect(el.shadowRoot.querySelector(".locked-overlay")).toBeNull();

    el.open = false;
    await el.updateComplete;
    el.open = true;
    // `_unlocked` is now reset in willUpdate() (BEFORE render), so the very first
    // re-open frame renders locked — no stale unlocked flash, no second update.
    await el.updateComplete;
    expect(el.shadowRoot.querySelector(".locked-overlay")).toBeTruthy();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "L", ctrlKey: true, shiftKey: true }));
    await el.updateComplete;
    expect(el.shadowRoot.querySelector(".locked-overlay")).toBeNull();
  });

  it("removes the window keydown listener on disconnect (no leak when unmounted while open)", async () => {
    const el = await mountDialog({ disabled: true });
    el.remove(); // unmount while still open
    await el.updateComplete;

    // The listener is gone, so a global Ctrl+Shift+L no longer flips _unlocked.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "L", ctrlKey: true, shiftKey: true }));
    expect((el as any)._unlocked).toBe(false);
  });

  // -- joining phase --------------------------------------------------------

  it("needsInteractiveAuth=true shows the joining phase, then installs the handed provision and saves the join's email", async () => {
    checkJoiningAuthMock.mockResolvedValue({ needsInteractiveAuth: true });
    const el = await mountDialog();

    setInput(fieldInput(el, "Network Name"), "Gated Net");
    setInput(fieldInput(el, "Joining Service URL"), "https://join.example.com");
    await clickCreate(el);

    expect(installAppMock).not.toHaveBeenCalled();
    expect(el.shadowRoot.textContent).toContain("Verification Required");
    expect(el.shadowRoot.textContent).toContain('"Gated Net"');

    // The real embedded <joining-view> is mounted and wired to the (mocked) service.
    const jv: any = el.shadowRoot.querySelector("joining-view");
    expect(jv).toBeTruthy();
    expect(jv.embedded).toBe(true);
    expect(jv.agentKey).toBe("uhCAk_test_agent");
    expect(jv.joiningServiceUrl).toBe("https://join.example.com");
    expect(joiningServiceMock.reset).toHaveBeenCalled();
    expect(joiningServiceMock.fetchInfo).toHaveBeenCalledWith("https://join.example.com");

    // Not stuck submitting while the user completes verification.
    expect(el._isSubmitting).toBe(false);

    jv.dispatchEvent(new CustomEvent("joining-provision-ready", { detail: { provision: {} } }));
    await flush();
    expect(installAppMock).toHaveBeenCalledTimes(1);
    expect(saveJoinEmailMock).toHaveBeenCalledWith("unyt-net-1", "https://join.example.com");
  });

  // -- install failure ------------------------------------------------------

  it("installApp rejection surfaces the message and leaves the form usable", async () => {
    installAppMock.mockRejectedValue(new Error("conductor exploded"));
    const el = await mountDialog();

    const created: CustomEvent[] = [];
    el.addEventListener("network-created", (e: CustomEvent) => created.push(e));

    setInput(fieldInput(el, "Network Name"), "Doomed");
    await clickCreate(el);

    const errorMsg = el.shadowRoot.querySelector(".error-msg");
    expect(errorMsg).toBeTruthy();
    expect(errorMsg!.textContent).toContain("conductor exploded");
    expect(created).toHaveLength(0);

    // Not stuck in the submitting state: button re-enabled with its idle label.
    const btn = createButton(el);
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toContain("Create Network");
    expect(btn.textContent).not.toContain("Creating...");

    // Form values survive a failure (no reset), so the user can retry.
    expect(fieldInput(el, "Network Name").value).toBe("Doomed");
  });

  it("a rejection without a message falls back to the generic error", async () => {
    installAppMock.mockRejectedValue({});
    const el = await mountDialog();

    setInput(fieldInput(el, "Network Name"), "Doomed");
    await clickCreate(el);

    expect(el.shadowRoot.querySelector(".error-msg")!.textContent).toContain(
      "Failed to create network"
    );
    expect(createButton(el).disabled).toBe(false);
  });
});
