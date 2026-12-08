import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "lit";

/**
 * Interaction Details shows a claim coupon by what became of it on Ethereum. It asks the HOT bridge
 * when it opens, records a redemption on the coupon's watch entry, and tells the watch list, which
 * holds the Action List's coupons. The claim block is rendered on its own, as in
 * transaction-view-coupon-copy.test.ts; the watch list is a real Dexie store over a real
 * IndexedDB, and the bridge is a stubbed `fetch`.
 */

import "@shoelace-style/shoelace/dist/components/tooltip/tooltip.js";
import "../transaction-view";
import { fillCopy, getCopy } from "../../../../copy/copy";
import { TableType } from "../../../../utils/general";
import { couponClaimUrl } from "../../../../services/claim-coupons";
import { watchedTransactionsDB } from "../../../../services/db/watched-transactions-db";
import type { Transaction } from "../../../../types/transactions";

const TX = "uhCkk_parked_spend";

function transferOut(): Transaction {
  return {
    id: TX,
    tx_type: "ParkedSpend",
    amount: { "0": "-10" },
    counterparty: ["uhCAk_them"],
    creator: "uhCAk_me",
    history: [],
    completeness: "Complete",
    details: { ParkedSpend: { attached_payload: null } },
  } as unknown as Transaction;
}

/** A coupon in the orchestrator's shape, whose third signed value is its expiry. */
function coupon(expiry: number): string {
  return ["0xsigner", "0xsig", "1", "25", String(expiry), "2", "3", "4", "5", "6", "7"].join(",");
}

const LIVE = coupon(Math.floor(Date.now() / 1000) + 86_400);
/** Noon UTC on 15 Nov 2023, so the date reads the same in every timezone the tests run in. */
const LAPSED = coupon(1_700_049_600);

function view(
  c: string,
  opts: { tableType?: TableType; settlement?: string | undefined; fromLink?: boolean } = {}
) {
  const el = document.createElement("transaction-view") as any;
  el.transaction = transferOut();
  el.tableType = opts.tableType ?? TableType.Action;
  el.fromLink = opts.fromLink ?? false;
  el._couponUrl = couponClaimUrl(c);
  el._couponSettlement = opts.settlement;
  return el;
}

/** The view as Interaction Details opens it, once its status names the coupon. */
function opened(c: string) {
  const el = view(c);
  el._couponUrl = null;
  el._interactionStatus = {
    id: TX,
    status: {
      RAVEExecuted: {
        details: { RAVE: { output: { computed_values: { coupons: { [TX]: c } } } } },
      },
    },
    action_message: "",
    related_transaction: [],
  };
  const settled: Event[] = [];
  el.addEventListener("coupon-settled", (e: Event) => settled.push(e));
  el._extractCouponFromStatus(TX);
  return { el, settled };
}

function claimBlock(el: any) {
  const container = document.createElement("div");
  render(el._renderClaimInfoBlock(), container, { host: el });
  return {
    buttons: [...container.querySelectorAll(".coupon-actions sl-button")].map(
      button => button.className
    ),
    line: (container.querySelector(".coupon-description")?.textContent ?? "")
      .replace(/\s+/g, " ")
      .trim(),
    icon: container.querySelector(".coupon-description sl-icon")?.getAttribute("name") ?? null,
  };
}

let fetchMock: ReturnType<typeof vi.fn>;
let answer: string;

