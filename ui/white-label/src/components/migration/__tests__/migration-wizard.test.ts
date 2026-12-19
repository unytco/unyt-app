import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { pressBack } from "../../../__test-utils__/back-press";

vi.mock("../../../utils/platform", async importOriginal => ({
  ...(await importOriginal<object>()),
  onBackPress: (await import("../../../__test-utils__/back-press")).onBackPress,
}));
import { getCopy } from "../../../copy/copy";
import { clickAndSettle } from "../../../__test-utils__/settle";
import { inFlight } from "../../../__test-utils__/dialog-driving";

/**
 * Component/integration tests for the migration banner + close-ceremony wizard
 * (happy-dom). Elements self-register via `@customElement` on import; Shoelace
 * sub-components are pulled in transitively. The migration services are mocked
 * so the wizard runs its state machine (intro → per-network
 * review/checking/closing → done, with resume, retry-only failures and W4
 * notary rows) without a real Holochain connection.
 */

const {
  switchToNetworkMock,
  previewActiveNetworkMock,
  closedNetworkPreviewMock,
  prepareCloseMock,
  collectApprovalsMock,
  closeChainMock,
  isClosedMock,
  saveSummaryMock,
  loadSummaryMock,
  openExternalMock,
  copyToClipboardMock,
  beginMock,
  recordClosedMock,
  isLockedMock,
  pendingFixture,
} = vi.hoisted(() => ({
  switchToNetworkMock: vi.fn(),
  previewActiveNetworkMock: vi.fn(),
  closedNetworkPreviewMock: vi.fn(),
  prepareCloseMock: vi.fn(),
  collectApprovalsMock: vi.fn(),
  closeChainMock: vi.fn(),
  isClosedMock: vi.fn(),
  saveSummaryMock: vi.fn(),
  loadSummaryMock: vi.fn(),
  openExternalMock: vi.fn(),
  copyToClipboardMock: vi.fn(),
  beginMock: vi.fn(),
  recordClosedMock: vi.fn(),
  isLockedMock: vi.fn(),
  pendingFixture: [
    {
      installedAppId: "app-a",
      displayName: "Alpha",
      currentDnaHashB64: "uhC0k_A",
      target: {
        to_dna_hash: "uhC0k_A2",
        to_version: "v0.2",
        release_url: "https://github.com/example/app/releases/tag/v0.100.0",
      },
    },
    {
      installedAppId: "app-b",
      displayName: "Beta",
      currentDnaHashB64: "uhC0k_B",
      target: {
        to_dna_hash: "uhC0k_B2",
        to_version: "v0.2",
        release_url: "https://github.com/example/app/releases/tag/v0.100.0",
      },
    },
  ],
}));

vi.mock("../../../services/migration-update-service", async () => {
  // Keep the real release-URL validator (the wizard imports it) while stubbing
  // the singleton's pending state.
  const actual = await vi.importActual<typeof import("../../../services/migration-update-service")>(
    "../../../services/migration-update-service"
  );
  return {
    ...actual,
    migrationUpdateService: {
      state: { get: () => ({ pending: pendingFixture, show: true, everyResponded: true }) },
      // The resume fallback re-runs detection; the wizard tests drive `pending` via
      // the state stub above, so this is a no-op that just lets `_init` await it.
      runCheck: vi.fn().mockResolvedValue("none"),
    },
  };
});

vi.mock("../../../services/migration-close-service", () => {
  // Must stay faithful to the real resolver, or the label assertions below prove nothing.
  const unitByIndex = (unitIndex: string, units: any[]) =>
    units.find(u => u.index === Number(unitIndex));
  return {
    switchToNetwork: switchToNetworkMock,
    previewActiveNetwork: previewActiveNetworkMock,
    closedNetworkPreview: closedNetworkPreviewMock,
    prepareClose: prepareCloseMock,
    collectApprovals: collectApprovalsMock,
    closeChain: closeChainMock,
    isClosed: isClosedMock,
    saveCloseSummaryText: saveSummaryMock,
    loadCloseSummaryText: loadSummaryMock,
    formatBalance: (amount: unknown, unitIndex: string, units: any[]) => {
      const unit = unitByIndex(unitIndex, units);
      return unit ? `${amount} ${unit.unit_symbol}` : `${amount}`;
    },
  };
});

vi.mock("../../../services/migration-mode-service", () => ({
  migrationModeService: {
    begin: beginMock,
    recordClosed: recordClosedMock,
    isLocked: isLockedMock,
    guardAction: () => false,
    state: { get: () => ({ locked: false, allClosed: false, closedAppIds: [] }) },
  },
}));

vi.mock("../../../utils/open-external", () => ({ openExternal: openExternalMock }));
vi.mock("../../../utils/clipboard", () => ({ copyToClipboard: copyToClipboardMock }));

import { iconExists } from "../../../__test-utils__/icon-assets";
import { copy } from "../../../copy/copy";
import { setLocale, type Locale } from "../../../copy/locale-store";
import "../update-banner";
import "../migration-wizard";

async function nextFrame(el: any): Promise<void> {
  await el.updateComplete;
}
function flush(times = 3): Promise<void> {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < times; i++) p = p.then(() => new Promise(r => setTimeout(r, 0)));
  return p;
}

/** Build a scripted collectApprovals async generator from an event list. */
function scriptCeremony(events: any[]) {
  collectApprovalsMock.mockImplementation(async function* () {
    for (const ev of events) {
      if (typeof ev === "function") await ev();
      else yield ev;
    }
  });
}

const PREP = { payload: { chain_top: "T" }, notaries: [], threshold: 2 };

/** Each locale's words for signing. No migration screen mentions signatures: notaries only
 * approve the closing summary before the close, and attest the close outside the app. */
const SIGNATURE_WORDS: Record<Locale, RegExp> = {
  "en-US": /\bsign(?:atures?|ed|ing|s)?\b/i,
  "ru-RU": /подпис/i,
  "it-IT": /\bfirm/i,
  "fr-FR": /\bsign(?:atures?|ée?s?|er)(?!\p{L})/iu,
  "de-DE": /signi|signatur|unterschr/i,
  "es-ES": /\bfirm/i,
  "tr-TR": /[iİ]mza/i,
  "nl-NL": /onderteken|handteken|signe|signatu/i,
};

const UNITS = [{ index: 0, unit_name: "HOT", unit_symbol: "Ⓤ" }];
const TWO_UNITS = [...UNITS, { index: 1, unit_name: "ZFuel", unit_symbol: "ZF" }];
const PREVIEW = {
  summary: { closing_balance: { "0": "5" }, summary_tx: {} },
  units: UNITS,
};

