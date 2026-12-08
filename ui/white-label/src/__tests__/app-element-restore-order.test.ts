import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { setTauriContext, resetTauriMocks } from "../__test-utils__/tauri-mock";

/**
 * The restore path under install-with-init_properties (task 19): the fetched
 * package rides `install_app` as the alliance role's init_properties, so the
 * DNA's `init` opens the migrated chain on the FIRST zome call — there is no
 * post-install `migration_init`. The retry/classify policy lives in
 * migration-open-service.driveRestoreInit (unit-tested there); this suite guards
 * the shell's mapping of its outcome:
 *  - nothing precedes the session connect; on "migrated" the shell caches the DNA;
 *  - "timed-out" (still too-early after the deadline) shows the reassuring waiting
 *    notice, "failed" shows the actionable one, and neither caches migrated;
 *  - while the drive is in flight (onWaiting) the finishing-setup state shows.
 *
 * Seam: the real <app-root>; driveRestoreInit + markMigrated are mocked, and the
 * session / network / dna singletons are spied.
 */

const { calls, markMigratedMock, driveRestoreInitMock, carryForwardMock } = vi.hoisted(() => {
  const calls: string[] = [];
  return {
    calls,
    markMigratedMock: vi.fn(() => {
      calls.push("markMigrated");
    }),
    driveRestoreInitMock: vi.fn(async (_opts?: { onWaiting?: () => void }): Promise<string> => {
      calls.push("drive-restore-init");
      return "migrated";
    }),
    carryForwardMock: vi.fn(async (_from: string, _to: string): Promise<string> => {
      calls.push("carryForward");
      return "carried";
    }),
  };
});

const { voucherCarryMock } = vi.hoisted(() => ({
  voucherCarryMock: vi.fn(async (_from: string, _to: string) => "carried"),
}));
vi.mock("../services/db/voucher-db", () => ({ voucherDB: { carryForward: voucherCarryMock } }));

vi.mock("../services/db/contacts-db", () => ({
  contactsDB: {
    carryForward: carryForwardMock,
    getContacts: vi.fn().mockResolvedValue([]),
    getContact: vi.fn().mockResolvedValue(undefined),
  },
}));

// The shell routes to /transactions during the join flow — page.js isn't
// started in this harness, so stub the navigation (not under test here).
vi.mock("../router.js", async () => {
  const actual = await vi.importActual<typeof import("../router.js")>("../router.js");
  return { ...actual, sendTo: vi.fn() };
});

vi.mock("../services/migration-open-service", async () => {
  const actual = await vi.importActual<typeof import("../services/migration-open-service")>(
    "../services/migration-open-service"
  );
  return { ...actual, markMigrated: markMigratedMock, driveRestoreInit: driveRestoreInitMock };
});

import "../app-element";
import { sessionManager } from "../services/client/session-manager";
import { networkManager } from "../services/client/network-manager";
import { dnaService } from "../services";

function joinedEvent(extra: Record<string, unknown> = {}): CustomEvent {
  return new CustomEvent("network-joined", {
    detail: { installed_app_id: "app-new", port: 1234, token: [1, 2, 3], ...extra },
  });
}

function flush(times = 4): Promise<void> {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < times; i++) p = p.then(() => new Promise(r => setTimeout(r, 0)));
  return p;
}

