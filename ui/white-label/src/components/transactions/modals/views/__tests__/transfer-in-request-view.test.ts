import { describe, it, expect, afterEach } from "vitest";
import { render } from "lit";

import "../transfer-in-request-view";
import { renderDate } from "../../../shared/shared-render";
import type { TransferInRequest } from "../../../../../services/db/transfer-in-requests-db";
import { stubCanvasContext } from "../../../../../__test-utils__/app-shell";

/**
 * The card's date, against the units the record is written in (happy-dom).
 *
 * `connection-service` stores a transfer in request's timestamp as `Date.now() * 1000`,
 * so it is microseconds. The card read it as milliseconds and drew the year 58,655 while
 * the table row for the same record, which goes through `renderDate`, drew the real one.
 */

/** Whole seconds: an attribute carries `Date.toString()`, which has no milliseconds. */
const ARRIVED_MS = Math.floor(Date.now() / 1000) * 1000 - 200 * 24 * 60 * 60 * 1000;

const REQUEST: TransferInRequest = {
  id: "req-1",
  mirroring_agent_address: "uhCAkmirror",
  amount: { "0": "+25" },
  contract_address: "0xc0ffee",
  timestamp: ARRIVED_MS * 1000,
  status: "pending",
  lane_id: null,
};

// The card names the sender through <contact-label>, whose identicon paints onto a canvas.
stubCanvasContext();

async function mountCard(request: TransferInRequest = REQUEST): Promise<any> {
  const el: any = document.createElement("transfer-in-request-view");
  el.request = request;
  el.units = [];
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function dateAttribute(root: ParentNode): string {
  const node = root.querySelector("sl-format-date");
  expect(node, "a date is rendered").toBeTruthy();
  return node!.getAttribute("date")!;
}

/** The markup, without the comment nodes lit marks its bindings with. */
function drawn(root: Element): string {
  return root.innerHTML.replace(/<!--[\s\S]*?-->/g, "").trim();
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("transfer-in-request-view: the date the request arrived", () => {
  it("reads the stored timestamp as the microseconds it is written in", async () => {
    const el = await mountCard();

    const shown = new Date(dateAttribute(el.shadowRoot.querySelector(".timestamp")));

    expect(shown.getTime()).toBe(ARRIVED_MS);
    // Read as milliseconds the same record lands tens of thousands of years out.
    expect(new Date(REQUEST.timestamp).getFullYear()).toBeGreaterThan(9999);
    expect(shown.getFullYear()).toBe(new Date(ARRIVED_MS).getFullYear());
  });

  it("draws it through the same helper as the table row for that record", async () => {
    const el = await mountCard();

    const fromHelper = document.createElement("div");
    render(renderDate(REQUEST.timestamp), fromHelper);

    // The whole node, not just the date it carries: a second way of drawing the same
    // instant is the drift this is here to stop.
    expect(drawn(el.shadowRoot.querySelector(".timestamp"))).toBe(drawn(fromHelper));
  });
});
