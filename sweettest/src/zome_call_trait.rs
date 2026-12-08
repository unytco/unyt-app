use crate::types::*;
use crate::zome_call_manager::ZomeCallManager;
use anyhow::Result;
use holochain::prelude::*;
use rave_engine::types::entries::*;
use rave_engine::types::tags::TagFilter;
use rave_engine::types::*;

/// Trait for making transactor zome calls.
///
/// Only `zome_calls()` is type-specific — every other method has a default
/// body that delegates through it. `ZomeCallManager` overrides each method
/// with its inherent implementation (inherent methods win over trait
/// defaults), so the default delegation is a single hop for every other
/// type (e.g. `UnytAgent`, `UnytNetworkBridgingServer`).
///
/// `Send` is intentionally relaxed (`?Send`) because `ZomeCallManager`
/// uses `Rc<SweetCell>`, which is not `Send`.
#[async_trait::async_trait(?Send)]
pub trait TransactorZomeCalls {
    /// Construct a `ZomeCallManager` for this implementor. The returned
    /// manager carries the wait-time topology (full-arc + zero-arc cell
    /// lists) plus the conductor and cell to call against.
    fn zome_calls(&self) -> ZomeCallManager<'_>;

    // ========== Transaction Methods ==========

    async fn get_actionable_transactions(&self) -> Result<Zcr<Actionable, ActionableExpect>> {
        self.zome_calls().get_actionable_transactions().await
    }

    async fn get_all_agents(&self) -> Result<Zcr<Vec<String>>> {
        self.zome_calls().get_all_agents().await
    }

    async fn get_ledger(&self) -> Result<Zcr<Ledger, Ledger>> {
        self.zome_calls().get_ledger().await
    }

    async fn init(&self) -> Result<()> {
        self.zome_calls().init().await
    }

    async fn get_status(&self, address: &ActionHashB64) -> Result<Zcr<State>> {
        self.zome_calls().get_status(address).await
    }

    async fn get_all_notification_links(&self) -> Result<Zcr<NotificationLinks>> {
        self.zome_calls().get_all_notification_links().await
    }

    async fn ignore_notification(&self, tx: &Transaction) -> Result<()> {
        self.zome_calls().ignore_notification(tx).await
    }

    async fn get_history(&self, pagination: Pagination) -> Result<Zcr<History>> {
        self.zome_calls().get_history(pagination).await
    }

    // ========== Data Blob Methods ==========

    async fn create_data_blob(&self, input: DataBlob) -> Result<Zcr<ActionHash>> {
        self.zome_calls().create_data_blob(input).await
    }

    async fn get_data_blob(&self, hash: ActionHash) -> Result<Zcr<DataBlobExt>> {
        self.zome_calls().get_data_blob(hash).await
    }

    async fn update_data_blob(&self, input: UpdateDataBlobInput) -> Result<Zcr<ActionHash>> {
        self.zome_calls().update_data_blob(input).await
    }

    async fn get_all_my_data_blobs(&self) -> Result<Zcr<Vec<DataBlobExt>>> {
        self.zome_calls().get_all_my_data_blobs().await
    }

    async fn search_data_blob(
        &self,
        input: ZomeFnInput<TagFilter>,
    ) -> Result<Zcr<Vec<Vec<DataBlobExt>>>> {
        self.zome_calls().search_data_blob(input).await
    }

    async fn create_doc_def(&self, input: DocDef) -> Result<Zcr<ActionHash>> {
        self.zome_calls().create_doc_def(input).await
    }

    async fn get_doc_def(&self, hash: ActionHash) -> Result<Zcr<DocDefExt>> {
        self.zome_calls().get_doc_def(hash).await
    }

    async fn get_all_my_doc_defs(&self) -> Result<Zcr<Vec<DocDefExt>>> {
        self.zome_calls().get_all_my_doc_defs().await
    }

    async fn get_data_blobs_for_doc_def(
        &self,
        doc_def_hash: ActionHash,
    ) -> Result<Zcr<Vec<DataBlobExt>>> {
        self.zome_calls()
            .get_data_blobs_for_doc_def(doc_def_hash)
            .await
    }

    // ========== RAVE / Parked Link Methods ==========

