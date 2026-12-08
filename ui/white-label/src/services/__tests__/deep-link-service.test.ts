import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeHashFromBase64, encodeHashToBase64 } from "@holochain/client";
import {
  mockInvoke,
  mockListen,
  resetTauriMocks,
  setTauriContext,
} from "../../__test-utils__/tauri-mock";

vi.mock("../client/session-manager", async () => {
  const { Signal } = await import("@tnesh-stack/signals");
  return {
    sessionManager: {
      mode: new Signal.State("home"),
      currentAppId: new Signal.State(""),
      lifecycle: new Signal.State("idle"),
      switchTo: vi.fn(),
    },
    canAcceptSessionOperation: (lifecycle: string) =>
      !["switching", "connecting", "booting"].includes(lifecycle),
  };
});
vi.mock("../client/network-manager", () => ({
  networkManager: { whenNetworksKnown: vi.fn(), findByDnaHash: vi.fn() },
}));
vi.mock("../client/connection-service", () => ({ connectionService: { client: null } }));
vi.mock("../migration-mode-service", () => ({ migrationModeService: { guardAction: vi.fn() } }));
vi.mock("../components/agreement/agreement-service", () => ({
  agreementService: { getAgreement: vi.fn(), invalidateAgreementAllVersionsCache: vi.fn() },
}));
vi.mock("../components/code-template-service", () => ({
  codeTemplateService: { getCodeTemplateSimple: vi.fn() },
}));
vi.mock("../components/global-definition-service", () => ({
  globalDefinitionService: { getGlobalUnitsDetails: vi.fn(), getLatestConversionSheet: vi.fn() },
}));
vi.mock("../components/transaction-service", () => ({
  transactionService: {
    getTransaction: vi.fn(),
    getStatus: vi.fn(),
    invalidateTransactionCache: vi.fn(),
  },
}));
vi.mock("../db/agent-settings-db", () => ({ agentSettingsDB: { getSettings: vi.fn() } }));
vi.mock("../dev-features", () => ({ devFeaturesEnabled: vi.fn() }));
vi.mock("../../utils/toast", () => ({ showToast: vi.fn() }));

import {
  DeepLinkService,
  type LinkHost,
  type LinkOpening,
  type OpenLink,
  type ShellView,
} from "../deep-link-service";
import { quote, valueProblemMessage } from "../deep-link-messages";
import { MAX_LINK_LENGTH } from "../deep-link-grammar";
import { MAX_SHEET_AGE_HOURS } from "../deep-link-amounts";
import { sessionManager } from "../client/session-manager";
import { networkManager } from "../client/network-manager";
import { connectionService } from "../client/connection-service";
import { migrationModeService } from "../migration-mode-service";
import { agreementService } from "../components/agreement/agreement-service";
import { codeTemplateService } from "../components/code-template-service";
import { globalDefinitionService } from "../components/global-definition-service";
import { transactionService } from "../components/transaction-service";
import { agentSettingsDB } from "../db/agent-settings-db";
import { devFeaturesEnabled } from "../dev-features";
import { UiMode } from "../ui-mode";
import { showToast } from "../../utils/toast";
import { fillCopy, getCopy } from "../../copy/copy";
import { BACKEND_COMMANDS } from "../../types/runtime";
import type { UnitDetail } from "../../types/lane";
import type { ConversionSheetExt } from "../../types/conversion";
import type { SmartAgreement } from "../../types/agreement";
import type { Transaction } from "../../types/transactions";

const BASE = (import.meta as any).glob("../../../../../src-tauri/tauri.conf.json", {
  eager: true,
  import: "default",
})["../../../../../src-tauri/tauri.conf.json"];
const DEV: string = BASE.plugins["deep-link"].desktop.schemes[0];
const RELEASE = { plugins: { "deep-link": { desktop: { schemes: ["example-release"] } } } };

const { deepLinkSchemesIn, tauriConfigWith } = (import.meta as any).glob(
  "../../../vite.config.js",
  { eager: true }
)["../../../vite.config.js"];