describe("app-root restore mapping (install-with-init_properties, no migration_init)", () => {
  beforeEach(() => {
    localStorage.clear();
    resetTauriMocks();
    setTauriContext(true);
    (window as any)._unytRouterStarted = true;
    calls.length = 0;
    markMigratedMock.mockClear();
    carryForwardMock.mockClear().mockImplementation(async () => {
      calls.push("carryForward");
      return "carried";
    });
    driveRestoreInitMock.mockClear().mockImplementation(async () => {
      calls.push("drive-restore-init");
      return "migrated";
    });

    vi.spyOn(sessionManager, "handleNetworkCreated").mockImplementation(async () => {
      calls.push("session-connected");
    });
    vi.spyOn(networkManager, "refreshNetworks").mockImplementation(async () => {
      calls.push("refreshNetworks");
      return [] as any;
    });
    // fullDnaHash null keeps loadDnaInfo from arming detection/lock probes here.
    vi.spyOn(dnaService, "getDnaInfo").mockResolvedValue({
      version: "0.0.0",
      dnaHash: "x",
      fullDnaHash: null,
      appName: "Unyt",
    } as any);
  });

  afterEach(() => {
    document.body.innerHTML = "";
    setTauriContext(false);
    vi.restoreAllMocks();
  });

  async function mountAndJoin(detailExtra: Record<string, unknown>): Promise<any> {
    const el: any = document.createElement("app-root");
    el._triggerSessionRestore = vi.fn().mockResolvedValue(undefined);
    // happy-dom lacks the toast animation API the real notices use — record instead.
    el._showRestoreWaitingNotice = vi.fn();
    el._showRestoreFailedNotice = vi.fn();
    el._finishingHide = vi.fn();
    el._showRestoreFinishingToast = vi.fn(() => ({ hide: el._finishingHide }));
    document.body.appendChild(el);
    await flush();
    el._handleNetworkCreated(joinedEvent(detailExtra));
    await flush(8);
    return el;
  }

  it("restore 'migrated': refreshes then drives init after connect, marks migrated — nothing precedes connect", async () => {
    const el = await mountAndJoin({ migrationToDnaB64: "uhC0k_new" });

    expect(driveRestoreInitMock).toHaveBeenCalledTimes(1);
    // Nothing precedes the session connect; the boot refresh runs BEFORE the
    // (possibly long) restore drive so DNA info isn't stale during the wait;
    // markMigrated fires only after the drive confirms migration.
    expect(calls[0]).toBe("session-connected");
    expect(calls.indexOf("refreshNetworks")).toBeLessThan(calls.indexOf("drive-restore-init"));
    expect(calls.indexOf("markMigrated")).toBeGreaterThan(calls.indexOf("drive-restore-init"));
    expect(markMigratedMock).toHaveBeenCalledWith("uhC0k_new");
    expect(el._showRestoreWaitingNotice).not.toHaveBeenCalled();
    expect(el._showRestoreFailedNotice).not.toHaveBeenCalled();
  });

  it("plain join (no package): no init drive, no markMigrated", async () => {
    await mountAndJoin({});

    expect(driveRestoreInitMock).not.toHaveBeenCalled();
    expect(markMigratedMock).not.toHaveBeenCalled();
    expect(calls.slice(0, 2)).toEqual(["session-connected", "refreshNetworks"]);
  });

  it("'timed-out': shows the reassuring waiting notice, never caches migrated", async () => {
    driveRestoreInitMock.mockImplementation(async () => {
      calls.push("drive-restore-init");
      return "timed-out";
    });

    const el = await mountAndJoin({ migrationToDnaB64: "uhC0k_new" });

    expect(el._showRestoreWaitingNotice).toHaveBeenCalled();
    expect(el._showRestoreFailedNotice).not.toHaveBeenCalled();
    expect(markMigratedMock).not.toHaveBeenCalled();
  });

  it("'failed': shows the actionable failed notice, never caches migrated", async () => {
    driveRestoreInitMock.mockImplementation(async () => {
      calls.push("drive-restore-init");
      return "failed";
    });

    const el = await mountAndJoin({ migrationToDnaB64: "uhC0k_new" });

    expect(el._showRestoreFailedNotice).toHaveBeenCalled();
    expect(el._showRestoreWaitingNotice).not.toHaveBeenCalled();
    expect(markMigratedMock).not.toHaveBeenCalled();
  });

  it("shows a non-blocking finishing toast while the restore waits, hides it after", async () => {
    let release: (o: string) => void = () => {};
    driveRestoreInitMock.mockImplementation(async (opts: any) => {
      calls.push("drive-restore-init");
      opts?.onWaiting?.();
      return new Promise<string>(r => {
        release = r;
      });
    });

    const el = await mountAndJoin({ migrationToDnaB64: "uhC0k_new" });

    // onWaiting created the finishing toast while the drive is still pending.
    expect(el._showRestoreFinishingToast).toHaveBeenCalled();
    expect(el._finishingHide).not.toHaveBeenCalled();

    release("migrated");
    await flush(4);

    // ...and it is hidden once the drive settles, then the DNA is cached.
    expect(el._finishingHide).toHaveBeenCalled();
    expect(markMigratedMock).toHaveBeenCalledWith("uhC0k_new");
  });
});

