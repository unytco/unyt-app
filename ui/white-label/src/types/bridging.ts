export type BridgingAgreementUiProperties = {
  transfer_out?: {
    network_name?: string;
    ct_role_id?: string;
    contract_address?: string;
    bridging_unit?: { index?: number; name?: string; symbol?: string };
  };
  transfer_in?: {
    network_name?: string;
    ct_role_id?: string;
    contract_address?: string; // deposit contract address
    source_bridging_agent?: string; // prev bridging_to_agent
    source_dna_hash?: string; // prev bridging_to_dna_hash
    source_bridging_link?: string; // URL for blockchain bridging initialization
    bridging_unit?: { index?: number; name?: string; symbol?: string };
  };
};