beforeEach(async () => {
  await watchedTransactionsDB.watchedTransactions.clear();
  answer = "unredeemed";
  fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const { coupons } = JSON.parse(init.body as string) as { coupons: string[] };
    return new Response(JSON.stringify({ results: coupons.map(() => ({ status: answer })) }));
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

async function watching(c: string) {
  await watchedTransactionsDB.watchItem(TX, "Transfer out");
  await watchedTransactionsDB.updateCouponUrl(TX, couponClaimUrl(c));
}

describe("the coupon section of Interaction Details", () => {
  it("offers Dismiss, Copy Claim URL and Claim for an unredeemed coupon, as before", () => {
    const block = claimBlock(view(LIVE));

    expect(block.buttons).toEqual([
      "action-button-dismiss",
      "action-button-copy",
      "action-button-claim-code",
    ]);
    expect(block.line).toContain(getCopy("coupon-instructions-1"));
  });

  it("says a redeemed coupon was redeemed on Ethereum, beside a check, and offers nothing", () => {
    const block = claimBlock(view(LIVE, { settlement: "redeemed" }));

    expect(block.buttons).toEqual([]);
    expect(block.line).toBe(getCopy("coupon-redeemed"));
    expect(block.icon).toBe("check_circle");
  });

  it("says when an expired coupon expired, and offers only Dismiss", () => {
    const block = claimBlock(view(LAPSED));

    expect(block.buttons).toEqual(["action-button-dismiss"]);
    expect(block.line).toBe(fillCopy("coupon-expired", { date: "Nov 15, 2023" }));
  });

  it("offers nothing for an expired coupon opened from History", () => {
    const block = claimBlock(view(LAPSED, { tableType: TableType.History }));

    expect(block.buttons).toEqual([]);
    expect(block.line).toBe(fillCopy("coupon-expired", { date: "Nov 15, 2023" }));
  });

  it("keeps Copy Claim URL for a dismissed coupon", () => {
    const block = claimBlock(view(LIVE, { settlement: "dismissed" }));

    expect(block.buttons).toEqual(["action-button-copy"]);
    expect(block.line).toBe(getCopy("coupon-claimed-description"));
  });

  it.each([
    ["unredeemed", LIVE, undefined],
    ["expired", LAPSED, undefined],
    ["dismissed", LIVE, "dismissed"],
  ])("offers nothing for a coupon that is %s in a view a link opened", (_, c, settlement) => {
    expect(claimBlock(view(c, { settlement })).buttons).not.toEqual([]);

    expect(claimBlock(view(c, { settlement, fromLink: true })).buttons).toEqual([]);
  });
});

describe("opening Interaction Details", () => {
  it("asks the bridge, and shows, records and announces a redemption it reports", async () => {
    await watching(LIVE);
    answer = "redeemed";

    const { el, settled } = opened(LIVE);

    await vi.waitFor(() => expect(el._couponSettlement).toBe("redeemed"));
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ coupons: [LIVE] });
    expect((await watchedTransactionsDB.getEntry(TX))?.couponStatus).toBe("redeemed");
    expect(settled).toHaveLength(1);
    expect(claimBlock(el).line).toBe(getCopy("coupon-redeemed"));
  });

  it("shows a redemption even for a coupon nothing watches", async () => {
    answer = "redeemed";

    const { el, settled } = opened(LIVE);

    await vi.waitFor(() => expect(el._couponSettlement).toBe("redeemed"));
    expect(settled).toHaveLength(0);
  });

  it("changes nothing when the bridge cannot be reached", async () => {
    await watching(LIVE);
    fetchMock.mockRejectedValue(new TypeError("Load failed"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { el, settled } = opened(LIVE);

    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(el._couponSettlement).toBeUndefined();
    expect((await watchedTransactionsDB.getEntry(TX))?.couponStatus).toBeUndefined();
    expect(settled).toHaveLength(0);
    expect(claimBlock(el).buttons).toContain("action-button-claim-code");
    warn.mockRestore();
  });

  it.each([
    ["redeemed", LIVE],
    ["expired", LAPSED],
  ])("does not ask about a coupon recorded as %s", async (recorded, c) => {
    await watching(c);
    await watchedTransactionsDB.settleCoupon(TX, recorded as "redeemed" | "expired");

    const { el } = opened(c);

    await vi.waitFor(() => expect(el._couponSettlement).toBe(recorded));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  /** The bridge reads a block that lags the claim, so a coupon can be dismissed before the bridge
   * sees its redemption. */
  it("asks once about a dismissed coupon, and shows a redemption the bridge now reports", async () => {
    await watching(LIVE);
    await watchedTransactionsDB.settleCoupon(TX, "dismissed");
    answer = "redeemed";

    const { el, settled } = opened(LIVE);

    await vi.waitFor(() => expect(el._couponSettlement).toBe("redeemed"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await watchedTransactionsDB.getEntry(TX))?.couponStatus).toBe("redeemed");
    expect(settled).toHaveLength(1);
    expect(claimBlock(el).line).toBe(getCopy("coupon-redeemed"));
  });

  it.each([
    ["unredeemed", LIVE],
    ["expired", LAPSED],
  ])("keeps a dismissed coupon dismissed when the bridge says %s", async (status, c) => {
    await watching(c);
    await watchedTransactionsDB.settleCoupon(TX, "dismissed");
    answer = status;

    const { el, settled } = opened(c);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(el._couponSettlement).toBe("dismissed");
    expect((await watchedTransactionsDB.getEntry(TX))?.couponStatus).toBe("dismissed");
    expect(settled).toHaveLength(0);
  });
});

describe("acting on the coupon", () => {
  it("settles nothing on Claim or Copy Claim URL", async () => {
    await watching(LIVE);
    const el = view(LIVE);
    const realOpen = window.open;
    window.open = vi.fn(() => null) as any;
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });

    await el._handleCouponClaim();
    await el._handleCouponCopy();

    expect(window.open).toHaveBeenCalled();
    expect(el._couponSettlement).toBeUndefined();
    expect((await watchedTransactionsDB.getEntry(TX))?.couponStatus).toBeUndefined();
    expect(claimBlock(el).buttons).toContain("action-button-claim-code");
    window.open = realOpen;
    delete (navigator as any).clipboard;
  });

  it("records a confirmed Dismiss and tells the watch list", async () => {
    await watching(LIVE);
    const el = view(LIVE);
    const settled: Event[] = [];
    el.addEventListener("coupon-settled", (e: Event) => settled.push(e));

    await el._handleCouponDismissConfirm();

    expect((await watchedTransactionsDB.getEntry(TX))?.couponStatus).toBe("dismissed");
    expect(settled).toHaveLength(1);
    expect(claimBlock(el).buttons).toEqual(["action-button-copy"]);
  });
});
