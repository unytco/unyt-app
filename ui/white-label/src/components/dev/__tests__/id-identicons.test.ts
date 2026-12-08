import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Every identicon the Build tab draws for an agreement or a template copies the ID it was
 * drawn from, and a click on it does nothing else: a version row is not chosen. A folder
 * card's identicon is the card's face, so it opens the card instead.
 */

const { copyToClipboardMock, showToastMock } = vi.hoisted(() => ({
  copyToClipboardMock: vi.fn(async (_text: string, _context?: string) => true),
  showToastMock: vi.fn(),
}));

vi.mock("../../../utils/clipboard", () => ({ copyToClipboard: copyToClipboardMock }));
vi.mock("../../../utils/toast", () => ({ showToast: showToastMock, escapeHtml: (s: string) => s }));

import "../build-ui/unyt-template-properties";
import "../build-ui/unyt-agreement-config-properties";
import "../build-ui/unyt-template-version-rail";
import "../build-ui/unyt-agreement-version-rail";
import "../item-card";
import { getCopy } from "../../../copy/copy";
import { settle } from "../../../__test-utils__/settle";

const TEMPLATE_ID = "uhCkkTEMPLATEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OLDER_TEMPLATE_ID = "uhCkkTEMPLATEOLDERBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const AGREEMENT_ID = "uhCkkAGREEMENTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OLDER_AGREEMENT_ID = "uhCkkAGREEMENTOLDERBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const AUTHOR = "uhCAkAUTHORAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

/** happy-dom ships no canvas raster, and every identicon paints on one. */
function stubCanvas(): void {
  const context = new Proxy({} as CanvasRenderingContext2D, {
    get: () => () => undefined,
    set: () => true,
  });
  (HTMLCanvasElement.prototype as any).getContext = () => context;
}

async function mount(tag: string, props: Record<string, unknown>): Promise<any> {
  const el: any = document.createElement(tag);
  Object.assign(el, props);
  document.body.appendChild(el);
  await settle(el);
  return el;
}

function identicons(el: any): any[] {
  return Array.from(el.shadowRoot.querySelectorAll("identicon-component"));
}

/** A person's click on the identicon: press, release, click, on the picture itself. */
async function clickIdenticon(icon: any): Promise<void> {
  const picture = icon.shadowRoot.querySelector("canvas") as HTMLElement;
  const init = { bubbles: true, composed: true, cancelable: true, button: 0 };
  picture.dispatchEvent(new MouseEvent("mousedown", init));
  picture.dispatchEvent(new MouseEvent("mouseup", init));
  picture.click();
  await settle(icon);
}

/** The tooltip the identicon offers, and whether its copied badge shows. */
function feedback(icon: any): { title: string | null; badge: boolean } {
  return {
    title: icon.shadowRoot.querySelector(".identicon-wrapper").getAttribute("title"),
    badge: icon.shadowRoot.querySelector(".checkmark") !== null,
  };
}

function template(id: string, publishedAt: number) {
  return { id, title: "Workshop payout", author: AUTHOR, tags: [], published_at: publishedAt };
}

function agreement(id: string, publishedAt: number) {
  return {
    id,
    title: "Workshop rota",
    author: AUTHOR,
    code_template_id: TEMPLATE_ID,
    published_at: publishedAt,
  };
}

beforeEach(() => {
  stubCanvas();
  copyToClipboardMock.mockReset().mockResolvedValue(true);
  showToastMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("a published template's properties", () => {
  it("copy the template's ID from its identicon, and say Copied", async () => {
    const el = await mount("unyt-template-properties", {
      variant: "published",
      publishedItem: template(TEMPLATE_ID, 1),
    });
    const icon = identicons(el)[0];
    expect(icon.pubkey).toBe(TEMPLATE_ID);
    expect(feedback(icon)).toEqual({ title: getCopy("copy-id"), badge: false });

    await clickIdenticon(icon);

    expect(copyToClipboardMock).toHaveBeenCalledTimes(1);
    expect(copyToClipboardMock).toHaveBeenCalledWith(TEMPLATE_ID, expect.any(String));
    expect(feedback(icon)).toEqual({ title: getCopy("copied"), badge: true });
  });

  it("keep the confirmation up as long as the app's other copy controls do", async () => {
    vi.useFakeTimers();
    const el = await mount("unyt-template-properties", {
      variant: "published",
      publishedItem: template(TEMPLATE_ID, 1),
    });
    const icon = identicons(el)[0];
    await clickIdenticon(icon);

    await vi.advanceTimersByTimeAsync(1999);
    expect(feedback(icon).badge).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(feedback(icon).badge).toBe(false);
  });

  it("say the copy failed when the clipboard refused it", async () => {
    copyToClipboardMock.mockResolvedValue(false);
    const el = await mount("unyt-template-properties", {
      variant: "published",
      publishedItem: template(TEMPLATE_ID, 1),
    });
    const icon = identicons(el)[0];

    await clickIdenticon(icon);

    expect(showToastMock).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "danger", message: getCopy("copy-failed") })
    );
    expect(feedback(icon).badge).toBe(false);
  });
});

