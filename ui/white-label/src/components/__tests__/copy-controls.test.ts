import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * One case per copy control that mounts without a conductor: click the rendered
 * button, not the handler, so a deleted `@click` fails here. Each control must confirm
 * a copy the clipboard took, and say out loud that one it refused did not happen.
 */

const { copyToClipboardMock, showToastMock } = vi.hoisted(() => ({
  copyToClipboardMock: vi.fn(async (_text: string, _context?: string) => true),
  showToastMock: vi.fn(),
}));

vi.mock("../../utils/clipboard", () => ({ copyToClipboard: copyToClipboardMock }));

/** Whether each control reports a failure is this file's question; that the toast then
 * displays is proven against the real Shoelace component in the controller's own test. */
vi.mock("../../utils/toast", () => ({ showToast: showToastMock, escapeHtml: (s: string) => s }));

vi.mock("../../services/client/network-manager", () => ({
  networkManager: { generateJoiningCode: vi.fn(async () => "join-code-alpha") },
}));

import { networkManager } from "../../services/client/network-manager";

import { encode } from "@msgpack/msgpack";
import "../dev/build-ui/unyt-code-block";
import "../error-message";
import "../identicon/identicon-component";
import "../network/network-share-dialog";
import "../prototype/data-record-card";
import { getCopy } from "../../copy/copy";
import { settle } from "../../__test-utils__/settle";

const CONFIRMATION = getCopy("copied");
const FAILURE = getCopy("copy-failed");

/** What the control last asked to be shown, or undefined when it asked for nothing. */
function lastToast(): { variant?: string; message?: string } | undefined {
  const calls = showToastMock.mock.calls;
  return calls.length ? calls[calls.length - 1]![0] : undefined;
}

/** happy-dom ships no canvas raster, and the identicon paints its avatar on one. */
function stubCanvas(): void {
  const context = new Proxy({} as CanvasRenderingContext2D, {
    get: () => () => undefined,
    set: () => true,
  });
  (HTMLCanvasElement.prototype as any).getContext = () => context;
}

/** The rendered root of a control, whether it renders in place or through a portal. */
function rootOf(el: any): ParentNode {
  return el.shadowRoot ?? el;
}

async function mount(tag: string, props: Record<string, unknown> = {}): Promise<any> {
  const el: any = document.createElement(tag);
  Object.assign(el, props);
  document.body.appendChild(el);
  await settle(el);
  return el;
}

/**
 * Each control: how to put it on screen, which element the user clicks, and what
 * on screen says the copy was confirmed.
 */
interface Control {
  name: string;
  text: string;
  mount: () => Promise<any>;
  button: (el: any) => HTMLElement;
  confirmed: (el: any) => boolean;
}

const CONTROLS: Control[] = [
  {
    name: "the error banner's copy button",
    text: "Error: the conductor refused\n  at nowhere",
    mount: () => mount("error-message", { toastMessage: ["Failed", CONTROLS[0]!.text] }),
    button: () =>
      document
        .getElementById("unyt-error-message-portal")!
        .querySelector("sl-icon-button") as HTMLElement,
    confirmed: () =>
      (document.getElementById("unyt-error-message-portal")?.textContent ?? "").includes(
        CONFIRMATION
      ),
  },
  {
    name: "a code block's copy button",
    text: '{ "schema": true }',
    mount: () =>
      mount("unyt-code-block", {
        headerTitle: "Input Signature",
        getCopyValue: () => '{ "schema": true }',
      }),
    button: el => rootOf(el).querySelector(".copy-btn") as HTMLElement,
    confirmed: el =>
      rootOf(el).querySelector(".copy-btn svg polyline") !== null &&
      rootOf(el).querySelector(".copy-btn")?.getAttribute("title") === CONFIRMATION,
  },
  {
    name: "an identicon copying the agent key it draws",
    text: "uhCAkAGENTKEY",
    mount: () => mount("identicon-component", { pubkey: "uhCAkAGENTKEY" }),
    button: el => rootOf(el).querySelector("canvas") as unknown as HTMLElement,
    confirmed: el => rootOf(el).querySelector(".checkmark") !== null,
  },
  {
    name: "a data record's preview copy button",
    text: JSON.stringify({ hello: "world" }, null, 2),
    mount: () =>
      mount("data-blob-card", {
        dataBlob: {
          id: "uhCkRECORD",
          timestamp: 0,
          author: "uhCAkAUTHOR",
          data: {
            version: "1",
            data: Array.from(encode({ hello: "world" })),
            doc_def_hash: null,
            tags: [],
            permissions: {},
          },
        },
      }),
    button: el => rootOf(el).querySelector('[data-testid="copy-preview-json"]') as HTMLElement,
    confirmed: el =>
      rootOf(el)
        .querySelector('[data-testid="copy-preview-json"] sl-icon')
        ?.getAttribute("name") === "check",
  },
  {
    name: "a data record's decoded-JSON copy button",
    text: JSON.stringify({ hello: "world" }, null, 2),
    mount: async () => {
      const el = await mount("data-blob-card", {
        dataBlob: {
          id: "uhCkRECORD",
          timestamp: 0,
          author: "uhCAkAUTHOR",
          data: {
            version: "1",
            data: Array.from(encode({ hello: "world" })),
            doc_def_hash: null,
            tags: [],
            permissions: {},
          },
        },
      });
      el.showDetails = true;
      await settle(el);
      return el;
    },
    button: el => rootOf(el).querySelector('[data-testid="copy-decoded-json"]') as HTMLElement,
    confirmed: el =>
      rootOf(el)
        .querySelector('[data-testid="copy-decoded-json"] sl-icon')
        ?.getAttribute("name") === "check",
  },
  {
    name: "the share dialog's copy code button",
    text: "join-code-alpha",
    mount: async () => {
      const el = await mount("network-share-dialog", {
        open: true,
        network: { displayName: "Alpha", installedAppId: "app-a" },
      });
      await el._generateCode();
      await settle(el);
      return el;
    },
    button: el => rootOf(el).querySelector(".btn.primary") as HTMLElement,
    confirmed: el =>
      (rootOf(el).querySelector(".btn.primary") as HTMLElement).classList.contains("copied"),
  },
];