    async fn create_parked_link(
        &self,
        payload: CreateParkedLinkInput,
    ) -> Result<Zcr<(ActionHash, AgentPubKey)>> {
        self.zome_calls().create_parked_link(payload).await
    }

    async fn create_parked_spend(
        &self,
        payload: CreateParkedSpendInput,
    ) -> Result<Zcr<ActionHashB64>> {
        self.zome_calls().create_parked_spend(payload).await
    }

    async fn execute_rave(&self, payload: RAVEExecuteInputs) -> Result<Zcr<(RAVE, ActionHash)>> {
        self.zome_calls().execute_rave(payload).await
    }

    async fn get_incoming_raves(&self) -> Result<Zcr<Vec<Transaction>>> {
        self.zome_calls().get_incoming_raves().await
    }

    async fn create_collect_from_rave(&self, rave: Transaction) -> Result<Zcr<ActionHashB64>> {
        self.zome_calls().create_collect_from_rave(rave).await
    }

    async fn get_requests_to_execute_agreements(&self) -> Result<Zcr<Vec<Transaction>>> {
        self.zome_calls().get_requests_to_execute_agreements().await
    }

    // ========== Progenitor Methods ==========

    async fn get_all_lane(&self) -> Result<Zcr<Vec<LaneExt>>> {
        self.zome_calls().get_all_lane().await
    }

    async fn initialize_lane(&self, payload: LaneInit) -> Result<Zcr<ActionHashB64>> {
        self.zome_calls().initialize_lane(payload).await
    }

    async fn initialize_global_definition(
        &self,
        payload: InitializeGlobalDefinition,
    ) -> Result<Zcr<ActionHash>> {
        self.zome_calls()
            .initialize_global_definition(payload)
            .await
    }

    async fn create_code_template(&self, code_template: CodeTemplate) -> Result<Zcr<ActionHash>> {
        self.zome_calls().create_code_template(code_template).await
    }

    async fn create_smart_agreement(
        &self,
        smart_agreement: SmartAgreement,
    ) -> Result<Zcr<ActionHash>> {
        self.zome_calls()
            .create_smart_agreement(smart_agreement)
            .await
    }

    async fn get_sorted_requests_to_spend(&self) -> Result<Zcr<Vec<Transaction>>> {
        self.zome_calls().get_sorted_requests_to_spend().await
    }

    async fn accept_paying_parked_invoice(&self, payload: serde_json::Value) -> Result<Zcr<()>> {
        self.zome_calls()
            .accept_paying_parked_invoice(payload)
            .await
    }

    async fn get_parked_spend(&self) -> Result<Zcr<Vec<Transaction>>> {
        self.zome_calls().get_parked_spend().await
    }

    async fn get_all_my_smart_agreements(&self) -> Result<Zcr<Vec<Vec<SmartAgreementExt>>>> {
        self.zome_calls().get_all_my_smart_agreements().await
    }

    async fn get_code_templates_lib(&self) -> Result<Zcr<Vec<CodeTemplateExt>>> {
        self.zome_calls().get_code_templates_lib().await
    }

    async fn get_code_templates_lib_all(&self) -> Result<Zcr<Vec<Vec<CodeTemplateExt>>>> {
        self.zome_calls().get_code_templates_lib_all().await
    }

    async fn get_code_templates_by_folder(
        &self,
        folder: ZomeFnInput<FolderType>,
    ) -> Result<Zcr<Vec<Vec<CodeTemplateExt>>>> {
        self.zome_calls().get_code_templates_by_folder(folder).await
    }

    async fn update_code_template(
        &self,
        updated_code_template: UpdateCodeTemplateInput,
    ) -> Result<Zcr<ActionHash>> {
        self.zome_calls()
            .update_code_template(updated_code_template)
            .await
    }

    async fn update_smart_agreement(
        &self,
        updated_smart_agreement: UpdateSmartAgreementInput,
    ) -> Result<Zcr<ActionHash>> {
        self.zome_calls()
            .update_smart_agreement(updated_smart_agreement)
            .await
    }

    async fn search_smart_agreement(
        &self,
        tag: ZomeFnInput<TagFilter>,
    ) -> Result<Zcr<Vec<Vec<SmartAgreementExt>>>> {
        self.zome_calls().search_smart_agreement(tag).await
    }

