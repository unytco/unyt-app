export const RUNTIME_STATUS = {
  STARTING: "Starting",
  LAIR_AWAITING_PASSWORD: "LairAwaitingPassword",
  LAIR_INVALID_PASSWORD: "LairInvalidPassword",
  LAIR_READY: "LairReady",
  CONDUCTOR_STARTING: "ConductorStarting",
  CONDUCTOR_ERROR: "ConductorError",
  CONDUCTOR_DISCONNECTED: "ConductorDisconnected",
  CONDUCTOR_CRASHED: "ConductorCrashed",
  APP_INSTALLING: "AppInstalling",
  APP_INSTALLATION_ERROR: "AppInstallationError",
  NETWORK_UNREACHABLE: "NetworkUnreachable",
  HC_AUTH_REQUIRED: "HcAuthRequired",
  HC_AUTH_FAILED: "HcAuthFailed",
  JOINING_REQUIRED: "JoiningRequired",
  NETWORK_SETUP_REQUIRED: "NetworkSetupRequired",
  SYNCING: "Syncing",
  ACCOUNT_CHECK: "AccountCheck",
  RESTORING: "Restoring",
  RESTORE_FAILED: "RestoreFailed",
  READY: "Ready",
  ERROR: "Error",
} as const;

export type AccountCheckState =
  | "checking"
  | "behind"
  | "behind_after_restore"
  | "unreachable"
  | "conflict";

export type RestoreProgress = "joining" | "downloading" | "checking";

export type RestoreFailure = "unreachable" | "install" | "warranted";

export type RuntimeStatus =
  | { status: typeof RUNTIME_STATUS.STARTING }
  | {
      status: typeof RUNTIME_STATUS.LAIR_AWAITING_PASSWORD;
      data: { is_initial_setup: boolean };
    }
  | { status: typeof RUNTIME_STATUS.LAIR_INVALID_PASSWORD }
  | { status: typeof RUNTIME_STATUS.LAIR_READY }
  | { status: typeof RUNTIME_STATUS.CONDUCTOR_STARTING }
  | { status: typeof RUNTIME_STATUS.CONDUCTOR_ERROR; data: string }
  | { status: typeof RUNTIME_STATUS.CONDUCTOR_DISCONNECTED }
  | { status: typeof RUNTIME_STATUS.CONDUCTOR_CRASHED }
  | { status: typeof RUNTIME_STATUS.APP_INSTALLING }
  | { status: typeof RUNTIME_STATUS.APP_INSTALLATION_ERROR; data: string }
  | { status: typeof RUNTIME_STATUS.NETWORK_UNREACHABLE }
  | {
      status: typeof RUNTIME_STATUS.HC_AUTH_REQUIRED;
      data: { agent_key: string; joining_service_url: string };
    }
  | {
      status: typeof RUNTIME_STATUS.HC_AUTH_FAILED;
      data: { error: string };
    }
  | {
      status: typeof RUNTIME_STATUS.JOINING_REQUIRED;
      data: { agent_key: string };
    }
  | {
      status: typeof RUNTIME_STATUS.NETWORK_SETUP_REQUIRED;
      data: {
        agent_key: string;
        has_existing_key: boolean;
      };
    }
  | {
      status: typeof RUNTIME_STATUS.SYNCING;
      data: { step: number; total_steps: number; message: string };
    }
  | {
      status: typeof RUNTIME_STATUS.ACCOUNT_CHECK;
      data: { state: AccountCheckState; next_attempt_in_secs: number | null };
    }
  | {
      status: typeof RUNTIME_STATUS.RESTORING;
      data: {
        step: RestoreProgress;
        waiting_secs: number;
        chain_returned: boolean;
        network_name: string | null;
      };
    }
  | {
      status: typeof RUNTIME_STATUS.RESTORE_FAILED;
      data: { reason: RestoreFailure };
    }
  | { status: typeof RUNTIME_STATUS.READY }
  | { status: typeof RUNTIME_STATUS.ERROR; data: string };

export type AccountStatus = Extract<
  RuntimeStatus,
  { status: "AccountCheck" | "Restoring" | "RestoreFailed" }
>;

