import { afterEach, describe, expect, it } from "vitest";
import { render } from "lit";

/**
 * Interaction Details closes on its own hide, which its X and its footer Close both raise,
 * and stays open through a hide raised inside it, such as the claim coupon's Dismiss
 * confirmation (an sl-dialog) or a contact's tooltip.
 */

import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import "../transaction-view";
import type { Transaction } from "../../../../types/transactions";
import type { TransferInRequest } from "../../../../services/db/transfer-in-requests-db";
import { footerButton } from "../../../../__test-utils__/dialog-driving";
import { stubCanvasContext } from "../../../../__test-utils__/app-shell";

stubCanvasContext();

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

/** The modal as it renders with a claim coupon, and every close it asks its host for. */
function interactionDetails() {
  const el = document.createElement("transaction-view") as any;
  el.transaction = transferOut();
  el._couponUrl = "https://hot-bridge.unyt.dev/claim?c=abc";
  // Detached, as in transaction-view-claim-placement.test.ts: an event still bubbles through
  // the tree, and the identicons and flow tree inside never connect to need a canvas.
  const container = document.createElement("div");
  render(el.render(), container, { host: el });
  const closes: Event[] = [];
  el.addEventListener("close-dialog", (e: Event) => closes.push(e));
  const confirmation = container.querySelector("sl-dialog.dismiss-confirm-dialog");
  const outer = container.querySelector("sl-dialog:not(.dismiss-confirm-dialog)");
  if (!confirmation || !outer) throw new Error("the modal rendered without both dialogs");
  return { closes, confirmation, outer };
}

const hide = () => new CustomEvent("sl-hide", { bubbles: true, composed: true });

afterEach(() => {
  document.body.innerHTML = "";
});

describe("closing the claim coupon's Dismiss confirmation", () => {
  it("leaves Interaction Details open", () => {
    const { closes, confirmation } = interactionDetails();

    confirmation.dispatchEvent(hide());

    expect(closes).toHaveLength(0);
  });

  it("does not stop Interaction Details closing on its own hide", () => {
    const { closes, outer } = interactionDetails();

    outer.dispatchEvent(hide());

    expect(closes).toHaveLength(1);
  });
});

function transferInRequest(): TransferInRequest {
  return {
    id: "unyt-1042-request",
    mirroring_agent_address: `uhCAk${"a".repeat(48)}`,
    amount: { "1": "25" },
    contract_address: "0xdeposit",
    timestamp: 1_700_000_000_000_000,
    status: "pending",
    lane_id: null,
  };
}

/** The modal mounted open, as its host shows it, with every close it asks its host for. */
async function openModal(transaction: Transaction | TransferInRequest | null) {
  const el = document.createElement("transaction-view") as any;
  el.transaction = transaction;
  el.isOpen = true;
  const closes: Event[] = [];
  el.addEventListener("close-dialog", (e: Event) => closes.push(e));
  document.body.appendChild(el);
  await el.updateComplete;
  const dialog = el.shadowRoot.querySelector("sl-dialog");
  await dialog.updateComplete;
  return { el, dialog, closes };
}

describe("the footer's Close", () => {
  it("closes Interaction Details when there is no interaction to show", async () => {
    const { el, dialog, closes } = await openModal(null);

    footerButton(el, "Close").click();
    await dialog.updateComplete;

    expect(dialog.open).toBe(false);
    expect(closes).toHaveLength(1);
  });

  it("closes a transfer-in request's details", async () => {
    const { el, dialog, closes } = await openModal(transferInRequest());

    footerButton(el, "Close").click();
    await dialog.updateComplete;

    expect(dialog.open).toBe(false);
    expect(closes).toHaveLength(1);
  });
});

describe("a hide raised inside a transfer-in request's details", () => {
  it("leaves the dialog open", async () => {
    const { el, dialog, closes } = await openModal(transferInRequest());
    const view = el.shadowRoot.querySelector("transfer-in-request-view");
    await view.updateComplete;
    const contact = view.shadowRoot.querySelector("contact-label");

    contact.dispatchEvent(hide());
    await dialog.updateComplete;

    expect(dialog.open).toBe(true);
    expect(closes).toHaveLength(0);
  });
});