describe("deepLinkSchemesIn", () => {
  it.each([
    ["no deep-link plugin", {}],
    ["no desktop schemes", { plugins: { "deep-link": { desktop: [{ schemes: ["x"] }] } } }],
    ["an empty scheme list", { plugins: { "deep-link": { desktop: { schemes: [] } } } }],
    [
      "a scheme that is not a string",
      { plugins: { "deep-link": { desktop: { schemes: [null] } } } },
    ],
  ])("fails the build on a config with %s", (_, config) => {
    expect(() => deepLinkSchemesIn(config)).toThrow("plugins.deep-link.desktop.schemes");
  });
});

describe("the Tauri config a build bakes its scheme from", () => {
  it("is tauri.conf.json when the build was given no --config", () => {
    expect(tauriConfigWith(undefined)).toEqual(BASE);
    expect(deepLinkSchemesIn(tauriConfigWith(undefined))).toEqual([DEV]);
  });

  it("takes the scheme of the --config files merged over tauri.conf.json", () => {
    const release = tauriConfigWith(JSON.stringify(RELEASE));
    expect(deepLinkSchemesIn(release)).toEqual(["example-release"]);
    expect(release.app).toEqual(BASE.app);
  });

  it("merges as Tauri does: an object key by key, a list whole, and null removes a key", () => {
    const merged = tauriConfigWith(
      JSON.stringify({
        productName: "Example",
        app: { windows: [{ label: "main" }] },
        plugins: { updater: null },
      })
    );
    expect(merged.productName).toBe("Example");
    expect(merged.identifier).toBe(BASE.identifier);
    expect(merged.app.windows).toEqual([{ label: "main" }]);
    expect(merged.app.security).toEqual(BASE.app.security);
    expect(merged.plugins).toEqual({ "deep-link": BASE.plugins["deep-link"] });
  });
});

const SCHEME = __DEEP_LINK_SCHEMES__[0]!;
const NETWORK = "uhC0kA2HVDi-ANZP1D1H6cNSZTmdKwVEXba0Aa6DtW2f0NtknqBNw";
const OTHER_NETWORK = "uhC0k" + "o".repeat(48);
const AGENT = "uhCAktHkOcfbVNJAPGlL5ATeoyYIUsfoGt9B4z9jN6Z2pYvesBxlC";
const ME = "uhCAk" + "m".repeat(48);
const SOMEONE = "uhCAk" + "s".repeat(48);
const TRANSACTION = "uhCkkp2noIic3fywIvGEEe9u5a1jT0l4MYZKckIlkwhySDsfXSpaY";
const AGREEMENT = "uhCkk" + "1".repeat(48);
const APP_ID = "unyt-test-network";
const MARKER = "MARKERxq7";

const link = (path: string) => `${SCHEME}://${NETWORK}/${path}`;

const HF: UnitDetail = {
  index: 0,
  unit_type: { MonetaryUnit: { precision: 2, is_external: false } },
  unit_symbol: "HF",
  unit_name: "HoloFuel",
  unit_description: "",
  unit_color: "",
};
const KG: UnitDetail = {
  index: 1,
  unit_type: { MeasurementUnit: { precision: 3 } },
  unit_symbol: "KG",
  unit_name: "Kilogram",
  unit_description: "",
  unit_color: "",
};

const HOUR_MICROS = 3_600_000_000;

function sheet(ageMicros: number, prices: Record<string, string> = { "0": "0.5" }) {
  const data = Object.fromEntries(
    Object.entries(prices).map(([index, current_price]) => [
      index,
      { current_price, volume: "0", net_change: "0", sources: [], contract: null },
    ])
  );
  return {
    hash: "uhCkkSHEET",
    timestamp: Date.now() * 1000 - ageMicros,
    entry: {
      reference_unit: { symbol: "$", name: "US Dollar" },
      data,
      forex_rates: [],
      additional_data: null,
      global_definition: "",
    },
  } as unknown as ConversionSheetExt;
}

const TEMPLATE = {
  agreement_definition_input: {
    type: "object",
    properties: {
      expected_roles: {
        type: "array",
        items: [{ const: { id: "spender", parked_link_type: "ParkedSpendBalance" } }],
      },
    },
    required: [],
  },
  runtime_input_signature: { type: "object", properties: {}, required: [] },
  aggregate_execution: false,
};

