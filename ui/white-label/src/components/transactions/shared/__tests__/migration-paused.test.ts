import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render } from "lit";

/**
 * The shared migration pause the external-service modals delegate to: the dialog they render in
 * place of their form, and the guard their submit handlers call. Driven through the REAL detection
 * signal, so this pins the mapping those modals rely on: paused whenever ANY network has a pending
 * migration, because the operator's HOT Reserve and bridge are down for the whole window.
 */

import {
  guardMigrationPaused,
  isMigrationRequired,
  renderMigrationPausedDialog,
} from "../migration-paused";
import { getCopy } from "../../../../copy/copy";
import { migrationUpdateService } from "../../../../services/migration-update-service";

/** A fresh "nothing pending" state (the signal holds a mutable object). */
const noMigration = () => ({ pending: [], show: false, everyResponded: false, newerBuild: null });

const pendingNetwork = {
  installedAppId: "app-1",
  displayName: "Net",
  currentDnaHashB64: "uhC0k_now",
  target: { to_dna_hash: "uhC0k_next", to_version: "v2" },
};

function setState(show: boolean, pending: (typeof pendingNetwork)[] = []) {
  migrationUpdateService.state.set({ pending, show, everyResponded: true, newerBuild: null });
}

function renderPaused(agent: "swap" | "bridge" = "swap"): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  render(
    renderMigrationPausedDialog({ open: true, label: "Pay", agent, onClose: () => {} }),
    host as HTMLElement
  );
  return host;
}

beforeEach(() => {
  migrationUpdateService.state.set(noMigration());
});

afterEach(() => {
  document.body.innerHTML = "";
  migrationUpdateService.state.set(noMigration());
});

describe("isMigrationRequired", () => {
  it("is true for ANY pending migration — global, no per-network logic", () => {
    expect(isMigrationRequired()).toBe(false);
    // A partial rollout still pauses: the banner's all-or-nothing `show` gate stays down when a
    // superseded network isn't the only one, but the operator's services are down regardless.
    setState(false, [pendingNetwork]);
    expect(isMigrationRequired()).toBe(true);
    setState(true, [pendingNetwork]);
    expect(isMigrationRequired()).toBe(true);
  });

  it("is false only when nothing is pending, whatever the banner says", () => {
    setState(true, []);
    expect(isMigrationRequired()).toBe(false);
  });
});

describe("renderMigrationPausedDialog", () => {
  it("says why, keeps the modal's own label, and offers the way to migrate", () => {
    const host = renderPaused("swap");

    const panel = host.querySelector('[data-testid="unyt-migration-paused"]')!;
    expect(panel.textContent).toContain(getCopy("migration-locked-title"));
    expect(panel.textContent).toContain(getCopy("migration-locked-swap-body"));
    // It is not a pause and it does not resume — the old framing must not survive under a
    // hardcoded literal that bypasses getCopy.
    expect(panel.textContent).not.toContain("Paused for migration");
    expect(panel.textContent).not.toContain("The system is migrating");
    expect(host.querySelector('[slot="label"]')!.textContent).toContain("Pay");

    const events: Event[] = [];
    document.body.addEventListener("open-update-modal", e => events.push(e));
    (host.querySelector('[data-testid="unyt-migration-paused-migrate"]') as HTMLElement).click();
    // `open-update-modal` is the banner's own event — the shell's host listener opens the migration
    // modal from cache, so it must cross the modal's shadow boundary.
    expect(events).toHaveLength(1);
    expect((events[0] as CustomEvent).bubbles).toBe(true);
    expect((events[0] as CustomEvent).composed).toBe(true);
  });

  it("swap and bridge each say a different agent closed its chain", () => {
    const swap = renderPaused("swap");
    expect(swap.textContent).toContain("The HOT Reserve has closed its chain and migrated.");
    document.body.innerHTML = "";

    const bridge = renderPaused("bridge");
    expect(bridge.textContent).toContain("The bridge agent has closed its chain on this version.");
  });

  it("offers no way to proceed with the paused action", () => {
    const host = renderPaused();
    const buttons = Array.from(host.querySelectorAll("sl-button")).map(b =>
      (b.textContent ?? "").trim()
    );
    expect(buttons).toEqual([getCopy("migrate-now")]);
  });
});

describe("guardMigrationPaused", () => {
  it("lets the action through when no migration is required", () => {
    expect(guardMigrationPaused("swap")).toBe(false);
    expect(document.querySelector("sl-alert")).toBeNull();
  });

  it("stops the action and says why when one is", () => {
    setState(true, [pendingNetwork]);
    expect(guardMigrationPaused("swap")).toBe(true);
    expect(document.querySelector("sl-alert")?.textContent).toContain(
      getCopy("migration-locked-swap-body")
    );
  });

  it("carries the bridge wording for a bridge action", () => {
    setState(true, [pendingNetwork]);
    expect(guardMigrationPaused("bridge")).toBe(true);
    expect(document.querySelector("sl-alert")?.textContent).toContain(
      getCopy("migration-locked-bridge-body")
    );
  });
});
