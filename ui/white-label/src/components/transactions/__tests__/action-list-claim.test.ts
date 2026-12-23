import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "lit";

/**
 * A claim coupon in the action list offers its details and Claim, on the desktop row and on the
 * mobile card, and an expired one an Expired tag in their place. Any other item's mobile card
 * offers Review. Both render on their own, as the
 * header does in transactions-view.test.ts: the whole view cannot mount in this tree. The claim
 * itself is mocked, so nothing opens; what is pinned is that the row and Interaction Details make
 * the same claim, and that a claim settles nothing.
 */

const { claimCouponMock } = vi.hoisted(() => ({ claimCouponMock: vi.fn() }));
vi.mock("../shared/claim-coupon", () => ({ claimCoupon: claimCouponMock }));

import "@shoelace-style/shoelace/dist/components/tooltip/tooltip.js";
import "../transactions-view";
import { getCopy } from "../../../copy/copy";
import type { Transaction } from "../../../types/transactions";
import { stubCanvasContext } from "../../../__test-utils__/app-shell";
import { couponClaimUrl } from "../../../services/claim-coupons";

stubCanvasContext();

const COUPON_URL = "https://hot-bridge.unyt.dev/claim?c=abc";

function transferOut(): Transaction {
  return {
    id: "uhCkk_transfer_out",
    tx_type: "ParkedSpend",
    amount: { "1": "-25" },
    fee: {},
    counterparty: ["uhCAk_bridge"],
    creator: "uhCAk_me",
    history: [],
    timestamp: 1_759_400_000_000_000,
    completeness: "Complete",
    details: {
      ParkedSpend: {
        ea_id: "uhCkk_bridge_agreement",
        smart_agreement_title: "Lane: blockchain bridge (HOT Token)",
        spender: "uhCAk_me",
        executor: "uhCAk_bridge",
        ct_role_id: "withdrawer",
        role_display_name: "Withdrawer",
        global_definition: "uhCkk_gd",
        lane_definitions: [],
        new_balance: { "1": "15" },
        fees_owed: {},
        attached_payload: null,
      },
    },
  } as unknown as Transaction;
}

/** The action list as the view reads it: a watch table holding one coupon nothing has settled,
 * unredeemed unless `coupon` carries an expiry that has passed. */
function actionList(coupon = "abc") {
  const tx = transferOut();
  const table = document.createElement("watch-table-v2") as any;
  table._watchedTransactions = [tx];
  table._couponMap = new Map([
    [tx.id, { url: couponClaimUrl(coupon), coupon, settlement: undefined }],
  ]);
  const view = document.createElement("transactions-view") as any;
  Object.defineProperty(view, "_watchTableV2", { get: () => table });
  const [item] = table.claimableItems;
  return { tx, table, view, item };
}

/** `host` binds the template's `@click` to the view, so a click goes through the shipped binding.
 * Mounted in the document, so each Shoelace button renders the native button a click reaches. */
async function mount(template: unknown, host: object): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  render(template, container, { host });
  await Promise.all(
    [...container.querySelectorAll("sl-button")].map(b => (b as any).updateComplete)
  );
  return container;
}

function rowActions(view: any, item: unknown) {
  return mount(view._renderClaimableActions(item), view);
}

async function cardActions(view: any, item: unknown) {
  const card = await mount(view._renderClaimableCard(item, {}), view);
  const actions = card.querySelector(".card-actions");
  if (!actions) throw new Error("the card rendered no actions");
  return actions as HTMLElement;
}

function buttons(container: Element) {
  return [...container.querySelectorAll("sl-button")].map(button => ({
    label: button.textContent?.trim() ?? "",
    icon: button.querySelector("sl-icon")?.getAttribute("name") ?? "",
    tooltip: button.closest("sl-tooltip")?.getAttribute("content") ?? null,
  }));
}

function button(container: Element, label: string): HTMLElement {
  const found = [...container.querySelectorAll("sl-button")].find(
    b => b.textContent?.trim() === label
  );
  if (!found) throw new Error(`no ${label} button`);
  return found as HTMLElement;
}