describe("a published agreement's properties", () => {
  it("copy the agreement's ID and its code template's ID, each from its own identicon", async () => {
    const el = await mount("unyt-agreement-config-properties", {
      publishedItem: agreement(AGREEMENT_ID, 1),
    });
    const [agreementIcon, templateIcon] = identicons(el);

    await clickIdenticon(agreementIcon);
    await clickIdenticon(templateIcon);

    expect(copyToClipboardMock.mock.calls.map(call => call[0])).toEqual([
      AGREEMENT_ID,
      TEMPLATE_ID,
    ]);
  });
});

describe("a version rail", () => {
  async function rail(tag: string, versions: unknown[]): Promise<{ el: any; chosen: number[] }> {
    const el = await mount(tag, { versions, versionIndex: 0 });
    const chosen: number[] = [];
    el.addEventListener("version-select", (e: CustomEvent<{ index: number }>) =>
      chosen.push(e.detail.index)
    );
    return { el, chosen };
  }

  it("copies a template version's ID without choosing that version", async () => {
    const { el, chosen } = await rail("unyt-template-version-rail", [
      template(TEMPLATE_ID, 2),
      template(OLDER_TEMPLATE_ID, 1),
    ]);

    await clickIdenticon(identicons(el)[1]);

    expect(copyToClipboardMock).toHaveBeenCalledWith(OLDER_TEMPLATE_ID, expect.any(String));
    expect(chosen).toEqual([]);
  });

  it("draws and copies each agreement version's own ID, without choosing it", async () => {
    const { el, chosen } = await rail("unyt-agreement-version-rail", [
      agreement(AGREEMENT_ID, 2),
      agreement(OLDER_AGREEMENT_ID, 1),
    ]);
    expect(identicons(el).map(icon => icon.pubkey)).toEqual([AGREEMENT_ID, OLDER_AGREEMENT_ID]);

    await clickIdenticon(identicons(el)[1]);

    expect(copyToClipboardMock).toHaveBeenCalledWith(OLDER_AGREEMENT_ID, expect.any(String));
    expect(chosen).toEqual([]);
  });

  it("still chooses a version from a click elsewhere on its row", async () => {
    const { el, chosen } = await rail("unyt-template-version-rail", [
      template(TEMPLATE_ID, 2),
      template(OLDER_TEMPLATE_ID, 1),
    ]);

    (el.shadowRoot.querySelectorAll(".version-number")[1] as HTMLElement).click();

    expect(chosen).toEqual([1]);
    expect(copyToClipboardMock).not.toHaveBeenCalled();
  });
});

describe("a folder's item card", () => {
  it("opens the item from its identicon, which fills the card's face", async () => {
    const el = await mount("item-card", { title: "Workshop rota", hash: AGREEMENT_ID });
    let opened = 0;
    el.addEventListener("card-click", () => opened++);

    await clickIdenticon(identicons(el)[0]);

    expect(opened).toBe(1);
    expect(copyToClipboardMock).not.toHaveBeenCalled();
  });
});

describe("an identicon that copies", () => {
  it("lets through the release that ends a drag begun elsewhere", async () => {
    const el = await mount("unyt-template-properties", {
      variant: "published",
      publishedItem: template(TEMPLATE_ID, 1),
    });
    const picture = identicons(el)[0].shadowRoot.querySelector("canvas");
    let released = 0;
    const count = () => released++;
    document.addEventListener("mouseup", count);

    const init = { bubbles: true, composed: true, button: 0 };
    document.body.dispatchEvent(new MouseEvent("mousedown", init));
    picture.dispatchEvent(new MouseEvent("mouseup", init));
    document.removeEventListener("mouseup", count);

    expect(released).toBe(1);
  });
});
