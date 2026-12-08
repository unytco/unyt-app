import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../dropdowns/select-contact", () => ({}));
vi.mock("../../contacts/contact-label", () => ({}));

import "../edit-special-agents";
import { getCopy } from "../../../copy/copy";
import type { SpecialAgents } from "../../../types/lane";

const BRIDGE = { pub_key: "uhCAk_bridge", address_book_data: { name: "Bridge" } };
const RESERVER = { pub_key: "uhCAk_reserver", address_book_data: { name: "Reserver" } };

async function opened(draft: SpecialAgents, globalLane = true): Promise<any> {
  const el: any = document.createElement("edit-special-agents");
  el.draft = draft;
  el.globalLane = globalLane;
  el.isOpen = true;
  document.body.appendChild(el);
  await el.updateComplete;
  el.shadowRoot.querySelector("sl-dialog").dispatchEvent(new CustomEvent("sl-show"));
  await el.updateComplete;
  return el;
}

function picker(el: any, label: string): any {
  const section = [...el.shadowRoot.querySelectorAll(".section")].find(
    (s: Element) => s.querySelector("label")?.textContent === label
  );
  return section?.querySelector("select-contact");
}

async function pick(el: any, label: string, pubkey: string): Promise<void> {
  picker(el, label).dispatchEvent(new CustomEvent("contact-selected", { detail: { pubkey } }));
  await el.updateComplete;
}

async function save(el: any): Promise<SpecialAgents> {
  const saved: SpecialAgents[] = [];
  el.addEventListener("save", (e: CustomEvent) => saved.push(e.detail));
  el.shadowRoot.querySelector('sl-button[variant="primary"]').click();
  await el.updateComplete;
  return saved[0]!;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("edit-special-agents: the HOT Reserve", () => {
  const LABEL = getCopy("hot-reserve");

  it("shows the reserver the lane names, beside its bridging agent", async () => {
    const el = await opened({ bridging_agent: BRIDGE, reserver: RESERVER, ops_accounts: [] });

    const labels = [...el.shadowRoot.querySelectorAll(".section label")].map(l => l.textContent);
    expect(labels.indexOf(LABEL)).toBe(labels.indexOf(getCopy("bridging-agent")) + 1);
    expect(picker(el, LABEL).selectedPubkey).toBe(RESERVER.pub_key);
  });

  it("keeps the lane's reserver when another special agent changes", async () => {
    const el = await opened({ bridging_agent: BRIDGE, reserver: RESERVER, ops_accounts: [] });

    await pick(el, getCopy("bridging-agent"), "uhCAk_other");

    expect((await save(el)).reserver).toEqual(RESERVER);
  });

  it("writes a reserver chosen in its place, with no contact data of the one it replaced", async () => {
    const el = await opened({ bridging_agent: BRIDGE, reserver: RESERVER, ops_accounts: [] });

    await pick(el, LABEL, "uhCAk_next");

    expect((await save(el)).reserver).toEqual({ pub_key: "uhCAk_next", address_book_data: {} });
  });

  it("keeps what was picked when an overlay inside the dialog opens or closes", async () => {
    const el = await opened({ bridging_agent: BRIDGE, reserver: RESERVER, ops_accounts: [] });
    const closed = vi.fn();
    el.addEventListener("close", closed);
    await pick(el, LABEL, "uhCAk_next");

    for (const type of ["sl-show", "sl-hide"]) {
      picker(el, LABEL).dispatchEvent(new CustomEvent(type, { bubbles: true, composed: true }));
    }
    await el.updateComplete;

    expect(closed).not.toHaveBeenCalled();
    expect((await save(el)).reserver?.pub_key).toBe("uhCAk_next");
  });

  it("calls a named lane's reserver a Reserver", async () => {
    const el = await opened(
      { bridging_agent: BRIDGE, reserver: RESERVER, ops_accounts: [] },
      false
    );

    expect(picker(el, getCopy("reserver")).selectedPubkey).toBe(RESERVER.pub_key);
    expect(picker(el, LABEL)).toBeUndefined();
  });

  it("names no reserver once it is cleared, and none on a lane that names none", async () => {
    const cleared = await opened({ bridging_agent: BRIDGE, reserver: RESERVER, ops_accounts: [] });
    await pick(cleared, LABEL, "");
    const none = await opened({ bridging_agent: BRIDGE, ops_accounts: [] });

    expect((await save(cleared)).reserver).toBeUndefined();
    expect((await save(none)).reserver).toBeUndefined();
  });
});

describe("edit-special-agents: the unit issuers", () => {
  it("keeps the agents who can issue each restricted unit when another special agent changes", async () => {
    const unitIssuers = { "7": ["uhCAk_issuer_a", "uhCAk_issuer_b"] };
    const el = await opened({
      bridging_agent: BRIDGE,
      ops_accounts: [],
      unit_issuers: unitIssuers,
    });

    await pick(el, getCopy("bridging-agent"), "uhCAk_other");

    expect((await save(el)).unit_issuers).toEqual(unitIssuers);
  });
});