/** Interaction Details' own Claim, from its claim block. */
async function detailsClaim(tx: Transaction) {
  const dialog = document.createElement("transaction-view") as any;
  dialog.transaction = tx;
  dialog._couponUrl = COUPON_URL;
  const claim = (await mount(dialog._renderClaimInfoBlock(), dialog)).querySelector(
    "sl-button.action-button-claim-code"
  ) as HTMLElement;
  return {
    dialog,
    claim,
    label: claim.textContent?.trim(),
    icon: claim.querySelector("sl-icon")?.getAttribute("name"),
  };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

beforeEach(() => {
  claimCouponMock.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe.each([
  ["the action list row", rowActions],
  ["the action list's mobile card", cardActions],
])("%s for a claim coupon", (_surface, actionsOf) => {
  it("offers its details and Interaction Details' Claim, and no Copy Claim URL", async () => {
    const { tx, view, item } = actionList();
    const details = await detailsClaim(tx);

    expect(buttons(await actionsOf(view, item))).toEqual([
      { label: getCopy("view-details"), icon: "search", tooltip: getCopy("view-claim-info") },
      { label: details.label, icon: details.icon, tooltip: getCopy("claim") },
    ]);
  });

  it("claims the coupon with the same call Interaction Details' Claim makes", async () => {
    const { tx, view, item } = actionList();
    const details = await detailsClaim(tx);

    button(await actionsOf(view, item), getCopy("claim")).click();
    await flush();
    details.claim.click();
    await flush();

    expect(claimCouponMock).toHaveBeenCalledTimes(2);
    expect(claimCouponMock.mock.calls[0]).toEqual([COUPON_URL]);
    expect(claimCouponMock.mock.calls[0]).toEqual(claimCouponMock.mock.calls[1]);
    expect(details.dialog._couponSettlement).toBeUndefined();
  });

  /** Only a redemption on Ethereum or Dismiss settles a coupon. */
  it("stays in the action list after Claim", async () => {
    const { view, table, item } = actionList();

    button(await actionsOf(view, item), getCopy("claim")).click();
    await flush();

    expect(table.claimableItems).toEqual([item]);
  });

  it("opens Interaction Details from its details button, without claiming", async () => {
    const { tx, view, item } = actionList();

    button(await actionsOf(view, item), getCopy("view-details")).click();

    expect(view._showTransactionDialog).toBe(true);
    expect(view._currentInteraction).toBe(tx);
    expect(claimCouponMock).not.toHaveBeenCalled();
  });
});

/** A coupon whose signed expiry, its third context value, has passed. */
const LAPSED = ["0xsigner", "0xsig", "1", "25", "1700000000", "2", "3", "4", "5", "6", "7"].join(
  ","
);

describe.each([
  ["the action list row", rowActions],
  ["the action list's mobile card", cardActions],
])("%s for an expired coupon", (_surface, actionsOf) => {
  it("shows an Expired tag in place of its details and Claim", async () => {
    const { view, item } = actionList(LAPSED);
    const actions = await actionsOf(view, item);

    expect(buttons(actions)).toEqual([]);
    expect(actions.querySelector("sl-tag")?.textContent?.trim()).toBe(
      getCopy("coupon-expired-tag")
    );
  });

  /** Dismiss lives in Interaction Details, so the tag must open it, and be a control the
   * keyboard reaches, as the details button was. */
  it("opens Interaction Details from its Expired tag, which is a button", async () => {
    const { tx, view, item } = actionList(LAPSED);
    const tag = (await actionsOf(view, item)).querySelector("sl-tag")?.closest("button");

    tag?.click();

    expect(tag?.type).toBe("button");
    expect(view._showTransactionDialog).toBe(true);
    expect(view._currentInteraction).toBe(tx);
    expect(claimCouponMock).not.toHaveBeenCalled();
  });
});

describe("the action list's mobile card for any other item", () => {
  const review = (card: Element) => card.querySelectorAll('[data-testid="unyt-action-review"]');

  it("offers Review alone, which opens Interaction Details for that item", async () => {
    const tx = transferOut();
    const view = document.createElement("transactions-view") as any;
    const card = await mount(view._renderActionCard(tx, {}, ""), view);

    expect(card.querySelectorAll("sl-button")).toHaveLength(1);
    expect(review(card)).toHaveLength(1);
    (review(card)[0] as HTMLElement).click();
    expect(view._showTransactionDialog).toBe(true);
    expect(view._currentInteraction).toBe(tx);
  });

  it("shows Verifying in place of Review while the item is unverified", async () => {
    const view = document.createElement("transactions-view") as any;
    const tx = { ...transferOut(), completeness: "Unverified" } as Transaction;
    const card = await mount(view._renderActionCard(tx, {}, ""), view);

    expect(review(card)).toHaveLength(0);
    expect(card.querySelector("sl-spinner")).not.toBeNull();
    expect(card.textContent).toContain("Verifying");
  });
});
