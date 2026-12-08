import { afterEach, expect, it, vi } from "vitest";
import cytoscape from "cytoscape";
import { edgeStatusColors, graphElements, trafficEdgeStyle } from "../network-graph";

/**
 * happy-dom computes no colours, so the engine's part is stood in for: these are the values
 * WebKitGTK computes for the app theme's success (`#b2d680`) and danger (`hsl(0 84.2% 60.2%)`)
 * tokens.
 */
const COMPUTED: Record<string, string> = {
  "--sl-color-success-500": "rgb(178, 214, 128)",
  "--sl-color-danger-500": "rgb(239, 68, 68)",
};

function traffic(overrides: Record<string, unknown> = {}) {
  return {
    isConnected: true,
    sentMb: 2,
    receivedMb: 1,
    isDirect: true,
    errors: 0,
    timeouts: 0,
    ...overrides,
  };
}

/** The graph's traffic edges for omar, whose gossip reports errors, and rob, whose does not. */
function trafficGraph(colors: { good: string; bad: string }) {
  return cytoscape({
    headless: true,
    styleEnabled: true,
    elements: graphElements([
      ["omar", traffic({ errors: 2 })],
      ["rob", traffic()],
    ]),
    style: [{ selector: 'edge[edgeType="primary"]', style: trafficEdgeStyle(colors) as any }],
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("draws a peer's lines in the theme's danger red while it reports errors, as a colour cytoscape reads", () => {
  vi.spyOn(window, "getComputedStyle").mockImplementation(element => {
    const variable = /var\((--[\w-]+)/.exec(element.getAttribute("style") ?? "")?.[1] ?? "";
    return { color: COMPUTED[variable] ?? "" } as CSSStyleDeclaration;
  });
  const cy = trafficGraph(edgeStatusColors(document.body));

  for (const edge of ["edge-out-omar", "edge-in-omar"]) {
    expect(cy.$id(edge).style("line-color")).toBe("rgb(239,68,68)");
    expect(cy.$id(edge).style("target-arrow-color")).toBe("rgb(239,68,68)");
  }
  expect(cy.$id("edge-out-rob").style("line-color")).toBe("rgb(178,214,128)");

  // Handed the danger token as the theme writes it, cytoscape falls back to its grey.
  const raw = trafficGraph({ good: "#b2d680", bad: "hsl(0 84.2% 60.2%)" });
  expect(raw.$id("edge-out-omar").style("line-color")).toBe("rgb(153,153,153)");
});
