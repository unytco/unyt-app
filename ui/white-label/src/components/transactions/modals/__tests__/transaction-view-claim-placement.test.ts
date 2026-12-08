import { afterEach, describe, expect, it } from "vitest";
import { render } from "lit";

import "../transaction-view";
import type { Transaction } from "../../../../types/transactions";
import { TableType } from "../../../../utils/general";
import { couponClaimUrl } from "../../../../services/claim-coupons";

function transferOut(): Transaction {
  return {
    id: "uhCkk_parked_spend",
    tx_type: "ParkedSpend",
    amount: { "0": "-10" },
    counterparty: ["uhCAk_them"],
    creator: "uhCAk_me",
    history: [],
    completeness: "Complete",
    details: { ParkedSpend: { attached_payload: null, lane_definitions: [] } },
  } as unknown as Transaction;
}

function sectionOrder(el: any): string[] {
  const container = document.createElement("div");
  render(el.render(), container);
  return [...container.querySelectorAll("transaction-flow-tree, .coupon-section")].map(node =>
    node.classList.contains("coupon-section") ? "claim" : "flow"
  );
}

function view(couponUrl: string | null) {
  const el = document.createElement("transaction-view") as any;
  el.transaction = transferOut();
  el._couponUrl = couponUrl;
  return el;
}

/** A coupon in the bridge's shape whose signed expiry has passed. */
const EXPIRED_CLAIM_URL = couponClaimUrl(
  "0xsigner,0xsig,1,25000000000000000000,1700000000,2,3,4,5,6,7"
);

afterEach(() => {
  document.body.innerHTML = "";
});

describe("a transfer out whose claim URL is ready", () => {
  it("puts the claim section above the transaction flow, so it needs no scrolling", () => {
    expect(sectionOrder(view("https://hot-bridge.unyt.dev/claim?c=abc"))).toEqual([
      "claim",
      "flow",
    ]);
  });

  it("shows no claim section at all when there is no coupon", () => {
    expect(sectionOrder(view(null))).toEqual(["flow"]);
  });

  /** A dismissed coupon is a record of what happened, not an action, so it stays down in the
   * details where the rest of the history lives. Only a live one is promoted to the top. */
  it("leaves a dismissed coupon below the transaction flow", () => {
    const el = view("https://hot-bridge.unyt.dev/claim?c=abc");
    el._couponSettlement = "dismissed";

    expect(sectionOrder(el)).toEqual(["flow", "claim"]);
  });

  it("leaves a redeemed coupon below the transaction flow", () => {
    const el = view("https://hot-bridge.unyt.dev/claim?c=abc");
    el._couponSettlement = "redeemed";

    expect(sectionOrder(el)).toEqual(["flow", "claim"]);
  });

  /** It is still in the Action List, waiting to be dismissed. */
  it("keeps an expired coupon above the flow when opened from the Action List", () => {
    expect(sectionOrder(view(EXPIRED_CLAIM_URL))).toEqual(["claim", "flow"]);
  });

  it("leaves a coupon below the flow when opened from History, which offers no coupon actions", () => {
    const el = view("https://hot-bridge.unyt.dev/claim?c=abc");
    el.tableType = TableType.History;

    expect(sectionOrder(el)).toEqual(["flow", "claim"]);
  });
});
