import { describe, it, expect, beforeEach, afterEach } from "vitest";
// The app shell mounts the Dexie-backed services; with no store behind them their reads
// reject unhandled and take the run down with them.
import "fake-indexeddb/auto";
import {
  enterAppView,
  resetAppShell,
  stubCanvasContext,
  teardownAppShell,
} from "../__test-utils__/app-shell";

/**
 * The developer zome-call panel, as the app shell mounts it (happy-dom).
 *
 * It sits in a `display:none` box for everyone who has not pinned it, and CSS is not
 * something Lit consults. Every zome call moves the history signal the panel renders from,
 * and each render walks up to two hundred entries calling `JSON.stringify` on a payload and
 * on a whole zome-call return value, none of which `sl-details` defers.
 */

import "../app-element";

stubCanvasContext();

/** `showZomeCalls` reads the settings signal, which needs a live store. The pin state is
 * what this is about, so it is given rather than stood up. */
async function mountAppView(pinned: boolean): Promise<any> {
  const el: any = document.createElement("app-root");
  enterAppView(el);
  Object.defineProperty(el, "showZomeCalls", { get: () => pinned, configurable: true });
  document.body.appendChild(el);
  await new Promise(r => setTimeout(r, 0));
  await el.updateComplete;
  return el;
}

beforeEach(resetAppShell);
afterEach(teardownAppShell);

describe("the app shell's developer zome-call panel", () => {
  it("mounts nothing while the panel is not pinned", async () => {
    const el = await mountAppView(false);

    // Asserting the wrapper is a positive control: it exists only inside the app-shell
    // branch, so a mount that silently landed on a boot view would fail here rather than
    // pass the line below for the wrong reason.
    expect(el.shadowRoot.querySelector(".zomecall-lists-container")).toBeTruthy();
    expect(el.shadowRoot.querySelector("zomecall-lists")).toBeNull();
  });

  it("mounts it, rendered, once the panel is pinned", async () => {
    // The panel's settings read must finish inside the test: one that lands after happy-dom's
    // teardown dispatches Node's `Event`, which happy-dom rejects.
    const loaded = new Promise(resolve =>
      document.addEventListener("toggle-loaded", resolve, { once: true })
    );
    const el = await mountAppView(true);

    const panel = el.shadowRoot.querySelector("zomecall-lists") as any;
    expect(panel).toBeTruthy();
    // Its own first render, not just the tag: the panel's card is what the pinned user
    // sees, and it is what the unpinned one was paying to build.
    expect(panel.shadowRoot.querySelector(".queues-card")).toBeTruthy();
    await loaded;
  });
});
