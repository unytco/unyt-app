export type TagFilter =
  | {
      Public: string;
    }
  | {
      System: string;
    }
  | {
      Lane: string;
    };

/** The DNA's `PossibleParkedLinks`: the parked link a template declares for a role.
 * `ParkedData` is true when the link is consumed. */
export type PossibleParkedLinks =
  | { ParkedData: boolean }
  | "ParkedSpendBalance"
  | "ParkedSpendCredit";

export interface CodeTemplate {
  id: string;
  title: string;
  /** Shown in header card; optional when not provided by the network record */
  description?: string;
  author: string;
  execution_code: Uint8Array;
  agreement_definition_input: {
    type: string;
    properties: Record<string, any>;
    required: string[];
  };
  runtime_input_signature: {
    type: string;
    properties: Record<string, any>;
    required: string[];
  };
  output_signature: {
    type: string;
    properties: Record<string, any>;
    required: string[];
  };
  one_time_run: boolean;
  aggregate_execution: boolean;
  tags: TagFilter[];
}

export interface SmartAgreementInput {
  title: string;
  code_template_id: string;
  input_rules: Array<{
    name: string;
    instruction: Record<string, any>;
  }>;
  executor_rules: ExecutorRules;
  roles: Array<{
    ct_role_id: string;
    display_name: string;
    description: string;
    qualification: Record<string, any>;
  }>;
  tags: TagFilter[];
  permissions: Record<string, unknown>;
}

interface ExecutorRules {
  AuthorizedExecutor: string;
  Any: null;
}
