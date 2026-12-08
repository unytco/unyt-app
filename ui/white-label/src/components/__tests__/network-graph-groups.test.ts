import { afterEach, describe, expect, it, vi } from "vitest";
import { dhtLocationFrom32, encodeHashToBase64 } from "@holochain/client";
import { fillCopy, getCopy } from "../../copy/copy";
import { graphElements } from "../network-graph";

/** A real agent: the 32-byte kitsune2 id an agent info carries, and the AgentPubKey it names. */
function agent(seed: number) {
  const core = new Uint8Array(32).map((_, i) => (seed * 37 + i * 11) % 256);
  const full = new Uint8Array([132, 32, 36, ...core, ...dhtLocationFrom32(core)]);
  const kitsuneId = btoa(String.fromCharCode(...core))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return { kitsuneId, pubKey: encodeHashToBase64(full) };
}

/** An agent info as `AdminWebsocket.agentInfo` returns it: signed JSON holding JSON. */
function agentInfo(kitsuneId: string, url: string | null) {
  return JSON.stringify({
    agentInfo: JSON.stringify({
      agent: kitsuneId,
      space: "c3BhY2U",
      createdAt: "1790000000000000",
      expiresAt: "1790001200000000",
      isTombstone: url === null,
      url,
      storageArc: [0, 4294967295],
    }),
    signature: "c2ln",
  });
}

/** kitsune2's iroh peer url: the relay url, then the transport endpoint's id. */
const RELAY = "https://iroh-relay-unyt.holochain.org:443";

/** One transport connection, as `dumpNetworkStats` reports it, to the endpoint `pubKey`. */
function connection(pubKey: string, isDirect: boolean) {
  return {
    pub_key: pubKey,
    send_message_count: 40,
    send_bytes: 3 * 1024 * 1024,
    recv_message_count: 30,
    recv_bytes: 2 * 1024 * 1024,
    opened_at_s: 1790000000,
    is_direct: isDirect,
  };
}

/** Runs the graph's own merge of agent infos and transport stats, keyed by contact name. */
async function combine(
  infos: string[],
  names: Map<string, string>,
  me: string,
  connections: unknown[] = []
) {
  const graph = document.createElement("network-graph") as any;
  graph.myPubKey = me;
  graph.getNetworkAgent = async (pubKey: string) => {
    const name = names.get(pubKey);
    return name ? { name, pubkey: pubKey } : null;
  };
  graph.agentInfos = infos;
  graph.stats = { connections };
  await graph.combineAgentData();
  const data: Record<string, any> = {};
  for (const value of Object.values(graph._combinedAgentData) as any[]) {
    data[value.agentName] = value;
  }
  const ringOrder = (Object.values(graph._combinedAgentData) as any[]).map(v => v.agentName);
  return { graph, data, ringOrder };
}

/** The connection line of the hover card the graph opens over a peer. */
function connectionLine(graph: any, peerData: Record<string, unknown>): string {
  // An avatar file, because the drawn identicons need a canvas, which happy-dom has not.
  const agentData = { ...peerData, agentIcon: new Blob() };
  const handlers: Record<string, () => void> = {};
  const node = {
    id: () => String(peerData["agentPubKey"]),
    data: (key: string) => ({ agentData, nodeKind: "peer" })[key],
    on: (event: string, handler: () => void) => {
      handlers[event] = handler;
    },
    popper: () => ({ destroy() {} }),
  };
  graph.cy = { nodes: () => [node], on: () => {} };
  graph.attachNodePopovers();
  handlers["mouseover"]!();
  const card = document.body.lastElementChild!;
  const line = `${card.querySelector(".connection-status")!.textContent} | ${card.querySelectorAll("li")[2]!.textContent!.trim()}`;
  graph.cleanupTooltips();
  return line;
}

function peer(overrides: Record<string, unknown> = {}) {
  return {
    isConnected: true,
    sentMb: 2,
    receivedMb: 1,
    sentMessages: 5,
    receivedMessages: 4,
    errors: 0,
    timeouts: 0,
    isDirect: true,
    isGroupedConductor: false,
    conductorGroupId: null,
    ...overrides,
  };
}

