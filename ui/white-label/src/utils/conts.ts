import { getCopy } from "../copy/copy";

export const EXCLUDED_LIST_FOR_SPENDER = [
  "new_balance",
  "fees_owed",
  "global_definition",
  "spender_allocations",
];

export const EXCLUDED_LIST_FOR_OTHERS = ["amounts"];

export const IS_CIRCULO_RELEASE = () => {
  if (import.meta.env["VITE_IS_CIRCULO_RELEASE"] == "true") {
    return true;
  }
  return false;
};

export const IS_RIDESHARE_RELEASE = () => {
  if (import.meta.env["VITE_IS_RIDESHARE_RELEASE"] == "true") {
    return true;
  }
  return false;
};

export const isTauriContext = () => {
  const isTauri =
    typeof window !== "undefined" &&
    ((window as any).__TAURI__ !== undefined ||
      (window as any).__TAURI_INTERNALS__ !== undefined) &&
    !(window as any).__TAURI_MOCKED__;

  if (!isTauri) return false;

  // If we have an app_port in the URL, we are likely in a sandbox/hc-spin environment
  // even if Tauri APIs are present (e.g. via polyfills or shared codebase)
  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.has("app_port") || urlParams.has("appPort")) {
    return false;
  }

  return true;
};

export const RIDESHARE_NETWORK_NAMES = [
  "Amsterdam AutoRit",
  "Barcelona Manejuntos",
  "Berlin Nur Fahr",
];

/** The white-label env override still wins; without one the banner reads from the
 * copy table, so a first run speaks the locale the user chose. */
export const p2pMessage = () =>
  import.meta.env["VITE_P2P_MESSAGE"] || getCopy("p2p-start-up-notice");

/**
 * Boot copy, resolved on every read rather than at module load: the locale is chosen
 * after this module is evaluated, and can change again from Settings while a boot
 * screen is on screen.
 */
export const INIT_MESSAGES = {
  // 1. System/General
  get LOADING() {
    return import.meta.env["VITE_INIT_LOADING"] || getCopy("loading");
  },
  get INITIALIZING_SYSTEM() {
    return import.meta.env["VITE_INIT_INITIALIZING_SYSTEM"] || getCopy("init-initializing-system");
  },
  get VIEW_LOGS() {
    return import.meta.env["VITE_INIT_VIEW_LOGS"] || getCopy("init-view-logs");
  },

  // 2. Lair / Vault
  get UNLOCK_LAIR_PW_TITLE() {
    return import.meta.env["VITE_INIT_VAULT_LOCKED"] || getCopy("init-vault-locked");
  },
  get UNLOCK_LAIR_PW_PLACEHOLDER() {
    return import.meta.env["VITE_INIT_VAULT_PASSWORD"] || getCopy("init-enter-passphrase");
  },
  get UNLOCK_LAIR() {
    return import.meta.env["VITE_INIT_UNLOCK"] || getCopy("init-unlock-keystore");
  },
  get SET_LAIR_PW_TITLE() {
    return import.meta.env["VITE_INIT_CREATE_KEYSTORE"] || getCopy("init-secure-keystore-question");
  },
  get SET_LAIR_PW_SUBTITLE() {
    return import.meta.env["VITE_INIT_SET_PW_SUBTITLE"] || getCopy("init-set-passphrase-subtitle");
  },
  get SET_PW_PLACEHOLDER() {
    return import.meta.env["VITE_INIT_PASSWORD"] || getCopy("init-enter-passphrase");
  },
  get CONFIRM_PW_PLACEHOLDER() {
    return import.meta.env["VITE_INIT_CONFIRM_PASSWORD"] || getCopy("init-confirm-passphrase");
  },
  get PASSWORD_MISMATCH() {
    return import.meta.env["VITE_PASSWORD_MISMATCH"] || getCopy("init-passphrases-mismatch");
  },
  get PASSWORD_MATCH() {
    return import.meta.env["VITE_PASSWORD_MATCH"] || getCopy("init-passphrases-match");
  },
  get SET_LAIR_PW() {
    return import.meta.env["VITE_INIT_SET"] || getCopy("init-lock-keystore");
  },
  get LAIR_KEYSTORE_READY() {
    return import.meta.env["VITE_INIT_VAULT_READY"] || getCopy("init-vault-ready");
  },
  get YES() {
    return import.meta.env["VITE_INIT_YES"] || getCopy("yes");
  },
  get NO() {
    return import.meta.env["VITE_INIT_NO"] || getCopy("no");
  },
  get BACK() {
    return import.meta.env["VITE_INIT_BACK"] || getCopy("back");
  },

  // 3. Conductor / HC Connection
  get INITIALIZING_ENVIRONMENT() {
    return (
      import.meta.env["VITE_INITIALIZING_ENVIRONMENT"] || getCopy("init-initializing-environment")
    );
  },
  get STARTING_CONDUCTOR() {
    return import.meta.env["VITE_INIT_STARTING_CONDUCTOR"] || getCopy("init-starting-conductor");
  },
  get CONNECTING() {
    return import.meta.env["VITE_INIT_CONNECTING"] || getCopy("init-connecting");
  },
  get AUTHORIZING_LAIR() {
    return import.meta.env["VITE_AUTHORIZING_LAIR"] || getCopy("init-authorizing-lair");
  },

  // 4. App Installation / Info
  get INSTALLING_APP() {
    return import.meta.env["VITE_INIT_INSTALLING_APP"] || getCopy("init-installing-app");
  },
  get GETTING_DNA() {
    return import.meta.env["VITE_INIT_GETTING_DNA"] || getCopy("init-getting-dna");
  },
  get GETTING_AGENT_INFO() {
    return import.meta.env["VITE_INIT_GETTING_AGENT_INFO"] || getCopy("init-getting-agent-info");
  },
  get LOADING_SETTINGS() {
    return import.meta.env["VITE_INIT_LOADING_SETTINGS"] || getCopy("init-loading-settings");
  },

  // 5. Global Sync
  get SYNCING_NETWORK_DATA() {
    return (
      import.meta.env["VITE_INIT_SYNCING_NETWORK_DATA"] || getCopy("init-verifying-credit-limit")
    );
  },
  get GETTING_GLOBAL_DEF() {
    return (
      import.meta.env["VITE_INIT_GETTING_GLOBAL_DEF"] || getCopy("init-getting-global-definition")
    );
  },
  get NO_GLOBAL_DEF() {
    return import.meta.env["VITE_INIT_NO_GLOBAL_DEF"] || getCopy("init-no-global-definition");
  },
  get WAITING_FOR_PROGENITOR() {
    return (
      import.meta.env["VITE_INIT_WAITING_FOR_PROGENITOR"] || getCopy("init-waiting-for-progenitor")
    );
  },
  get CONFIRMING_SYNC() {
    return import.meta.env["VITE_INIT_CONFIRMING_SYNC"] || getCopy("init-confirming-credit-limit");
  },

  // 6. Success
  get SYSTEM_READY() {
    return import.meta.env["VITE_INIT_SYSTEM_READY"] || getCopy("init-system-ready");
  },
  get WELCOME() {
    return import.meta.env["VITE_INIT_WELCOME"] || getCopy("init-welcome");
  },

  // 7. Stats
  get ACTIVE_PEERS() {
    return import.meta.env["VITE_INIT_ACTIVE_PEERS"] || getCopy("connected-peers");
  },
  get SENT() {
    return import.meta.env["VITE_INIT_SENT"] || getCopy("stats-sent");
  },
  get RECEIVED() {
    return import.meta.env["VITE_INIT_RECEIVED"] || getCopy("stats-received");
  },
  get CONNECTION() {
    return import.meta.env["VITE_INIT_CONNECTION"] || getCopy("stats-connection");
  },
};