describe("a migrated network keeps its contacts", () => {
  beforeEach(() => {
    localStorage.clear();
    resetTauriMocks();
    setTauriContext(true);
    (window as any)._unytRouterStarted = true;
    calls.length = 0;
    markMigratedMock.mockClear();
    driveRestoreInitMock.mockClear().mockImplementation(async () => {
      calls.push("drive-restore-init");
      return "migrated";
    });
    carryForwardMock.mockClear().mockImplementation(async () => {
      calls.push("carryForward");
      return "carried";
    });

    vi.spyOn(sessionManager, "handleNetworkCreated").mockImplementation(async () => {
      calls.push("session-connected");
    });
    vi.spyOn(networkManager, "refreshNetworks").mockImplementation(async () => {
      calls.push("refreshNetworks");
      return [] as any;
    });
    vi.spyOn(dnaService, "getDnaInfo").mockResolvedValue({
      version: "0.0.0",
      dnaHash: "x",
      fullDnaHash: null,
      appName: "Unyt",
    } as any);
  });

  afterEach(() => {
    document.body.innerHTML = "";
    setTauriContext(false);
    vi.restoreAllMocks();
  });

  async function mountAndJoin(detailExtra: Record<string, unknown>): Promise<any> {
    const el: any = document.createElement("app-root");
    el._triggerSessionRestore = vi.fn().mockResolvedValue(undefined);
    el._showRestoreWaitingNotice = vi.fn();
    el._showRestoreFailedNotice = vi.fn();
    el._finishingHide = vi.fn();
    el._showRestoreFinishingToast = vi.fn(() => ({ hide: el._finishingHide }));
    document.body.appendChild(el);
    await flush();
    el._handleNetworkCreated(joinedEvent(detailExtra));
    await flush(8);
    return el;
  }

  it("copies the predecessor's partition into the successor once the chain is migrated", async () => {
    await mountAndJoin({ migrationToDnaB64: "uhC0k_new", migrationFromDnaB64: "uhC0k_old" });

    expect(carryForwardMock).toHaveBeenCalledTimes(1);
    expect(carryForwardMock).toHaveBeenCalledWith("uhC0k_old", "uhC0k_new");
    expect(voucherCarryMock).toHaveBeenCalledWith("uhC0k_old", "uhC0k_new");
    // Alongside markMigrated: both are what "the restore's init reported migrated" means.
    expect(calls.indexOf("carryForward")).toBeGreaterThan(calls.indexOf("drive-restore-init"));
  });

  it("says so, and copies nothing, when a restore names no predecessor", async () => {
    // A restore only runs where a package was fetched, so a predecessor is always named on this
    // path. Reaching it without one means the join flow lost the router's answer: the migration
    // stands and this network starts empty, which is worth saying out loud.
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await mountAndJoin({ migrationToDnaB64: "uhC0k_new" });

    expect(markMigratedMock).toHaveBeenCalledWith("uhC0k_new");
    expect(carryForwardMock).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("no predecessor"), "uhC0k_new");
    errorSpy.mockRestore();
  });

  it("copies nothing while the restore has not confirmed the chain migrated", async () => {
    driveRestoreInitMock.mockImplementation(async () => {
      calls.push("drive-restore-init");
      return "timed-out";
    });

    await mountAndJoin({ migrationToDnaB64: "uhC0k_new", migrationFromDnaB64: "uhC0k_old" });

    expect(carryForwardMock).not.toHaveBeenCalled();
  });

  it("says so, and carries on, when the carry declines the predecessor", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    carryForwardMock.mockImplementation(async () => {
      calls.push("carryForward");
      return "predecessor-unknown";
    });

    const el = await mountAndJoin({
      migrationToDnaB64: "uhC0k_new",
      migrationFromDnaB64: "uhC0k_old",
    });

    expect(markMigratedMock).toHaveBeenCalledWith("uhC0k_new");
    expect(el._showRestoreFailedNotice).not.toHaveBeenCalled();
    // The refresh the shell needs must not sit behind a carry that declined.
    expect(calls.lastIndexOf("refreshNetworks")).toBeGreaterThan(calls.indexOf("carryForward"));
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("a carry that throws leaves the migration standing", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    carryForwardMock.mockImplementation(async () => {
      calls.push("carryForward");
      throw new Error("storage is unavailable");
    });

    const el = await mountAndJoin({
      migrationToDnaB64: "uhC0k_new",
      migrationFromDnaB64: "uhC0k_old",
    });

    expect(markMigratedMock).toHaveBeenCalledWith("uhC0k_new");
    expect(el._showRestoreFailedNotice).not.toHaveBeenCalled();
    expect(el._showRestoreWaitingNotice).not.toHaveBeenCalled();
    // The restore carries on past the swallow: a `try` that returned early would pass everything
    // above and still leave the shell showing pre-migration DNA info.
    expect(calls.lastIndexOf("refreshNetworks")).toBeGreaterThan(calls.indexOf("carryForward"));
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
