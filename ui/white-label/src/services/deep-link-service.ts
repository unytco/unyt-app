import { decodeHashFromBase64, encodeHashToBase64 } from "@holochain/client";
import { invoke } from "@tauri-apps/api/core";
import { Signal } from "@tnesh-stack/signals";
import type { TradePrefill } from "../components/transactions/modals/propose-transfer";
import type { PayRequestPrefill } from "../components/transactions/modals/transfer-credits";
import { fillCopy, getCopy } from "../copy/copy";
import { BACKEND_COMMANDS } from "../types/runtime";
import type { Transaction } from "../types/transactions";
import { agreementsMenu } from "../utils/agreements-menu";
import { newestVersion } from "../utils/agreement-versions";
import { isTauriContext } from "../utils/conts";
import { listenFromPageStart } from "../utils/page-start-ipc";
import { isTimeoutError } from "../utils/formatters";
import { showToast } from "../utils/toast";
import { connectionService } from "./client/connection-service";
import { effect } from "./client/helper";
import { networkManager, type NetworkInfo } from "./client/network-manager";
import type { RenderView } from "./client/render-state";
import { canAcceptSessionOperation, sessionManager } from "./client/session-manager";
import { agreementService } from "./components/agreement/agreement-service";
import { codeTemplateService } from "./components/code-template-service";
import { globalDefinitionService } from "./components/global-definition-service";
import { transactionService } from "./components/transaction-service";
import { agentSettingsDB } from "./db/agent-settings-db";
import { isConnectionError } from "./dht-retry";
import {
  checkAgreementLink,
  type AgreementLink,
  type AgreementPrefill,
  type AgreementVersions,
} from "./deep-link-agreement";
import {
  resolveSide,
  resolveTrade,
  type ResolveContext,
  type ValueProblem,
} from "./deep-link-amounts";
import { parseLink, type ParsedLink, type Side } from "./deep-link-grammar";
import { linkProblemMessage, quote, valueProblemMessage } from "./deep-link-messages";
import { migrationModeService } from "./migration-mode-service";

const LINKS_WAITING = "unyt://deep-link";
const LANDING_MS = 2_000;

export type OpenLink =
  | { form: "pay" | "request"; prefill: PayRequestPrefill }
  | { form: "trade"; prefill: TradePrefill }
  | { form: "agreement"; prefill: AgreementPrefill }
  | { form: "view"; transaction: Transaction };

/** `refused` means migration mode stopped the form, and its notice already shows. */
export type LinkOpening = "opened" | "form-open" | "refused";

export interface LinkHost {
  /** Whether a form that takes input is open. */
  formOpen(): boolean;
  /** Whether the form or the transaction a link opened still shows. */
  showsLink(): boolean;
  openLink(link: OpenLink): LinkOpening;
}

/** The migration wizard keeps the dashboard on screen while it switches networks underneath, so a
 * link waits until the wizard closes. */
export type ShellView = RenderView | "migration-wizard";

const READINESS: Record<ShellView, "wait" | "go" | "fail"> = {
  "account-gate": "wait",
  "boot-restore": "wait",
  "boot-backend-waiting": "wait",
  "loading-with-nav": "wait",
  "loading-no-nav": "wait",
  "migration-wizard": "wait",
  "home-dashboard": "go",
  "app-view": "go",
  "weave-view": "go",
  "connection-error-overlay": "fail",
  "network-unreachable": "fail",
  "error-banner": "fail",
};

type OnNetwork = "ready" | "error" | "left";

type Read = { open: OpenLink } | { refused: string; reason: string };

export class DeepLinkService {
  private readonly shell = new Signal.State<ShellView | null>(null);
  private readonly host = new Signal.State<LinkHost | null>(null);
  private started = false;
  private opening: string | null = null;
  private opened: string | null = null;

