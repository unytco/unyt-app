import { describe, it, expect, afterEach, vi } from "vitest";

// Shoelace's <sl-select> drives the Web Animations API when its listbox opens and
// closes; happy-dom has no implementation, so give it inert stubs.
(globalThis.Element.prototype as any).getAnimations ??= () => [];
(globalThis.Element.prototype as any).animate ??= () => ({
  cancel: () => {},
  finished: Promise.resolve(),
  addEventListener: (type: string, cb: () => void) => {
    if (type === "finish") queueMicrotask(cb);
  },
  removeEventListener: () => {},
});

// unit-type-properties leaves registering these to whichever module loads first in
// the app; the last test needs the real ones to decide what a pick does.
import "@shoelace-style/shoelace/dist/components/select/select.js";
import "@shoelace-style/shoelace/dist/components/option/option.js";
import "../unit-type-properties";
import { StateSummaryFunction } from "../../../types/lane";
import { getCopy } from "../../../copy/copy";

async function mount(props: Record<string, unknown>): Promise<any> {
  const el: any = document.createElement("unit-type-properties");
  Object.assign(el, props);
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

const summaryOptions = (el: any): { value: string | null; label: string; disabled: boolean }[] =>
  Array.from(el.shadowRoot.querySelectorAll("#summary-function sl-option")).map((option: any) => ({
    value: option.getAttribute("value"),
    label: (option.textContent ?? "").replace(/\s+/g, " ").trim(),
    disabled: option.hasAttribute("disabled"),
  }));

const optionFor = (el: any, summary: StateSummaryFunction) =>
  summaryOptions(el).find(option => option.value === summary);

/**
 * sl-select takes an option on mouseup, through a listener on its own shadow root.
 * happy-dom does not retarget a composed event from a slotted node into a shadow
 * root, so a dispatched mouseup never arrives; calling the listener is what reaches
 * the guard that decides whether a disabled option can be taken.
 */
async function pick(el: any, summary: StateSummaryFunction): Promise<void> {
  const select = el.shadowRoot.querySelector("#summary-function");
  await select.updateComplete;
  select.handleOptionClick({
    target: el.shadowRoot.querySelector(`#summary-function sl-option[value="${summary}"]`),
  });
  await select.updateComplete;
  await el.updateComplete;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("unit-type-properties summary function", () => {
  it("shows Average, disabled and labelled as coming soon", async () => {
    const el = await mount({
      unitTypeName: "RatedUnit",
      properties: { summary_function: StateSummaryFunction.Balance },
    });

    expect(optionFor(el, StateSummaryFunction.Average)).toEqual({
      value: StateSummaryFunction.Average,
      label: `${getCopy("average-summary")} (${getCopy("coming-soon")})`,
      disabled: true,
    });
  });

  it("leaves every implemented summary function selectable", async () => {
    const el = await mount({
      unitTypeName: "RatedUnit",
      properties: { summary_function: StateSummaryFunction.Balance },
    });

    expect(
      summaryOptions(el)
        .filter(option => !option.disabled)
        .map(option => option.value)
    ).toEqual([
      StateSummaryFunction.Balance,
      StateSummaryFunction.List,
      StateSummaryFunction.Links,
      StateSummaryFunction.Verbose,
    ]);
  });

  it("takes a pick of Links and refuses a pick of Average", async () => {
    const el = await mount({
      unitTypeName: "RatedUnit",
      properties: { summary_function: StateSummaryFunction.Balance },
    });
    const changed = vi.fn();
    el.addEventListener("properties-changed", changed);

    await pick(el, StateSummaryFunction.Average);
    expect(changed).not.toHaveBeenCalled();

    await pick(el, StateSummaryFunction.Links);
    expect(changed.mock.calls[0]?.[0].detail.properties.summary_function).toBe(
      StateSummaryFunction.Links
    );
  });
});