/** The old-copy check and the account restore, which hold the start before `Ready`. */
export function isAccountStatus(status: { status: string } | undefined): status is AccountStatus {
  return (
    status?.status === RUNTIME_STATUS.ACCOUNT_CHECK ||
    status?.status === RUNTIME_STATUS.RESTORING ||
    status?.status === RUNTIME_STATUS.RESTORE_FAILED
  );
}

export const BACKEND_COMMANDS = {
  GET_RUNTIME_STATUS: "get_runtime_status",
  IS_AUTHORIZED_PROGENITOR: "is_authorized_progenitor",
  UNLOCK_LAIR: "unlock_lair",
  OPEN_LOGS_FOLDER: "open_logs_folder",
  GET_APP_VERSION: "get_app_version",
  GENERATE_AGENT_KEY: "generate_agent_key",
  GET_ONBOARDING_IDENTITY: "get_onboarding_identity",
  GET_JOINING_SERVICE_URL: "get_joining_service_url",
  SIGN_RECONNECT_TIMESTAMP: "sign_reconnect_timestamp",
  SIGN_VOUCHER_REQUEST: "sign_voucher_request",
  HOT_EXIT_ALLOWANCE: "hot_exit_allowance",
  INSTALL_NETWORK_APP: "install_network_app",
  RETRY_NETWORK_SETUP: "retry_network_setup",
  LIST_INSTALLED_APPS: "list_installed_apps",
  UNINSTALL_NETWORK_APP: "uninstall_network_app",
  RESET_JOINING_STATE: "reset_joining_state",
  COMPLETE_HC_AUTH_AND_RESTART: "complete_hc_auth_and_restart",
  EXPORT_AGENT_KEY: "export_agent_key",
  BACKUP_STATUS: "backup_status",
  CHOOSE_KEYSTORE_BACKUP: "choose_keystore_backup",
  READ_KEYSTORE_BACKUP: "read_keystore_backup",
  CHECK_BACKUP_PASSPHRASE: "check_backup_passphrase",
  DISCARD_PENDING_RESTORE: "discard_pending_restore",
  RESTORE_ACCOUNT: "restore_account",
  CHECK_ACCOUNT_AGAIN: "check_account_again",
  RETRY_ACCOUNT_RESTORE: "retry_account_restore",
  ABANDON_ACCOUNT_RESTORE: "abandon_account_restore",
  JOIN_FRESH_AFTER_RESTORE: "join_fresh_after_restore",
  QUIT_APP: "quit_app",
  RESTART_APP: "restart_app",
  TAKE_OPEN_LINKS: "take_open_links",
  INSTALL_UPDATE: "install_update",
  UI_READY: "ui_ready",
};

/** The `kind` of a command that fails with `{ kind, message }`. Any other failure is `failed`. */
export function commandErrorKind(e: unknown): string {
  const kind = (e as { kind?: unknown } | null)?.kind;
  return typeof kind === "string" ? kind : "failed";
}

export type ExportAgentKeyOutcome =
  | { outcome: "saved"; file_name: string }
  | { outcome: "cancelled" }
  | { outcome: "wrong_passphrase" };

export interface BackupStatus {
  backed_up: boolean;
  has_passphrase: boolean;
}

export type ChooseBackupOutcome =
  | { outcome: "cancelled" }
  | { outcome: "chosen"; file_name: string };

export type BackupRefusal = "not_a_backup" | "old_format" | "damaged";

export type ReadBackupOutcome =
  | { outcome: "refused"; reason: BackupRefusal }
  | { outcome: "accepted" };

export type BackupPassphraseOutcome =
  | { outcome: "accepted" }
  | { outcome: "wrong_passphrase" }
  | { outcome: "refused"; reason: "damaged" };

export interface HcAuthStatusResponse {
  status: "authorized" | "pending" | "not_registered" | "blocked" | "failed" | "not_configured";
  agent_key: string | null;
  raw_ed25519_b64url: string | null;
  detail: string | null;
}

export interface InstallNetworkAppResult {
  installed_app_id: string;
  port: number;
  token: number[];
}

export interface InstalledAppEntry {
  installed_app_id: string;
  status: string;
  display_name: string;
  network_seed: string;
  properties: string | null;
  dna_hash: string;
  agent_pub_key: string;
  joining_service_url: string | null;
}

export interface AppConnectionInfo {
  port: number;
  token: number[];
}