    async fn get_all_smart_agreements(
        &self,
        tag: ZomeFnInput<FolderType>,
    ) -> Result<Zcr<Vec<Vec<SmartAgreementExt>>>> {
        self.zome_calls().get_all_smart_agreements(tag).await
    }

    async fn get_smart_agreement_all_versions(
        &self,
        agreement_hash: ActionHash,
    ) -> Result<Zcr<SmartAgreementWithVersion>> {
        self.zome_calls()
            .get_smart_agreement_all_versions(agreement_hash)
            .await
    }

    async fn get_current_global_definition(&self) -> Result<Zcr<GlobalDefinitionExt>> {
        self.zome_calls().get_current_global_definition().await
    }

    async fn get_latest_global_definition(&self) -> Result<Zcr<GlobalDefinitionExt>> {
        self.zome_calls().get_latest_global_definition().await
    }

    async fn create_conversion_table(&self, payload: ConversionTable) -> Result<Zcr<ActionHash>> {
        self.zome_calls().create_conversion_table(payload).await
    }

    async fn get_latest_conversion_sheet(&self) -> Result<Zcr<ConversionSheetExt>> {
        self.zome_calls().get_latest_conversion_sheet().await
    }

    async fn get_all_conversion_sheets(&self) -> Result<Zcr<Vec<ConversionSheetExt>>> {
        self.zome_calls().get_all_conversion_sheets().await
    }

    async fn update_lane_basic_properties(
        &self,
        updated_properties: LaneBasicPropertiesExt,
    ) -> Result<Zcr<ActionHash>> {
        self.zome_calls()
            .update_lane_basic_properties(updated_properties)
            .await
    }

    async fn update_lane_definition(
        &self,
        update: LaneDefinitionCreate,
    ) -> Result<Zcr<ActionHash>> {
        self.zome_calls().update_lane_definition(update).await
    }

    async fn get_lane_definitions_in_force(
        &self,
        newest: Vec<ActionHash>,
    ) -> Result<Zcr<Vec<ActionHash>>> {
        self.zome_calls()
            .get_lane_definitions_in_force(newest)
            .await
    }

    async fn get_global_units_details(&self) -> Result<Zcr<Vec<UnitDefinitionExt>>> {
        self.zome_calls().get_global_units_details().await
    }

    async fn update_unit_def(
        &self,
        unit_def: UnitDefinitionExt,
    ) -> Result<Zcr<(String, ActionHash)>> {
        self.zome_calls().update_unit_def(unit_def).await
    }

    async fn add_global_units(&self, payload: AddLaneUnit) -> Result<Zcr<u8>> {
        self.zome_calls().add_global_units(payload).await
    }

    async fn initiate_credit_check(&self, lane_definitions: Vec<ActionHash>) -> Result<Zcr<()>> {
        self.zome_calls()
            .initiate_credit_check(lane_definitions)
            .await
    }

    async fn get_my_current_applied_credit_limit(
        &self,
        lane_definitions: Vec<ActionHash>,
    ) -> Result<Zcr<UnitMap>> {
        self.zome_calls()
            .get_my_current_applied_credit_limit(lane_definitions)
            .await
    }

    async fn get_smart_agreement(&self, hash: &ActionHash) -> Result<Zcr<SmartAgreementExt>> {
        self.zome_calls().get_smart_agreement(hash).await
    }

    async fn get_all_my_nameable_units(&self) -> Result<Zcr<Vec<Transaction>>> {
        self.zome_calls().get_all_my_nameable_units().await
    }

    // ===== Negotiation Phase Methods =====

    async fn create_proposal(&self, proposal_input: ProposalInput) -> Result<Zcr<ActionHashB64>> {
        self.zome_calls().create_proposal(proposal_input).await
    }

    async fn create_counter_proposal(
        &self,
        previous_proposal: &ActionHashB64,
        amount: UnitMap,
    ) -> Result<Zcr<ActionHashB64>> {
        self.zome_calls()
            .create_counter_proposal(previous_proposal, amount)
            .await
    }

    async fn create_reject_proposal(&self, proposal: &ActionHashB64) -> Result<Zcr<ActionHashB64>> {
        self.zome_calls().create_reject_proposal(proposal).await
    }

