import { css, html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { customStyles } from "../styles/custom-css";
import { sharedStyles } from "../styles/global-css";
import "./contacts/contact-label";
import {
  DumpNetworkMetricsResponse,
  DumpNetworkStatsResponse,
  HoloHashB64,
} from "@holochain/client";
import "@shoelace-style/shoelace/dist/components/popup/popup.js";
import { fillCopy, getCopy } from "../copy/copy";
import { fireAndForget } from "../utils/fire-and-forget";
import cytoscape from "cytoscape";
// @ts-ignore - cytoscape-node-html-label doesn't have proper TypeScript types
import nodeHtmlLabel from "cytoscape-node-html-label";
// @ts-ignore - cytoscape-popper doesn't have proper TypeScript types
import popper from "cytoscape-popper";
import blake from "blakejs";
import { encodeHashToBase64 } from "@holochain/client";
import { renderNetworkIcon } from "./identicon/network.js";
import { renderBishopIcon } from "./identicon/bishop";
import { renderDiscIcon } from "./identicon/discs";
import { copyToClipboard } from "../utils/clipboard";
import { formatTimestamp, truncateHash } from "../utils/formatters";

// Register the extensions with cytoscape once
nodeHtmlLabel(cytoscape);
cytoscape.use(popper);

/** Scale factor at 3 nodes total (agentCount = 2); used as floor so nodes don't shrink below this as graph expands */
const SCALE_FACTOR_AT_3_NODES = 1 / (1 + 2 * 0.08);
const PEERS_PER_PAGE = 12;
const GROUP_TOOLTIP_ID = "conductor-group-tooltip";

export type NetworkAgent = {
  name: string;
  pubkey: string;
  iconFile?: Blob;
  iconStyle?: string;
};

/**
 * What cytoscape draws for one page of peers: Me, each peer, a pair of traffic edges between
 * Me and every peer that has exchanged data, and a faint mesh between the peers.
 */
export function graphElements(peers: Array<[string, any]>): cytoscape.ElementsDefinition {
  const nodes: cytoscape.NodeDefinition[] = [
    { data: { id: "me", label: "me", nodeKind: "me", isCopied: false } },
  ];
  const edges: cytoscape.EdgeDefinition[] = [];

  for (const [agentId, agentData] of peers) {
    nodes.push({
      data: {
        id: agentId,
        label: agentId,
        nodeKind: "peer",
        agentData,
        isConnected: agentData.isConnected ? "yes" : "no",
        isCopied: false,
      },
    });

    const hasConnection =
      agentData.sentMb > 0 ||
      agentData.receivedMb > 0 ||
      agentData.sentMessages > 0 ||
      agentData.receivedMessages > 0;
    if (!hasConnection) continue;

    const status = agentData.errors > 0 || agentData.timeouts > 0 ? "bad" : "good";
    const isDirect = agentData.isDirect || false;
    edges.push({
      data: {
        id: `edge-out-${agentId}`,
        source: "me",
        target: agentId,
        sentMb: agentData.sentMb || 0,
        edgeType: "primary",
        status,
        isDirect,
      },
    });
    edges.push({
      data: {
        id: `edge-in-${agentId}`,
        source: agentId,
        target: "me",
        receivedMb: agentData.receivedMb || 0,
        edgeType: "primary",
        status,
        isDirect,
      },
    });
  }

  if (peers.length <= 30) {
    for (let i = 0; i < peers.length; i++) {
      for (let j = i + 1; j < peers.length; j++) {
        const source = peers[i]![0];
        const target = peers[j]![0];
        edges.push({
          data: { id: `bg-edge-${source}-${target}`, source, target, edgeType: "background" },
        });
      }
    }
  }

  return { nodes, edges };
}

/**
 * The theme's colours for good and bad traffic, as the engine computes them. Cytoscape reads only
 * hex, colour names and comma-separated rgb() and hsl(), so it draws a theme colour written as
 * `hsl(0 84.2% 60.2%)` in its default grey; a computed sRGB colour is always `rgb(r, g, b)`.
 */
export function edgeStatusColors(host: Element): { good: string; bad: string } {
  const computed = (variable: string, fallback: string) => {
    const probe = document.createElement("span");
    probe.setAttribute("style", `color: var(${variable}, ${fallback})`);
    host.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  };
  return {
    good: computed("--sl-color-success-500", "#40c057"),
    bad: computed("--sl-color-danger-500", "#fa5252"),
  };
}

/** A traffic edge: wider for more MB, red while gossip with its peer reports errors or timeouts,
 * dashed when relayed. */
export function trafficEdgeStyle(colors: { good: string; bad: string }) {
  const statusColor = (ele: any) => (ele.data("status") === "bad" ? colors.bad : colors.good);
  return {
    width: (ele: any) => {
      const dataMb = Math.max(ele.data("sentMb") || 0, ele.data("receivedMb") || 0);
      // Logarithmic, so a heavy peer does not drown the rest.
      return Math.max(1.5, Math.min(6, 1.5 + Math.log10(dataMb + 1) * 2));
    },
    "line-color": statusColor,
    "target-arrow-shape": "triangle",
    "target-arrow-color": statusColor,
    "curve-style": "bezier",
    "control-point-step-size": 40,
    "line-style": (ele: any) => (ele.data("isDirect") ? "solid" : "dashed"),
    "line-dash-pattern": [6, 4],
    "line-dash-offset": 24,
    "z-index": 10,
    opacity: 0.8,
  };
}

@customElement("network-graph")
export class NetworkGraph extends LitElement {
  @property({ type: Object }) stats: DumpNetworkStatsResponse | null = null;
  @property({ type: Object }) metrics: DumpNetworkMetricsResponse | null = null;
  @property({ type: Array }) agentInfos: any[] = [];
  @property({ type: String }) myPubKey: string = "";
  @property({ type: Function }) getNetworkAgent: (agentId: string) => Promise<NetworkAgent | null> =
    async () => null;
  @property({ type: Number }) mockNodeCount: number = 0;
  @state() private _myNetworkAgent: NetworkAgent | null = null;
  @state() private _combinedAgentData: { [key: string]: any } = {};
  @state() private _isInitialRender: boolean = true;
  @state() private _isGraphLoading: boolean = true;
  @state() private _isGraphReady: boolean = false;
  private _copiedNodeId: string | null = null;
  @state() private _totalAgentCount: number = 0;
  @state() private _displayedAgentCount: number = 0;
  @state() private _currentPage: number = 0;
  /**
   * The group chip whose tooltip is open. One tooltip outside the labels serves every chip: each
   * label is parsed from a string inside its own stacking context, so a tooltip placed in a label
   * would paint under the labels after it.
   */
  @state() private _groupTooltip: { chip: HTMLElement; text: string } | null = null;
  private cy: any = null;
  private activeTooltips: Array<{ popper: any; element: HTMLElement }> = [];
  private activeHoverTooltip: { nodeId: string; close: () => void } | null = null;
  private activeContactTooltip: { element: HTMLElement; agentPubKey: string } | null = null;
  private _copyBadgeVersion = 0;
  private animationFrameId: number | null = null;
  private copiedTimeout: any = null;
  private _resizeObserver: ResizeObserver | null = null;
  private _suppressNodeTapUntil = 0;
  private _boundContactTooltipOutsideClick = (event: Event) => {
    if (!this.activeContactTooltip) return;
    const target = event.target as Node | null;
    if (!target) return;
    if (this.activeContactTooltip.element.contains(target)) return;
    this.closeActiveContactTooltip();
  };
  private _boundLabelChipClick = (event: Event) => {
    const target = event.target as HTMLElement | null;
    const chip = target?.closest(".agent-address-label") as HTMLElement | null;
    if (!chip) return;
    event.preventDefault();
    event.stopPropagation();
    this._suppressNodeTapUntil = Date.now() + 250;

    const hasContact = chip.dataset["hasContact"] === "true";
    const agentPubKey = chip.dataset["agentPubkey"];
    if (!agentPubKey) return;

    if (hasContact) {
      this.closeActiveContactTooltip();
      return;
    }

    this.showAddContactTooltip(chip, agentPubKey);
  };

  override willUpdate(changedProperties: Map<string, any>) {
    if (
      changedProperties.has("stats") ||
      changedProperties.has("metrics") ||
      changedProperties.has("agentInfos") ||
      changedProperties.has("getNetworkAgent") ||
      changedProperties.has("myPubKey") ||
      changedProperties.has("mockNodeCount")
    ) {
      fireAndForget(this._updateData(), "network-graph update data");
    }
  }

  private async _updateData() {
    this._isGraphLoading = true;
    this._isGraphReady = false;
    try {
      this._myNetworkAgent = await this.getNetworkAgent(this.myPubKey);
      await this.combineAgentData();
      this._isGraphReady = true;
      await this.updateComplete;
      const rendered = this.renderGraph();
      this._isGraphLoading = !rendered;
      if (!rendered) {
        this._isGraphReady = false;
      }
    } catch (err) {
      console.error("Failed to update network graph data:", err);
      this._isGraphLoading = true;
      this._isGraphReady = false;
    }
  }

  private ensureResizeObserver() {
    if (this._resizeObserver) return;
    const container = this.shadowRoot?.querySelector("#cy") as HTMLElement | null;
    if (!container) return;
    this._resizeObserver = new ResizeObserver(() => {
      if (this.cy) {
        this.updateLayout();
      }
    });
    this._resizeObserver.observe(container);
  }

  override firstUpdated() {
    this._updateData();
    // Set up resize observer when graph container exists.
    this.ensureResizeObserver();
  }

  override updated() {
    // #cy is conditionally rendered; attach observer once it appears.
    this.ensureResizeObserver();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    if (this.copiedTimeout) {
      clearTimeout(this.copiedTimeout);
      this.copiedTimeout = null;
    }
    this._copyBadgeVersion++;
    this._copiedNodeId = null;
    this.closeActiveContactTooltip();
    this.closeActiveHoverTooltip();
    this.cleanupTooltips();
    const container = this.shadowRoot?.querySelector("#cy") as HTMLElement | null;
    container?.removeEventListener("click", this._boundLabelChipClick);
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
    if (this.cy) {
      this.cy.destroy();
    }
  }

  private calc_dht_bytes(data: Uint8Array) {
    const digest = blake.blake2b(data, undefined, 16);
    const dht_part = new Uint8Array([digest[0]!, digest[1]!, digest[2]!, digest[3]!]);

    for (let i of [4, 8, 12]) {
      dht_part[0] = dht_part[0]! ^ digest[i]!;
      dht_part[1] = dht_part[1]! ^ digest[i + 1]!;
      dht_part[2] = dht_part[2]! ^ digest[i + 2]!;
      dht_part[3] = dht_part[3]! ^ digest[i + 3]!;
    }

    return dht_part;
  }

  private getFullAgentId(partialAgentIdB64: string): HoloHashB64 {
    const prefix = new Uint8Array([132, 32, 36]);
    const middleString = partialAgentIdB64;
    // Decode URL-safe base64 to Uint8Array (browser-compatible)
    // Convert URL-safe base64 to standard base64
    const standardBase64 = middleString.replace(/-/g, "+").replace(/_/g, "/");
    // Add padding if needed
    const padded = standardBase64.padEnd(
      standardBase64.length + ((4 - (standardBase64.length % 4)) % 4),
      "="
    );
    const binaryString = atob(padded);
    const middle = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      middle[i] = binaryString.charCodeAt(i);
    }
    const suffix = this.calc_dht_bytes(middle);
    const agentKey = new Uint8Array(prefix.length + middle.length + suffix.length);
    agentKey.set(prefix, 0);
    agentKey.set(middle, prefix.length);
    agentKey.set(suffix, prefix.length + middle.length);
    const agentKeyB64 = encodeHashToBase64(agentKey);
    return agentKeyB64;
  }

  private normalizeId(id: string | null | undefined): string {
    if (!id) return "";
    return id.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  }

  /**
   * kitsune2's iroh transport gives every agent of one conductor the same url,
   * `<relay url>/<endpoint id>`. The relays Unyt and its fleet use have no path, so that url
   * has a single segment, the key keeps it, and a shared key means a shared conductor.
   */
  private inferConductorKey(rawUrl: string | null | undefined): string | null {
    if (!rawUrl) return null;
    try {
      const parsed = new URL(rawUrl);
      const pathParts = parsed.pathname.split("/").filter(Boolean);
      const stablePath =
        pathParts.length > 1 ? `/${pathParts.slice(0, -1).join("/")}` : parsed.pathname || "";
      return `${parsed.protocol}//${parsed.host}${stablePath}`.replace(/\/+$/, "");
    } catch (_error) {
      const sanitized = rawUrl.split(/[?#]/)[0] || rawUrl;
      const parts = sanitized.split("/").filter(Boolean);
      if (parts.length <= 1) return sanitized;
      return parts.slice(0, -1).join("/");
    }
  }

  private getGraphScaleFactor(peerCount: number): number {
    const effectivePeerCount = Math.max(PEERS_PER_PAGE, peerCount);
    return Math.max(SCALE_FACTOR_AT_3_NODES, Math.max(0.5, 1 / (1 + effectivePeerCount * 0.08)));
  }

  private hasNetworkResults(): boolean {
    return (
      this.stats !== null ||
      this.metrics !== null ||
      (Array.isArray(this.agentInfos) && this.agentInfos.length > 0)
    );
  }

  private async combineAgentData() {
    try {
      const combinedData: { [key: string]: any } = {};
      const myPubKeyNormalized = this.normalizeId(this.myPubKey);

      // 1. Resolve all sources to a single map of peer data
      const metrics = Object.values(this.metrics || {})[0];
      const gossipPeers = metrics?.gossip_state_summary?.peer_meta || {};
      const connections = (this.stats as any)?.connections || [];

      // We'll use a transport-to-agent mapping to ensure identity collision
      const transportToAgent: Record<string, string> = {};

      // Pre-parse agent infos to build the identity map
      const agentInfos = (this.agentInfos || [])
        .map(ai => {
          try {
            const parsed = typeof ai === "string" ? JSON.parse(ai) : ai;
            const info =
              typeof parsed?.agentInfo === "string"
                ? JSON.parse(parsed.agentInfo)
                : parsed?.agentInfo || {};
            let agentPubKey = "";
            try {
              agentPubKey =
                typeof info.agent === "string"
                  ? this.getFullAgentId(info.agent)
                  : encodeHashToBase64(info.agent);
            } catch (e) {
              return null;
            }

            const transportId = info.url ? info.url.split("/").pop() : null;
            const conductorKey = this.inferConductorKey(info.url);
            if (transportId) {
              // Every agent of a conductor carries its url, and the conductor has one connection.
              // It goes to the agent first in ring order, so each refresh credits the same one.
              const transport = this.normalizeId(transportId);
              const holder = transportToAgent[transport];
              if (!holder || this.normalizeId(agentPubKey) < this.normalizeId(holder)) {
                transportToAgent[transport] = agentPubKey;
              }
            }

            return { ...info, agentPubKey, transportId, conductorKey };
          } catch (e) {
            return null;
          }
        })
        .filter(ai => ai !== null);

      // Helper to resolve any ID to a normalized Agent PubKey
      const resolveToAgentKey = (id: string) => {
        const normalizedId = this.normalizeId(id);
        const mappedPubKey = transportToAgent[normalizedId];
        return mappedPubKey ? this.normalizeId(mappedPubKey) : normalizedId;
      };

      // 2. Process connections (transport layer)
      for (const conn of connections) {
        const agentKey = resolveToAgentKey(conn.pub_key);
        if (agentKey === myPubKeyNormalized) continue;

        combinedData[agentKey] = {
          ...combinedData[agentKey],
          agentPubKey: combinedData[agentKey]?.agentPubKey || conn.pub_key,
          connectedFor: (() => {
            const secondsConnected = (Date.now() - conn.opened_at_s * 1000) / 1000;
            if (secondsConnected < 60)
              return `${Math.floor(secondsConnected)} ${getCopy("seconds")}`;
            if (secondsConnected < 3600)
              return `${Math.floor(secondsConnected / 60)} ${getCopy("minutes")}`;
            if (secondsConnected < 86400)
              return `${Math.floor(secondsConnected / 3600)} ${getCopy("hours")}`;
            return `${Math.floor(secondsConnected / 86400)} ${getCopy("days")}`;
          })(),
          sentMb: Math.round((conn.send_bytes / (1024 * 1024)) * 100) / 100,
          receivedMb: Math.round((conn.recv_bytes / (1024 * 1024)) * 100) / 100,
          sentMessages: conn.send_message_count,
          receivedMessages: conn.recv_message_count,
          isDirect: conn.is_direct,
          // when processing transport connections in combineAgentData().
          // Peers that only appear via gossip or agent infos won't have this flag,
          // so they default to falsy.
          isConnected: true,
        };
      }

      // 3. Process gossip stats
      for (const [key, value] of Object.entries(gossipPeers)) {
        const rawId = key.split("/").pop()!;
        const agentKey = resolveToAgentKey(rawId);
        if (agentKey === myPubKeyNormalized) continue;
        combinedData[agentKey] = {
          ...combinedData[agentKey],
          agentPubKey: combinedData[agentKey]?.agentPubKey || rawId,
          errors: (value.local_errors || 0) + (value.peer_behavior_errors || 0),
          gossip_count: (value.completed_rounds || 0) + (value.peer_terminated || 0),
          // busy: value.peer_busy,
          timeouts: value.peer_timeouts,
          last_gossip_timestamp: value.last_gossip_timestamp,
        };
      }

      // 4. Process DHT info (names, identicons)
      for (const info of agentInfos) {
        const agentKey = this.normalizeId(info.agentPubKey);
        if (agentKey === myPubKeyNormalized) continue;

        const contact = await this.getNetworkAgent(info.agentPubKey);
        const conductorKey = info.conductorKey || `agent:${agentKey}`;
        combinedData[agentKey] = {
          ...combinedData[agentKey],
          agentPubKey: info.agentPubKey,
          agentName: contact?.name || truncateHash(info.agentPubKey),
          avatarType: contact?.iconStyle || "discs",
          agentIcon: contact?.iconFile,
          hasContact: !!contact?.name,
          arcLower: info.storageArc?.[0],
          arcUpper: info.storageArc?.[1],
          conductorKey,
        };
      }

      // Add mock nodes if specified
      for (let i = 0; i < this.mockNodeCount; i++) {
        const mockId = `mock-node-${i}`;
        const mockPubKey = this.generateMockPubKey(i);
        combinedData[mockId] = {
          connectedFor: `${Math.floor(Math.random() * 60)} minutes`,
          sentMb: Math.round(Math.random() * 100 * 100) / 100,
          receivedMb: Math.round(Math.random() * 100 * 100) / 100,
          sentMessages: Math.floor(Math.random() * 1000),
          receivedMessages: Math.floor(Math.random() * 1000),
          errors: Math.floor(Math.random() * 5),
          // busy: Math.random() > 0.7,
          last_gossip_timestamp: Math.floor(Math.random() * 1000000000000),
          timeouts: Math.floor(Math.random() * 3),
          arcLower: 0,
          arcUpper: 100,
          agentPubKey: mockPubKey,
          agentName: `Mock Agent ${i + 1}`,
          avatarType: Math.random() > 0.5 ? "bishop" : "network",
          agentIcon: undefined,
          hasContact: Math.random() > 0.5,
          isDirect: Math.random() > 0.5,
          isConnected: Math.random() > 0.3,
          conductorKey: `mock-conductor-${i % 3}`,
        };
      }

      const conductorCounts: Record<string, number> = {};
      Object.values(combinedData).forEach((value: any) => {
        const key = value?.conductorKey;
        if (!key) return;
        conductorCounts[key] = (conductorCounts[key] || 0) + 1;
      });
      const groupedConductorKeys = Object.keys(conductorCounts)
        .filter(key => conductorCounts[key]! > 1)
        .sort();
      const conductorGroupIds: Record<string, string> = {};
      groupedConductorKeys.forEach((key, idx) => {
        conductorGroupIds[key] = `C${idx + 1}`;
      });
      Object.values(combinedData).forEach((value: any) => {
        const key = value?.conductorKey;
        if (!key || !conductorGroupIds[key]) {
          value.isGroupedConductor = false;
          value.conductorGroupId = null;
          return;
        }
        value.isGroupedConductor = true;
        value.conductorGroupId = conductorGroupIds[key];
      });

      for (const info of agentInfos) {
        if (!info.transportId) continue;
        const agentKey = this.normalizeId(info.agentPubKey);
        const holderKey = this.normalizeId(transportToAgent[this.normalizeId(info.transportId)]);
        const agent = combinedData[agentKey];
        const holder = combinedData[holderKey];
        if (!agent || holderKey === agentKey || agent.isConnected || !holder?.isConnected) continue;
        agent.sharedConnection = {
          holderName: holder.agentName,
          isDirect: holder.isDirect || false,
        };
      }

      const sorted = Object.keys(combinedData).sort();
      const orderedData: { [key: string]: any } = {};
      for (const key of sorted) {
        orderedData[key] = combinedData[key];
      }
      this._combinedAgentData = orderedData;
    } catch (err) {
      console.error("Failed to combine agent data:", err);
    }
  }

  private generateMockPubKey(index: number): string {
    // Generate a mock pubkey that looks realistic
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let result = "uhCAk";
    for (let i = 0; i < 48; i++) {
      result += chars.charAt(Math.floor((index * 7 + i * 13) % chars.length));
    }
    return result;
  }

  private escapeHtml(value: string): string {
    return (value as any)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  /** The conductor group chip before a grouped agent's name, or nothing for any other agent. */
  private groupChipHtml(agentData: any, labelFontSize: number): string {
    if (!agentData.isGroupedConductor) return "";
    const groupId = this.escapeHtml(agentData.conductorGroupId);
    return `<span class="conductor-group-chip" tabindex="0" aria-describedby="${GROUP_TOOLTIP_ID}" data-group-id="${groupId}" style="font-size:${Math.max(9, labelFontSize - 2)}px;">${groupId}</span>`;
  }

  private _showGroupTooltip = (event: Event) => {
    const chip = (event.target as Element).closest?.(".conductor-group-chip");
    if (!(chip instanceof HTMLElement) || chip === this._groupTooltip?.chip) return;
    const group = chip.dataset["groupId"] ?? "";
    this._groupTooltip = { chip, text: fillCopy("conductor-group-tooltip", { group }) };
    document.addEventListener("keydown", this._dismissGroupTooltip, true);
  };

  private _leaveGroupChip = (event: MouseEvent | FocusEvent) => {
    const chip = this._groupTooltip?.chip;
    if (!chip || event.target !== chip) return;
    if (event.relatedTarget instanceof Node && chip.contains(event.relatedTarget)) return;
    // Hover and focus each hold the tooltip open; it closes when neither does.
    if (chip.matches(event.type === "mouseout" ? ":focus" : ":hover")) return;
    this.hideGroupTooltip();
  };

  /** Escape closes the tooltip before it reaches the dialog, which would close too. */
  private _dismissGroupTooltip = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    this.hideGroupTooltip();
  };

  private hideGroupTooltip(): void {
    document.removeEventListener("keydown", this._dismissGroupTooltip, true);
    this._groupTooltip = null;
  }

  private setCopiedNode(nodeId: string): void {
    if (this.copiedTimeout) {
      clearTimeout(this.copiedTimeout);
      this.copiedTimeout = null;
    }
    const version = ++this._copyBadgeVersion;
    const previousNodeId = this._copiedNodeId;
    if (previousNodeId && previousNodeId !== nodeId) {
      this.setNodeCopiedState(previousNodeId, false);
    }
    this._copiedNodeId = nodeId;
    this.setNodeCopiedState(nodeId, true);
    this.copiedTimeout = setTimeout(() => {
      if (version !== this._copyBadgeVersion) return;
      if (this._copiedNodeId) {
        this.setNodeCopiedState(this._copiedNodeId, false);
        this._copiedNodeId = null;
      }
      this.copiedTimeout = null;
    }, 2000);
  }

  private setNodeCopiedState(nodeId: string, isCopied: boolean): void {
    if (!this.cy) return;
    const node = this.cy.$id(nodeId);
    if (!node || node.empty()) return;
    node.data("isCopied", isCopied);
  }

  private closeActiveHoverTooltip(): void {
    if (!this.activeHoverTooltip) return;
    const close = this.activeHoverTooltip.close;
    this.activeHoverTooltip = null;
    close();
  }

  private closeActiveContactTooltip(): void {
    const active = this.activeContactTooltip;
    if (!active) return;
    if (active.element.parentNode) {
      active.element.parentNode.removeChild(active.element);
    }
    this.activeContactTooltip = null;
    document.removeEventListener("pointerdown", this._boundContactTooltipOutsideClick);
  }

  private showAddContactTooltip(anchor: HTMLElement, agentPubKey: string): void {
    this.closeActiveContactTooltip();
    this.closeActiveHoverTooltip();

    const tooltip = document.createElement("div");
    tooltip.style.cssText = `
      position: fixed;
      background: white;
      color: #333;
      border: 1px solid #eee;
      border-radius: 8px;
      padding: 8px;
      box-shadow: 0 2px 8px rgba(0,0,0,0.18);
      font-size: 12px;
      z-index: 9999;
      min-width: 170px;
    `;
    tooltip.innerHTML = `
      <button data-action="contact" style="display: flex; align-items: center; gap: 8px; border: 0; background: transparent; color: var(--sl-color-primary-700); font-size: 12px; padding: 6px; border-radius: 6px; cursor: pointer; text-align: left; width: 100%;">
        <sl-icon library="material" name="person_add" style="font-size: 14px;"></sl-icon>
        <span>${getCopy("add-to-contacts")}</span>
      </button>
    `;
    document.body.appendChild(tooltip);

    const anchorRect = anchor.getBoundingClientRect();
    const tooltipRect = tooltip.getBoundingClientRect();
    const margin = 8;
    let left = Math.min(
      window.innerWidth - tooltipRect.width - margin,
      Math.max(margin, anchorRect.left)
    );
    let top = anchorRect.bottom + 8;
    if (top + tooltipRect.height > window.innerHeight - margin) {
      top = anchorRect.top - tooltipRect.height - 8;
    }
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;

    this.activeContactTooltip = { element: tooltip, agentPubKey };
    setTimeout(() => {
      document.addEventListener("pointerdown", this._boundContactTooltipOutsideClick);
    }, 0);

    tooltip.addEventListener("pointerdown", event => {
      event.stopPropagation();
    });
    tooltip.addEventListener("click", event => {
      event.stopPropagation();
      const target = event.target as HTMLElement;
      if (!target.closest("[data-action='contact']")) return;
      this.dispatchEvent(
        new CustomEvent("add-to-contacts", {
          detail: agentPubKey,
          bubbles: true,
          composed: true,
        })
      );
      this.closeActiveContactTooltip();
    });
  }

  static override styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        width: 100%;
        height: 100%;
        min-height: 300px;
      }
      #cy {
        width: 100%;
        height: 100%;
        min-height: 300px;
        border-right: 1px solid #eee;
        position: relative;
      }
      .loading-state {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        height: 100%;
        min-height: 300px;
        color: #4f4f5e;
        font-size: 14px;
        background: rgba(255, 255, 255, 0.88);
        z-index: 1001;
      }
      .copy-notification {
        position: absolute;
        bottom: 20px;
        left: 50%;
        transform: translateX(-50%);
        background: var(--unyt-accept-color);
        color: white;
        padding: 8px 16px;
        border-radius: 4px;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
        font-size: 14px;
        display: flex;
        align-items: center;
        gap: 8px;
        z-index: 1000;
        animation: slideUp 0.3s ease-out;
      }
      .graph-pagination {
        position: absolute;
        right: 16px;
        bottom: 16px;
        background: rgba(255, 255, 255, 0.96);
        color: #4f4f5e;
        padding: 6px 10px;
        border-radius: 999px;
        border: 1px solid #ddd;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
        font-size: 13px;
        z-index: 1000;
        display: flex;
        align-items: center;
        gap: 8px;
        white-space: nowrap;
      }
      .graph-pagination button {
        background: white;
        color: #4f4f5e;
        border: 1px solid #d2d2d8;
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 12px;
        cursor: pointer;
        font-weight: 600;
      }
      .graph-pagination button[disabled] {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .graph-pagination button:not([disabled]):hover {
        background: #f5f5f7;
      }
      .graph-pagination .page-indicator {
        font-weight: 600;
        min-width: 44px;
        text-align: center;
      }
      /* Every group alike, in the grey of the agent names: the group id tells groups apart. */
      .conductor-group-chip {
        flex: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 22px;
        height: 16px;
        padding: 0 6px;
        margin-right: 6px;
        border-radius: 999px;
        background: var(--sl-color-neutral-200);
        color: var(--sl-color-neutral-700);
        font-weight: 700;
        line-height: 1;
      }
      .conductor-group-chip:focus-visible {
        outline: 2px solid var(--sl-color-primary-600);
        outline-offset: 1px;
      }
      .group-tooltip::part(popup) {
        z-index: var(--sl-z-index-tooltip);
        pointer-events: none;
      }
      /* sl-tooltip's body, edged like the graph's other popovers so it shows on the white graph. */
      .group-tooltip__body {
        max-width: 20rem;
        border: 1px solid var(--sl-panel-border-color);
        border-radius: var(--sl-tooltip-border-radius);
        box-shadow: var(--sl-shadow-medium);
        background-color: var(--sl-tooltip-background-color);
        font-family: var(--sl-tooltip-font-family);
        font-size: var(--sl-tooltip-font-size);
        font-weight: var(--sl-tooltip-font-weight);
        line-height: var(--sl-tooltip-line-height);
        color: var(--sl-tooltip-color);
        padding: var(--sl-tooltip-padding);
      }
      @keyframes slideUp {
        from {
          opacity: 0;
          transform: translateX(-50%) translateY(10px);
        }
        to {
          opacity: 1;
          transform: translateX(-50%) translateY(0);
        }
      }
    `,
    customStyles,
  ];

  private initializeNodeHtmlLabels() {
    if (!this.cy) return;

    const container = this.shadowRoot?.querySelector("#cy") as HTMLElement;
    if (!container) return;

    // Same scale factor as in render/layout, normalized to page capacity.
    const peerCount = this.cy
      .nodes()
      .filter((node: any) => node.data("nodeKind") === "peer").length;
    const scaleFactor = this.getGraphScaleFactor(peerCount);

    this.cy.nodeHtmlLabel([
      {
        query: 'node[id="me"]',
        halign: "center",
        valign: "center",
        halignBox: "center",
        valignBox: "center",
        tpl: (data: any) => {
          const containerWidth = container.clientWidth || 800;
          const iconSize = Math.max(40, Math.min(60, containerWidth * 0.06)) * scaleFactor;
          const fontSize = Math.max(10, Math.min(14, containerWidth * 0.018)) * scaleFactor;
          const agentPubKey = this.myPubKey;
          const agentIconHtml = this._myNetworkAgent?.iconFile
            ? this.agentIconFile(this._myNetworkAgent.iconFile)
            : this._myNetworkAgent?.iconStyle === "bishop"
              ? this.agentIconBishop(agentPubKey)
              : this._myNetworkAgent?.iconStyle === "network"
                ? this.agentIconNetwork(agentPubKey)
                : this.agentIconDiscs(agentPubKey);

          const isCopied = !!data?.isCopied;

          return `
            <div style="position: relative; width: ${iconSize}px; height: ${iconSize}px; border-radius: 50%; overflow: visible; display: flex; align-items: center; justify-content: center; box-shadow: 0 0 0 3px var(--sl-color-primary-600); z-index: 100;">
              <div style="width: 100%; height: 100%; border-radius: 50%; overflow: hidden; display: flex; align-items: center; justify-content: center;">
                ${agentIconHtml}
              </div>
              <div style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; background: rgba(8, 79, 162, 0.4); display: flex; align-items: center; justify-content: center; color: white; font-size: ${fontSize}px; font-weight: bold; text-shadow: 0 1px 2px rgba(0,0,0,0.5); border-radius: 50%;">
                ${getCopy("me")}
              </div>
              ${
                isCopied
                  ? `
                <div style="position: absolute; top: -4px; right: -4px; width: 16px; height: 16px; background: var(--unyt-accept-color); border-radius: 50%; display: flex; align-items: center; justify-content: center; color: white; z-index: 101; box-shadow: 0 0 0 2px white;">
                  <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
                </div>
              `
                  : ""
              }
            </div>`;
        },
      },
      {
        query: 'node[nodeKind="peer"]',
        halign: "center",
        valign: "center",
        halignBox: "center",
        valignBox: "center",
        tpl: (data: any) => {
          const agentData = data.agentData || {};
          const labelPlacement =
            data.labelPlacement === "top" ||
            data.labelPlacement === "bottom" ||
            data.labelPlacement === "left"
              ? data.labelPlacement
              : "right";
          const containerWidth = container.clientWidth || 800;
          const iconSize = Math.max(40, Math.min(60, containerWidth * 0.06)) * scaleFactor;
          const labelFontSize = Math.max(11, Math.min(15, containerWidth * 0.018)) * scaleFactor;
          const labelMaxWidth = Math.max(72, Math.min(180, containerWidth * 0.2));
          const agentPubKey = agentData.agentPubKey || data.id;
          const agentIconHtml = agentData.agentIcon
            ? this.agentIconFile(agentData.agentIcon)
            : agentData.avatarType === "bishop"
              ? this.agentIconBishop(agentPubKey)
              : agentData.avatarType === "network"
                ? this.agentIconNetwork(agentPubKey)
                : this.agentIconDiscs(agentPubKey);
          const nodeLabel = this.escapeHtml(agentData.agentName || truncateHash(agentPubKey));
          const safeAgentPubKey = this.escapeHtml(agentPubKey);
          const hasContact = agentData.hasContact === true;
          const ringColor = agentData.isGroupedConductor
            ? "var(--sl-color-neutral-300)"
            : "#4F4F5E";
          let labelPositionStyle = "";
          let labelTransformStyle = "";
          if (labelPlacement === "top") {
            labelPositionStyle = "left: 50%; bottom: calc(100% + 8px);";
            labelTransformStyle = "transform: translateX(-50%);";
          } else if (labelPlacement === "bottom") {
            labelPositionStyle = "left: 50%; top: calc(100% + 8px);";
            labelTransformStyle = "transform: translateX(-50%);";
          } else if (labelPlacement === "left") {
            labelPositionStyle = "right: calc(100% + 8px); top: 50%;";
            labelTransformStyle = "transform: translateY(-50%);";
          } else {
            labelPositionStyle = "left: calc(100% + 8px); top: 50%;";
            labelTransformStyle = "transform: translateY(-50%);";
          }

          const isCopied = !!data?.isCopied;

          return `
            <div style="position: relative; width: ${iconSize}px; height: ${iconSize}px; overflow: visible;">
              <div style="background: white; border: 2px solid white; border-radius: 50%; display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; box-shadow: 0 0 0 2px ${ringColor}; overflow: hidden;">
                ${agentIconHtml}
              </div>
              ${
                isCopied
                  ? `
                <div style="position: absolute; top: -4px; right: -4px; width: 16px; height: 16px; background: var(--unyt-accept-color); border-radius: 50%; display: flex; align-items: center; justify-content: center; color: white; z-index: 101; box-shadow: 0 0 0 2px white;">
                  <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
                </div>
              `
                  : ""
              }
              <div class="agent-address-label" data-agent-pubkey="${safeAgentPubKey}" data-has-contact="${hasContact ? "true" : "false"}" style="position: absolute; ${labelPositionStyle} ${labelTransformStyle} display: flex; align-items: baseline; max-width: ${labelMaxWidth}px; white-space: nowrap; font-size: ${labelFontSize}px; line-height: 1.2; color: var(--sl-color-neutral-700); background: rgba(255, 255, 255, 0.9); border-radius: 6px; padding: 2px 6px; border: 1px solid rgba(0, 0, 0, 0.08); pointer-events: auto; cursor: ${hasContact ? "default" : "pointer"};">
                ${this.groupChipHtml(agentData, labelFontSize)}<span style="overflow: hidden; text-overflow: ellipsis;">${nodeLabel}</span>
              </div>
            </div>`;
        },
      },
    ]);
  }

  override render() {
    const isLoading = this._isGraphLoading || !this._isGraphReady;
    const totalPages = Math.max(1, Math.ceil(this._totalAgentCount / PEERS_PER_PAGE));
    const showPagination = this._totalAgentCount > PEERS_PER_PAGE;
    const isFirstPage = this._currentPage <= 0;
    const isLastPage = this._currentPage >= totalPages - 1;

    return html`
      <div
        style="position: relative; width: 100%; height: 100%;"
        @mouseover=${this._showGroupTooltip}
        @focusin=${this._showGroupTooltip}
        @mouseout=${this._leaveGroupChip}
        @focusout=${this._leaveGroupChip}
      >
        ${this._isGraphReady ? html`<div id="cy"></div>` : ""}
        ${isLoading ? html`<div class="loading-state">Loading Network Graph...</div>` : ""}
        ${this._isGraphReady && !isLoading && showPagination
          ? html`
              <div class="graph-pagination">
                <button ?disabled=${isFirstPage} @click=${this._handlePrevPage}>
                  ${getCopy("previous")}
                </button>
                <span class="page-indicator">${this._currentPage + 1}/${totalPages}</span>
                <button ?disabled=${isLastPage} @click=${this._handleNextPage}>
                  ${getCopy("next")}
                </button>
              </div>
            `
          : ""}
        <sl-popup
          class="group-tooltip"
          placement="top"
          distance="8"
          flip
          shift
          ?active=${this._groupTooltip !== null}
          .anchor=${this._groupTooltip?.chip}
        >
          <div id=${GROUP_TOOLTIP_ID} class="group-tooltip__body" role="tooltip">
            ${this._groupTooltip?.text ?? ""}
          </div>
        </sl-popup>
      </div>
    `;
  }

  private _handlePrevPage() {
    if (this._currentPage <= 0) return;
    this._currentPage -= 1;
    this.renderGraph();
  }

  private _handleNextPage() {
    const totalPages = Math.max(1, Math.ceil(this._totalAgentCount / PEERS_PER_PAGE));
    if (this._currentPage >= totalPages - 1) return;
    this._currentPage += 1;
    this.renderGraph();
  }

  private agentIconNetwork(agentId: string): string {
    // Create agent icon
    let agentIconHtml = "";
    if (agentId) {
      const canvas = document.createElement("canvas");
      renderNetworkIcon(
        {
          seed: agentId,
          size: 24,
        },
        canvas
      );
      agentIconHtml = `<img src="${canvas.toDataURL()}" style="width: 100%; height: 100%; border-radius: 50%;" />`;
    }
    return agentIconHtml;
  }

  private agentIconBishop(agentId: string): string {
    // Create agent icon
    let agentIconHtml = "";
    if (agentId) {
      const canvas = document.createElement("canvas");
      renderBishopIcon(
        {
          seed: agentId,
          size: 24,
        },
        canvas
      );
      agentIconHtml = `<img src="${canvas.toDataURL()}" style="width: 100%; height: 100%; border-radius: 50%;" />`;
    }
    return agentIconHtml;
  }

  private agentIconDiscs(agentId: string): string {
    let agentIconHtml = "";
    if (agentId) {
      const canvas = document.createElement("canvas");
      renderDiscIcon(
        {
          seed: agentId,
          size: 24,
        },
        canvas
      );
      agentIconHtml = `<img src="${canvas.toDataURL()}" style="width: 100%; height: 100%; border-radius: 50%;" />`;
    }
    return agentIconHtml;
  }

  private agentIconFile(agentIconBlob: Blob): string {
    if (agentIconBlob) {
      return `<img src="${URL.createObjectURL(agentIconBlob)}" style="width: 100%; height: 100%; border-radius: 50%;" />`;
    }
    return "";
  }

  private cleanupTooltips() {
    this.closeActiveHoverTooltip();
    this.closeActiveContactTooltip();
    this.hideGroupTooltip();
    // Remove all active tooltips
    this.activeTooltips.forEach(({ popper, element }) => {
      if (popper) {
        popper.destroy();
      }
      if (element && element.parentNode) {
        element.parentNode.removeChild(element);
      }
    });
    this.activeTooltips = [];
  }

  private renderGraph(): boolean {
    if (!this.hasNetworkResults()) {
      this._isGraphReady = false;
      if (this.cy) {
        this.cy.destroy();
        this.cy = null;
      }
      return false;
    }
    const container = this.shadowRoot?.querySelector("#cy") as HTMLElement;
    if (!container) return false;

    const agentsKeys = Object.entries(this._combinedAgentData);
    console.debug("Rendering graph. Total peer agents in combined data:", agentsKeys.length);

    // Track total and displayed agent counts with strict pagination.
    this._totalAgentCount = agentsKeys.length;
    const totalPages = Math.max(1, Math.ceil(this._totalAgentCount / PEERS_PER_PAGE));
    if (this._currentPage >= totalPages) {
      this._currentPage = totalPages - 1;
    } else if (this._currentPage < 0) {
      this._currentPage = 0;
    }
    const pageStart = this._currentPage * PEERS_PER_PAGE;
    const pageEnd = pageStart + PEERS_PER_PAGE;
    const displayedAgentsKeys = agentsKeys.slice(pageStart, pageEnd);
    this._displayedAgentCount = displayedAgentsKeys.length;

    this.performRender(container, displayedAgentsKeys);
    return true;
  }

  private updateLayout() {
    const container = this.shadowRoot?.querySelector("#cy") as HTMLElement;
    if (!container || !this.cy) return;

    const centerX = 0;
    const centerY = 0;
    const containerWidth = container.clientWidth || 800;
    const containerHeight = container.clientHeight || 500;
    const minDimension = Math.min(containerWidth, containerHeight);

    const peerNodes = this.cy.nodes().filter((node: any) => node.data("nodeKind") === "peer");
    const agentCount = peerNodes.length;

    // Keep node size consistent across sparse/full pages.
    const scaleFactor = this.getGraphScaleFactor(agentCount);
    const nodeSize = Math.max(40, Math.min(60, containerWidth * 0.06)) * scaleFactor;

    // Keep labels visible by reserving horizontal room for outer chips.
    const labelMaxWidth = Math.max(72, Math.min(180, containerWidth * 0.2));
    const labelGap = 8;
    const labelGutter = labelMaxWidth + labelGap + 10;

    // Ensure radius is large enough so that the nodes don't overlap with 'me' in the center.
    // When space is tight, allow a slightly smaller fallback to keep label chips on-screen.
    const strictMinRadius = nodeSize + 56;
    const relaxedMinRadius = nodeSize + 34;
    const desiredRadius = Math.max(strictMinRadius, minDimension * 0.47);
    const maxRadiusForLabels = Math.min(
      containerWidth / 2 - nodeSize / 2 - labelGutter,
      containerHeight / 2 - nodeSize / 2 - 14
    );
    const baseRadius = Math.max(relaxedMinRadius, Math.min(desiredRadius, maxRadiusForLabels));
    const radius = agentCount > 5 ? Math.max(relaxedMinRadius, baseRadius * 0.8) : baseRadius;

    // Position "me" at center
    this.cy.$("#me").position({ x: centerX, y: centerY });

    // Position agents equally distributed around the circle
    if (agentCount > 0) {
      const angleStep = (2 * Math.PI) / agentCount;

      peerNodes.forEach((node: any, index: number) => {
        const angle = index * angleStep - Math.PI / 2; // Start from top
        const x = centerX + radius * Math.cos(angle);
        const y = centerY + radius * Math.sin(angle);
        node.position({ x, y });
        const nearVerticalAxis = Math.abs(x - centerX) <= radius * 0.22;
        let labelPlacement: "left" | "right" | "top" | "bottom";
        if (nearVerticalAxis && y < centerY) {
          labelPlacement = "top";
        } else if (nearVerticalAxis && y > centerY) {
          labelPlacement = "bottom";
        } else {
          labelPlacement = x < centerX ? "left" : "right";
        }
        node.data("labelPlacement", labelPlacement);
      });
    }

    // Keep camera deterministic so sparse pages don't zoom in more than full pages.
    this.cy.zoom(1);
    this.cy.center(this.cy.elements());
  }

  private performRender(container: HTMLElement, displayedAgentsKeys: [string, any][]) {
    console.debug("Performing render with", displayedAgentsKeys.length, "peers");
    // Clean up any existing tooltips
    this.cleanupTooltips();
    if (this.copiedTimeout) {
      clearTimeout(this.copiedTimeout);
      this.copiedTimeout = null;
    }
    this._copyBadgeVersion++;
    this._copiedNodeId = null;

    // Cancel any existing animation
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }

    // Destroy existing graph if it exists
    if (this.cy) {
      this.cy.destroy();
    }

    const { nodes, edges } = graphElements(displayedAgentsKeys);
    console.debug("Graph nodes created:", nodes.length);
    console.debug("Graph edges created:", edges.length);

    // Initialize cytoscape
    const peerCount = displayedAgentsKeys.length;
    const scaleFactor = this.getGraphScaleFactor(peerCount);

    this.cy = cytoscape({
      container: container,
      elements: {
        nodes: nodes,
        edges: edges,
      },
      style: [
        {
          selector: "node",
          style: {
            width: (_ele: any) => {
              const containerWidth = container.clientWidth || 800;
              return Math.max(40, Math.min(60, containerWidth * 0.06)) * scaleFactor;
            },
            height: (_ele: any) => {
              const containerWidth = container.clientWidth || 800;
              return Math.max(40, Math.min(60, containerWidth * 0.06)) * scaleFactor;
            },
            "background-color": "#4F4F5E",
            "border-width": 15, // Large transparent border to increase hit area
            "border-color": "#ffffff",
            "border-opacity": 0,
            "z-index": 1,
          },
        },
        {
          selector: 'node[isConnected="no"]',
          style: {
            opacity: 0.4,
          },
        },
        {
          selector: 'node[id="me"]',
          style: {
            shape: "ellipse",
            "background-opacity": 0,
            "border-width": 0,
            "z-index": 100,
          },
        },
        {
          selector: 'edge[edgeType="primary"]',
          style: trafficEdgeStyle(edgeStatusColors(container)),
        },
        {
          selector: 'edge[edgeType="background"]',
          style: {
            width: 1,
            "line-color": "#e0e0e0",
            opacity: 0.6,
            "curve-style": "straight",
            "z-index": 1,
          },
        },
      ],
      userPanningEnabled: false,
      userZoomingEnabled: false,
      boxSelectionEnabled: false,
      autoungrabify: true,
      autolock: false, // Ensure nodes are NOT locked so updateLayout can position them
    });

    // Position nodes and fit viewport
    this.updateLayout();

    // Lock nodes after positioning to maintain layout stability
    this.cy.autolock(true);

    // Animate edge dash offset to show data flow direction with speed proportional to data
    const animateEdges = () => {
      this.cy.edges('[edgeType="primary"]').forEach((edge: any) => {
        if (edge.data("isDirect")) return;
        const speed = 0.4;

        // Get current offset or initialize
        let currentOffset = edge.data("dashOffset");
        if (currentOffset === undefined) {
          currentOffset = 0;
        }

        // Animate continuously without wrapping (avoids visual jump)
        currentOffset = currentOffset - speed;

        edge.data("dashOffset", currentOffset);
        edge.style("line-dash-offset", currentOffset);
      });
      this.animationFrameId = requestAnimationFrame(animateEdges);
    };
    animateEdges();

    // Use nodeHtmlLabel to render simple node labels
    this.initializeNodeHtmlLabels();
    container.removeEventListener("click", this._boundLabelChipClick);
    container.addEventListener("click", this._boundLabelChipClick);
    // A node's label is parsed afresh on each data change, which replaces its group chip.
    this.cy.on("data", "node", () => this.hideGroupTooltip());

    this.attachNodePopovers();
  }

  private attachNodePopovers() {
    this.cy.nodes().forEach((node: any) => {
      let popperInstance: any = null;
      let tooltipDiv: HTMLDivElement | null = null;
      let isPointerOverNode = false;
      let isPointerOverTooltip = false;
      let hideTimer: ReturnType<typeof setTimeout> | null = null;

      const isMe = node.id() === "me";

      const hideTooltip = () => {
        if (hideTimer) {
          clearTimeout(hideTimer);
          hideTimer = null;
        }
        if (popperInstance) {
          popperInstance.destroy();
          popperInstance = null;
        }
        if (tooltipDiv) {
          const index = this.activeTooltips.findIndex(t => t.element === tooltipDiv);
          if (index !== -1) {
            this.activeTooltips.splice(index, 1);
          }
          if (tooltipDiv.parentNode) {
            tooltipDiv.parentNode.removeChild(tooltipDiv);
          }
          tooltipDiv = null;
        }
        if (this.activeHoverTooltip?.nodeId === node.id()) {
          this.activeHoverTooltip = null;
        }
      };

      const scheduleHide = () => {
        if (hideTimer) clearTimeout(hideTimer);
        hideTimer = setTimeout(() => {
          if (!isPointerOverNode && !isPointerOverTooltip) {
            hideTooltip();
          }
        }, 60);
      };

      const showTooltip = () => {
        if (tooltipDiv) return;

        if (this.activeHoverTooltip && this.activeHoverTooltip.nodeId !== node.id()) {
          this.activeHoverTooltip.close();
        }

        const agentData = node.data("agentData") || {};
        const agentPubKey = isMe ? this.myPubKey : agentData.agentPubKey || node.id();
        const agentName = isMe ? getCopy("me") : agentData.agentName || truncateHash(agentPubKey);

        tooltipDiv = document.createElement("div");
        tooltipDiv.style.cssText = `
          background: white;
          color: #333;
          border: 1px solid #eee;
          border-radius: 8px;
          padding: 12px;
          box-shadow: 0 2px 8px rgba(0,0,0,0.15);
          font-size: 12px;
          z-index: 9999;
          max-width: 250px;
          pointer-events: auto;
        `;

        if (isMe) {
          const agentIconHtml = this._myNetworkAgent?.iconFile
            ? this.agentIconFile(this._myNetworkAgent.iconFile)
            : this._myNetworkAgent?.iconStyle === "bishop"
              ? this.agentIconBishop(agentPubKey)
              : this._myNetworkAgent?.iconStyle === "network"
                ? this.agentIconNetwork(agentPubKey)
                : this.agentIconDiscs(agentPubKey);

          tooltipDiv.innerHTML = `
            <ul style="margin: 0; padding: 0; list-style: none;">
              <li style="display: flex; align-items: center; margin-bottom: 8px; font-weight: bold;">
                <div style="width: 24px; height: 24px; flex-shrink: 0; border-radius: 50%; overflow: hidden; display: flex; align-items: center; justify-content: center; background: #eee; margin-right: 8px;">
                  ${agentIconHtml}
                </div>
                <span class="agent-name" style="margin-left: 4px;"></span>
              </li>
              <li style="display: flex; align-items: center;">
                <sl-icon library="material" name="info" style="margin-right: 8px;" title='${getCopy("connected-status-tooltip")}'></sl-icon>
                ${getCopy("connected")}
              </li>
            </ul>
          `;
        } else {
          const agentIconHtml = agentData.agentIcon
            ? this.agentIconFile(agentData.agentIcon)
            : agentData.avatarType === "bishop"
              ? this.agentIconBishop(agentPubKey)
              : agentData.avatarType === "network"
                ? this.agentIconNetwork(agentPubKey)
                : this.agentIconDiscs(agentPubKey);
          // Another agent of the same conductor holds the connection this agent's traffic uses.
          const shared: { holderName: string; isDirect: boolean } | undefined =
            agentData.sharedConnection;
          const isDirect = shared ? shared.isDirect : agentData.isDirect;

          tooltipDiv.innerHTML = `
            <ul style="margin: 0; padding: 0; list-style: none;">
              <li style="display: flex; align-items: center; margin-bottom: 8px; font-weight: bold;">
                <div style="width: 24px; height: 24px; flex-shrink: 0; border-radius: 50%; overflow: hidden; display: flex; align-items: center; justify-content: center; background: #eee; margin-right: 8px;">
                  ${agentIconHtml}
                </div>
                <span class="agent-name" style="margin-left: 4px;"></span>
              </li>
              <li style="display: flex; align-items: center; margin-bottom: 4px;">
                <sl-icon library="material" name="${agentData.isConnected || shared ? "radio_button_checked" : "circle"}" style="margin-right: 8px; flex: none;" title='${getCopy("connected-status-tooltip")}'></sl-icon>
                <span class="connection-status"></span>
              </li>
              <li style="display: flex; align-items: center; margin-bottom: 4px;">
                <sl-icon library="material" name="${isDirect ? "radio_button_checked" : "circle"}" style="margin-right: 8px;" title='${getCopy("connection-type-tooltip")}'></sl-icon>
                ${isDirect ? getCopy("direct-connection") : getCopy("relayed-connection")}
              </li>
              <li style="display: flex; align-items: center; margin-bottom: 4px;">
                <sl-icon library="material" name="${agentData.arcUpper === 0 ? "circle" : "link"}" style="margin-right: 8px;" title='${getCopy("arc-size-tooltip")}'></sl-icon>
                ${getCopy("arc-size")}: ${typeof agentData.arcLower !== "undefined" && typeof agentData.arcUpper !== "undefined" ? `${agentData.arcLower} – ${agentData.arcUpper}` : "—"}
              </li>
              <li style="display: flex; align-items: center; margin-bottom: 4px;">
                <sl-icon library="material" name="arrow_upward" style="margin-right: 8px;" title='${getCopy("sent-tooltip")}'></sl-icon>
                ${agentData.sentMb || 0} MB ${getCopy("sent")}
              </li>
              <li style="display: flex; align-items: center; margin-bottom: 4px;">
                <sl-icon library="material" name="arrow_downward" style="margin-right: 8px;" title='${getCopy("received-tooltip")}'></sl-icon>
                ${agentData.receivedMb || 0} MB ${getCopy("received")}
              </li>
              <li style="display: flex; align-items: center; margin-bottom: 4px;">
                <sl-icon library="material" name="outbox" style="margin-right: 8px;" title='${getCopy("messages-sent-tooltip")}'></sl-icon>
                ${agentData.sentMessages || 0} ${getCopy("messages-sent")}
              </li>
              <li style="display: flex; align-items: center; margin-bottom: 4px;">
                <sl-icon library="material" name="inbox" style="margin-right: 8px;" title='${getCopy("messages-received-tooltip")}'></sl-icon>
                ${agentData.receivedMessages || 0} ${getCopy("messages-received")}
              </li>
              <li style="display: flex; align-items: center; margin-bottom: 4px;">
                <sl-icon library="material" name="outbox" style="margin-right: 8px;" title='${getCopy("gossip-count-tooltip")}'></sl-icon>
                ${agentData.gossip_count > 0 ? agentData.gossip_count : "0"} ${getCopy("gossip_count")}
              </li>
              <li style="display: flex; align-items: center; margin-bottom: 4px;">
                <sl-icon library="material" name="timer" style="margin-right: 8px;" title='${getCopy("connected-for-tooltip")}'></sl-icon>
                ${agentData.connectedFor || "—"}
              </li>
              <li style="display: flex; align-items: center; margin-bottom: 4px;">
                <sl-icon library="material" name="pace" style="margin-right: 8px;" title='${getCopy("last-gossip-tooltip")}'></sl-icon>
                ${agentData.last_gossip_timestamp ? formatTimestamp(agentData.last_gossip_timestamp) : "never gossiped"}
              </li>
              <li style="display: flex; align-items: center; margin-bottom: 4px;">
                <sl-icon library="material" name="timer_pause" style="margin-right: 8px;" title='${getCopy("timeouts-tooltip")}'></sl-icon>
                ${agentData.timeouts > 0 ? agentData.timeouts : "0"} ${getCopy("timeouts")}
              </li>
              <li style="display: flex; align-items: center;">
                <sl-icon library="material" name="exclamation" style="margin-right: 8px;" title='${getCopy("errors-tooltip")}'></sl-icon>
                ${agentData.errors > 0 ? agentData.errors : "0"} ${getCopy("errors")}
              </li>
            </ul>
          `;
          tooltipDiv.querySelector(".connection-status")!.textContent = agentData.isConnected
            ? getCopy("connected")
            : shared
              ? fillCopy("conductor-group-shared-connection", {
                  group: agentData.conductorGroupId,
                  name: shared.holderName,
                })
              : getCopy("not-connected");
        }
        tooltipDiv.querySelector(".agent-name")!.textContent = agentName;

        document.body.appendChild(tooltipDiv);
        popperInstance = node.popper({
          content: tooltipDiv,
          popper: {
            placement: "top",
            modifiers: [
              {
                name: "offset",
                options: {
                  offset: [0, 10],
                },
              },
            ],
          },
        });

        this.activeTooltips.push({ popper: popperInstance, element: tooltipDiv });
        this.activeHoverTooltip = { nodeId: node.id(), close: hideTooltip };

        tooltipDiv.addEventListener("mouseenter", () => {
          isPointerOverTooltip = true;
          if (hideTimer) {
            clearTimeout(hideTimer);
            hideTimer = null;
          }
        });
        tooltipDiv.addEventListener("mouseleave", () => {
          isPointerOverTooltip = false;
          scheduleHide();
        });
      };

      node.on("mouseover", () => {
        isPointerOverNode = true;
        if (hideTimer) {
          clearTimeout(hideTimer);
          hideTimer = null;
        }
        showTooltip();
      });
      node.on("mouseout", () => {
        isPointerOverNode = false;
        scheduleHide();
      });
      node.on("tap", async () => {
        if (Date.now() < this._suppressNodeTapUntil) return;
        this.closeActiveContactTooltip();
        const agentData = node.data("agentData");
        const pubKeyToCopy = isMe ? this.myPubKey : agentData?.agentPubKey;
        if (!pubKeyToCopy) return;
        const copied = await copyToClipboard(pubKeyToCopy, "network-graph pubkey");
        if (copied) {
          this.setCopiedNode(node.id());
        }
      });
    });

    this.cy.on("tap", (event: any) => {
      if (event.target === this.cy) {
        this.closeActiveContactTooltip();
      }
    });
  }
}