  /** Listens before the first take, or a link that reached the core between the two would wait
   * there until the next link arrives. */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    if (!isTauriContext()) return;
    try {
      await listenFromPageStart(LINKS_WAITING, () => void this.take());
    } catch (e) {
      console.error("[DeepLink] Could not listen for links:", e);
    }
    await this.take();
  }

  showing(view: ShellView): void {
    this.shell.set(view);
  }

  attach(host: LinkHost): void {
    this.host.set(host);
  }

  detach(host: LinkHost): void {
    if (this.host.get() === host) this.host.set(null);
  }

  private async take(): Promise<void> {
    let links: string[];
    try {
      links = await invoke<string[]>(BACKEND_COMMANDS.TAKE_OPEN_LINKS);
    } catch (e) {
      console.error("[DeepLink] Could not take the links that wait:", e);
      return;
    }
    for (const text of links) this.receive(text);
  }

  private receive(text: string): void {
    const host = this.host.get();
    if (text === this.opening || (text === this.opened && host?.showsLink())) return;
    if (this.opening !== null) return say(getCopy("link-another-opening"));
    if (host?.formOpen()) return say(getCopy("link-form-open"));
    this.opening = text;
    this.open(text)
      .catch(error => {
        console.error("[DeepLink] A link did not open:", kindOf(error));
        say(getCopy("link-read-failed"));
      })
      .finally(() => {
        this.opening = null;
      });
  }

  private async open(text: string): Promise<void> {
    const parsed = parseLink(text);
    if ("problem" in parsed) {
      const { parameter, reason } = parsed.problem;
      console.info(`[DeepLink] Refused a link: ${reason} in ${parameter}`);
      return say(linkProblemMessage(parsed.problem));
    }
    const { link } = parsed;
    const about = `${link.action} on ${link.network}`;
    console.info(`[DeepLink] Opening ${about}`);

    if ((await until(() => this.appReadiness())) === "fail") return say(getCopy("link-app-error"));

    await networkManager.whenNetworksKnown();
    const network = networkManager.findByDnaHash(decodeHashFromBase64(link.network));
    if (!network) return say(getCopy("link-network-not-joined"));
    if (!network.enabled) {
      return say(fillCopy("link-network-unavailable", { name: network.displayName }));
    }
    if (link.action !== "view" && migrationModeService.guardAction()) return;
    if (isAgreementLink(link)) {
      const menu = agreementsMenu((await agentSettingsDB.getSettings()).uiMode);
      if (menu === "not-in-build") return say(getCopy("link-agreements-not-in-app"));
      if (menu === "needs-advanced-mode") return say(getCopy("link-agreements-need-advanced-mode"));
    }

    if (this.host.get()?.formOpen()) return say(getCopy("link-form-open"));
    navigateTo("/transactions");
    const appId = network.installedAppId;
    if (!onNetwork(appId)) {
      await sessionManager.switchTo(appId);
      if (!(await lands(appId))) return say(notOpened(network));
    }
    const entered = await until(() => this.networkReadiness(appId));
    if (entered !== "ready") return say(refusalFor(entered, network));

    const read = await readLink(link);
    if ("refused" in read) {
      console.info(`[DeepLink] ${about} opens no form: ${read.reason}`);
      return say(read.refused);
    }

    const host = await until(() => {
      const state = this.networkReadiness(appId);
      if (state !== "ready") return state;
      return this.host.get() ?? undefined;
    });
    if (typeof host === "string") return say(refusalFor(host, network));
    const opening = host.openLink(read.open);
    if (opening === "form-open") return say(getCopy("link-form-open"));
    if (opening === "opened") this.opened = text;
  }

  private appReadiness(): "go" | "fail" | undefined {
    const view = this.shell.get();
    const readiness = view === null ? "wait" : READINESS[view];
    return readiness === "wait" ? undefined : readiness;
  }

  private networkReadiness(appId: string): OnNetwork | undefined {
    if (!onNetwork(appId)) return "left";
    const readiness = this.appReadiness();
    if (readiness === "fail") return "error";
    const view = this.shell.get();
    if (view !== "app-view" || !canAcceptSessionOperation(sessionManager.lifecycle.get())) {
      return undefined;
    }
    return "ready";
  }
}

function say(message: string): void {
  showToast({ variant: "warning", icon: "exclamation-triangle", message, duration: 5000 });
}

function notOpened(network: NetworkInfo): string {
  return fillCopy("link-network-not-opened", { name: network.displayName });
}

function refusalFor(state: Exclude<OnNetwork, "ready">, network: NetworkInfo): string {
  return state === "error" ? getCopy("link-app-error") : notOpened(network);
}

function onNetwork(appId: string): boolean {
  return sessionManager.mode.get() === "app" && sessionManager.currentAppId.get() === appId;
}

/** The core's rebind event and `open_network`'s reply reach the page by separate channels, in
 * either order, so a switch that took can move the session just after `switchTo` returns. */
async function lands(appId: string): Promise<boolean> {
  const late = new Signal.State(false);
  const timer = setTimeout(() => late.set(true), LANDING_MS);
  const landed = await until(() => (onNetwork(appId) ? true : late.get() ? false : undefined));
  clearTimeout(timer);
  return landed;
}

