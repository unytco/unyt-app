/**
 * Shared helpers for the A2 local-testnet proof specs (a2-join + a2-reattach):
 * the email_code join gestures reused from onboarding-join-gallery.testnet.ts
 * (unlockLair / typeInto / readVerificationCode), the reusable HF-balance read
 * off the joined app shell, and the sandbox capture (agent key + joined DNA).
 *
 * Kept out of the `*.testnet.ts` glob (this is `-helpers.ts`) so it is never run
 * as a spec; both A2 specs import it.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  deepExistsTag,
  deepHasTestid,
  deepSetProp,
  reattachToNewestWindow,
  snap,
} from "../specs/helpers";

/** The local testnet's run-state directory, which `UNYT_TESTNET_DIR` names. */
export function testnetDir(): string {
  const dir = process.env.UNYT_TESTNET_DIR;
  if (!dir) throw new Error("UNYT_TESTNET_DIR must name the local testnet's run-state directory");
  return path.resolve(dir);
}

// ── join gestures (verbatim from the working email_code gallery) ───────────────

/** Fire the lair-password-prompt's `unlock` event with the password (its real
 * handler runs — no back door). */
export async function unlockLair(password: string): Promise<void> {
  await browser.execute((pw: string) => {
    const walk = function* (root: Document | ShadowRoot): Generator<Element> {
      for (const el of root.querySelectorAll("*")) {
        yield el;
        if ((el as HTMLElement).shadowRoot) yield* walk((el as HTMLElement).shadowRoot!);
      }
    };
    for (const el of walk(document)) {
      if (el.tagName.toLowerCase() === "lair-password-prompt") {
        el.dispatchEvent(
          new CustomEvent("unlock", { detail: { password: pw }, bubbles: true, composed: true })
        );
        return;
      }
    }
  }, password);
}

/** Set a shadow <input>/<textarea> value inside the first `hostTag` and fire `input`
 * so the component's real handler runs. */
export async function typeInto(hostTag: string, selector: string, value: string): Promise<boolean> {
  return browser.execute(
    (host: string, sel: string, val: string) => {
      const walk = function* (root: Document | ShadowRoot): Generator<Element> {
        for (const el of root.querySelectorAll("*")) {
          yield el;
          if ((el as HTMLElement).shadowRoot) yield* walk((el as HTMLElement).shadowRoot!);
        }
      };
      for (const el of walk(document)) {
        if (el.tagName.toLowerCase() === host) {
          const field = ((el as HTMLElement).shadowRoot || el).querySelector(sel) as
            | HTMLInputElement
            | HTMLTextAreaElement
            | null;
          if (field) {
            field.value = val;
            field.dispatchEvent(new Event("input", { bubbles: true }));
            return true;
          }
          return false;
        }
      }
      return false;
    },
    hostTag,
    selector,
    value
  );
}

/** Poll the dev-emails dir for THIS run's email and extract the 6-digit code. */
export function readVerificationCode(email: string, timeoutMs = 60_000): Promise<string> {
  const devEmailsDir = path.join(testnetDir(), "joining", "dev-emails");
  const deadline = Date.now() + timeoutMs;
  const re = /Your Unyt verification code is:\s*(\d{4,8})/;
  return new Promise((resolve, reject) => {
    const tick = () => {
      try {
        const files = readdirSync(devEmailsDir)
          .filter(f => f.includes(email) && f.endsWith(".txt"))
          .sort();
        if (files.length) {
          const txt = readFileSync(path.join(devEmailsDir, files[files.length - 1]), "utf8");
          const m = txt.match(re);
          if (m) return resolve(m[1]);
        }
      } catch {
        /* dir may not exist yet */
      }
      if (Date.now() > deadline) return reject(new Error(`no code file for ${email}`));
      setTimeout(tick, 1_000);
    };
    tick();
  });
}

// ── sandbox capture (agent key + joined DNA) ───────────────────────────────────

