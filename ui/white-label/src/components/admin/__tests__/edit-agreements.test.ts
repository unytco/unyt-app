import { describe, it, expect, vi, afterEach } from "vitest";

const { copyToClipboardMock } = vi.hoisted(() => ({
  copyToClipboardMock: vi.fn(async (_text: string, _context?: string) => true),
}));

vi.mock("../../../utils/clipboard", () => ({ copyToClipboard: copyToClipboardMock }));

import "../edit-agreements";
import "../../identicon/identicon-component";
import type { CommonRAVEAgreements } from "../../../types/lane";

// happy-dom ships no canvas raster, and each option's identicon paints on one.
(HTMLCanvasElement.prototype as any).getContext = () =>
  new Proxy({}, { get: () => () => undefined, set: () => true });

const LANE_AGREEMENTS = [
  { id: "ag-cla", title: "Lane: credit limit adjustment" },
  { id: "ag-pos", title: "Lane: Collect payments then allocate" },
];

async function opened(draft: CommonRAVEAgreements): Promise<any> {
  const el: any = document.createElement("edit-agreements");
  el.draft = draft;
  el.laneAgreements = LANE_AGREEMENTS;
  el.isOpen = true;
  document.body.appendChild(el);
  await el.updateComplete;
  el.shadowRoot.querySelector("sl-dialog").dispatchEvent(new CustomEvent("sl-show"));
  await el.updateComplete;
  return el;
}

function adjustmentSelect(el: any): any {
  return el.shadowRoot.querySelector("sl-select");
}

async function save(el: any): Promise<CommonRAVEAgreements[]> {
  const saved: CommonRAVEAgreements[] = [];
  el.addEventListener("save", (e: CustomEvent) => saved.push(e.detail));
  el.shadowRoot.querySelector('sl-button[variant="primary"]').click();
  await el.updateComplete;
  return saved;
}

afterEach(() => {
  copyToClipboardMock.mockClear();
  document.body.innerHTML = "";
});

describe("edit-agreements: a lane's credit limit adjustment", () => {
  it("saves a lane naming none as naming none", async () => {
    const el = await opened({
      credit_limit_adjustment: null,
      bridging_agreement: null,
      proof_of_service: "ag-pos",
    });

    expect(await save(el)).toEqual([
      { credit_limit_adjustment: null, bridging_agreement: null, proof_of_service: "ag-pos" },
    ]);
  });

  it("offers (None), and choosing it saves the lane naming none", async () => {
    const el = await opened({
      credit_limit_adjustment: "ag-cla",
      bridging_agreement: null,
      proof_of_service: "ag-pos",
    });
    const select = adjustmentSelect(el);
    expect(select.querySelector('sl-option[value=""]')?.textContent).toBe("(None)");

    select.value = "";
    select.dispatchEvent(new Event("sl-change"));

    expect((await save(el))[0]?.credit_limit_adjustment).toBeNull();
  });
});

describe("edit-agreements: an agreement in the picker", () => {
  /** A person's press on `target`. */
  function press(target: Element): void {
    const init = { bubbles: true, composed: true, cancelable: true, button: 0 };
    target.dispatchEvent(new MouseEvent("mousedown", init));
    target.dispatchEvent(new MouseEvent("mouseup", init));
    (target as HTMLElement).click();
  }

  /**
   * `sl-select` takes the release that reaches it from inside an option as the choice.
   * happy-dom does not route an option's events into the select's own listbox, so the
   * option counts the releases that would.
   */
  async function pickerOption(id: string): Promise<{ option: any; releases: () => number }> {
    const el = await opened({
      credit_limit_adjustment: "ag-cla",
      bridging_agreement: null,
      proof_of_service: "ag-pos",
    });
    const option = adjustmentSelect(el).querySelector(`sl-option[value="${id}"]`);
    let releases = 0;
    option.addEventListener("mouseup", () => releases++);
    await option.querySelector("identicon-component").updateComplete;
    return { option, releases: () => releases };
  }

  it("copies the agreement's ID from its identicon, and the select never sees a choice", async () => {
    const { option, releases } = await pickerOption("ag-pos");

    press(option.querySelector("identicon-component").shadowRoot.querySelector("canvas"));

    expect(copyToClipboardMock).toHaveBeenCalledWith("ag-pos", expect.any(String));
    expect(releases()).toBe(0);
  });

  it("passes a press on the agreement's title on to the select, and copies nothing", async () => {
    const { option, releases } = await pickerOption("ag-pos");

    press(option.querySelector("span"));

    expect(releases()).toBe(1);
    expect(copyToClipboardMock).not.toHaveBeenCalled();
  });
});
