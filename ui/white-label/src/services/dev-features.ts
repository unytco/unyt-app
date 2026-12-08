/** Read from the build, never from launch values, so an installed app cannot be started with it on. */
export function devFeaturesEnabled(): boolean {
  return import.meta.env.VITE_DEV_FEATURES_ENABLED === "true";
}

export const PROTOTYPE_PASSWORD_SHA256 =
  "f510ce8a210059c4f7ba570251d6b2c43786a488984cad3d423943eb961bbb03";
