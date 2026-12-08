import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { enqueueZomeCallMock } = vi.hoisted(() => ({ enqueueZomeCallMock: vi.fn() }));

vi.mock("../../../services/client/connection-service", () => ({
  connectionService: { enqueueZomeCall: enqueueZomeCallMock },
}));

import "../troubleshooting-tools";

const SIGNATURE = new Uint8Array(64).map((_, i) => i);

async function mount(): Promise<any> {
  const el: any = document.createElement("troubleshooting-tools");
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function button(el: any, label: string): HTMLElement {
  const found = [...el.shadowRoot.querySelectorAll("sl-button")].find(
    (b: HTMLElement) => b.textContent?.trim() === label
  );
  expect(found, `a "${label}" button`).toBeTruthy();
  return found as HTMLElement;
}

async function signJson(el: any, text: string): Promise<void> {
  const field = el.shadowRoot.querySelector("#signPayload");
  field.value = text;
  field.dispatchEvent(new Event("input"));
  button(el, "Sign JSON").click();
  await vi.waitFor(() => expect(el.shadowRoot.textContent).toContain("Sign JSON Result"));
}

function signResult(el: any): Element {
  return [...el.shadowRoot.querySelectorAll(".result-section")].find(section =>
    section.textContent.includes("Sign JSON Result")
  );
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  enqueueZomeCallMock.mockReset().mockResolvedValue(SIGNATURE);
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("troubleshooting-tools signing", () => {
  it("signs a JSON payload as the value it parses to, and shows the signature", async () => {
    const el = await mount();

    await signJson(el, '{"unytAgentKey":"uhCAk","timestamp":1}');

    expect(enqueueZomeCallMock).toHaveBeenCalledTimes(1);
    expect(enqueueZomeCallMock).toHaveBeenCalledWith(
      expect.objectContaining({
        zome_name: "transactor",
        fn_name: "sign",
        payload: { unytAgentKey: "uhCAk", timestamp: 1 },
      })
    );
    const result = signResult(el);
    expect(result.classList.contains("success")).toBe(true);
    expect(result.querySelector(".result-content")!.textContent).toContain('"63": 63');
  });

  it("signs text that is not JSON as a string value", async () => {
    const el = await mount();

    await signJson(el, "hello");

    expect(enqueueZomeCallMock).toHaveBeenCalledWith(
      expect.objectContaining({ fn_name: "sign", payload: "hello" })
    );
  });

  it("shows the error when signing fails", async () => {
    enqueueZomeCallMock.mockRejectedValue(new Error("sign refused"));
    const el = await mount();

    await signJson(el, "hello");

    const result = signResult(el);
    expect(result.classList.contains("error")).toBe(true);
    expect(result.textContent).toContain("Error: sign refused");
  });

  it("offers no way to sign raw bytes", async () => {
    const el = await mount();

    expect(el.shadowRoot.textContent).not.toMatch(/sign raw/i);
    expect(el.shadowRoot.querySelector("#signRawPayload")).toBeNull();
  });
});
