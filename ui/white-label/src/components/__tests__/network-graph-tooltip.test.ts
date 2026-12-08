import { afterEach, expect, it } from "vitest";
import "../network-graph";

function peerNode(agentData: Record<string, unknown>) {
  const handlers: Record<string, () => void> = {};
  return {
    handlers,
    id: () => "peer-1",
    data: (key: string) => ({ agentData, nodeKind: "peer" })[key],
    on: (event: string, handler: () => void) => {
      handlers[event] = handler;
    },
    popper: () => ({ destroy() {} }),
  };
}

afterEach(() => {
  document.body.innerHTML = "";
});

it("a peer's name is shown as text, never parsed as markup", () => {
  const name = '<img src="x" onerror="alert(1)">Mallory';
  const node = peerNode({ agentName: name, agentPubKey: "uhCAkpeer", agentIcon: new Blob() });
  const graph = document.createElement("network-graph") as any;
  graph.cy = { nodes: () => [node], on: () => {} };

  graph.attachNodePopovers();
  node.handlers["mouseover"]!();

  expect(document.body.querySelector(".agent-name")?.textContent).toBe(name);
  expect(document.body.querySelector("img[onerror]")).toBeNull();
});
