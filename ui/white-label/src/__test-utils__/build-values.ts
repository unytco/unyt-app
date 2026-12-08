// The suite runs with the bridge values, release repo and migration router its fixtures name,
// and the developer features on, whatever valid values the shell names. vi.unstubAllGlobals
// restores __RELEASE_REPO__ to this, and vi.unstubAllEnvs the rest.
Object.assign(globalThis, { __RELEASE_REPO__: "example/app" });
Object.assign(import.meta.env, {
  VITE_HOT_BRIDGE_URL: "https://hot-bridge.unyt.dev",
  VITE_HOT_LOCK_VAULT: "0xf9ca23d23e92c3d7bd08afced901df2ddb173937",
  VITE_ETH_NETWORK: "base-sepolia",
  VITE_MIGRATION_SERVICE_URL: "",
  VITE_VOUCHER_SERVICE_URL: "",
  VITE_DEV_FEATURES_ENABLED: "true",
});