const SPENDER = {
  ct_role_id: "spender",
  display_name: "spender",
  description: "",
  qualification: "Any",
};
const AGREEMENT_VERSION = {
  id: AGREEMENT,
  author: SOMEONE,
  fulfilled: false,
  title: "Forward",
  version: "1",
  code_template_id: "uhCkk_template",
  executor_rules: { AuthorizedExecutor: SOMEONE },
  published_at: 1,
  tags: [{ Public: "conditional" }],
  permissions: "Default",
  roles: [SPENDER],
  input_rules: [{ name: "spender_allocations", instruction: { ProvidedBy: "spender" } }],
} as unknown as SmartAgreement;

const A_TRANSACTION = { id: TRANSACTION } as Transaction;

/** Stands in for <transactions-view>. */
class Host implements LinkHost {
  opened: OpenLink[] = [];
  open = false;
  linkShown = false;
  refuse = false;
  formOpen(): boolean {
    return this.open;
  }
  showsLink(): boolean {
    return this.linkShown;
  }
  openLink(opened: OpenLink): LinkOpening {
    if (this.open) return "form-open";
    if (this.refuse) return "refused";
    this.opened.push(opened);
    this.open = opened.form !== "view";
    this.linkShown = true;
    return "opened";
  }
}

const session = sessionManager as unknown as {
  mode: { get(): string; set(v: string): void };
  currentAppId: { get(): string; set(v: string): void };
  lifecycle: { get(): string; set(v: string): void };
  switchTo: ReturnType<typeof vi.fn>;
};
const network = { installedAppId: APP_ID, displayName: "Test Network", enabled: true };

let service: DeepLinkService;
let host: Host;
let waiting: string[];
let linksWaiting: () => void;

/** Every reply here is a resolved promise, so one turn of the event loop runs a link to its end. */
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

async function deliver(...texts: string[]): Promise<void> {
  waiting.push(...texts);
  linksWaiting();
  await settle();
}

const toasts = () => vi.mocked(showToast).mock.calls.map(([options]) => options.message);

function enter(appId: string) {
  session.mode.set("app");
  session.currentAppId.set(appId);
  session.lifecycle.set("ready");
  service.showing("app-view");
}

function enterOnSwitch() {
  session.switchTo.mockImplementation(async (appId: string) => enter(appId));
}

beforeEach(async () => {
  resetTauriMocks();
  setTauriContext(true);
  vi.mocked(showToast).mockReset();
  window.location.hash = "#!/home";
  session.mode.set("home");
  session.currentAppId.set("");
  session.lifecycle.set("idle");
  session.switchTo.mockReset();
  vi.mocked(networkManager.whenNetworksKnown).mockResolvedValue(undefined);
  vi.mocked(networkManager.findByDnaHash).mockImplementation(hash =>
    encodeHashToBase64(hash) === NETWORK ? ({ ...network } as any) : undefined
  );
  vi.mocked(migrationModeService.guardAction).mockReturnValue(false);
  vi.mocked(globalDefinitionService.getGlobalUnitsDetails).mockResolvedValue([HF, KG]);
  vi.mocked(globalDefinitionService.getLatestConversionSheet).mockResolvedValue(sheet(HOUR_MICROS));
  vi.mocked(transactionService.getTransaction).mockResolvedValue(A_TRANSACTION);
  vi.mocked(transactionService.getStatus).mockResolvedValue({
    id: AGREEMENT,
    status: "ActiveAgreement",
  } as any);
  vi.mocked(agreementService.getAgreement).mockResolvedValue({
    smart_agreement: AGREEMENT_VERSION,
    other_versions: [],
  } as any);
  vi.mocked(codeTemplateService.getCodeTemplateSimple).mockResolvedValue(TEMPLATE as any);
  (connectionService as any).client = { myPubKey: decodeHashFromBase64(ME) };
  vi.mocked(agentSettingsDB.getSettings).mockResolvedValue({ uiMode: UiMode.Advanced } as any);
  vi.mocked(devFeaturesEnabled).mockReturnValue(true);

  waiting = [];
  mockInvoke.mockImplementation(async (command: string) =>
    command === BACKEND_COMMANDS.TAKE_OPEN_LINKS ? waiting.splice(0) : undefined
  );
  (mockListen as ReturnType<typeof vi.fn>).mockImplementation(
    async (_event: string, handler: () => void) => {
      linksWaiting = handler;
      return () => {};
    }
  );

  service = new DeepLinkService();
  host = new Host();
  service.attach(host);
  service.showing("home-dashboard");
  enterOnSwitch();
  await service.start();
});