    async fn create_commit_to_proposal(
        &self,
        proposal: &ActionHashB64,
    ) -> Result<Zcr<ActionHashB64>> {
        self.zome_calls().create_commit_to_proposal(proposal).await
    }

    async fn create_commitment(
        &self,
        commitment_input: CommitmentInput,
    ) -> Result<Zcr<ActionHashB64>> {
        self.zome_calls().create_commitment(commitment_input).await
    }

    async fn get_transaction(&self, hash: &ActionHashB64) -> Result<Zcr<Transaction>> {
        self.zome_calls().get_transaction(hash).await
    }

    async fn get_chain_standing(&self, agent: &AgentPubKey) -> Result<Zcr<ChainStanding>> {
        self.zome_calls().get_chain_standing(agent).await
    }

    async fn get_recovered_commitments(&self) -> Result<Zcr<Vec<RecoveredCommitment>>> {
        self.zome_calls().get_recovered_commitments().await
    }

    async fn create_accept(&self, commitment: &ActionHashB64) -> Result<Zcr<ActionHashB64>> {
        self.zome_calls().create_accept(commitment).await
    }

    async fn create_receipt_for_accept(
        &self,
        old_accept: &ActionHashB64,
    ) -> Result<Zcr<ActionHashB64>> {
        self.zome_calls()
            .create_receipt_for_accept(old_accept)
            .await
    }

    async fn create_receipt_from_rave(&self, rave: &ActionHashB64) -> Result<Zcr<ActionHashB64>> {
        self.zome_calls().create_receipt_from_rave(rave).await
    }

    async fn create_reclaim_balance(
        &self,
        rejection: &ActionHashB64,
    ) -> Result<Zcr<ActionHashB64>> {
        self.zome_calls().create_reclaim_balance(rejection).await
    }

    // ========== Migration Methods ==========

    async fn drop_off_fees(&self) -> Result<Zcr<String>> {
        self.zome_calls().drop_off_fees().await
    }

    async fn prepare_closing_summary(
        &self,
        target_dna_hash: DnaHash,
    ) -> Result<migration::v0_2::PrepareCloseResponse> {
        self.zome_calls()
            .prepare_closing_summary(target_dna_hash)
            .await
    }

    async fn request_close_check(
        &self,
        request: migration::v0_2::CloseCheckRequest,
    ) -> Result<migration::v0_2::CloseCheckResponse> {
        self.zome_calls().request_close_check(request).await
    }

    async fn close_agent_chain(
        &self,
        payload: migration::v0_2::SummaryStatePayload,
    ) -> Result<Zcr<ActionHash>> {
        self.zome_calls().close_agent_chain(payload).await
    }

    /// Prepare, have the GD's closing threshold of notaries approve
    /// (substituting past unresponsive ones), and close.
    async fn close_after_notary_checks(&self, target_dna_hash: DnaHash) -> Result<Zcr<ActionHash>> {
        self.zome_calls()
            .close_after_notary_checks(target_dna_hash)
            .await
    }

    async fn get_migration_close_state(&self) -> Result<Zcr<migration::v0_2::CommittedClose>> {
        self.zome_calls().get_migration_close_state().await
    }

    /// The closing summary this agent WOULD commit, at the extern boundary.
    async fn preview_migration_state(&self) -> Result<Zcr<migration::v0_2::SummaryState>> {
        self.zome_calls().preview_migration_state().await
    }

    async fn notary_attest_close(
        &self,
        agent_pubkey: AgentPubKey,
    ) -> Result<migration::v0_2::AttestCloseResponse> {
        self.zome_calls().notary_attest_close(agent_pubkey).await
    }

    // ========== Custom Bridging Methods ==========

    async fn schedule_unyt_bridging_n1_collect_withdrawals(
        &self,
        payload: UnytBridgingAgentInitiateInput,
    ) -> Result<Zcr<String>> {
        self.zome_calls()
            .schedule_unyt_bridging_n1_collect_withdrawals(payload)
            .await
    }

    async fn unyt_bridging_n2_initiate_deposit(&self) -> Result<Zcr<String>> {
        self.zome_calls().unyt_bridging_n2_initiate_deposit().await
    }
}