describe("migration-update-banner (component)", () => {
  beforeEach(() => {
    loadSummaryMock.mockReset().mockReturnValue(null);
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  async function mountBanner(props: Record<string, unknown>): Promise<any> {
    const el: any = document.createElement("migration-update-banner");
    Object.assign(el, props);
    document.body.appendChild(el);
    await nextFrame(el);
    return el;
  }

  it("update variant: renders app name + count and dispatches open-update-modal (not the wizard directly)", async () => {
    const el = await mountBanner({ count: 3, appName: "Unyt" });

    expect(el.shadowRoot.textContent).toContain("Unyt");
    expect(el.shadowRoot.textContent).toContain("3");

    // The banner opens the modal from cache; only the modal's "Start migration" launches the wizard.
    const openEvents: CustomEvent[] = [];
    const wizardEvents: CustomEvent[] = [];
    el.addEventListener("open-update-modal", (e: CustomEvent) => openEvents.push(e));
    el.addEventListener("open-wizard", (e: CustomEvent) => wizardEvents.push(e));
    const buttons = Array.from(el.shadowRoot.querySelectorAll("sl-button")) as HTMLElement[];
    buttons.find(b => /Migrate/i.test(b.textContent || ""))!.click();

    expect(openEvents).toHaveLength(1);
    expect(openEvents[0]!.composed).toBe(true);
    expect(wizardEvents).toHaveLength(0);
  });

  it("update variant: has NO dismiss affordance on either banner (migration is mandatory)", async () => {
    const el = await mountBanner({ count: 1, appName: "Unyt" });
    const buttons = Array.from(el.shadowRoot.querySelectorAll("sl-button")) as HTMLElement[];
    expect(buttons.some(b => /dismiss/i.test(b.textContent || ""))).toBe(false);
    // Shoelace draws `closable`'s close button inside sl-alert's own shadow root, past that scan.
    const alerts = Array.from(el.shadowRoot.querySelectorAll("sl-alert")) as HTMLElement[];
    expect(alerts.some(a => a.hasAttribute("closable"))).toBe(false);
  });

  it.each([1, 3])(
    "update variant (count %i): the warning is its own banner stacked below, not a line inside the update banner",
    async count => {
      const el = await mountBanner({ count, appName: "Unyt" });
      const alerts = Array.from(el.shadowRoot.querySelectorAll("sl-alert")) as HTMLElement[];
      expect(alerts.map(a => a.getAttribute("data-testid"))).toEqual([
        "unyt-update-banner",
        "unyt-update-banner-warning",
      ]);
      expect(alerts[1]!.parentNode).toBe(el.shadowRoot);
      expect(alerts[1]!.getAttribute("variant")).toBe("warning");
      expect(alerts[1]!.classList.contains("banner")).toBe(true);
      expect(alerts[1]!.classList.contains("compact")).toBe(true);
    }
  );

  it("update variant: the warning names the unrecoverable transaction, not lost units", async () => {
    const el = await mountBanner({ count: 1, appName: "Unyt" });
    const warning = el.shadowRoot.querySelector('[data-testid="unyt-update-banner-warning"]');
    expect(warning!.textContent).toContain(
      "A transaction with someone who has already migrated cannot be recovered"
    );
    expect(el.shadowRoot.textContent).not.toContain("may be lost");
  });

  it("update variant: the warning reads through the copy table, so it translates", async () => {
    setLocale("de-DE");
    try {
      const el = await mountBanner({ count: 1, appName: "Unyt" });
      const warning = el.shadowRoot.querySelector('[data-testid="unyt-update-banner-warning"]');
      expect(warning!.textContent).toContain(copy["update-banner-warning"]!["de-DE"]);
    } finally {
      setLocale("en-US");
    }
  });

  it("update variant: the transacting warning leads with a warning glyph the app ships", async () => {
    const el = await mountBanner({ count: 1, appName: "Unyt" });
    const warning = el.shadowRoot.querySelector('[data-testid="unyt-update-banner-warning"]');
    const icon = warning.querySelector('sl-icon[slot="icon"]');
    expect(icon?.getAttribute("name")).toBe("warning");
    expect(iconExists("material", icon?.getAttribute("name"))).toBe(true);
  });

  it("migrated variant: carries no warning banner (every chain has closed, so there is nothing left to transact against)", async () => {
    const el = await mountBanner({ variant: "migrated", appName: "Unyt" });
    expect(el.shadowRoot.querySelector('[data-testid="unyt-update-banner-warning"]')).toBe(null);
    expect(el.shadowRoot.querySelectorAll("sl-alert")).toHaveLength(1);
  });

  it("update variant: leads with the square app logomark (not the old bolt glyph) and is slimmed", async () => {
    const el = await mountBanner({ count: 1, appName: "Unyt" });
    const banner = el.shadowRoot.querySelector('[data-testid="unyt-update-banner"]');
    const icon = banner.querySelector('sl-icon[slot="icon"]');
    expect(icon?.getAttribute("name")).toBe("unyt-logo");
    expect(icon?.getAttribute("library")).toBe("unyt");
    expect(banner.classList.contains("compact")).toBe(true);
  });

  it("migrated variant matches the update variant's size + icon (same component, same bar before/after migration)", async () => {
    const el = await mountBanner({ variant: "migrated", appName: "Unyt" });
    expect(el.shadowRoot.querySelector("sl-alert")?.classList.contains("compact")).toBe(true);
    const icon = el.shadowRoot.querySelector('sl-icon[slot="icon"]');
    expect(icon?.getAttribute("name")).toBe("unyt-logo");
    expect(icon?.getAttribute("library")).toBe("unyt");
  });

  it("migrated variant (W6b): downloads only an allow-listed release URL", async () => {
    const el = await mountBanner({
      variant: "migrated",
      appName: "Unyt",
      releaseUrl: "https://github.com/example/app/releases/v0.2",
    });

    expect(el.shadowRoot.textContent).toContain("has migrated");
    const download = el.shadowRoot.querySelector(
      '[data-testid="unyt-migrated-download"]'
    ) as HTMLElement & { disabled: boolean };
    expect(download.disabled).toBe(false);
    download.click();
    expect(openExternalMock).toHaveBeenCalledWith("https://github.com/example/app/releases/v0.2");
  });

  it("migrated variant: the prose names no version, and the button names one only from a tag URL", async () => {
    const tagged = await mountBanner({
      variant: "migrated",
      appName: "Unyt",
      releaseUrl: "https://github.com/example/app/releases/tag/v0.100.0",
    });
    const text = tagged.shadowRoot.textContent.replace(/\s+/g, " ");
    expect(text).toContain("Unyt has migrated. Install the new version to continue.");
    expect(text).not.toContain("v2");
    expect(
      tagged.shadowRoot.querySelector('[data-testid="unyt-migrated-download"]')!.textContent!.trim()
    ).toBe("Download v0.100.0");
    document.body.innerHTML = "";

    // An artifact URL carries no tag, so the button names nothing.
    const untagged = await mountBanner({
      variant: "migrated",
      appName: "Unyt",
      releaseUrl: "https://unyt.dev/releases/artifacts/v0.2.0/unyt.happ",
    });
    expect(
      untagged.shadowRoot
        .querySelector('[data-testid="unyt-migrated-download"]')!
        .textContent!.trim()
    ).toBe("Download");
  });

  it("migrated variant: disables download for a missing or off-allowlist URL", async () => {
    const el = await mountBanner({
      variant: "migrated",
      appName: "Unyt",
      releaseUrl: "https://evil.example.com/x",
    });
    const download = el.shadowRoot.querySelector(
      '[data-testid="unyt-migrated-download"]'
    ) as HTMLElement & { disabled: boolean };
    expect(download.disabled).toBe(true);
    download.click();
    expect(openExternalMock).not.toHaveBeenCalled();
  });

  it("migrated variant: offers Copy summary only when a stored summary exists", async () => {
    const without = await mountBanner({ variant: "migrated", appName: "Unyt" });
    expect(without.shadowRoot.querySelector('[data-testid="unyt-migrated-copy-summary"]')).toBe(
      null
    );
    document.body.innerHTML = "";

    loadSummaryMock.mockReturnValue("Alpha\n  HOT: 5");
    const withSummary = await mountBanner({ variant: "migrated", appName: "Unyt" });
    const copyBtn = withSummary.shadowRoot.querySelector(
      '[data-testid="unyt-migrated-copy-summary"]'
    ) as HTMLElement;
    expect(copyBtn).not.toBe(null);
    copyBtn.click();
    await flush();
    expect(copyToClipboardMock).toHaveBeenCalledWith("Alpha\n  HOT: 5", "migration summary");
  });
});

describe("migration-wizard (close ceremony)", () => {
  beforeEach(() => {
    switchToNetworkMock.mockReset().mockResolvedValue(undefined);
    previewActiveNetworkMock.mockReset().mockResolvedValue(PREVIEW);
    // Mirrors the real helper, so a package with no closing state yields no summary.
    closedNetworkPreviewMock.mockReset().mockImplementation(async (pkg: any) => ({
      summary: pkg?.payload?.closing_state ?? null,
      units: UNITS,
    }));
    prepareCloseMock.mockReset().mockResolvedValue(PREP);
    collectApprovalsMock.mockReset();
    closeChainMock.mockReset().mockResolvedValue({});
    isClosedMock.mockReset().mockResolvedValue(null);
    saveSummaryMock.mockReset();
    beginMock.mockReset();
    recordClosedMock.mockReset();
    isLockedMock.mockReset().mockReturnValue(false);
    openExternalMock.mockReset();
    copyToClipboardMock.mockReset();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  async function mountWizard(): Promise<any> {
    const el: any = document.createElement("migration-wizard");
    document.body.appendChild(el);
    await nextFrame(el);
    el._closeMinSpinnerMs = 0; // no artificial close floor for the flow assertions
    return el;
  }

  function shadowText(el: any): string {
    return el.shadowRoot.textContent ?? "";
  }

  function query(el: any, testid: string): HTMLElement | null {
    return el.shadowRoot.querySelector(`[data-testid="${testid}"]`);
  }

  it("closes on Android back, but not while a network checks or closes", async () => {
    const prepared = inFlight<typeof PREP>();
    prepareCloseMock.mockReturnValueOnce(prepared.promise);
    scriptCeremony([
      { kind: "contacted", notary: "N1" },
      { kind: "approved", notary: "N1" },
      { kind: "contacted", notary: "N2" },
      { kind: "approved", notary: "N2" },
    ]);
    const el = await mountWizard();
    el._closeMinSpinnerMs = 120;
    const closed = vi.fn();
    el.addEventListener("close", closed);
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush();

    expect(el.runs[0].status).toBe("checking");
    expect(pressBack()).toBe(true);
    prepared.settle(PREP);
    await flush(6);
    expect(el.runs[0].status).toBe("closing");
    expect(pressBack()).toBe(true);
    expect(closed).not.toHaveBeenCalled();

    await new Promise(r => setTimeout(r, 200));
    await nextFrame(el);
    expect(pressBack()).toBe(true);
    expect(closed).toHaveBeenCalledOnce();
  });

  it("starts on the intro with every pending network listed and no rail yet", async () => {
    const el = await mountWizard();
    expect(el.phase).toBe("intro");
    expect(shadowText(el)).toContain("Alpha");
    expect(shadowText(el)).toContain("Beta");
    expect(shadowText(el)).toContain("read-only");
    expect(query(el, "unyt-migration-begin")).not.toBe(null);
    expect(beginMock).not.toHaveBeenCalled();
  });

  it("the intro spells out the read-only consequence without a dash", async () => {
    const el = await mountWizard();
    expect(shadowText(el).replace(/\s+/g, " ")).toContain(
      "During and after migration, the app is read-only and you cannot make new transactions."
    );
  });

  it("the review panel labels a balance row with the unit's NAME and its amount with the SYMBOL", async () => {
    scriptCeremony([]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);

    const row = el.shadowRoot.querySelector(".summary li")!;
    expect(row.querySelector(".unit")!.textContent!.trim()).toBe("HOT");
    expect(row.textContent).toContain("5 Ⓤ");
    // The raw key must never reach the screen.
    expect(row.textContent!.trim()).not.toMatch(/(^|\s)0(\s|$)/);
  });

  it("Close this value network wears the app's destructive treatment, not a go-ahead one", async () => {
    // Closing is permanent, so a success/green button would read as safe to proceed.
    scriptCeremony([]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);

    const close = query(el, "unyt-migration-close-network")!;
    expect(close.getAttribute("variant")).toBe("danger");
    expect(close.textContent!.trim()).toBe("Close this value network");
    // No class, so no `::part(base)` rule can repaint the variant back to a go-ahead colour.
    expect(close.classList.length).toBe(0);
  });

  it("the review panel lists every unit the value network defines, including the one at zero", async () => {
    // HOT carries a balance; Fuel is defined but sits at zero — both must appear, not just the
    // one the closing_balance map happened to record.
    previewActiveNetworkMock.mockResolvedValue({
      summary: { closing_balance: { "0": "5" }, summary_tx: {} },
      units: TWO_UNITS,
    });
    scriptCeremony([]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);

    const rows = Array.from(el.shadowRoot.querySelectorAll(".summary li")) as HTMLElement[];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.querySelector(".unit")!.textContent!.trim()).toBe("HOT");
    expect(rows[0]!.textContent).toContain("5 Ⓤ");
    expect(rows[1]!.querySelector(".unit")!.textContent!.trim()).toBe("ZFuel");
    expect(rows[1]!.textContent).toContain("0 ZF");
  });

  it("the review panel shows the closing balances and no Activity section, whatever the summary's activity", async () => {
    previewActiveNetworkMock.mockResolvedValue({
      summary: {
        closing_balance: { "0": "5", "1": "40" },
        summary_tx: {
          commitments: ["c1", "c2"],
          receipts: ["r1"],
          proposals: ["p1", "p2", "p3"],
          reclaims: ["x1"],
        },
      },
      units: TWO_UNITS,
    });
    scriptCeremony([]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);

    const summary = el.shadowRoot.querySelector(".summary")!;
    const headings = Array.from(summary.querySelectorAll("h4")) as HTMLElement[];
    expect(headings.map(h => h.textContent!.trim())).toEqual(["Closing balances"]);
    const rows = Array.from(summary.querySelectorAll("li")) as HTMLElement[];
    expect(rows.map(r => r.textContent!.replace(/\s+/g, " ").trim())).toEqual([
      "HOT5 Ⓤ",
      "ZFuel40 ZF",
    ]);
    const text = shadowText(el);
    for (const word of ["Activity", "Commitments", "Receipts", "Proposals", "Reclaims"]) {
      expect(text).not.toContain(word);
    }
    expect(query(el, "unyt-migration-close-network")).not.toBe(null);
  });

  it("a balance whose units have not loaded degrades to a bare amount, never a fake symbol", async () => {
    // The units are read without waiting for the store, so `[]` mid-load is legitimate.
    previewActiveNetworkMock.mockResolvedValue({ ...PREVIEW, units: [] });
    scriptCeremony([]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);

    const row = el.shadowRoot.querySelector(".summary li")!;
    expect(row.querySelector(".unit")!.textContent!.trim()).toBe("");
    expect(row.textContent!.trim()).toBe("5");
  });

  it("the copied summary keeps an unresolved unit identifiable, never dropping it", async () => {
    previewActiveNetworkMock.mockResolvedValue({ ...PREVIEW, units: [] });
    scriptCeremony([
      { kind: "contacted", notary: "N1" },
      { kind: "approved", notary: "N1" },
      { kind: "contacted", notary: "N2" },
      { kind: "approved", notary: "N2" },
    ]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);

    const summary = saveSummaryMock.mock.calls[0]![0];
    expect(summary).toContain("  unit 0: 5");
    expect(summary).not.toContain("  : 5");
  });

  it("the per-network subheading separates the position from the name with a colon", async () => {
    scriptCeremony([]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);

    expect(
      el.shadowRoot.querySelector(".subheading")!.textContent!.replace(/\s+/g, " ").trim()
    ).toBe("Value network 1 of 2: Alpha");
  });

  it("the review panel promises the new version without naming one", async () => {
    scriptCeremony([]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);

    const text = shadowText(el).replace(/\s+/g, " ");
    expect(text).toContain(
      "Closing is permanent on this version. Once enough notaries have confirmed the close, your balance opens again in the new version of Unyt."
    );
    expect(text).not.toContain("v2");
  });

  it("Begin migration locks the app and enters the first network's review", async () => {
    scriptCeremony([]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);

    expect(beginMock).toHaveBeenCalledTimes(1);
    expect(switchToNetworkMock).toHaveBeenCalledWith("app-a");
    expect(isClosedMock).toHaveBeenCalled();
    expect(previewActiveNetworkMock).toHaveBeenCalled();
    expect(el.phase).toBe("network");
    expect(query(el, "unyt-migration-close-network")).not.toBe(null);
  });

  it("the rail's status label is the same one status whether the row is current or still queued", async () => {
    // Becoming the highlighted "current" row is not a state change: Alpha (current, in review)
    // and Beta (queued, not yet entered) are both simply not-yet-closed, so they must read the
    // same single status rather than flipping between "needs closing" and "waiting to close".
    scriptCeremony([]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);

    const rows = Array.from(
      el.shadowRoot.querySelectorAll('[data-testid="unyt-migration-rail-row"]')
    ) as HTMLElement[];
    expect(rows).toHaveLength(2);
    const labelOf = (row: HTMLElement) => row.querySelector(".rail-label")!.textContent!.trim();
    expect(labelOf(rows[0]!)).toBe("needs closing"); // Alpha: current, status "review"
    expect(labelOf(rows[1]!)).toBe("needs closing"); // Beta: not current, status "queued"
    expect(labelOf(rows[0]!)).toBe(labelOf(rows[1]!));
  });

  it("renders NO skip control anywhere in the ceremony", async () => {
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);
    expect(shadowText(el)).not.toMatch(/skip/i);
  });

  it("a run with no detected target fails with a reconnect notice (never sends an empty target)", async () => {
    scriptCeremony([]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);
    // Simulate the offline-resume fallback: the active run carries no resolved target.
    // Replace the run's net by VALUE (don't mutate the shared pendingFixture object — its
    // `net` is the same reference, so an in-place mutation would pollute later tests).
    el.runs[0] = {
      ...el.runs[0],
      net: { ...el.runs[0].net, target: { to_dna_hash: "", to_version: "" } },
    };
    prepareCloseMock.mockClear();
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);
    expect(prepareCloseMock).not.toHaveBeenCalled(); // never prepareClose("") — that would wedge the close
    expect(el.runs[0].status).toBe("failed");
    expect(el.runs[0].error).toMatch(/reconnect|offline/i);
  });

  it("walks the full happy path: close Alpha → close Beta → done (gated on all closed)", async () => {
    scriptCeremony([
      { kind: "contacted", notary: "N1" },
      { kind: "approved", notary: "N1" },
      { kind: "contacted", notary: "N2" },
      { kind: "approved", notary: "N2" },
    ]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);

    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);

    // Alpha closed with the prepared payload once both notaries approved, then Beta entered.
    expect(prepareCloseMock).toHaveBeenCalledTimes(1);
    expect(closeChainMock).toHaveBeenCalledWith(PREP.payload);
    expect(recordClosedMock).toHaveBeenCalledWith("app-a");
    expect(switchToNetworkMock).toHaveBeenCalledWith("app-b");
    expect(el.current).toBe(1);

    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);

    expect(recordClosedMock).toHaveBeenCalledWith("app-b");
    expect(el.phase).toBe("done");
    expect(query(el, "unyt-migration-done")).not.toBe(null);
    expect(saveSummaryMock).toHaveBeenCalledTimes(1);
    expect(saveSummaryMock.mock.calls[0]![0]).toContain("  HOT: 5 Ⓤ");
    const download = query(el, "unyt-migration-download") as any;
    expect(download.disabled).toBe(false);

    const railText = shadowText(el).replace(/\s+/g, " ");
    expect(railText).toContain("closed, 5 Ⓤ ready to restore in the new version");
    expect(railText).not.toContain("v2");
    expect(download.textContent.trim()).toBe("Download v0.100.0");
  });

  it("a network closing with no balance still shows the base unit at zero, on the rail and in the summary", async () => {
    // Also the offline-resume shape, whose runs carry no preview at all.
    previewActiveNetworkMock.mockResolvedValue({
      summary: { closing_balance: {}, summary_tx: {} },
      units: UNITS,
    });
    scriptCeremony([
      { kind: "contacted", notary: "N1" },
      { kind: "approved", notary: "N1" },
      { kind: "contacted", notary: "N2" },
      { kind: "approved", notary: "N2" },
    ]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);

    expect(el.phase).toBe("done");
    const railText = shadowText(el).replace(/\s+/g, " ");
    expect(railText).toContain("closed, 0 Ⓤ ready to restore in the new version");
    expect(railText).not.toContain("v2");
    expect(saveSummaryMock.mock.calls[0]![0]).toContain("  HOT: 0 Ⓤ");
  });

  it("a balance that resolves no units at all falls back to the generic restore line", async () => {
    // The genuinely degraded case: no defined units AND nothing in the balance map — there is
    // nothing to name, so the base-unit line is skipped rather than inventing a bare "0".
    previewActiveNetworkMock.mockResolvedValue({
      summary: { closing_balance: {}, summary_tx: {} },
      units: [],
    });
    scriptCeremony([
      { kind: "contacted", notary: "N1" },
      { kind: "approved", notary: "N1" },
      { kind: "contacted", notary: "N2" },
      { kind: "approved", notary: "N2" },
    ]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);

    expect(el.phase).toBe("done");
    const railText = shadowText(el).replace(/\s+/g, " ");
    expect(railText).toContain("closed, ready to restore in the new version");
    expect(saveSummaryMock.mock.calls[0]![0]).toContain("  (balance recorded on chain)");
  });

  it("the done rail collapses two carried units to the base amount plus a SINGULAR other-balance count", async () => {
    // W6 is permanent: once Done is pressed there is no way back to it. A single line can't
    // carry every balance, so it always shows the base unit plus a fixed-width count of the rest.
    previewActiveNetworkMock.mockResolvedValue({
      summary: { closing_balance: { "0": "5", "1": "40" }, summary_tx: {} },
      units: TWO_UNITS,
    });
    scriptCeremony([
      { kind: "contacted", notary: "N1" },
      { kind: "approved", notary: "N1" },
      { kind: "contacted", notary: "N2" },
      { kind: "approved", notary: "N2" },
    ]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);

    expect(el.phase).toBe("done");
    const railText = shadowText(el).replace(/\s+/g, " ");
    expect(railText).toContain(
      "closed, 5 Ⓤ and 1 other unit balance ready to restore in the new version"
    );
    // The full amount still survives in the copyable summary, never just the base unit.
    const summary = saveSummaryMock.mock.calls[0]![0];
    expect(summary).toContain("  HOT: 5 Ⓤ");
    expect(summary).toContain("  ZFuel: 40 ZF");
  });

  it("the done rail's base-unit zero-fallback and the other-balance collapse combine correctly", async () => {
    // The base unit (index 0) is entirely absent from closing_balance — only the other unit
    // carried anything — so the base amount must fall back to zero AND still collapse the rest.
    const el = await mountWizard();
    el.phase = "done";
    el.runs = [
      {
        net: pendingFixture[0],
        status: "closed",
        rows: [],
        approved: 0,
        threshold: 0,
        preview: {
          summary: { closing_balance: { "1": "40" }, summary_tx: {} },
          units: TWO_UNITS,
        },
      },
    ];
    await nextFrame(el);

    expect(shadowText(el).replace(/\s+/g, " ")).toContain(
      "closed, 0 Ⓤ and 1 other unit balance ready to restore in the new version"
    );
  });

  it("never invents a base-unit amount when nothing ever confirmed one exists", async () => {
    // Fully degraded: units never loaded AND the balance map itself never named unit "0" —
    // there is no confirmed base unit to collapse around, so every real entry is named
    // directly instead of inventing a phantom "0" and hiding the real amount behind a count.
    const el = await mountWizard();
    el.phase = "done";
    el.runs = [
      {
        net: pendingFixture[0],
        status: "closed",
        rows: [],
        approved: 0,
        threshold: 0,
        preview: {
          summary: { closing_balance: { "1": "40" }, summary_tx: {} },
          units: [],
        },
      },
    ];
    await nextFrame(el);

    const railText = shadowText(el).replace(/\s+/g, " ");
    expect(railText).toContain("closed, 40 ready to restore in the new version");
    expect(railText).not.toContain("0 and 1 other unit balance");
  });

  it("joins multiple entries with 'and' in the no-confirmed-base fallback, through the localized copy key", async () => {
    const el = await mountWizard();
    el.phase = "done";
    el.runs = [
      {
        net: pendingFixture[0],
        status: "closed",
        rows: [],
        approved: 0,
        threshold: 0,
        preview: {
          summary: { closing_balance: { "1": "40", "2": "7" }, summary_tx: {} },
          units: [],
        },
      },
    ];
    await nextFrame(el);

    expect(shadowText(el).replace(/\s+/g, " ")).toContain(
      "closed, 40 and 7 ready to restore in the new version"
    );
  });

  it("the done rail collapses three carried units to the base amount plus a PLURAL other-balance count", async () => {
    const el = await mountWizard();
    el.phase = "done";
    el.runs = [
      {
        net: pendingFixture[0],
        status: "closed",
        rows: [],
        approved: 0,
        threshold: 0,
        preview: {
          summary: { closing_balance: { "0": "5", "1": "40", "2": "2" }, summary_tx: {} },
          units: [...TWO_UNITS, { index: 2, unit_name: "Sterling", unit_symbol: "GBP" }],
        },
      },
    ];
    await nextFrame(el);

    // A fixed-width line regardless of how many balances there are behind it — 40 ZF and 2 GBP
    // both collapse into the same "2 other unit balances" count.
    expect(shadowText(el).replace(/\s+/g, " ")).toContain(
      "closed, 5 Ⓤ and 2 other unit balances ready to restore in the new version"
    );
  });

  it("a network with only its base unit shows no other-balance count at all", async () => {
    const el = await mountWizard();
    el.phase = "done";
    el.runs = [
      {
        net: pendingFixture[0],
        status: "closed",
        rows: [],
        approved: 0,
        threshold: 0,
        preview: { summary: { closing_balance: { "0": "5" }, summary_tx: {} }, units: UNITS },
      },
    ];
    await nextFrame(el);

    expect(shadowText(el).replace(/\s+/g, " ")).toContain(
      "closed, 5 Ⓤ ready to restore in the new version"
    );
    expect(shadowText(el)).not.toContain("other unit balance");
  });

  it("the done heading reads as a standalone sentence for one value network, not 'All 1 ... migrated'", async () => {
    const el = await mountWizard();
    el.phase = "done";
    el.runs = [
      {
        net: pendingFixture[0],
        status: "closed",
        rows: [],
        approved: 0,
        threshold: 0,
        preview: { summary: { closing_balance: { "0": "5" }, summary_tx: {} }, units: UNITS },
      },
    ];
    await nextFrame(el);

    const heading = el.shadowRoot
      .querySelector(".subheading")!
      .textContent!.replace(/\s+/g, " ")
      .trim();
    expect(heading).toBe("Your value network has migrated");
  });

  it("the done heading counts every value network migrated when there is more than one", async () => {
    const el = await mountWizard();
    el.phase = "done";
    el.runs = [
      {
        net: pendingFixture[0],
        status: "closed",
        rows: [],
        approved: 0,
        threshold: 0,
        preview: { summary: { closing_balance: { "0": "5" }, summary_tx: {} }, units: UNITS },
      },
      {
        net: pendingFixture[1],
        status: "closed",
        rows: [],
        approved: 0,
        threshold: 0,
        preview: { summary: { closing_balance: { "0": "3" }, summary_tx: {} }, units: UNITS },
      },
    ];
    await nextFrame(el);

    const heading = el.shadowRoot
      .querySelector(".subheading")!
      .textContent!.replace(/\s+/g, " ")
      .trim();
    expect(heading).toBe("All 2 value networks migrated");
  });

  it("several carried units with no loaded units collapse the same way, identifiable only in the summary", async () => {
    // The rendered rail resolves nothing when the units have not loaded: a confident wrong
    // symbol over an irreversible close is worse than a bare amount. The summary is the
    // artefact that outlives the close, so it is where the unit keys survive.
    previewActiveNetworkMock.mockResolvedValue({
      summary: { closing_balance: { "0": "5", "1": "40" }, summary_tx: {} },
      units: [],
    });
    scriptCeremony([
      { kind: "contacted", notary: "N1" },
      { kind: "approved", notary: "N1" },
      { kind: "contacted", notary: "N2" },
      { kind: "approved", notary: "N2" },
    ]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);

    expect(el.phase).toBe("done");
    const railText = shadowText(el).replace(/\s+/g, " ");
    expect(railText).toContain(
      "closed, 5 and 1 other unit balance ready to restore in the new version"
    );
    // No raw key is dressed up as a unit on screen.
    expect(railText).not.toContain("unit 0");
    const summary = saveSummaryMock.mock.calls[0]![0];
    expect(summary).toContain("  unit 0: 5");
    expect(summary).toContain("  unit 1: 40");
  });

  it("the done screen's download names no version when the target's release URL carries no tag", async () => {
    scriptCeremony([
      { kind: "contacted", notary: "N1" },
      { kind: "approved", notary: "N1" },
      { kind: "contacted", notary: "N2" },
      { kind: "approved", notary: "N2" },
    ]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);
    // Allow-listed, so the button stays actionable, but with no /releases/tag/vX.Y.Z to read.
    el.runs = el.runs.map((r: any) => ({
      ...r,
      net: {
        ...r.net,
        target: { ...r.net.target, release_url: "https://unyt.dev/releases/artifacts/unyt.happ" },
      },
    }));

    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);

    expect(el.phase).toBe("done");
    const download = query(el, "unyt-migration-download") as any;
    expect(download.disabled).toBe(false); // still allow-listed, so still actionable
    expect(download.textContent.trim()).toBe("Download");
  });

  it("holds the 'closing' spinner for the min floor even when closeChain is instant", async () => {
    scriptCeremony([
      { kind: "contacted", notary: "N1" },
      { kind: "approved", notary: "N1" },
      { kind: "contacted", notary: "N2" },
      { kind: "approved", notary: "N2" },
    ]);
    const el = await mountWizard();
    el._closeMinSpinnerMs = 120; // small but real, to prove the floor is honoured (mountWizard zeros it)
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);

    query(el, "unyt-migration-close-network")!.click();
    // closeChain resolves ~instantly, but a few macrotask ticks stay well within the floor,
    // so the chain must still read as "closing" and NOT yet be recorded closed.
    await flush(6);
    await nextFrame(el);
    expect(el.runs[0].status).toBe("closing");
    expect(recordClosedMock).not.toHaveBeenCalled();

    // Past the floor, the close settles and records.
    await new Promise(r => setTimeout(r, 200));
    await nextFrame(el);
    expect(recordClosedMock).toHaveBeenCalledWith("app-a");
  });

  it("W4: rows tick: contacted shows a waiting row, approved flips it, substitutes append", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>(r => (release = r));
    scriptCeremony([
      { kind: "contacted", notary: "NotaryAAAA11111" },
      { kind: "contacted", notary: "NotaryBBBB22222" },
      () => gate, // hold the ceremony open so the waiting rows are observable
      { kind: "replaced", notary: "NotaryBBBB22222", substitute: "NotaryCCCC33333" },
      { kind: "approved", notary: "NotaryAAAA11111" },
      { kind: "approved", notary: "NotaryCCCC33333" },
    ]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush();
    await nextFrame(el);

    // Mid-ceremony: two waiting rows with elapsed time, 0 of 2 progress.
    let rows = el.shadowRoot.querySelectorAll('[data-testid="unyt-migration-notary-row"]');
    expect(rows.length).toBe(2);
    expect(query(el, "unyt-migration-check-progress")!.textContent).toContain("0 of 2");
    expect(shadowText(el)).toMatch(/waiting…/);

    release();
    await flush(6);
    await nextFrame(el);

    expect(closeChainMock).toHaveBeenCalled();
    expect(recordClosedMock).toHaveBeenCalledWith("app-a");
    // Replaced row keeps its place (struck through) and the substitute appended.
    expect(switchToNetworkMock).toHaveBeenCalledWith("app-b");
  });

  it("shows notaries approving the summary before the chain closes", async () => {
    let approve: () => void = () => {};
    const approvalGate = new Promise<void>(r => (approve = r));
    let close: () => void = () => {};
    const closeGate = new Promise<void>(r => (close = r));
    closeChainMock.mockImplementation(() => closeGate.then(() => ({})));
    scriptCeremony([
      { kind: "contacted", notary: "NotaryAAAA11111" },
      { kind: "contacted", notary: "NotaryBBBB22222" },
      () => approvalGate,
      { kind: "approved", notary: "NotaryAAAA11111" },
      { kind: "approved", notary: "NotaryBBBB22222" },
    ]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);

    const railLabel = () =>
      el.shadowRoot.querySelector(".rail li.current .rail-label")!.textContent!.trim();
    const steps: string[] = [railLabel()];
    const screens: string[] = [shadowText(el)];

    query(el, "unyt-migration-close-network")!.click();
    await flush();
    await nextFrame(el);
    steps.push(railLabel());
    screens.push(shadowText(el));
    expect(query(el, "unyt-migration-checking")!.textContent).toContain(
      getCopy("migration-notaries-checking")
    );
    expect(closeChainMock).not.toHaveBeenCalled();

    approve();
    await flush(6);
    await nextFrame(el);
    steps.push(railLabel());
    screens.push(shadowText(el));
    const states = Array.from(el.shadowRoot.querySelectorAll(".notary-state")).map(s =>
      (s as HTMLElement).textContent!.trim()
    );
    expect(states).toEqual([
      getCopy("migration-notary-approved"),
      getCopy("migration-notary-approved"),
    ]);
    expect(query(el, "unyt-migration-closing")!.textContent).toContain(
      getCopy("migration-closing-chain")
    );
    expect(closeChainMock).toHaveBeenCalledWith(PREP.payload);

    close();
    await flush(6);
    await nextFrame(el);
    steps.push(
      el.shadowRoot
        .querySelectorAll('[data-testid="unyt-migration-rail-row"]')[0]!
        .querySelector(".rail-label")!
        .textContent!.trim()
    );

    expect(steps).toEqual([
      getCopy("migration-status-needs-closing"),
      getCopy("migration-status-checking"),
      getCopy("migration-status-closing"),
      getCopy("migration-status-closed"),
    ]);
    expect(steps).toEqual(["needs closing", "checking", "closing", "closed"]);
    for (const screen of screens) expect(screen).not.toMatch(SIGNATURE_WORDS["en-US"]);
  });

  it("no migration string speaks of signatures, in any locale", () => {
    const offenders: string[] = [];
    for (const [key, translations] of Object.entries(copy)) {
      if (!key.startsWith("migration-")) continue;
      for (const [locale, value] of Object.entries(translations)) {
        if (SIGNATURE_WORDS[locale as Locale].test(value))
          offenders.push(`${key} → ${locale}: ${value}`);
      }
    }

    expect(offenders).toEqual([]);
    for (const retired of [
      "migration-status-signing",
      "migration-collecting-signatures",
      "migration-notary-signed",
      "migration-sign-of",
      "migration-sign-required",
    ]) {
      expect(copy[retired]).toBeUndefined();
    }
  });

  it("a failed ceremony is retry-only: rail shows the reason and Retry, never a skip", async () => {
    scriptCeremony([
      { kind: "contacted", notary: "N1" },
      { kind: "failed", reason: "exhausted" },
    ]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);

    expect(el.runs[0].status).toBe("failed");
    expect(shadowText(el)).toContain("Could not get enough notaries to approve this close.");
    expect(query(el, "unyt-migration-retry")).not.toBe(null);
    expect(shadowText(el)).not.toMatch(/skip/i);
    expect(closeChainMock).not.toHaveBeenCalled();

    // Retry re-enters the network: chain probed again, review reloaded.
    isClosedMock.mockResolvedValue(null);
    query(el, "unyt-migration-retry")!.click();
    await flush();
    await nextFrame(el);
    expect(el.runs[0].status).toBe("review");
    expect(query(el, "unyt-migration-close-network")).not.toBe(null);
  });

  it("the failed rail row reads 'Failed: <reason>' (capitalised), and plain 'Failed' with no reason", async () => {
    scriptCeremony([
      { kind: "contacted", notary: "N1" },
      { kind: "failed", reason: "exhausted" },
    ]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);

    const rowText = () =>
      el.shadowRoot
        .querySelectorAll('[data-testid="unyt-migration-rail-row"]')[0]!
        .textContent!.replace(/\s+/g, " ");
    expect(rowText()).toContain("Failed: Could not get enough notaries to approve this close.");
    expect(rowText()).not.toContain("—");
    expect(rowText()).not.toContain("failed:"); // sentence case elsewhere, but this leads capitalised

    // A failure with no reason must not leave a dangling separator.
    el.runs[0].error = undefined;
    el.requestUpdate();
    await nextFrame(el);
    expect(rowText()).toContain("Failed");
    expect(rowText()).not.toContain("Failed:");
  });

  it("a warranted verdict blocks the network with the value-network-admin message", async () => {
    scriptCeremony([
      { kind: "contacted", notary: "N1" },
      { kind: "failed", reason: "warranted" },
    ]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);

    expect(el.runs[0].status).toBe("failed");
    expect(shadowText(el)).toContain("Contact your value network admin");
    expect(closeChainMock).not.toHaveBeenCalled();
  });

  it("adds the one-closed-one-failed guidance once that exact mix exists, not for a lone failure", async () => {
    // A lone failure (Alpha still queued, only Beta touched) needs no extra guidance — the rail
    // row + Retry already says enough. The guidance is specific to the mix a user could
    // otherwise misread as "done": one value network closed, one still open and failed.
    scriptCeremony([
      { kind: "contacted", notary: "N1" },
      { kind: "failed", reason: "exhausted" },
    ]);
    const el = await mountWizard();
    query(el, "unyt-migration-begin")!.click();
    await flush();
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);
    expect(el.runs[0].status).toBe("failed");
    expect(shadowText(el)).not.toContain("has to close before you install the new version");

    // Retry Alpha, this time it closes; Beta is then entered and fails too.
    isClosedMock.mockResolvedValue(null);
    scriptCeremony([
      { kind: "contacted", notary: "N1" },
      { kind: "approved", notary: "N1" },
      { kind: "contacted", notary: "N2" },
      { kind: "approved", notary: "N2" },
    ]);
    query(el, "unyt-migration-retry")!.click();
    await flush();
    await nextFrame(el);
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);
    expect(el.runs[0].status).toBe("closed");
    expect(el.current).toBe(1);

    scriptCeremony([
      { kind: "contacted", notary: "N1" },
      { kind: "failed", reason: "exhausted" },
    ]);
    query(el, "unyt-migration-close-network")!.click();
    await flush(6);
    await nextFrame(el);

    expect(el.runs[1].status).toBe("failed");
    expect(shadowText(el)).toContain(
      "Every value network has to close before you install the new version."
    );
    expect(shadowText(el)).toContain("A closed value network cannot be reopened here");
  });

  it("resume (W5): in migration mode it skips the intro and ticks already-closed chains", async () => {
    isLockedMock.mockReturnValue(true);
    // Alpha's chain is already closed on-chain; Beta's is not.
    isClosedMock.mockResolvedValueOnce({ payload: {}, close_action: {} }).mockResolvedValue(null);

    const el = await mountWizard();
    await flush();
    await nextFrame(el);

    expect(el.phase).toBe("network");
    expect(beginMock).not.toHaveBeenCalled(); // already begun — no re-lock needed
    expect(recordClosedMock).toHaveBeenCalledWith("app-a");
    expect(prepareCloseMock).not.toHaveBeenCalled(); // closed chain never re-runs the ceremony
    expect(el.current).toBe(1); // landed on Beta's review
    expect(el.runs[0].status).toBe("closed");
    expect(query(el, "unyt-migration-close-network")).not.toBe(null);
  });

  it("a network resumed as already-closed carries the COMMITTED package's balance to the done screen", async () => {
    // The amount differs from PREVIEW's on purpose: falling back to
    // previewActiveNetwork would print 5, not 7.
    isLockedMock.mockReturnValue(true);
    isClosedMock.mockResolvedValue({
      payload: { closing_state: { closing_balance: { "0": "7" }, summary_tx: {} } },
      close_action: {},
    });

    const el = await mountWizard();
    await flush(6);
    await nextFrame(el);

    expect(el.phase).toBe("done");
    expect(previewActiveNetworkMock).not.toHaveBeenCalled();
    expect(closedNetworkPreviewMock).toHaveBeenCalledWith(
      expect.objectContaining({ close_action: {} })
    );
    expect(shadowText(el).replace(/\s+/g, " ")).toContain(
      "closed, 7 Ⓤ ready to restore in the new version"
    );
    expect(saveSummaryMock.mock.calls[0]![0]).toContain("  HOT: 7 Ⓤ");
  });

  it("records the close from the chain's proof, not after the display lookup returns", async () => {
    isLockedMock.mockReturnValue(true);
    isClosedMock.mockResolvedValue({
      payload: { closing_state: { closing_balance: { "0": "7" }, summary_tx: {} } },
      close_action: {},
    });
    let releasePreview!: () => void;
    closedNetworkPreviewMock.mockImplementation(
      () =>
        new Promise(resolve => {
          releasePreview = () => resolve({ summary: null, units: UNITS });
        })
    );

    const el = await mountWizard();
    await flush(6);

    expect(recordClosedMock).toHaveBeenCalledWith("app-a");
    releasePreview();
    await flush(6);
    await nextFrame(el);
  });

  it("falls back to the enabled-network list when resuming without detection data", async () => {
    isLockedMock.mockReturnValue(true);
    const { networkManager } = await import("../../../services/client/network-manager");
    networkManager.networks.set([
      { installedAppId: "app-x", displayName: "Xray", enabled: true } as any,
      { installedAppId: "app-y", displayName: "Yankee", enabled: false } as any,
    ]);
    const { migrationUpdateService } = await import("../../../services/migration-update-service");
    const realGet = migrationUpdateService.state.get;
    (migrationUpdateService.state as any).get = () => ({ pending: [], show: false });

    try {
      const el = await mountWizard();
      await flush();
      expect(el.runs).toHaveLength(1); // only the enabled network
      expect(el.runs[0].net.installedAppId).toBe("app-x");
      expect(switchToNetworkMock).toHaveBeenCalledWith("app-x");
    } finally {
      (migrationUpdateService.state as any).get = realGet;
      networkManager.networks.set([]);
    }
  });

  it("offline resume: entry is never blocked on detection — a black-holed check still enters review", async () => {
    isLockedMock.mockReturnValue(true);
    const { networkManager } = await import("../../../services/client/network-manager");
    networkManager.networks.set([
      { installedAppId: "app-x", displayName: "Xray", enabled: true } as any,
    ]);
    const { migrationUpdateService } = await import("../../../services/migration-update-service");
    const realGet = migrationUpdateService.state.get;
    (migrationUpdateService.state as any).get = () => ({ pending: [], show: false });
    // fetch has no bounded timeout, so offline the pass can hang forever.
    (migrationUpdateService.runCheck as any).mockImplementation(() => new Promise(() => {}));

    try {
      const el = await mountWizard();
      await flush();
      expect(el.phase).toBe("network"); // entered without awaiting the hung check
      expect(el.runs).toHaveLength(1);
      expect(switchToNetworkMock).toHaveBeenCalledWith("app-x");
    } finally {
      (migrationUpdateService.state as any).get = realGet;
      (migrationUpdateService.runCheck as any).mockReset().mockResolvedValue("none");
      networkManager.networks.set([]);
    }
  });

  it("background detection patches the fallback run's bound target when it lands", async () => {
    isLockedMock.mockReturnValue(true);
    const { networkManager } = await import("../../../services/client/network-manager");
    networkManager.networks.set([
      { installedAppId: "app-x", displayName: "Xray", enabled: true } as any,
    ]);
    const { migrationUpdateService } = await import("../../../services/migration-update-service");
    const realGet = migrationUpdateService.state.get;
    let pending: any[] = [];
    (migrationUpdateService.state as any).get = () => ({ pending, show: false });
    let releaseCheck: () => void = () => {};
    (migrationUpdateService.runCheck as any).mockImplementation(
      () =>
        new Promise<string>(resolve => {
          releaseCheck = () => {
            // The pass resolved app-x's target (device back online).
            pending = [
              {
                installedAppId: "app-x",
                displayName: "Xray",
                currentDnaHashB64: "uhC0k_X",
                target: { to_dna_hash: "uhC0k_X2", to_version: "v0.2" },
              },
            ];
            resolve("found");
          };
        })
    );

    try {
      const el = await mountWizard();
      await flush();
      expect(el.runs[0].net.target.to_dna_hash).toBe(""); // fallback run: unresolved
      releaseCheck();
      await flush();
      expect(el.runs[0].net.target.to_dna_hash).toBe("uhC0k_X2"); // patched in place
    } finally {
      (migrationUpdateService.state as any).get = realGet;
      (migrationUpdateService.runCheck as any).mockReset().mockResolvedValue("none");
      networkManager.networks.set([]);
    }
  });

  it("prunes a fallback run whose network has no pending migration once detection answers", async () => {
    // The all-or-nothing gate held at Begin, but by resume one network's
    // migration completed elsewhere (or the router stopped reporting it):
    // detection answers WITHOUT it. Keeping its fallback run would wedge the
    // ceremony on a close that can never bind a target.
    isLockedMock.mockReturnValue(true);
    const { networkManager } = await import("../../../services/client/network-manager");
    networkManager.networks.set([
      { installedAppId: "app-x", displayName: "Xray", enabled: true } as any,
      { installedAppId: "app-y", displayName: "Yankee", enabled: true } as any,
    ]);
    const { migrationUpdateService } = await import("../../../services/migration-update-service");
    const realGet = migrationUpdateService.state.get;
    let pending: any[] = [];
    // Authoritative census (every probe answered) — the prune trusts it.
    (migrationUpdateService.state as any).get = () => ({
      pending,
      show: false,
      everyResponded: true,
    });
    (migrationUpdateService.runCheck as any).mockReset().mockImplementation(async () => {
      pending = [
        {
          installedAppId: "app-x",
          displayName: "Xray",
          currentDnaHashB64: "uhC0k_X",
          target: { to_dna_hash: "uhC0k_X2", to_version: "v0.2" },
        },
      ];
      return "found";
    });

    try {
      const el = await mountWizard();
      await flush(6);
      expect(el.runs).toHaveLength(1); // app-y pruned — detection answered without it
      expect(el.runs[0].net.installedAppId).toBe("app-x");
      expect(el.runs[0].net.target.to_dna_hash).toBe("uhC0k_X2");
    } finally {
      (migrationUpdateService.state as any).get = realGet;
      (migrationUpdateService.runCheck as any).mockReset().mockResolvedValue("none");
      networkManager.networks.set([]);
    }
  });

  it("does not mutate the successor when a background prune removes the currently-entering run", async () => {
    // The race the prune introduced: _init enters the first fallback run (app-x)
    // and awaits switchToNetwork; detection then answers with ONLY the later
    // network (app-y), so app-x — the run currently being entered — is pruned
    // and the array reindexes. When app-x's _enterNetwork(0) resumes it must
    // NOT patch index 0 (now app-y); the generation guard bails.
    isLockedMock.mockReturnValue(true);
    const { networkManager } = await import("../../../services/client/network-manager");
    networkManager.networks.set([
      { installedAppId: "app-x", displayName: "Xray", enabled: true } as any,
      { installedAppId: "app-y", displayName: "Yankee", enabled: true } as any,
    ]);
    const { migrationUpdateService } = await import("../../../services/migration-update-service");
    const realGet = migrationUpdateService.state.get;
    let pending: any[] = [];
    (migrationUpdateService.state as any).get = () => ({
      pending,
      show: false,
      everyResponded: true,
    });
    (migrationUpdateService.runCheck as any).mockReset().mockImplementation(async () => {
      pending = [
        {
          installedAppId: "app-y",
          displayName: "Yankee",
          currentDnaHashB64: "uhC0k_Y",
          target: { to_dna_hash: "uhC0k_Y2", to_version: "v0.2" },
        },
      ];
      return "found";
    });
    // Hold app-x's switch so its _enterNetwork(0) is mid-await during the prune;
    // app-y (entered by the prune's _advance) resolves immediately.
    let releaseX: () => void = () => {};
    switchToNetworkMock
      .mockReset()
      .mockImplementation((appId: string) =>
        appId === "app-x" ? new Promise<void>(r => (releaseX = r)) : Promise.resolve(undefined)
      );
    // app-y's entry sees not-closed (first). If the stale app-x resume were to
    // reach isClosed it would see CLOSED and wrongly record the successor — the
    // guard must prevent that call.
    isClosedMock
      .mockReset()
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ payload: {}, close_action: {} });

    try {
      const el = await mountWizard();
      await flush(6);
      // app-x pruned; app-y is the sole run and has been entered.
      expect(el.runs).toHaveLength(1);
      expect(el.runs[0].net.installedAppId).toBe("app-y");
      expect(el.current).toBe(0);

      releaseX(); // app-x's held switch resolves — its resume must bail
      await flush(6);
      expect(el.runs[0].net.installedAppId).toBe("app-y");
      expect(el.runs[0].status).toBe("review"); // not closed/failed by the stale call
      expect(recordClosedMock).not.toHaveBeenCalled(); // the stale resume recorded nothing
    } finally {
      (migrationUpdateService.state as any).get = realGet;
      (migrationUpdateService.runCheck as any).mockReset().mockResolvedValue("none");
      switchToNetworkMock.mockReset().mockResolvedValue(undefined);
      networkManager.networks.set([]);
    }
  });

  it("a stale predecessor resume does not clear loading while the successor is still entering", async () => {
    // Same prune race, but the successor (app-y) is held mid-switch when the
    // pruned predecessor (app-x) resumes. `loading` gates "Close this network"
    // (rendered on review && !loading) — the stale predecessor's `finally`
    // must NOT clear it, or the close would be exposed before app-y's switch
    // lands. Ownership stays with app-y until IT finishes.
    isLockedMock.mockReturnValue(true);
    const { networkManager } = await import("../../../services/client/network-manager");
    networkManager.networks.set([
      { installedAppId: "app-x", displayName: "Xray", enabled: true } as any,
      { installedAppId: "app-y", displayName: "Yankee", enabled: true } as any,
    ]);
    const { migrationUpdateService } = await import("../../../services/migration-update-service");
    const realGet = migrationUpdateService.state.get;
    let pending: any[] = [];
    (migrationUpdateService.state as any).get = () => ({
      pending,
      show: false,
      everyResponded: true,
    });
    (migrationUpdateService.runCheck as any).mockReset().mockImplementation(async () => {
      pending = [
        {
          installedAppId: "app-y",
          displayName: "Yankee",
          currentDnaHashB64: "uhC0k_Y",
          target: { to_dna_hash: "uhC0k_Y2", to_version: "v0.2" },
        },
      ];
      return "found";
    });
    // Hold BOTH switches so the pruned predecessor AND the successor are each
    // mid-await when we resume them one at a time.
    let releaseX: () => void = () => {};
    let releaseY: () => void = () => {};
    switchToNetworkMock.mockReset().mockImplementation((appId: string) => {
      if (appId === "app-x") return new Promise<void>(r => (releaseX = r));
      if (appId === "app-y") return new Promise<void>(r => (releaseY = r));
      return Promise.resolve(undefined);
    });

    try {
      const el = await mountWizard();
      await flush(6);
      // app-x pruned; app-y is entering but held on its switch → loading true.
      expect(el.runs).toHaveLength(1);
      expect(el.runs[0].net.installedAppId).toBe("app-y");
      expect(el.loading).toBe(true);

      releaseX(); // stale predecessor resumes — must not clear loading
      await flush(6);
      expect(el.loading).toBe(true); // app-y still owns it; close stays hidden

      releaseY(); // the owner finishes — now loading clears
      await flush(6);
      expect(el.loading).toBe(false);
      expect(el.runs[0].status).toBe("review");
    } finally {
      (migrationUpdateService.state as any).get = realGet;
      (migrationUpdateService.runCheck as any).mockReset().mockResolvedValue("none");
      switchToNetworkMock.mockReset().mockResolvedValue(undefined);
      networkManager.networks.set([]);
    }
  });

  it("a resumed already-closed network does not clear loading while its successor is still entering", async () => {
    // The gap the prune-only guard missed: on resume, network A is already
    // closed on-chain, so A's `_enterNetwork` ticks through (`isClosed` →
    // `_recordClosed` → `_advance`), which SYNCHRONOUSLY starts B's entry
    // (loading = true, B suspended on its switch). A is NOT stale here — its run
    // is still valid, merely closed — so a `stale()`-based finally would clear
    // the shared `loading` and expose B's "Close this network" before B's
    // preview lands. Ownership must stay with B (the newer claimant) until B
    // itself finishes.
    isLockedMock.mockReturnValue(true);
    // Hold Beta's (app-b) switch so it is still entering when Alpha's (app-a)
    // already-closed handoff finally runs.
    let releaseB: () => void = () => {};
    switchToNetworkMock
      .mockReset()
      .mockImplementation((appId: string) =>
        appId === "app-b" ? new Promise<void>(r => (releaseB = r)) : Promise.resolve(undefined)
      );
    isClosedMock
      .mockReset()
      .mockResolvedValueOnce({ payload: {}, close_action: {} }) // Alpha closed
      .mockResolvedValue(null); // Beta not closed

    try {
      const el = await mountWizard();
      await flush(6);
      await nextFrame(el);
      // Alpha ticked through; Beta is current and still entering (switch held).
      expect(recordClosedMock).toHaveBeenCalledWith("app-a");
      expect(el.current).toBe(1);
      expect(el.runs[1].status).toBe("review");
      expect(el.loading).toBe(true); // Beta owns it — Alpha's handoff must NOT clear it
      expect(query(el, "unyt-migration-close-network")).toBe(null); // close stays hidden

      releaseB(); // Beta's switch lands — now the owner clears loading
      await flush(6);
      await nextFrame(el);
      expect(el.loading).toBe(false);
      expect(query(el, "unyt-migration-close-network")).not.toBe(null); // now safe to close
    } finally {
      switchToNetworkMock.mockReset().mockResolvedValue(undefined);
      isClosedMock.mockReset().mockResolvedValue(null);
    }
  });

  it("a partial detection census keeps a still-pending network instead of pruning it", async () => {
    // The prune fires only on an AUTHORITATIVE census. Here app-y's probe
    // transiently fails, so detection answers reachably (app-x resolved) but
    // WITHOUT app-y — `everyResponded` is false. Pruning app-y's targetless run
    // on that partial answer would tick the ceremony to "done" with app-y's
    // balance stranded on v1; it must be KEPT (its close re-detects on Retry).
    isLockedMock.mockReturnValue(true);
    const { networkManager } = await import("../../../services/client/network-manager");
    networkManager.networks.set([
      { installedAppId: "app-x", displayName: "Xray", enabled: true } as any,
      { installedAppId: "app-y", displayName: "Yankee", enabled: true } as any,
    ]);
    const { migrationUpdateService } = await import("../../../services/migration-update-service");
    const realGet = migrationUpdateService.state.get;
    let pending: any[] = [];
    // Partial pass: app-y's probe failed, so it is absent from `pending` and
    // `everyResponded` is false.
    (migrationUpdateService.state as any).get = () => ({
      pending,
      show: false,
      everyResponded: false,
    });
    (migrationUpdateService.runCheck as any).mockReset().mockImplementation(async () => {
      pending = [
        {
          installedAppId: "app-x",
          displayName: "Xray",
          currentDnaHashB64: "uhC0k_X",
          target: { to_dna_hash: "uhC0k_X2", to_version: "v0.2" },
        },
      ];
      return "none";
    });

    try {
      const el = await mountWizard();
      await flush(6);
      // app-y is NOT pruned — the census was partial.
      expect(el.runs).toHaveLength(2);
      expect(el.runs.map((r: any) => r.net.installedAppId).sort()).toEqual(["app-x", "app-y"]);
      // app-x's target was still patched in place; app-y stays targetless (retryable).
      const x = el.runs.find((r: any) => r.net.installedAppId === "app-x");
      const y = el.runs.find((r: any) => r.net.installedAppId === "app-y");
      expect(x.net.target.to_dna_hash).toBe("uhC0k_X2");
      expect(y.net.target.to_dna_hash).toBe("");
    } finally {
      (migrationUpdateService.state as any).get = realGet;
      (migrationUpdateService.runCheck as any).mockReset().mockResolvedValue("none");
      networkManager.networks.set([]);
    }
  });

  it("Retry after an empty-target failure re-runs detection, so reconnecting re-arms the close", async () => {
    isLockedMock.mockReturnValue(true);
    const { networkManager } = await import("../../../services/client/network-manager");
    networkManager.networks.set([
      { installedAppId: "app-x", displayName: "Xray", enabled: true } as any,
    ]);
    const { migrationUpdateService } = await import("../../../services/migration-update-service");
    const realGet = migrationUpdateService.state.get;
    let pending: any[] = [];
    (migrationUpdateService.state as any).get = () => ({ pending, show: false });
    // First pass fails (offline); any later pass resolves the target (reconnected).
    (migrationUpdateService.runCheck as any).mockReset().mockImplementation(async () => {
      if (pending.length === 0 && (migrationUpdateService.runCheck as any).mock.calls.length > 1) {
        pending = [
          {
            installedAppId: "app-x",
            displayName: "Xray",
            currentDnaHashB64: "uhC0k_X",
            target: { to_dna_hash: "uhC0k_X2", to_version: "v0.2" },
          },
        ];
        return "found";
      }
      return "unreachable";
    });
    scriptCeremony([
      { kind: "contacted", notary: "N1" },
      { kind: "approved", notary: "N1" },
      { kind: "contacted", notary: "N2" },
      { kind: "approved", notary: "N2" },
    ]);

    try {
      const el = await mountWizard();
      await flush();
      query(el, "unyt-migration-close-network")!.click();
      await flush(6);
      expect(el.runs[0].status).toBe("failed"); // empty-target guard fired
      expect(prepareCloseMock).not.toHaveBeenCalled();

      query(el, "unyt-migration-retry")!.click();
      await flush(6);
      await nextFrame(el);
      expect(el.runs[0].net.target.to_dna_hash).toBe("uhC0k_X2"); // retry re-resolved it

      query(el, "unyt-migration-close-network")!.click();
      await flush(6);
      expect(prepareCloseMock).toHaveBeenCalledWith("uhC0k_X2"); // close binds the resolved target
    } finally {
      (migrationUpdateService.state as any).get = realGet;
      (migrationUpdateService.runCheck as any).mockReset().mockResolvedValue("none");
      networkManager.networks.set([]);
    }
  });
});