const grouped = { isGroupedConductor: true, conductorGroupId: "C1" };

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the graph's elements", () => {
  it("are Me and one node per peer, with no node for a conductor group", () => {
    const { nodes, edges } = graphElements([
      ["ana", peer(grouped)],
      ["rob", peer({ isDirect: false })],
      ["kenji", peer(grouped)],
    ]);

    expect(nodes.map(n => [n.data.id, n.data["nodeKind"]])).toEqual([
      ["me", "me"],
      ["ana", "peer"],
      ["rob", "peer"],
      ["kenji", "peer"],
    ]);
    const ids = new Set(nodes.map(n => n.data.id));
    expect(edges.every(e => ids.has(e.data.source) && ids.has(e.data.target))).toBe(true);
    expect(new Set(edges.map(e => e.data["edgeType"]))).toEqual(new Set(["primary", "background"]));
  });

  it("give a grouped agent its own traffic edges to Me, drawn as for any other agent", () => {
    const traffic = { sentMb: 12, receivedMb: 9, isDirect: false, errors: 2 };
    const { edges } = graphElements([
      ["ana", peer({ ...grouped, ...traffic })],
      ["rob", peer(traffic)],
    ]);
    const primary = (id: string) =>
      edges
        .filter(
          e => e.data["edgeType"] === "primary" && [e.data.source, e.data.target].includes(id)
        )
        .map(({ data: { id: _id, source, target, ...style } }) => ({
          from: source === id ? "peer" : source,
          to: target === id ? "peer" : target,
          ...style,
        }));

    expect(primary("ana")).toEqual([
      { from: "me", to: "peer", sentMb: 12, edgeType: "primary", status: "bad", isDirect: false },
      {
        from: "peer",
        to: "me",
        receivedMb: 9,
        edgeType: "primary",
        status: "bad",
        isDirect: false,
      },
    ]);
    expect(primary("ana")).toEqual(primary("rob"));
  });

  it("give a grouped agent that has exchanged nothing no traffic edges, as for any other agent", () => {
    const idle = { sentMb: 0, receivedMb: 0, sentMessages: 0, receivedMessages: 0 };
    const { edges } = graphElements([
      ["ana", peer({ ...grouped, ...idle })],
      ["rob", peer(idle)],
    ]);

    expect(edges.filter(e => e.data["edgeType"] === "primary")).toEqual([]);
  });
});

describe("conductor groups", () => {
  it("number the agents that share a conductor's url, and leave every other agent out", async () => {
    const [me, ana, kenji, lena, omar, rob, tom] = [1, 2, 3, 4, 5, 6, 7].map(agent);
    const names = new Map([
      [ana!.pubKey, "ana"],
      [kenji!.pubKey, "kenji"],
      [lena!.pubKey, "lena"],
      [omar!.pubKey, "omar"],
      [rob!.pubKey, "rob"],
      [tom!.pubKey, "tom"],
    ]);
    const { data } = await combine(
      [
        agentInfo(me!.kitsuneId, `${RELAY}/a0`),
        // Two conductors, two agents each. Group ids follow the sorted urls.
        agentInfo(lena!.kitsuneId, `${RELAY}/b2`),
        agentInfo(ana!.kitsuneId, `${RELAY}/b1`),
        agentInfo(omar!.kitsuneId, `${RELAY}/b2`),
        agentInfo(kenji!.kitsuneId, `${RELAY}/b1`),
        // On the same relay, but its own conductor.
        agentInfo(rob!.kitsuneId, `${RELAY}/b3`),
        // A tombstone carries no url.
        agentInfo(tom!.kitsuneId, null),
      ],
      names,
      me!.pubKey
    );

    const group = (name: string) => [data[name].conductorGroupId, data[name].isGroupedConductor];
    expect(Object.keys(data).sort()).toEqual(["ana", "kenji", "lena", "omar", "rob", "tom"]);
    expect(group("ana")).toEqual(["C1", true]);
    expect(group("kenji")).toEqual(["C1", true]);
    expect(group("lena")).toEqual(["C2", true]);
    expect(group("omar")).toEqual(["C2", true]);
    expect(group("rob")).toEqual([null, false]);
    expect(group("tom")).toEqual([null, false]);
  });
});

