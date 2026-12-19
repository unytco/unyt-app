import { afterEach, describe, expect, it } from "vitest";
import "../update-banner";
import { saveCloseSummaryText } from "../../../services/migration-close-service";

const DEFAULT_WIDTH = window.innerWidth;

async function mount(width: number, props: Record<string, unknown> = {}): Promise<any> {
  window.innerWidth = width;
  const el: any = document.createElement("migration-update-banner");
  Object.assign(el, { count: 1, ...props });
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

const moreButtons = (el: any): HTMLButtonElement[] => [
  ...el.shadowRoot.querySelectorAll('[data-testid="unyt-banner-more"]'),
];

afterEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  window.innerWidth = DEFAULT_WIDTH;
});

describe("migration-update-banner at phone width", () => {
  it("keeps each banner to one line, and More opens the one it sits in", async () => {
    const el = await mount(360);
    moreButtons(el)[0]!.click();
    await el.updateComplete;

    expect(moreButtons(el).map(b => b.getAttribute("aria-expanded"))).toEqual(["true", "false"]);
  });

  it("keeps the migrated banner to its first action until More opens it", async () => {
    saveCloseSummaryText("Alpha\n  HOT: 5");
    const el = await mount(360, { variant: "migrated" });
    const copySummary = () =>
      el.shadowRoot.querySelector('[data-testid="unyt-migrated-copy-summary"]');
    expect(copySummary()).toBeNull();

    moreButtons(el)[0]!.click();
    await el.updateComplete;

    expect(copySummary()).not.toBeNull();
  });

  it("shows every banner whole on a wider screen", async () => {
    expect(moreButtons(await mount(1280))).toEqual([]);
  });
});
