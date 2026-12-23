/**
 * Shared WebdriverIO helpers for driving the real Unyt app through nested shadow
 * DOM (app-root → views → components are all closed-ish open shadow roots that
 * WebdriverIO's default `$` does not pierce). These run a self-contained shadow
 * walk inside the page via `browser.execute`.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const WALK = `function* walk(r){for(const e of r.querySelectorAll('*')){yield e; if(e.shadowRoot) yield* walk(e.shadowRoot);}}`;

// ── UI review gallery ─────────────────────────────────────────────────────────
// Specs declare their visual beats with `snap("w1-banner")`. With
// UNYT_UI_TEST_SHOTS=<dir> each beat saves a numbered screenshot of the real
// app: a reviewable gallery of every UI state the spec drives through.
// Without the env var snap() is a no-op, so CI pays nothing. This is the
// standing pattern for reviewing UI work: build → spec with beats → run with
// shots → review the gallery.

const SHOTS_DIR = process.env.UNYT_UI_TEST_SHOTS || "";
let shotCounter = 0;

/** Save a numbered screenshot of the current app state (no-op unless
 * UNYT_UI_TEST_SHOTS is set). `name` should read as a journey beat,
 * e.g. "w4-checking-substituted". */
export async function snap(name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(
    SHOTS_DIR,
    `${String(++shotCounter).padStart(2, "0")}-${name}.png`,
  );
  await browser.saveScreenshot(file);
  console.log(`[snap] ${file}`);
}

/** True when the run is producing the review gallery. Specs may stretch
 * scripted timings so transient states (spinners, substitutions) hold still
 * long enough to capture deterministically. */
export function shotsEnabled(): boolean {
  return SHOTS_DIR !== "";
}

