import { describe, it, expect } from "vitest";
import {
  shouldAutoOpenGlobalWizard,
  shouldAutoCloseGlobalWizard,
  pickMigrationEntryApp,
} from "../app-element";

/**
 * The progenitor global-init wizard auto-open gate (B81).
 *
 * The decision belongs to the progenitor's OWN store: `hasLocalGlobalDefinition === false`
 * is the only reading that means "I have not created it", because an agent's own authored
 * entries are always local to it. The network read cannot answer that question — an absent
 * definition and an unsynced one look the same — so it is kept only as a safety net against
 * a joiner that a no-designated-progenitor network flags as progenitor by default. The
 * tri-state is load-bearing: `undefined` (the read has not answered) must never open the
 * wizard, or a returning progenitor gets it flashed at them mid-sync.
 *
 * The latch (`wizardAutoOpened`) is session-wide: once the wizard has auto-opened it never
 * opens again that session, so a dismissal stays dismissed.
 */
describe("shouldAutoOpenGlobalWizard", () => {
  const open = {
    isProgenitor: true,
    appReady: false,
    bootErrored: false,
    wizardAutoOpened: false,
    syncPhase: "connected" as const,
    hasGlobalDefinition: false,
    hasLocalGlobalDefinition: false,
  };

  it("opens for a progenitor whose own store confirms no definition to create", () => {
    expect(shouldAutoOpenGlobalWizard(open)).toBe(true);
  });

  it("stays closed for a progenitor who HAS the definition in their own store", () => {
    // The returning progenitor on a cold restart: their definition is on their own chain,
    // so it is in their own store — whatever the network read is doing meanwhile. This is
    // the flash, and it stays shut even when the network read reports nothing.
    expect(shouldAutoOpenGlobalWizard({ ...open, hasLocalGlobalDefinition: true })).toBe(false);
  });

  it("stays closed while the local read has not answered", () => {
    // `undefined` is "don't know" (no alliance cell yet, a dropped socket) — never "you
    // have not created it". Concluding from an unanswered read is the bug itself.
    expect(shouldAutoOpenGlobalWizard({ ...open, hasLocalGlobalDefinition: undefined })).toBe(
      false
    );
  });

  it("stays closed in the pre-'connected' phases — the flash the gate must avoid", () => {
    for (const syncPhase of ["disconnected", "syncing", "synced"] as const) {
      expect(shouldAutoOpenGlobalWizard({ ...open, syncPhase })).toBe(false);
    }
  });

  it("stays closed when the network reports a definition — the joiner safety net", () => {
    // A no-designated-progenitor network flags every agent progenitor by default, so a
    // plain joiner reaches this gate with an empty local store. The network read is what
    // stops them being handed a wizard that overwrites the network's live definition.
    expect(shouldAutoOpenGlobalWizard({ ...open, hasGlobalDefinition: true })).toBe(false);
  });

  it("stays closed over an errored boot", () => {
    expect(shouldAutoOpenGlobalWizard({ ...open, bootErrored: true })).toBe(false);
  });

  it("stays closed once the wizard has already been opened this session", () => {
    // The one-shot: a prior open means no re-open, so a dismissal stays dismissed.
    expect(shouldAutoOpenGlobalWizard({ ...open, wizardAutoOpened: true })).toBe(false);
  });

  it("stays closed for a non-progenitor or once the app is ready", () => {
    expect(shouldAutoOpenGlobalWizard({ ...open, isProgenitor: false })).toBe(false);
    expect(shouldAutoOpenGlobalWizard({ ...open, appReady: true })).toBe(false);
  });
});

/**
 * The auto-CLOSE dismisses the auto-opened wizard once a definition exists so boot can
 * finish, even when the definition appears on a different network. It is gated on
 * `autoOpenedShowing` (set at the auto-open site, cleared on every close), so it acts only
 * while that wizard is showing.
 */
describe("shouldAutoCloseGlobalWizard", () => {
  const closing = { autoOpenedShowing: true, hasGlobalDefinition: true };

  it("closes an auto-opened wizard once a definition exists", () => {
    expect(shouldAutoCloseGlobalWizard(closing)).toBe(true);
  });

  it("does nothing once the auto-opened wizard is no longer showing", () => {
    expect(shouldAutoCloseGlobalWizard({ ...closing, autoOpenedShowing: false })).toBe(false);
  });

  it("stays open while there is no definition yet", () => {
    expect(shouldAutoCloseGlobalWizard({ ...closing, hasGlobalDefinition: false })).toBe(false);
  });
});

/**
 * Start-migration pressed on the app-less dashboard has no conductor connection to check
 * readiness against, so the shell sends the user into a network first. The ceremony walks every
 * network once it runs, so the pick only has to be a network that is actually enterable — and
 * predictable: the one the user was last in.
 */
describe("pickMigrationEntryApp", () => {
  const net = (installedAppId: string, enabled = true) => ({ installedAppId, enabled });

  it("prefers the session's last active network", () => {
    expect(pickMigrationEntryApp([net("a"), net("b")], "b")).toBe("b");
  });

  it("falls back to the first enabled network when there is no active one", () => {
    expect(pickMigrationEntryApp([net("a"), net("b")], "")).toBe("a");
  });

  it("skips disabled networks, including a disabled active one", () => {
    expect(pickMigrationEntryApp([net("a", false), net("b")], "a")).toBe("b");
  });

  it("answers null when nothing is enabled — there is nothing to migrate", () => {
    expect(pickMigrationEntryApp([net("a", false)], "a")).toBe(null);
    expect(pickMigrationEntryApp([], "")).toBe(null);
  });
});