/** The persistent per-persona sandbox root the wdio.testnet config uses. */
export function sandboxHome(): string {
  const agent = process.env.UNYT_TESTNET_AGENT || "";
  return process.env.UNYT_TESTNET_SANDBOX || `/tmp/ut-${agent}`;
}

/** The isolated testnet build's bundle identifier (src-tauri/tauri.testnet.conf.json).
 * The `.testnet` build writes its logs + network_metadata.json under Tauri's
 * app_local_data_dir keyed on THIS id, never the non-`.testnet` `co.unyt.unyt-app.dev`
 * a co-located default build uses (the AGENT_ID suffix, if any, only lands on the
 * app_dirs2 conductor dir, never this Tauri metadata dir). */
const TESTNET_BUNDLE_ID = "co.unyt.unyt-app.testnet";

/** The testnet build's app-data dir under `sandboxRoot` (default: the env-configured
 * persona sandbox) — the shared `network_metadata.json` + `logs` live here. Prefers
 * the exact `.testnet` dir; only if it carries neither metadata nor logs does it fall
 * back to the shortest `co.unyt.unyt-app*` sibling that does. This is the single
 * resolver every specs-testnet reader shares — the older specs hard-coded a stale
 * non-`.testnet` path and so read the wrong (or a co-located build's stale) data. */
export function testnetDataDir(sandboxRoot: string = sandboxHome()): string {
  const base = path.join(sandboxRoot, "data");
  const exact = path.join(base, TESTNET_BUNDLE_ID);
  if (
    existsSync(path.join(exact, "network_metadata.json")) ||
    existsSync(path.join(exact, "logs"))
  ) {
    return exact;
  }
  try {
    const candidates = readdirSync(base)
      .filter(d => d.startsWith("co.unyt.unyt-app"))
      .map(d => path.join(base, d))
      .sort((a, b) => a.length - b.length);
    for (const c of candidates) {
      if (
        existsSync(path.join(c, "network_metadata.json")) ||
        existsSync(path.join(c, "logs"))
      ) {
        return c;
      }
    }
  } catch {
    /* base may not exist yet */
  }
  return exact;
}

/** Fail LOUDLY unless `dataDir` is the exact `.testnet` bundle root. The DNA /
 * reattach proof reads network_metadata.json to prove the app landed on the fleet
 * DNA; a co-located non-`.testnet` build's stale metadata under the SHORTER
 * `co.unyt.unyt-app.dev` would otherwise silently validate against the wrong build,
 * so the proof must refuse anything but `co.unyt.unyt-app.testnet`. Returns the
 * dir so it composes: `assertTestnetDataDir(testnetDataDir(root))`. */
export function assertTestnetDataDir(dataDir: string): string {
  if (path.basename(dataDir) !== TESTNET_BUNDLE_ID) {
    throw new Error(
      `testnet DNA proof resolved a NON-testnet data dir (${dataDir}); the isolated ` +
        `.testnet build writes network_metadata.json under ${TESTNET_BUNDLE_ID} — ` +
        `refusing to validate the DNA against a co-located build's stale data`
    );
  }
  return dataDir;
}

/** Read + parse the testnet build's network_metadata.json, asserting the `.testnet`
 * root first (see assertTestnetDataDir). The shared metadata read behind the DNA
 * proof across the specs-testnet suite; throws if the file is absent (the join
 * didn't record) or the resolver fell back to a non-`.testnet` root. */
export function readTestnetNetworkMetadata(
  sandboxRoot: string = sandboxHome()
): Record<string, { dna_hash?: string }> {
  const dataDir = assertTestnetDataDir(testnetDataDir(sandboxRoot));
  return JSON.parse(readFileSync(path.join(dataDir, "network_metadata.json"), "utf8"));
}

export interface SandboxCapture {
  agentKey: string | null;
  dnaHash: string | null;
  networkAppId: string | null;
  dataDir: string;
}

