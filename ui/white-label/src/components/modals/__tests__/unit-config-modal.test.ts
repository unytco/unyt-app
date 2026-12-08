import { describe, it, expect, afterEach, vi } from "vitest";

// sl-icon fetches SVGs against happy-dom's default origin; short-circuit the
// network with an always-404.
globalThis.fetch = (async () => new Response("", { status: 404 })) as any;

// Shoelace's <sl-dialog> drives the Web Animations API when `open` toggles;
// happy-dom has no implementation, so give it inert stubs (animations finish
// immediately).
(globalThis.Element.prototype as any).getAnimations ??= () => [];
(globalThis.Element.prototype as any).animate ??= () => ({
  cancel: () => {},
  finished: Promise.resolve(),
  addEventListener: (type: string, cb: () => void) => {
    if (type === "finish") queueMicrotask(cb);
  },
  removeEventListener: () => {},
});

import "../unit-config-modal";
import { StateSummaryFunction, type UnitConfigModalData } from "../../../types/lane";
import { getCopy } from "../../../copy/copy";

const ratedUnit = (summary_function: StateSummaryFunction): UnitConfigModalData => ({
  unit_symbol: "RNK",
  unit_name: "Rank",
  unit_description: "",
  unit_color: "#111111",
  unit_type: { RatedUnit: { summary_function } },
});

/**
 * A rated unit only reaches this modal read only. With the type editable,
 * `select-unit-type` rewrites it to a monetary unit before the user touches anything.
 */
async function mount(unitData: UnitConfigModalData): Promise<any> {
  const el: any = document.createElement("unit-config-modal");
  el.open = true;
  el.typeEditable = false;
  el.unitData = unitData;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

async function save(el: any): Promise<void> {
  el.shadowRoot.querySelector('.modal-footer sl-button[variant="primary"]').click();
  await el.updateComplete;
}

const errors = (el: any): string[] =>
  Array.from(el.shadowRoot.querySelectorAll(".error-message")).map((node: any) =>
    (node.textContent ?? "").trim()
  );

afterEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("unit-config-modal rated unit", () => {
  it("refuses to save an average summary, saying it is not implemented", async () => {
    const el = await mount(ratedUnit(StateSummaryFunction.Average));
    const saved = vi.fn();
    el.addEventListener("save-unit", saved);

    await save(el);

    expect(saved).not.toHaveBeenCalled();
    expect(errors(el)).toEqual([getCopy("average-not-implemented")]);
  });

  it("saves a summary function that is implemented", async () => {
    const el = await mount(ratedUnit(StateSummaryFunction.Balance));
    const saved = vi.fn();
    el.addEventListener("save-unit", saved);

    await save(el);

    expect(errors(el)).toEqual([]);
    expect(saved).toHaveBeenCalledTimes(1);
    expect(saved.mock.calls[0]?.[0].detail.unit.unit_type).toEqual({
      RatedUnit: { summary_function: StateSummaryFunction.Balance },
    });
  });
});
