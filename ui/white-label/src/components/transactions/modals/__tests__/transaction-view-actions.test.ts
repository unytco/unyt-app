import { afterEach, describe, expect, it } from "vitest";
import { render } from "lit";

/**
 * Accept and Reject each disabled themselves only while the OTHER operation ran.
 * Shoelace's button honours `disabled` alone: `loading` adds a spinner and a
 * `cursor: wait` and does not block a click. So a control stayed live through its
 * own action, and a second click reached the handler.
 *
 * The footer is rendered on its own, as the party boxes are in
 * transaction-view-party-box.test.ts, so the assertion does not depend on the whole
 * store-backed modal mounting.
 */

import "../transaction-view";
import { TableType } from "../../../../utils/general";
import type { Transaction } from "../../../../types/transactions";

function commitment(): Transaction {
  return {
    id: "uhCkk_commitment",
    tx_type: "Commitment",
    amount: { "0": "-10" },
    counterparty: ["uhCAk_them"],
    creator: "uhCAk_them",
    history: [],
    completeness: "Complete",
    details: { Commitment: { proposal_hash: null, payload: "None" } },
  } as unknown as Transaction;
}

/** The footer as the action table renders it, for a view in the given state. */
function footer(state: { processing?: boolean; deleting?: boolean }): HTMLElement {
  const el = document.createElement("transaction-view") as any;
  el.tableType = TableType.Action;
  el.standalone = false;
  el._processing = state.processing ?? false;
  el._deleting = state.deleting ?? false;
  const container = document.createElement("div");
  render(el.renderFooterActions(commitment()), container);
  return container;
}

function buttonStates(container: HTMLElement): { label: string; disabled: boolean }[] {
  return [...container.querySelectorAll("sl-button")].map(button => ({
    label: button.textContent?.trim() ?? "",
    disabled: button.hasAttribute("disabled"),
  }));
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("a commitment's footer controls", () => {
  it("are all live when nothing is running", () => {
    const states = buttonStates(footer({}));

    expect(states.length).toBeGreaterThanOrEqual(2);
    expect(states.every(state => !state.disabled)).toBe(true);
  });

  it("are all inert while the accept they started runs", () => {
    const states = buttonStates(footer({ processing: true }));

    expect(states.length).toBeGreaterThanOrEqual(2);
    expect(states.filter(state => !state.disabled)).toEqual([]);
  });

  it("are all inert while the reject they started runs", () => {
    const states = buttonStates(footer({ deleting: true }));

    expect(states.length).toBeGreaterThanOrEqual(2);
    expect(states.filter(state => !state.disabled)).toEqual([]);
  });
});