afterEach(() => {
  setTauriContext(false);
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("taking links from the app core", () => {
  it("takes at start and on each event that more wait, and asks the core only by command", async () => {
    expect(mockListen).toHaveBeenCalledWith("unyt://deep-link", expect.any(Function));
    expect(mockInvoke).toHaveBeenCalledWith(BACKEND_COMMANDS.TAKE_OPEN_LINKS);

    await deliver(link("pay?amount=5%20HF"));

    expect(host.opened).toHaveLength(1);
  });

  it("opens a link once, and a new start whose take returns nothing opens nothing", async () => {
    await deliver(link("pay?amount=5%20HF"));
    host.open = false;
    linksWaiting();
    await settle();

    const restarted = new DeepLinkService();
    restarted.attach(host);
    restarted.showing("home-dashboard");
    await restarted.start();
    await settle();

    expect(host.opened).toHaveLength(1);
  });

  it.each(["pay?amount=5%20HF", `view?transaction=${TRANSACTION}`])(
    "opens %s once when it arrives twice, at once or while it shows",
    async path => {
      await deliver(link(path), link(path));
      await deliver(link(path));

      expect(host.opened).toHaveLength(1);
      expect(toasts()).toEqual([]);
    }
  );

  it("says a form is open when a link that opened before arrives while another form is open", async () => {
    const pay = link("pay?amount=5%20HF");
    await deliver(pay);
    host.open = host.linkShown = false;
    host.open = true;

    await deliver(pay);

    expect(host.opened).toHaveLength(1);
    expect(toasts()).toEqual([getCopy("link-form-open")]);
  });
});

describe("a link while a form is open", () => {
  it("opens nothing, switches nothing, leaves the screen, and says why", async () => {
    host.open = true;

    await deliver(link("pay?amount=5%20HF"));

    expect(host.opened).toEqual([]);
    expect(session.switchTo).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("#!/home");
    expect(toasts()).toEqual([getCopy("link-form-open")]);
  });

  it("switches nothing when a form opens while the link waits for the app", async () => {
    service.showing("account-gate");
    await deliver(link("pay?amount=5%20HF"));

    host.open = true;
    service.showing("home-dashboard");
    await settle();

    expect(session.switchTo).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("#!/home");
    expect(toasts()).toEqual([getCopy("link-form-open")]);
  });

  it("says why when a form opens while the link is read", async () => {
    vi.mocked(globalDefinitionService.getGlobalUnitsDetails).mockImplementation(async () => {
      host.open = true;
      return [HF];
    });

    await deliver(link("pay?amount=5%20HF"));

    expect(host.opened).toEqual([]);
    expect(toasts()).toEqual([getCopy("link-form-open")]);
  });

  it("stops a second link while the first is still opening", async () => {
    service.showing("account-gate");

    await deliver(link("pay?amount=5%20HF"));
    await deliver(link("request?amount=5%20HF"));

    expect(toasts()).toEqual([getCopy("link-another-opening")]);
  });
});

describe("waiting until the app is ready", () => {
  it.each<ShellView>([
    "account-gate",
    "boot-restore",
    "boot-backend-waiting",
    "loading-with-nav",
    "loading-no-nav",
    "migration-wizard",
  ])("waits at %s, then opens once the dashboard shows", async view => {
    service.showing(view);

    await deliver(link("pay?amount=5%20HF"));
    expect(session.switchTo).not.toHaveBeenCalled();
    expect(host.opened).toEqual([]);

    service.showing("home-dashboard");
    await settle();
    expect(host.opened).toHaveLength(1);
  });

  it.each<ShellView>(["connection-error-overlay", "network-unreachable", "error-banner"])(
    "opens nothing at %s and says it cannot",
    async view => {
      service.showing(view);

      await deliver(link("pay?amount=5%20HF"));

      expect(session.switchTo).not.toHaveBeenCalled();
      expect(host.opened).toEqual([]);
      expect(toasts()).toEqual([getCopy("link-app-error")]);
    }
  );

  it("waits for the transactions screen after the switch", async () => {
    service.detach(host);

    await deliver(link("pay?amount=5%20HF"));
    expect(window.location.hash).toBe("#!/transactions");
    expect(host.opened).toEqual([]);

    service.attach(host);
    await settle();
    expect(host.opened).toHaveLength(1);
  });

  it("says the network did not open when the session moves off it", async () => {
    session.switchTo.mockImplementation(async (appId: string) => {
      session.mode.set("app");
      session.currentAppId.set(appId);
      session.lifecycle.set("booting");
    });

    await deliver(link("pay?amount=5%20HF"));
    session.currentAppId.set("another-network");
    await settle();

    expect(host.opened).toEqual([]);
    expect(toasts()).toEqual([fillCopy("link-network-not-opened", { name: "Test Network" })]);
  });
});

describe("the network a link names", () => {
  it("switches to it and opens the form there", async () => {
    await deliver(link("pay?amount=5%20HF"));

    expect(session.switchTo).toHaveBeenCalledWith(APP_ID);
    expect(window.location.hash).toBe("#!/transactions");
    expect(host.opened).toHaveLength(1);
  });

  it("does not switch when the session is already on it", async () => {
    session.mode.set("app");
    session.currentAppId.set(APP_ID);
    session.lifecycle.set("ready");
    service.showing("app-view");

    await deliver(link("pay?amount=5%20HF"));

    expect(session.switchTo).not.toHaveBeenCalled();
    expect(host.opened).toHaveLength(1);
  });

  it("says the person has not joined a network they have not joined", async () => {
    await deliver(`${SCHEME}://${OTHER_NETWORK}/pay?amount=5%20HF`);

    expect(session.switchTo).not.toHaveBeenCalled();
    expect(toasts()).toEqual(["You have not joined the network this link is for."]);
  });

  it("says a disabled network is unavailable", async () => {
    vi.mocked(networkManager.findByDnaHash).mockReturnValue({ ...network, enabled: false } as any);

    await deliver(link("pay?amount=5%20HF"));

    expect(session.switchTo).not.toHaveBeenCalled();
    expect(toasts()).toEqual([fillCopy("link-network-unavailable", { name: "Test Network" })]);
  });

  it("opens the form when the session lands just after the switch returns", async () => {
    session.switchTo.mockImplementation(async (appId: string) => {
      setTimeout(() => enter(appId), 0);
    });

    await deliver(link("pay?amount=5%20HF"));
    await settle();

    expect(host.opened).toHaveLength(1);
    expect(toasts()).toEqual([]);
  });

  it("says the network did not open when the switch fails", async () => {
    vi.useFakeTimers();
    session.switchTo.mockResolvedValue(undefined);

    waiting.push(link("pay?amount=5%20HF"));
    linksWaiting();
    await vi.advanceTimersByTimeAsync(5_000);
    vi.useRealTimers();

    expect(host.opened).toEqual([]);
    expect(toasts()).toEqual([fillCopy("link-network-not-opened", { name: "Test Network" })]);
  });
});

describe("each action", () => {
  it("opens pay filled", async () => {
    await deliver(link(`pay?to=${AGENT}&amount=5%20HF&memo=Lunch`));

    expect(host.opened).toEqual([
      { form: "pay", prefill: { to: AGENT, memo: "Lunch", rows: [{ amount: "5", unit: HF }] } },
    ]);
  });

  it("opens request filled", async () => {
    await deliver(link("request?amount=2.5%20KG"));

    expect(host.opened).toEqual([
      { form: "request", prefill: { rows: [{ amount: "2.5", unit: KG }] } },
    ]);
  });

  it("opens trade filled, with a price from the latest price table", async () => {
    await deliver(link(`trade?to=${AGENT}&give=1%20KG&get_price=10%20USD&get_unit=HF`));

    expect(host.opened).toHaveLength(1);
    const [opened] = host.opened;
    expect(opened).toMatchObject({
      form: "trade",
      prefill: {
        to: AGENT,
        give: [{ amount: "1", unit: KG }],
        get: [{ amount: "20", unit: HF, price: { value: "10" } }],
      },
    });
  });

  it("opens the transaction view on view", async () => {
    await deliver(link(`view?transaction=${TRANSACTION}`));

    expect(transactionService.getTransaction).toHaveBeenCalledWith(TRANSACTION);
    expect(host.opened).toEqual([{ form: "view", transaction: A_TRANSACTION }]);
  });

  it("opens the agreement form filled, after reading the agreement and its status anew", async () => {
    await deliver(link(`agreement-pay?agreement=${AGREEMENT}&role=spender&amount=5%20HF`));

    expect(agreementService.invalidateAgreementAllVersionsCache).toHaveBeenCalledWith(AGREEMENT);
    expect(transactionService.invalidateTransactionCache).toHaveBeenCalledWith(AGREEMENT);
    expect(host.opened).toEqual([
      {
        form: "agreement",
        prefill: {
          agreement: AGREEMENT_VERSION,
          role: SPENDER,
          inputs: new Map(),
          rows: [{ amount: "5", unit: HF }],
        },
      },
    ]);
  });

  it("reads no units for a link with no amount", async () => {
    await deliver(link("pay"));

    expect(globalDefinitionService.getGlobalUnitsDetails).not.toHaveBeenCalled();
    expect(host.opened).toEqual([{ form: "pay", prefill: { rows: [] } }]);
  });
});

describe("the gates before a network switch", () => {
  it("lets migration mode stop pay, with its own notice, and still open view", async () => {
    vi.mocked(migrationModeService.guardAction).mockReturnValue(true);

    await deliver(link("pay?amount=5%20HF"));
    expect(session.switchTo).not.toHaveBeenCalled();
    expect(host.opened).toEqual([]);
    expect(toasts()).toEqual([]);

    await deliver(link(`view?transaction=${TRANSACTION}`));
    expect(host.opened).toEqual([{ form: "view", transaction: A_TRANSACTION }]);
  });

  it("says agreement links are not available in a build without the Agreements menu", async () => {
    vi.mocked(devFeaturesEnabled).mockReturnValue(false);
    vi.mocked(agentSettingsDB.getSettings).mockResolvedValue({ uiMode: UiMode.Basic } as any);

    await deliver(link(`agreement-pay?agreement=${AGREEMENT}&role=spender`));

    expect(session.switchTo).not.toHaveBeenCalled();
    expect(toasts()).toEqual(["Agreement links are not available in this app."]);
  });

  it("asks for Advanced mode for an agreement link in Basic mode", async () => {
    vi.mocked(agentSettingsDB.getSettings).mockResolvedValue({ uiMode: UiMode.Basic } as any);

    await deliver(link(`agreement-request?agreement=${AGREEMENT}&role=spender`));

    expect(session.switchTo).not.toHaveBeenCalled();
    expect(toasts()).toEqual([getCopy("link-agreements-need-advanced-mode")]);
  });
});

describe("a link the app cannot open", () => {
  it.each([
    ["too long", link(`pay?memo=${"a".repeat(MAX_LINK_LENGTH)}`), null],
    ["in another app's scheme", `other-app://${NETWORK}/pay`, "scheme"],
    ["with a bad format", link("pay?amount=5HF"), "amount"],
    ["with a repeated parameter", link(`pay?to=${AGENT}&to=${AGENT}`), "to"],
    ["without a required parameter", link("view"), "transaction"],
    [
      "with parameters that exclude each other",
      link("pay?amount=5%20HF&price=5%20USD&unit=HF"),
      "amount",
    ],
  ])("says a link %s is not valid and names the parameter", async (_case, text, parameter) => {
    await deliver(text);

    expect(session.switchTo).not.toHaveBeenCalled();
    expect(toasts()).toEqual([
      parameter === null
        ? `This link is not valid: it is longer than ${MAX_LINK_LENGTH} characters.`
        : `This link is not valid: ${parameter}.`,
    ]);
  });

  it.each([
    ["a unit the network does not have", "pay?amount=5%20ZZ", "link-unknown-unit", "ZZ"],
    [
      "more decimal places than its unit allows",
      "pay?amount=5.001%20HF",
      "link-too-many-decimals",
      "5.001 HF",
    ],
    [
      "a currency the price table does not list",
      "pay?price=5%20GBP&unit=HF",
      "link-currency-not-in-price-table",
      "GBP",
    ],
    [
      "a unit the price table has no price for",
      "pay?price=5%20USD&unit=KG",
      "link-no-unit-price",
      "KG",
    ],
    [
      "a transaction the network does not have",
      `view?transaction=${TRANSACTION}`,
      "link-transaction-not-found",
      TRANSACTION,
    ],
    [
      "an agreement the network does not have",
      `agreement-pay?agreement=${AGREEMENT}&role=spender`,
      "link-agreement-not-found",
      AGREEMENT,
    ],
    [
      "a role the agreement does not have",
      `agreement-pay?agreement=${AGREEMENT}&role=payer`,
      "link-unknown-role",
      "payer",
    ],
  ])("opens the network and names %s, with no form", async (_case, path, key, value) => {
    vi.mocked(transactionService.getTransaction).mockResolvedValue({ id: null } as any);
    vi.mocked(agreementService.getAgreement).mockImplementation(async () => {
      if (key === "link-agreement-not-found") throw new Error("not found");
      return { smart_agreement: AGREEMENT_VERSION, other_versions: [] } as any;
    });

    await deliver(link(path));

    expect(session.switchTo).toHaveBeenCalledWith(APP_ID);
    expect(host.opened).toEqual([]);
    expect(toasts()).toEqual([fillCopy(key, { value: quote(value) })]);
  });

  it("names the age of a price table older than the limit, with no form", async () => {
    vi.mocked(globalDefinitionService.getLatestConversionSheet).mockResolvedValue(
      sheet((MAX_SHEET_AGE_HOURS + 2) * HOUR_MICROS)
    );

    await deliver(link("pay?price=5%20USD&unit=HF"));

    expect(host.opened).toEqual([]);
    expect(toasts()).toEqual([
      `The network's latest price table is too old (5h ago). A link with a price needs one from the last ${MAX_SHEET_AGE_HOURS} hours.`,
    ]);
  });

  it("says a network with no price table cannot turn a price into an amount", async () => {
    vi.mocked(globalDefinitionService.getLatestConversionSheet).mockResolvedValue(null);

    await deliver(link("pay?price=5%20USD&unit=HF"));

    expect(toasts()).toEqual([fillCopy("link-no-price-table", { value: "5 USD" })]);
  });

  it("refuses a one-time agreement that already ran, with no form", async () => {
    vi.mocked(transactionService.getStatus).mockResolvedValue({
      id: AGREEMENT,
      status: "Completed",
    } as any);

    await deliver(link(`agreement-pay?agreement=${AGREEMENT}&role=spender&amount=5%20HF`));

    expect(host.opened).toEqual([]);
    expect(toasts()).toEqual(["This agreement runs only once, and it already ran."]);
  });

  it("says it could not read the network when a read fails", async () => {
    vi.mocked(globalDefinitionService.getGlobalUnitsDetails).mockRejectedValue(
      new Error("zome call timeout")
    );

    await deliver(link("pay?amount=5%20HF"));

    expect(host.opened).toEqual([]);
    expect(toasts()).toEqual([getCopy("link-read-failed")]);
  });

  it("says it could not read an agreement when the connection fails", async () => {
    vi.mocked(agreementService.getAgreement).mockRejectedValue(
      new Error("Lost the connection to the conductor")
    );

    await deliver(link(`agreement-pay?agreement=${AGREEMENT}&role=spender`));

    expect(toasts()).toEqual([getCopy("link-read-failed")]);
  });

  it("says a link failed when something it waits on fails, and opens the next one", async () => {
    vi.mocked(agentSettingsDB.getSettings).mockRejectedValueOnce(new TypeError("IndexedDB closed"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await deliver(link(`agreement-pay?agreement=${AGREEMENT}&role=spender`));
    await deliver(link("pay?amount=5%20HF"));

    expect(toasts()).toEqual([getCopy("link-read-failed")]);
    expect(host.opened).toHaveLength(1);
    expect(error).toHaveBeenCalledWith("[DeepLink] A link did not open:", "TypeError");
  });

  it("says nothing more when migration mode stops the form as it opens", async () => {
    host.refuse = true;

    await deliver(link("pay?amount=5%20HF"));

    expect(toasts()).toEqual([]);
  });
});

describe("the messages", () => {
  it("quote a long value as its first 40 characters and an ellipsis", () => {
    expect(quote("x".repeat(100))).toBe(`${"x".repeat(40)}…`);
  });

  it("show a control character, or one that changes the direction or the lines of text, as U+FFFD", () => {
    expect(quote("a\u202Eb\u2067c\u200Fd\u061Ce\nf\u0000g\u2028h\u2029i")).toBe(
      "a\uFFFDb\uFFFDc\uFFFDd\uFFFDe\uFFFDf\uFFFDg\uFFFDh\uFFFDi"
    );
  });

  it.each([
    "unknown-unit",
    "ambiguous-unit",
    "unit-not-linkable",
    "unit-not-monetary",
    "unit-repeated",
    "unit-on-both-sides",
    "bad-number",
    "too-many-decimals",
    "no-price-table",
    "currency-not-in-price-table",
    "bad-rate",
    "no-unit-price",
    "bad-unit-price",
    "unknown-role",
    "wrong-role-kind",
    "not-your-role",
    "no-invoice-input",
    "not-an-input",
    "wrong-type",
    "agreement-not-public",
    "input-not-linkable",
  ])("name the value for %s in its own words", reason => {
    const message = valueProblemMessage({ value: "VALUE", reason });

    expect(message).toContain("VALUE");
    expect(message).toBe(fillCopy(`link-${reason}`, { value: "VALUE" }));
    expect(message).not.toBe(fillCopy("link-value-not-usable", { value: "VALUE" }));
  });
});

describe("the log", () => {
  it.each([
    ["connection", new Error("Lost the connection to the conductor")],
    ["timeout", new Error("zome call timeout")],
    ["RangeError", new RangeError("Invalid array length")],
  ])("names a failed read as %s", async (kind, failure) => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.mocked(globalDefinitionService.getGlobalUnitsDetails).mockRejectedValue(failure);

    await deliver(link("pay?amount=5%20HF"));

    expect(info).toHaveBeenCalledWith(
      `[DeepLink] pay on ${NETWORK} opens no form: read-failed (${kind})`
    );
  });

  it("names the action and the network of a link, and never a value from it", async () => {
    const calls: unknown[][] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => void calls.push(args));
    }
    vi.mocked(globalDefinitionService.getLatestConversionSheet).mockResolvedValue(null);

    await deliver(link(`pay?to=${AGENT}&amount=5%20HF&memo=${MARKER}`));
    host.open = false;
    await deliver(link(`pay?amount=5%20${MARKER}`));
    await deliver(link(`pay?price=5%20USD&unit=${MARKER}&memo=${MARKER}`));
    await deliver(link(`pay?amount=5${MARKER}&memo=${MARKER}`));
    vi.mocked(globalDefinitionService.getGlobalUnitsDetails).mockRejectedValue(new Error(MARKER));
    await deliver(link(`request?amount=5%20HF&memo=${MARKER}`));

    const logged = calls.map(args => args.map(String).join(" "));
    expect(logged.some(line => line.includes(`pay on ${NETWORK}`))).toBe(true);
    expect(logged.filter(line => line.includes(MARKER) || line.includes(AGENT))).toEqual([]);
  });
});
