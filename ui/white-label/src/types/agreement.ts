import { ActionHashB64, AgentPubKeyB64 } from "@holochain/client";

export type RoleQualification = { Any: null } | { Authorized: string[] } | { KYC: null };

// The zome serializes the unit `Any` variant as the bare string "Any" (serde
// externally-tagged enum), while `AuthorizedExecutor(x)` becomes `{ AuthorizedExecutor: x }`
// and some paths still emit `{ Any: null }`. All three shapes occur at runtime.
export type ExecutorRules = { AuthorizedExecutor: AgentPubKeyB64 } | { Any: null } | "Any";

export type TagFilter = { Public: string } | { System: string } | { Lane: string };

export type CreateAgreementParams = {
  title: string;
  code_template_id: string;
  input_rules: InputRule[];
  roles: EARole[];
  executor_rules: ExecutorRules;
  one_time_run?: boolean;
  aggregate_execution?: boolean;
  tags?: TagFilter[];
};

export type SmartAgreement = {
  id: ActionHashB64;
  author: AgentPubKeyB64;
  fulfilled: boolean;
  title: string;
  version: string;
  code_template_id: ActionHashB64;
  input_rules: InputRule[];
  roles: EARole[];
  executor_rules: ExecutorRules;
  published_at: number;
  tags: TagFilter[];
};

export type InputRule = {
  name: string;
  instruction: Instruction;
};

export type Instruction =
  | { Fixed: any }
  | { ExecutorProvided: null }
  | { ExecutorProvidedPerLink: null }
  | { Query: any }
  | { Custom: any }
  | { ProvidedBy: string };

export type EARole = {
  ct_role_id: string;
  display_name: string;
  description: string;
  qualification: RoleQualification;
};
