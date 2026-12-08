// Type declarations for global constants injected by Vite
declare const __APP_VERSION__: string;
declare const __DEEP_LINK_SCHEMES__: readonly string[];
declare const __RELEASE_REPO__: string | null;

// Vite injects import.meta.env at build time; declare the shape so TS recognises it
declare interface ImportMetaEnv {
  readonly DEV: boolean;
  readonly PROD: boolean;
  readonly MODE: string;
  readonly BASE_URL: string;
  readonly VITE_APP_NAME?: string;
  readonly VITE_HOT_BRIDGE_URL: string;
  readonly VITE_HOT_LOCK_VAULT: string;
  readonly VITE_ETH_NETWORK: "base-sepolia" | "mainnet";
  readonly VITE_MIGRATION_SERVICE_URL: string;
  readonly VITE_VOUCHER_SERVICE_URL: string;
  readonly VITE_DEV_FEATURES_ENABLED?: string;
  // TEST-ONLY mock flags — declared (not via the index signature) so gate sites can use
  // `import.meta.env.VITE_MOCK_CONDUCTOR` directly: Vite statically replaces that member
  // access at build (so the mock code is dead-code-eliminated from production), which an
  // `(import.meta as any).env?.` form defeats. A declared prop also satisfies
  // noPropertyAccessFromIndexSignature without an `as any` cast.
  readonly VITE_MOCK_CONDUCTOR?: string;
  readonly VITE_MOCK_SCENARIO?: string;
  readonly [key: string]: string | boolean | undefined;
}

declare interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module "*.png" {
  const url: string;
  export default url;
}

// On desktop the Tauri dialog plugin replaces window.confirm with an async one.
declare interface Window {
  confirm(message?: string): boolean | Promise<boolean>;
}
