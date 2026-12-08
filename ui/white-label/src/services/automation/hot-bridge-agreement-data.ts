/**
 * HOT bridge agreement data loaded from the frozen library template.
 * Source of truth: smart_agreement_library/library/_automation_bridging_hot_blockchain/
 *
 * Reads the agreement files via the same Vite glob mechanism used by
 * smart_agreement_library_reader.ts, but through getAutomationTemplate()
 * which bypasses the _automation filter in readRAVELibrary().
 */

import {
  getAutomationTemplate,
  type RAVETemplate,
} from "../../utils/smart_agreement_library_reader";

const AUTOMATION_HOT_BRIDGE_DIR = "_automation_bridging_hot_blockchain";

export function loadHotBridgeTemplate(): RAVETemplate {
  const tmpl = getAutomationTemplate(AUTOMATION_HOT_BRIDGE_DIR);
  if (!tmpl) {
    throw new Error(
      `Failed to load automation template "${AUTOMATION_HOT_BRIDGE_DIR}". ` +
        "Ensure the agreement files exist in smart_agreement_library/library/."
    );
  }
  return tmpl;
}
