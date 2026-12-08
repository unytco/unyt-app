import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render } from "lit";

const { loadAllAgreementsMock, setupLanesMock } = vi.hoisted(() => ({
  loadAllAgreementsMock: vi.fn(),
  setupLanesMock: vi.fn(),
}));

vi.mock("../../../utils/init_script", () => ({
  loadAllAgreements: loadAllAgreementsMock,
  setupLanes: setupLanesMock,
}));

import { PrototypeView } from "../prototype-view";
import { connectionService } from "../../../services";

const REFUSAL = '"_lane_credit_limit_adjustment_unyt" has no "oracle" role to authorize';

function renderLaneBlock(view: any): HTMLElement {
  const container = document.createElement("div");
  render(view.renderTroubleshootingTab(), container);
  return container;
}

function laneSetupError(container: HTMLElement): Element | null {
  return container.querySelector('[data-testid="prototype-lane-setup-error"]');
}

function actAsProgenitor(isProgenitor: boolean): void {
  connectionService.unytStore = { boot: { get: () => ({ isProgenitor }) } } as any;
}

beforeEach(() => {
  loadAllAgreementsMock.mockReset();
  setupLanesMock.mockReset();
  actAsProgenitor(true);
});

afterEach(() => {
  connectionService.unytStore = undefined;
});

describe("prototype-view: Lane Configuration", () => {
  it("shows why the network's agreements failed to load", async () => {
    loadAllAgreementsMock.mockRejectedValue(new Error(REFUSAL));
    const view: any = new PrototypeView();

    await view.loadRequiredAgreements();

    const alert = laneSetupError(renderLaneBlock(view));
    expect(alert?.getAttribute("variant")).toBe("danger");
    expect(alert?.textContent).toContain(REFUSAL);
  });

  it("shows why Initialize Lane failed", async () => {
    setupLanesMock.mockRejectedValue(new Error(REFUSAL));
    const view: any = new PrototypeView();
    view.globalDefinitionExists = true;
    view.selectedNetworkConfigId = "holo-hosting";
    view.swimlaneAgreements = new Map([
      ["a", "1"],
      ["b", "2"],
      ["c", "3"],
    ]);

    const initialize = renderLaneBlock(view).querySelector("sl-button") as HTMLElement;
    // A detached sl-button has no inner button for its own click() to press.
    initialize.dispatchEvent(new MouseEvent("click"));
    await vi.waitFor(() => expect(view.swimlaneInitializing).toBe(false));

    expect(laneSetupError(renderLaneBlock(view))?.textContent).toContain(
      `Failed to initialize the lane: ${REFUSAL}`
    );
  });
});

describe("prototype-view: writing lanes is the progenitor's", () => {
  function subTabs(view: any): string[] {
    const container = document.createElement("div");
    render(view.renderSubHeader(), container);
    return Array.from(container.querySelectorAll(".tab")).map(tab =>
      (tab.textContent || "").trim()
    );
  }

  it("offers the progenitor Lane Configuration and Automation", () => {
    const view: any = new PrototypeView();

    expect(renderLaneBlock(view).querySelector(".troubleshooting-lane-block")).toBeTruthy();
    expect(subTabs(view)).toContain("Automation");
  });

  it("offers neither to anyone else", () => {
    actAsProgenitor(false);
    const view: any = new PrototypeView();

    expect(renderLaneBlock(view).querySelector(".troubleshooting-lane-block")).toBeNull();
    expect(renderLaneBlock(view).querySelector("troubleshooting-tools")).toBeTruthy();
    expect(subTabs(view)).not.toContain("Automation");
  });
});
