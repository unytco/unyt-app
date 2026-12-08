import { withLaunchValues, type BuildValues } from "../build-values";

/** The app's launch-values plugin sets `__unytLaunchValues` in every window before the page's
 * scripts run. */
export function launchValues(): BuildValues {
  const launch = (globalThis as { __unytLaunchValues?: Record<string, string> }).__unytLaunchValues;
  return withLaunchValues(
    {
      VITE_HOT_BRIDGE_URL: import.meta.env.VITE_HOT_BRIDGE_URL,
      VITE_HOT_LOCK_VAULT: import.meta.env.VITE_HOT_LOCK_VAULT,
      VITE_ETH_NETWORK: import.meta.env.VITE_ETH_NETWORK,
      VITE_MIGRATION_SERVICE_URL: import.meta.env.VITE_MIGRATION_SERVICE_URL,
      VITE_VOUCHER_SERVICE_URL: import.meta.env.VITE_VOUCHER_SERVICE_URL,
    },
    launch ?? {}
  );
}

/** Replaces the page with the error when a launch value breaks its rule. */
export function launchValuesHold(): boolean {
  try {
    launchValues();
    return true;
  } catch (error) {
    console.error(error);
    const message = document.createElement("p");
    message.textContent = error instanceof Error ? error.message : String(error);
    message.style.cssText =
      "margin: 2rem; color: #e1e1e1; font-family: sans-serif; overflow-wrap: anywhere";
    document.body.replaceChildren(message);
    return false;
  }
}