describe("a conductor's one connection", () => {
  const [me, ana, kenji] = [1, 2, 3].map(agent);
  const names = new Map([
    [ana!.pubKey, "ana"],
    [kenji!.pubKey, "kenji"],
  ]);
  const dump = [
    agentInfo(me!.kitsuneId, `${RELAY}/a0`),
    agentInfo(ana!.kitsuneId, `${RELAY}/b1`),
    agentInfo(kenji!.kitsuneId, `${RELAY}/b1`),
  ];

  it("is credited to the group member first on the ring, whatever order the dump lists them in", async () => {
    for (const infos of [dump, [...dump].reverse()]) {
      const { data, ringOrder } = await combine(infos, names, me!.pubKey, [connection("b1", true)]);
      const [first, second] = ringOrder;

      expect(data[first!].isConnected).toBe(true);
      expect(data[first!].sentMb).toBe(3);
      expect(data[second!].isConnected).toBeUndefined();
    }
  });

  it("is named in the hover card of a member that has none of its own", async () => {
    const { graph, data, ringOrder } = await combine(dump, names, me!.pubKey, [
      connection("b1", true),
    ]);
    const [holder, sharer] = ringOrder;

    expect(connectionLine(graph, data[sharer!])).toBe(
      `${fillCopy("conductor-group-shared-connection", { group: "C1", name: holder! })} | ${getCopy("direct-connection")}`
    );
    expect(connectionLine(graph, data[holder!])).toBe(
      `${getCopy("connected")} | ${getCopy("direct-connection")}`
    );
  });

  it("leaves every member Not connected when the group has no connection", async () => {
    const { graph, data } = await combine(dump, names, me!.pubKey);

    for (const name of ["ana", "kenji"]) {
      expect(connectionLine(graph, data[name])).toBe(
        `${getCopy("not-connected")} | ${getCopy("relayed-connection")}`
      );
    }
  });
});

describe("a conductor group chip", () => {
  async function chipInGraph() {
    const graph = document.createElement("network-graph") as any;
    document.body.appendChild(graph);
    await graph.updateComplete;
    // Labels live inside the graph's frame; the chip markup is the label template's own.
    const label = document.createElement("div");
    label.innerHTML = graph.groupChipHtml(peer(grouped), 12);
    graph.shadowRoot.firstElementChild.append(label);
    const chip = label.querySelector(".conductor-group-chip") as HTMLElement;
    const tooltip = () => graph.shadowRoot.querySelector('[role="tooltip"]') as HTMLElement;
    const popup = () => graph.shadowRoot.querySelector("sl-popup") as any;
    return { graph, chip, tooltip, popup };
  }

  it("is reached by keyboard and explains its group on focus, until Escape", async () => {
    const { graph, chip, tooltip, popup } = await chipInGraph();
    expect(chip.textContent).toBe("C1");
    expect(chip.tabIndex).toBe(0);

    chip.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
    await graph.updateComplete;

    const text = fillCopy("conductor-group-tooltip", { group: "C1" });
    expect(text).toContain("C1");
    expect(tooltip().textContent!.trim()).toBe(text);
    expect(popup().active).toBe(true);
    expect(popup().anchor).toBe(chip);
    expect(graph.shadowRoot.getElementById(chip.getAttribute("aria-describedby"))).toBe(tooltip());

    // The dialog around the graph closes on Escape too; the first one only closes the tooltip.
    const dialogEscape = vi.fn();
    document.addEventListener("keydown", dialogEscape);
    chip.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true })
    );
    await graph.updateComplete;
    document.removeEventListener("keydown", dialogEscape);

    expect(popup().active).toBe(false);
    expect(tooltip().textContent!.trim()).toBe("");
    expect(dialogEscape).not.toHaveBeenCalled();
  });

  it("explains its group while the pointer is over it", async () => {
    const { graph, chip, tooltip, popup } = await chipInGraph();

    chip.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, composed: true }));
    await graph.updateComplete;
    expect(tooltip().textContent!.trim()).toBe(
      fillCopy("conductor-group-tooltip", { group: "C1" })
    );

    chip.dispatchEvent(
      new MouseEvent("mouseout", { bubbles: true, composed: true, relatedTarget: graph })
    );
    await graph.updateComplete;
    expect(popup().active).toBe(false);
  });

  it("is drawn alike for every group, which only its id tells apart", () => {
    const graph = document.createElement("network-graph") as any;
    const c1 = graph.groupChipHtml(peer(grouped), 12);
    const c2 = graph.groupChipHtml(peer({ ...grouped, conductorGroupId: "C2" }), 12);

    expect(c2).toBe(c1.replaceAll("C1", "C2"));
  });

  it("is not drawn for an agent outside any group", () => {
    const graph = document.createElement("network-graph") as any;

    expect(graph.groupChipHtml(peer(), 12)).toBe("");
  });
});