/** Every URL the app sent to the browser this session, one per line. */
export function openedUrls(): string {
  const file = process.env.UNYT_UI_TEST_OPENED_URLS ?? "";
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

// Only mock builds record Content-Security-Policy refusals (index.ts), so the real-conductor
// runs check nothing here.
afterEach(async function () {
  if (!process.env.UNYT_MOCK_RUNTIME) return;
  const refusals: string[] | null = await browser.execute(
    () => (window as any).__unytCspRefusals?.splice(0) ?? null,
  );
  if (refusals === null) {
    throw new Error("This page records no Content-Security-Policy refusals: not a mock build?");
  }
  if (refusals.length > 0) {
    throw new Error(`Content-Security-Policy refused:\n${refusals.join("\n")}`);
  }
});

/** Does any element with this tag exist, piercing shadow roots? */
export async function deepExistsTag(tag: string): Promise<boolean> {
  return browser.execute(
    new Function(
      "tag",
      `${WALK} for(const e of walk(document)){if(e.tagName.toLowerCase()===tag)return true;}return false;`,
    ) as any,
    tag,
  );
}

/** Click the first button-like element whose text includes `text` (shadow-piercing). */
export async function deepClickText(text: string): Promise<boolean> {
  return browser.execute(
    new Function(
      "text",
      `${WALK} for(const e of walk(document)){const t=e.tagName.toLowerCase();const clickable=t==='button'||t==='sl-button'||(e.classList&&e.classList.contains('action-btn'))||e.getAttribute('role')==='button';if(clickable&&(e.textContent||'').trim().includes(text)){e.click();return true;}}return false;`,
    ) as any,
    text,
  );
}

/** Read a property off the first element with this tag (shadow-piercing). The
 * value must be JSON-serializable (strings/booleans/numbers) to cross `execute`. */
export async function deepGetProp(tag: string, prop: string): Promise<any> {
  return browser.execute(
    new Function(
      "tag",
      "prop",
      `${WALK} for(const e of walk(document)){if(e.tagName.toLowerCase()===tag){return e[prop];}}return undefined;`,
    ) as any,
    tag,
    prop,
  );
}

/** Set a property on the first element with this tag (e.g. a Lit @state, for test setup). */
export async function deepSetProp(
  tag: string,
  prop: string,
  val: unknown,
): Promise<boolean> {
  return browser.execute(
    new Function(
      "tag",
      "prop",
      "val",
      `${WALK} for(const e of walk(document)){if(e.tagName.toLowerCase()===tag){e[prop]=val;return true;}}return false;`,
    ) as any,
    tag,
    prop,
    val,
  );
}

/** Drive the hashbang router to `route` and wait for `app-root.currentRoute` to land. */
export async function navigateTo(route: string): Promise<void> {
  await browser.execute((r: string) => {
    window.location.hash = `#!/${r}`;
  }, route);
  await browser.waitUntil(
    async () => (await deepGetProp("app-root", "currentRoute")) === route,
    {
      timeout: 20_000,
      interval: 500,
      timeoutMsg: `app-root never routed to "${route}"`,
    },
  );
}

/** The UI-Mode switcher's buttons, in the order settings-dialog renders them (enum order).
 * The labels are localized, so the index is the stable handle. */
export const UI_MODE = { Basic: 0, Advanced: 1, Developer: 2, Prototype: 3 } as const;
export type UiModeName = keyof typeof UI_MODE;

/** Switch the app's UI mode through the REAL Settings switcher (writes the agent-settings
 * DB and propagates through the store signal app-root reads, no back door). Opens the
 * settings dialog via the nav button if it isn't already open; returns once
 * `app-root.uiMode` is `mode` AND that value is durably persisted. */
export async function setUiMode(mode: UiModeName): Promise<void> {
  const target = UI_MODE[mode];
  if (!(await deepGetProp("settings-dialog", "isOpen"))) {
    if (!(await deepClickCssInHost("navigation-bar", ".settings-button"))) {
      throw new Error("setUiMode: nav settings button not found");
    }
    await browser.waitUntil(
      async () => Boolean(await deepGetProp("settings-dialog", "isOpen")),
      {
        timeout: 20_000,
        interval: 500,
        timeoutMsg: "settings-dialog never opened",
      },
    );
  }
  // The UI-Mode switcher lives in the Preferences "Modes" accordion, which only
  // renders once prototypeAccessGranted is set (normally the 6×-Ctrl easter egg).
  await deepSetProp("settings-dialog", "prototypeAccessGranted", true);
  await deepSetProp("settings-dialog", "_activeTab", "preferences");

  // The accordion and switcher render a beat after `prototypeAccessGranted` / `_activeTab` are set,
  // and a click dispatched while the `sl-button` is still upgrading is a silent no-op: the button
  // exists, the click "succeeds", and the handler never runs. Clicking is idempotent, so retry every
  // tick and settle only on the dialog's own `uiMode`, which `_setUiMode` assigns synchronously
  // before awaiting the DB write.
  let observedMode: unknown = null;
  try {
    await browser.waitUntil(
      async () => {
        observedMode = await browser.execute(
          new Function(
            "target",
            `${WALK} for(const e of walk(document)){if(e.tagName.toLowerCase()==='settings-dialog'){if(Number(e.uiMode)===target)return target;e.prototypeAccessGranted=true;e._activeTab='preferences';if(e.requestUpdate)e.requestUpdate();const sr=e.shadowRoot||e;sr.querySelectorAll('sl-details').forEach(d=>{d.open=true;});const grp=sr.querySelector('sl-button-group[label="UI Mode"]');if(!grp)return null;const btns=Array.from(grp.querySelectorAll('sl-button'));const btn=btns[target];if(!btn)return null;btn.click();return Number(e.uiMode);}}return null;`,
          ) as any,
          target,
        );
        // `null` is the switcher not having rendered, and Number(null) is 0, which is Basic.
        return observedMode !== null && Number(observedMode) === target;
      },
      {
        timeout: 30_000,
        interval: 500,
        timeoutMsg: `settling on ${mode} UI mode`,
      },
    );
  } catch {
    // Report what we actually landed on: `null` = the switcher never rendered; any other number = the
    // index is no longer this mode (the button order changed). Fail loudly rather than pass on a wrong mode.
    throw new Error(
      `setUiMode: uiMode never reached ${mode} (${target}); last observed ${String(observedMode)}`,
    );
  }

  await deepSetProp("settings-dialog", "isOpen", false);
  await browser.waitUntil(
    async () => Number(await deepGetProp("app-root", "uiMode")) === target,
    {
      timeout: 30_000,
      interval: 1_000,
      timeoutMsg: `app-root.uiMode never reached ${mode} (${target})`,
    },
  );
}

/** Call a method on the first element with this tag (shadow-piercing). The argument
 * and return value must be JSON-serializable to cross `execute`. */
export async function deepCallMethod(
  tag: string,
  method: string,
  arg?: unknown,
): Promise<any> {
  return browser.execute(
    new Function(
      "tag",
      "method",
      "arg",
      `${WALK} for(const e of walk(document)){if(e.tagName.toLowerCase()===tag&&typeof e[method]==='function'){return e[method](arg);}}return undefined;`,
    ) as any,
    tag,
    method,
    arg,
  );
}

/** Opens the pay or request form through <transactions-view>'s `openLink`, the call an app link
 * ends in. A row names its unit by its exact symbol. Returns "opened", or why the form did not
 * open. */
export async function openFilledForm(
  form: "pay" | "request",
  fill: { to?: string; memo?: string; rows: { amount: string; unit: string }[] },
): Promise<string> {
  return browser.execute(
    new Function(
      "form",
      "fill",
      `${WALK} for(const view of walk(document)){if(view.tagName.toLowerCase()!=='transactions-view')continue;` +
        `const units=view.unytStore?.globalUnits?.get();if(units?.status!=='completed')return 'units not loaded';` +
        `const rows=[];for(const row of fill.rows){const unit=units.value.find(u=>u.unit_symbol===row.unit);` +
        `if(!unit)return 'no unit '+row.unit;rows.push({amount:row.amount,unit});}` +
        `return view.openLink({form,prefill:{...fill,rows}});}return 'no transactions-view';`,
    ) as any,
    form,
    fill,
  );
}

export async function payFormFill() {
  const rows = ((await deepGetProp("transfer-credits", "transfers")) ?? []) as {
    amount: string;
    unit: { unit_symbol: string } | null;
  }[];
  return {
    mode: await deepGetProp("transfer-credits", "transactionMode"),
    to: await deepGetProp("transfer-credits", "counterparty"),
    memo: await deepGetProp("transfer-credits", "note"),
    rows: rows.map(row => `${row.amount} ${row.unit?.unit_symbol}`),
    fromLink: await deepGetProp("transfer-credits", "_fromLink"),
  };
}

export async function toastsSaying(text: string): Promise<number> {
  return browser.execute(
    new Function(
      "text",
      `${WALK} let n=0;for(const e of walk(document)){if(e.tagName.toLowerCase()==='sl-alert'&&(e.textContent||'').includes(text))n++;}return n;`,
    ) as any,
    text,
  );
}

export async function waitForToast(text: string): Promise<void> {
  await browser.waitUntil(async () => (await toastsSaying(text)) > 0, {
    timeout: 15_000,
    interval: 250,
    timeoutMsg: `toast "${text}" never appeared`,
  });
}

export async function closeAllModals(): Promise<void> {
  await deepCallMethod("transactions-view", "_handleDialogClose");
  await browser.pause(350);
}

/** Every modal host renders while closed, so this waits for its `isOpen` and for `minEls`
 * elements in its shadow root. The pause lets the dialog's open transition finish. */
export async function waitModalOpen(tag: string, minEls = 5): Promise<void> {
  await browser.waitUntil(
    async () =>
      (await deepGetProp(tag, "isOpen")) === true &&
      (await deepDescendantCount(tag)) >= minEls,
    {
      timeout: 20_000,
      interval: 250,
      timeoutMsg: `<${tag}> never opened (isOpen=true) with rendered content`,
    },
  );
  await browser.pause(400);
}

/** A form a link filled takes a click only after one unbroken second in a focused, visible
 * window. This waits half a second more. */
export const LINK_FORM_ARMS_MS = 1_500;

const appConfig = JSON.parse(
  readFileSync(path.resolve(__dirname, "..", "..", "src-tauri", "tauri.conf.json"), "utf8"),
);

/** The DNA hash the mock runtime gives every network. */
const MOCK_NETWORK = "uhC0kAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB";

export function appLink(action: string, values: [string, string][]): string {
  const scheme = appConfig.plugins["deep-link"].desktop.schemes[0];
  const query = values.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("&");
  return `${scheme}://${MOCK_NETWORK}/${action}?${query}`;
}

let busAddress: Promise<string> | undefined;

/** The single-instance plugin finds a running app on the session bus. A bus of the run's own
 * keeps it from finding a Unyt Dev the user already runs, and exists where the run has no
 * session bus. Its config is written here, since the nix shell's `dbus-daemon --session` reads
 * /etc/dbus-1/session.conf, which a host can lack. */
function ownBus(): Promise<string> {
  busAddress ??= new Promise((resolve, reject) => {
    const sandbox = process.env.UNYT_UI_TEST_SANDBOX!;
    const config = path.join(sandbox, "bus.conf");
    writeFileSync(
      config,
      `<busconfig><type>session</type><listen>unix:path=${path.join(sandbox, "bus")}</listen>` +
        `<auth>EXTERNAL</auth><policy context="default"><allow send_destination="*" eavesdrop="true"/>` +
        `<allow eavesdrop="true"/><allow own="*"/></policy></busconfig>`,
    );
    const daemon = spawn(
      "dbus-daemon",
      ["--nofork", "--print-address=1", `--config-file=${config}`],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    process.once("exit", () => daemon.kill());
    daemon.once("error", reject);
    daemon.once("exit", code => reject(new Error(`dbus-daemon quit with ${code}`)));
    daemon.stdout!.once("data", address => resolve(String(address).trim()));
  });
  return busAddress;
}

/** Starts the app in a new WebDriver session with `args` as its arguments and the
 * single-instance plugin on, which a non-empty `AGENT_ID` turns off. tauri-driver gives the app
 * its own environment, so a script sets this one. `env` adds to it. */
export async function launchWith(args: string[], env: Record<string, string> = {}): Promise<void> {
  const launcher = path.join(process.env.UNYT_UI_TEST_SANDBOX!, "bin", "unyt-as-installed");
  const exports = { ...env, DBUS_SESSION_BUS_ADDRESS: await ownBus() };
  writeFileSync(
    launcher,
    "#!/bin/sh\nunset AGENT_ID\n" +
      Object.entries(exports)
        .map(([name, value]) => `export ${name}='${value}'\n`)
        .join("") +
      `exec '${process.env.UNYT_UI_TEST_APP}' "$@"\n`,
    { mode: 0o755 },
  );
  await browser.reloadSession({
    "tauri:options": { application: launcher, args },
  } as WebdriverIO.Capabilities);
}

/** Starts a second app with `link` as its only argument, as the system does for a link while
 * the app runs. Resolves with its exit code once it quits. The single-instance plugin exits 0
 * once it finds a running app, whether or not its handover arrived. */
export async function launchAgain(link: string): Promise<number | null> {
  const { AGENT_ID: _, ...env } = process.env;
  const second = spawn(process.env.UNYT_UI_TEST_APP!, [link], {
    env: { ...env, DBUS_SESSION_BUS_ADDRESS: await ownBus() },
    stdio: "inherit",
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      second.kill();
      reject(new Error("the second app never quit, so it found no running app"));
    }, 60_000);
    second.once("error", reject);
    second.once("exit", code => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

/** How many times the app's log says it held a link to `action` on the mock network. */
export function linksHeld(action: string): number {
  const logs = path.join(process.env.UNYT_UI_TEST_SANDBOX!, "data", appConfig.identifier, "logs");
  const line = `Holding a link to ${action} on ${MOCK_NETWORK}`;
  return readdirSync(logs).reduce(
    (count, file) => count + readFileSync(path.join(logs, file), "utf8").split(line).length - 1,
    0,
  );
}

/** The app that holds the single-instance lock on the run's own bus, by its pid and its
 * arguments after the binary, or null while no app holds it. */
export async function lockHolder(): Promise<{ pid: number; args: string[] } | null> {
  const reply = spawnSync(
    "dbus-send",
    [
      `--bus=${await ownBus()}`,
      "--print-reply",
      "--dest=org.freedesktop.DBus",
      "/org/freedesktop/DBus",
      "org.freedesktop.DBus.GetConnectionUnixProcessID",
      `string:${appConfig.identifier}.SingleInstance`,
    ],
    { encoding: "utf8" },
  );
  const pid = Number(/uint32 (\d+)/.exec(reply.stdout)?.[1]);
  if (!pid) return null;
  const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").slice(1, -1);
  return { pid, args };
}

/** The mock scenario this launch is actually running (`UNYT_MOCK_SCENARIO` -> Rust ->
 * `window.__unytMockScenarioActive`). One mock binary serves every scenario, so a
 * scenario-specific spec reads this and skips itself under any other. */
export async function activeScenario(): Promise<string> {
  return browser.execute(() => (window as any).__unytMockScenarioActive ?? "");
}

/** Does any text node (shadow-piercing) contain `text`? */
export async function deepHasText(text: string): Promise<boolean> {
  // Whitespace-normalized: lit templates hard-wrap long sentences in source
  // (prettier), so the raw textContent can carry a newline mid-phrase.
  return browser.execute(
    new Function(
      "text",
      `${WALK} const norm=(s)=>s.replace(/\\s+/g,' '); const needle=norm(text);
       for(const e of walk(document)){if(norm(e.textContent||'').includes(needle))return true;}return false;`,
    ) as any,
    text,
  );
}

/** All `data-testid` values present, shadow-piercing (diagnostics). */
export async function deepTestids(): Promise<string[]> {
  return browser.execute(
    new Function(
      `${WALK} const s=new Set(); for(const e of walk(document)){const t=e.getAttribute&&e.getAttribute('data-testid'); if(t)s.add(t);} return Array.from(s);`,
    ) as any,
  );
}

/** Re-attach the WebDriver session to the newest window. Direct mode recreates the
 * `main` OS window exactly ONCE, at boot (`ensure_main_window` replacing a
 * pre-existing `main`); every later app switch (`open_network` / `open_dashboard`)
 * rebinds that SAME window in place and never touches it (`rebind_window`: "the
 * WebDriver session and window state survive, and there is no boot flash").
 * The boot replace can still leave the session with zero windows for a beat, so
 * this retries getWindowHandles/switchToWindow for a few seconds rather than
 * giving up on the first miss. Returns false if no live window turns up. */
export async function reattachToNewestWindow(): Promise<boolean> {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const handles = await browser.getWindowHandles();
      if (handles.length) {
        const newest = handles[handles.length - 1];
        const current = await browser.getWindowHandle().catch(() => null);
        if (current !== newest) await browser.switchToWindow(newest);
        return true;
      }
    } catch {
      /* session momentarily has no window — keep waiting */
    }
    await browser.pause(500);
  }
  return false;
}

/** Wait until an element with `tag` exists. Boot is conductor-bound and slow on a
 * box with no route to the public iroh relay. Tune it via UNYT_UI_TEST_BOOT_TIMEOUT_MS.
 * Resilient to the direct-mode window recreate: a "no such window" mid-wait means
 * the OS window was rebuilt, so re-attach to the newest handle and keep polling. */
export async function waitForTag(
  tag: string,
  timeoutMs?: number,
): Promise<void> {
  const timeout =
    timeoutMs ?? (Number(process.env.UNYT_UI_TEST_BOOT_TIMEOUT_MS) || 240_000);
  await browser.waitUntil(
    async () => {
      try {
        return await deepExistsTag(tag);
      } catch (e) {
        if (String((e as Error)?.message ?? e).includes("no such window")) {
          await reattachToNewestWindow();
          return false;
        }
        throw e;
      }
    },
    {
      timeout,
      interval: 3_000,
      timeoutMsg: `<${tag}> not found within ${timeout}ms`,
    },
  );
}

/** Click the first element matching CSS `selector` inside the shadow root of the
 * first `hostTag`. Disambiguates buttons whose text collides across components
 * (e.g. the dashboard's "Create Network" reveal vs the dialog's submit). */
export async function deepClickCssInHost(
  hostTag: string,
  selector: string,
): Promise<boolean> {
  return browser.execute(
    new Function(
      "hostTag",
      "selector",
      `${WALK} for(const e of walk(document)){if(e.tagName.toLowerCase()===hostTag){const root=e.shadowRoot||e;const t=root.querySelector(selector);if(t){t.click();return true;}return false;}}return false;`,
    ) as any,
    hostTag,
    selector,
  );
}

/** Does any element matching CSS `selector` exist inside the shadow root of the
 * first `hostTag`? The scoped sibling of `deepExistsTag`: use it when the same
 * tag can legitimately exist elsewhere in the document (e.g. "did THIS modal
 * render its inline <error-message>", not "is there an error-message anywhere"). */
export async function deepExistsCssInHost(
  hostTag: string,
  selector: string,
): Promise<boolean> {
  return browser.execute(
    new Function(
      "hostTag",
      "selector",
      `${WALK} for(const e of walk(document)){if(e.tagName.toLowerCase()===hostTag){const root=e.shadowRoot||e;return !!root.querySelector(selector);}}return false;`,
    ) as any,
    hostTag,
    selector,
  );
}

/** Fill the field matching CSS `selector` inside the first `hostTag`'s shadow root, with the
 * `input` and `sl-input` events typing raises. */
export async function deepFillCssInHost(
  hostTag: string,
  selector: string,
  value: string,
): Promise<boolean> {
  return browser.execute(
    new Function(
      "hostTag",
      "selector",
      "value",
      `${WALK} for(const e of walk(document)){if(e.tagName.toLowerCase()===hostTag){const field=(e.shadowRoot||e).querySelector(selector);if(!field)return false;field.value=value;for(const type of ['input','sl-input'])field.dispatchEvent(new Event(type,{bubbles:true,composed:true}));return true;}}return false;`,
    ) as any,
    hostTag,
    selector,
    value,
  );
}

/** The text of every element matching CSS `selector` inside the first `hostTag`'s shadow
 * root, whitespace-normalized. Use it where a document-wide text search would be satisfied
 * by the same string rendered somewhere else on screen. */
export async function deepTextsInHost(
  hostTag: string,
  selector: string,
): Promise<string[]> {
  return browser.execute(
    new Function(
      "hostTag",
      "selector",
      `${WALK} for(const e of walk(document)){if(e.tagName.toLowerCase()===hostTag){const root=e.shadowRoot||e;return Array.from(root.querySelectorAll(selector)).map(n=>(n.textContent||'').replace(/\\s+/g,' ').trim());}}return [];`,
    ) as any,
    hostTag,
    selector,
  );
}

/** Has the `sl-icon` matching `selector` inside `hostTag` actually resolved a graphic?
 * Shoelace fetches the registered URL and paints the SVG into the icon's own shadow root,
 * leaving it empty on a 404, so the element existing proves nothing about what is drawn. */
export async function deepIconResolved(
  hostTag: string,
  selector: string,
): Promise<boolean> {
  return browser.execute(
    new Function(
      "hostTag",
      "selector",
      `${WALK} for(const e of walk(document)){if(e.tagName.toLowerCase()===hostTag){const root=e.shadowRoot||e;const icon=root.querySelector(selector);return !!(icon&&icon.shadowRoot&&icon.shadowRoot.querySelector('svg'));}}return false;`,
    ) as any,
    hostTag,
    selector,
  );
}

/** Scroll the first `tag` into view (shadow-piercing), so a shot carries it whole. */
export async function deepScrollIntoView(
  tag: string,
  block: ScrollLogicalPosition = "end",
): Promise<boolean> {
  return browser.execute(
    new Function(
      "tag",
      "block",
      `${WALK} for(const e of walk(document)){if(e.tagName.toLowerCase()===tag){e.scrollIntoView({block:block});return true;}}return false;`,
    ) as any,
    tag,
    block,
  );
}

/** Dispatch a CustomEvent on the `index`-th `<tag>` found under `hostTag` (both shadow-
 * piercing). The scoped sibling of a document-wide dispatch: use it when the same tag
 * legitimately renders inside more than one open modal. */
export async function deepDispatchUnder(
  hostTag: string,
  tag: string,
  index: number,
  type: string,
  detail: unknown,
): Promise<boolean> {
  return browser.execute(
    new Function(
      "hostTag",
      "tag",
      "index",
      "type",
      "detail",
      `${WALK} for(const h of walk(document)){if(h.tagName.toLowerCase()===hostTag){const matches=[];for(const e of walk(h.shadowRoot||h)){if(e.tagName.toLowerCase()===tag)matches.push(e);}const target=matches[index];if(!target)return false;target.dispatchEvent(new CustomEvent(type,{detail:detail}));return true;}}return false;`,
    ) as any,
    hostTag,
    tag,
    index,
    type,
    detail,
  );
}

/** Click the first element carrying this `data-testid` (shadow-piercing). */
export async function deepClickTestid(testid: string): Promise<boolean> {
  return browser.execute(
    new Function(
      "id",
      `${WALK} for(const e of walk(document)){if(e.getAttribute&&e.getAttribute('data-testid')===id){e.click();return true;}}return false;`,
    ) as any,
    testid,
  );
}

/** Does any element carry this `data-testid` (shadow-piercing)? */
export async function deepHasTestid(testid: string): Promise<boolean> {
  return browser.execute(
    new Function(
      "id",
      `${WALK} for(const e of walk(document)){if(e.getAttribute&&e.getAttribute('data-testid')===id)return true;}return false;`,
    ) as any,
    testid,
  );
}

/** Count of shadow-piercing descendants under the first element with `tag`, a richness
 * probe: a real rendered view has many; a blanked/host-only (or crashed-render) one ~0. */
export async function deepDescendantCount(tag: string): Promise<number> {
  return browser.execute(
    new Function(
      "tag",
      `${WALK} for(const e of walk(document)){if(e.tagName.toLowerCase()===tag){return (e.shadowRoot||e).querySelectorAll('*').length;}}return 0;`,
    ) as any,
    tag,
  );
}

/** Wait until an element with `data-testid` exists (shadow-piercing). */
export async function waitForTestid(
  testid: string,
  timeoutMs?: number,
): Promise<void> {
  const timeout =
    timeoutMs ?? (Number(process.env.UNYT_UI_TEST_BOOT_TIMEOUT_MS) || 240_000);
  await browser.waitUntil(async () => deepHasTestid(testid), {
    timeout,
    interval: 2_000,
    timeoutMsg: `[data-testid=${testid}] not found within ${timeout}ms`,
  });
}

/** Wait until any text node (shadow-piercing) contains `text`. */
export async function waitForText(
  text: string,
  timeoutMs = 60_000,
): Promise<void> {
  await browser.waitUntil(async () => deepHasText(text), {
    timeout: timeoutMs,
    interval: 1_000,
    timeoutMsg: `text "${text}" not found within ${timeoutMs}ms`,
  });
}

/**
 * Click the first element matching CSS `selector` (anywhere, shadow-piercing) whose
 * trimmed text *exactly* equals `text`. Unlike `deepClickText`, this matches ANY
 * element: the nav tabs are plain `<div class="tab">` (not button-like), so the
 * button-only `deepClickText` walks right past them. Exact match avoids the
 * "Home"/"History" prefix collision and the "Networks" substring issues.
 */
export async function deepClickExactText(
  text: string,
  selector = "*",
): Promise<boolean> {
  return browser.execute(
    new Function(
      "text",
      "selector",
      `${WALK} for(const e of walk(document)){if(e.matches&&e.matches(selector)){const own=Array.from(e.childNodes).filter(n=>n.nodeType===3).map(n=>n.textContent).join('').trim(); if(own===text){e.click();return true;}}}return false;`,
    ) as any,
    text,
    selector,
  );
}

/** Assert this is a VITE_MOCK_CONDUCTOR=1 build. The mocked-* specs are meaningless
 * against the real binary (they'd hang on the real progenitor library commit), and the
 * two builds share one binary path, so fail fast with a clear message if the
 * wrong one is built. connection-service sets `window.__UNYT_MOCK__` eagerly under the flag. */
export async function assertMockBuild(): Promise<void> {
  // The marker is set when the app's entry bundle evaluates (shortly after launch), which
  // can be after the spec's first line, so POLL rather than checking once.
  let isMock = false;
  try {
    await browser.waitUntil(
      async () => {
        isMock = await browser.execute(
          () => (window as any).__UNYT_MOCK__ === true,
        );
        return isMock;
      },
      { timeout: 30_000, interval: 500 },
    );
  } catch {
    /* timed out → marker never appeared → not a mock build */
  }
  if (!isMock) {
    throw new Error(
      "These specs require a VITE_MOCK_CONDUCTOR=1 build (window.__UNYT_MOCK__ never set). " +
        "Rebuild with the mock flag + `cargo clean --manifest-path src-tauri/Cargo.toml -p unyt-app`. See tauri-ui-tests/README.md § Mocked conductor mode.",
    );
  }
}

/** Assert this is a REAL-conductor build (NOT VITE_MOCK_CONDUCTOR). A smoke spec run
 * against a mock binary passes without proving what it is for, so fail fast instead.
 * Polls briefly so a mock build's (slightly delayed) marker is still caught. */
export async function assertRealBuild(): Promise<void> {
  let isMock = false;
  try {
    await browser.waitUntil(
      async () => {
        isMock = await browser.execute(
          () => (window as any).__UNYT_MOCK__ === true,
        );
        return isMock;
      },
      { timeout: 8_000, interval: 500 },
    );
  } catch {
    /* stayed unset for 8s → genuinely a real build */
  }
  if (isMock) {
    throw new Error(
      "This smoke spec must run against a REAL (non-mock) build, but " +
        "window.__UNYT_MOCK__ is set. Rebuild WITHOUT VITE_MOCK_CONDUCTOR=1.",
    );
  }
}

// ---------------------------------------------------------------------------
// Migration-mock state control, shared by the mocked-* specs. One home: the
// copies these replaced had already diverged (one spec lost the reload-needed
// return and shipped a before() that could boot against a stale snapshot).
// ---------------------------------------------------------------------------

/** Patch the gated migration-service mock's control flags (read by mock-conductor). */
export async function setMigrationControl(
  patch: Record<string, unknown>,
): Promise<void> {
  await browser.execute((p) => {
    (window as any).__unytMockMigration = {
      ...((window as any).__unytMockMigration || {}),
      ...p,
    };
  }, patch);
}

/** The migration lock AND the opt-in mock persistence live in the webview's
 * localStorage, which outlives a spec file (the WebKit profile is shared across
 * the run, and across runs when the agent id is pinned). The close journey sets
 * both deliberately; specs clear them on exit (so later specs don't boot locked)
 * and on entry (a crashed previous run's leftovers). Returns whether mock-state
 * leftovers existed: the mock restores its snapshot at module load, so when this
 * returns true the caller MUST reload the page: deleting the keys alone leaves
 * the restored state live in memory. */
export async function clearMigrationState(): Promise<boolean> {
  return browser.execute(() => {
    const hadMockState =
      localStorage.getItem("__unytMockConductorState") !== null ||
      localStorage.getItem("__unytMockPersist") !== null;
    for (const key of [
      "unyt_migration_summary",
      "unyt_migrated_networks",
      "__unytMockConductorState",
      "__unytMockPersist",
      "__unytMockActiveApp",
    ]) {
      localStorage.removeItem(key);
    }
    // The lock's started/closed signals are lineage-scoped (`unyt_migration_started:<major.minor>`, etc.),
    // so clear by PREFIX to catch both the scoped keys and any legacy unscoped variant.
    for (const key of Object.keys(localStorage)) {
      if (
        key.startsWith("unyt_migration_started") ||
        key.startsWith("unyt_migration_closed_networks")
      ) {
        localStorage.removeItem(key);
      }
    }
    return hadMockState;
  });
}

// ---------------------------------------------------------------------------
// bootToAppShell: the create-network → 8-step global-init wizard → app-shell
// journey, factored out of mocked-full-journey.test.ts so every in-shell spec can
// reuse it. Only meaningful against a VITE_MOCK_CONDUCTOR=1 build (the wizard's
// zome calls resolve instantly from the in-memory mock), and against a fresh
// agent (so the app is the progenitor and the wizard auto-opens).
// ---------------------------------------------------------------------------

const WIZARD_PRIMARY = '.button-group sl-button[variant="primary"]';

/** Read a prop off the OPEN <global-init-wizard> (isOpen===true). The app mounts up to
 * three instances (app-element, connection-status, global-display); only the app-element
 * one is open during onboarding, so target by isOpen, never the first-in-DOM, whose
 * footer/state belong to a different, closed wizard. */
export async function openWizardProp(prop: string): Promise<any> {
  return browser.execute(
    new Function(
      "prop",
      `${WALK} for(const e of walk(document)){if(e.tagName.toLowerCase()==='global-init-wizard'&&e.isOpen===true){return e[prop];}}return undefined;`,
    ) as any,
    prop,
  );
}

/** Click the footer primary button inside the OPEN <global-init-wizard>'s shadow root. */
export async function clickOpenWizardPrimary(): Promise<boolean> {
  return browser.execute(
    new Function(
      `${WALK} for(const e of walk(document)){if(e.tagName.toLowerCase()==='global-init-wizard'&&e.isOpen===true){const t=(e.shadowRoot||e).querySelector('${WIZARD_PRIMARY}');if(t){t.click();return true;}return false;}}return false;`,
    ) as any,
  );
}

/** True while the OPEN wizard is loading/committing and its footer button is disabled.
 * Mirrors the wizard's isStepLoading (checkingLibrary | libraryLoading | loadingDefaults
 * | loadingAgreements | isSubmitting) so we never spam-click a disabled button. */
async function wizardBusy(): Promise<boolean> {
  return (
    Boolean(await openWizardProp("checkingLibrary")) ||
    Boolean(await openWizardProp("libraryLoading")) ||
    Boolean(await openWizardProp("loadingDefaults")) ||
    Boolean(await openWizardProp("loadingAgreements")) ||
    Boolean(await openWizardProp("isSubmitting"))
  );
}

/** Click the OPEN wizard's footer primary once, re-click only every 8s while idle, until
 * its `currentStep` moves off `fromStep`. */
async function advanceWizardFrom(
  fromStep: string,
  timeoutMs: number,
): Promise<void> {
  let lastClick = 0;
  await clickOpenWizardPrimary();
  lastClick = Date.now();
  await browser.waitUntil(
    async () => {
      if ((await openWizardProp("currentStep")) !== fromStep) return true;
      if (!(await wizardBusy()) && Date.now() - lastClick > 8_000) {
        await clickOpenWizardPrimary();
        lastClick = Date.now();
      }
      return false;
    },
    {
      timeout: timeoutMs,
      interval: 1_000,
      timeoutMsg: `wizard never advanced off "${fromStep}"`,
    },
  );
}

export async function openCreateNetworkDialog(): Promise<void> {
  await waitForTag("network-dashboard");
  await waitForTestid("unyt-first-launch");

  // Continue on "Your Agent Key" sets `_identityConfirmed`, which reveals the Welcome
  // create/join screen. Set it directly too: a stale onboarding episode can reset it
  // after the click.
  await deepClickText("Continue");
  await browser.pause(600);
  await deepSetProp("network-dashboard", "_identityConfirmed", true);
  await browser.pause(400);

  await deepSetProp("network-dashboard", "_showCreateButton", true);
  await browser.pause(300);
  if (!(await deepClickText("Create Network"))) {
    throw new Error("openCreateNetworkDialog: could not click 'Create Network'");
  }
  await waitForTag("network-create-dialog");
}

/** Stops once the global-init wizard auto-opens, so a spec can drive the wizard itself. */
export async function createNetworkUntilWizardOpen(): Promise<void> {
  await openCreateNetworkDialog();

  await browser.keys(["Control", "Shift", "l"]);
  await browser.pause(500);
  if (await deepHasText("Feature Coming Soon")) {
    await deepSetProp("network-create-dialog", "_unlocked", true);
    await browser.pause(300);
  }
  if (await deepHasText("Feature Coming Soon")) {
    throw new Error("createNetworkUntilWizardOpen: the Create Network dialog stayed locked");
  }
  await deepSetProp("network-create-dialog", "_name", `UI Test Net ${Date.now()}`);
  await browser.pause(200);
  if (
    !(await deepClickCssInHost("network-create-dialog", "button.btn.primary"))
  ) {
    throw new Error(
      "createNetworkUntilWizardOpen: could not submit the Create Network dialog",
    );
  }

  // Wizard auto-opens (progenitor-detection). Wait for an OPEN wizard with a step.
  await browser.waitUntil(
    async () => (await openWizardProp("currentStep")) != null,
    {
      timeout: 180_000,
      interval: 2_000,
      timeoutMsg: "global-init wizard never auto-opened",
    },
  );
}

/**
 * Drive a brand-new progenitor from first boot all the way into the in-app shell
 * (`data-testid="unyt-app-shell"`): create the network + auto-open the wizard
 * (createNetworkUntilWizardOpen), then step through all 8 steps → confirm → land in
 * shell.
 *
 * Pure side effect: leaves the app sitting on the default Home route, ready for
 * in-shell navigation. Idempotent-ish: if the shell is already rendered it returns
 * immediately (cheap re-entry guard for specs that call it after a partial nav).
 */
export async function bootToAppShell(): Promise<void> {
  if (await deepHasTestid("unyt-app-shell")) return;

  await createNetworkUntilWizardOpen();

  await completeGlobalInitWizard();
}

/**
 * Drive the already-open global-init wizard through all 8 progenitor steps → confirm →
 * Initialize, landing in the app shell (`data-testid="unyt-app-shell"`). Assumes the
 * wizard auto-opened at the "library" step (as after createNetworkUntilWizardOpen). Only
 * meaningful against a mock build (the zome calls resolve instantly).
 */
export async function completeGlobalInitWizard(): Promise<void> {
  // Drive every step, instant now that zome calls are mocked. Onboarding as the
  // progenitor, so the progenitor-only "migration" step (the GD migration-config surface,
  // valid when left blank) is present between "additional" and "confirmation".
  await advanceWizardFrom("library", 45_000);
  await advanceWizardFrom("units", 30_000);
  await advanceWizardFrom("dates", 30_000);
  await advanceWizardFrom("system-agreements", 30_000);
  await advanceWizardFrom("special-agents", 30_000);
  await advanceWizardFrom("lane-raves", 30_000);
  await advanceWizardFrom("additional", 30_000);
  await advanceWizardFrom("migration", 30_000);

  // Confirmation → Initialize → mocked global-def → wizard closes → app shell.
  let lastClick = 0;
  await browser.waitUntil(
    async () => {
      if (await deepHasTestid("unyt-app-shell")) return true;
      const onConfirm =
        (await openWizardProp("currentStep")) === "confirmation";
      if (
        onConfirm &&
        !(await wizardBusy()) &&
        Date.now() - lastClick > 8_000
      ) {
        await clickOpenWizardPrimary();
        lastClick = Date.now();
      }
      return false;
    },
    {
      timeout: 60_000,
      interval: 2_000,
      timeoutMsg: "app shell never rendered after Initialize",
    },
  );

  await waitForTestid("unyt-app-shell");
}
