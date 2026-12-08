import type { LaneConfig, LaneConfigMetadata } from "../types/lane";
import { appLocalGet, appLocalSet, appLocalRemove } from "./app-storage";

// Import all config files
import yolofuelConfig from "./config/lanes/yolofuel.json";
import amsterdamRideshareConfig from "./config/lanes/amsterdam-rideshare.json";
import barcelonaRideshareConfig from "./config/lanes/barcelona-rideshare.json";
import berlinRideshareConfig from "./config/lanes/berlin-rideshare.json";

// Type for config groups - can be single or multiple configs
export interface ConfigGroup {
  configs: LaneConfig[];
  displayName: string;
}

// Store for the selected config group
let selectedConfigGroup: ConfigGroup | null = null;

// Map of all available configurations (groups)
const configs: Map<string, ConfigGroup> = new Map([
  [
    "yolofuel",
    {
      configs: [yolofuelConfig as LaneConfig],
      displayName: "YoloFuel",
    },
  ],
  [
    "all_rideshare",
    {
      configs: [
        amsterdamRideshareConfig as LaneConfig,
        berlinRideshareConfig as LaneConfig,
        barcelonaRideshareConfig as LaneConfig,
      ],
      displayName: "All Rideshare Networks",
    },
  ],
]);

/**
 * Get all available lane configurations
 */
export function getAvailableConfigs(): LaneConfigMetadata[] {
  return Array.from(configs.entries()).map(([id, group]) => ({
    id,
    displayName: group.displayName,
  }));
}

/**
 * Get a specific lane configuration group by ID
 * Returns an array of configs (single-item for individual configs, multiple for groups)
 */
export function getConfigById(id: string): LaneConfig[] | undefined {
  const group = configs.get(id);
  return group?.configs;
}

/**
 * Set the selected lane configuration group
 * Returns the group (which contains the config array)
 */
export function setSelectedConfig(id: string): ConfigGroup | null {
  const group = configs.get(id);
  if (group) {
    selectedConfigGroup = group;
    // Store in localStorage for persistence
    appLocalSet("selected_lane_config", id);
    return group;
  }
  return null;
}

/**
 * Get the currently selected lane configuration group
 * Returns the group containing one or more configs
 */
export function getSelectedConfig(): ConfigGroup | null {
  const storedId = appLocalGet("selected_lane_config");
  if (storedId) {
    const group = configs.get(storedId);
    if (group) {
      selectedConfigGroup = group;
      console.log("Loaded config from storage:", group.displayName);
      return group;
    } else {
      console.warn(`Config "${storedId}" not found, clearing from storage`);
      appLocalRemove("selected_lane_config");
    }
  }

  if (selectedConfigGroup) {
    return selectedConfigGroup;
  }

  const defaultGroup = configs.get("yolofuel");
  if (defaultGroup) {
    selectedConfigGroup = defaultGroup;
    appLocalSet("selected_lane_config", "yolofuel");
    console.log("Using default config:", defaultGroup.displayName);
    return defaultGroup;
  }

  return null;
}

/**
 * Get the ID of the currently selected lane configuration
 * Returns the config ID string or null if nothing is selected
 */
export function getSelectedConfigId(): string | null {
  const storedId = appLocalGet("selected_lane_config");
  if (storedId && configs.has(storedId)) {
    return storedId;
  }

  // Default to yolofuel if nothing is selected
  if (configs.has("yolofuel")) {
    return "yolofuel";
  }

  return null;
}

/**
 * Clear the selected configuration
 */
export function clearSelectedConfig(): void {
  selectedConfigGroup = null;
  appLocalRemove("selected_lane_config");
}

/**
 * Get all configs from the currently selected group as an array
 * Returns an array of LaneConfig objects
 */
export function getSelectedConfigs(): LaneConfig[] {
  const group = getSelectedConfig();
  return group?.configs ?? [];
}

/**
 * Register a new custom lane configuration or group
 * Useful for allowing users to add their own configs at runtime
 */
export function registerCustomConfig(id: string, group: ConfigGroup): void {
  configs.set(id, group);
}
