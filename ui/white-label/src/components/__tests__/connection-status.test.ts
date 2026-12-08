import { describe, it, expect, afterEach } from "vitest";

import "../connection-status";
import { getCopy } from "../../copy/copy";
import { connectionService } from "../../services/client/connection-service";
import { syncStateService } from "../../services/client/sync-state-service";

/**
 * What the footer status widget claims, against what is actually true (happy-dom).
 *
 * Two states are pinned here. The home dashboard mounts this widget with no conductor
 * session at all, where it used to say "Disconnected" in red for good: there is nothing
 * to be disconnected from. And the popup floats above the footer rather than covering it,
 * so both labels are read at once and have to be the same label.
 *
 * Driven through the real singletons the widget reads (`syncStateService.state`,
 * `connectionService.unytStore` / `connectionHealth`), so the branch under test is the
 * production one.
 */

/** Enough of the store for the widget's `unytStore?.boot.get()` reads. */
const OPEN_SESSION = { boot: { get: () => ({ appReady: false, isProgenitor: false }) } };

function noNetworkOpen() {
  (connectionService as any).unytStore = undefined;
  syncStateService.reset();
}

function sessionInPhase(phase: "synced" | "syncing" | "disconnected") {
  (connectionService as any).unytStore = OPEN_SESSION;
  syncStateService.state.set({
    phase,
    globalDefinition: null,
    lastChecked: Date.now(),
    startedAt: Date.now() - 1000,
  });
}

async function mountStatus(showPopup = false): Promise<any> {
  const el: any = document.createElement("connection-status");
  document.body.appendChild(el);
  await el.checkConnection();
  el._showPopup = showPopup;
  await el.updateComplete;
  return el;
}

function footerText(el: any): string {
  const node = el.shadowRoot.querySelector(".status-container:not(.details-status)");
  expect(node, "the footer renders a status").toBeTruthy();
  return (node.textContent || "").trim();
}

function popupText(el: any): string {
  const node = el.shadowRoot.querySelector(".status-container.details-status");
  expect(node, "the popup renders a status").toBeTruthy();
  return (node.textContent || "").trim();
}

function indicatorClasses(el: any): string[] {
  const dot = el.shadowRoot.querySelector(
    ".status-container:not(.details-status) .status-indicator"
  );
  return Array.from(dot.classList) as string[];
}

afterEach(() => {
  document.body.innerHTML = "";
  (connectionService as any).unytStore = undefined;
  connectionService.connectionHealth.set("connecting");
  syncStateService.reset();
});

describe("connection-status: with no network open", () => {
  it("says no value network is open, rather than claiming a lost connection", async () => {
    noNetworkOpen();

    const el = await mountStatus();

    expect(footerText(el)).toBe(getCopy("no-network-open"));
    expect(footerText(el)).not.toBe(getCopy("disconnected"));
  });

  it("leaves the indicator off the red that a lost connection paints", async () => {
    noNetworkOpen();

    const el = await mountStatus();

    // The bare `.status-indicator` rule is red, so the honest state needs its own class.
    expect(indicatorClasses(el)).toContain("idle");
    expect(indicatorClasses(el)).not.toContain("disconnected");
  });

  it("still says disconnected once a session that was open drops", async () => {
    sessionInPhase("disconnected");

    const el = await mountStatus();

    expect(footerText(el)).toBe(getCopy("disconnected"));
    expect(indicatorClasses(el)).not.toContain("idle");
  });
});

describe("connection-status: the footer and the popup over it", () => {
  const states: Array<[name: string, prepare: () => void]> = [
    ["no network open", noNetworkOpen],
    ["synced", () => sessionInPhase("synced")],
    ["syncing", () => sessionInPhase("syncing")],
    ["disconnected", () => sessionInPhase("disconnected")],
  ];

  it.each(states)("say the same thing in the %s state", async (_name, prepare) => {
    prepare();

    const el = await mountStatus(true);

    expect(popupText(el)).toBe(footerText(el));
  });

  it("says the same thing while the connection is being retried", async () => {
    sessionInPhase("synced");
    connectionService.connectionHealth.set("reconnecting");

    const el = await mountStatus(true);

    expect(footerText(el)).toBe(getCopy("reconnecting"));
    expect(popupText(el)).toBe(footerText(el));
  });
});