/**
 * The summary of a closed chain cannot be read again from the chain, so both controls
 * that copy it confirm what the clipboard took, and say nothing about what it refused.
 */
describe("the migration summary copy controls", () => {
  const SUMMARY = "Alpha\n  HOT: 5";

  beforeEach(() => {
    copyToClipboardMock.mockReset().mockResolvedValue(true);
    loadSummaryMock.mockReset().mockReturnValue(SUMMARY);
    isLockedMock.mockReset().mockReturnValue(false);
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  async function mountBanner(): Promise<any> {
    const el: any = document.createElement("migration-update-banner");
    Object.assign(el, { variant: "migrated", appName: "Unyt" });
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
  }

  async function mountDoneWizard(): Promise<any> {
    const el: any = document.createElement("migration-wizard");
    document.body.appendChild(el);
    await el.updateComplete;
    el.runs = [
      {
        net: pendingFixture[0],
        status: "closed",
        rows: [],
        approved: 0,
        threshold: 0,
        preview: { summary: { closing_balance: { "0": 5 } }, units: UNITS },
      },
    ];
    el.phase = "done";
    await el.updateComplete;
    return el;
  }

  function labelOf(el: any, selector: string): string {
    return el.shadowRoot.querySelector(selector)?.textContent?.trim() ?? "";
  }

  it("the banner confirms the summary it copied", async () => {
    const el = await mountBanner();
    const button = '[data-testid="unyt-migrated-copy-summary"]';
    expect(labelOf(el, button)).toBe(getCopy("copy-summary"));

    await clickAndSettle(el, button);

    expect(copyToClipboardMock).toHaveBeenCalledWith(SUMMARY, "migration summary");
    expect(labelOf(el, button)).toBe(getCopy("copied"));
  });

  it("the banner says nothing when the clipboard refused the summary", async () => {
    copyToClipboardMock.mockResolvedValue(false);
    const el = await mountBanner();
    const button = '[data-testid="unyt-migrated-copy-summary"]';

    await clickAndSettle(el, button);

    expect(labelOf(el, button)).toBe(getCopy("copy-summary"));
  });

  it("the wizard's done step confirms the summary it copied", async () => {
    const el = await mountDoneWizard();
    const button = '[data-testid="unyt-migration-copy-summary"]';
    expect(labelOf(el, button)).toBe(getCopy("copy-summary"));

    await clickAndSettle(el, button);

    expect(copyToClipboardMock).toHaveBeenCalledWith(expect.any(String), "migration summary");
    expect(labelOf(el, button)).toBe(getCopy("copied"));
  });

  it("the wizard's done step says nothing when the clipboard refused", async () => {
    copyToClipboardMock.mockResolvedValue(false);
    const el = await mountDoneWizard();
    const button = '[data-testid="unyt-migration-copy-summary"]';

    await clickAndSettle(el, button);

    expect(labelOf(el, button)).toBe(getCopy("copy-summary"));
  });
});
