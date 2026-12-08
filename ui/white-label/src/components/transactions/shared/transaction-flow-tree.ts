import { LitElement, css, html, svg, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { hierarchy, tree as d3Tree, type HierarchyPointNode } from "d3-hierarchy";
import type { Transaction } from "../../../types/transactions";
import { buildTransactionFlowTree, type FlowTreeNode } from "../../../utils/transaction-helpers";
import { getCopy } from "../../../copy/copy";
import { truncateHash } from "../../../utils/formatters";
import { HeldContactsScope } from "../../../services/db/held-contacts";
import { agentSettingsDB } from "../../../services/db/agent-settings-db";
import { connectionService } from "../../../services";

const ROW_H = 46;
const COL_W = 70;
const IDENTICON_AGENT = 22;
const IDENTICON_STAGE = 22;
const IDENTICON_FUTURE = 20;
const BORDER_PAD = 3;

function capName(name: string): string {
  return name.length > 6 ? name.slice(0, 6) + "\u2026" : name;
}

function isDeepFutureNode(node: HierarchyPointNode<FlowTreeNode>): boolean {
  return (
    node.data.status === "future" &&
    node.parent?.data.status === "future" &&
    node.parent?.parent?.data.status === "future"
  );
}

function nodeRadiusFromHierarchy(node: HierarchyPointNode<FlowTreeNode>): number {
  const d = node.data;
  const isFuture = d.status === "future";
  const isCurrent = d.status === "current";
  const isDeep = isDeepFutureNode(node);
  if (d.type === "agent") {
    const sz = isFuture ? IDENTICON_FUTURE : IDENTICON_AGENT;
    const hasBorder = (isCurrent || isFuture) && !isDeep;
    return sz / 2 + (hasBorder ? BORDER_PAD : 0);
  }
  const sz = isFuture ? IDENTICON_FUTURE : IDENTICON_STAGE;
  return (sz * Math.SQRT2) / 2;
}

@customElement("transaction-flow-tree")
export class TransactionFlowTree extends LitElement {
  @property({ attribute: false }) transaction!: Transaction;
  @property({ attribute: false }) additionalHistory: Transaction[] = [];
  @property({ type: String }) viewerPubKeyB64 = "";
  @property({ type: Boolean }) isCompleted = false;
  @state() private _nameMap: Map<string, string> = new Map();
  private _heldScope = new HeldContactsScope();

  private get _heldNames(): Map<string, string> {
    return this._heldScope.stale ? new Map() : this._nameMap;
  }

  override connectedCallback() {
    super.connectedCallback();
    this._resolveNames();
  }

  override willUpdate(changed: Map<string, unknown>) {
    if (changed.has("transaction")) {
      this._resolveNames();
    }
  }

  private async _resolveNames() {
    const map = new Map<string, string>();
    try {
      const myPubKey = connectionService.client?.myPubKey
        ? (connectionService.myPubKeyB64 ?? "")
        : undefined;
      const contacts = await this._heldScope.load();
      const settings = await agentSettingsDB.getSettings();
      const contactMap = new Map(contacts.map(c => [c.pubkey, c.name]));
      const myName = settings.name || getCopy("me");

      if (myPubKey) map.set(myPubKey, capName(myName));

      for (const [pk, name] of contactMap) {
        if (!map.has(pk)) map.set(pk, capName(name));
      }

      this._nameMap = map;
    } catch (e) {
      // Cleared rather than kept: names left over from a failed resolve would read as this
      // network's, and the load above may have established nothing to contradict them.
      this._nameMap = new Map();
      console.warn("transaction-flow-tree: could not resolve counterparty names:", e);
    }
  }

  private _agentLabel(pubkey: string): string {
    const names = this._heldNames;
    if (names.has(pubkey)) return names.get(pubkey)!;
    return pubkey ? truncateHash(pubkey) : "";
  }

  static override styles = css`
    :host {
      display: block;
      padding: 0;
    }
    .tree-label {
      font-size: 0.7rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      font-weight: 600;
      color: var(--sl-color-neutral-500);
      margin: 0;
    }
    .svg-scroll {
      overflow-x: auto;
      overflow-y: hidden;
    }
    svg {
      display: block;
      margin: 0 auto;
    }
    .link-completed {
      fill: none;
      stroke: var(--sl-color-primary-700);
      stroke-width: 2;
    }
    .link-future {
      fill: none;
      stroke: var(--sl-color-primary-700);
      stroke-width: 1.5;
      stroke-dasharray: 4 3;
    }
    .link-deep-future {
      fill: none;
      stroke: var(--sl-color-neutral-300);
      stroke-width: 1;
      stroke-dasharray: 4 3;
    }
    .stage-label {
      font-size: 0.65rem;
      fill: var(--sl-color-neutral-700);
      text-anchor: middle;
    }
    .stage-label.future {
      fill: var(--sl-color-primary-700);
      font-weight: 500;
    }
    .stage-label.deep-future {
      fill: var(--sl-color-neutral-400);
      font-weight: 400;
    }
    .stage-label.current {
      fill: var(--sl-color-primary-700);
      font-weight: 600;
    }
    .count-badge {
      font-size: 0.55rem;
      fill: var(--sl-color-neutral-500);
    }
    .node-group.future {
      opacity: 0.75;
    }
    .node-group.deep-future {
      opacity: 0.4;
    }
    .check-circle {
      fill: var(--sl-color-primary-600);
    }
    .check-mark {
      fill: white;
      font-size: 8px;
      text-anchor: middle;
      dominant-baseline: central;
      font-weight: bold;
    }
    .loop-box {
      fill: none;
      stroke: var(--sl-color-neutral-300);
      stroke-width: 1;
      stroke-dasharray: 4 3;
    }
    .loop-box.completed {
      stroke: var(--sl-color-primary-400);
    }
    .loop-box.current {
      stroke: var(--sl-color-primary-400);
    }
    .loop-tab {
      fill: var(--sl-color-neutral-200);
      stroke: var(--sl-color-neutral-300);
      stroke-width: 1;
    }
    .loop-tab.completed,
    .loop-tab.current {
      fill: var(--sl-color-primary-100);
      stroke: var(--sl-color-primary-400);
    }
    .loop-tab-text {
      font-size: 0.45rem;
      font-weight: 600;
      fill: var(--sl-color-neutral-500);
      text-anchor: start;
      dominant-baseline: central;
    }
    .loop-tab-text.completed,
    .loop-tab-text.current {
      fill: var(--sl-color-primary-700);
    }
    .agent-label {
      font-size: 0.55rem;
      fill: var(--sl-color-neutral-600);
      text-anchor: middle;
      dominant-baseline: auto;
    }
    .agent-label.future {
      fill: var(--sl-color-neutral-500);
    }
    .agent-label.deep-future {
      fill: var(--sl-color-neutral-400);
    }
  `;

  override render() {
    if (!this.transaction) return nothing;

    const treeData = buildTransactionFlowTree(
      this.transaction,
      this.viewerPubKeyB64 || undefined,
      this.additionalHistory.length > 0 ? this.additionalHistory : undefined
    );
    if (!treeData) return nothing;

    if (this.isCompleted) {
      markAllCompleted(treeData);
    }

    const rawRoot = hierarchy(treeData, d => d.children);
    const maxDepth = rawRoot.height;
    const leaves = rawRoot.leaves().length;

    // Horizontal layout: width = depth (columns), height = leaf spread (rows)
    const treeW = Math.max(160, (maxDepth + 1) * COL_W);
    const treeH = Math.max(60, leaves * ROW_H);

    const layout = d3Tree<FlowTreeNode>()
      .size([treeH, treeW])
      .separation((a, b) => (a.parent === b.parent ? 1 : 1.5));
    const root = layout(rawRoot);

    const PAD_LEFT = 12;
    const PAD_TOP = 32;
    const PAD_RIGHT = 20;
    const PAD_BOTTOM = 24;
    const svgW = treeW + PAD_LEFT + PAD_RIGHT;
    const svgH = treeH + PAD_TOP + PAD_BOTTOM;

    const links = root.links();
    const nodes = root.descendants();

    return html`
      <div class="tree-label">${getCopy("transaction-flow")}</div>
      <div class="svg-scroll">
        <svg
          width="${svgW}"
          height="${svgH}"
          viewBox="0 0 ${svgW} ${svgH}"
          aria-label="${getCopy("transaction-flow")}"
        >
          ${links.map(link => {
            const isFuture =
              link.source.data.status === "future" || link.target.data.status === "future";
            const isDeep = isDeepFutureNode(link.source) || isDeepFutureNode(link.target);
            const linkClass = !isFuture
              ? "link-completed"
              : isDeep
                ? "link-deep-future"
                : "link-future";
            const srcR = nodeRadiusFromHierarchy(link.source);
            const tgtR = nodeRadiusFromHierarchy(link.target);
            const sx = link.source.y + PAD_LEFT + srcR;
            const sy = link.source.x + PAD_TOP;
            const tx = link.target.y + PAD_LEFT - tgtR;
            const ty = link.target.x + PAD_TOP;
            const mx = (sx + tx) / 2;
            const pathD = `M${sx},${sy} C${mx},${sy} ${mx},${ty} ${tx},${ty}`;
            return svg`<path
              class="${linkClass}"
              d="${pathD}"
            />`;
          })}
          ${nodes.map(node => this._renderNode(node, PAD_LEFT, PAD_TOP))}
        </svg>
      </div>
    `;
  }

  private _renderNode(node: HierarchyPointNode<FlowTreeNode>, padLeft: number, padTop: number) {
    const d = node.data;
    // In horizontal layout: node.y = horizontal position, node.x = vertical position
    const cx = node.y + padLeft;
    const cy = node.x + padTop;
    const isFuture = d.status === "future";
    const isCurrent = d.status === "current";
    const isDeep = isDeepFutureNode(node);
    const groupClass = isDeep ? "deep-future" : isFuture ? "future" : "";

    if (d.type === "agent") {
      const size = isFuture ? IDENTICON_FUTURE : IDENTICON_AGENT;
      const statusClass = isDeep ? "deep-future" : isFuture ? "future" : isCurrent ? "current" : "";
      const agentName = this._agentLabel(d.pubkey || "");
      const showBorder = (isCurrent || isFuture) && !isDeep;
      return svg`
        <g class="node-group ${groupClass}">
          ${
            showBorder
              ? svg`
            <circle
              cx="${cx}" cy="${cy}"
              r="${size / 2 + BORDER_PAD}"
              fill="#fff"
              stroke="#fff"
              stroke-width="2"
            />
          `
              : nothing
          }
          <foreignObject
            x="${cx - size / 2}"
            y="${cy - size / 2}"
            width="${size}"
            height="${size}"
          >
            <identicon-component
              pubkey="${d.pubkey || ""}"
              size="${size}"
              avatarType="discs"
              shape="circle"
              .static=${true}
              .suppressTitle=${true}
            ></identicon-component>
          </foreignObject>
          ${
            agentName
              ? svg`
            <text class="agent-label ${statusClass}" x="${cx}" y="${cy - size / 2 - BORDER_PAD - 2}">
              ${agentName}
            </text>
          `
              : nothing
          }
        </g>
      `;
    }

    // Stage node
    const size = isFuture ? IDENTICON_FUTURE : IDENTICON_STAGE;
    const label = getCopy(d.label.toLowerCase(), undefined, true);
    const countText = d.count && d.count > 1 ? `×${d.count}` : "";
    const statusClass = isDeep ? "deep-future" : isFuture ? "future" : isCurrent ? "current" : "";
    const labelY = cy + size / 2 + 12;

    const isCounter = d.label === "Counter";
    const boxPadX = 10;
    const boxPadTop = 8;
    const boxPadBottom = 16;
    const boxW = size + boxPadX * 2;
    const boxH = size + boxPadTop + boxPadBottom;
    const boxX = cx - boxW / 2;
    const boxY = cy - size / 2 - boxPadTop;
    const tabW = 22;
    const tabH = 10;

    return svg`
      <g class="node-group ${groupClass}">
        ${
          isCounter
            ? svg`
            <rect
              class="loop-box ${statusClass}"
              x="${boxX}" y="${boxY}"
              width="${boxW}" height="${boxH}"
              rx="2"
            />
            <rect
              class="loop-tab ${statusClass}"
              x="${boxX}" y="${boxY}"
              width="${tabW}" height="${tabH}"
              rx="2"
            />
            <text
              class="loop-tab-text ${statusClass}"
              x="${boxX + 3}" y="${boxY + tabH / 2}"
            >loop</text>
          `
            : nothing
        }
        ${
          d.txId && !isFuture
            ? svg`
            <foreignObject
              x="${cx - size / 2}"
              y="${cy - size / 2}"
              width="${size}"
              height="${size}"
            >
              <identicon-component
                pubkey="${d.txId}"
                size="${size}"
                avatarType="discs"
                shape="diamond"
                .static=${true}
                .suppressTitle=${true}
              ></identicon-component>
            </foreignObject>
          `
            : svg`
            <rect
              x="${cx - size / 2}"
              y="${cy - size / 2}"
              width="${size}"
              height="${size}"
              rx="4"
              fill="${isCurrent ? "var(--sl-color-primary-100)" : isFuture ? "#fff" : "var(--sl-color-neutral-200)"}"
              stroke="${isCurrent ? "var(--sl-color-primary-500)" : isDeep ? "var(--sl-color-neutral-300)" : isFuture ? "var(--sl-color-primary-700)" : "var(--sl-color-neutral-400)"}"
              stroke-width="1.5"
              transform="rotate(45, ${cx}, ${cy})"
            />
          `
        }
        ${
          d.status === "completed"
            ? svg`
            <circle
              class="check-circle"
              cx="${cx + size / 2 - 2}"
              cy="${cy - size / 2 + 2}"
              r="6"
            />
            <text
              class="check-mark"
              x="${cx + size / 2 - 2}"
              y="${cy - size / 2 + 2}"
            >✓</text>
          `
            : nothing
        }
        <text class="stage-label ${statusClass}" x="${cx}" y="${labelY}">
          ${label}${countText ? svg`<tspan class="count-badge"> ${countText}</tspan>` : nothing}
        </text>
      </g>
    `;
  }
}

function markAllCompleted(node: FlowTreeNode): void {
  if (node.status !== "future") node.status = "completed";
  if (node.children) {
    for (const child of node.children) {
      if (child.status !== "future") markAllCompleted(child);
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "transaction-flow-tree": TransactionFlowTree;
  }
}
