import { devFeaturesEnabled } from "../services/dev-features";
import { UiMode, showAdvancedFeatures } from "../services/ui-mode";
import { IS_CIRCULO_RELEASE, IS_RIDESHARE_RELEASE } from "./conts";

export type AgreementsMenu = "shown" | "needs-advanced-mode" | "not-in-build";

/** A build without developer features holds every device in Basic mode, so there the menu is
 * `not-in-build`, never `needs-advanced-mode`. */
export function agreementsMenu(mode: UiMode): AgreementsMenu {
  if (IS_CIRCULO_RELEASE() || IS_RIDESHARE_RELEASE()) return "not-in-build";
  if (showAdvancedFeatures(mode)) return "shown";
  return devFeaturesEnabled() ? "needs-advanced-mode" : "not-in-build";
}
