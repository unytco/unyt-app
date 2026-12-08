/**
 * Race a promise against a bounded timeout so a hung IPC (a never-settling call — the
 * backend killed / restarting mid-call while the webview stays up) rejects instead of
 * hanging forever; the timer is cleared once the promise settles, so a fast answer leaks
 * nothing.
 *
 * Mirrors the onboarding-local `_withTimeout` in `network-dashboard.ts` (kept private
 * there on purpose — a separate DRY chore owns consolidating the app-wide hand-rolled
 * copies). Shared here for the boot-status `NetworkUnreachable` Retry path.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