/** Read the fresh persona's AgentPubKeyB64 (from the boot `NetworkSetupRequired`
 * log line, which carries the app's own key) and the joined DNA (the single
 * network_metadata.json entry) out of the persistent sandbox. */
export function captureFromSandbox(): SandboxCapture {
  const dataDir = testnetDataDir();

  let agentKey: string | null = null;
  const logsDir = path.join(dataDir, "logs");
  try {
    const re = /NetworkSetupRequired\s*\{\s*agent_key:\s*"(uhCAk[A-Za-z0-9_-]+)"/;
    for (const f of readdirSync(logsDir).filter(f => f.startsWith("unyt.")).sort()) {
      const m = readFileSync(path.join(logsDir, f), "utf8").match(re);
      if (m) {
        agentKey = m[1];
        break;
      }
    }
  } catch {
    /* logs dir may be absent */
  }

  let dnaHash: string | null = null;
  let networkAppId: string | null = null;
  try {
    const meta = JSON.parse(readFileSync(path.join(dataDir, "network_metadata.json"), "utf8"));
    const keys = Object.keys(meta);
    if (keys.length) {
      networkAppId = keys[0];
      dnaHash = meta[keys[0]]?.dna_hash ?? null;
    }
  } catch {
    /* metadata may be absent */
  }

  return { agentKey, dnaHash, networkAppId, dataDir };
}

// ── reusable HF (unit 0) balance read off the joined shell ─────────────────────

export interface HfBalance {
  /** The rendered number text of <ledger-status>'s `.balance-value`. */
  domValue: string | null;
  /** The rendered unit text of <ledger-status>'s `.balance-unit` (the base/HF symbol). */
  domUnit: string | null;
  /** The ledger signal's AsyncResult status, if reachable. */
  storeStatus: string | null;
  /** Raw unit-0 balance string from the ledger store. */
  storeBalance0: string | null;
  /** Raw unit-0 proposed_balance string from the ledger store. */
  storeProposed0: string | null;
  /** Ledger `fees_owed` from the store, keyed by unit index. The DNA keeps it free of
   * zero entries, so an empty map is owing nothing. */
  storeFeesOwed: Record<string, string> | null;
}

/**
 * Read the HF (unit index 0 = base unit) balance the joined shell shows.
 *
 * PRIMARY (authoritative, minification-safe): <ledger-status>'s `.balance-value`
 * + `.balance-unit`. That component is the navbar wallet display
 * (app-element.ts renderAssetHeader → `.wallet-display > ledger-status`, also in
 * navigation-bar.ts); it renders unit index 0 exclusively (`units.find(u =>
 * u.index === 0)`), so its value IS the HF balance. The CSS class hooks survive
 * the production bundle (they live in template strings).
 *
 * SECONDARY (diagnostic): the ledger store reached through the same live
 * component (`el.unytStore.ledger.get()` → `value[0].balance["0"]` /
 * `proposed_balance["0"]`) for the raw unit-0 strings.
 *
 * This is the exact read to reuse for the FINAL balance after a value move.
 */
export async function readHfBalance(timeoutMs = 120_000): Promise<HfBalance> {
  let dom: { value: string | null; unit: string | null; loading: boolean } | null = null;

  await browser.waitUntil(
    async () => {
      dom = await browser.execute(() => {
        const walk = function* (root: Document | ShadowRoot): Generator<Element> {
          for (const el of root.querySelectorAll("*")) {
            yield el;
            if ((el as HTMLElement).shadowRoot) yield* walk((el as HTMLElement).shadowRoot!);
          }
        };
        for (const el of walk(document)) {
          if (el.tagName.toLowerCase() === "ledger-status") {
            const root = (el as HTMLElement).shadowRoot || el;
            const val = root.querySelector(".balance-value");
            const unit = root.querySelector(".balance-unit");
            const loading = root.querySelector(".loading");
            if (val) {
              return {
                value: (val.textContent || "").trim(),
                unit: (unit?.textContent || "").trim(),
                loading: false,
              };
            }
            return { value: null, unit: null, loading: !!loading };
          }
        }
        return null;
      });
      return !!dom && dom.value !== null;
    },
    {
      timeout: timeoutMs,
      interval: 2_000,
      timeoutMsg: "<ledger-status> never rendered a .balance-value",
    }
  );

  const store = (await browser.execute(() => {
    try {
      const walk = function* (root: Document | ShadowRoot): Generator<Element> {
        for (const el of root.querySelectorAll("*")) {
          yield el;
          if ((el as HTMLElement).shadowRoot) yield* walk((el as HTMLElement).shadowRoot!);
        }
      };
      for (const el of walk(document)) {
        const tag = el.tagName.toLowerCase();
        if (tag === "ledger-status" || tag === "agent-dropdown") {
          const s = (el as unknown as { unytStore?: any }).unytStore;
          if (s && s.ledger && typeof s.ledger.get === "function") {
            const r = s.ledger.get();
            if (r && r.status === "completed" && Array.isArray(r.value) && r.value[0]) {
              const l = r.value[0];
              return {
                status: r.status,
                balance0: (l.balance || {})["0"] ?? null,
                proposed0: (l.proposed_balance || {})["0"] ?? null,
                feesOwed: l.fees_owed ?? null,
              };
            }
            return { status: r ? r.status : "none", balance0: null, proposed0: null, feesOwed: null };
          }
        }
      }
      return null;
    } catch (err) {
      return { status: "error", balance0: null, proposed0: null, feesOwed: null, error: String(err) };
    }
  })) as {
    status?: string;
    balance0?: string | null;
    proposed0?: string | null;
    feesOwed?: Record<string, string> | null;
  } | null;

  return {
    domValue: dom?.value ?? null,
    domUnit: dom?.unit ?? null,
    storeStatus: store?.status ?? null,
    storeBalance0: store?.balance0 ?? null,
    storeProposed0: store?.proposed0 ?? null,
    storeFeesOwed: store?.feesOwed ?? null,
  };
}

// ── reattach → joined shell (shared by the reattach + accept specs) ────────────

/** Texts of every rendered `.network-card` (shadow-piercing) — the "is the joined
 * network present?" probe that distinguishes a reattach from a first-launch empty
 * dashboard, and diagnostics for the MODEL GATE. */
export async function networkCardTexts(): Promise<string[]> {
  return browser.execute(() => {
    const walk = function* (root: Document | ShadowRoot): Generator<Element> {
      for (const el of root.querySelectorAll("*")) {
        yield el;
        if ((el as HTMLElement).shadowRoot) yield* walk((el as HTMLElement).shadowRoot!);
      }
    };
    const out: string[] = [];
    for (const el of walk(document)) {
      if (el.classList && el.classList.contains("network-card")) {
        out.push((el.textContent || "").replace(/\s+/g, " ").trim());
      }
    }
    return out;
  });
}

/** Click the `.network-card` whose text includes `needle` (name or DNA). Clicking
 * the card div fires its @click → `open-network` → the app enters that network. */
export async function clickNetworkCard(needle: string): Promise<boolean> {
  return browser.execute((n: string) => {
    const walk = function* (root: Document | ShadowRoot): Generator<Element> {
      for (const el of root.querySelectorAll("*")) {
        yield el;
        if ((el as HTMLElement).shadowRoot) yield* walk((el as HTMLElement).shadowRoot!);
      }
    };
    for (const el of walk(document)) {
      if (
        el.classList &&
        el.classList.contains("network-card") &&
        !el.classList.contains("disabled") &&
        (el.textContent || "").includes(n)
      ) {
        (el as HTMLElement).click();
        return true;
      }
    }
    return false;
  }, needle);
}

export interface ReattachOpts {
  password: string;
  /** Network display name to match on the joined home-dashboard card. */
  networkName: string;
  /** DNA hash the card may also carry (fallback match). */
  expectDna: string;
  /** snap() beat prefix, e.g. "a2-reattach" / "a2-accept". */
  snapPrefix: string;
}

/**
 * Relaunch landing → joined `unyt-app-shell`, the proven Phase-1 reattach path:
 * unlock lair → the runtime boots to the joined HOME dashboard (viewMode "home",
 * app-element.ts:1622) showing the persisted network card (NOT a re-join) → click
 * that card → app-shell. Throws loudly if a re-join surface (<joining-view>) appears or
 * the persisted card never renders.
 *
 * Rides the direct-mode OS-window recreate (boot + dashboard→network switch) via
 * reattachToNewestWindow. Snaps `${snapPrefix}-lair-prompt` / `-joined-dashboard`.
 */
export async function reattachToJoinedShell(opts: ReattachOpts): Promise<void> {
  const { password, networkName, expectDna, snapPrefix } = opts;

  await browser.waitUntil(
    async () => {
      try {
        return (
          (await deepExistsTag("lair-password-prompt")) ||
          (await deepHasTestid("unyt-home-dashboard")) ||
          (await deepHasTestid("unyt-app-shell"))
        );
      } catch (e) {
        if (String((e as Error)?.message ?? e).includes("no such window")) {
          await reattachToNewestWindow();
          return false;
        }
        throw e;
      }
    },
    { timeout: 180_000, interval: 2_000, timeoutMsg: "nothing rendered on relaunch" }
  );

  if (await deepExistsTag("lair-password-prompt")) {
    await snap(`${snapPrefix}-lair-prompt`);
    await deepSetProp("lair-password-prompt", "_showPasswordInput", true);
    await browser.pause(400);
    await unlockLair(password);
  }

  let sawRejoin = "";
  await browser.waitUntil(
    async () => {
      try {
        if (await deepHasTestid("unyt-app-shell")) return true;
        if (await deepHasTestid("unyt-home-dashboard")) return true;
        if (await deepExistsTag("joining-view")) {
          sawRejoin = "joining-view";
          return true;
        }
        return false;
      } catch (e) {
        if (String((e as Error)?.message ?? e).includes("no such window")) {
          await reattachToNewestWindow();
          return false;
        }
        throw e;
      }
    },
    { timeout: 300_000, interval: 3_000, timeoutMsg: "relaunch never reached the joined dashboard" }
  );
  await reattachToNewestWindow();

  if (sawRejoin) {
    await snap(`${snapPrefix}-REJOIN-REGRESSION`);
    throw new Error(`silent reattach FAILED: a re-join surface appeared (${sawRejoin})`);
  }

  if (!(await deepHasTestid("unyt-app-shell"))) {
    let cards: string[] = [];
    await browser.waitUntil(
      async () => {
        cards = await networkCardTexts();
        return cards.some(t => t.includes(networkName) || t.includes(expectDna));
      },
      {
        timeout: 120_000,
        interval: 2_000,
        timeoutMsg: `joined network card ("${networkName}"/${expectDna}) never appeared — reattach did not persist the network`,
      }
    );
    console.log(`[${snapPrefix}] joined dashboard cards: ${JSON.stringify(cards)}`);
    await snap(`${snapPrefix}-joined-dashboard`);

    const needle = cards.some(t => t.includes(networkName)) ? networkName : expectDna;
    if (!(await clickNetworkCard(needle))) {
      throw new Error(`could not click the joined network card matching "${needle}"`);
    }
    await browser.waitUntil(
      async () => {
        try {
          return await deepHasTestid("unyt-app-shell");
        } catch (e) {
          if (String((e as Error)?.message ?? e).includes("no such window")) {
            await reattachToNewestWindow();
            return false;
          }
          throw e;
        }
      },
      { timeout: 180_000, interval: 3_000, timeoutMsg: "entering the joined network never reached unyt-app-shell" }
    );
    await reattachToNewestWindow();
  }
}
