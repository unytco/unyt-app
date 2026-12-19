import { listen, type EventCallback, type UnlistenFn } from "@tauri-apps/api/event";

// Tauri 2.11 checks a call against the URL the webview reports, and on Android wry 0.55 reports
// "about:blank" until `onPageStarted` runs, so a call made before then is refused although a
// capability allows it. A release build words every ACL refusal the same way, without the URL,
// so there every refusal is retried, a real one included.
const REFUSED_AT_PAGE_START = [
  / not allowed on window "[^"]*", webview "[^"]*", URL: about:blank/,
  /^Command \S+ not allowed by ACL$/,
];

const RETRY_DELAYS_MS = [25, 50, 100, 200, 400, 800, 1600];

function refusedAtPageStart(error: unknown): boolean {
  return typeof error === "string" && REFUSED_AT_PAGE_START.some(refusal => refusal.test(error));
}

/** For an IPC call made while the page starts: retries a refusal worded as Tauri words one made
 * before it knows the page's URL, and rejects at once on any other failure. */
export async function callFromPageStart<T>(call: () => Promise<T>, what: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await call();
      if (attempt > 0) console.info(`Tauri allowed ${what} on attempt ${attempt + 1}`);
      return result;
    } catch (error) {
      if (!refusedAtPageStart(error)) throw error;
      if (attempt === RETRY_DELAYS_MS.length) {
        throw new Error(`Tauri refused ${what} ${attempt + 1} times: ${error}`);
      }
    }
    await new Promise(resolve => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
  }
}

export function listenFromPageStart<T>(
  event: string,
  handler: EventCallback<T>
): Promise<UnlistenFn> {
  return callFromPageStart(() => listen<T>(event, handler), `to listen for ${event}`);
}