beforeEach(() => {
  stubCanvas();
  showToastMock.mockReset();
  copyToClipboardMock.mockReset().mockResolvedValue(true);
  (networkManager.generateJoiningCode as any).mockReset().mockResolvedValue("join-code-alpha");
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe.each(CONTROLS)("$name", control => {
  it("confirms the copy the clipboard took, and raises nothing", async () => {
    const el = await control.mount();

    expect(control.confirmed(el)).toBe(false);
    control.button(el).click();
    await settle(el);

    expect(copyToClipboardMock).toHaveBeenCalledWith(control.text, expect.any(String));
    expect(control.confirmed(el)).toBe(true);
    expect(showToastMock).not.toHaveBeenCalled();
  });

  it("says the copy did not happen when the clipboard refused it", async () => {
    copyToClipboardMock.mockResolvedValue(false);
    const el = await control.mount();

    control.button(el).click();
    await settle(el);

    expect(copyToClipboardMock).toHaveBeenCalled();
    expect(control.confirmed(el)).toBe(false);
    expect(lastToast()?.message).toBe(FAILURE);
    expect(lastToast()?.variant).toBe("danger");
  });

  it("says the copy did not happen when the write threw", async () => {
    copyToClipboardMock.mockRejectedValue(new Error("clipboard denied"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const el = await control.mount();

    control.button(el).click();
    await settle(el);

    expect(control.confirmed(el)).toBe(false);
    expect(lastToast()?.message).toBe(FAILURE);
    warn.mockRestore();
  });
});

/**
 * The share dialog is toggled by `open` and never removed, so nothing tears its controller
 * down. Closing has to clear the confirmation, or the next network's dialog opens claiming
 * a code that is not on the clipboard.
 */
describe("the share dialog across two networks", () => {
  async function openFor(displayName: string): Promise<any> {
    const el = await mount("network-share-dialog", {
      open: true,
      network: { displayName, installedAppId: displayName },
    });
    await el._generateCode();
    await settle(el);
    return el;
  }

  it("does not carry one network's confirmation into the next", async () => {
    const el = await openFor("Alpha");
    (rootOf(el).querySelector(".btn.primary") as HTMLElement).click();
    await settle(el);
    expect((rootOf(el).querySelector(".btn.primary") as HTMLElement).textContent?.trim()).toBe(
      CONFIRMATION
    );

    (rootOf(el).querySelector(".btn.secondary") as HTMLElement).click();
    el.open = false;
    await settle(el);
    el.network = { displayName: "Beta", installedAppId: "Beta" };
    el.open = true;
    await settle(el);

    expect((rootOf(el).querySelector(".btn.primary") as HTMLElement).textContent?.trim()).toBe(
      "Copy Code"
    );
  });

  it("offers nothing to copy when the code could not be generated", async () => {
    (networkManager.generateJoiningCode as any).mockRejectedValue(new Error("offline"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const el = await openFor("Alpha");

    const button = rootOf(el).querySelector(".btn.primary") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    // The failure text is not the joining code, so it can never be copied and confirmed.
    expect(copyToClipboardMock).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

/**
 * A record that does not decode leaves `null`, which serialises to the four characters
 * "null". The clipboard would take that and the control would confirm it.
 */
describe("a data record that does not decode", () => {
  it("confirms nothing, because there is nothing to copy", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const el = await mount("data-blob-card", {
      dataBlob: {
        id: "uhCkRECORD",
        timestamp: 0,
        author: "uhCAkAUTHOR",
        data: { version: "1", data: [0xc1], doc_def_hash: null, tags: [], permissions: {} },
      },
    });

    (rootOf(el).querySelector('[data-testid="copy-preview-json"]') as HTMLElement).click();
    await settle(el);

    expect(copyToClipboardMock).not.toHaveBeenCalled();
    expect(
      rootOf(el).querySelector('[data-testid="copy-preview-json"] sl-icon')?.getAttribute("name")
    ).toBe("content_copy");
    error.mockRestore();
  });
});

/**
 * A shape parsed outside an `<svg>` lands in the XHTML namespace, and a browser paints
 * nothing for it even inside the button's `<svg>`.
 */
describe("a code block's copy icon", () => {
  const SVG_NS = "http://www.w3.org/2000/svg";

  function iconShapes(el: any): { name: string; ns: string | null }[] {
    return [...rootOf(el).querySelector(".copy-btn svg")!.children].map(shape => ({
      name: shape.localName,
      ns: shape.namespaceURI,
    }));
  }

  it("draws its shapes as SVG at rest and once the copy is confirmed", async () => {
    const el = await mount("unyt-code-block", {
      headerTitle: "Input Signature",
      getCopyValue: () => '{ "schema": true }',
    });

    expect(iconShapes(el)).toEqual([
      { name: "rect", ns: SVG_NS },
      { name: "path", ns: SVG_NS },
    ]);

    (rootOf(el).querySelector(".copy-btn") as HTMLElement).click();
    await settle(el);

    expect(iconShapes(el)).toEqual([{ name: "polyline", ns: SVG_NS }]);
  });
});
