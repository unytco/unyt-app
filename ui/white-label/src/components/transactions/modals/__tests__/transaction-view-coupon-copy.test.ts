import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "lit";

/**
 * The claim block is rendered on its own, as the footer is in
 * transaction-view-actions.test.ts, so the assertion does not depend on the whole
 * store-backed modal mounting.
 */

import "@shoelace-style/shoelace/dist/components/tooltip/tooltip.js";
import "../transaction-view";
import { getCopy } from "../../../../copy/copy";
import type { Transaction } from "../../../../types/transactions";

function parkedSpend(): Transaction {
  return {
    id: "uhCkk_parked_spend",
    tx_type: "ParkedSpend",
    amount: { "0": "-10" },
    counterparty: ["uhCAk_them"],
    creator: "uhCAk_me",
    history: [],
    completeness: "Complete",
    details: { ParkedSpend: { attached_payload: null } },
  } as unknown as Transaction;
}

/** `host` is what binds the template's `@click` to the component, so a click here goes through
 * the same binding the modal ships rather than calling the handler directly. */
function claimBlock(el: any): HTMLElement {
  const container = document.createElement("div");
  render(el._renderClaimInfoBlock(), container, { host: el });
  return container;
}

function copyButton(container: HTMLElement) {
  const button = container.querySelector("sl-button.action-button-copy");
  if (!button) throw new Error("claim block rendered no copy button");
  return {
    label: button.textContent?.trim() ?? "",
    icon: button.querySelector("sl-icon")?.getAttribute("name") ?? "",
    press: () => (button as HTMLElement).click(),
  };
}

function view() {
  const el = document.createElement("transaction-view") as any;
  el.transaction = parkedSpend();
  el._couponUrl = "https://hot-bridge.unyt.dev/claim?c=abc";
  return el;
}

let clipboardDescriptor: PropertyDescriptor | undefined;
let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});

afterEach(() => {
  vi.useRealTimers();
  if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  else delete (navigator as any).clipboard;
  document.body.innerHTML = "";
});

/** Claim hands its URL to the OS opener, so the scheme is checked before it gets there. The app
 * builds that URL from a hard-coded `https://` prefix today, so the refusals below drive the
 * field directly: a fence against a future change that hands the URL over whole. */
describe("the claim button", () => {
  const realWindowOpen = window.open;
  let opened: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    opened = vi.fn(() => null);
    window.open = opened as any;
  });

  afterEach(() => {
    window.open = realWindowOpen;
  });

  it("opens a claim link that is a web address", () => {
    void view()._handleCouponClaim();

    expect(opened).toHaveBeenCalledWith(
      "https://hot-bridge.unyt.dev/claim?c=abc",
      "_blank",
      "noopener"
    );
  });

  it.each(["javascript:alert(1)", "file:///etc/passwd"])("refuses %s and says so", async url => {
    const el = view();
    el._couponUrl = url;

    await el._handleCouponClaim();

    expect(opened).not.toHaveBeenCalled();
    expect(document.body.querySelector("sl-alert")?.innerHTML).toContain(
      getCopy("link-not-openable")
    );
    expect(el._couponSettlement).toBeUndefined();
  });
});

describe("the claim URL copy button", () => {
  it("offers to copy before it is pressed", () => {
    const state = copyButton(claimBlock(view()));

    expect(state.label).toBe(getCopy("copy-claim-url"));
    expect(state.icon).toBe("content_copy");
  });

  it("says it copied, and flips its icon to a check, once the URL is on the clipboard", async () => {
    const el = view();

    copyButton(claimBlock(el)).press();
    await vi.advanceTimersByTimeAsync(0);

    expect(writeText).toHaveBeenCalledWith("https://hot-bridge.unyt.dev/claim?c=abc");
    const state = copyButton(claimBlock(el));
    expect(state.label).toBe(getCopy("copied"));
    expect(state.icon).toBe("check");
  });

  it("returns to offering the copy after the confirmation's two seconds", async () => {
    const el = view();

    await el._handleCouponCopy();
    await vi.advanceTimersByTimeAsync(2000);

    const state = copyButton(claimBlock(el));
    expect(state.label).toBe(getCopy("copy-claim-url"));
    expect(state.icon).toBe("content_copy");
  });

  it("claims nothing when the clipboard write fails", async () => {
    writeText.mockRejectedValue(new Error("clipboard blocked"));
    const el = view();

    await el._handleCouponCopy();

    const state = copyButton(claimBlock(el));
    expect(state.label).toBe(getCopy("copy-claim-url"));
    expect(state.icon).toBe("content_copy");
  });
});

describe("a view a link opens", () => {
  const WITHDRAW_TO = "0x00000000000000000000000000000000000000aa";

  function withdrawing(fromLink: boolean) {
    const el = view();
    el.fromLink = fromLink;
    el.transaction = {
      ...parkedSpend(),
      details: { ParkedSpend: { attached_payload: { withdraw_to_address: WITHDRAW_TO } } },
    };
    const container = claimBlock(el);
    return {
      buttons: [...container.querySelectorAll(".coupon-actions sl-button")].map(b => b.className),
      copiesAddress: !!container.querySelector("[data-testid='copy-withdraw-address']"),
    };
  }

  it("offers no claim, and no copy of the claim URL or the withdraw address", () => {
    expect(withdrawing(false)).toEqual({
      buttons: ["action-button-dismiss", "action-button-copy", "action-button-claim-code"],
      copiesAddress: true,
    });

    expect(withdrawing(true)).toEqual({ buttons: [], copiesAddress: false });
  });
});

describe("the Dismiss button", () => {
  const dismiss = (container: HTMLElement) => {
    const button = container.querySelector("sl-button.action-button-dismiss");
    if (!button) throw new Error("claim block rendered no Dismiss button");
    return button as HTMLElement;
  };

  it("carries the dismiss instructions as its own tooltip, in place of an info icon", () => {
    const container = claimBlock(view());
    const tooltip = dismiss(container).closest("sl-tooltip");

    expect(tooltip?.querySelector('[slot="content"]')?.textContent?.trim()).toBe(
      getCopy("coupon-instructions-3a")
    );
    expect(container.querySelector('.coupon-actions sl-icon[name="info"]')).toBeNull();
  });

  it("asks for confirmation, and shuts its tooltip so it does not cover the question", () => {
    const el = view();
    const container = claimBlock(el);
    const tooltip = dismiss(container).closest("sl-tooltip") as any;
    tooltip.open = true;

    dismiss(container).click();

    expect(el._showCouponDismissConfirm).toBe(true);
    expect(tooltip.open).toBe(false);
  });
});