export const BOOT_STEPS = [
  {
    step: 1,
    get label() {
      return INIT_MESSAGES.INITIALIZING_ENVIRONMENT;
    },
  },
  {
    step: 2,
    get label() {
      return INIT_MESSAGES.AUTHORIZING_LAIR;
    },
  },
  {
    step: 3,
    get label() {
      return INIT_MESSAGES.CONNECTING;
    },
  },
  {
    step: 4,
    get label() {
      return INIT_MESSAGES.GETTING_DNA;
    },
  },
  {
    step: 5,
    get label() {
      return INIT_MESSAGES.GETTING_AGENT_INFO;
    },
  },
  {
    step: 6,
    get label() {
      return INIT_MESSAGES.GETTING_GLOBAL_DEF;
    },
  },
  {
    step: 7,
    get label() {
      return INIT_MESSAGES.SYNCING_NETWORK_DATA;
    },
  },
  {
    step: 8,
    get label() {
      return INIT_MESSAGES.WELCOME;
    },
  },
];

export const INIT_TIMING = {
  POLLING_INTERVAL: ((v): number => (typeof v === "string" ? parseInt(v, 10) : 1500))(
    import.meta.env["VITE_POLLING_INTERVAL"]
  ),
  P2P_MESSAGE_DELAY: ((v): number => (typeof v === "string" ? parseInt(v, 10) : 15000))(
    import.meta.env["VITE_P2P_MESSAGE_DELAY"]
  ),
  STATS_REFRESH_DELAY: ((v): number => (typeof v === "string" ? parseInt(v, 10) : 30000))(
    import.meta.env["VITE_STATS_REFRESH_DELAY"]
  ),
  WIZARD_PAUSE_INTERVAL: ((v): number => (typeof v === "string" ? parseInt(v, 10) : 1000))(
    import.meta.env["VITE_WIZARD_PAUSE_INTERVAL"]
  ),
  WELCOME_DELAY: ((v): number => (typeof v === "string" ? parseInt(v, 10) : 500))(
    import.meta.env["VITE_WELCOME_DELAY"]
  ),
  LONG_WAIT_THRESHOLD_MS: ((v): number => (typeof v === "string" ? parseInt(v, 10) : 120_000))(
    import.meta.env["VITE_LONG_WAIT_THRESHOLD_MS"]
  ),
};
