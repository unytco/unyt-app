/**
 * Whether AppRoot should wait 2s and re-fetch networks after finding zero enabled apps
 * but a persisted view mode (user expected an app to exist).
 * Mirrors _triggerSessionRestore in app-element.ts.
 */
export function shouldRetrySessionRestoreAfterEmptyApps(
  enabledAppsLength: number,
  storedViewMode: string | null
): boolean {
  return enabledAppsLength === 0 && storedViewMode !== null;
}