/** Names an error without its message, which can quote the link's values. */
function kindOf(error: unknown): string {
  if (isConnectionError(error)) return "connection";
  if (isTimeoutError(error)) return "timeout";
  return error instanceof Error ? error.name : typeof error;
}

function isAgreementLink(link: ParsedLink): link is AgreementLink {
  return link.action === "agreement-pay" || link.action === "agreement-request";
}

/** Resolves with the first value other than `undefined` that `read` returns, running `read` again
 * each time a signal it reads changes. It has no time limit: `read` itself says when to give up.
 * `effect` runs `read` once before it returns `stop`, so the stop waits a microtask. */
function until<T>(read: () => T | undefined): Promise<T> {
  return new Promise(resolve => {
    let found = false;
    const stop = effect(() => {
      if (found) return;
      const value = read();
      if (value === undefined) return;
      found = true;
      resolve(value);
      queueMicrotask(() => stop());
    });
  });
}

function navigateTo(path: string): void {
  if (window.location.hash !== `#!${path}`) window.location.hash = `#!${path}`;
}

/** Reads from the network the session is on, so call it only once the session is on the link's
 * network. */
async function readLink(link: ParsedLink): Promise<Read> {
  try {
    switch (link.action) {
      case "pay":
      case "request": {
        const { network: _network, action, side, ...prefill } = link;
        const fill = resolveSide(side, await resolveContext([side], false));
        if ("problem" in fill) return valueRefusal(fill.problem);
        return { open: { form: action, prefill: { ...prefill, rows: fill.rows } } };
      }
      case "trade": {
        const { network: _network, action: _action, give, get, ...prefill } = link;
        const fill = resolveTrade(give, get, await resolveContext([give, get], false));
        if ("problem" in fill) return valueRefusal(fill.problem);
        return { open: { form: "trade", prefill: { ...prefill, ...fill } } };
      }
      case "view": {
        const transaction = await transactionService.getTransaction(link.transaction);
        if (!transaction?.id) {
          const message = fillCopy("link-transaction-not-found", {
            value: quote(link.transaction),
          });
          return { refused: message, reason: "transaction-not-found" };
        }
        return { open: { form: "view", transaction } };
      }
      case "agreement-pay":
      case "agreement-request":
        return await readAgreement(link);
    }
  } catch (e) {
    return { refused: getCopy("link-read-failed"), reason: `read-failed (${kindOf(e)})` };
  }
}

async function readAgreement(link: AgreementLink): Promise<Read> {
  agreementService.invalidateAgreementAllVersionsCache(link.agreement);
  let versions: AgreementVersions | null;
  try {
    versions = await agreementService.getAgreement(link.agreement);
  } catch (e) {
    // The zome answers an agreement it does not hold with an error, so only a lost connection
    // or a timeout counts as a failed read.
    if (isConnectionError(e) || isTimeoutError(e)) throw e;
    versions = null;
  }
  if (!versions?.smart_agreement) {
    const message = fillCopy("link-agreement-not-found", { value: quote(link.agreement) });
    return { refused: message, reason: "agreement-not-found" };
  }

  const newest = newestVersion(versions);
  const codeTemplate = await codeTemplateService.getCodeTemplateSimple(newest.code_template_id);
  if (!codeTemplate) throw new Error("The newest version names no code template");
  // A one-time agreement can have run since its status was last read.
  transactionService.invalidateTransactionCache(newest.id);
  const { status } = await transactionService.getStatus(newest.id);
  const myKey = connectionService.client?.myPubKey;
  if (!myKey) throw new Error("The app has no agent key");

  const checked = checkAgreementLink({
    link,
    versions,
    codeTemplate,
    myKey: encodeHashToBase64(myKey),
    newestStatus: status,
  });
  if ("problem" in checked) return valueRefusal(checked.problem);
  const fill = resolveSide(link.side, await resolveContext([link.side], true));
  if ("problem" in fill) return valueRefusal(fill.problem);
  return { open: { form: "agreement", prefill: { ...checked, rows: fill.rows } } };
}

async function resolveContext(sides: Side[], monetaryOnly: boolean): Promise<ResolveContext> {
  const units = sides.some(side => side.kind !== "empty")
    ? await globalDefinitionService.getGlobalUnitsDetails()
    : [];
  const sheet = sides.some(side => side.kind === "price")
    ? await globalDefinitionService.getLatestConversionSheet()
    : null;
  return { units, sheet, nowMicros: Date.now() * 1000, monetaryOnly };
}

function valueRefusal(problem: ValueProblem): Read {
  return { refused: valueProblemMessage(problem), reason: problem.reason };
}

export const deepLinkService = new DeepLinkService();
